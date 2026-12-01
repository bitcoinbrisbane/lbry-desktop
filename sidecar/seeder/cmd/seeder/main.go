// TEMPORARY: replaced by the daemon's seeder (bitcoinbrisbane/lbry-desktop#808, lbry-daemon).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"lbry/seeder/blobstore"
	"lbry/seeder/nodeid"
	"lbry/seeder/peer"
	"lbry/seeder/rpc"
)

func main() {
	defaultBlobDir, _ := blobstore.DefaultDirectory()
	listen := flag.String("listen", "127.0.0.1:5281", "address of the JSON-RPC server, loopback only")
	blobDir := flag.String("blob-dir", defaultBlobDir, "directory of the blobs")
	maxBytes := flag.Int64("max-bytes", 0, "most bytes the blobs may use, 0 for no limit")
	nodeIDFile := flag.String("node-id-file", "", "file of the DHT node ID (default: seeder_node_id next to the blob directory)")
	blobListen := flag.String("blob-listen", "", "address to serve blobs to other nodes on, for example 0.0.0.0:3334. Off unless set, because it opens the port to the internet")
	exitWithParent := flag.Bool("exit-with-parent", false, "exit when standard input closes, which is when the program that started it is gone")
	flag.Parse()

	if err := run(*listen, *blobDir, *maxBytes, *nodeIDFile, *blobListen, *exitWithParent); err != nil {
		fmt.Fprintln(os.Stderr, "seeder:", err)
		os.Exit(1)
	}
}

func run(listen, blobDir string, maxBytes int64, nodeIDFile, blobListen string, exitWithParent bool) error {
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

	// Serving blobs to other nodes is off unless asked for: it opens a port to the internet.
	var peerServer *peer.Server
	if blobListen != "" {
		blobListener, err := net.Listen("tcp", blobListen)
		if err != nil {
			return fmt.Errorf("--blob-listen: %w", err)
		}
		peerServer = peer.NewServer(store, peer.Options{})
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
