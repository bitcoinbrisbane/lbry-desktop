// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package pin

import (
	"bytes"
	"context"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"lbry/seeder/blobclient"
	"lbry/seeder/blobstore"
	"lbry/seeder/dht"
	"lbry/seeder/peer"
)

func hashOf(data []byte) string {
	sum := sha512.Sum384(data)
	return hex.EncodeToString(sum[:])
}

// stream is a made-up stream: content blobs and the descriptor that lists them.
type stream struct {
	sdHash string
	sd     []byte
	blobs  map[string][]byte
}

func makeStream(t *testing.T, count int) stream {
	t.Helper()
	s := stream{blobs: map[string][]byte{}}
	var entries []map[string]any
	for i := 0; i < count; i++ {
		data := bytes.Repeat([]byte{byte(i + 1)}, 1000+i)
		hash := hashOf(data)
		s.blobs[hash] = data
		entries = append(entries, map[string]any{"blob_hash": hash, "length": len(data), "blob_num": i, "iv": "00"})
	}
	entries = append(entries, map[string]any{"length": 0, "blob_num": count, "iv": "00"}) // the terminator has no hash
	sd, err := json.Marshal(map[string]any{"stream_name": "6162", "blobs": entries, "stream_type": "lbryfile"})
	if err != nil {
		t.Fatal(err)
	}
	s.sd = sd
	s.sdHash = hashOf(sd)
	return s
}

func (s stream) all() [][]byte {
	out := [][]byte{s.sd}
	for _, data := range s.blobs {
		out = append(out, data)
	}
	return out
}

