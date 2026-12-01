// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package blobclient

import (
	"bytes"
	"context"
	"crypto/sha512"
	"encoding/hex"
	"errors"
	"net"
	"strings"
	"testing"
	"time"

	"lbry/seeder/blobstore"
	"lbry/seeder/peer"
)

func hashOf(data []byte) string {
	sum := sha512.Sum384(data)
	return hex.EncodeToString(sum[:])
}

// serveStore runs the real blob server over a store and returns its address.
func serveStore(t *testing.T, blobs ...[]byte) string {
	t.Helper()
	store := blobstore.New(t.TempDir(), 1<<30)
	for _, data := range blobs {
		if err := store.Set(hashOf(data), data); err != nil {
			t.Fatal(err)
		}
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := peer.NewServer(store, peer.Options{})
	go server.Serve(listener)
	t.Cleanup(server.Close)
	return listener.Addr().String()
}

// serveScript runs a server that answers every connection with the given function, for peers that misbehave.
func serveScript(t *testing.T, script func(conn net.Conn)) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				buffer := make([]byte, 4096)
				conn.Read(buffer) // the request
				script(conn)
			}()
		}
	}()
	return listener.Addr().String()
}

func TestFetchesABlobFromTheRealServer(t *testing.T) {
	data := bytes.Repeat([]byte("lbry"), 1000)
	address := serveStore(t, data)
	got, err := (&Client{}).Fetch(context.Background(), address, hashOf(data), 0)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, data) {
		t.Fatal("the bytes differ")
	}
}

func TestFetchesAFullSizeBlob(t *testing.T) {
	data := bytes.Repeat([]byte{7, 8, 9}, blobstore.MaxBlobSize/3)
	address := serveStore(t, data)
	got, err := (&Client{}).Fetch(context.Background(), address, hashOf(data), 0)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("err %v, equal %v", err, bytes.Equal(got, data))
	}
}

func TestABlobThePeerDoesNotHaveIsNotFound(t *testing.T) {
	address := serveStore(t)
	_, err := (&Client{}).Fetch(context.Background(), address, hashOf([]byte("absent")), 0)
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("got %v", err)
	}
}

func TestBytesThatDoNotMatchTheHashAreRefused(t *testing.T) {
	real := []byte("the real blob")
	fake := []byte("the fake blob") // same length
	address := serveScript(t, func(conn net.Conn) {
		conn.Write([]byte(`{"incoming_blob":{"blob_hash":"` + hashOf(real) + `","length":13}}`))
		conn.Write(fake)
	})
	_, err := (&Client{}).Fetch(context.Background(), address, hashOf(real), 0)
	if !errors.Is(err, ErrBadBlob) {
		t.Fatalf("got %v", err)
	}
}

func TestAReplyForAnotherBlobIsRefused(t *testing.T) {
	data := []byte("data")
	address := serveScript(t, func(conn net.Conn) {
		conn.Write([]byte(`{"incoming_blob":{"blob_hash":"` + strings.Repeat("a", 96) + `","length":4}}data`))
	})
	_, err := (&Client{}).Fetch(context.Background(), address, hashOf(data), 0)
	if !errors.Is(err, ErrBadBlob) {
		t.Fatalf("got %v", err)
	}
}

func TestALengthAboveWhatWasAskedForIsRefusedBeforeReadingAnything(t *testing.T) {
	data := []byte("data")
	address := serveScript(t, func(conn net.Conn) {
		conn.Write([]byte(`{"incoming_blob":{"blob_hash":"` + hashOf(data) + `","length":9999999999}}`))
		// Never sends the bytes: a client that believed the length would wait for them.
		time.Sleep(5 * time.Second)
	})
	start := time.Now()
	_, err := (&Client{}).Fetch(context.Background(), address, hashOf(data), 100)
	if err == nil || time.Since(start) > 2*time.Second {
		t.Fatalf("got %v after %v", err, time.Since(start))
	}
}

