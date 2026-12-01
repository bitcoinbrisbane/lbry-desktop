// TEMPORARY: replaced by the daemon's blob store (bitcoinbrisbane/lbry-desktop#804, lbry-daemon PR 47).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package blobstore

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
)

const (
	maxPinnedStreams = 10000
	maxPinsFileBytes = 64 << 20
)

// PinnedStream is a stream the store keeps whole.
type PinnedStream struct {
	SDHash string `json:"sd_hash"`
	Blobs  int    `json:"blobs"`
	Bytes  int64  `json:"bytes"`
}

// SetPinFile says where the pins are saved, so they survive a restart. Call it before Load. Without it they are
// kept in memory only.
func (store *Store) SetPinFile(path string) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	store.pinFile = path
}

// PinStream keeps the blobs of a stream: they are never evicted while it is pinned, whether or not they are held
// yet, so a pin protects blobs as they arrive. sizes maps each blob of the stream, the descriptor included, to its
// length. It fails with ErrNoRoom, changing nothing, when the pinned blobs of all streams would exceed the limit.
func (store *Store) PinStream(sdHash string, sizes map[string]int64) error {
	if !validBlobHash(sdHash) {
		return fmt.Errorf("blob: invalid hash")
	}
	for hash, size := range sizes {
		if !validBlobHash(hash) || size <= 0 || size > MaxBlobSize {
			return fmt.Errorf("blob: invalid blob in the stream")
		}
	}
	store.mutex.Lock()
	defer store.mutex.Unlock()

	previous, had := store.pins[sdHash]
	if !had && len(store.pins) >= maxPinnedStreams {
		return fmt.Errorf("blob: too many pinned streams")
	}
	copied := make(map[string]int64, len(sizes))
	for hash, size := range sizes {
		copied[hash] = size
	}
	store.pins[sdHash] = copied
	if store.maximumBytes > 0 && store.pinnedBytesLocked() > store.maximumBytes {
		store.restorePin(sdHash, previous, had)
		return ErrNoRoom
	}
	if err := store.savePins(); err != nil {
		store.restorePin(sdHash, previous, had)
		return err
	}
	return nil
}

func (store *Store) restorePin(sdHash string, previous map[string]int64, had bool) {
	if had {
		store.pins[sdHash] = previous
	} else {
		delete(store.pins, sdHash)
	}
}

// UnpinStream lets the stream's blobs be evicted again. Nothing is deleted. It reports whether the stream was pinned.
func (store *Store) UnpinStream(sdHash string) (bool, error) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	previous, had := store.pins[sdHash]
	if !had {
		return false, nil
	}
	delete(store.pins, sdHash)
	if err := store.savePins(); err != nil {
		store.pins[sdHash] = previous
		return false, err
	}
	return true, nil
}

// PinnedStreams lists the pinned streams, in a stable order.
func (store *Store) PinnedStreams() []PinnedStream {
	store.mutex.RLock()
	defer store.mutex.RUnlock()
	out := make([]PinnedStream, 0, len(store.pins))
	for sd, blobs := range store.pins {
		var bytes int64
		for _, size := range blobs {
			bytes += size
		}
		out = append(out, PinnedStream{SDHash: sd, Blobs: len(blobs), Bytes: bytes})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SDHash < out[j].SDHash })
	return out
}

// PinnedBytes is the space the pinned blobs take or will take, a blob in two streams counted once.
func (store *Store) PinnedBytes() int64 {
	store.mutex.RLock()
	defer store.mutex.RUnlock()
	return store.pinnedBytesLocked()
}

// IsPinned tells whether a pinned stream includes the blob.
func (store *Store) IsPinned(hash string) bool {
	store.mutex.RLock()
	defer store.mutex.RUnlock()
	return store.pinnedLocked(hash)
}

func (store *Store) pinnedLocked(hash string) bool {
	for _, blobs := range store.pins {
		if _, ok := blobs[hash]; ok {
			return true
		}
	}
	return false
}

func (store *Store) pinnedBytesLocked() int64 {
	seen := map[string]int64{}
	for _, blobs := range store.pins {
		for hash, size := range blobs {
			seen[hash] = size
		}
	}
	var total int64
	for _, size := range seen {
		total += size
	}
	return total
}

// savePins writes the pins next to the blobs, atomically. The caller holds the write lock.
func (store *Store) savePins() error {
	if store.pinFile == "" {
		return nil
	}
	encoded, err := json.Marshal(store.pins)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(store.pinFile), 0o700); err != nil {
		return err
	}
	temporary, err := os.CreateTemp(filepath.Dir(store.pinFile), ".pins-*")
	if err != nil {
		return err
	}
	name := temporary.Name()
	_, err = temporary.Write(encoded)
	if closeErr := temporary.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(name, store.pinFile)
	}
	if err != nil {
		os.Remove(name)
	}
	return err
}

// loadPins reads the saved pins. A missing or damaged file means no pins: the blobs stay, they are only no longer
// protected. Anything in it that is not a valid hash or size is dropped. The caller holds the write lock.
func (store *Store) loadPins() {
	store.pins = map[string]map[string]int64{}
	if store.pinFile == "" {
		return
	}
	info, err := os.Stat(store.pinFile)
	if err != nil || info.Size() > maxPinsFileBytes {
		return
	}
	raw, err := os.ReadFile(store.pinFile)
	if err != nil {
		return
	}
	var saved map[string]map[string]int64
	if json.Unmarshal(raw, &saved) != nil {
		return
	}
	for sd, blobs := range saved {
		if !validBlobHash(sd) || len(store.pins) >= maxPinnedStreams {
			continue
		}
		kept := map[string]int64{}
		for hash, size := range blobs {
			if validBlobHash(hash) && size > 0 && size <= MaxBlobSize {
				kept[hash] = size
			}
		}
		store.pins[sd] = kept
	}
}
