// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package rpc

import (
	"bytes"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"lbry/seeder/blobstore"
	"lbry/seeder/pin"
	"lbry/seeder/reflector"
)

func hashOf(data []byte) string {
	sum := sha512.Sum384(data)
	return hex.EncodeToString(sum[:])
}

type fixture struct {
	server  *httptest.Server
	rpc     *Server
	store   *blobstore.Store
	stopped chan struct{}
}

func newFixture(t *testing.T, maxBytes int64) *fixture {
	t.Helper()
	store := blobstore.New(filepath.Join(t.TempDir(), "blobfiles"), maxBytes)
	if err := store.Load(); err != nil {
		t.Fatal(err)
	}
	f := &fixture{store: store, stopped: make(chan struct{}, 1)}
	var id [48]byte
	id[0] = 0xab
	f.rpc = NewServer(store, id, "lbry", "secret", func() { f.stopped <- struct{}{} })
	f.server = httptest.NewServer(f.rpc.Handler())
	t.Cleanup(f.server.Close)
	return f
}

type rpcReply struct {
	Result json.RawMessage `json:"result"`
	Error  *rpcError       `json:"error"`
	ID     json.RawMessage `json:"id"`
}

func (f *fixture) do(t *testing.T, method, user, password, body string) (*http.Response, rpcReply) {
	t.Helper()
	request, _ := http.NewRequest(method, f.server.URL, strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json-rpc")
	if user != "" || password != "" {
		request.SetBasicAuth(user, password)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var out rpcReply
	json.NewDecoder(response.Body).Decode(&out)
	return response, out
}

func (f *fixture) call(t *testing.T, method string, params any) rpcReply {
	t.Helper()
	encoded, _ := json.Marshal(params)
	response, out := f.do(t, "POST", "lbry", "secret", fmt.Sprintf(`{"jsonrpc":"2.0","id":7,"method":%q,"params":%s}`, method, encoded))
	if response.StatusCode != 200 {
		t.Fatalf("status %d", response.StatusCode)
	}
	return out
}

func TestRequestsWithoutTheRightCredentialsAreRefused(t *testing.T) {
	f := newFixture(t, 0)
	body := `{"jsonrpc":"2.0","id":1,"method":"status"}`
	for name, creds := range map[string][2]string{
		"none":           {"", ""},
		"wrong password": {"lbry", "nope"},
		"wrong user":     {"other", "secret"},
		"empty password": {"lbry", ""},
	} {
		response, _ := f.do(t, "POST", creds[0], creds[1], body)
		if response.StatusCode != http.StatusUnauthorized {
			t.Errorf("%s: status %d", name, response.StatusCode)
		}
	}
	if response, _ := f.do(t, "POST", "lbry", "secret", body); response.StatusCode != 200 {
		t.Errorf("right credentials: status %d", response.StatusCode)
	}
}

func TestOnlyPostIsAllowed(t *testing.T) {
	f := newFixture(t, 0)
	response, _ := f.do(t, "GET", "lbry", "secret", "")
	if response.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("status %d", response.StatusCode)
	}
}

func TestStatusReportsTheStoreAndTheNodeID(t *testing.T) {
	f := newFixture(t, 5000)
	data := []byte("some blob")
	f.store.Set(hashOf(data), data)

	var status struct {
		Blobs      int    `json:"blobs"`
		SizeBytes  int64  `json:"size_bytes"`
		LimitBytes int64  `json:"limit_bytes"`
		NodeID     string `json:"node_id"`
	}
	reply := f.call(t, "status", nil)
	json.Unmarshal(reply.Result, &status)
	if status.Blobs != 1 || status.SizeBytes != int64(len(data)) || status.LimitBytes != 5000 || !strings.HasPrefix(status.NodeID, "ab") || len(status.NodeID) != 96 {
		t.Fatalf("%+v", status)
	}
	if string(reply.ID) != "7" {
		t.Fatalf("id %s", reply.ID)
	}
}

func TestStatusSaysWhetherBlobsAreServed(t *testing.T) {
	f := newFixture(t, 0)
	var off struct{ Serving map[string]any }
	json.Unmarshal(f.call(t, "status", nil).Result, &off)
	if off.Serving["listening"] != false {
		t.Fatalf("%v", off.Serving)
	}

	store := blobstore.New(filepath.Join(t.TempDir(), "blobs"), 0)
	server := NewServer(store, [48]byte{}, "lbry", "secret", nil)
	server.SetServing(func() map[string]any { return map[string]any{"listening": true, "blobs_served": 3} })
	on := httptest.NewServer(server.Handler())
	defer on.Close()
	request, _ := http.NewRequest("POST", on.URL, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"status"}`))
	request.SetBasicAuth("lbry", "secret")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var out struct {
		Result struct{ Serving map[string]any }
	}
	json.NewDecoder(response.Body).Decode(&out)
	if out.Result.Serving["listening"] != true || out.Result.Serving["blobs_served"] != float64(3) {
		t.Fatalf("%v", out.Result.Serving)
	}
}

func TestStatusSaysWhetherTheDHTIsOn(t *testing.T) {
	f := newFixture(t, 0)
	var off struct{ DHT map[string]any }
	json.Unmarshal(f.call(t, "status", nil).Result, &off)
	if off.DHT["listening"] != false {
		t.Fatalf("%v", off.DHT)
	}

	store := blobstore.New(filepath.Join(t.TempDir(), "blobs"), 0)
	server := NewServer(store, [48]byte{}, "lbry", "secret", nil)
	server.SetDHT(func() map[string]any { return map[string]any{"listening": true, "nodes": 12} })
	on := httptest.NewServer(server.Handler())
	defer on.Close()
	request, _ := http.NewRequest("POST", on.URL, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"status"}`))
	request.SetBasicAuth("lbry", "secret")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var out struct {
		Result struct{ DHT map[string]any }
	}
	json.NewDecoder(response.Body).Decode(&out)
	if out.Result.DHT["listening"] != true || out.Result.DHT["nodes"] != float64(12) {
		t.Fatalf("%v", out.Result.DHT)
	}
}

