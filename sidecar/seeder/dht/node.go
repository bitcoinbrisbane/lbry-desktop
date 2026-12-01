// TEMPORARY: replaced by the daemon's DHT (bitcoinbrisbane/lbry-desktop#806, #807).
// Delete with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package dht

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

const (
	maxDatagram    = 1400 // what the protocol allows; a bigger one is dropped
	rpcIDSize      = 20
	requestTimeout = 5 * time.Second
	protocolKey    = "protocolVersion"
	protocolNumber = 1
	defaultWorkers = 64
)

const (
	typeRequest  = 0
	typeResponse = 1
	typeError    = 2
)

// DefaultSeeds are the nodes everyone starts from.
var DefaultSeeds = []string{
	"dht.lbry.grin.io:4444",
	"dht.lizard.technology:4444",
	"lbrynet1.lbry.com:4444",
	"lbrynet2.lbry.com:4444",
	"lbrynet3.lbry.com:4444",
	"lbrynet4.lbry.com:4444",
	"s1.lbry.network:4444",
	"s2.lbry.network:4444",
}

type Config struct {
	ID ID
	// Listen is the UDP address, for example "0.0.0.0:4445".
	Listen string
	Seeds  []string
	// AllowPrivate lets nodes and blob peers on private or loopback addresses in. Only tests and private networks
	// want it: otherwise a peer could announce an address inside someone's network for others to connect to.
	AllowPrivate bool
	// Workers bounds how many datagrams are handled at once. Zero means the default.
	Workers int
	// RatePerSecond and Burst limit how often one address may ask. Zero means the default.
	RatePerSecond float64
	Burst         float64
	// Now is the clock. Nil means time.Now.
	Now func() time.Time
}

// Stats says how the node is doing.
type Stats struct {
	Nodes     int   `json:"nodes"`
	Values    int   `json:"values"`
	Announced int64 `json:"announced"`
}

type reply struct {
	payload any
	nodeID  []byte
	failure string
}

type pendingCall struct {
	to    *net.UDPAddr
	reply chan reply
}

type Node struct {
	config  Config
	conn    *net.UDPConn
	now     func() time.Time
	routing *routingTable
	values  *valueStore
	tokens  *tokenManager
	limiter *rateLimiter
	workers chan struct{}

	pendingMutex sync.Mutex
	pending      map[string]*pendingCall

	closeOnce sync.Once
	closed    chan struct{}
	group     sync.WaitGroup

	announced atomic.Int64

	// Who has reached us unasked: a request from an address we never sent anything to cannot have come back through
	// a NAT mapping our own traffic opened, so it shows the port is reachable from outside.
	reachMutex  sync.Mutex
	contacted   map[string]struct{}
	inbound     int64
	lastInbound time.Time
}

// maxContacted bounds the memory of who we have sent to. When it is full the memory starts again, which can only
// make a recent contact count as an unasked request once.
const maxContacted = 8192

// New makes a node. It does not use the network: Start does.
func New(config Config) *Node {
	if config.Workers <= 0 {
		config.Workers = defaultWorkers
	}
	if config.RatePerSecond <= 0 {
		config.RatePerSecond = 10
	}
	if config.Burst <= 0 {
		config.Burst = 30
	}
	now := config.Now
	if now == nil {
		now = time.Now
	}
	return &Node{
		config:  config,
		now:     now,
		routing: &routingTable{self: config.ID},
		values:  newValueStore(),
		tokens:  newTokenManager(now()),
		limiter: newRateLimiter(config.RatePerSecond, config.Burst),
		workers: make(chan struct{}, config.Workers),
		pending: map[string]*pendingCall{},
		closed:  make(chan struct{}),

		contacted: map[string]struct{}{},
	}
}

// Start opens the UDP port and starts answering. It does not contact anyone: Bootstrap does.
func (node *Node) Start() error {
	address, err := net.ResolveUDPAddr("udp4", node.config.Listen)
	if err != nil {
		return fmt.Errorf("dht: %w", err)
	}
	conn, err := net.ListenUDP("udp4", address)
	if err != nil {
		return fmt.Errorf("dht: %w", err)
	}
	node.conn = conn
	node.group.Add(2)
	go node.readLoop()
	go node.housekeeping()
	return nil
}

