// TEMPORARY: replaced by the daemon's DHT (bitcoinbrisbane/lbry-desktop#806, #807).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package dht

import (
	"crypto/rand"
	"crypto/sha512"
	"net"
	"sort"
	"strconv"
	"sync"
	"time"
)

const (
	HashSize = 48 // a SHA-384 hash: node ids and blob hashes
	K        = 8  // nodes per bucket, nodes asked to store, and peers in one page of an answer
)

// ID is a node id or a blob hash.
type ID [HashSize]byte

func distance(a, b ID) ID {
	var d ID
	for i := range d {
		d[i] = a[i] ^ b[i]
	}
	return d
}

func closer(key, a, b ID) bool {
	da, db := distance(key, a), distance(key, b)
	for i := range da {
		if da[i] != db[i] {
			return da[i] < db[i]
		}
	}
	return false
}

// Peer is a node, or a node that holds a blob.
type Peer struct {
	ID       ID
	IP       net.IP
	UDPPort  int
	TCPPort  int // the blob port, for a peer that holds a blob
	LastSeen time.Time
}

// --- routing table ---

type routingTable struct {
	self    ID
	mutex   sync.Mutex
	buckets [HashSize * 8][]Peer
}

func (table *routingTable) index(id ID) int {
	d := distance(table.self, id)
	for i, b := range d {
		if b != 0 {
			for bit := 7; bit >= 0; bit-- {
				if b&(1<<uint(bit)) != 0 {
					return i*8 + 7 - bit
				}
			}
		}
	}
	return HashSize*8 - 1
}

// add records a node we have heard from. A full bucket keeps its nodes unless one has gone quiet for an hour.
func (table *routingTable) add(peer Peer, now time.Time) {
	if peer.ID == table.self {
		return
	}
	table.mutex.Lock()
	defer table.mutex.Unlock()
	bucket := &table.buckets[table.index(peer.ID)]
	peer.LastSeen = now
	for i := range *bucket {
		if (*bucket)[i].ID == peer.ID {
			peer.TCPPort = (*bucket)[i].TCPPort
			(*bucket)[i] = peer
			return
		}
	}
	if len(*bucket) < K {
		*bucket = append(*bucket, peer)
		return
	}
	oldest := 0
	for i := range *bucket {
		if (*bucket)[i].LastSeen.Before((*bucket)[oldest].LastSeen) {
			oldest = i
		}
	}
	if now.Sub((*bucket)[oldest].LastSeen) > time.Hour {
		(*bucket)[oldest] = peer
	}
}

func (table *routingTable) remove(id ID) {
	table.mutex.Lock()
	defer table.mutex.Unlock()
	bucket := &table.buckets[table.index(id)]
	for i := range *bucket {
		if (*bucket)[i].ID == id {
			*bucket = append((*bucket)[:i], (*bucket)[i+1:]...)
			return
		}
	}
}

func (table *routingTable) closest(key ID, count int) []Peer {
	table.mutex.Lock()
	var all []Peer
	for i := range table.buckets {
		all = append(all, table.buckets[i]...)
	}
	table.mutex.Unlock()
	sort.Slice(all, func(i, j int) bool { return closer(key, all[i].ID, all[j].ID) })
	if len(all) > count {
		all = all[:count]
	}
	return all
}

func (table *routingTable) size() int {
	table.mutex.Lock()
	defer table.mutex.Unlock()
	total := 0
	for i := range table.buckets {
		total += len(table.buckets[i])
	}
	return total
}

// --- announcements other nodes sent us ---

const (
	valueLifetime   = 24 * time.Hour
	maxValues       = 50000 // in all
	maxValuesPerIP  = 2000  // from one address, so one node cannot fill the store
	maxPeersPerHash = 64
)

type storedPeer struct {
	ip      net.IP
	tcpPort int
	nodeID  ID
	expires time.Time
}

type valueStore struct {
	mutex  sync.Mutex
	byHash map[ID]map[string]*storedPeer
	perIP  map[string]int
	total  int
}

func newValueStore() *valueStore {
	return &valueStore{byHash: map[ID]map[string]*storedPeer{}, perIP: map[string]int{}}
}

func peerKey(ip net.IP, port int) string {
	return net.JoinHostPort(ip.String(), strconv.Itoa(port))
}

// add records that ip serves the blob. It refreshes an announcement it already has. It says no when a limit is hit.
func (store *valueStore) add(hash ID, peer storedPeer, now time.Time) bool {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	peers := store.byHash[hash]
	key := peerKey(peer.ip, peer.tcpPort)
	if existing, ok := peers[key]; ok {
		existing.expires = peer.expires
		existing.nodeID = peer.nodeID
		return true
	}
	ipKey := peer.ip.String()
	if store.total >= maxValues || store.perIP[ipKey] >= maxValuesPerIP || len(peers) >= maxPeersPerHash {
		store.expireLocked(now)
		if store.total >= maxValues || store.perIP[ipKey] >= maxValuesPerIP || len(peers) >= maxPeersPerHash {
			return false
		}
	}
	if peers == nil {
		peers = map[string]*storedPeer{}
		store.byHash[hash] = peers
	}
	copied := peer
	peers[key] = &copied
	store.perIP[ipKey]++
	store.total++
	return true
}

