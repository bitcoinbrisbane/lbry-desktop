// TEMPORARY: replaced by the daemon's announcing (bitcoinbrisbane/lbry-desktop#806, #808).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package announce

import (
	"context"
	"encoding/hex"
	"sync"
	"time"

	"lbry/seeder/dht"
)

// Node is the part of a DHT node the announcer uses.
type Node interface {
	Bootstrap(ctx context.Context) error
	AnnounceAll(ctx context.Context, hashes []dht.ID, tcpPort, concurrency int) (announced, failed int)
}

// Store is the part of the blob store it uses.
type Store interface {
	Hashes() []string
}

// Status says what the announcer has done.
type Status struct {
	Connected     bool      `json:"connected"`
	Rounds        int       `json:"rounds"`
	LastAnnounced int       `json:"last_announced"`
	LastFailed    int       `json:"last_failed"`
	LastRound     time.Time `json:"last_round"`
}

// Announcer joins the DHT and then tells it, once an hour, which blobs this node serves. Nodes forget an
// announcement after a day, so an hour keeps them found with room for a missed round.
type Announcer struct {
	Node        Node
	Store       Store
	TCPPort     int
	Interval    time.Duration // between rounds, an hour when zero
	Retry       time.Duration // first wait after a failed bootstrap, doubling to MaxRetry
	MaxRetry    time.Duration
	Concurrency int

	mutex  sync.Mutex
	status Status
}

func (announcer *Announcer) Status() Status {
	announcer.mutex.Lock()
	defer announcer.mutex.Unlock()
	return announcer.status
}

// Run blocks until ctx is done. It tries to join the DHT until it succeeds, waiting longer between tries, because
// the network may not be reachable yet when the app starts.
func (announcer *Announcer) Run(ctx context.Context) {
	interval := announcer.Interval
	if interval <= 0 {
		interval = time.Hour
	}
	retry := announcer.Retry
	if retry <= 0 {
		retry = 30 * time.Second
	}
	maxRetry := announcer.MaxRetry
	if maxRetry <= 0 {
		maxRetry = 10 * time.Minute
	}
	concurrency := announcer.Concurrency
	if concurrency <= 0 {
		concurrency = 8
	}

	for ctx.Err() == nil {
		if announcer.Node.Bootstrap(ctx) == nil {
			break
		}
		if !sleep(ctx, retry) {
			return
		}
		retry = min(retry*2, maxRetry)
	}
	announcer.mutex.Lock()
	announcer.status.Connected = true
	announcer.mutex.Unlock()

	for {
		announcer.round(ctx, concurrency)
		if !sleep(ctx, interval) {
			return
		}
	}
}

func (announcer *Announcer) round(ctx context.Context, concurrency int) {
	var hashes []dht.ID
	for _, text := range announcer.Store.Hashes() {
		raw, err := hex.DecodeString(text)
		if err != nil || len(raw) != dht.HashSize {
			continue
		}
		var id dht.ID
		copy(id[:], raw)
		hashes = append(hashes, id)
	}
	announced, failed := 0, 0
	if len(hashes) > 0 {
		announced, failed = announcer.Node.AnnounceAll(ctx, hashes, announcer.TCPPort, concurrency)
	}
	announcer.mutex.Lock()
	announcer.status.Rounds++
	announcer.status.LastAnnounced = announced
	announcer.status.LastFailed = failed
	announcer.status.LastRound = time.Now()
	announcer.mutex.Unlock()
}

// sleep waits for the time, or returns false when ctx ends first.
func sleep(ctx context.Context, wait time.Duration) bool {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-ctx.Done():
		return false
	}
}