func TestBlobListPagesInAStableOrder(t *testing.T) {
	f := newFixture(t, 0)
	var all []string
	for i := 0; i < 5; i++ {
		data := []byte{byte(i), 1, 2}
		f.store.Set(hashOf(data), data)
		all = append(all, hashOf(data))
	}

	var seen []string
	for page := 1; page <= 3; page++ {
		var list struct {
			Items      []string `json:"items"`
			TotalItems int      `json:"total_items"`
			TotalPages int      `json:"total_pages"`
		}
		json.Unmarshal(f.call(t, "blob_list", map[string]int{"page": page, "page_size": 2}).Result, &list)
		if list.TotalItems != 5 || list.TotalPages != 3 {
			t.Fatalf("%+v", list)
		}
		seen = append(seen, list.Items...)
	}
	if len(seen) != 5 {
		t.Fatalf("saw %d: %v", len(seen), seen)
	}
	unique := map[string]bool{}
	for _, hash := range seen {
		unique[hash] = true
	}
	if len(unique) != 5 {
		t.Fatalf("a page repeated or skipped a blob: %v", seen)
	}

	var past struct{ Items []string }
	json.Unmarshal(f.call(t, "blob_list", map[string]int{"page": 9}).Result, &past)
	if len(past.Items) != 0 {
		t.Fatalf("a page past the end has items: %v", past.Items)
	}
	if bad := f.call(t, "blob_list", map[string]int{"page": -1}); bad.Error == nil || bad.Error.Code != codeInvalidParams {
		t.Fatalf("%+v", bad.Error)
	}
}