// peers lists who announced the blob, the longest ago first, so the order is the same from one call to the next
// and pages do not repeat or skip.
func (store *valueStore) peers(hash ID, now time.Time) []storedPeer {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	var out []storedPeer
	for _, peer := range store.byHash[hash] {
		if peer.expires.After(now) {
			out = append(out, *peer)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].expires.Equal(out[j].expires) {
			return out[i].expires.Before(out[j].expires)
		}
		return peerKey(out[i].ip, out[i].tcpPort) < peerKey(out[j].ip, out[j].tcpPort)
	})
	return out
}

func (store *valueStore) expire(now time.Time) {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	store.expireLocked(now)
}

func (store *valueStore) expireLocked(now time.Time) {
	for hash, peers := range store.byHash {
		for key, peer := range peers {
			if !peer.expires.After(now) {
				delete(peers, key)
				store.perIP[peer.ip.String()]--
				if store.perIP[peer.ip.String()] <= 0 {
					delete(store.perIP, peer.ip.String())
				}
				store.total--
			}
		}
		if len(peers) == 0 {
			delete(store.byHash, hash)
		}
	}
}

func (store *valueStore) count() int {
	store.mutex.Lock()
	defer store.mutex.Unlock()
	return store.total
}

// --- tokens ---

const tokenRotation = 5 * time.Minute

// tokenManager makes the tokens that prove a node can be reached at the address it says. A node must ask us (findValue)
// before it may store, so it cannot store for an address it does not own. The secret changes every five minutes and
// the last one still counts, so a token is good for five to ten minutes.
type tokenManager struct {
	mutex    sync.Mutex
	current  [HashSize]byte
	previous [HashSize]byte
	rotated  time.Time
}

func newTokenManager(now time.Time) *tokenManager {
	manager := &tokenManager{rotated: now}
	rand.Read(manager.current[:])
	rand.Read(manager.previous[:])
	return manager
}

func (manager *tokenManager) rotate(now time.Time) {
	if now.Sub(manager.rotated) >= tokenRotation {
		manager.previous = manager.current
		rand.Read(manager.current[:])
		manager.rotated = now
	}
}

func makeToken(secret [HashSize]byte, ip net.IP, id ID) []byte {
	hash := sha512.New384()
	hash.Write(secret[:])
	hash.Write(ip.To4())
	hash.Write(id[:])
	return hash.Sum(nil)
}

func (manager *tokenManager) token(ip net.IP, id ID, now time.Time) []byte {
	manager.mutex.Lock()
	defer manager.mutex.Unlock()
	manager.rotate(now)
	return makeToken(manager.current, ip, id)
}

func (manager *tokenManager) valid(token []byte, ip net.IP, id ID, now time.Time) bool {
	manager.mutex.Lock()
	defer manager.mutex.Unlock()
	manager.rotate(now)
	for _, secret := range [][HashSize]byte{manager.current, manager.previous} {
		if constantTimeEqual(token, makeToken(secret, ip, id)) {
			return true
		}
	}
	return false
}

func constantTimeEqual(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	var diff byte
	for i := range a {
		diff |= a[i] ^ b[i]
	}
	return diff == 0
}

// --- a limit on how often one address may ask ---

type rateLimiter struct {
	mutex   sync.Mutex
	rate    float64 // requests per second
	burst   float64
	buckets map[string]*rateBucket
}

type rateBucket struct {
	tokens float64
	last   time.Time
}

func newRateLimiter(rate, burst float64) *rateLimiter {
	return &rateLimiter{rate: rate, burst: burst, buckets: map[string]*rateBucket{}}
}

// allow says whether the address may send one more request now.
func (limiter *rateLimiter) allow(ip net.IP, now time.Time) bool {
	limiter.mutex.Lock()
	defer limiter.mutex.Unlock()
	key := string(ip.To4())
	bucket, ok := limiter.buckets[key]
	if !ok {
		if len(limiter.buckets) >= 20000 {
			// A flood from many addresses: forget the ones that are quiet instead of growing.
			for k, b := range limiter.buckets {
				if now.Sub(b.last) > time.Minute {
					delete(limiter.buckets, k)
				}
			}
			if len(limiter.buckets) >= 20000 {
				return false
			}
		}
		bucket = &rateBucket{tokens: limiter.burst, last: now}
		limiter.buckets[key] = bucket
	}
	bucket.tokens = min(limiter.burst, bucket.tokens+now.Sub(bucket.last).Seconds()*limiter.rate)
	bucket.last = now
	if bucket.tokens < 1 {
		return false
	}
	bucket.tokens--
	return true
}
