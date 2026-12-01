// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package peer

import (
	"bytes"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"lbry/seeder/blobstore"
)

func hashOf(data []byte) string {
	sum := sha512.Sum384(data)
	return hex.EncodeToString(sum[:])
}

type fixture struct {
	server  *Server
	store   *blobstore.Store
	address string
}

func start(t *testing.T, options Options) *fixture {
	t.Helper()
	store := blobstore.New(filepath.Join(t.TempDir(), "blobfiles"), 0)
	if err := store.Load(); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(store, options)
	done := make(chan struct{})
	go func() {
		server.Serve(listener)
		close(done)
	}()
	t.Cleanup(func() {
		server.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Error("Serve did not return after Close")
		}
	})
	return &fixture{server: server, store: store, address: listener.Addr().String()}
}

func (f *fixture) put(t *testing.T, data []byte) string {
	t.Helper()
	hash := hashOf(data)
	if err := f.store.Set(hash, data); err != nil {
		t.Fatal(err)
	}
	return hash
}

// A peer: it writes JSON and reads a JSON answer, then raw bytes when a blob is coming.
type client struct {
	conn net.Conn
	// Everything not read yet. A JSON decoder reads ahead, so whatever it took beyond one answer is put back in
	// front of the rest of the connection, and the raw bytes and the next answer are read from here.
	stream io.Reader
}