// Addr is the address the node listens on, with the port that was chosen when it was asked for 0.
func (node *Node) Addr() *net.UDPAddr {
	return node.conn.LocalAddr().(*net.UDPAddr)
}

// Close stops the node and waits for what it was doing.
func (node *Node) Close() {
	node.closeOnce.Do(func() {
		close(node.closed)
		if node.conn != nil {
			node.conn.Close()
		}
	})
	node.group.Wait()
}

func (node *Node) Stats() Stats {
	return Stats{Nodes: node.routing.size(), Values: node.values.count(), Announced: node.announced.Load()}
}

// NodeInfo is a node in the routing table, for showing to the person who runs this one.
type NodeInfo struct {
	ID       ID
	IP       net.IP
	UDPPort  int
	LastSeen time.Time
}

// Nodes is a snapshot of the routing table, the most recently heard from first, at most limit of them.
func (node *Node) Nodes(limit int) []NodeInfo {
	node.routing.mutex.Lock()
	var all []NodeInfo
	for i := range node.routing.buckets {
		for _, peer := range node.routing.buckets[i] {
			all = append(all, NodeInfo{ID: peer.ID, IP: peer.IP, UDPPort: peer.UDPPort, LastSeen: peer.LastSeen})
		}
	}
	node.routing.mutex.Unlock()
	sort.Slice(all, func(i, j int) bool { return all[i].LastSeen.After(all[j].LastSeen) })
	if limit > 0 && len(all) > limit {
		all = all[:limit]
	}
	return all
}

func (node *Node) markContacted(ip net.IP) {
	node.reachMutex.Lock()
	defer node.reachMutex.Unlock()
	if len(node.contacted) >= maxContacted {
		node.contacted = map[string]struct{}{}
	}
	node.contacted[ip.String()] = struct{}{}
}

// noteRequest counts a request from an address we have never sent anything to.
func (node *Node) noteRequest(ip net.IP) {
	node.reachMutex.Lock()
	defer node.reachMutex.Unlock()
	if _, known := node.contacted[ip.String()]; known {
		return
	}
	node.inbound++
	node.lastInbound = node.now()
}

// Inbound is how many requests have reached this node unasked (from an address it had not sent anything to), and
// when the last did. It is the evidence the UDP port can be reached from outside.
func (node *Node) Inbound() (count int64, last time.Time) {
	node.reachMutex.Lock()
	defer node.reachMutex.Unlock()
	return node.inbound, node.lastInbound
}

func (node *Node) isClosed() bool {
	select {
	case <-node.closed:
		return true
	default:
		return false
	}
}

// usable says whether an address may be a node or a blob peer.
func (node *Node) usable(ip net.IP) bool {
	ip4 := ip.To4()
	if ip4 == nil || ip4.IsUnspecified() || ip4.IsMulticast() {
		return false
	}
	if !node.config.AllowPrivate && (ip4.IsLoopback() || ip4.IsPrivate() || ip4.IsLinkLocalUnicast()) {
		return false
	}
	return true
}

func (node *Node) readLoop() {
	defer node.group.Done()
	buffer := make([]byte, 2048)
	for {
		length, from, err := node.conn.ReadFromUDP(buffer)
		if err != nil {
			if node.isClosed() {
				return
			}
			time.Sleep(10 * time.Millisecond)
			continue
		}
		if length > maxDatagram || from.IP.To4() == nil || !node.limiter.allow(from.IP, node.now()) {
			continue
		}
		data := append([]byte(nil), buffer[:length]...)
		select {
		case node.workers <- struct{}{}:
			node.group.Add(1)
			go func() {
				defer node.group.Done()
				defer func() { <-node.workers }()
				defer func() { recover() }() // a datagram can be anything, and none may stop the node
				node.handle(data, from)
			}()
		default:
			// Busy: drop it. UDP callers retry.
		}
	}
}

// housekeeping drops old announcements and refreshes the routing table.
func (node *Node) housekeeping() {
	defer node.group.Done()
	expire := time.NewTicker(10 * time.Minute)
	refresh := time.NewTicker(15 * time.Minute)
	defer expire.Stop()
	defer refresh.Stop()
	for {
		select {
		case <-node.closed:
			return
		case <-expire.C:
			node.values.expire(node.now())
		case <-refresh.C:
			ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
			var random ID
			rand.Read(random[:])
			node.lookup(ctx, random)
			cancel()
		}
	}
}