func TestMoreBytesThanTheLengthIsRefused(t *testing.T) {
	data := []byte("data")
	address := serveScript(t, func(conn net.Conn) {
		conn.Write([]byte(`{"incoming_blob":{"blob_hash":"` + hashOf(data) + `","length":4}}datamore`))
	})
	_, err := (&Client{}).Fetch(context.Background(), address, hashOf(data), 0)
	if !errors.Is(err, ErrBadBlob) {
		t.Fatalf("got %v", err)
	}
}

func TestAReplyThatNeverEndsIsRefused(t *testing.T) {
	address := serveScript(t, func(conn net.Conn) {
		conn.Write([]byte(`{"incoming_blob":{"x":"`))
		junk := bytes.Repeat([]byte("a"), 4096)
		for i := 0; i < 100; i++ {
			if _, err := conn.Write(junk); err != nil {
				return
			}
		}
	})
	_, err := (&Client{}).Fetch(context.Background(), address, hashOf([]byte("x")), 0)
	if err == nil || !strings.Contains(err.Error(), "too long") {
		t.Fatalf("got %v", err)
	}
}

func TestNotJSONIsRefused(t *testing.T) {
	address := serveScript(t, func(conn net.Conn) { conn.Write([]byte("HTTP/1.1 200 OK\r\n\r\n")) })
	if _, err := (&Client{}).Fetch(context.Background(), address, hashOf([]byte("x")), 0); err == nil {
		t.Fatal("accepted")
	}
}

func TestAConnectionThatClosesEarlyFails(t *testing.T) {
	data := []byte("data")
	address := serveScript(t, func(conn net.Conn) {
		conn.Write([]byte(`{"incoming_blob":{"blob_hash":"` + hashOf(data) + `","length":4}}da`))
	})
	if _, err := (&Client{}).Fetch(context.Background(), address, hashOf(data), 0); err == nil {
		t.Fatal("accepted a short blob")
	}
}

func TestAStalledPeerEndsAtTheTimeout(t *testing.T) {
	address := serveScript(t, func(conn net.Conn) { time.Sleep(5 * time.Second) })
	start := time.Now()
	_, err := (&Client{Timeout: 200 * time.Millisecond}).Fetch(context.Background(), address, hashOf([]byte("x")), 0)
	if err == nil || time.Since(start) > 2*time.Second {
		t.Fatalf("got %v after %v", err, time.Since(start))
	}
}

func TestCancellingStopsAFetch(t *testing.T) {
	address := serveScript(t, func(conn net.Conn) { time.Sleep(5 * time.Second) })
	ctx, cancel := context.WithCancel(context.Background())
	go func() { time.Sleep(100 * time.Millisecond); cancel() }()
	start := time.Now()
	if _, err := (&Client{}).Fetch(ctx, address, hashOf([]byte("x")), 0); err == nil || time.Since(start) > 2*time.Second {
		t.Fatalf("got %v after %v", err, time.Since(start))
	}
}

func TestAnInvalidHashIsNotSent(t *testing.T) {
	if _, err := (&Client{}).Fetch(context.Background(), "127.0.0.1:1", "nothex", 0); err == nil {
		t.Fatal("accepted")
	}
}

func TestTheScannerFindsTheEndOfTheObjectWhateverTheChunking(t *testing.T) {
	text := `{"a":"}{\\\"","b":{"c":[1,{"d":"]"}]}}`
	for size := 1; size <= len(text)+3; size++ {
		input := text + "BLOB"
		var scanner objectScanner
		end := -1
		for offset := 0; offset < len(input) && end < 0; offset += size {
			stop := min(offset+size, len(input))
			if e, done, bad := scanner.feed([]byte(input[offset:stop])); bad {
				t.Fatalf("size %d: bad", size)
			} else if done {
				end = offset + e
			}
		}
		if end != len(text) {
			t.Fatalf("size %d: ended at %d, want %d", size, end, len(text))
		}
	}
}

func TestTheScannerRefusesWhatIsNotAnObject(t *testing.T) {
	var scanner objectScanner
	if _, _, bad := scanner.feed([]byte("[1]")); !bad {
		t.Fatal("accepted an array")
	}
}
