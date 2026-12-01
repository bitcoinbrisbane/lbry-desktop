// TEMPORARY: goes with sidecar/seeder, see bitcoinbrisbane/lbry-desktop#814.
package dht

import (
	"bytes"
	"context"
	"crypto/rand"
	"fmt"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

// --- bencode ---

func TestDatagramsRoundTripWithIntegerKeys(t *testing.T) {
	data, err := encode(map[int]any{0: 0, 1: []byte("rpc"), 2: []byte("id"), 3: []byte("ping"), 4: []any{int64(7), []byte("x"), map[string]any{"p": 1}}})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(data, []byte("di0ei0e")) {
		t.Fatalf("keys are not integers: %q", data)
	}
	decoded, err := decode(data)
	if err != nil {
		t.Fatal(err)
	}
	fields := decoded.(map[string]any)
	if fields["0"] != int64(0) || string(fields["1"].([]byte)) != "rpc" || len(fields["4"].([]any)) != 3 {
		t.Fatalf("%#v", fields)
	}
}

func TestBencodeRefusesWhatIsMalformedOrHostile(t *testing.T) {
	deep := strings.Repeat("l", 200) + strings.Repeat("e", 200)
	for name, input := range map[string]string{
		"empty":             "",
		"truncated list":    "li1e",
		"truncated string":  "10:abc",
		"huge length":       "99999999:abc",
		"negative length":   "-1:abc",
		"no colon":          "5abc",
		"bad integer":       "i12x3e",
		"empty integer":     "ie",
		"unterminated dict": "d1:a",
		"too deep":          deep,
		"unknown type":      "x",
	} {
		if _, err := decode([]byte(input)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := decode([]byte("i5eTRAILING")); err != nil {
		t.Errorf("trailing bytes after a value are ignored: %v", err)
	}
}

// --- state ---

func TestTokensAreBoundToTheAddressAndTheNodeAndExpire(t *testing.T) {
	now := time.Unix(1000, 0)
	manager := newTokenManager(now)
	ip := net.ParseIP("1.2.3.4")
	var a, b ID
	a[0], b[0] = 1, 2

	token := manager.token(ip, a, now)
	if !manager.valid(token, ip, a, now) {
		t.Fatal("a fresh token is not valid")
	}
	if manager.valid(token, net.ParseIP("1.2.3.5"), a, now) || manager.valid(token, ip, b, now) || manager.valid(nil, ip, a, now) {
		t.Fatal("a token worked for another address, node, or nothing")
	}
	if !manager.valid(token, ip, a, now.Add(6*time.Minute)) {
		t.Fatal("the previous secret should still count")
	}
	if manager.valid(token, ip, a, now.Add(11*time.Minute)) {
		t.Fatal("a token lived past two rotations")
	}
}

func TestRateLimiterAllowsABurstThenRefills(t *testing.T) {
	limiter := newRateLimiter(10, 3)
	now := time.Unix(1000, 0)
	ip := net.ParseIP("9.9.9.9")
	for i := 0; i < 3; i++ {
		if !limiter.allow(ip, now) {
			t.Fatalf("request %d refused inside the burst", i)
		}
	}
	if limiter.allow(ip, now) {
		t.Fatal("a fourth request in the same instant was allowed")
	}
	if !limiter.allow(ip, now.Add(150*time.Millisecond)) {
		t.Fatal("no refill")
	}
	if !limiter.allow(net.ParseIP("8.8.8.8"), now) {
		t.Fatal("one address used another's allowance")
	}
}

func TestValueStoreLimits(t *testing.T) {
	now := time.Unix(1000, 0)
	var hash ID
	hash[0] = 1
	entry := func(i int) storedPeer {
		return storedPeer{ip: net.IPv4(10, byte(i>>16), byte(i>>8), byte(i)).To4(), tcpPort: 3333, expires: now.Add(time.Hour)}
	}

	store := newValueStore()
	for i := 0; i < maxPeersPerHash; i++ {
		if !store.add(hash, entry(i), now) {
			t.Fatalf("refused entry %d", i)
		}
	}
	if store.add(hash, entry(maxPeersPerHash), now) {
		t.Fatal("a hash got more peers than the limit")
	}
	if !store.add(hash, entry(0), now) {
		t.Fatal("refreshing a peer already stored was refused")
	}

	one := newValueStore()
	ip := net.ParseIP("7.7.7.7").To4()
	for i := 0; i < maxValuesPerIP; i++ {
		var other ID
		other[0], other[1], other[2] = 2, byte(i>>8), byte(i)
		if !one.add(other, storedPeer{ip: ip, tcpPort: 3333, expires: now.Add(time.Hour)}, now) {
			t.Fatalf("refused %d from one address", i)
		}
	}
	var extra ID
	extra[0] = 9
	if one.add(extra, storedPeer{ip: ip, tcpPort: 3333, expires: now.Add(time.Hour)}, now) {
		t.Fatal("one address stored more than its limit")
	}

	many := newValueStore()
	for i := 0; i < maxValues; i++ {
		var other ID
		other[0], other[1], other[2] = 3, byte(i>>8), byte(i)
		if !many.add(other, entry(i), now) {
			t.Fatalf("refused entry %d of %d", i, maxValues)
		}
	}
	if many.add(extra, entry(maxValues+1), now) {
		t.Fatal("the store grew past its total limit")
	}
	if many.expire(now.Add(2 * time.Hour)); many.count() != 0 {
		t.Fatalf("%d entries survived expiry", many.count())
	}
}

// --- nodes talking ---

func randomID() ID {
	var id ID
	rand.Read(id[:])
	return id
}

type testNet struct {
	t     *testing.T
	clock func() time.Time
}

func (n testNet) node(seeds ...*Node) *Node {
	var addresses []string
	for _, seed := range seeds {
		addresses = append(addresses, seed.Addr().String())
	}
	node := New(Config{ID: randomID(), Listen: "127.0.0.1:0", Seeds: addresses, AllowPrivate: true, Now: n.clock})
	if err := node.Start(); err != nil {
		n.t.Fatal(err)
	}
	n.t.Cleanup(node.Close)
	return node
}

func context5(t *testing.T) context.Context {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func TestPingPutsBothNodesInEachOthersRoutingTable(t *testing.T) {
	n := testNet{t: t}
	a, b := n.node(), n.node()
	if err := b.Ping(context5(t), a.Addr()); err != nil {
		t.Fatal(err)
	}
	if b.Stats().Nodes != 1 || a.Stats().Nodes != 1 {
		t.Fatalf("a knows %d, b knows %d", a.Stats().Nodes, b.Stats().Nodes)
	}
}

func TestNodesFindEachOtherThroughASeed(t *testing.T) {
	n := testNet{t: t}
	seed := n.node()
	b := n.node(seed)
	c := n.node(seed)
	d := n.node(seed)
	for _, node := range []*Node{b, c, d} {
		if err := node.Bootstrap(context5(t)); err != nil {
			t.Fatal(err)
		}
	}
	// d bootstrapped last: the seed told it about b and c.
	if d.Stats().Nodes < 3 {
		t.Fatalf("d knows %d nodes, want the seed, b and c", d.Stats().Nodes)
	}
}

func TestBootstrapFailsWhenNoSeedAnswers(t *testing.T) {
	n := testNet{t: t}
	dead, _ := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	deadAddress := dead.LocalAddr().String()
	dead.Close()
	node := New(Config{ID: randomID(), Listen: "127.0.0.1:0", Seeds: []string{deadAddress, "no-such-host.invalid:4444"}, AllowPrivate: true})
	node.Start()
	t.Cleanup(node.Close)
	_ = n
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := node.Bootstrap(ctx); err == nil {
		t.Fatal("bootstrapped with no seed")
	}
}

func TestAnAnnouncedBlobIsFoundByAnotherNode(t *testing.T) {
	n := testNet{t: t}
	seed := n.node()
	announcer := n.node(seed)
	finder := n.node(seed)
	other := n.node(seed)
	for _, node := range []*Node{announcer, finder, other} {
		if err := node.Bootstrap(context5(t)); err != nil {
			t.Fatal(err)
		}
	}

	hash := randomID()
	stored, err := announcer.Announce(context5(t), hash, 3334)
	if err != nil {
		t.Fatal(err)
	}
	if stored < 1 {
		t.Fatal("nothing stored")
	}
	if seed.Stats().Values < 1 {
		t.Fatal("the seed holds no announcement")
	}

	peers := finder.FindPeers(context5(t), hash)
	if len(peers) != 1 {
		t.Fatalf("found %d peers: %+v", len(peers), peers)
	}
	if !peers[0].IP.Equal(net.IPv4(127, 0, 0, 1)) || peers[0].TCPPort != 3334 || peers[0].ID != announcer.config.ID {
		t.Fatalf("wrong peer: %+v", peers[0])
	}
	if announcer.Stats().Announced != 1 {
		t.Fatalf("announced %d", announcer.Stats().Announced)
	}

	// A blob nobody announced has no holders.
	if got := finder.FindPeers(context5(t), randomID()); len(got) != 0 {
		t.Fatalf("found holders of a blob nobody announced: %+v", got)
	}
}

func TestAnnounceWithoutAnyNodesSaysSo(t *testing.T) {
	n := testNet{t: t}
	lonely := n.node()
	if _, err := lonely.Announce(context5(t), randomID(), 3334); err == nil {
		t.Fatal("announced to nobody")
	}
}

func TestAnnounceAllCounts(t *testing.T) {
	n := testNet{t: t}
	seed := n.node()
	announcer := n.node(seed)
	if err := announcer.Bootstrap(context5(t)); err != nil {
		t.Fatal(err)
	}
	hashes := []ID{randomID(), randomID(), randomID(), randomID(), randomID()}
	announced, failed := announcer.AnnounceAll(context5(t), hashes, 3334, 3)
	if announced != 5 || failed != 0 {
		t.Fatalf("announced %d, failed %d", announced, failed)
	}
	if seed.Stats().Values != 5 {
		t.Fatalf("the seed holds %d", seed.Stats().Values)
	}
}

// --- raw datagrams: what a stranger can send ---

type stranger struct {
	t    *testing.T
	conn *net.UDPConn
	id   ID
	to   *net.UDPAddr
}

func newStranger(t *testing.T, to *net.UDPAddr) *stranger {
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return &stranger{t: t, conn: conn, id: randomID(), to: to}
}

// ask sends a request and returns the decoded answer fields, or nil when none came.
func (s *stranger) ask(method string, args []any) map[string]any {
	data, _ := encode(map[int]any{0: 0, 1: []byte("0123456789abcdefghij"), 2: s.id[:], 3: []byte(method), 4: args})
	return s.exchange(data)
}

func (s *stranger) exchange(data []byte) map[string]any {
	s.conn.WriteToUDP(data, s.to)
	s.conn.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
	buffer := make([]byte, 4096)
	n, _, err := s.conn.ReadFromUDP(buffer)
	if err != nil {
		return nil
	}
	decoded, err := decode(buffer[:n])
	if err != nil {
		s.t.Fatalf("the node sent something that is not bencode: %v", err)
	}
	return decoded.(map[string]any)
}

func TestFindNodeGivesAddressesAsTextLikeThePythonNodes(t *testing.T) {
	n := testNet{t: t}
	seed, other := n.node(), n.node()
	other.Ping(context5(t), seed.Addr())
	s := newStranger(t, seed.Addr())
	key := randomID()
	answer := s.ask("findNode", []any{key[:]})
	contacts, _ := answer["3"].([]any)
	if len(contacts) != 1 {
		t.Fatalf("%#v", answer)
	}
	triple := contacts[0].([]any)
	if string(triple[1].([]byte)) != "127.0.0.1" || len(triple[0].([]byte)) != HashSize || triple[2].(int64) != int64(other.Addr().Port) {
		t.Fatalf("%#v", triple)
	}
}

func TestStoreNeedsAValidTokenFromTheSameNode(t *testing.T) {
	n := testNet{t: t}
	seed := n.node()
	hash := randomID()
	s := newStranger(t, seed.Addr())

	token := s.ask("findValue", []any{hash[:]})["3"].(map[string]any)["token"].([]byte)
	if len(token) == 0 {
		t.Fatal("no token")
	}
	bad := func(args ...any) {
		t.Helper()
		answer := s.ask("store", args)
		if answer == nil || answer["0"] != int64(typeError) {
			t.Fatalf("expected an error for %v, got %#v", args[1:], answer)
		}
	}
	bad(hash[:], []byte("not the token"), int64(3334))
	bad(hash[:], token, int64(0))
	bad(hash[:], token, int64(70000))
	bad(hash[:], token, []byte("3334"))
	bad(hash[:], int64(5), int64(3334))
	bad([]byte("short"), token, int64(3334))
	bad(hash[:])
	if seed.Stats().Values != 0 {
		t.Fatal("something was stored without a valid request")
	}

	// A token is for the node that asked: another node id cannot use it.
	other := &stranger{t: t, conn: s.conn, id: randomID(), to: s.to}
	if answer := other.ask("store", []any{hash[:], token, int64(3334)}); answer["0"] != int64(typeError) {
		t.Fatal("a token worked for a different node id")
	}

	if answer := s.ask("store", []any{hash[:], token, int64(3334)}); answer["0"] != int64(typeResponse) || string(answer["3"].([]byte)) != "OK" {
		t.Fatalf("%#v", answer)
	}
	if seed.Stats().Values != 1 {
		t.Fatal("not stored")
	}
}

func TestPrivateAddressesAreNotStoredUnlessAllowed(t *testing.T) {
	node := New(Config{ID: randomID(), Listen: "127.0.0.1:0"}) // AllowPrivate is off
	if err := node.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(node.Close)
	hash := randomID()
	s := newStranger(t, node.Addr())
	// The request comes from loopback, which this node does not accept as a peer.
	token := node.tokens.token(net.IPv4(127, 0, 0, 1), s.id, time.Now())
	if answer := s.ask("store", []any{hash[:], token, int64(3334)}); answer["0"] != int64(typeError) {
		t.Fatalf("%#v", answer)
	}
	if node.Stats().Values != 0 {
		t.Fatal("a loopback address was stored")
	}
}

func TestFindValuePagesThroughHolders(t *testing.T) {
	n := testNet{t: t}
	node := n.node()
	hash := randomID()
	now := time.Now()
	for i := 0; i < 10; i++ {
		node.values.add(hash, storedPeer{ip: net.IPv4(10, 0, 0, byte(i+1)).To4(), tcpPort: 3333, nodeID: randomID(), expires: now.Add(time.Duration(i+1) * time.Hour)}, now)
	}
	s := newStranger(t, node.Addr())
	holders := func(page int64) ([]any, int64) {
		body := s.ask("findValue", []any{hash[:], map[string]any{"p": page}})["3"].(map[string]any)
		list, _ := body[string(hash[:])].([]any)
		pages, _ := body["p"].(int64)
		return list, pages
	}
	first, pages := holders(0)
	second, _ := holders(1)
	third, _ := holders(2)
	if pages != 2 || len(first) != K || len(second) != 2 || len(third) != 0 {
		t.Fatalf("pages=%d, page sizes %d %d %d", pages, len(first), len(second), len(third))
	}
	seen := map[string]bool{}
	for _, entry := range append(first, second...) {
		raw := entry.([]byte)
		if len(raw) != 6+HashSize {
			t.Fatalf("compact peer is %d bytes", len(raw))
		}
		seen[fmt.Sprint(raw[:4])] = true
	}
	if len(seen) != 10 {
		t.Fatalf("pages repeated or skipped a holder: %d distinct", len(seen))
	}
}

func TestExpiredAnnouncementsAreNotServed(t *testing.T) {
	var mutex sync.Mutex
	current := time.Unix(1_000_000, 0)
	clock := func() time.Time { mutex.Lock(); defer mutex.Unlock(); return current }
	advance := func(d time.Duration) { mutex.Lock(); current = current.Add(d); mutex.Unlock() }

	n := testNet{t: t, clock: clock}
	node := n.node()
	hash := randomID()
	s := newStranger(t, node.Addr())
	token := s.ask("findValue", []any{hash[:]})["3"].(map[string]any)["token"].([]byte)
	if s.ask("store", []any{hash[:], token, int64(3334)})["0"] != int64(typeResponse) {
		t.Fatal("not stored")
	}
	holders := func() int {
		body := s.ask("findValue", []any{hash[:]})["3"].(map[string]any)
		list, _ := body[string(hash[:])].([]any)
		return len(list)
	}
	if holders() != 1 {
		t.Fatal("the announcement is not served")
	}
	advance(valueLifetime + time.Minute)
	if holders() != 0 {
		t.Fatal("an expired announcement is still served")
	}
}

func TestAnAnswerFromTheWrongAddressIsIgnored(t *testing.T) {
	n := testNet{t: t}
	node := n.node()
	call := &pendingCall{to: &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 4000}, reply: make(chan reply, 1)}
	node.pendingMutex.Lock()
	node.pending["id"] = call
	node.pendingMutex.Unlock()

	forged := &message{kind: typeResponse, rpcID: []byte("id"), payload: []byte("pong")}
	node.deliver(forged, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 4001})
	node.deliver(forged, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 2), Port: 4000})
	select {
	case <-call.reply:
		t.Fatal("an answer from another address was accepted")
	default:
	}
	node.deliver(forged, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 4000})
	select {
	case <-call.reply:
	default:
		t.Fatal("the right answer was dropped")
	}
	// A second answer to the same request must not block the node.
	node.deliver(forged, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 4000})
	node.deliver(forged, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 4000})
}

