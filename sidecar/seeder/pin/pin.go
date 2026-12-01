// TEMPORARY: replaced by the daemon's pinning (bitcoinbrisbane/lbry-desktop#808, lbry-daemon).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package pin

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"sort"
	"strconv"
	"sync"
	"time"

	"lbry/seeder/blobstore"
	"lbry/seeder/dht"
)

const (
	DefaultMaxJobs     = 4
	DefaultConcurrency = 4
	maxFinished        = 50               // finished jobs kept to report on
	maxBlobsPerStream  = 20000            // a stream of 2 MiB blobs: about 40 GB, more than any disk limit we would accept
	maxPeersPerBlob    = 8                // tried for one blob before giving up on it
	maxHints           = 8                // peers the caller may name
	lookupTimeout      = 20 * time.Second // the DHT lookup for one blob
	jobTimeout         = 2 * time.Hour    // a pin that has not finished by then never will
	goodPeersKept      = 16
)

// Finder looks up who holds a blob. The DHT node is one.
type Finder interface {
	FindPeers(ctx context.Context, hash dht.ID) []dht.Peer
}

// Fetcher gets one blob from the peer at an address, checked against its hash.
type Fetcher interface {
	Fetch(ctx context.Context, address, hash string, maxLength int) ([]byte, error)
}

// Job is the progress of one pin.
type Job struct {
	SDHash   string    `json:"sd_hash"`
	State    string    `json:"state"` // running, done or failed
	Total    int       `json:"total"` // blobs in the stream, the descriptor included
	Have     int       `json:"have"`  // of them now in the store
	Failed   int       `json:"failed"`
	Bytes    int64     `json:"bytes"` // fetched by this job
	Error    string    `json:"error,omitempty"`
	Started  time.Time `json:"started"`
	Finished time.Time `json:"finished,omitzero"`
}

var (
	ErrInvalidHash = errors.New("sd_hash must be 96 lower case hex characters")
	ErrTooMany     = errors.New("too many pins are running, try again when one has finished")
	ErrClosed      = errors.New("the seeder is stopping")
)

// Pinner fetches whole streams into a store.
type Pinner struct {
	Store       *blobstore.Store
	Finder      Finder
	Fetcher     Fetcher
	MaxJobs     int
	Concurrency int
	// OnStored is called when a job that stored blobs ends, so they can be announced at once. It must not block.
	OnStored func()

	mutex   sync.Mutex
	jobs    map[string]*job
	order   []string // sd hashes, oldest first
	closed  bool
	group   sync.WaitGroup
	context context.Context
	cancel  context.CancelFunc
}

type job struct {
	Job
	hints []string
	good  []string // peers that already served this stream, tried first
}

func (pinner *Pinner) init() {
	if pinner.jobs == nil {
		pinner.jobs = map[string]*job{}
		pinner.context, pinner.cancel = context.WithCancel(context.Background())
	}
}

// Start begins pinning the stream whose descriptor is sdHash, and returns at once. hints are "host:port" peers to try
// before the ones the DHT finds. Asking for a stream that is already being pinned returns that job.
func (pinner *Pinner) Start(sdHash string, hints []string) (Job, error) {
	if !blobstore.ValidHash(sdHash) {
		return Job{}, ErrInvalidHash
	}
	if len(hints) > maxHints {
		return Job{}, fmt.Errorf("at most %d peers can be named", maxHints)
	}
	for _, hint := range hints {
		if err := validAddress(hint); err != nil {
			return Job{}, fmt.Errorf("peer %q: %w", hint, err)
		}
	}

	pinner.mutex.Lock()
	defer pinner.mutex.Unlock()
	pinner.init()
	if pinner.closed {
		return Job{}, ErrClosed
	}
	if existing, ok := pinner.jobs[sdHash]; ok && existing.State == "running" {
		return existing.Job, nil
	}
	running := 0
	for _, other := range pinner.jobs {
		if other.State == "running" {
			running++
		}
	}
	maxJobs := pinner.MaxJobs
	if maxJobs <= 0 {
		maxJobs = DefaultMaxJobs
	}
	if running >= maxJobs {
		return Job{}, ErrTooMany
	}

	current := &job{Job: Job{SDHash: sdHash, State: "running", Started: time.Now()}, hints: hints}
	if _, known := pinner.jobs[sdHash]; !known {
		pinner.order = append(pinner.order, sdHash)
	}
	pinner.jobs[sdHash] = current
	pinner.forget()
	pinner.group.Add(1)
	go pinner.run(current)
	return current.Job, nil
}

