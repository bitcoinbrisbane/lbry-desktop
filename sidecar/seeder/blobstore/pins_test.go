// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package blobstore

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func blobOf(b byte, size int) ([]byte, string) {
	data := bytes.Repeat([]byte{b}, size)
	return data, hashOf(data)
}

func newStore(t *testing.T, limit int64) (*Store, string) {
	t.Helper()
	dir := t.TempDir()
	store := New(filepath.Join(dir, "blobs"), limit)
	store.SetPinFile(filepath.Join(dir, "pins.json"))
	if err := store.Load(); err != nil {
		t.Fatal(err)
	}
	return store, dir
}

func TestAPinnedBlobIsNeverEvictedAndOthersGoFirst(t *testing.T) {
	store, _ := newStore(t, 2500)
	pinnedData, pinned := blobOf(1, 1000)
	store.Set(pinned, pinnedData) // the oldest, so the first to go if it were not pinned
	time.Sleep(5 * time.Millisecond)
	if err := store.PinStream(pinned, map[string]int64{pinned: 1000}); err != nil {
		t.Fatal(err)
	}
	var others []string
	for i := byte(2); i < 6; i++ {
		data, hash := blobOf(i, 1000)
		others = append(others, hash)
		if err := store.Set(hash, data); err != nil {
			t.Fatal(err)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !store.Has(pinned) {
		t.Fatal("the pinned blob was evicted")
	}
	if store.Size() > 2500 || store.Has(others[0]) || !store.Has(others[3]) {
		t.Fatalf("size %d, held %v %v", store.Size(), store.Has(others[0]), store.Has(others[3]))
	}
}

func TestPinsProtectBlobsThatAreNotHeldYet(t *testing.T) {
	store, _ := newStore(t, 2500)
	data, hash := blobOf(1, 1000)
	if err := store.PinStream(hash, map[string]int64{hash: 1000}); err != nil {
		t.Fatal(err)
	}
	store.Set(hash, data)
	for i := byte(2); i < 8; i++ {
		d, h := blobOf(i, 1000)
		store.Set(h, d)
	}
	if !store.Has(hash) {
		t.Fatal("a blob that arrived after its pin was evicted")
	}
}

func TestPinsCannotTakeMoreThanTheLimit(t *testing.T) {
	store, _ := newStore(t, 2500)
	_, a := blobOf(1, 1000)
	_, b := blobOf(2, 1000)
	_, c := blobOf(3, 400)
	_, d := blobOf(4, 1000)
	if err := store.PinStream(a, map[string]int64{a: 1000, b: 1000}); err != nil {
		t.Fatal(err)
	}
	// A blob in two streams counts once: 2000 + 400, not 2000 + 1400.
	if err := store.PinStream(c, map[string]int64{a: 1000, c: 400}); err != nil {
		t.Fatalf("a shared blob was counted twice: %v", err)
	}
	if store.PinnedBytes() != 2400 {
		t.Fatalf("pinned bytes %d", store.PinnedBytes())
	}
	if err := store.PinStream(d, map[string]int64{d: 1000}); !errors.Is(err, ErrNoRoom) {
		t.Fatalf("got %v", err)
	}
	if got := store.PinnedStreams(); len(got) != 2 || store.PinnedBytes() != 2400 {
		t.Fatalf("a refused pin changed something: %+v", got)
	}
}

func TestABlobThatCannotFitBesideThePinsIsRefusedNotStoredOverTheLimit(t *testing.T) {
	store, _ := newStore(t, 2000)
	d1, h1 := blobOf(1, 1000)
	d2, h2 := blobOf(2, 1000)
	store.Set(h1, d1)
	store.Set(h2, d2)
	store.PinStream(h1, map[string]int64{h1: 1000, h2: 1000})
	d3, h3 := blobOf(3, 500)
	if err := store.Set(h3, d3); !errors.Is(err, ErrNoRoom) {
		t.Fatalf("got %v", err)
	}
	if store.Has(h3) || store.Size() != 2000 {
		t.Fatalf("held %v size %d", store.Has(h3), store.Size())
	}
}

func TestUnpinningMakesBlobsEvictableAgainAndDeletesNothing(t *testing.T) {
	store, _ := newStore(t, 1500)
	d1, h1 := blobOf(1, 1000)
	store.Set(h1, d1)
	store.PinStream(h1, map[string]int64{h1: 1000})
	if _, err := store.Delete(h1); !errors.Is(err, ErrPinned) {
		t.Fatalf("deleted a pinned blob: %v", err)
	}
	if ok, err := store.UnpinStream(h1); !ok || err != nil {
		t.Fatalf("%v %v", ok, err)
	}
	if !store.Has(h1) {
		t.Fatal("unpinning deleted the blob")
	}
	d2, h2 := blobOf(2, 1000)
	store.Set(h2, d2)
	if store.Has(h1) {
		t.Fatal("still protected after unpinning")
	}
	if ok, _ := store.UnpinStream(h1); ok {
		t.Fatal("unpinned twice")
	}
}

func TestPinsSurviveARestart(t *testing.T) {
	store, dir := newStore(t, 2500)
	d, h := blobOf(1, 1000)
	store.Set(h, d)
	store.PinStream(h, map[string]int64{h: 1000})
	if info, err := os.Stat(filepath.Join(dir, "pins.json")); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("%v %v", info, err)
	}

	again := New(filepath.Join(dir, "blobs"), 2500)
	again.SetPinFile(filepath.Join(dir, "pins.json"))
	if err := again.Load(); err != nil {
		t.Fatal(err)
	}
	if !again.IsPinned(h) || again.PinnedBytes() != 1000 {
		t.Fatal("the pin was lost")
	}
	// The pins file is not taken for a blob, and no temporary file is left behind.
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if e.Name() != "blobs" && e.Name() != "pins.json" {
			t.Fatalf("left %s", e.Name())
		}
	}
}

func TestADamagedPinsFileMeansNoPinsNotAFailure(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "pins.json")
	for _, content := range []string{"{not json", `{"zz":{"yy":5}}`, `[]`, ""} {
		os.WriteFile(file, []byte(content), 0o600)
		store := New(filepath.Join(dir, "blobs"), 0)
		store.SetPinFile(file)
		if err := store.Load(); err != nil {
			t.Fatalf("%q: %v", content, err)
		}
		if len(store.PinnedStreams()) != 0 {
			t.Fatalf("%q: %+v", content, store.PinnedStreams())
		}
	}
}

func TestInvalidPinsAreRefused(t *testing.T) {
	store, _ := newStore(t, 0)
	_, h := blobOf(1, 10)
	for name, sizes := range map[string]map[string]int64{
		"bad hash": {"zz": 10}, "zero size": {h: 0}, "huge size": {h: MaxBlobSize + 1},
	} {
		if err := store.PinStream(h, sizes); err == nil {
			t.Fatalf("%s accepted", name)
		}
	}
	if err := store.PinStream("bad", map[string]int64{h: 10}); err == nil {
		t.Fatal("bad stream hash accepted")
	}
}

func TestAFailedSaveLeavesThePinsAsTheyWere(t *testing.T) {
	store, dir := newStore(t, 0)
	_, h := blobOf(1, 10)
	os.MkdirAll(filepath.Join(dir, "pins.json"), 0o700) // a directory where the file should go: the rename fails
	if err := store.PinStream(h, map[string]int64{h: 10}); err == nil {
		t.Fatal("expected an error")
	}
	if len(store.PinnedStreams()) != 0 {
		t.Fatal("kept a pin that was not saved")
	}
}