func TestGarbageNeverStopsTheNode(t *testing.T) {
	n := testNet{t: t}
	node := n.node()
	s := newStranger(t, node.Addr())
	good, _ := encode(map[int]any{0: 0, 1: []byte("0123456789abcdefghij"), 2: s.id[:], 3: []byte("ping")})
	deep := []byte(strings.Repeat("l", 1000) + strings.Repeat("e", 1000))
	notAMessage, _ := encode([]any{int64(1)})
	wrongTypes, _ := encode(map[int]any{0: []byte("x"), 1: int64(5), 2: []byte("short"), 3: 1})
	for name, data := range map[string][]byte{
		"empty":         {},
		"noise":         bytes.Repeat([]byte{0xff}, 600),
		"too big":       append(append([]byte(nil), good...), bytes.Repeat([]byte{'x'}, 1500)...),
		"too deep":      deep,
		"not a message": notAMessage,
		"wrong types":   wrongTypes,
		"ping with a short id": func() []byte {
			d, _ := encode(map[int]any{0: 0, 1: []byte("r"), 2: []byte("short"), 3: []byte("ping")})
			return d
		}(),
		"findNode without arguments": func() []byte {
			d, _ := encode(map[int]any{0: 0, 1: []byte("r"), 2: s.id[:], 3: []byte("findNode")})
			return d
		}(),
		"findValue with a number": func() []byte {
			d, _ := encode(map[int]any{0: 0, 1: []byte("r"), 2: s.id[:], 3: []byte("findValue"), 4: []any{int64(5)}})
			return d
		}(),
		"unknown method": func() []byte {
			d, _ := encode(map[int]any{0: 0, 1: []byte("r"), 2: s.id[:], 3: []byte("shutdown")})
			return d
		}(),
	} {
		s.conn.WriteToUDP(data, s.to)
		_ = name
	}
	// Some of those get an error back, which is right. Read them all, then check that a real ping is still answered.
	time.Sleep(100 * time.Millisecond)
	s.conn.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	drain := make([]byte, 4096)
	for {
		if _, _, err := s.conn.ReadFromUDP(drain); err != nil {
			break
		}
	}
	if answer := s.exchange(good); answer == nil || string(answer["3"].([]byte)) != "pong" {
		t.Fatalf("the node stopped answering: %#v", answer)
	}
}

