// TEMPORARY: replaced by the daemon's seeder (bitcoinbrisbane/lbry-desktop#808, lbry-daemon).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package main

import (
	"context"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"lbry/seeder/announce"
	"lbry/seeder/blobclient"
	"lbry/seeder/blobstore"
	"lbry/seeder/dht"
	"lbry/seeder/nodeid"
	"lbry/seeder/peer"
	"lbry/seeder/pin"
	"lbry/seeder/reach"
	"lbry/seeder/reflector"
	"lbry/seeder/rpc"
)

func main() {
	defaultBlobDir, _ := blobstore.DefaultDirectory()
	listen := flag.String("listen", "127.0.0.1:5281", "address of the JSON-RPC server, loopback only")
	blobDir := flag.String("blob-dir", defaultBlobDir, "directory of the blobs")
	maxBytes := flag.Int64("max-bytes", 0, "most bytes the blobs may use, 0 for no limit")
	nodeIDFile := flag.String("node-id-file", "", "file of the DHT node ID (default: seeder_node_id next to the blob directory)")
	blobListen := flag.String("blob-listen", "", "address to serve blobs to other nodes on, for example 0.0.0.0:3334. Off unless set, because it opens the port to the internet")
	reflectors := flag.String("reflectors", "", "comma separated host:port reflector servers that blob_reflect pushes streams to. None unless set: nothing is sent to anyone by default")
	dhtListen := flag.String("dht-listen", "", "UDP address to join the DHT on, for example 0.0.0.0:4445, so other nodes can find the blobs. Needs --blob-listen. Off unless set")
	dhtSeeds := flag.String("dht-seeds", strings.Join(dht.DefaultSeeds, ","), "the nodes to start from, separated by commas")
	dhtAllowPrivate := flag.Bool("dht-allow-private", false, "accept nodes and blob peers on private and loopback addresses, for a private network or a test. Off: a peer could point others at an address inside someone's network")
	exitWithParent := flag.Bool("exit-with-parent", false, "exit when standard input closes, which is when the program that started it is gone")
	flag.Parse()

	if err := run(*listen, *blobDir, *maxBytes, *nodeIDFile, *blobListen, *dhtListen, *dhtSeeds, *reflectors, *dhtAllowPrivate, *exitWithParent); err != nil {
		fmt.Fprintln(os.Stderr, "seeder:", err)
		os.Exit(1)
	}
}

