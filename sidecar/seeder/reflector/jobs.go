// TEMPORARY: replaced by the daemon's reflector client (bitcoinbrisbane/lbry-desktop#809, lbry-daemon).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package reflector

import (
	"context"
	"errors"
	"fmt"
	"net"
	"sort"
	"strconv"
	"sync"
	"time"

	"lbry/seeder/blobstore"
)

const (
	DefaultMaxJobs = 2
	maxFinished    = 50
	maxServers     = 8
	jobTimeout     = 2 * time.Hour
)

var (
	ErrInvalidHash = errors.New("sd_hash must be 96 lower case hex characters")
	ErrNoServers   = errors.New("no reflector servers are set")
	ErrNotHeld     = errors.New("that stream is not held: only a stream this computer has can be reflected")
	ErrTooMany     = errors.New("too many reflections are running, try again when one has finished")
	ErrClosed      = errors.New("the seeder is stopping")
)

// ServerResult is how the reflection to one server went.
type ServerResult struct {
	Address string `json:"address"`
	State   string `json:"state"` // waiting, running, done or failed
	Result
	Error string `json:"error,omitempty"`
}

// Job is the progress of reflecting one stream to the servers.
type Job struct {
	SDHash   string         `json:"sd_hash"`
	State    string         `json:"state"` // running, done or failed
	Servers  []ServerResult `json:"servers"`
	Started  time.Time      `json:"started"`
	Finished time.Time      `json:"finished,omitzero"`
}

// Store is what a Reflector reads from: the blobs, and whether one is held.
type Store interface {
	Source
	Has(hash string) bool
}

// Reflector pushes streams to its servers, in the background. Nothing is contacted until Start is called.
type Reflector struct {
	Store   Store
	Client  *Client
	Servers []string
	MaxJobs int

	mutex   sync.Mutex
	jobs    map[string]*Job
	order   []string
	closed  bool
	group   sync.WaitGroup
	context context.Context
	cancel  context.CancelFunc
}

func (reflector *Reflector) init() {
	if reflector.jobs == nil {
		reflector.jobs = map[string]*Job{}
		reflector.context, reflector.cancel = context.WithCancel(context.Background())
	}
}

// ValidServers checks a list of "host:port" servers.
func ValidServers(servers []string) error {
	if len(servers) > maxServers {
		return fmt.Errorf("at most %d reflector servers", maxServers)
	}
	for _, address := range servers {
		host, port, err := net.SplitHostPort(address)
		number, numberErr := strconv.Atoi(port)
		if err != nil || host == "" || numberErr != nil || number < 1 || number > 65535 {
			return fmt.Errorf("reflector %q must be host:port", address)
		}
	}
	return nil
}

// Start begins reflecting the stream, and returns at once.
func (reflector *Reflector) Start(sdHash string) (Job, error) {
	if !blobstore.ValidHash(sdHash) {
		return Job{}, ErrInvalidHash
	}
	if len(reflector.Servers) == 0 {
		return Job{}, ErrNoServers
	}
	if !reflector.Store.Has(sdHash) {
		return Job{}, ErrNotHeld
	}
	reflector.mutex.Lock()
	defer reflector.mutex.Unlock()
	reflector.init()
	if reflector.closed {
		return Job{}, ErrClosed
	}
	if existing, ok := reflector.jobs[sdHash]; ok && existing.State == "running" {
		return copyJob(existing), nil
	}
	running := 0
	for _, other := range reflector.jobs {
		if other.State == "running" {
			running++
		}
	}
	maxJobs := reflector.MaxJobs
	if maxJobs <= 0 {
		maxJobs = DefaultMaxJobs
	}
	if running >= maxJobs {
		return Job{}, ErrTooMany
	}
	current := &Job{SDHash: sdHash, State: "running", Started: time.Now()}
	for _, address := range reflector.Servers {
		current.Servers = append(current.Servers, ServerResult{Address: address, State: "waiting"})
	}
	if _, known := reflector.jobs[sdHash]; !known {
		reflector.order = append(reflector.order, sdHash)
	}
	reflector.jobs[sdHash] = current
	reflector.forget()
	reflector.group.Add(1)
	go reflector.run(current)
	return copyJob(current), nil
}

func copyJob(job *Job) Job {
	out := *job
	out.Servers = append([]ServerResult(nil), job.Servers...)
	return out
}

// forget drops the oldest finished jobs. The caller holds the mutex.
func (reflector *Reflector) forget() {
	finished := 0
	for _, hash := range reflector.order {
		if reflector.jobs[hash].State != "running" {
			finished++
		}
	}
	kept := reflector.order[:0]
	for _, hash := range reflector.order {
		if finished > maxFinished && reflector.jobs[hash].State != "running" {
			delete(reflector.jobs, hash)
			finished--
			continue
		}
		kept = append(kept, hash)
	}
	reflector.order = kept
}

// List returns the jobs, newest first.
func (reflector *Reflector) List() []Job {
	reflector.mutex.Lock()
	defer reflector.mutex.Unlock()
	out := make([]Job, 0, len(reflector.jobs))
	for _, current := range reflector.jobs {
		out = append(out, copyJob(current))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Started.After(out[j].Started) })
	return out
}

// Close stops every job and waits for them to end.
func (reflector *Reflector) Close() {
	reflector.mutex.Lock()
	reflector.init()
	reflector.closed = true
	reflector.cancel()
	reflector.mutex.Unlock()
	reflector.group.Wait()
}

func (reflector *Reflector) run(current *Job) {
	defer reflector.group.Done()
	ctx, cancel := context.WithTimeout(reflector.context, jobTimeout)
	defer cancel()
	client := reflector.Client
	if client == nil {
		client = &Client{}
	}
	failed := false
	for i := range current.Servers {
		address := current.Servers[i].Address
		reflector.set(current, func() { current.Servers[i].State = "running" })
		result, err := func() (result Result, err error) {
			// Whatever a server sends, it must not stop the program.
			defer func() {
				if r := recover(); r != nil {
					err = fmt.Errorf("internal error: %v", r)
				}
			}()
			return client.Reflect(ctx, address, reflector.Store, current.SDHash)
		}()
		reflector.set(current, func() {
			current.Servers[i].Result = result
			if err != nil {
				current.Servers[i].State = "failed"
				current.Servers[i].Error = err.Error()
				failed = true
			} else {
				current.Servers[i].State = "done"
			}
		})
	}
	reflector.set(current, func() {
		current.Finished = time.Now()
		current.State = "done"
		if failed {
			current.State = "failed"
		}
	})
}

func (reflector *Reflector) set(current *Job, change func()) {
	reflector.mutex.Lock()
	defer reflector.mutex.Unlock()
	change()
}