func (f *fixture) connect(t *testing.T) *client {
	t.Helper()
	conn, err := net.DialTimeout("tcp", f.address, 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return &client{conn: conn, stream: conn}
}

func (c *client) send(t *testing.T, raw string) {
	t.Helper()
	c.conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	if _, err := c.conn.Write([]byte(raw)); err != nil {
		t.Fatal(err)
	}
}

func (c *client) reply(t *testing.T) map[string]any {
	t.Helper()
	c.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	decoder := json.NewDecoder(c.stream)
	var out map[string]any
	if err := decoder.Decode(&out); err != nil {
		t.Fatalf("reading a reply: %v", err)
	}
	c.stream = io.MultiReader(decoder.Buffered(), c.stream)
	return out
}

// bytes reads the raw blob that follows a reply.
func (c *client) bytes(t *testing.T, length int) []byte {
	t.Helper()
	data := make([]byte, length)
	c.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := io.ReadFull(c.stream, data); err != nil {
		t.Fatalf("reading blob bytes: %v", err)
	}
	return data
}

// closed tells whether the server has hung up.
func (c *client) closed() bool {
	c.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var one [1]byte
	_, err := c.stream.Read(one[:])
	return err == io.EOF || (err != nil && !isTimeout(err))
}

func isTimeout(err error) bool {
	netErr, ok := err.(net.Error)
	return ok && netErr.Timeout()
}

func TestAvailableBlobsAndThePaymentRate(t *testing.T) {
	f := start(t, Options{})
	held := f.put(t, []byte("held blob"))
	missing := hashOf([]byte("not held"))

	c := f.connect(t)
	c.send(t, `{"requested_blobs":["`+held+`","`+missing+`","not a hash"],"blob_data_payment_rate":0.0}`)
	reply := c.reply(t)

	available, _ := reply["available_blobs"].([]any)
	if len(available) != 1 || available[0] != held {
		t.Fatalf("available: %v", reply["available_blobs"])
	}
	if reply["blob_data_payment_rate"] != "RATE_ACCEPTED" {
		t.Fatalf("rate: %v", reply["blob_data_payment_rate"])
	}
}

func TestNothingAvailableIsAnEmptyListNotMissing(t *testing.T) {
	f := start(t, Options{})
	c := f.connect(t)
	c.send(t, `{"requested_blobs":["`+hashOf([]byte("x"))+`"]}`)
	reply := c.reply(t)
	list, ok := reply["available_blobs"].([]any)
	if !ok || len(list) != 0 {
		t.Fatalf("%v", reply)
	}
}

func TestDownloadsABlobAsJSONThenRawBytes(t *testing.T) {
	f := start(t, Options{})
	data := bytes.Repeat([]byte("blob data "), 5000)
	hash := f.put(t, data)

	c := f.connect(t)
	c.send(t, `{"requested_blob":"`+hash+`"}`)
	reply := c.reply(t)
	incoming, _ := reply["incoming_blob"].(map[string]any)
	if incoming["blob_hash"] != hash || int(incoming["length"].(float64)) != len(data) {
		t.Fatalf("%v", reply)
	}
	got := c.bytes(t, len(data))
	if hashOf(got) != hash {
		t.Fatal("the bytes do not match the hash")
	}
	// The server counts a blob just after its last byte is written, which can be after the client has read it.
	deadline := time.Now().Add(2 * time.Second)
	for f.server.Stats().BlobsServed < 1 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if stats := f.server.Stats(); stats.BlobsServed != 1 || stats.BytesServed != int64(len(data)) {
		t.Fatalf("%+v", stats)
	}
}

// The raw blob must follow the JSON with nothing between: a reader that counts bytes takes any newline for blob data.
func TestNothingSeparatesTheJSONFromTheBlobBytes(t *testing.T) {
	f := start(t, Options{})
	data := []byte("exact bytes")
	hash := f.put(t, data)

	c := f.connect(t)
	c.send(t, `{"requested_blob":"`+hash+`"}`)
	c.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var wire []byte
	buffer := make([]byte, 4096)
	for !bytes.HasSuffix(wire, data) {
		n, err := c.conn.Read(buffer)
		wire = append(wire, buffer[:n]...)
		if err != nil {
			break
		}
	}
	end := bytes.LastIndexByte(wire[:len(wire)-len(data)], '}')
	if end < 0 || !bytes.Equal(wire[end+1:], data) {
		t.Fatalf("between the JSON and the blob: %q", wire[end+1:])
	}
}

func TestTwoRequestsInOneWriteAreBothAnswered(t *testing.T) {
	f := start(t, Options{})
	a := f.put(t, []byte("first"))
	b := f.put(t, []byte("second"))

	c := f.connect(t)
	c.send(t, `{"requested_blob":"`+a+`"}{"requested_blob":"`+b+`"}`)
	for _, want := range []string{"first", "second"} {
		reply := c.reply(t)
		length := int(reply["incoming_blob"].(map[string]any)["length"].(float64))
		if got := string(c.bytes(t, length)); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	}
}

func TestABlobNotHeldIsAnErrorAndTheConnectionStaysUsable(t *testing.T) {
	f := start(t, Options{})
	held := f.put(t, []byte("held"))
	c := f.connect(t)

	for _, hash := range []string{hashOf([]byte("not held")), "../../etc/passwd", "ABC"} {
		c.send(t, `{"requested_blob":"`+hash+`"}`)
		incoming, _ := c.reply(t)["incoming_blob"].(map[string]any)
		if incoming["error"] != "Blob not found." || incoming["length"] != nil {
			t.Fatalf("%q: %v", hash, incoming)
		}
	}
	c.send(t, `{"requested_blobs":["`+held+`"]}`)
	if list := c.reply(t)["available_blobs"].([]any); len(list) != 1 {
		t.Fatal("the connection stopped working")
	}
	if f.server.Stats().BlobsServed != 0 {
		t.Fatal("something was served that is not held")
	}
}

// What the Python daemon's panics were made of: each of these must close the connection and leave the server up.
func TestBadRequestsCloseTheConnectionAndNeverStopTheServer(t *testing.T) {
	f := start(t, Options{})
	hash := f.put(t, []byte("held"))
	tooMany := `{"requested_blobs":["` + strings.Repeat(hash+`","`, maxHashesPerRequest) + hash + `"]}`

	for name, raw := range map[string]string{
		"not JSON":             `this is not json`,
		"a JSON array":         `[1,2,3]`,
		"a number":             "5\n",
		"blobs not a list":     `{"requested_blobs":"abc"}`,
		"blobs of numbers":     `{"requested_blobs":[1,2]}`,
		"blob not a string":    `{"requested_blob":5}`,
		"rate not a number":    `{"blob_data_payment_rate":"free"}`,
		"half a request":       `{"requested_blobs":[`,
		"too many hashes":      tooMany,
		"an oversized request": `{"requested_blob":"` + strings.Repeat("a", maxRequestBytes+10) + `"}`,
	} {
		c := f.connect(t)
		// Half a request has no end; close our side so the server sees the end of the data.
		c.send(t, raw)
		if tcp, ok := c.conn.(*net.TCPConn); ok && name == "half a request" {
			tcp.CloseWrite()
		}
		if !c.closed() {
			t.Errorf("%s: the connection stayed open", name)
		}
	}

	// Still up, and still serving.
	c := f.connect(t)
	c.send(t, `{"requested_blobs":["`+hash+`"]}`)
	if list := c.reply(t)["available_blobs"].([]any); len(list) != 1 {
		t.Fatal("the server stopped serving")
	}
}

func TestConnectionsAreCapped(t *testing.T) {
	f := start(t, Options{MaxConnections: 2})
	first := f.connect(t)
	second := f.connect(t)
	// Make sure the server has both before the third arrives.
	first.send(t, `{"requested_blobs":[]}`)
	first.reply(t)
	second.send(t, `{"requested_blobs":[]}`)
	second.reply(t)

	third := f.connect(t)
	if !third.closed() {
		t.Fatal("a third connection was kept")
	}
	// A place frees up when one leaves.
	first.conn.Close()
	deadline := time.Now().Add(2 * time.Second)
	for f.server.Stats().Connections > 1 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	fourth := f.connect(t)
	fourth.send(t, `{"requested_blobs":[]}`)
	fourth.reply(t)
}

func TestAnIdleConnectionIsClosed(t *testing.T) {
	f := start(t, Options{RequestTimeout: 100 * time.Millisecond})
	c := f.connect(t)
	if !c.closed() {
		t.Fatal("an idle connection was kept")
	}
}

func TestAHalfSentRequestIsClosedAfterTheTimeout(t *testing.T) {
	f := start(t, Options{RequestTimeout: 100 * time.Millisecond})
	c := f.connect(t)
	c.send(t, `{"requested_blob":"`)
	if !c.closed() {
		t.Fatal("a stalled request kept the connection")
	}
}

func TestCloseEndsOpenConnectionsAndServe(t *testing.T) {
	f := start(t, Options{})
	c := f.connect(t)
	c.send(t, `{"requested_blobs":[]}`)
	c.reply(t)

	f.server.Close()
	if !c.closed() {
		t.Fatal("Close left a connection open")
	}
	if _, err := net.DialTimeout("tcp", f.address, 500*time.Millisecond); err == nil {
		t.Fatal("still accepting after Close")
	}
}

func TestClientsListsWhoConnectedAndWhatTheyTook(t *testing.T) {
	f := start(t, Options{})
	data := bytes.Repeat([]byte("x"), 3000)
	hash := f.put(t, data)

	idle := f.connect(t) // connects and asks for nothing
	_ = idle
	c := f.connect(t)
	c.send(t, `{"requested_blob":"`+hash+`"}`)
	c.reply(t)
	c.bytes(t, len(data))

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if clients := f.server.Clients(); len(clients) == 1 && clients[0].Blobs == 1 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	clients := f.server.Clients()
	// Both connections come from 127.0.0.1: one entry, by address and not by port.
	if len(clients) != 1 || clients[0].Address != "127.0.0.1" || clients[0].Connections != 2 || clients[0].Blobs != 1 || clients[0].Bytes != int64(len(data)) {
		t.Fatalf("%+v", clients)
	}
	if clients[0].LastSeen.Before(clients[0].FirstSeen) {
		t.Fatalf("%+v", clients[0])
	}
}

func TestClientsAreBounded(t *testing.T) {
	server := NewServer(blobstore.New(t.TempDir(), 0), Options{})
	for i := 0; i < maxClients+50; i++ {
		a, b := net.Pipe()
		// A pipe has no TCP address, so give the note a conn that reports one.
		server.note(fakeConn{Conn: a, addr: &net.TCPAddr{IP: net.IPv4(10, byte(i/250), byte(i%250), 1), Port: 1}}, true, 0, 0)
		a.Close()
		b.Close()
	}
	if n := len(server.Clients()); n != maxClients {
		t.Fatalf("%d clients kept, want %d", n, maxClients)
	}
}

type fakeConn struct {
	net.Conn
	addr net.Addr
}

func (c fakeConn) RemoteAddr() net.Addr { return c.addr }

func TestOnlyAConnectionFromOutsideTheLocalNetworkCountsAsReachable(t *testing.T) {
	// The test connects from 127.0.0.1, which is not outside: it must not count.
	local := start(t, Options{})
	local.connect(t)
	time.Sleep(50 * time.Millisecond)
	if stats := local.server.Stats(); stats.ExternalConnections != 0 || !stats.LastExternal.IsZero() {
		t.Fatalf("%+v", stats)
	}

	// On a private network (or a test) every connection counts.
	private := start(t, Options{CountPrivate: true})
	private.connect(t)
	deadline := time.Now().Add(2 * time.Second)
	for private.server.Stats().ExternalConnections < 1 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if stats := private.server.Stats(); stats.ExternalConnections != 1 || stats.LastExternal.IsZero() {
		t.Fatalf("%+v", stats)
	}
}

func TestPublicAddress(t *testing.T) {
	for address, want := range map[string]bool{
		"8.8.8.8": true, "203.0.113.5": true, "2606:4700::1111": true,
		"127.0.0.1": false, "10.1.2.3": false, "192.168.1.5": false, "172.16.0.1": false,
		"169.254.1.1": false, "0.0.0.0": false, "224.0.0.1": false, "::1": false, "fe80::1": false, "fd00::1": false,
	} {
		if got := publicAddress(net.ParseIP(address)); got != want {
			t.Errorf("%s: got %v, want %v", address, got, want)
		}
	}
	if publicAddress(nil) {
		t.Error("nil is not public")
	}
}
