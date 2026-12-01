// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package blobstore

import (
	"bytes"
	"crypto/sha512"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func hashOf(data []byte) string {
	sum := sha512.Sum384(data)
	return hex.EncodeToString(sum[:])
}

func loaded(t *testing.T, maximumBytes int64) (*Store, string) {
	t.Helper()
	directory := filepath.Join(t.TempDir(), "blobfiles")
	manager := New(directory, maximumBytes)
	if err := manager.Load(); err != nil {
		t.Fatal(err)
	}
	return manager, directory
}

func TestBlobSurvivesANewManager(t *testing.T) {
	manager, directory := loaded(t, 0)
	data := []byte("some blob data")
	if err := manager.Set(hashOf(data), data); err != nil {
		t.Fatal(err)
	}

	again := New(directory, 0)
	if err := again.Load(); err != nil {
		t.Fatal(err)
	}
	got, ok := again.Get(hashOf(data))
	if !ok || !bytes.Equal(got, data) {
		t.Fatalf("got %q %v", got, ok)
	}
	if again.Count() != 1 || again.Size() != int64(len(data)) {
		t.Fatalf("count %d size %d", again.Count(), again.Size())
	}
}

func TestSetRejectsDataThatDoesNotMatchTheHash(t *testing.T) {
	manager, directory := loaded(t, 0)
	data := []byte("real data")
	if err := manager.Set(hashOf([]byte("other data")), data); err == nil {
		t.Fatal("expected an error")
	}
	if manager.Has(hashOf(data)) || manager.Count() != 0 {
		t.Fatal("nothing should be stored")
	}
	entries, _ := os.ReadDir(directory)
	if len(entries) != 0 {
		t.Fatalf("files left behind: %v", entries)
	}
}

func TestSetRejectsBadHashesAndSizes(t *testing.T) {
	manager, _ := loaded(t, 0)
	for _, hash := range []string{"", "abc", "../" + strings.Repeat("a", 93), strings.ToUpper(hashOf([]byte("x")))} {
		if err := manager.Set(hash, []byte("x")); err == nil {
			t.Errorf("hash %q accepted", hash)
		}
	}
	if err := manager.Set(hashOf(nil), nil); err == nil {
		t.Error("an empty blob was accepted")
	}
	big := make([]byte, MaxBlobSize+1)
	if err := manager.Set(hashOf(big), big); err == nil {
		t.Error("a blob over the limit was accepted")
	}
}

func TestGetRefusesPathsAndUnknownBlobs(t *testing.T) {
	manager, directory := loaded(t, 0)
	secret := []byte("secret")
	os.WriteFile(filepath.Join(filepath.Dir(directory), "secret"), secret, 0o600)
	for _, hash := range []string{"../secret", hashOf([]byte("unknown"))} {
		if _, ok := manager.Get(hash); ok {
			t.Errorf("%q was served", hash)
		}
	}
}

func TestSizeLimitEvictsTheLeastRecentlyUsed(t *testing.T) {
	a, b, c := bytes.Repeat([]byte("a"), 100), bytes.Repeat([]byte("b"), 100), bytes.Repeat([]byte("c"), 100)
	manager, directory := loaded(t, 250)
	manager.Set(hashOf(a), a)
	time.Sleep(2 * time.Millisecond)
	manager.Set(hashOf(b), b)
	time.Sleep(2 * time.Millisecond)
	manager.Get(hashOf(a)) // a is now newer than b
	time.Sleep(2 * time.Millisecond)
	if err := manager.Set(hashOf(c), c); err != nil {
		t.Fatal(err)
	}

	if manager.Has(hashOf(b)) {
		t.Error("b should have been evicted")
	}
	if !manager.Has(hashOf(a)) || !manager.Has(hashOf(c)) {
		t.Error("a and c should remain")
	}
	if manager.Size() != 200 {
		t.Errorf("size %d", manager.Size())
	}
	if _, err := os.Stat(filepath.Join(directory, hashOf(b))); !os.IsNotExist(err) {
		t.Error("the file of b is still on the disk")
	}
}

func TestTheBlobJustWrittenIsNeverEvicted(t *testing.T) {
	manager, _ := loaded(t, 10)
	data := bytes.Repeat([]byte("x"), 100)
	if err := manager.Set(hashOf(data), data); err != nil {
		t.Fatal(err)
	}
	if !manager.Has(hashOf(data)) {
		t.Fatal("the new blob was evicted")
	}
}

func TestLoadIgnoresFilesThatAreNotBlobs(t *testing.T) {
	directory := filepath.Join(t.TempDir(), "blobfiles")
	os.MkdirAll(directory, 0o700)
	os.WriteFile(filepath.Join(directory, ".blob-123"), []byte("partial"), 0o600)
	os.WriteFile(filepath.Join(directory, "notes.txt"), []byte("hi"), 0o600)
	manager := New(directory, 0)
	if err := manager.Load(); err != nil {
		t.Fatal(err)
	}
	if manager.Count() != 0 {
		t.Fatalf("count %d", manager.Count())
	}
}

func TestGetForgetsAFileThatWasRemoved(t *testing.T) {
	manager, directory := loaded(t, 0)
	data := []byte("data")
	manager.Set(hashOf(data), data)
	os.Remove(filepath.Join(directory, hashOf(data)))
	if _, ok := manager.Get(hashOf(data)); ok {
		t.Fatal("served a removed blob")
	}
	if manager.Count() != 0 || manager.Size() != 0 {
		t.Fatal("index not corrected")
	}
}

func TestConcurrentUse(t *testing.T) {
	manager, _ := loaded(t, 1000)
	var group sync.WaitGroup
	for i := 0; i < 20; i++ {
		group.Add(1)
		go func(i int) {
			defer group.Done()
			data := bytes.Repeat([]byte{byte(i)}, 100)
			manager.Set(hashOf(data), data)
			manager.Get(hashOf(data))
			manager.Clean()
		}(i)
	}
	group.Wait()
	if manager.Size() > 1000 {
		t.Fatalf("size %d over the limit", manager.Size())
	}
}

func TestDefaultDirectoryEndsInBlobfiles(t *testing.T) {
	directory, err := DefaultDirectory()
	if err != nil || filepath.Base(directory) != "blobfiles" {
		t.Fatalf("%q %v", directory, err)
	}
}

func TestHashesListsWhatIsHeld(t *testing.T) {
	manager, _ := loaded(t, 0)
	data := []byte("listed")
	manager.Set(hashOf(data), data)
	got := manager.Hashes()
	if len(got) != 1 || got[0] != hashOf(data) {
		t.Fatalf("%v", got)
	}
}

func TestDeleteRemovesTheBlobAndItsFile(t *testing.T) {
	manager, directory := loaded(t, 0)
	data := []byte("to delete")
	manager.Set(hashOf(data), data)

	deleted, err := manager.Delete(hashOf(data))
	if err != nil || !deleted {
		t.Fatalf("%v %v", deleted, err)
	}
	if manager.Has(hashOf(data)) || manager.Size() != 0 {
		t.Fatal("still indexed")
	}
	if _, err := os.Stat(filepath.Join(directory, hashOf(data))); !os.IsNotExist(err) {
		t.Fatal("the file is still there")
	}
	if deleted, _ := manager.Delete(hashOf(data)); deleted {
		t.Fatal("deleting a blob that is gone must say so")
	}
	if _, err := manager.Delete("../x"); err == nil {
		t.Fatal("a path was accepted")
	}
}

func TestLimitIsWhatWasGiven(t *testing.T) {
	manager, _ := loaded(t, 123)
	if manager.Limit() != 123 {
		t.Fatal(manager.Limit())
	}
}
