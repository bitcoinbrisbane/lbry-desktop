// TEMPORARY: replaced by the daemon's blob server (bitcoinbrisbane/lbry-desktop#826, #808).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package peer

import (
	"encoding/json"
	"errors"
	"io"
	"net"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"lbry/seeder/blobstore"
)

const (
	// A request is a few hundred bytes. Anything near this size is a mistake or an attack.
	maxRequestBytes = 64 * 1024
	// lbrynet asks about a handful of blobs at a time.
	maxHashesPerRequest = 1000
	// A connection that keeps asking for ever is not a peer, it is a hold on the server.
	maxRequestsPerConnection = 100000

	DefaultMaxConnections = 64
	DefaultRequestTimeout = 30 * time.Second
)

// Options set the limits. A zero value means the default.
type Options struct {
	MaxConnections int
	// CountPrivate counts connections from private and loopback addresses as coming from outside. For a private network
	// or a test; otherwise only a public address shows the port is reachable from the internet.
	CountPrivate bool
	// RequestTimeout is how long a peer has to send each request, and to take each answer.
	RequestTimeout time.Duration
}

// Stats counts what has been served.
type Stats struct {
	Connections int   `json:"connections"`
	BlobsServed int64 `json:"blobs_served"`
	BytesServed int64 `json:"bytes_served"`
	// External counts connections from outside the local network, and when the last was.
	ExternalConnections int64     `json:"external_connections"`
	LastExternal        time.Time `json:"last_external,omitzero"`
}

// Server serves the blobs of a store to other nodes in the blob exchange protocol: JSON requests, a JSON answer,
// then the raw bytes of a blob. It serves from the disk only and never fetches a blob for a peer.
type Server struct {
	store          *blobstore.Store
	maxConnections int
	requestTimeout time.Duration

	countPrivate bool

	blobsServed atomic.Int64
	bytesServed atomic.Int64

	mutex        sync.Mutex
	external     int64
	lastExternal time.Time
	clients      map[string]*Client
	listener     net.Listener
	connections  map[net.Conn]struct{}
	closed       bool
	group        sync.WaitGroup
}

func NewServer(store *blobstore.Store, options Options) *Server {
	if options.MaxConnections <= 0 {
		options.MaxConnections = DefaultMaxConnections
	}
	if options.RequestTimeout <= 0 {
		options.RequestTimeout = DefaultRequestTimeout
	}
	return &Server{
		store:          store,
		maxConnections: options.MaxConnections,
		requestTimeout: options.RequestTimeout,
		countPrivate:   options.CountPrivate,
		connections:    map[net.Conn]struct{}{},
	}
}

// maxClients bounds the memory of who has connected: the least recent are forgotten.
const maxClients = 200

// Client is a peer that has connected, for showing to the person who runs this node. It is kept in memory only, by
// address without the port (which changes every connection).
type Client struct {
	Address     string    `json:"address"`
	Connections int       `json:"connections"`
	Blobs       int64     `json:"blobs"`
	Bytes       int64     `json:"bytes"`
	FirstSeen   time.Time `json:"first_seen"`
	LastSeen    time.Time `json:"last_seen"`
}

// note records a connection (blobs and bytes zero) or a served blob from the address.
func (server *Server) note(conn net.Conn, connected bool, blobs, bytes int64) {
	tcp, ok := conn.RemoteAddr().(*net.TCPAddr)
	if !ok {
		return
	}
	address := tcp.IP.String()
	now := time.Now()
	server.mutex.Lock()
	defer server.mutex.Unlock()
	if server.clients == nil {
		server.clients = map[string]*Client{}
	}
	client, known := server.clients[address]
	if !known {
		if len(server.clients) >= maxClients {
			var oldest string
			for key, other := range server.clients {
				if oldest == "" || other.LastSeen.Before(server.clients[oldest].LastSeen) {
					oldest = key
				}
			}
			delete(server.clients, oldest)
		}
		client = &Client{Address: address, FirstSeen: now}
		server.clients[address] = client
	}
	client.LastSeen = now
	if connected {
		client.Connections++
		// A connection from outside the local network shows the blob port can be reached from the internet.
		if server.countPrivate || publicAddress(tcp.IP) {
			server.external++
			server.lastExternal = now
		}
	}
	client.Blobs += blobs
	client.Bytes += bytes
}

// Clients lists the peers that have connected, the most recent first.
func (server *Server) Clients() []Client {
	server.mutex.Lock()
	out := make([]Client, 0, len(server.clients))
	for _, client := range server.clients {
		out = append(out, *client)
	}
	server.mutex.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].LastSeen.After(out[j].LastSeen) })
	return out
}

