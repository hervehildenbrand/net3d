package api

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

const schemaVersion = "1"

// Hub fans state events out to WebSocket clients. Publish never blocks: each
// client has a latest-wins map keyed by entity, so a slow reader only ever
// holds one pending message per interface, neighbor or device.
type Hub struct {
	store *state.Store
	log   *slog.Logger

	// OriginPatterns lists extra browser origins (host patterns, as in
	// websocket.AcceptOptions) allowed to upgrade besides the request's own host.
	OriginPatterns []string

	// writeTimeout is how long one write may stay blocked before the client
	// counts as too slow. Per hub, not package-wide: tests shorten it, and a
	// shared variable raced with the write loops of other tests' hubs.
	writeTimeout time.Duration

	clientCount atomic.Int32
	domainSubs  map[semantic.Domain]*atomic.Int32 // immutable keys after NewHub; lock-free reads
	mu          sync.Mutex
	clients     map[*wsConn]struct{}
	closed      bool
}

// NewHub creates a hub that snapshots from store on subscribe.
func NewHub(store *state.Store, log *slog.Logger) *Hub {
	if log == nil {
		log = slog.Default()
	}
	doms := semantic.AllDomains()
	domainSubs := make(map[semantic.Domain]*atomic.Int32, len(doms))
	for _, d := range doms {
		domainSubs[d] = new(atomic.Int32)
	}
	return &Hub{store: store, log: log, domainSubs: domainSubs, clients: map[*wsConn]struct{}{}, writeTimeout: 10 * time.Second}
}

// HasDomainSubscribers reports whether at least one connected WebSocket client
// is currently subscribed to domain d. Safe for lock-free hot-path calls.
func (h *Hub) HasDomainSubscribers(d semantic.Domain) bool {
	if h == nil || h.clientCount.Load() == 0 {
		return false
	}
	if c := h.domainSubs[d]; c != nil {
		return c.Load() > 0
	}
	return false
}

// WantsFullSnapshot implements state.DomainSnapshotSink.
func (h *Hub) WantsFullSnapshot(d semantic.Domain) bool {
	return h.HasDomainSubscribers(d)
}

// HasDeviceDomainSubscribers reports whether at least one connected WebSocket
// client is subscribed to domain d on device.
func (h *Hub) HasDeviceDomainSubscribers(device string, d semantic.Domain) bool {
	if !h.HasDomainSubscribers(d) {
		return false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.clients {
		c.mu.Lock()
		match := c.sub != nil && c.sub.domains[d] && c.sub.matchesDevice(device)
		c.mu.Unlock()
		if match {
			return true
		}
	}
	return false
}

// WantsDeviceDomainSnapshot implements state.DeviceDomainSnapshotSink.
func (h *Hub) WantsDeviceDomainSnapshot(device string, d semantic.Domain) bool {
	return h.HasDeviceDomainSubscribers(device, d)
}

// Clients returns the number of connected clients.
func (h *Hub) Clients() int {
	return int(h.clientCount.Load())
}

// Publish implements state.Sink.
func (h *Hub) Publish(ev state.Event) {
	if h.clientCount.Load() == 0 {
		return
	}
	if dom := eventDomain(ev.Kind); dom != "" && !h.HasDomainSubscribers(dom) {
		return
	}
	h.mu.Lock()
	clients := make([]*wsConn, 0, len(h.clients))
	for c := range h.clients {
		clients = append(clients, c)
	}
	h.mu.Unlock()
	if len(clients) == 0 {
		return
	}
	key := entityKey(ev)
	for _, c := range clients {
		c.enqueue(ev, key, false)
	}
}

// Close disconnects every client with 1001 (going away).
func (h *Hub) Close() {
	h.mu.Lock()
	h.closed = true
	clients := make([]*wsConn, 0, len(h.clients))
	for c := range h.clients {
		clients = append(clients, c)
	}
	h.clients = map[*wsConn]struct{}{}
	h.clientCount.Store(0)
	h.mu.Unlock()
	for _, c := range clients {
		c.clearDomainSubs()
	}
	var wg sync.WaitGroup
	for _, c := range clients {
		wg.Add(1)
		go func(c *wsConn) {
			defer wg.Done()
			c.close(websocket.StatusGoingAway, "netstatex shutting down")
		}(c)
	}
	wg.Wait()
}

// closeStatus is the close code sent to a client that cannot keep up.

// Handler upgrades HTTP requests to the streaming protocol.
func (h *Hub) Handler() http.Handler { return http.HandlerFunc(h.serve) }

func (h *Hub) serve(w http.ResponseWriter, r *http.Request) {
	// Browsers skip the same-origin policy for WebSocket, so a foreign Origin is refused;
	// clients that send no Origin (non-browser) are accepted.
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: h.OriginPatterns})
	if err != nil {
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	c := &wsConn{hub: h, conn: conn, signal: make(chan struct{}, 1), ctx: ctx, cancel: cancel}
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		_ = conn.Close(websocket.StatusGoingAway, "netstatex shutting down")
		return
	}
	h.clients[c] = struct{}{}
	h.clientCount.Add(1)
	h.mu.Unlock()
	go c.writeLoop()
	c.readLoop() // returns when the client goes away
	h.remove(c)
}