// forget drops the oldest finished jobs, so the list cannot grow without end. The caller holds the mutex.
func (pinner *Pinner) forget() {
	finished := 0
	for _, hash := range pinner.order {
		if pinner.jobs[hash].State != "running" {
			finished++
		}
	}
	kept := pinner.order[:0]
	for _, hash := range pinner.order {
		if finished > maxFinished && pinner.jobs[hash].State != "running" {
			delete(pinner.jobs, hash)
			finished--
			continue
		}
		kept = append(kept, hash)
	}
	pinner.order = kept
}

// List returns the jobs, newest first.
func (pinner *Pinner) List() []Job {
	pinner.mutex.Lock()
	defer pinner.mutex.Unlock()
	out := make([]Job, 0, len(pinner.jobs))
	for _, current := range pinner.jobs {
		out = append(out, current.Job)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Started.After(out[j].Started) })
	return out
}

// Close stops every job and waits for them to end.
func (pinner *Pinner) Close() {
	pinner.mutex.Lock()
	pinner.init()
	pinner.closed = true
	pinner.cancel()
	pinner.mutex.Unlock()
	pinner.group.Wait()
}

func (pinner *Pinner) update(current *job, change func(*Job)) {
	pinner.mutex.Lock()
	defer pinner.mutex.Unlock()
	change(&current.Job)
}

func (pinner *Pinner) run(current *job) {
	defer pinner.group.Done()
	defer func() {
		// Whatever a peer sends, it must not stop the program.
		if r := recover(); r != nil {
			pinner.finish(current, fmt.Errorf("internal error: %v", r))
		}
	}()
	ctx, cancel := context.WithTimeout(pinner.context, jobTimeout)
	defer cancel()
	pinner.finish(current, pinner.pin(ctx, current))
}

func (pinner *Pinner) finish(current *job, err error) {
	defer func() {
		pinner.mutex.Lock()
		stored := current.Bytes > 0
		pinner.mutex.Unlock()
		if stored && pinner.OnStored != nil {
			pinner.OnStored()
		}
	}()
	pinner.update(current, func(j *Job) {
		if j.State != "running" {
			return
		}
		j.Finished = time.Now()
		switch {
		case err != nil:
			j.State = "failed"
			j.Error = err.Error()
		case j.Failed > 0:
			j.State = "failed"
			j.Error = fmt.Sprintf("%d of %d blobs could not be found on any peer", j.Failed, j.Total)
		default:
			j.State = "done"
		}
	})
}

type descriptor struct {
	Blobs []struct {
		BlobHash string `json:"blob_hash"`
		Length   int64  `json:"length"`
	} `json:"blobs"`
}

