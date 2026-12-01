// TEMPORARY: replaced by the daemon's DHT (bitcoinbrisbane/lbry-desktop#806, #807).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package dht

import (
	"context"
	"encoding/binary"
	"errors"
	"net"
	"sort"
	"sync"
)

const (
	alpha         = 5  // nodes asked at once
	maxRounds     = 12 // a lookup that has not settled by now never will
	maxCandidates = 64 // nodes remembered in one lookup, whatever the answers claim
)

type candidate struct {
	peer      Peer
	queried   bool
	failed    bool
	responded bool
	token     []byte
}

type lookupResult struct {
	closest []candidate // nodes that answered, nearest first
	holders []Peer      // nodes that announced the blob, from the first page of each answer
}

// parseAddress reads an address as the nodes write it: text ("1.2.3.4"), or four raw bytes.
func parseAddress(raw []byte) net.IP {
	if len(raw) == 4 {
		return net.IPv4(raw[0], raw[1], raw[2], raw[3])
	}
	return net.ParseIP(string(raw))
}

func (node *Node) parseContacts(list []any) []Peer {
	var peers []Peer
	for _, item := range list {
		triple, ok := item.([]any)
		if !ok || len(triple) < 3 {
			continue
		}
		rawID, ok1 := triple[0].([]byte)
		rawIP, ok2 := triple[1].([]byte)
		port, ok3 := triple[2].(int64)
		if !ok1 || !ok2 || !ok3 || len(rawID) != HashSize || port < 1 || port > 65535 {
			continue
		}
		ip := parseAddress(rawIP)
		if ip == nil || !node.usable(ip) {
			continue
		}
		var id ID
		copy(id[:], rawID)
		if id == node.config.ID {
			continue
		}
		peers = append(peers, Peer{ID: id, IP: ip.To4(), UDPPort: int(port)})
	}
	return peers
}

// parseHolders reads the compact peers of a findValue answer: four bytes of address, two of TCP port, then the id.
func (node *Node) parseHolders(list []any) []Peer {
	var peers []Peer
	for _, item := range list {
		raw, ok := item.([]byte)
		if !ok || len(raw) < 6 {
			continue
		}
		ip := net.IPv4(raw[0], raw[1], raw[2], raw[3])
		port := int(binary.BigEndian.Uint16(raw[4:6]))
		if port == 0 || !node.usable(ip) {
			continue
		}
		peer := Peer{IP: ip.To4(), TCPPort: port}
		if len(raw) >= 6+HashSize {
			copy(peer.ID[:], raw[6:6+HashSize])
		}
		peers = append(peers, peer)
	}
	return peers
}

// lookup finds the nodes closest to key by asking nodes ever nearer to it. It asks findValue, so each node that
// answers also gives a token to store with, and says who holds the blob if it knows.
func (node *Node) lookup(ctx context.Context, key ID) lookupResult {
	candidates := map[ID]*candidate{}
	for _, peer := range node.routing.closest(key, 2*K) {
		candidates[peer.ID] = &candidate{peer: peer}
	}
	var holders []Peer
	var mutex sync.Mutex

	nearest := func() []*candidate {
		var live []*candidate
		for _, c := range candidates {
			if !c.failed {
				live = append(live, c)
			}
		}
		sort.Slice(live, func(i, j int) bool { return closer(key, live[i].peer.ID, live[j].peer.ID) })
		return live
	}

	for round := 0; round < maxRounds && ctx.Err() == nil && !node.isClosed(); round++ {
		var batch []*candidate
		for i, c := range nearest() {
			if i >= K {
				break
			}
			if !c.queried && len(batch) < alpha {
				batch = append(batch, c)
			}
		}
		if len(batch) == 0 {
			break // the K nearest have all been asked
		}

		var group sync.WaitGroup
		for _, c := range batch {
			c.queried = true
			group.Add(1)
			go func(c *candidate) {
				defer group.Done()
				to := &net.UDPAddr{IP: c.peer.IP, Port: c.peer.UDPPort}
				answer, err := node.request(ctx, to, "findValue", withVersion([]any{key[:]}, map[string]any{"p": int64(0)}))
				mutex.Lock()
				defer mutex.Unlock()
				body, isDict := answer.payload.(map[string]any)
				if err != nil || !isDict {
					c.failed = true
					node.routing.remove(c.peer.ID)
					return
				}
				c.responded = true
				c.token, _ = body["token"].([]byte)
				if contacts, ok := body["contacts"].([]any); ok {
					for _, found := range node.parseContacts(contacts) {
						if _, known := candidates[found.ID]; !known && len(candidates) < maxCandidates {
							candidates[found.ID] = &candidate{peer: found}
						}
					}
				}
				if list, ok := body[string(key[:])].([]any); ok {
					holders = append(holders, node.parseHolders(list)...)
				}
			}(c)
		}
		group.Wait()
	}

	var result lookupResult
	for _, c := range nearest() {
		if c.responded && len(result.closest) < K {
			result.closest = append(result.closest, *c)
		}
	}
	result.holders = holders
	return result
}