// --- what a datagram says ---

type message struct {
	kind    int64
	rpcID   []byte
	nodeID  ID
	payload any
	args    []any
}

func parseMessage(data []byte) (*message, bool) {
	decoded, err := decode(data)
	if err != nil {
		return nil, false
	}
	fields, ok := decoded.(map[string]any)
	if !ok {
		return nil, false
	}
	kind, ok := fields["0"].(int64)
	rpcID, ok2 := fields["1"].([]byte)
	nodeID, ok3 := fields["2"].([]byte)
	if !ok || !ok2 || !ok3 || len(rpcID) == 0 || len(rpcID) > 32 || len(nodeID) != HashSize {
		return nil, false
	}
	parsed := &message{kind: kind, rpcID: rpcID, payload: fields["3"]}
	copy(parsed.nodeID[:], nodeID)
	parsed.args, _ = fields["4"].([]any)
	return parsed, true
}

func (node *Node) handle(data []byte, from *net.UDPAddr) {
	message, ok := parseMessage(data)
	if !ok || message.nodeID == node.config.ID {
		return
	}
	switch message.kind {
	case typeRequest:
		if node.usable(from.IP) {
			node.routing.add(Peer{ID: message.nodeID, IP: from.IP, UDPPort: from.Port}, node.now())
			node.noteRequest(from.IP)
		}
		node.handleRequest(message, from)
	case typeResponse, typeError:
		node.deliver(message, from)
	}
}

// deliver hands an answer to whoever is waiting for it, if it came from the node that was asked.
func (node *Node) deliver(message *message, from *net.UDPAddr) {
	node.pendingMutex.Lock()
	call, ok := node.pending[string(message.rpcID)]
	node.pendingMutex.Unlock()
	if !ok || !call.to.IP.Equal(from.IP) || call.to.Port != from.Port {
		return
	}
	answer := reply{payload: message.payload, nodeID: message.nodeID[:]}
	if message.kind == typeError {
		answer.failure = fmt.Sprint(message.payload)
	}
	select {
	case call.reply <- answer:
	default:
		// A second answer to the same request: ignore it.
	}
}

func (node *Node) send(to *net.UDPAddr, kind int, rpcID []byte, payload any, args []any) {
	datagram := map[int]any{0: kind, 1: rpcID, 2: node.config.ID[:], 3: payload}
	if args != nil {
		datagram[4] = args
	}
	data, err := encode(datagram)
	if err != nil || len(data) > maxDatagram {
		return
	}
	node.conn.WriteToUDP(data, to)
}

var errTimeout = errors.New("dht: no answer")

// request asks a node something and waits for the answer.
func (node *Node) request(ctx context.Context, to *net.UDPAddr, method string, args []any) (reply, error) {
	rpcID := make([]byte, rpcIDSize)
	rand.Read(rpcID)
	call := &pendingCall{to: to, reply: make(chan reply, 1)}
	node.pendingMutex.Lock()
	node.pending[string(rpcID)] = call
	node.pendingMutex.Unlock()
	defer func() {
		node.pendingMutex.Lock()
		delete(node.pending, string(rpcID))
		node.pendingMutex.Unlock()
	}()

	node.markContacted(to.IP)
	node.send(to, typeRequest, rpcID, []byte(method), args)
	timer := time.NewTimer(requestTimeout)
	defer timer.Stop()
	select {
	case answer := <-call.reply:
		// It answered, so it is there.
		if len(answer.nodeID) == HashSize && node.usable(to.IP) {
			var id ID
			copy(id[:], answer.nodeID)
			node.routing.add(Peer{ID: id, IP: to.IP, UDPPort: to.Port}, node.now())
		}
		if answer.failure != "" {
			return answer, fmt.Errorf("dht: %s: %s", method, answer.failure)
		}
		return answer, nil
	case <-timer.C:
		return reply{}, errTimeout
	case <-ctx.Done():
		return reply{}, ctx.Err()
	case <-node.closed:
		return reply{}, errors.New("dht: closed")
	}
}

// withVersion adds the protocol version, as the Python nodes do, to the last argument when that is a dictionary.
func withVersion(args []any, extra map[string]any) []any {
	options := map[string]any{protocolKey: protocolNumber}
	for key, value := range extra {
		options[key] = value
	}
	return append(args, options)
}

