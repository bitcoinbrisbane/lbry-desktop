// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package reflector

import (
	"bytes"
	"context"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"lbry/seeder/blobstore"
)

func hashOf(data []byte) string {
	sum := sha512.Sum384(data)
	return hex.EncodeToString(sum[:])
}

type stream struct {
	sdHash string
	sd     []byte
	blobs  map[string][]byte
	order  []string
}

func makeStream(t *testing.T, count int) stream {
	t.Helper()
	s := stream{blobs: map[string][]byte{}}
	var entries []map[string]any
	for i := 0; i < count; i++ {
		data := bytes.Repeat([]byte{byte(i + 1)}, 1000+i)
		hash := hashOf(data)
		s.blobs[hash] = data
		s.order = append(s.order, hash)
		entries = append(entries, map[string]any{"blob_hash": hash, "length": len(data), "blob_num": i})
	}
	entries = append(entries, map[string]any{"length": 0, "blob_num": count})
	s.sd, _ = json.Marshal(map[string]any{"blobs": entries})
	s.sdHash = hashOf(s.sd)
	return s
}

func storeWith(t *testing.T, s stream, skip ...string) *blobstore.Store {
	t.Helper()
	store := blobstore.New(t.TempDir(), 0)
	if err := store.Load(); err != nil {
		t.Fatal(err)
	}
	store.Set(s.sdHash, s.sd)
	skipped := map[string]bool{}
	for _, hash := range skip {
		skipped[hash] = true
	}
	for hash, data := range s.blobs {
		if !skipped[hash] {
			store.Set(hash, data)
		}
	}
	return store
}

// testServer is a reflector written to the protocol: a handshake, then a descriptor, then the blobs it asks for.
type testServer struct {
	address string
	mutex   sync.Mutex
	have    map[string][]byte // what it holds
	sdSeen  int
	// needed is what it asks for after the descriptor; nil means everything the descriptor lists.
	needed []string
	// misbehave changes what it does, for the failure tests.
	reply func(step string) (answer string, ok bool)
}

