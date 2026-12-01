// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package announce

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"lbry/seeder/dht"
)

type fakeNode struct {
	mutex          sync.Mutex
	bootstrapCalls int
	failBootstraps int
	rounds         [][]dht.ID
	ports          []int
	fail           int
}

func (node *fakeNode) Bootstrap(ctx context.Context) error {
	node.mutex.Lock()
	defer node.mutex.Unlock()
	node.bootstrapCalls++
	if node.bootstrapCalls <= node.failBootstraps {
		return errors.New("no seed answered")
	}
	return nil
}

func (node *fakeNode) AnnounceAll(ctx context.Context, hashes []dht.ID, tcpPort, concurrency int) (int, int) {
	node.mutex.Lock()
	defer node.mutex.Unlock()
	node.rounds = append(node.rounds, hashes)
	node.ports = append(node.ports, tcpPort)
	return len(hashes) - node.fail, node.fail
}

func (node *fakeNode) roundCount() int {
	node.mutex.Lock()
	defer node.mutex.Unlock()
	return len(node.rounds)
}

type fakeStore []string

func (store fakeStore) Hashes() []string { return store }

func hash(c string) string { return strings.Repeat(c, 96) }

func waitFor(t *testing.T, what string, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for !condition() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func run(t *testing.T, announcer *Announcer) context.CancelFunc {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		announcer.Run(ctx)
		close(done)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Error("Run did not return after its context ended")
		}
	})
	return cancel
}

func TestAnnouncesEveryBlobWithTheBlobPort(t *testing.T) {
	node := &fakeNode{}
	announcer := &Announcer{Node: node, Store: fakeStore{hash("a"), hash("b")}, TCPPort: 3334, Interval: time.Hour}
	run(t, announcer)

	waitFor(t, "the first round", func() bool { return announcer.Status().Rounds == 1 })
	if len(node.rounds[0]) != 2 || node.ports[0] != 3334 {
		t.Fatalf("%v on port %v", node.rounds, node.ports)
	}
	status := announcer.Status()
	if !status.Connected || status.LastAnnounced != 2 || status.LastFailed != 0 || status.LastRound.IsZero() {
		t.Fatalf("%+v", status)
	}
}

func TestSkipsNamesThatAreNotHashesAndAnnouncesNothingWhenEmpty(t *testing.T) {
	node := &fakeNode{}
	announcer := &Announcer{Node: node, Store: fakeStore{hash("a"), "not hex", "abcd", strings.Repeat("g", 96)}, TCPPort: 3334}
	run(t, announcer)
	waitFor(t, "a round", func() bool { return announcer.Status().Rounds == 1 })
	if len(node.rounds[0]) != 1 {
		t.Fatalf("announced %d, want only the valid hash", len(node.rounds[0]))
	}

	empty := &fakeNode{}
	emptyAnnouncer := &Announcer{Node: empty, Store: fakeStore{}, TCPPort: 3334}
	run(t, emptyAnnouncer)
	waitFor(t, "a round", func() bool { return emptyAnnouncer.Status().Rounds == 1 })
	if empty.roundCount() != 0 {
		t.Fatal("AnnounceAll was called with nothing to announce")
	}
}

func TestRetriesTheBootstrapUntilItWorksAndOnlyThenAnnounces(t *testing.T) {
	node := &fakeNode{failBootstraps: 3}
	announcer := &Announcer{Node: node, Store: fakeStore{hash("a")}, TCPPort: 3334, Retry: 5 * time.Millisecond, MaxRetry: 10 * time.Millisecond}
	run(t, announcer)

	waitFor(t, "a round after the retries", func() bool { return announcer.Status().Rounds == 1 })
	node.mutex.Lock()
	calls := node.bootstrapCalls
	node.mutex.Unlock()
	if calls != 4 {
		t.Fatalf("bootstrapped %d times, want 3 failures and 1 success", calls)
	}
}

func TestAnnouncesAgainAfterTheInterval(t *testing.T) {
	node := &fakeNode{}
	announcer := &Announcer{Node: node, Store: fakeStore{hash("a")}, TCPPort: 3334, Interval: 20 * time.Millisecond}
	run(t, announcer)
	waitFor(t, "three rounds", func() bool { return announcer.Status().Rounds >= 3 })
}