// --- answering requests ---

func (node *Node) handleRequest(message *message, from *net.UDPAddr) {
	method, _ := message.payload.([]byte)
	var payload any
	var err error
	switch string(method) {
	case "ping":
		payload = []byte("pong")
	case "findNode":
		payload, err = node.handleFindNode(message, from)
	case "findValue":
		payload, err = node.handleFindValue(message, from)
	case "store":
		payload, err = node.handleStore(message, from)
	default:
		err = errors.New("unknown method")
	}
	if err != nil {
		node.send(from, typeError, message.rpcID, []byte(err.Error()), nil)
		return
	}
	node.send(from, typeResponse, message.rpcID, payload, nil)
}

func keyArgument(args []any) (ID, bool) {
	var key ID
	if len(args) == 0 {
		return key, false
	}
	raw, ok := args[0].([]byte)
	if !ok || len(raw) != HashSize {
		return key, false
	}
	copy(key[:], raw)
	return key, true
}

// contactList writes nodes as the Python nodes do: id, the address as text, the UDP port.
func contactList(peers []Peer, except ID) []any {
	list := []any{}
	for _, peer := range peers {
		if peer.ID == except {
			continue
		}
		list = append(list, []any{peer.ID[:], []byte(peer.IP.To4().String()), int64(peer.UDPPort)})
	}
	return list
}

func (node *Node) handleFindNode(message *message, from *net.UDPAddr) (any, error) {
	key, ok := keyArgument(message.args)
	if !ok {
		return nil, errors.New("bad key")
	}
	contacts := contactList(node.routing.closest(key, K+1), message.nodeID)
	if len(contacts) > K {
		contacts = contacts[:K]
	}
	return contacts, nil
}

func (node *Node) handleFindValue(message *message, from *net.UDPAddr) (any, error) {
	key, ok := keyArgument(message.args)
	if !ok {
		return nil, errors.New("bad key")
	}
	page := 0
	if len(message.args) > 1 {
		if options, ok := message.args[len(message.args)-1].(map[string]any); ok {
			if number, ok := options["p"].(int64); ok && number > 0 && number < 1000 {
				page = int(number)
			}
		}
	}

	contacts := contactList(node.routing.closest(key, K+1), message.nodeID)
	if len(contacts) > K {
		contacts = contacts[:K]
	}
	answer := map[string]any{
		"token":     node.tokens.token(from.IP, message.nodeID, node.now()),
		"contacts":  contacts,
		protocolKey: int64(protocolNumber),
	}
	if holders := node.values.peers(key, node.now()); len(holders) > 0 {
		pages := (len(holders) + K - 1) / K
		answer["p"] = int64(pages)
		if page < pages {
			compact := []any{}
			for _, holder := range holders[page*K : min((page+1)*K, len(holders))] {
				entry := make([]byte, 0, 6+HashSize)
				entry = append(entry, holder.ip.To4()...)
				entry = binary.BigEndian.AppendUint16(entry, uint16(holder.tcpPort))
				entry = append(entry, holder.nodeID[:]...)
				compact = append(compact, entry)
			}
			answer[string(key[:])] = compact
		}
	}
	return answer, nil
}

// handleStore keeps an announcement. The address kept is the one the datagram came from, never one it names, and
// the token proves the sender asked us from that address a moment ago.
func (node *Node) handleStore(message *message, from *net.UDPAddr) (any, error) {
	if len(message.args) < 3 {
		return nil, errors.New("bad arguments")
	}
	key, ok := keyArgument(message.args)
	token, ok2 := message.args[1].([]byte)
	port, ok3 := message.args[2].(int64)
	if !ok || !ok2 || !ok3 || port < 1 || port > 65535 {
		return nil, errors.New("bad arguments")
	}
	if !node.usable(from.IP) {
		return nil, errors.New("address not allowed")
	}
	if !node.tokens.valid(token, from.IP, message.nodeID, node.now()) {
		return nil, errors.New("invalid token")
	}
	now := node.now()
	stored := node.values.add(key, storedPeer{ip: from.IP.To4(), tcpPort: int(port), nodeID: message.nodeID, expires: now.Add(valueLifetime)}, now)
	if !stored {
		return nil, errors.New("storage full")
	}
	return []byte("OK"), nil
}
