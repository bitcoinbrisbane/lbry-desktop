// TEMPORARY: replaced by the daemon's own blob RPCs (bitcoinbrisbane/lbry-desktop#808, lbry-daemon).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package rpc

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sort"

	"lbry/seeder/blobstore"
	"lbry/seeder/pin"
	"lbry/seeder/reflector"
)

const (
	maxRequestBytes = 1 << 20 // 1 MiB: requests are small, so anything bigger is a mistake or an attack
	defaultPageSize = 20
	maxPageSize     = 1000
)

// JSON-RPC 2.0 error codes.
const (
	codeParse          = -32700
	codeInvalidRequest = -32600
	codeMethodNotFound = -32601
	codeInvalidParams  = -32602
	codeInternal       = -32603
	codeNotSeeding     = -32000 // the request is fine, but the seeder cannot do it now
)

// Pinner starts and reports on pins. The pin package's Pinner is one; it is an interface so the server can be
// tested without peers.
type Pinner interface {
	Start(sdHash string, hints []string) (pin.Job, error)
	List() []pin.Job
}

// Reflecting starts and reports on reflections. The reflector package's Reflector is one.
type Reflecting interface {
	Start(sdHash string) (reflector.Job, error)
	List() []reflector.Job
}

// Server is the seeder's local JSON-RPC server. It answers only requests that carry the admin credentials.
type Server struct {
	store    *blobstore.Store
	nodeID   [48]byte
	username [sha256.Size]byte // hashed, so comparing them takes the same time whatever their length
	password [sha256.Size]byte
	stop     func()
	serving  func() map[string]any
	dht      func() map[string]any
	pinner   Pinner
	reflect  Reflecting
	peers    func() map[string]any
	reach    func() map[string]any
}

// SetDHT tells status how the DHT node is doing. Without it status says it is not on the DHT.
func (server *Server) SetDHT(dht func() map[string]any) {
	server.dht = dht
}

// SetPinner turns on blob_pin. Without it pinning says seeding is off, because peers are found through the DHT.
func (server *Server) SetPinner(pinner Pinner) {
	server.pinner = pinner
}

// SetReflector turns on blob_reflect. Without it reflecting says no reflector servers are set.
func (server *Server) SetReflector(reflect Reflecting) {
	server.reflect = reflect
}

// SetReachability tells status whether the blob and DHT ports have been reached from outside. Without it both are off.
func (server *Server) SetReachability(reach func() map[string]any) {
	server.reach = reach
}

// SetPeers tells peers what to list: the nodes the DHT knows and the peers that have connected.
func (server *Server) SetPeers(peers func() map[string]any) {
	server.peers = peers
}

// SetServing tells status how the blob server is doing. Without it status says it is not serving.
func (server *Server) SetServing(serving func() map[string]any) {
	server.serving = serving
}

// NewServer makes a server. Credentials are required: an empty username or password would let anyone in. stop is
// called after the stop method answers.
func NewServer(store *blobstore.Store, nodeID [48]byte, username, password string, stop func()) *Server {
	return &Server{
		store:    store,
		nodeID:   nodeID,
		username: sha256.Sum256([]byte(username)),
		password: sha256.Sum256([]byte(password)),
		stop:     stop,
	}
}

type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type response struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

func (server *Server) authorised(request *http.Request) bool {
	username, password, ok := request.BasicAuth()
	if !ok {
		return false
	}
	usernameHash := sha256.Sum256([]byte(username))
	passwordHash := sha256.Sum256([]byte(password))
	// Both are always compared, so a wrong username takes as long as a wrong password.
	usernameOK := subtle.ConstantTimeCompare(usernameHash[:], server.username[:])
	passwordOK := subtle.ConstantTimeCompare(passwordHash[:], server.password[:])
	return usernameOK&passwordOK == 1
}

// Handler serves POST requests with a JSON-RPC body.
func (server *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !server.authorised(r) {
			w.Header().Set("WWW-Authenticate", `Basic realm="seeder"`)
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", http.MethodPost)
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}

		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestBytes))
		if err != nil {
			http.Error(w, "Request too large", http.StatusRequestEntityTooLarge)
			return
		}
		var call request
		if err := json.Unmarshal(body, &call); err != nil {
			reply(w, response{Error: &rpcError{codeParse, "Parse error"}})
			return
		}
		if call.Method == "" {
			reply(w, response{ID: call.ID, Error: &rpcError{codeInvalidRequest, "Invalid request"}})
			return
		}

		result, rpcErr := server.call(call.Method, call.Params)
		out := response{ID: call.ID, Result: result, Error: rpcErr}
		if rpcErr != nil {
			out.Result = nil
		}
		reply(w, out)
		if call.Method == "stop" && rpcErr == nil && server.stop != nil {
			go server.stop()
		}
	})
}