func (h *Hub) remove(c *wsConn) {
	h.mu.Lock()
	if _, ok := h.clients[c]; ok {
		delete(h.clients, c)
		h.clientCount.Add(-1)
	}
	h.mu.Unlock()
	c.clearDomainSubs()
	c.cancel()
	_ = c.conn.CloseNow()
}

// ---------------------------------------------------------------------------

// maxSparePending caps the size of a cleared pending map retained for reuse so
// a large one-time burst (such as an initial fleet snapshot) does not pin
// high-water map buckets for the lifetime of the WebSocket connection.
const maxSparePending = 4096

type ifaceProjection struct {
	jsonName string
	extract  func(*state.InterfaceState) any
}

type subscription struct {
	all         bool
	devices     map[string]bool
	metrics     map[string]bool
	domains     map[semantic.Domain]bool
	ifaceFields []ifaceProjection
	minInterval time.Duration
}

func (s *subscription) matchesDevice(d string) bool { return s.all || s.devices[d] }

func eventDomain(kind state.EventKind) semantic.Domain {
	switch kind {
	case state.InterfaceUpdate:
		return semantic.DomainInterface
	case state.LLDPUpdate:
		return semantic.DomainLLDP
	case state.OpticUpdate:
		return semantic.DomainOptics
	case state.ISISUpdate:
		return semantic.DomainISIS
	case state.OSPFUpdate:
		return semantic.DomainOSPF
	case state.BFDUpdate:
		return semantic.DomainBFD
	case state.HardwareUpdate:
		return semantic.DomainHardware
	case state.AlarmUpdate:
		return semantic.DomainAlarms
	case state.ResourcesUpdate:
		return semantic.DomainResources
	case state.NTPUpdate:
		return semantic.DomainNTP
	case state.QoSUpdate:
		return semantic.DomainQoS
	case state.PipelineUpdate:
		return semantic.DomainPipeline
	case state.ForwardingUpdate:
		return semantic.DomainForwarding
	case state.EVPNUpdate:
		return semantic.DomainEVPN
	case state.VXLANUpdate:
		return semantic.DomainVXLAN
	default:
		return ""
	}
}