func TestBlobDelete(t *testing.T) {
	f := newFixture(t, 0)
	data := []byte("delete me")
	f.store.Set(hashOf(data), data)

	if reply := f.call(t, "blob_delete", map[string]string{"blob_hash": hashOf(data)}); reply.Error != nil {
		t.Fatalf("%+v", reply.Error)
	}
	if f.store.Has(hashOf(data)) {
		t.Fatal("still there")
	}
	if reply := f.call(t, "blob_delete", map[string]string{"blob_hash": hashOf(data)}); reply.Error == nil || reply.Error.Message != "Blob not found" {
		t.Fatalf("%+v", reply.Error)
	}
	for _, hash := range []string{"", "../etc/passwd", "abc"} {
		if reply := f.call(t, "blob_delete", map[string]string{"blob_hash": hash}); reply.Error == nil || reply.Error.Code != codeInvalidParams {
			t.Errorf("%q: %+v", hash, reply.Error)
		}
	}
}

func TestBlobCleanEnforcesTheLimit(t *testing.T) {
	f := newFixture(t, 0)
	if reply := f.call(t, "blob_clean", nil); reply.Error != nil || string(reply.Result) != "true" {
		t.Fatalf("%+v %s", reply.Error, reply.Result)
	}
}

func TestErrorsFollowJSONRPC(t *testing.T) {
	f := newFixture(t, 0)
	if reply := f.call(t, "no_such_method", nil); reply.Error == nil || reply.Error.Code != codeMethodNotFound {
		t.Errorf("%+v", reply.Error)
	}
	_, parse := f.do(t, "POST", "lbry", "secret", "{not json")
	if parse.Error == nil || parse.Error.Code != codeParse {
		t.Errorf("%+v", parse.Error)
	}
	_, missing := f.do(t, "POST", "lbry", "secret", `{"jsonrpc":"2.0","id":1}`)
	if missing.Error == nil || missing.Error.Code != codeInvalidRequest {
		t.Errorf("%+v", missing.Error)
	}
	if _, badParams := f.do(t, "POST", "lbry", "secret", `{"jsonrpc":"2.0","id":1,"method":"blob_list","params":[1,2]}`); badParams.Error == nil || badParams.Error.Code != codeInvalidParams {
		t.Errorf("%+v", badParams.Error)
	}
}

func TestAnOversizedBodyIsRefused(t *testing.T) {
	f := newFixture(t, 0)
	body := `{"jsonrpc":"2.0","id":1,"method":"status","params":{"x":"` + string(bytes.Repeat([]byte("a"), maxRequestBytes)) + `"}}`
	response, _ := f.do(t, "POST", "lbry", "secret", body)
	if response.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("status %d", response.StatusCode)
	}
}

func TestStopAnswersThenStops(t *testing.T) {
	f := newFixture(t, 0)
	if reply := f.call(t, "stop", nil); reply.Error != nil {
		t.Fatalf("%+v", reply.Error)
	}
	select {
	case <-f.stopped:
	case <-time.After(2 * time.Second):
		t.Fatal("stop was not called")
	}
}

type fakePinner struct {
	started []string
	hints   [][]string
	err     error
}

func (p *fakePinner) Start(sdHash string, hints []string) (pin.Job, error) {
	if p.err != nil {
		return pin.Job{}, p.err
	}
	p.started = append(p.started, sdHash)
	p.hints = append(p.hints, hints)
	return pin.Job{SDHash: sdHash, State: "running"}, nil
}

func (p *fakePinner) List() []pin.Job {
	var jobs []pin.Job
	for _, hash := range p.started {
		jobs = append(jobs, pin.Job{SDHash: hash, State: "running"})
	}
	return jobs
}

func TestPinningSaysSeedingIsOffWithoutAPinner(t *testing.T) {
	f := newFixture(t, 0)
	out := f.call(t, "blob_pin", map[string]any{"sd_hash": strings.Repeat("a", 96)})
	if out.Error == nil || out.Error.Code != codeNotSeeding {
		t.Fatalf("%+v", out.Error)
	}
	var list []any
	if out := f.call(t, "blob_pin_list", nil); out.Error != nil || json.Unmarshal(out.Result, &list) != nil || len(list) != 0 {
		t.Fatalf("%+v %s", out.Error, out.Result)
	}
}