func startServer(t *testing.T, have map[string][]byte) *testServer {
	t.Helper()
	server := &testServer{have: have}
	if server.have == nil {
		server.have = map[string][]byte{}
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server.address = listener.Addr().String()
	t.Cleanup(func() { listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go server.handle(conn)
		}
	}()
	return server
}

func (server *testServer) holds(hash string) bool {
	server.mutex.Lock()
	defer server.mutex.Unlock()
	_, ok := server.have[hash]
	return ok
}

func (server *testServer) handle(conn net.Conn) {
	defer conn.Close()
	reader := &objectReader{r: conn}
	read := func() map[string]any {
		raw, err := reader.next()
		if err != nil {
			return nil
		}
		var out map[string]any
		json.Unmarshal(raw, &out)
		return out
	}
	say := func(step, fallback string) bool {
		if server.reply != nil {
			if answer, ok := server.reply(step); ok {
				conn.Write([]byte(answer))
				return answer != ""
			}
		}
		conn.Write([]byte(fallback))
		return true
	}
	// raw reads exactly n bytes that follow a request, taking what the object reader has already buffered first.
	raw := func(n int) []byte {
		data := make([]byte, 0, n)
		take := min(n, len(reader.pending))
		data = append(data, reader.pending[:take]...)
		reader.pending = reader.pending[take:]
		if len(data) < n {
			rest := make([]byte, n-len(data))
			if _, err := io.ReadFull(conn, rest); err != nil {
				return nil
			}
			data = append(data, rest...)
		}
		return data
	}

	if hello := read(); hello == nil || hello["version"] != float64(1) {
		return
	}
	say("handshake", `{"version":1}`)

	request := read()
	if request == nil {
		return
	}
	sdHash, _ := request["sd_blob_hash"].(string)
	size := int(request["sd_blob_size"].(float64))
	var needed []string
	_, haveSD := server.have[sdHash]
	if haveSD {
		needed = server.needed
		say("descriptor", `{"send_sd_blob":false,"needed_blobs":`+listJSON(needed)+`}`)
	} else {
		say("descriptor", `{"send_sd_blob":true}`)
		sd := raw(size)
		if sd == nil || hashOf(sd) != sdHash {
			return
		}
		server.mutex.Lock()
		server.have[sdHash] = sd
		server.sdSeen++
		server.mutex.Unlock()
		say("received_sd", `{"received_sd_blob":true}`)
	}
	for {
		request := read()
		if request == nil {
			return
		}
		hash, _ := request["blob_hash"].(string)
		size := int(request["blob_size"].(float64))
		if server.holds(hash) {
			say("blob", `{"send_blob":false}`)
			continue
		}
		say("blob", `{"send_blob":true}`)
		data := raw(size)
		if data == nil || hashOf(data) != hash {
			return
		}
		server.mutex.Lock()
		server.have[hash] = data
		server.mutex.Unlock()
		say("received_blob", `{"received_blob":true}`)
	}
}

func listJSON(items []string) string {
	if items == nil {
		return "[]"
	}
	encoded, _ := json.Marshal(items)
	return string(encoded)
}

func ctx5(t *testing.T) context.Context {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func TestReflectingAStreamToAnEmptyServerSendsTheDescriptorAndEveryBlob(t *testing.T) {
	s := makeStream(t, 4)
	server := startServer(t, nil)
	result, err := (&Client{}).Reflect(ctx5(t), server.address, storeWith(t, s), s.sdHash)
	if err != nil {
		t.Fatal(err)
	}
	if !result.SentDescriptor || result.Sent != 4 || result.Skipped != 0 {
		t.Fatalf("%+v", result)
	}
	for hash, data := range s.blobs {
		if !bytes.Equal(server.have[hash], data) {
			t.Fatalf("blob %s did not arrive", hash[:8])
		}
	}
	if !bytes.Equal(server.have[s.sdHash], s.sd) {
		t.Fatal("the descriptor did not arrive")
	}
}

func TestReflectingToAServerThatHasItAllSendsNothing(t *testing.T) {
	s := makeStream(t, 3)
	have := map[string][]byte{s.sdHash: s.sd}
	for hash, data := range s.blobs {
		have[hash] = data
	}
	server := startServer(t, have)
	result, err := (&Client{}).Reflect(ctx5(t), server.address, storeWith(t, s), s.sdHash)
	if err != nil {
		t.Fatal(err)
	}
	if result.SentDescriptor || result.Sent != 0 || result.Bytes != 0 {
		t.Fatalf("%+v", result)
	}
}

func TestOnlyTheBlobsTheServerAsksForAreSentAndAnyMissingHereAreFine(t *testing.T) {
	s := makeStream(t, 4)
	// The server has the descriptor and asks for two blobs; we do not hold the other two, which it does not need.
	server := startServer(t, map[string][]byte{s.sdHash: s.sd})
	server.needed = []string{s.order[1], s.order[3]}
	result, err := (&Client{}).Reflect(ctx5(t), server.address, storeWith(t, s, s.order[0], s.order[2]), s.sdHash)
	if err != nil {
		t.Fatal(err)
	}
	if result.SentDescriptor || result.Sent != 2 {
		t.Fatalf("%+v", result)
	}
	if !server.holds(s.order[1]) || !server.holds(s.order[3]) || server.holds(s.order[0]) {
		t.Fatal("the wrong blobs were sent")
	}
}

func TestABlobTheServerHasAlreadyIsSkipped(t *testing.T) {
	s := makeStream(t, 3)
	server := startServer(t, map[string][]byte{s.order[0]: s.blobs[s.order[0]]})
	result, err := (&Client{}).Reflect(ctx5(t), server.address, storeWith(t, s), s.sdHash)
	if err != nil {
		t.Fatal(err)
	}
	if result.Sent != 2 || result.Skipped != 1 {
		t.Fatalf("%+v", result)
	}
}

func TestABlobOutsideTheStreamIsNeverSentWhateverTheServerAsksFor(t *testing.T) {
	s := makeStream(t, 2)
	other := bytes.Repeat([]byte("secret"), 100)
	store := storeWith(t, s)
	store.Set(hashOf(other), other) // held, but not part of the stream
	server := startServer(t, map[string][]byte{s.sdHash: s.sd})
	server.needed = []string{hashOf(other), s.order[0]}
	result, err := (&Client{}).Reflect(ctx5(t), server.address, store, s.sdHash)
	if err != nil {
		t.Fatal(err)
	}
	if server.holds(hashOf(other)) || result.Sent != 1 {
		t.Fatalf("%+v", result)
	}
}

func TestANeededBlobWeDoNotHoldFails(t *testing.T) {
	s := makeStream(t, 2)
	server := startServer(t, nil)
	_, err := (&Client{}).Reflect(ctx5(t), server.address, storeWith(t, s, s.order[1]), s.sdHash)
	if err == nil || !strings.Contains(err.Error(), "not held") {
		t.Fatalf("got %v", err)
	}
}

func TestAStreamWhoseDescriptorIsNotHeldOrNotValidFails(t *testing.T) {
	s := makeStream(t, 1)
	server := startServer(t, nil)
	empty := blobstore.New(t.TempDir(), 0)
	empty.Load()
	if _, err := (&Client{}).Reflect(ctx5(t), server.address, empty, s.sdHash); err == nil {
		t.Fatal("reflected a stream it does not hold")
	}
	junk := []byte("not a descriptor")
	store := blobstore.New(t.TempDir(), 0)
	store.Load()
	store.Set(hashOf(junk), junk)
	if _, err := (&Client{}).Reflect(ctx5(t), server.address, store, hashOf(junk)); err == nil {
		t.Fatal("accepted a bad descriptor")
	}
}

func TestAServerThatSpeaksAnotherVersionOrRefusesFails(t *testing.T) {
	s := makeStream(t, 1)
	for name, reply := range map[string]func(string) (string, bool){
		"version":  func(step string) (string, bool) { return `{"version":7}`, step == "handshake" },
		"error":    func(step string) (string, bool) { return `{"error":"go away"}`, step == "descriptor" },
		"junk":     func(step string) (string, bool) { return `<html>`, step == "handshake" },
		"no field": func(step string) (string, bool) { return `{"hello":1}`, step == "descriptor" },
	} {
		server := startServer(t, nil)
		server.reply = reply
		if _, err := (&Client{}).Reflect(ctx5(t), server.address, storeWith(t, s), s.sdHash); err == nil {
			t.Fatalf("%s: accepted", name)
		}
	}
}

func TestAServerThatDoesNotAcknowledgeABlobFails(t *testing.T) {
	s := makeStream(t, 2)
	server := startServer(t, nil)
	server.reply = func(step string) (string, bool) { return `{"received_blob":false}`, step == "received_blob" }
	if _, err := (&Client{}).Reflect(ctx5(t), server.address, storeWith(t, s), s.sdHash); err == nil {
		t.Fatal("accepted")
	}
}

func TestAReplyThatNeverEndsIsCutOff(t *testing.T) {
	s := makeStream(t, 1)
	listener, _ := net.Listen("tcp", "127.0.0.1:0")
	t.Cleanup(func() { listener.Close() })
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		conn.Read(make([]byte, 4096)) // the handshake: closing with it unread would reset the connection
		conn.Write([]byte(`{"version":"`))
		junk := bytes.Repeat([]byte("a"), 65536)
		for i := 0; i < 40; i++ {
			if _, err := conn.Write(junk); err != nil {
				return
			}
		}
	}()
	_, err := (&Client{}).Reflect(ctx5(t), listener.Addr().String(), storeWith(t, s), s.sdHash)
	if err == nil || !strings.Contains(err.Error(), "too long") {
		t.Fatalf("got %v", err)
	}
}

func TestAStalledServerEndsAtTheStepTimeoutAndCancelStopsIt(t *testing.T) {
	s := makeStream(t, 1)
	listener, _ := net.Listen("tcp", "127.0.0.1:0")
	t.Cleanup(func() { listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			defer conn.Close()
		}
	}()
	start := time.Now()
	if _, err := (&Client{StepTimeout: 200 * time.Millisecond}).Reflect(ctx5(t), listener.Addr().String(), storeWith(t, s), s.sdHash); err == nil || time.Since(start) > 3*time.Second {
		t.Fatalf("got %v after %v", err, time.Since(start))
	}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { time.Sleep(100 * time.Millisecond); cancel() }()
	start = time.Now()
	_, err := (&Client{}).Reflect(ctx, listener.Addr().String(), storeWith(t, s), s.sdHash)
	if !errors.Is(err, context.Canceled) || time.Since(start) > 3*time.Second {
		t.Fatalf("got %v after %v", err, time.Since(start))
	}
}

func TestTheObjectReaderSplitsObjectsWhateverTheChunking(t *testing.T) {
	text := `{"a":"}{\\\"","b":[1,{"c":"]"}]}{"d":2} {"e":3}`
	for size := 1; size < 20; size++ {
		reader := &objectReader{r: &chunked{data: []byte(text), size: size}}
		var got []string
		for i := 0; i < 3; i++ {
			object, err := reader.next()
			if err != nil {
				t.Fatalf("size %d: %v", size, err)
			}
			got = append(got, string(object))
		}
		if got[0] != `{"a":"}{\\\"","b":[1,{"c":"]"}]}` || got[1] != `{"d":2}` || got[2] != `{"e":3}` {
			t.Fatalf("size %d: %q", size, got)
		}
	}
}

type chunked struct {
	data []byte
	size int
}

func (c *chunked) Read(p []byte) (int, error) {
	if len(c.data) == 0 {
		return 0, io.EOF
	}
	n := min(c.size, len(c.data), len(p))
	copy(p, c.data[:n])
	c.data = c.data[n:]
	return n, nil
}

func waitJob(t *testing.T, r *Reflector, sd string) Job {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		for _, job := range r.List() {
			if job.SDHash == sd && job.State != "running" {
				return job
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the job did not finish")
	return Job{}
}

func TestAJobReflectsToEveryServerAndReportsEach(t *testing.T) {
	s := makeStream(t, 3)
	one, two := startServer(t, nil), startServer(t, nil)
	r := &Reflector{Store: storeWith(t, s), Servers: []string{one.address, two.address}}
	t.Cleanup(r.Close)
	if _, err := r.Start(s.sdHash); err != nil {
		t.Fatal(err)
	}
	job := waitJob(t, r, s.sdHash)
	if job.State != "done" || len(job.Servers) != 2 || job.Servers[0].Sent != 3 || job.Servers[1].Sent != 3 {
		t.Fatalf("%+v", job)
	}
	if !one.holds(s.order[0]) || !two.holds(s.order[0]) {
		t.Fatal("not on both servers")
	}
}

func TestAJobFailsWhenOneServerFailsButStillTriesTheOthers(t *testing.T) {
	s := makeStream(t, 2)
	closed, _ := net.Listen("tcp", "127.0.0.1:0")
	deadAddress := closed.Addr().String()
	closed.Close()
	good := startServer(t, nil)
	r := &Reflector{Store: storeWith(t, s), Servers: []string{deadAddress, good.address}}
	t.Cleanup(r.Close)
	r.Start(s.sdHash)
	job := waitJob(t, r, s.sdHash)
	if job.State != "failed" || job.Servers[0].State != "failed" || job.Servers[0].Error == "" || job.Servers[1].State != "done" {
		t.Fatalf("%+v", job)
	}
}

func TestStartRefusesWhatCannotWork(t *testing.T) {
	s := makeStream(t, 1)
	store := storeWith(t, s)
	r := &Reflector{Store: store}
	t.Cleanup(r.Close)
	if _, err := r.Start(s.sdHash); !errors.Is(err, ErrNoServers) {
		t.Fatalf("got %v", err)
	}
	r.Servers = []string{"127.0.0.1:1"}
	if _, err := r.Start("bad"); !errors.Is(err, ErrInvalidHash) {
		t.Fatalf("got %v", err)
	}
	if _, err := r.Start(hashOf([]byte("not held"))); !errors.Is(err, ErrNotHeld) {
		t.Fatalf("got %v", err)
	}
}

func TestOnlyTheLimitOfJobsRunAtOnceAndASecondRequestReturnsTheFirst(t *testing.T) {
	stalled, _ := net.Listen("tcp", "127.0.0.1:0")
	t.Cleanup(func() { stalled.Close() })
	go func() {
		for {
			conn, err := stalled.Accept()
			if err != nil {
				return
			}
			defer conn.Close()
		}
	}()
	a, b, c := makeStream(t, 1), makeStream(t, 2), makeStream(t, 3)
	store := storeWith(t, a)
	for _, s := range []stream{b, c} {
		store.Set(s.sdHash, s.sd)
	}
	r := &Reflector{Store: store, Servers: []string{stalled.Addr().String()}, MaxJobs: 2}
	t.Cleanup(r.Close)
	first, err := r.Start(a.sdHash)
	if err != nil {
		t.Fatal(err)
	}
	again, err := r.Start(a.sdHash)
	if err != nil || !again.Started.Equal(first.Started) {
		t.Fatalf("%v %+v", err, again)
	}
	if _, err := r.Start(b.sdHash); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Start(c.sdHash); !errors.Is(err, ErrTooMany) {
		t.Fatalf("got %v", err)
	}
}

func TestCloseStopsAJobAndRefusesNewOnes(t *testing.T) {
	stalled, _ := net.Listen("tcp", "127.0.0.1:0")
	t.Cleanup(func() { stalled.Close() })
	go func() {
		for {
			conn, err := stalled.Accept()
			if err != nil {
				return
			}
			defer conn.Close()
		}
	}()
	s := makeStream(t, 1)
	r := &Reflector{Store: storeWith(t, s), Servers: []string{stalled.Addr().String()}}
	r.Start(s.sdHash)
	done := make(chan struct{})
	go func() { r.Close(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Close did not stop the job")
	}
	if _, err := r.Start(s.sdHash); !errors.Is(err, ErrClosed) {
		t.Fatalf("got %v", err)
	}
}

func TestValidServers(t *testing.T) {
	if err := ValidServers([]string{"reflector.example.com:5566", "10.0.0.1:1"}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"", "host", "host:0", "host:99999", ":5566", "host:abc"} {
		if ValidServers([]string{bad}) == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
	many := make([]string, 9)
	for i := range many {
		many[i] = "h:" + strconv.Itoa(i+1)
	}
	if ValidServers(many) == nil {
		t.Fatal("accepted 9 servers")
	}
}