// snapshotDomain maps each streamable semantic domain to its snapshot emitter.
// Adding a new WebSocket domain requires one entry here alongside eventDomain,
// entityKey, and encodeEvent.
var snapshotDomain = map[semantic.Domain]func(c *wsConn, device string){
	semantic.DomainInterface: func(c *wsConn, dev string) {
		ifs, _ := c.hub.store.Interfaces(dev)
		for i := range ifs {
			ev := state.Event{Kind: state.InterfaceUpdate, Device: dev, At: ifs[i].LastUpdate, Interface: &ifs[i]}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainLLDP: func(c *wsConn, dev string) {
		ns, _ := c.hub.store.Neighbors(dev)
		for i := range ns {
			ev := state.Event{Kind: state.LLDPUpdate, Device: dev, At: ns[i].LastSeen, Neighbor: &ns[i]}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainOptics: func(c *wsConn, dev string) {
		os, _ := c.hub.store.Optics(dev)
		for i := range os {
			ev := state.Event{Kind: state.OpticUpdate, Device: dev, At: os[i].LastUpdate, Optic: &os[i]}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainISIS: func(c *wsConn, dev string) {
		as, _ := c.hub.store.Adjacencies(dev)
		for i := range as {
			ev := state.Event{Kind: state.ISISUpdate, Device: dev, At: as[i].LastUpdate, Adjacency: &as[i]}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainOSPF: func(c *wsConn, dev string) {
		os, _ := c.hub.store.OSPFAdjacencies(dev)
		for i := range os {
			ev := state.Event{Kind: state.OSPFUpdate, Device: dev, At: os[i].LastUpdate, OSPFAdjacency: &os[i]}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainBFD: func(c *wsConn, dev string) {
		bs, _ := c.hub.store.BFDSessions(dev)
		for i := range bs {
			ev := state.Event{Kind: state.BFDUpdate, Device: dev, At: bs[i].LastUpdate, BFDSession: &bs[i]}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainHardware: func(c *wsConn, dev string) {
		if hw, ok := c.hub.store.Hardware(dev); ok && hw.HasData() {
			ev := state.Event{Kind: state.HardwareUpdate, Device: dev, At: hw.LastUpdate, Hardware: &hw}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainAlarms: func(c *wsConn, dev string) {
		alarms, _ := c.hub.store.Alarms(dev)
		for i := range alarms {
			ev := state.Event{Kind: state.AlarmUpdate, Device: dev, At: alarms[i].LastUpdate, Alarm: &alarms[i]}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainResources: func(c *wsConn, dev string) {
		if res, ok := c.hub.store.Resources(dev); ok && res.HasData() {
			ev := state.Event{Kind: state.ResourcesUpdate, Device: dev, At: res.LastUpdate, Resources: &res}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainNTP: func(c *wsConn, dev string) {
		if ntp, ok := c.hub.store.NTP(dev); ok && ntp.HasData() {
			ev := state.Event{Kind: state.NTPUpdate, Device: dev, At: ntp.LastUpdate, NTP: &ntp}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainQoS: func(c *wsConn, dev string) {
		if q, ok := c.hub.store.QoS(dev); ok && q.HasData() {
			ev := state.Event{Kind: state.QoSUpdate, Device: dev, At: q.LastUpdate, QoS: &q}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainPipeline: func(c *wsConn, dev string) {
		if p, ok := c.hub.store.Pipeline(dev); ok && p.HasData() {
			ev := state.Event{Kind: state.PipelineUpdate, Device: dev, At: p.LastUpdate, Pipeline: &p}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainForwarding: func(c *wsConn, dev string) {
		if f, ok := c.hub.store.Forwarding(dev); ok && f.HasData() {
			ev := state.Event{Kind: state.ForwardingUpdate, Device: dev, At: f.LastUpdate, Forwarding: &f}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainEVPN: func(c *wsConn, dev string) {
		if e, ok := c.hub.store.EVPN(dev); ok && e.HasData() {
			ev := state.Event{Kind: state.EVPNUpdate, Device: dev, At: e.LastUpdate, EVPN: &e}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
	semantic.DomainVXLAN: func(c *wsConn, dev string) {
		if v, ok := c.hub.store.VXLAN(dev); ok && v.HasData() {
			ev := state.Event{Kind: state.VXLANUpdate, Device: dev, At: v.LastUpdate, VXLAN: &v}
			c.enqueue(ev, entityKey(ev), true)
		}
	},
}

type queued struct {
	ev       state.Event
	snapshot bool
}

type wsConn struct {
	hub  *Hub
	conn *websocket.Conn

	mu               sync.Mutex
	sub              *subscription
	countedDomains   map[semantic.Domain]bool
	pendingRemoved   map[string]queued
	pending          map[string]queued
	spare            map[string]queued
	pendingOversized bool
	snapDevice       string              // device currently being snapshotted (empty when idle)
	snapInvalidated  bool                // live DeviceUpdate{Removed: true} arrived for snapDevice during snapshot
	snapLiveKeys     map[string]struct{} // entity keys touched by live events while snapDevice is armed
	signal           chan struct{}
	lastFlush        time.Time

	ctx    context.Context
	cancel context.CancelFunc
}

type subscribeRequest struct {
	Subscribe *struct {
		Devices       []string `json:"devices"`
		Metrics       []string `json:"metrics"`
		Snapshot      bool     `json:"snapshot"`
		MinIntervalMS int      `json:"min_interval_ms"`
	} `json:"subscribe"`
}

func (c *wsConn) readLoop() {
	for {
		_, data, err := c.conn.Read(c.ctx)
		if err != nil {
			return
		}
		var req subscribeRequest
		if err := json.Unmarshal(data, &req); err != nil || req.Subscribe == nil {
			c.sendError("INVALID_REQUEST", "expected {\"subscribe\": {\"devices\": [...], \"metrics\": [...]}}")
			continue
		}
		sub, expanded, err := c.buildSubscription(req)
		if err != nil {
			c.sendError("INVALID_REQUEST", err.Error())
			continue
		}
		c.setSubscription(sub)
		if !c.write(map[string]any{"schema_version": schemaVersion, "type": "subscribed", "devices": req.Subscribe.Devices, "metrics": expanded}) {
			return
		}
		if req.Subscribe.Snapshot {
			c.snapshot(sub)
		}
	}
}

func (c *wsConn) clearDomainSubs() {
	c.mu.Lock()
	if c.hub != nil {
		for d := range c.countedDomains {
			if ctr := c.hub.domainSubs[d]; ctr != nil {
				ctr.Add(-1)
			}
		}
	}
	c.countedDomains = nil
	c.mu.Unlock()
}

func (c *wsConn) setSubscription(sub *subscription) {
	c.mu.Lock()
	if c.hub != nil {
		for d := range c.countedDomains {
			if !sub.domains[d] {
				if ctr := c.hub.domainSubs[d]; ctr != nil {
					ctr.Add(-1)
				}
				delete(c.countedDomains, d)
			}
		}
		for d := range sub.domains {
			if !c.countedDomains[d] {
				if c.countedDomains == nil {
					c.countedDomains = map[semantic.Domain]bool{}
				}
				c.countedDomains[d] = true
				if ctr := c.hub.domainSubs[d]; ctr != nil {
					ctr.Add(1)
				}
			}
		}
	}
	c.sub = sub
	for dev := range c.pendingRemoved {
		if !sub.matchesDevice(dev) {
			delete(c.pendingRemoved, dev)
		}
	}
	for k, q := range c.pending {
		if !sub.matchesDevice(q.ev.Device) {
			delete(c.pending, k)
			continue
		}
		if dom := eventDomain(q.ev.Kind); dom != "" && !sub.domains[dom] {
			delete(c.pending, k)
		}
	}
	c.mu.Unlock()
}

func (c *wsConn) buildSubscription(req subscribeRequest) (*subscription, []string, error) {
	r := req.Subscribe
	if len(r.Metrics) == 0 {
		return nil, nil, fmt.Errorf("metrics must not be empty (see /api/v1/metrics)")
	}
	expanded, err := semantic.Expand(r.Metrics)
	if err != nil {
		return nil, nil, err
	}
	sub := &subscription{
		devices:     map[string]bool{},
		metrics:     make(map[string]bool, len(expanded)),
		domains:     map[semantic.Domain]bool{},
		minInterval: time.Duration(r.MinIntervalMS) * time.Millisecond,
	}
	if len(r.Devices) == 0 {
		sub.all = true
	}
	for _, d := range r.Devices {
		if d == "*" {
			sub.all = true
			continue
		}
		if _, ok := c.hub.store.Device(d); !ok {
			return nil, nil, fmt.Errorf("unknown device %q", d)
		}
		sub.devices[d] = true
	}
	for _, m := range expanded {
		sub.metrics[m] = true
		md, _ := semantic.Lookup(m)
		if md.Domain != "" {
			sub.domains[md.Domain] = true
		}
		if p, ok := interfaceProjections[m]; ok {
			sub.ifaceFields = append(sub.ifaceFields, p)
		}
	}
	return sub, expanded, nil
}

// snapshot queues the current state as messages flagged snapshot:true. Live
// events already queued for the same entity are overwritten by the fresher store
// value, and later live events overwrite the snapshot: latest always wins.
// Each device arms snapDevice before re-checking store presence so a concurrent
// RemoveDevice can neither be lost nor followed by stale snapshot frames.
func (c *wsConn) snapshot(sub *subscription) {
	for _, d := range c.hub.store.Devices() {
		if !sub.matchesDevice(d.Name) {
			continue
		}
		c.snapshotDevice(sub, d.Name)
	}
}

func (c *wsConn) snapshotDevice(sub *subscription, name string) {
	c.mu.Lock()
	c.snapDevice = name
	c.snapInvalidated = false
	c.snapLiveKeys = map[string]struct{}{}
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		c.snapDevice = ""
		c.snapInvalidated = false
		c.snapLiveKeys = nil
		c.mu.Unlock()
	}()
	cur, ok := c.hub.store.Device(name)
	if !ok {
		return
	}
	devEv := state.Event{Kind: state.DeviceUpdate, Device: name, At: time.Now(), State: &cur}
	c.enqueue(devEv, entityKey(devEv), true)
	for dom := range sub.domains {
		if fn, ok := snapshotDomain[dom]; ok {
			fn(c, name)
		}
	}
}

func (c *wsConn) enqueue(ev state.Event, key string, snapshot bool) {
	c.mu.Lock()
	sub := c.sub
	if sub == nil || !sub.matchesDevice(ev.Device) {
		c.mu.Unlock()
		return
	}
	if dom := eventDomain(ev.Kind); dom != "" && !sub.domains[dom] {
		c.mu.Unlock()
		return
	}
	if snapshot && ev.Device == c.snapDevice {
		if c.snapInvalidated {
			c.mu.Unlock()
			return
		}
		if _, touched := c.snapLiveKeys[key]; touched {
			c.mu.Unlock()
			return
		}
	}
	if !snapshot && ev.Device == c.snapDevice && c.snapLiveKeys != nil {
		c.snapLiveKeys[key] = struct{}{}
	}
	// A removed device has nothing further to report: drop its own queued
	// domain entries so a batching client never sees them flush after (or
	// alongside, in random map order) the removed message, invalidate any
	// in-flight snapshot for that device, and store the removal in a dedicated
	// map flushed strictly before batch so a same-name reload cannot overwrite
	// or reorder it.
	if ev.Kind == state.DeviceUpdate && ev.Removed {
		if c.snapDevice == ev.Device {
			c.snapInvalidated = true
		}
		for k, q := range c.pending {
			if q.ev.Device == ev.Device {
				delete(c.pending, k)
			}
		}
		if c.pendingRemoved == nil {
			c.pendingRemoved = map[string]queued{}
		}
		c.pendingRemoved[ev.Device] = queued{ev: ev, snapshot: snapshot}
		c.mu.Unlock()
		select {
		case c.signal <- struct{}{}:
		default:
		}
		return
	}
	if c.pending == nil {
		c.pending = make(map[string]queued)
	}
	c.pending[key] = queued{ev: ev, snapshot: snapshot}
	if len(c.pending) > maxSparePending {
		c.pendingOversized = true
	}
	c.mu.Unlock()
	select {
	case c.signal <- struct{}{}:
	default:
	}
}

func entityKey(ev state.Event) string {
	switch ev.Kind {
	case state.InterfaceUpdate:
		return "i|" + ev.Device + "|" + ev.Interface.Name
	case state.LLDPUpdate:
		return "l|" + ev.Device + "|" + ev.Neighbor.LocalInterface + "|" + ev.Neighbor.NeighborID
	case state.OpticUpdate:
		return "o|" + ev.Device + "|" + ev.Optic.Interface
	case state.ISISUpdate:
		return "a|" + ev.Device + "|" + ev.Adjacency.Interface + "|" + strconv.Itoa(ev.Adjacency.Level) + "|" + ev.Adjacency.SystemID
	case state.OSPFUpdate:
		return "p|" + ev.Device + "|" + ev.OSPFAdjacency.NetworkInstance + "|" + ev.OSPFAdjacency.Interface + "|" + ev.OSPFAdjacency.Area + "|" + ev.OSPFAdjacency.NeighborRouterID
	case state.BFDUpdate:
		return "b|" + ev.Device + "|" + ev.BFDSession.Interface + "|" + ev.BFDSession.LocalDiscriminator
	case state.HardwareUpdate:
		return "h|" + ev.Device
	case state.AlarmUpdate:
		return "al|" + ev.Device + "|" + ev.Alarm.ID
	case state.ResourcesUpdate:
		return "r|" + ev.Device
	case state.NTPUpdate:
		return "n|" + ev.Device
	case state.QoSUpdate:
		return "q|" + ev.Device
	case state.PipelineUpdate:
		return "pl|" + ev.Device
	case state.ForwardingUpdate:
		return "f|" + ev.Device
	case state.EVPNUpdate:
		return "ev|" + ev.Device
	case state.VXLANUpdate:
		return "vx|" + ev.Device
	}
	return "d|" + ev.Device
}

// take detaches pending device removals and the pending entity map in O(1)
// under c.mu so writeLoop can flush removals strictly before entity updates
// and iterate, encode, and clear outside the lock.
func (c *wsConn) take() (map[string]queued, map[string]queued, *subscription, bool) {
	c.mu.Lock()
	removed := c.pendingRemoved
	c.pendingRemoved = nil
	batch := c.pending
	oversized := c.pendingOversized
	c.pending = c.spare
	c.spare = nil
	c.pendingOversized = false
	sub := c.sub
	c.mu.Unlock()
	return removed, batch, sub, oversized
}

// putSpare clears and recycles a drained batch map outside c.mu, dropping
// oversized burst maps so high-water bucket arrays can be garbage-collected.
func (c *wsConn) putSpare(batch map[string]queued, oversized bool) {
	if batch == nil || oversized || len(batch) > maxSparePending {
		return
	}
	clear(batch)
	c.mu.Lock()
	if c.pending == nil {
		c.pending = batch
	} else if c.spare == nil {
		c.spare = batch
	}
	c.mu.Unlock()
}

func (c *wsConn) writeLoop() {
	for {
		select {
		case <-c.signal:
		case <-c.ctx.Done():
			return
		}
		c.mu.Lock()
		wait := c.sub != nil && c.sub.minInterval > 0 && !c.lastFlush.IsZero()
		var until time.Time
		if wait {
			until = c.lastFlush.Add(c.sub.minInterval)
		}
		c.mu.Unlock()
		if wait {
			if d := time.Until(until); d > 0 {
				select {
				case <-time.After(d):
				case <-c.ctx.Done():
					return
				}
			}
		}
		removed, batch, sub, oversized := c.take()
		for _, q := range removed {
			m := encodeEvent(q, sub)
			if m == nil {
				continue
			}
			if !c.write(m) {
				return
			}
		}
		for _, q := range batch {
			m := encodeEvent(q, sub)
			if m == nil {
				continue
			}
			if !c.write(m) {
				return
			}
		}
		c.putSpare(batch, oversized)
		c.mu.Lock()
		c.lastFlush = time.Now()
		c.mu.Unlock()
	}
}

// write sends one message. A write still blocked after writeTimeout closes the
// client with 1013. That close is not done with a write deadline: coder/websocket
// tears the socket down when a write context expires, so no close frame could
// follow. Instead the close frame queues behind the blocked write and reaches a
// client that reads again within coder/websocket's 5 s close-write bound; a client
// that never reads is dropped when that bound expires.
func (c *wsConn) write(m map[string]any) bool {
	b, err := json.Marshal(m)
	if err != nil {
		if c.hub != nil && c.hub.log != nil {
			c.hub.log.Warn("failed to marshal websocket message", "err", err)
		}
		return true
	}
	var slow atomic.Bool
	t := time.AfterFunc(c.hub.writeTimeout, func() {
		slow.Store(true)
		_ = c.conn.Close(websocket.StatusTryAgainLater, "client too slow")
		c.cancel()
	})
	err = c.conn.Write(c.ctx, websocket.MessageText, b)
	t.Stop()
	return err == nil && !slow.Load()
}

func (c *wsConn) sendError(code, message string) {
	c.write(map[string]any{"schema_version": schemaVersion, "type": "error", "code": code, "message": message})
}

// close asks the peer to go away. The close frame is written as soon as Close
// starts, but coder/websocket then waits up to five seconds for the peer to echo
// it; at shutdown that wait buys nothing, so we bound it and move on. The
// connection is torn down by the handler once readLoop returns.
func (c *wsConn) close(code websocket.StatusCode, reason string) {
	done := make(chan struct{})
	go func() {
		_ = c.conn.Close(code, reason)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(300 * time.Millisecond):
	}
	c.cancel()
}

// optStringPtr returns a *string pointing into an immutable snapshot struct
// (zero allocation) when non-empty, or nil for JSON null when empty.
func optStringPtr(s *string) any {
	if *s == "" {
		return nil
	}
	return s
}

var (
	anyTelemetryUnknown any = string(state.Unknown)
	anyTelemetryLive    any = string(state.Live)
	anyTelemetryStale   any = string(state.Stale)

	anyRateInitializing any = string(state.RateInitializing)
	anyRateOK           any = string(state.RateOK)
	anyRateStale        any = string(state.RateStale)
	anyRateUnsupported  any = string(state.RateUnsupported)
)

func telemetryStateAny(ts state.TelemetryState) any {
	switch ts {
	case state.Live:
		return anyTelemetryLive
	case state.Stale:
		return anyTelemetryStale
	case state.Unknown:
		return anyTelemetryUnknown
	default:
		return string(ts)
	}
}

func rateStateAny(rs state.RateState) any {
	switch rs {
	case state.RateOK:
		return anyRateOK
	case state.RateInitializing:
		return anyRateInitializing
	case state.RateStale:
		return anyRateStale
	case state.RateUnsupported:
		return anyRateUnsupported
	default:
		return string(rs)
	}
}

var interfaceProjections = map[string]ifaceProjection{
	"interface.state":               {jsonName: "oper_state", extract: func(i *state.InterfaceState) any { return optStringPtr(&i.OperState) }},
	"interface.speed":               {jsonName: "capacity_bps", extract: func(i *state.InterfaceState) any { return i.CapacityBps }},
	"interface.rx_bps":              {jsonName: "rx_bps", extract: func(i *state.InterfaceState) any { return i.RxBps }},
	"interface.tx_bps":              {jsonName: "tx_bps", extract: func(i *state.InterfaceState) any { return i.TxBps }},
	"interface.rx_utilization":      {jsonName: "rx_utilization", extract: func(i *state.InterfaceState) any { return i.RxUtilization }},
	"interface.tx_utilization":      {jsonName: "tx_utilization", extract: func(i *state.InterfaceState) any { return i.TxUtilization }},
	"interface.rx_pps":              {jsonName: "rx_pps", extract: func(i *state.InterfaceState) any { return i.RxPps }},
	"interface.tx_pps":              {jsonName: "tx_pps", extract: func(i *state.InterfaceState) any { return i.TxPps }},
	"interface.rx_errors_rate":      {jsonName: "rx_errors_rate", extract: func(i *state.InterfaceState) any { return i.RxErrorsRate }},
	"interface.tx_errors_rate":      {jsonName: "tx_errors_rate", extract: func(i *state.InterfaceState) any { return i.TxErrorsRate }},
	"interface.rx_discards_rate":    {jsonName: "rx_discards_rate", extract: func(i *state.InterfaceState) any { return i.RxDiscardsRate }},
	"interface.tx_discards_rate":    {jsonName: "tx_discards_rate", extract: func(i *state.InterfaceState) any { return i.TxDiscardsRate }},
	"interface.rx_fcs_errors_rate":  {jsonName: "rx_fcs_errors_rate", extract: func(i *state.InterfaceState) any { return i.RxFCSErrorsRate }},
	"interface.rx_unicast_pps":      {jsonName: "rx_unicast_pps", extract: func(i *state.InterfaceState) any { return i.RxUnicastPps }},
	"interface.tx_unicast_pps":      {jsonName: "tx_unicast_pps", extract: func(i *state.InterfaceState) any { return i.TxUnicastPps }},
	"interface.rx_multicast_pps":    {jsonName: "rx_multicast_pps", extract: func(i *state.InterfaceState) any { return i.RxMulticastPps }},
	"interface.tx_multicast_pps":    {jsonName: "tx_multicast_pps", extract: func(i *state.InterfaceState) any { return i.TxMulticastPps }},
	"interface.rx_broadcast_pps":    {jsonName: "rx_broadcast_pps", extract: func(i *state.InterfaceState) any { return i.RxBroadcastPps }},
	"interface.tx_broadcast_pps":    {jsonName: "tx_broadcast_pps", extract: func(i *state.InterfaceState) any { return i.TxBroadcastPps }},
	"interface.rx_pause_pps":        {jsonName: "rx_pause_pps", extract: func(i *state.InterfaceState) any { return i.RxPausePps }},
	"interface.tx_pause_pps":        {jsonName: "tx_pause_pps", extract: func(i *state.InterfaceState) any { return i.TxPausePps }},
	"interface.description":         {jsonName: "description", extract: func(i *state.InterfaceState) any { return optStringPtr(&i.Description) }},
	"interface.mtu":                 {jsonName: "mtu", extract: func(i *state.InterfaceState) any { return i.MTU }},
	"interface.type":                {jsonName: "if_type", extract: func(i *state.InterfaceState) any { return optStringPtr(&i.Type) }},
	"interface.carrier_transitions": {jsonName: "carrier_transitions", extract: func(i *state.InterfaceState) any { return i.CarrierTransitions }},
	"interface.aggregate_id":        {jsonName: "aggregate_id", extract: func(i *state.InterfaceState) any { return optStringPtr(&i.AggregateID) }},
	"interface.lag":                 {jsonName: "lag", extract: func(i *state.InterfaceState) any { return lagDTO(i.LAG) }},
	"interface.lacp":                {jsonName: "lacp", extract: func(i *state.InterfaceState) any { return lacpDTO(i.LACP) }},
}

func eventMapCap(q queued, sub *subscription) int {
	snap := 0
	if q.snapshot {
		snap = 1
	}
	change := 0
	if q.ev.Change != "" {
		change = 1
	}
	switch q.ev.Kind {
	case state.InterfaceUpdate:
		if q.ev.Removed {
			return 6 + snap
		}
		return 7 + snap + len(sub.ifaceFields)
	case state.LLDPUpdate:
		return 9 + snap + change
	case state.DeviceUpdate:
		return 5 + snap
	case state.OpticUpdate:
		if q.ev.Removed {
			return 6 + snap
		}
		return 8 + snap
	case state.ISISUpdate:
		return 10 + snap + change
	case state.OSPFUpdate:
		ni := 0
		if q.ev.OSPFAdjacency != nil && q.ev.OSPFAdjacency.NetworkInstance != "" {
			ni = 1
		}
		return 10 + snap + change + ni
	case state.BFDUpdate:
		return 9 + snap + change
	case state.AlarmUpdate:
		return 9 + snap + change
	case state.HardwareUpdate:
		return 6 + snap
	case state.ResourcesUpdate:
		return 6 + snap
	case state.NTPUpdate:
		return 6 + snap
	case state.QoSUpdate:
		return 6 + snap
	case state.PipelineUpdate:
		return 6 + snap
	case state.ForwardingUpdate:
		return 6 + snap
	case state.EVPNUpdate, state.VXLANUpdate:
		return 6 + snap
	default:
		return 0
	}
}

// encodeEvent renders one event for one subscription; nil means "not for this client".
func encodeEvent(q queued, sub *subscription) map[string]any {
	if sub == nil {
		return nil
	}
	capHint := eventMapCap(q, sub)
	if capHint == 0 {
		return nil
	}
	ev := q.ev
	m := make(map[string]any, capHint)
	m["schema_version"] = schemaVersion
	m["device"] = ev.Device
	m["timestamp"] = ev.At.UTC()
	if q.snapshot {
		m["snapshot"] = true
	}
	switch ev.Kind {
	case state.InterfaceUpdate:
		m["type"] = "interface_update"
		m["interface"] = ev.Interface.Name
		if ev.Removed {
			m["removed"] = true
			return m
		}
		m["telemetry_state"] = telemetryStateAny(ev.Interface.TelemetryState)
		m["rate_state"] = rateStateAny(ev.Interface.RateState)
		for _, f := range sub.ifaceFields {
			m[f.jsonName] = f.extract(ev.Interface)
		}
	case state.LLDPUpdate:
		m["type"] = "lldp_update"
		m["local_interface"] = ev.Neighbor.LocalInterface
		m["neighbor_id"] = ev.Neighbor.NeighborID
		m["neighbor_state"] = string(ev.Neighbor.NeighborState)
		m["telemetry_state"] = telemetryStateAny(ev.Neighbor.TelemetryState)
		if ev.Change != "" {
			m["change"] = ev.Change
		}
		m["neighbor"] = neighborDTO(*ev.Neighbor)
	case state.DeviceUpdate:
		m["type"] = "device_update"
		if ev.Removed {
			m["removed"] = true
			return m
		}
		m["telemetry"] = deviceDTO(*ev.State).Telemetry
	case state.OpticUpdate:
		m["type"] = "optic_update"
		m["interface"] = ev.Optic.Interface
		if ev.Removed {
			m["removed"] = true
			return m
		}
		m["telemetry_state"] = telemetryStateAny(ev.Optic.TelemetryState)
		if sub.metrics["optics.present"] {
			m["present"] = ev.Optic.Present
		}
		if sub.metrics["optics.transceiver"] {
			m["transceiver"] = opticDTO(*ev.Optic)
		}
	case state.ISISUpdate:
		m["type"] = "isis_update"
		m["interface"] = ev.Adjacency.Interface
		m["level"] = ev.Adjacency.Level
		m["system_id"] = ev.Adjacency.SystemID
		m["adjacency_state"] = ev.Adjacency.State
		m["telemetry_state"] = telemetryStateAny(ev.Adjacency.TelemetryState)
		if ev.Change != "" {
			m["change"] = ev.Change
		}
		m["adjacency"] = isisAdjacencyDTO(*ev.Adjacency)
	case state.OSPFUpdate:
		m["type"] = "ospf_update"
		if ev.OSPFAdjacency.NetworkInstance != "" {
			m["network_instance"] = ev.OSPFAdjacency.NetworkInstance
		}
		m["interface"] = ev.OSPFAdjacency.Interface
		m["area"] = ev.OSPFAdjacency.Area
		m["neighbor_router_id"] = ev.OSPFAdjacency.NeighborRouterID
		m["adjacency_state"] = ev.OSPFAdjacency.State
		m["telemetry_state"] = telemetryStateAny(ev.OSPFAdjacency.TelemetryState)
		if ev.Change != "" {
			m["change"] = ev.Change
		}
		m["adjacency"] = ospfAdjacencyDTO(*ev.OSPFAdjacency)
	case state.BFDUpdate:
		m["type"] = "bfd_update"
		m["interface"] = ev.BFDSession.Interface
		m["discriminator"] = ev.BFDSession.LocalDiscriminator
		m["session_state"] = ev.BFDSession.SessionState
		m["telemetry_state"] = telemetryStateAny(ev.BFDSession.TelemetryState)
		if ev.Change != "" {
			m["change"] = ev.Change
		}
		m["session"] = bfdSessionDTO(*ev.BFDSession)
	case state.HardwareUpdate:
		m["type"] = "hardware_update"
		m["telemetry_state"] = telemetryStateAny(ev.Hardware.TelemetryState)
		m["hardware"] = deviceHardwareDTO(*ev.Hardware)
	case state.AlarmUpdate:
		m["type"] = "alarm_update"
		m["id"] = ev.Alarm.ID
		m["severity"] = ev.Alarm.Severity
		m["alarm_state"] = ev.Alarm.State
		m["telemetry_state"] = telemetryStateAny(ev.Alarm.TelemetryState)
		if ev.Change != "" {
			m["change"] = ev.Change
		}
		m["alarm"] = alarmDTO(*ev.Alarm)
	case state.ResourcesUpdate:
		m["type"] = "resources_update"
		m["telemetry_state"] = telemetryStateAny(ev.Resources.TelemetryState)
		m["resources"] = deviceResourcesDTO(*ev.Resources)
	case state.NTPUpdate:
		m["type"] = "ntp_update"
		m["telemetry_state"] = telemetryStateAny(ev.NTP.TelemetryState)
		m["ntp"] = deviceNTPDTO(*ev.NTP)
	case state.QoSUpdate:
		m["type"] = "qos_update"
		m["telemetry_state"] = telemetryStateAny(ev.QoS.TelemetryState)
		m["qos"] = deviceQoSDTO(*ev.QoS)
	case state.PipelineUpdate:
		m["type"] = "pipeline_update"
		m["telemetry_state"] = telemetryStateAny(ev.Pipeline.TelemetryState)
		m["pipeline"] = devicePipelineDTO(*ev.Pipeline)
	case state.ForwardingUpdate:
		m["type"] = "forwarding_update"
		m["telemetry_state"] = telemetryStateAny(ev.Forwarding.TelemetryState)
		m["forwarding"] = deviceForwardingDTO(*ev.Forwarding)
	case state.EVPNUpdate:
		m["type"] = "evpn_update"
		m["telemetry_state"] = telemetryStateAny(ev.EVPN.TelemetryState)
		m["evpn"] = evpnStateDTO(*ev.EVPN)
	case state.VXLANUpdate:
		m["type"] = "vxlan_update"
		m["telemetry_state"] = telemetryStateAny(ev.VXLAN.TelemetryState)
		m["vxlan"] = vxlanStateDTO(*ev.VXLAN)
	}
	return m
}