func TestPinningStartsAJobAndListsIt(t *testing.T) {
	f := newFixture(t, 0)
	pinner := &fakePinner{}
	f.rpc.SetPinner(pinner)
	hash := strings.Repeat("b", 96)

	out := f.call(t, "blob_pin", map[string]any{"sd_hash": hash, "peers": []string{"127.0.0.1:3334"}})
	if out.Error != nil {
		t.Fatalf("%+v", out.Error)
	}
	var job pin.Job
	json.Unmarshal(out.Result, &job)
	if job.SDHash != hash || job.State != "running" || len(pinner.hints[0]) != 1 {
		t.Fatalf("%+v %v", job, pinner.hints)
	}
	var list []pin.Job
	json.Unmarshal(f.call(t, "blob_pin_list", nil).Result, &list)
	if len(list) != 1 || list[0].SDHash != hash {
		t.Fatalf("%+v", list)
	}
}

func TestPinningRefusesWhatThePinnerRefuses(t *testing.T) {
	f := newFixture(t, 0)
	pinner := &fakePinner{err: pin.ErrInvalidHash}
	f.rpc.SetPinner(pinner)
	if out := f.call(t, "blob_pin", map[string]any{"sd_hash": "bad"}); out.Error == nil || out.Error.Code != codeInvalidParams {
		t.Fatalf("%+v", out.Error)
	}
	pinner.err = pin.ErrTooMany
	if out := f.call(t, "blob_pin", map[string]any{"sd_hash": strings.Repeat("a", 96)}); out.Error == nil || out.Error.Code != codeNotSeeding {
		t.Fatalf("%+v", out.Error)
	}
	if out := f.call(t, "blob_pin", map[string]any{"sd_hash": 5}); out.Error == nil || out.Error.Code != codeInvalidParams {
		t.Fatalf("%+v", out.Error)
	}
}

func TestUnpinAndThePinnedList(t *testing.T) {
	f := newFixture(t, 0)
	data := []byte("some blob")
	hash := hashOf(data)
	f.store.Set(hash, data)
	if err := f.store.PinStream(hash, map[string]int64{hash: int64(len(data))}); err != nil {
		t.Fatal(err)
	}

	var pinned []blobstore.PinnedStream
	json.Unmarshal(f.call(t, "blob_pinned", nil).Result, &pinned)
	if len(pinned) != 1 || pinned[0].SDHash != hash || pinned[0].Bytes != int64(len(data)) {
		t.Fatalf("%+v", pinned)
	}
	var status struct {
		Pinned      int   `json:"pinned"`
		PinnedBytes int64 `json:"pinned_bytes"`
	}
	json.Unmarshal(f.call(t, "status", nil).Result, &status)
	if status.Pinned != 1 || status.PinnedBytes != int64(len(data)) {
		t.Fatalf("%+v", status)
	}

	// A pinned blob is not deleted until its stream is unpinned.
	if out := f.call(t, "blob_delete", map[string]any{"blob_hash": hash}); out.Error == nil || out.Error.Code != codeInvalidParams {
		t.Fatalf("%+v", out.Error)
	}
	if out := f.call(t, "blob_unpin", map[string]any{"sd_hash": hash}); out.Error != nil {
		t.Fatalf("%+v", out.Error)
	}
	if out := f.call(t, "blob_unpin", map[string]any{"sd_hash": hash}); out.Error == nil {
		t.Fatal("unpinned twice")
	}
	if out := f.call(t, "blob_unpin", map[string]any{"sd_hash": "bad"}); out.Error == nil || out.Error.Code != codeInvalidParams {
		t.Fatalf("%+v", out.Error)
	}
	if out := f.call(t, "blob_delete", map[string]any{"blob_hash": hash}); out.Error != nil {
		t.Fatalf("%+v", out.Error)
	}
}

func TestPeersIsEmptyWithoutSeedingAndListsWhatItIsGiven(t *testing.T) {
	f := newFixture(t, 0)
	var empty struct {
		Nodes   []any `json:"nodes"`
		Clients []any `json:"clients"`
	}
	json.Unmarshal(f.call(t, "peers", nil).Result, &empty)
	if empty.Nodes == nil || empty.Clients == nil || len(empty.Nodes) != 0 || len(empty.Clients) != 0 {
		t.Fatalf("%+v", empty)
	}

	f.rpc.SetPeers(func() map[string]any {
		return map[string]any{"nodes": []any{map[string]any{"address": "1.2.3.4:4444"}}, "clients": []any{}}
	})
	var full struct{ Nodes []map[string]any }
	json.Unmarshal(f.call(t, "peers", nil).Result, &full)
	if len(full.Nodes) != 1 || full.Nodes[0]["address"] != "1.2.3.4:4444" {
		t.Fatalf("%+v", full)
	}
}