func (server *Server) Stats() Stats {
	server.mutex.Lock()
	connections := len(server.connections)
	external, last := server.external, server.lastExternal
	server.mutex.Unlock()
	return Stats{Connections: connections, BlobsServed: server.blobsServed.Load(), BytesServed: server.bytesServed.Load(), ExternalConnections: external, LastExternal: last}
}

// Serve accepts connections until Close. It returns nil after a Close.
func (server *Server) Serve(listener net.Listener) error {
	server.mutex.Lock()
	if server.closed {
		server.mutex.Unlock()
		listener.Close()
		return nil
	}
	server.listener = listener
	server.mutex.Unlock()

	var backoff time.Duration
	for {
		conn, err := listener.Accept()
		if err != nil {
			server.mutex.Lock()
			closed := server.closed
			server.mutex.Unlock()
			if closed || errors.Is(err, net.ErrClosed) {
				return nil
			}
			// Out of file descriptors and the like: wait, do not spin.
			backoff = min(max(backoff*2, 5*time.Millisecond), time.Second)
			time.Sleep(backoff)
			continue
		}
		backoff = 0

		server.mutex.Lock()
		if server.closed || len(server.connections) >= server.maxConnections {
			server.mutex.Unlock()
			conn.Close()
			continue
		}
		server.connections[conn] = struct{}{}
		server.group.Add(1)
		server.mutex.Unlock()

		go server.handle(conn)
	}
}

// Close stops accepting, closes every connection and waits for them to end.
func (server *Server) Close() {
	server.mutex.Lock()
	server.closed = true
	if server.listener != nil {
		server.listener.Close()
	}
	for conn := range server.connections {
		conn.Close()
	}
	server.mutex.Unlock()
	server.group.Wait()
}

type request struct {
	RequestedBlobs []string `json:"requested_blobs"`
	RequestedBlob  string   `json:"requested_blob"`
	// A pointer, to tell absent from 0.
	BlobDataPaymentRate *float64 `json:"blob_data_payment_rate"`
}

func (server *Server) handle(conn net.Conn) {
	defer server.group.Done()
	defer func() {
		conn.Close()
		server.mutex.Lock()
		delete(server.connections, conn)
		server.mutex.Unlock()
	}()
	// One peer can send anything, and none of it may stop the program.
	defer func() { recover() }()
	server.note(conn, true, 0, 0)

	// Bounds how much is read for one request: the decoder reads ahead, so the budget is restored after each one.
	limited := &io.LimitedReader{R: conn, N: maxRequestBytes}
	decoder := json.NewDecoder(limited)

	for i := 0; i < maxRequestsPerConnection; i++ {
		conn.SetReadDeadline(time.Now().Add(server.requestTimeout))
		var call request
		// Typed decoding: a field of the wrong type is an error, never a panic. Any error ends the connection.
		if err := decoder.Decode(&call); err != nil {
			return
		}
		limited.N = maxRequestBytes

		if len(call.RequestedBlobs) > maxHashesPerRequest {
			return
		}

		reply := map[string]any{}
		if call.RequestedBlobs != nil {
			available := []string{}
			for _, hash := range call.RequestedBlobs {
				if server.store.Has(hash) {
					available = append(available, hash)
				}
			}
			reply["available_blobs"] = available
		}
		if call.BlobDataPaymentRate != nil {
			// Serving is free.
			reply["blob_data_payment_rate"] = "RATE_ACCEPTED"
		}

		var data []byte
		if call.RequestedBlob != "" {
			var ok bool
			data, ok = server.store.Get(call.RequestedBlob)
			if ok {
				reply["incoming_blob"] = map[string]any{"blob_hash": call.RequestedBlob, "length": len(data)}
			} else {
				data = nil
				reply["incoming_blob"] = map[string]any{"error": "Blob not found."}
			}
		}

		// No newline after the JSON: the raw blob follows it directly, and a reader that counts bytes would take the
		// newline as the first byte of the blob and fail its hash.
		encoded, err := json.Marshal(reply)
		if err != nil {
			return
		}
		conn.SetWriteDeadline(time.Now().Add(server.requestTimeout))
		if _, err := conn.Write(encoded); err != nil {
			return
		}
		if data != nil {
			if _, err := conn.Write(data); err != nil {
				return
			}
			server.note(conn, false, 1, int64(len(data)))
			server.blobsServed.Add(1)
			server.bytesServed.Add(int64(len(data)))
		}
	}
}

// publicAddress says whether an address is one the internet could have come from: not loopback, private, link-local
// or unspecified.
func publicAddress(ip net.IP) bool {
	return ip != nil && !ip.IsLoopback() && !ip.IsPrivate() && !ip.IsLinkLocalUnicast() && !ip.IsUnspecified() &&
		!ip.IsMulticast()
}