// Ping asks a node whether it is there. The answer also puts it in the routing table.
func (node *Node) Ping(ctx context.Context, address *net.UDPAddr) error {
	_, err := node.request(ctx, address, "ping", withVersion(nil, nil))
	return err
}

// Bootstrap contacts the seed nodes and then looks for its own id, which fills the routing table with its neighbours.
// It fails when no seed answers.
func (node *Node) Bootstrap(ctx context.Context) error {
	var answered int
	var mutex sync.Mutex
	var group sync.WaitGroup
	for _, seed := range node.config.Seeds {
		address, err := net.ResolveUDPAddr("udp4", seed)
		if err != nil {
			continue
		}
		group.Add(1)
		go func() {
			defer group.Done()
			if node.Ping(ctx, address) == nil {
				mutex.Lock()
				answered++
				mutex.Unlock()
			}
		}()
	}
	group.Wait()
	if answered == 0 {
		return errors.New("dht: no seed node answered")
	}
	node.lookup(ctx, node.config.ID)
	return nil
}

// FindPeers returns the nodes that announced the blob, as far as the nodes nearest to it say.
func (node *Node) FindPeers(ctx context.Context, hash ID) []Peer {
	seen := map[string]bool{}
	var peers []Peer
	for _, holder := range node.lookup(ctx, hash).holders {
		key := peerKey(holder.IP, holder.TCPPort)
		if !seen[key] {
			seen[key] = true
			peers = append(peers, holder)
		}
	}
	return peers
}

// Announce tells the K nodes nearest to the blob's hash that this node serves it on tcpPort. It returns how many
// stored it.
func (node *Node) Announce(ctx context.Context, hash ID, tcpPort int) (int, error) {
	var targets []candidate
	for _, c := range node.lookup(ctx, hash).closest {
		if len(c.token) > 0 {
			targets = append(targets, c)
		}
	}
	if len(targets) == 0 {
		return 0, errors.New("dht: no nodes to announce to")
	}

	var stored int
	var mutex sync.Mutex
	var group sync.WaitGroup
	for _, target := range targets {
		group.Add(1)
		go func(target candidate) {
			defer group.Done()
			to := &net.UDPAddr{IP: target.peer.IP, Port: target.peer.UDPPort}
			args := withVersion([]any{hash[:], target.token, int64(tcpPort), node.config.ID[:], int64(0)}, nil)
			answer, err := node.request(ctx, to, "store", args)
			if body, ok := answer.payload.([]byte); err == nil && ok && string(body) == "OK" {
				mutex.Lock()
				stored++
				mutex.Unlock()
			}
		}(target)
	}
	group.Wait()
	if stored == 0 {
		return 0, errors.New("dht: no node stored the announcement")
	}
	node.announced.Add(1)
	return stored, nil
}

// AnnounceAll announces every hash, a few at a time. It returns how many were announced and how many failed.
func (node *Node) AnnounceAll(ctx context.Context, hashes []ID, tcpPort, concurrency int) (announced, failed int) {
	if concurrency < 1 {
		concurrency = 1
	}
	work := make(chan ID)
	var mutex sync.Mutex
	var group sync.WaitGroup
	for i := 0; i < concurrency; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			for hash := range work {
				_, err := node.Announce(ctx, hash, tcpPort)
				mutex.Lock()
				if err == nil {
					announced++
				} else {
					failed++
				}
				mutex.Unlock()
			}
		}()
	}
feed:
	for _, hash := range hashes {
		select {
		case work <- hash:
		case <-ctx.Done():
			break feed
		}
	}
	close(work)
	group.Wait()
	return announced, failed
}