type fakeReflector struct {
	started []string
	err     error
}

func (r *fakeReflector) Start(sdHash string) (reflector.Job, error) {
	if r.err != nil {
		return reflector.Job{}, r.err
	}
	r.started = append(r.started, sdHash)
	return reflector.Job{SDHash: sdHash, State: "running"}, nil
}

func (r *fakeReflector) List() []reflector.Job {
	var jobs []reflector.Job
	for _, hash := range r.started {
		jobs = append(jobs, reflector.Job{SDHash: hash, State: "running"})
	}
	return jobs
}

func TestReflectingSaysNoServersAreSetWithoutAReflector(t *testing.T) {
	f := newFixture(t, 0)
	out := f.call(t, "blob_reflect", map[string]any{"sd_hash": strings.Repeat("a", 96)})
	if out.Error == nil || out.Error.Code != codeNotSeeding || !strings.Contains(out.Error.Message, "no reflector servers") {
		t.Fatalf("%+v", out.Error)
	}
	var list []any
	if out := f.call(t, "blob_reflect_list", nil); out.Error != nil || json.Unmarshal(out.Result, &list) != nil || len(list) != 0 {
		t.Fatalf("%+v %s", out.Error, out.Result)
	}
}

func TestReflectingStartsAJobAndListsIt(t *testing.T) {
	f := newFixture(t, 0)
	reflecting := &fakeReflector{}
	f.rpc.SetReflector(reflecting)
	hash := strings.Repeat("c", 96)
	if out := f.call(t, "blob_reflect", map[string]any{"sd_hash": hash}); out.Error != nil {
		t.Fatalf("%+v", out.Error)
	}
	var list []reflector.Job
	json.Unmarshal(f.call(t, "blob_reflect_list", nil).Result, &list)
	if len(list) != 1 || list[0].SDHash != hash {
		t.Fatalf("%+v", list)
	}
}

func TestReflectingRefusesWhatTheReflectorRefuses(t *testing.T) {
	f := newFixture(t, 0)
	reflecting := &fakeReflector{err: reflector.ErrNotHeld}
	f.rpc.SetReflector(reflecting)
	if out := f.call(t, "blob_reflect", map[string]any{"sd_hash": strings.Repeat("a", 96)}); out.Error == nil || out.Error.Code != codeInvalidParams {
		t.Fatalf("%+v", out.Error)
	}
	reflecting.err = reflector.ErrTooMany
	if out := f.call(t, "blob_reflect", map[string]any{"sd_hash": strings.Repeat("a", 96)}); out.Error == nil || out.Error.Code != codeNotSeeding {
		t.Fatalf("%+v", out.Error)
	}
}

func TestStatusReportsReachability(t *testing.T) {
	f := newFixture(t, 0)
	var off struct {
		Reachability map[string]map[string]any `json:"reachability"`
	}
	json.Unmarshal(f.call(t, "status", nil).Result, &off)
	if off.Reachability["tcp"]["state"] != "off" || off.Reachability["udp"]["state"] != "off" {
		t.Fatalf("%+v", off.Reachability)
	}

	f.rpc.SetReachability(func() map[string]any {
		return map[string]any{"tcp": map[string]any{"state": "reachable", "inbound": 3}, "udp": map[string]any{"state": "unknown"}}
	})
	var on struct {
		Reachability map[string]map[string]any `json:"reachability"`
	}
	json.Unmarshal(f.call(t, "status", nil).Result, &on)
	if on.Reachability["tcp"]["state"] != "reachable" || on.Reachability["udp"]["state"] != "unknown" {
		t.Fatalf("%+v", on.Reachability)
	}
}