func reply(w http.ResponseWriter, out response) {
	out.JSONRPC = "2.0"
	if out.ID == nil {
		out.ID = json.RawMessage("null")
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(out)
}

func (server *Server) call(method string, params json.RawMessage) (any, *rpcError) {
	switch method {
	case "status":
		serving := map[string]any{"listening": false}
		if server.serving != nil {
			serving = server.serving()
		}
		dht := map[string]any{"listening": false}
		if server.dht != nil {
			dht = server.dht()
		}
		reachability := map[string]any{"tcp": map[string]any{"state": "off"}, "udp": map[string]any{"state": "off"}}
		if server.reach != nil {
			reachability = server.reach()
		}
		return map[string]any{
			"reachability": reachability,
			"blobs":        server.store.Count(),
			"size_bytes":   server.store.Size(),
			"limit_bytes":  server.store.Limit(),
			"pinned":       len(server.store.PinnedStreams()),
			"pinned_bytes": server.store.PinnedBytes(),
			"node_id":      hex.EncodeToString(server.nodeID[:]),
			"serving":      serving,
			"dht":          dht,
		}, nil

	case "blob_list":
		var p struct {
			Page     int `json:"page"`
			PageSize int `json:"page_size"`
		}
		if !decodeParams(params, &p) || p.Page < 0 || p.PageSize < 0 {
			return nil, &rpcError{codeInvalidParams, "Invalid params"}
		}
		if p.Page == 0 {
			p.Page = 1
		}
		if p.PageSize == 0 {
			p.PageSize = defaultPageSize
		}
		if p.PageSize > maxPageSize {
			p.PageSize = maxPageSize
		}
		hashes := server.store.Hashes()
		sort.Strings(hashes) // the same order every time, so paging does not repeat or skip
		start := min((p.Page-1)*p.PageSize, len(hashes))
		end := min(start+p.PageSize, len(hashes))
		return map[string]any{
			"items":       hashes[start:end],
			"page":        p.Page,
			"page_size":   p.PageSize,
			"total_items": len(hashes),
			"total_pages": (len(hashes) + p.PageSize - 1) / p.PageSize,
		}, nil

	case "blob_delete":
		var p struct {
			BlobHash string `json:"blob_hash"`
		}
		if !decodeParams(params, &p) || !blobstore.ValidHash(p.BlobHash) {
			return nil, &rpcError{codeInvalidParams, "blob_hash must be 96 lower case hex characters"}
		}
		deleted, err := server.store.Delete(p.BlobHash)
		if errors.Is(err, blobstore.ErrPinned) {
			return nil, &rpcError{codeInvalidParams, "The blob is pinned: unpin its stream first"}
		}
		if err != nil {
			return nil, &rpcError{codeInternal, "Could not delete the blob"}
		}
		if !deleted {
			return nil, &rpcError{codeInvalidParams, "Blob not found"}
		}
		return "Deleted " + p.BlobHash, nil

	case "blob_clean":
		return server.store.Clean(), nil

	case "blob_pin":
		var p struct {
			SDHash string   `json:"sd_hash"`
			Peers  []string `json:"peers"`
		}
		if !decodeParams(params, &p) {
			return nil, &rpcError{codeInvalidParams, "Invalid params"}
		}
		if server.pinner == nil {
			return nil, &rpcError{codeNotSeeding, "Pinning needs seeding to be on"}
		}
		job, err := server.pinner.Start(p.SDHash, p.Peers)
		switch {
		case errors.Is(err, pin.ErrTooMany), errors.Is(err, pin.ErrClosed):
			return nil, &rpcError{codeNotSeeding, err.Error()}
		case err != nil:
			return nil, &rpcError{codeInvalidParams, err.Error()}
		}
		return job, nil

	case "blob_unpin":
		var p struct {
			SDHash string `json:"sd_hash"`
		}
		if !decodeParams(params, &p) || !blobstore.ValidHash(p.SDHash) {
			return nil, &rpcError{codeInvalidParams, "sd_hash must be 96 lower case hex characters"}
		}
		unpinned, err := server.store.UnpinStream(p.SDHash)
		if err != nil {
			return nil, &rpcError{codeInternal, "Could not save the pins"}
		}
		if !unpinned {
			return nil, &rpcError{codeInvalidParams, "That stream is not pinned"}
		}
		return "Unpinned " + p.SDHash, nil

	case "blob_pinned":
		return server.store.PinnedStreams(), nil

	case "peers":
		if server.peers == nil {
			return map[string]any{"nodes": []any{}, "clients": []any{}}, nil
		}
		return server.peers(), nil

	case "blob_reflect":
		var p struct {
			SDHash string `json:"sd_hash"`
		}
		if !decodeParams(params, &p) {
			return nil, &rpcError{codeInvalidParams, "Invalid params"}
		}
		if server.reflect == nil {
			return nil, &rpcError{codeNotSeeding, reflector.ErrNoServers.Error()}
		}
		job, err := server.reflect.Start(p.SDHash)
		switch {
		case errors.Is(err, reflector.ErrInvalidHash), errors.Is(err, reflector.ErrNotHeld):
			return nil, &rpcError{codeInvalidParams, err.Error()}
		case err != nil:
			return nil, &rpcError{codeNotSeeding, err.Error()}
		}
		return job, nil

	case "blob_reflect_list":
		if server.reflect == nil {
			return []reflector.Job{}, nil
		}
		return server.reflect.List(), nil

	case "blob_pin_list":
		if server.pinner == nil {
			return []pin.Job{}, nil
		}
		return server.pinner.List(), nil

	case "stop":
		return "Shutting down", nil
	}
	return nil, &rpcError{codeMethodNotFound, "Method not found"}
}

// decodeParams reads a params object. Missing or null params are an empty object, as the daemon treats them.
func decodeParams(raw json.RawMessage, into any) bool {
	if len(raw) == 0 || string(raw) == "null" {
		return true
	}
	return json.Unmarshal(raw, into) == nil
}