func TestOneAddressCannotFloodTheNode(t *testing.T) {
	node := New(Config{ID: randomID(), Listen: "127.0.0.1:0", AllowPrivate: true, RatePerSecond: 1, Burst: 5})
	if err := node.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(node.Close)
	s := newStranger(t, node.Addr())
	data, _ := encode(map[int]any{0: 0, 1: []byte("0123456789abcdefghij"), 2: s.id[:], 3: []byte("ping")})
	for i := 0; i < 40; i++ {
		s.conn.WriteToUDP(data, s.to)
	}
	s.conn.SetReadDeadline(time.Now().Add(700 * time.Millisecond))
	answers := 0
	buffer := make([]byte, 2048)
	for {
		if _, _, err := s.conn.ReadFromUDP(buffer); err != nil {
			break
		}
		answers++
	}
	if answers == 0 || answers > 8 {
		t.Fatalf("answered %d of 40 with a burst of 5", answers)
	}
}

func TestCloseIsPromptAndRepeatable(t *testing.T) {
	n := testNet{t: t}
	node := n.node()
	other := n.node()
	done := make(chan struct{})
	go func() {
		node.Close()
		node.Close()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Close did not return")
	}
	if err := node.Ping(context5(t), other.Addr()); err == nil {
		t.Fatal("a closed node pinged")
	}
}