func run(listen, blobDir string, maxBytes int64, nodeIDFile, blobListen, dhtListen, dhtSeeds, reflectors string, dhtAllowPrivate, exitWithParent bool) error {
	username, password := os.Getenv("ADMIN_USERNAME"), os.Getenv("ADMIN_PASSWORD")
	if username == "" || password == "" {
		return errors.New("ADMIN_USERNAME and ADMIN_PASSWORD must be set")
	}
	if blobDir == "" {
		return errors.New("no blob directory, pass --blob-dir")
	}
	if maxBytes < 0 {
		return errors.New("--max-bytes cannot be negative")
	}
	host, _, err := net.SplitHostPort(listen)
	if err != nil {
		return fmt.Errorf("--listen: %w", err)
	}
	if ip := net.ParseIP(host); host != "localhost" && (ip == nil || !ip.IsLoopback()) {
		return errors.New("--listen must be a loopback address: the seeder is local to the app")
	}

	store := blobstore.New(blobDir, maxBytes)
	// Next to the blob directory, like the node ID, so it is never taken for a blob.
	store.SetPinFile(filepath.Join(filepath.Dir(filepath.Clean(blobDir)), "seeder_pins.json"))
	if err := store.Load(); err != nil {
		return fmt.Errorf("blob directory: %w", err)
	}
	if nodeIDFile == "" {
		nodeIDFile = filepath.Join(filepath.Dir(filepath.Clean(blobDir)), "seeder_node_id")
	}
	id, err := nodeid.Load(nodeIDFile)
	if err != nil {
		return fmt.Errorf("node ID: %w", err)
	}

	stopped := make(chan struct{})
	var once sync.Once
	stop := func() { once.Do(func() { close(stopped) }) }
	rpcServer := rpc.NewServer(store, id, username, password, stop)

	if dhtListen != "" && blobListen == "" {
		return errors.New("--dht-listen needs --blob-listen: announcing blobs that nobody can fetch helps no one")
	}

	// Serving blobs to other nodes is off unless asked for: it opens a port to the internet.
	var peerServer *peer.Server
	var blobPort int
	if blobListen != "" {
		blobListener, err := net.Listen("tcp", blobListen)
		if err != nil {
			return fmt.Errorf("--blob-listen: %w", err)
		}
		blobPort = blobListener.Addr().(*net.TCPAddr).Port
		peerServer = peer.NewServer(store, peer.Options{CountPrivate: dhtAllowPrivate})
		go peerServer.Serve(blobListener)
		defer peerServer.Close()
		fmt.Println("Serving blobs on", blobListener.Addr())
		rpcServer.SetServing(func() map[string]any {
			stats := peerServer.Stats()
			return map[string]any{
				"listening":    true,
				"address":      blobListener.Addr().String(),
				"connections":  stats.Connections,
				"blobs_served": stats.BlobsServed,
				"bytes_served": stats.BytesServed,
			}
		})
	}

	// Reflecting pushes a stream to the servers named, and only when blob_reflect is called.
	var reflectServers []string
	for _, server := range strings.Split(reflectors, ",") {
		if server = strings.TrimSpace(server); server != "" {
			reflectServers = append(reflectServers, server)
		}
	}
	if err := reflector.ValidServers(reflectServers); err != nil {
		return fmt.Errorf("--reflectors: %w", err)
	}
	if len(reflectServers) > 0 {
		reflecting := &reflector.Reflector{Store: store, Servers: reflectServers}
		defer reflecting.Close()
		rpcServer.SetReflector(reflecting)
	}

	// The DHT node, once it has started (nil while the DHT is off).
	var dhtNode *dht.Node

	// Whether the ports have been reached from outside, from what has actually reached them. Never "closed": nobody
	// may have tried yet, so the answers are reachable, unknown and off.
	rpcServer.SetReachability(func() map[string]any {
		now := time.Now()
		tcp := map[string]any{"state": reach.State(false, 0, time.Time{}, now)}
		if peerServer != nil {
			stats := peerServer.Stats()
			tcp = map[string]any{
				"state":     reach.State(true, stats.ExternalConnections, stats.LastExternal, now),
				"inbound":   stats.ExternalConnections,
				"last_seen": stats.LastExternal,
			}
		}
		udp := map[string]any{"state": reach.State(false, 0, time.Time{}, now)}
		if dhtNode != nil {
			count, last := dhtNode.Inbound()
			udp = map[string]any{"state": reach.State(true, count, last, now), "inbound": count, "last_seen": last}
		}
		return map[string]any{"tcp": tcp, "udp": udp}
	})

	// What the Peers page shows: who has connected for blobs, and the nodes the DHT knows.
	rpcServer.SetPeers(func() map[string]any {
		clients := []peer.Client{}
		if peerServer != nil {
			clients = peerServer.Clients()
			if len(clients) > 100 {
				clients = clients[:100]
			}
		}
		nodes := []map[string]any{}
		if dhtNode != nil {
			for _, known := range dhtNode.Nodes(200) {
				nodes = append(nodes, map[string]any{
					"id":        hex.EncodeToString(known.ID[:]),
					"address":   net.JoinHostPort(known.IP.String(), strconv.Itoa(known.UDPPort)),
					"last_seen": known.LastSeen,
				})
			}
		}
		return map[string]any{"nodes": nodes, "clients": clients}
	})

	// Joining the DHT is off unless asked for as well: it makes this node known to the whole network.
	if dhtListen != "" {
		var seeds []string
		for _, seed := range strings.Split(dhtSeeds, ",") {
			if seed = strings.TrimSpace(seed); seed != "" {
				seeds = append(seeds, seed)
			}
		}
		node := dht.New(dht.Config{ID: dht.ID(id), Listen: dhtListen, Seeds: seeds, AllowPrivate: dhtAllowPrivate})
		if err := node.Start(); err != nil {
			return err
		}
		defer node.Close()
		dhtNode = node
		fmt.Println("DHT listening on", node.Addr())

		pinner := &pin.Pinner{Store: store, Finder: node, Fetcher: &blobclient.Client{}}
		defer pinner.Close()
		rpcServer.SetPinner(pinner)

		announcer := &announce.Announcer{Node: node, Store: store, TCPPort: blobPort}
		// A pinned stream is announced when it arrives, not at the next hourly round.
		pinner.OnStored = announcer.Trigger
		announcing, stopAnnouncing := context.WithCancel(context.Background())
		defer stopAnnouncing()
		go announcer.Run(announcing)
		rpcServer.SetDHT(func() map[string]any {
			stats, status := node.Stats(), announcer.Status()
			return map[string]any{
				"listening":      true,
				"address":        node.Addr().String(),
				"connected":      status.Connected,
				"nodes":          stats.Nodes,
				"values_stored":  stats.Values,
				"announced":      stats.Announced,
				"rounds":         status.Rounds,
				"last_announced": status.LastAnnounced,
				"last_failed":    status.LastFailed,
				"last_round":     status.LastRound,
			}
		})
	}

	server := &http.Server{
		Addr:              listen,
		Handler:           rpcServer.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
	}
	listener, err := net.Listen("tcp", listen)
	if err != nil {
		return err
	}
	fmt.Println("Seeder listening on", listener.Addr())

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	go func() {
		select {
		case <-signals:
			stop()
		case <-stopped:
		}
	}()
	if exitWithParent {
		// The app keeps our standard input open for as long as it runs. If it crashes the pipe closes, and without
		// this we would stay behind holding the port.
		go func() {
			io.Copy(io.Discard, os.Stdin)
			stop()
		}()
	}
	go func() {
		<-stopped
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		server.Shutdown(ctx)
	}()

	if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