func serve(t *testing.T, blobs ...[]byte) string {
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

func newPinner(t *testing.T, limit int64) *Pinner {
	t.Helper()
	store := blobstore.New(t.TempDir(), limit)
	pinner := &Pinner{Store: store, Fetcher: &blobclient.Client{Timeout: 5 * time.Second}}
	t.Cleanup(pinner.Close)
	return pinner
}

func wait(t *testing.T, pinner *Pinner, sdHash string) Job {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		for _, job := range pinner.List() {
			if job.SDHash == sdHash && job.State != "running" {
				return job
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the pin did not finish")
	return Job{}
}

func TestPinsAWholeStreamFromANamedPeer(t *testing.T) {
	s := makeStream(t, 5)
	address := serve(t, s.all()...)
	pinner := newPinner(t, 1<<30)

	if _, err := pinner.Start(s.sdHash, []string{address}); err != nil {
		t.Fatal(err)
	}
	job := wait(t, pinner, s.sdHash)
	if job.State != "done" || job.Total != 6 || job.Have != 6 || job.Failed != 0 {
		t.Fatalf("%+v", job)
	}
	for hash, data := range s.blobs {
		got, ok := pinner.Store.Get(hash)
		if !ok || !bytes.Equal(got, data) {
			t.Fatalf("blob %s is not stored", hash[:8])
		}
	}
	if !pinner.Store.Has(s.sdHash) {
		t.Fatal("the descriptor is not stored")
	}
}

type fakeFinder struct {
	mutex sync.Mutex
	asked map[string]int
	peers []dht.Peer
}

func (finder *fakeFinder) FindPeers(ctx context.Context, hash dht.ID) []dht.Peer {
	finder.mutex.Lock()
	defer finder.mutex.Unlock()
	if finder.asked == nil {
		finder.asked = map[string]int{}
	}
	finder.asked[hex.EncodeToString(hash[:])]++
	return finder.peers
}

func peerAt(t *testing.T, address string) dht.Peer {
	host, port, _ := net.SplitHostPort(address)
	number, _ := strconv.Atoi(port)
	return dht.Peer{IP: net.ParseIP(host), TCPPort: number}
}

func TestFindsPeersThroughTheDHTWhenNoneAreNamed(t *testing.T) {
	s := makeStream(t, 3)
	address := serve(t, s.all()...)
	pinner := newPinner(t, 1<<30)
	finder := &fakeFinder{peers: []dht.Peer{peerAt(t, address)}}
	pinner.Finder = finder

	pinner.Start(s.sdHash, nil)
	job := wait(t, pinner, s.sdHash)
	if job.State != "done" || job.Have != 4 {
		t.Fatalf("%+v", job)
	}
	// The peer that gave the descriptor is tried first for the rest, so the DHT is asked once, not once a blob.
	if len(finder.asked) != 1 {
		t.Fatalf("the DHT was asked about %d blobs, want 1", len(finder.asked))
	}
}

func TestOnlyFetchesWhatIsMissing(t *testing.T) {
	s := makeStream(t, 4)
	pinner := newPinner(t, 1<<30)
	// Two blobs and the descriptor are already here; the peer lacks them, so they cannot be fetched again.
	have := 0
	for hash, data := range s.blobs {
		if have < 2 {
			pinner.Store.Set(hash, data)
			have++
		}
	}
	pinner.Store.Set(s.sdHash, s.sd)
	var rest [][]byte
	for hash, data := range s.blobs {
		if !pinner.Store.Has(hash) {
			rest = append(rest, data)
		}
	}
	address := serve(t, rest...)

	pinner.Start(s.sdHash, []string{address})
	job := wait(t, pinner, s.sdHash)
	if job.State != "done" || job.Have != 5 {
		t.Fatalf("%+v", job)
	}
}

func TestAStreamWithABlobNoPeerHasFailsAndSaysHowMany(t *testing.T) {
	s := makeStream(t, 4)
	var partial [][]byte
	skipped := false
	for _, data := range s.blobs {
		if !skipped {
			skipped = true
			continue
		}
		partial = append(partial, data)
	}
	address := serve(t, append(partial, s.sd)...)
	pinner := newPinner(t, 1<<30)

	pinner.Start(s.sdHash, []string{address})
	job := wait(t, pinner, s.sdHash)
	if job.State != "failed" || job.Failed != 1 || job.Have != 4 || job.Error == "" {
		t.Fatalf("%+v", job)
	}
}

func TestADescriptorNobodyHasFails(t *testing.T) {
	s := makeStream(t, 1)
	address := serve(t)
	pinner := newPinner(t, 1<<30)
	pinner.Start(s.sdHash, []string{address})
	job := wait(t, pinner, s.sdHash)
	if job.State != "failed" || job.Error == "" {
		t.Fatalf("%+v", job)
	}
}

func TestAStreamBiggerThanTheDiskLimitIsRefusedBeforeFetchingIt(t *testing.T) {
	s := makeStream(t, 5) // about 5 KB
	address := serve(t, s.all()...)
	pinner := newPinner(t, 2000)
	pinner.Start(s.sdHash, []string{address})
	job := wait(t, pinner, s.sdHash)
	if job.State != "failed" || job.Bytes != 0 {
		t.Fatalf("%+v", job)
	}
}

func TestADescriptorThatIsNotJSONFails(t *testing.T) {
	junk := []byte("not a descriptor")
	address := serve(t, junk)
	pinner := newPinner(t, 1<<30)
	pinner.Start(hashOf(junk), []string{address})
	if job := wait(t, pinner, hashOf(junk)); job.State != "failed" {
		t.Fatalf("%+v", job)
	}
}

func TestADescriptorListingAnInvalidBlobFails(t *testing.T) {
	for name, entry := range map[string]map[string]any{
		"bad hash":      {"blob_hash": "zz", "length": 10},
		"huge length":   {"blob_hash": hashOf([]byte("a")), "length": 1 << 40},
		"negative size": {"blob_hash": hashOf([]byte("a")), "length": -5},
	} {
		sd, _ := json.Marshal(map[string]any{"blobs": []any{entry}})
		address := serve(t, sd)
		pinner := newPinner(t, 1<<30)
		pinner.Start(hashOf(sd), []string{address})
		if job := wait(t, pinner, hashOf(sd)); job.State != "failed" {
			t.Fatalf("%s: %+v", name, job)
		}
	}
}

func TestAPeerSendingTheWrongBytesIsNotTrusted(t *testing.T) {
	s := makeStream(t, 2)
	// A server that has the descriptor, but sends garbage for the blobs.
	liar, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { liar.Close() })
	go func() {
		for {
			conn, err := liar.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				buffer := make([]byte, 4096)
				n, _ := conn.Read(buffer)
				var call struct {
					Blob string `json:"requested_blob"`
				}
				json.Unmarshal(buffer[:n], &call)
				if call.Blob == s.sdHash {
					conn.Write([]byte(`{"incoming_blob":{"blob_hash":"` + call.Blob + `","length":` + strconv.Itoa(len(s.sd)) + `}}`))
					conn.Write(s.sd)
					return
				}
				for hash, data := range s.blobs {
					if hash == call.Blob {
						conn.Write([]byte(`{"incoming_blob":{"blob_hash":"` + call.Blob + `","length":` + strconv.Itoa(len(data)) + `}}`))
						conn.Write(bytes.Repeat([]byte{0xFF}, len(data)))
					}
				}
			}()
		}
	}()
	pinner := newPinner(t, 1<<30)
	pinner.Start(s.sdHash, []string{liar.Addr().String()})
	job := wait(t, pinner, s.sdHash)
	if job.State != "failed" || job.Failed != 2 || job.Have != 1 {
		t.Fatalf("%+v", job)
	}
	for hash := range s.blobs {
		if pinner.Store.Has(hash) {
			t.Fatal("stored bytes that do not match their hash")
		}
	}
}

func TestStartRefusesWhatIsInvalid(t *testing.T) {
	pinner := newPinner(t, 1<<30)
	if _, err := pinner.Start("nothex", nil); !errors.Is(err, ErrInvalidHash) {
		t.Fatalf("hash: %v", err)
	}
	good := hashOf([]byte("x"))
	for _, address := range []string{"", "host", "host:0", "host:70000", ":80", "host:abc"} {
		if _, err := pinner.Start(good, []string{address}); err == nil {
			t.Fatalf("accepted the peer %q", address)
		}
	}
	many := make([]string, 20)
	for i := range many {
		many[i] = "127.0.0.1:1"
	}
	if _, err := pinner.Start(good, many); err == nil {
		t.Fatal("accepted 20 peers")
	}
}

func TestAskingForAStreamAlreadyBeingPinnedReturnsThatJob(t *testing.T) {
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
	pinner := newPinner(t, 1<<30)
	hash := hashOf([]byte("x"))
	first, _ := pinner.Start(hash, []string{stalled.Addr().String()})
	second, err := pinner.Start(hash, nil)
	if err != nil || !second.Started.Equal(first.Started) || len(pinner.List()) != 1 {
		t.Fatalf("%v %+v %+v", err, first, second)
	}
}

func TestNotMoreThanTheLimitRunAtOnce(t *testing.T) {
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
	pinner := newPinner(t, 1<<30)
	pinner.MaxJobs = 2
	for i := 0; i < 2; i++ {
		if _, err := pinner.Start(hashOf([]byte{byte(i)}), []string{stalled.Addr().String()}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pinner.Start(hashOf([]byte("third")), nil); !errors.Is(err, ErrTooMany) {
		t.Fatalf("got %v", err)
	}
}

func TestCloseStopsRunningJobsAndRefusesNewOnes(t *testing.T) {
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
	pinner := newPinner(t, 1<<30)
	pinner.Fetcher = &blobclient.Client{Timeout: time.Minute}
	hash := hashOf([]byte("x"))
	pinner.Start(hash, []string{stalled.Addr().String()})

	done := make(chan struct{})
	go func() { pinner.Close(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Close did not stop the job")
	}
	if _, err := pinner.Start(hash, nil); !errors.Is(err, ErrClosed) {
		t.Fatalf("got %v", err)
	}
}

func TestFinishedJobsAreForgottenOldestFirst(t *testing.T) {
	pinner := newPinner(t, 1<<30)
	closed, _ := net.Listen("tcp", "127.0.0.1:0")
	address := closed.Addr().String()
	closed.Close() // nothing listens: every pin fails at once
	pinner.MaxJobs = 1000
	for i := 0; i < maxFinished+20; i++ {
		hash := hashOf([]byte(strconv.Itoa(i)))
		if _, err := pinner.Start(hash, []string{address}); err != nil {
			t.Fatal(err)
		}
		wait(t, pinner, hash)
	}
	if n := len(pinner.List()); n > maxFinished+1 {
		t.Fatalf("%d jobs kept", n)
	}
}

func TestAPinnedStreamSurvivesTheDiskFillingUp(t *testing.T) {
	s := makeStream(t, 3) // about 3 KB
	address := serve(t, s.all()...)
	pinner := newPinner(t, 6000)
	pinner.Start(s.sdHash, []string{address})
	if job := wait(t, pinner, s.sdHash); job.State != "done" {
		t.Fatalf("%+v", job)
	}
	if streams := pinner.Store.PinnedStreams(); len(streams) != 1 || streams[0].Blobs != 4 {
		t.Fatalf("%+v", streams)
	}
	// Other content arrives until the disk is full; the pinned stream stays whole.
	for i := 0; i < 20; i++ {
		data := bytes.Repeat([]byte{byte(100 + i)}, 1000)
		pinner.Store.Set(hashOf(data), data)
	}
	for hash := range s.blobs {
		if !pinner.Store.Has(hash) {
			t.Fatal("a pinned blob was evicted")
		}
	}
	if !pinner.Store.Has(s.sdHash) {
		t.Fatal("the pinned descriptor was evicted")
	}
}

func TestAPinThatWouldFillTheDiskWithPinsIsRefusedWithAMessage(t *testing.T) {
	first := makeStream(t, 3)
	second := makeStream(t, 4)
	// A second stream with different content, so the two share nothing.
	for hash := range second.blobs {
		delete(second.blobs, hash)
	}
	var entries []map[string]any
	for i := 0; i < 4; i++ {
		data := bytes.Repeat([]byte{byte(200 + i)}, 1200)
		second.blobs[hashOf(data)] = data
		entries = append(entries, map[string]any{"blob_hash": hashOf(data), "length": len(data)})
	}
	second.sd, _ = json.Marshal(map[string]any{"blobs": entries})
	second.sdHash = hashOf(second.sd)

	address := serve(t, append(first.all(), second.all()...)...)
	pinner := newPinner(t, 7000)
	pinner.Start(first.sdHash, []string{address})
	if job := wait(t, pinner, first.sdHash); job.State != "done" {
		t.Fatalf("%+v", job)
	}
	pinner.Start(second.sdHash, []string{address})
	job := wait(t, pinner, second.sdHash)
	if job.State != "failed" || !strings.Contains(job.Error, "not enough room") || job.Bytes != 0 {
		t.Fatalf("%+v", job)
	}
	if len(pinner.Store.PinnedStreams()) != 1 {
		t.Fatal("a refused pin was kept")
	}
}

func TestOnStoredIsCalledWhenAJobStoredBlobsAndNotWhenItStoredNothing(t *testing.T) {
	s := makeStream(t, 2)
	address := serve(t, s.all()...)
	pinner := newPinner(t, 1<<30)
	stored := make(chan struct{}, 4)
	pinner.OnStored = func() { stored <- struct{}{} }

	pinner.Start(s.sdHash, []string{address})
	wait(t, pinner, s.sdHash)
	select {
	case <-stored:
	case <-time.After(2 * time.Second):
		t.Fatal("OnStored was not called after a job that stored blobs")
	}

	// A second pin of the same stream has everything already, so there is nothing new to announce.
	pinner.Start(s.sdHash, []string{address})
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		for _, job := range pinner.List() {
			if job.SDHash == s.sdHash && job.State == "done" && !job.Finished.IsZero() && job.Started.After(time.Now().Add(-2*time.Second)) {
				goto settled
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
settled:
	time.Sleep(100 * time.Millisecond)
	select {
	case <-stored:
		t.Fatal("OnStored was called for a job that stored nothing")
	default:
	}
}