func (pinner *Pinner) pin(ctx context.Context, current *job) error {
	sd, err := pinner.get(ctx, current, current.SDHash, blobstore.MaxBlobSize)
	if err != nil {
		return fmt.Errorf("could not get the stream descriptor: %w", err)
	}
	var parsed descriptor
	if err := json.Unmarshal(sd, &parsed); err != nil {
		return errors.New("the stream descriptor is not valid")
	}

	type wanted struct {
		hash   string
		length int
	}
	var blobs []wanted
	var total int64
	seen := map[string]bool{current.SDHash: true}
	for _, entry := range parsed.Blobs {
		if entry.BlobHash == "" {
			continue // the empty blob that ends every stream
		}
		if !blobstore.ValidHash(entry.BlobHash) || entry.Length <= 0 || entry.Length > blobstore.MaxBlobSize {
			return errors.New("the stream descriptor lists a blob that cannot be valid")
		}
		if seen[entry.BlobHash] {
			continue
		}
		seen[entry.BlobHash] = true
		blobs = append(blobs, wanted{entry.BlobHash, int(entry.Length)})
		total += entry.Length
		if len(blobs) > maxBlobsPerStream {
			return errors.New("the stream has too many blobs")
		}
	}
	if limit := pinner.Store.Limit(); limit > 0 && total+int64(len(sd)) > limit {
		return fmt.Errorf("the stream is %d bytes, more than the disk limit of %d", total+int64(len(sd)), limit)
	}
	// Pin before fetching, so each blob is protected from eviction as it arrives.
	sizes := map[string]int64{current.SDHash: int64(len(sd))}
	for _, blob := range blobs {
		sizes[blob.hash] = int64(blob.length)
	}
	if err := pinner.Store.PinStream(current.SDHash, sizes); err != nil {
		if errors.Is(err, blobstore.ErrNoRoom) {
			return errors.New("not enough room: with this stream, pinned content would be more than the disk limit. Unpin something or raise the limit")
		}
		return err
	}
	pinner.update(current, func(j *Job) {
		j.Total = len(blobs) + 1
		j.Have = 1
		for _, blob := range blobs {
			if pinner.Store.Has(blob.hash) {
				j.Have++
			}
		}
	})

	concurrency := pinner.Concurrency
	if concurrency <= 0 {
		concurrency = DefaultConcurrency
	}
	work := make(chan wanted)
	var group sync.WaitGroup
	for i := 0; i < concurrency; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			for blob := range work {
				if pinner.Store.Has(blob.hash) {
					continue
				}
				data, err := pinner.get(ctx, current, blob.hash, blob.length)
				if err == nil && len(data) != blob.length {
					err = errors.New("the blob is not the length the descriptor gives")
				}
				pinner.update(current, func(j *Job) {
					if err != nil {
						j.Failed++
						return
					}
					j.Have++
					j.Bytes += int64(len(data))
				})
			}
		}()
	}
	for _, blob := range blobs {
		select {
		case work <- blob:
		case <-ctx.Done():
		}
		if ctx.Err() != nil {
			break
		}
	}
	close(work)
	group.Wait()
	return ctx.Err()
}

// get returns the blob from the store or, failing that, from the peers that have it.
func (pinner *Pinner) get(ctx context.Context, current *job, hash string, maxLength int) ([]byte, error) {
	if data, ok := pinner.Store.Get(hash); ok {
		return data, nil
	}
	pinner.mutex.Lock()
	candidates := append(append([]string(nil), current.good...), current.hints...)
	pinner.mutex.Unlock()

	tried := map[string]bool{}
	var lastErr error = errors.New("no peer has it")
	try := func(addresses []string) ([]byte, bool) {
		for _, address := range addresses {
			if ctx.Err() != nil {
				return nil, false
			}
			if tried[address] || len(tried) >= maxPeersPerBlob {
				continue
			}
			tried[address] = true
			data, err := pinner.Fetcher.Fetch(ctx, address, hash, maxLength)
			if err != nil {
				lastErr = err
				continue
			}
			pinner.remember(current, address)
			return data, true
		}
		return nil, false
	}

	if data, ok := try(candidates); ok {
		return pinner.keep(hash, data)
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if pinner.Finder != nil && len(tried) < maxPeersPerBlob {
		raw, err := hex.DecodeString(hash)
		if err == nil && len(raw) == len(dht.ID{}) {
			var id dht.ID
			copy(id[:], raw)
			lookup, cancel := context.WithTimeout(ctx, lookupTimeout)
			peers := pinner.Finder.FindPeers(lookup, id)
			cancel()
			var addresses []string
			for _, found := range peers {
				if found.TCPPort > 0 {
					addresses = append(addresses, net.JoinHostPort(found.IP.String(), strconv.Itoa(found.TCPPort)))
				}
			}
			if data, ok := try(addresses); ok {
				return pinner.keep(hash, data)
			}
		}
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return nil, lastErr
}

func (pinner *Pinner) keep(hash string, data []byte) ([]byte, error) {
	if err := pinner.Store.Set(hash, data); err != nil {
		return nil, err
	}
	return data, nil
}

// remember puts a peer that served this stream first in line for its other blobs.
func (pinner *Pinner) remember(current *job, address string) {
	pinner.mutex.Lock()
	defer pinner.mutex.Unlock()
	for _, known := range current.good {
		if known == address {
			return
		}
	}
	if len(current.good) < goodPeersKept {
		current.good = append(current.good, address)
	}
}

func validAddress(address string) error {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return errors.New("must be host:port")
	}
	number, err := strconv.Atoi(port)
	if host == "" || err != nil || number < 1 || number > 65535 {
		return errors.New("must be host:port")
	}
	return nil
}