func TestReportsFailures(t *testing.T) {
	node := &fakeNode{fail: 1}
	announcer := &Announcer{Node: node, Store: fakeStore{hash("a"), hash("b")}, TCPPort: 3334}
	run(t, announcer)
	waitFor(t, "a round", func() bool { return announcer.Status().Rounds == 1 })
	if status := announcer.Status(); status.LastAnnounced != 1 || status.LastFailed != 1 {
		t.Fatalf("%+v", status)
	}
}

func TestStopsWhileWaitingToRetry(t *testing.T) {
	node := &fakeNode{failBootstraps: 1 << 30}
	announcer := &Announcer{Node: node, Store: fakeStore{}, TCPPort: 3334, Retry: time.Hour}
	cancel := run(t, announcer)
	waitFor(t, "the first attempt", func() bool {
		node.mutex.Lock()
		defer node.mutex.Unlock()
		return node.bootstrapCalls == 1
	})
	cancel()
	if announcer.Status().Connected {
		t.Fatal("reported connected without ever bootstrapping")
	}
}

type liveStore struct {
	mutex  sync.Mutex
	hashes []string
}

func (store *liveStore) Hashes() []string {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	return append([]string(nil), store.hashes...)
}

func (store *liveStore) add(h string) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	store.hashes = append(store.hashes, h)
}

func TestATriggerAnnouncesOnlyTheNewBlobsAtOnceAndManyMakeOneRound(t *testing.T) {
	node := &fakeNode{}
	store := &liveStore{hashes: []string{hash("a")}}
	announcer := &Announcer{Node: node, Store: store, TCPPort: 3334, Interval: time.Hour, Settle: 50 * time.Millisecond}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go announcer.Run(ctx)
	waitFor(t, "the first round", func() bool { return node.roundCount() == 1 })

	// Two blobs arrive close together, and the trigger is pulled for each: one round, with just the new blobs.
	store.add(hash("b"))
	announcer.Trigger()
	store.add(hash("c"))
	announcer.Trigger()
	waitFor(t, "the triggered round", func() bool { return node.roundCount() >= 2 })
	time.Sleep(300 * time.Millisecond)
	node.mutex.Lock()
	defer node.mutex.Unlock()
	if len(node.rounds) != 2 {
		t.Fatalf("%d rounds, want 2 (one at start, one triggered)", len(node.rounds))
	}
	if len(node.rounds[1]) != 2 {
		t.Fatalf("the triggered round announced %d blobs, want only the 2 new ones", len(node.rounds[1]))
	}
}

func TestATriggerWithNothingNewAnnouncesNothing(t *testing.T) {
	node := &fakeNode{}
	store := &liveStore{hashes: []string{hash("a")}}
	announcer := &Announcer{Node: node, Store: store, Interval: time.Hour, Settle: 20 * time.Millisecond}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go announcer.Run(ctx)
	waitFor(t, "the first round", func() bool { return node.roundCount() == 1 })
	announcer.Trigger()
	time.Sleep(300 * time.Millisecond)
	node.mutex.Lock()
	defer node.mutex.Unlock()
	// The round ran (it is counted) but found nothing new, so the DHT was not asked to announce anything.
	if len(node.rounds) != 1 || announcer.Status().Rounds != 2 {
		t.Fatalf("announce calls %d, rounds %d", len(node.rounds), announcer.Status().Rounds)
	}
}

func TestTheHourlyRoundAnnouncesEverythingAgain(t *testing.T) {
	node := &fakeNode{}
	store := &liveStore{hashes: []string{hash("a"), hash("b")}}
	announcer := &Announcer{Node: node, Store: store, Interval: 80 * time.Millisecond}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go announcer.Run(ctx)
	waitFor(t, "two timed rounds", func() bool { return node.roundCount() >= 2 })
	node.mutex.Lock()
	defer node.mutex.Unlock()
	if len(node.rounds[1]) != 2 {
		t.Fatalf("the second timed round announced %d blobs, want all 2", len(node.rounds[1]))
	}
}

func TestTriggerNeverBlocksWithoutARunningAnnouncer(t *testing.T) {
	announcer := &Announcer{Node: &fakeNode{}, Store: fakeStore{}}
	done := make(chan struct{})
	go func() {
		for i := 0; i < 100; i++ {
			announcer.Trigger()
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Trigger blocked")
	}
}
