// TEMPORARY: replaced by the daemon's blob store (bitcoinbrisbane/lbry-desktop#804, lbry-daemon PR 47).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package blobstore

import (
	"crypto/sha512"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"
)

const (
	MaxBlobSize    = 2 * 1024 * 1024 // 2 MiB
	BlobHashLength = 96              // SHA-384 as hex
)

// Store keeps blobs as files in a directory. A blob's file name is its
// 96 character hex SHA-384 hash, the same layout lbrynet uses, so the blobs of
// an existing install are found.
type Store struct {
	directory    string
	maximumBytes int64 // 0 means no limit

	mutex     sync.RWMutex
	index     map[string]*blobEntry
	totalSize int64

	// Pinned streams: the blobs of each, with their sizes. A blob in any of them is never evicted.
	pins    map[string]map[string]int64
	pinFile string
}

// ErrNoRoom is a pin or a blob that would not fit in the limit because pinned content already takes the space.
// ErrPinned is an attempt to delete a blob that a pin keeps. Unpin the stream first.
var ErrPinned = errors.New("blob: it is pinned, unpin its stream first")

var ErrNoRoom = errors.New("blob: not enough room within the disk limit, because pinned content fills it")

type blobEntry struct {
	size     int64
	lastUsed time.Time
}

// New returns a manager for the directory. It never fails and does
// not touch the disk, call Load for that. A maximumBytes of 0 means no limit.
func New(directory string, maximumBytes int64) *Store {
	return &Store{
		directory:    directory,
		maximumBytes: maximumBytes,
		index:        map[string]*blobEntry{},
		pins:         map[string]map[string]int64{},
	}
}

// DefaultDirectory is the blob directory of the Python SDK for this platform.
func DefaultDirectory() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	switch runtime.GOOS {
	case "darwin":
		return filepath.Join(home, "Library", "Application Support", "LBRY", "blobfiles"), nil
	case "windows":
		return filepath.Join(os.Getenv("APPDATA"), "lbrynet", "blobfiles"), nil
	}
	return filepath.Join(home, ".local", "share", "lbry", "lbrynet", "blobfiles"), nil
}

// Load creates the directory and indexes the blobs already in it. Files that
// are not blobs (wrong name, temporary files) are ignored.
func (store *Store) Load() error {
	err := os.MkdirAll(store.directory, 0o700)
	if err != nil {
		return err
	}
	entries, err := os.ReadDir(store.directory)
	if err != nil {
		return err
	}

	store.mutex.Lock()
	defer store.mutex.Unlock()
	store.index = map[string]*blobEntry{}
	store.totalSize = 0
	store.loadPins()
	for _, entry := range entries {
		if entry.IsDir() || !validBlobHash(entry.Name()) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		store.index[entry.Name()] = &blobEntry{size: info.Size(), lastUsed: info.ModTime()}
		store.totalSize += info.Size()
	}
	return nil
}

// Count is the number of blobs held, Size the bytes they use.
func (store *Store) Count() int {
	store.mutex.RLock()
	defer store.mutex.RUnlock()
	return len(store.index)
}

func (store *Store) Size() int64 {
	store.mutex.RLock()
	defer store.mutex.RUnlock()
	return store.totalSize
}

// Clean evicts the least recently used blobs until the size limit is met.
func (store *Store) Clean() bool {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	store.evict("")
	return true
}

// Limit is the byte limit, 0 for none.
func (store *Store) Limit() int64 {
	return store.maximumBytes
}

// Delete removes a blob. It reports whether the blob was held.
func (store *Store) Delete(hash string) (bool, error) {
	if !validBlobHash(hash) {
		return false, fmt.Errorf("blob: invalid hash")
	}
	store.mutex.Lock()
	defer store.mutex.Unlock()
	entry, ok := store.index[hash]
	if !ok {
		return false, nil
	}
	if store.pinnedLocked(hash) {
		return false, ErrPinned
	}
	err := os.Remove(filepath.Join(store.directory, hash))
	if err != nil && !os.IsNotExist(err) {
		return false, err
	}
	store.totalSize -= entry.size
	delete(store.index, hash)
	return true, nil
}