func TestNodesListsTheRoutingTableNewestFirstAndCapped(t *testing.T) {
	n := testNet{t: t}
	seed := n.node()
	var nodes []*Node
	for i := 0; i < 4; i++ {
		node := n.node(seed)
		nodes = append(nodes, node)
		if err := node.Bootstrap(context5(t)); err != nil {
			t.Fatal(err)
		}
	}
	last := nodes[3]
	all := last.Nodes(0)
	if len(all) < 3 {
		t.Fatalf("listed %d nodes", len(all))
	}
	for i := 1; i < len(all); i++ {
		if all[i].LastSeen.After(all[i-1].LastSeen) {
			t.Fatal("not newest first")
		}
		if all[i].ID == last.config.ID {
			t.Fatal("a node listed itself")
		}
	}
	if capped := last.Nodes(2); len(capped) != 2 {
		t.Fatalf("listed %d, want 2", len(capped))
	}
	if all[0].IP == nil || all[0].UDPPort == 0 {
		t.Fatalf("%+v", all[0])
	}
}

func TestOnlyRequestsFromNodesWeNeverContactedCountAsReachedFromOutside(t *testing.T) {
	n := testNet{t: t}
	a, b := n.node(), n.node()

	// b asks a, which has never sent b anything: a was reached unasked.
	if err := b.Ping(context5(t), a.Addr()); err != nil {
		t.Fatal(err)
	}
	if count, last := a.Inbound(); count != 1 || last.IsZero() {
		t.Fatalf("count %d, last %v", count, last)
	}
	// b only ever got an answer from a, which does not show anything about b's port.
	if count, _ := b.Inbound(); count != 0 {
		t.Fatalf("b counted %d", count)
	}

	// Once a has asked b, a request from b could come back through the hole a's own traffic opened.
	if err := a.Ping(context5(t), b.Addr()); err != nil {
		t.Fatal(err)
	}
	if err := b.Ping(context5(t), a.Addr()); err != nil {
		t.Fatal(err)
	}
	if count, _ := a.Inbound(); count != 1 {
		t.Fatalf("a counted %d, want still 1", count)
	}
	// b had asked a first, so a's later request to b does not count for b either.
	if count, _ := b.Inbound(); count != 0 {
		t.Fatalf("b counted %d, want 0", count)
	}
}