// ValidHash tells whether the text is a blob hash: 96 lower case hex characters.
func ValidHash(hash string) bool {
	return validBlobHash(hash)
}

// Hashes lists every blob held, for announcing them.
func (store *Store) Hashes() []string {
	store.mutex.RLock()
	defer store.mutex.RUnlock()
	hashes := make([]string, 0, len(store.index))
	for hash := range store.index {
		hashes = append(hashes, hash)
	}
	return hashes
}

// Has tells whether the blob is on the disk. It never goes to the network.
func (store *Store) Has(hash string) bool {
	store.mutex.RLock()
	defer store.mutex.RUnlock()
	_, ok := store.index[hash]
	return ok
}

// Get returns a blob from the disk only. Serving other peers uses this, so a
// request for a blob we do not hold never makes us download it.
func (store *Store) Get(hash string) ([]byte, bool) {
	if !validBlobHash(hash) {
		return nil, false
	}
	// A write lock because the use time changes, and so that the file is
	// never read while Set is evicting it.
	store.mutex.Lock()
	defer store.mutex.Unlock()
	entry, ok := store.index[hash]
	if !ok {
		return nil, false
	}
	data, err := os.ReadFile(filepath.Join(store.directory, hash))
	if err != nil {
		// The file went away behind our back.
		store.totalSize -= entry.size
		delete(store.index, hash)
		return nil, false
	}
	entry.lastUsed = time.Now()
	return data, true
}

// Set keeps a blob after checking that its bytes match the hash. The file is
// written to a temporary name first, so a crash never leaves half a blob.
func (store *Store) Set(hash string, data []byte) error {
	if !validBlobHash(hash) {
		return fmt.Errorf("blob: invalid hash")
	}
	if len(data) == 0 || len(data) > MaxBlobSize {
		return fmt.Errorf("blob: invalid size %d", len(data))
	}
	sum := sha512.Sum384(data)
	if hex.EncodeToString(sum[:]) != hash {
		return fmt.Errorf("blob: data does not match hash %s", hash[:12])
	}

	store.mutex.Lock()
	defer store.mutex.Unlock()

	if entry, ok := store.index[hash]; ok {
		entry.lastUsed = time.Now()
		return nil
	}

	temporary, err := os.CreateTemp(store.directory, ".blob-*")
	if err != nil {
		return err
	}
	temporaryName := temporary.Name()
	_, err = temporary.Write(data)
	if closeErr := temporary.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(temporaryName, filepath.Join(store.directory, hash))
	}
	if err != nil {
		os.Remove(temporaryName)
		return err
	}

	store.index[hash] = &blobEntry{size: int64(len(data)), lastUsed: time.Now()}
	store.totalSize += int64(len(data))
	store.evict(hash)
	// Still over after evicting everything that may go, with other blobs left: those are pinned and fill the limit,
	// so there is no room for this one. (A lone blob bigger than the limit is kept, as before.)
	if store.maximumBytes > 0 && store.totalSize > store.maximumBytes && len(store.index) > 1 && !store.pinnedLocked(hash) {
		os.Remove(filepath.Join(store.directory, hash))
		store.totalSize -= int64(len(data))
		delete(store.index, hash)
		return ErrNoRoom
	}
	return nil
}

// evict removes the least recently used blobs while over the limit. The blob
// named by keep, and pinned blobs, are never removed. The caller holds the write lock.
func (store *Store) evict(keep string) {
	if store.maximumBytes <= 0 {
		return
	}
	for store.totalSize > store.maximumBytes {
		oldest := ""
		for hash, entry := range store.index {
			if hash == keep || store.pinnedLocked(hash) {
				continue
			}
			if oldest == "" || entry.lastUsed.Before(store.index[oldest].lastUsed) {
				oldest = hash
			}
		}
		if oldest == "" {
			return
		}
		os.Remove(filepath.Join(store.directory, oldest))
		store.totalSize -= store.index[oldest].size
		delete(store.index, oldest)
	}
}

// validBlobHash accepts only 96 lower case hex characters. The hash becomes a
// file name and peers choose it, so nothing else may get through.
func validBlobHash(hash string) bool {
	if len(hash) != BlobHashLength {
		return false
	}
	for i := 0; i < len(hash); i++ {
		c := hash[i]
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}
