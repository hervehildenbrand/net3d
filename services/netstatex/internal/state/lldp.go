package state

import (
	"net/netip"
	"sort"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

type ocKey struct{ iface, id string }

type pending struct {
	fields    map[semantic.Field]string
	firstRecv time.Time
}

type neighbor struct {
	LLDPNeighbor
	ocID      string
	removedAt time.Time
	flap      *lldpFlap // nil until a descriptive attribute changes
}

// lldpHold is how long a neighbour whose attributes oscillate stays held after
// the device's last change, and how far back a value counts as just left.
const lldpHold = 5 * time.Minute

// lldpSettle lets the leaves of one LLDP frame, which arrive as separate
// notifications, all land before a held display is reconsidered.
const lldpSettle = time.Second

// lldpFlap damps a neighbour whose descriptive attributes flip back and forth.
// Two LLDP agents on one link that announce the same chassis and port id (a
// NIC's firmware next to the host's operating system) are one neighbour to the
// device, which rewrites its entry on every frame from either, up to eight
// changes per port every 30 s. A field that
// returns to the value it just left marks the neighbour Unstable; from then on
// the displayed attributes are held whole and the device's values are followed
// in cur, without events, until it has been quiet for lldpHold.
type lldpFlap struct {
	left     map[semantic.Field]leftValue // per field, the value it held before its last change
	cur      map[semantic.Field]string    // while Unstable: what the device last sent
	lastFlip time.Time                    // while Unstable: the device's last change
	dirty    bool                         // cur moved since the display was last reconsidered
}

type leftValue struct {
	v  string
	at time.Time
}

var lldpDescriptive = [...]semantic.Field{semantic.LLDPSystemName, semantic.LLDPSystemDesc, semantic.LLDPPortDesc, semantic.LLDPMgmtAddrType, semantic.LLDPMgmtAddr}

type lldpStore struct {
	store     *Store
	neighbors map[string]*neighbor // by identity key
	byOC      map[ocKey]string     // OpenConfig neighbor id → identity key
	pending   map[ocKey]*pending
}

// identityKey identifies a neighbor by protocol-level IDs. The ID *types* are
// attributes, not identity: they may arrive in a later notification.
func identityKey(iface, chassis, port string) string {
	return iface + "\x1f" + chassis + "\x1f" + port
}

func (ls *lldpStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	var touched map[*neighbor]string
	var order []*neighbor
	record := func(n *neighbor, change string) {
		if touched == nil {
			touched = map[*neighbor]string{}
		}
		if prev, ok := touched[n]; !ok {
			touched[n] = change
			order = append(order, n)
		} else if rank(change) > rank(prev) {
			touched[n] = change
		}
	}

	// Detect live OpenConfig neighbor ID reuse (same interface + neighbor id now
	// reporting a different chassis-id or port-id) before applying leaves from this
	// batch so old and new neighbor identities are never mixed.
	for _, o := range batch {
		if o.Interface == "" || o.NeighborKey == "" || o.Delete || o.Str == "" {
			continue
		}
		if o.Field != semantic.LLDPChassisID && o.Field != semantic.LLDPPortID {
			continue
		}
		k := ocKey{o.Interface, o.NeighborKey}
		key, ok := ls.byOC[k]
		if !ok {
			continue
		}
		n := ls.neighbors[key]
		if n == nil || n.NeighborState != Present {
			delete(ls.byOC, k)
			continue
		}
		if (o.Field == semantic.LLDPChassisID && o.Str != n.ChassisID) ||
			(o.Field == semantic.LLDPPortID && o.Str != n.PortID) {
			delete(ls.byOC, k)
			ls.removeNeighbor(n, o.RecvTS)
			record(n, "disappeared")
		}
	}

	for _, o := range batch {
		if o.Interface == "" { // the device's own identity, not a neighbour
			if dev.applyLocalLLDP(o) && ctx.hasSink {
				ctx.events = append(ctx.events, ls.store.deviceEvent(dev, o.RecvTS))
			}
			continue
		}
		ls.applyObs(dev, o, record)
	}

	if !ctx.hasSink {
		return
	}
	for _, n := range order {
		if change := touched[n]; change != "" {
			ctx.events = append(ctx.events, ls.store.neighborEvent(dev, n, change))
		}
	}
}

// applyObs applies one LLDP observation and records touched neighbors with
// their change kind ("" for a refresh without change).
func (ls *lldpStore) applyObs(dev *device, o semantic.Observation, record func(*neighbor, string)) {
	if o.Delete && o.Field == "" {
		if o.NeighborKey == "" { // every neighbor of the interface
			for k := range ls.pending {
				if k.iface == o.Interface {
					delete(ls.pending, k)
				}
			}
			for k := range ls.byOC {
				if k.iface == o.Interface {
					delete(ls.byOC, k)
				}
			}
			for _, n := range ls.neighbors {
				if n.LocalInterface == o.Interface && n.NeighborState == Present {
					ls.removeNeighbor(n, o.RecvTS)
					record(n, "disappeared")
				}
			}
			return
		}
		k := ocKey{o.Interface, o.NeighborKey}
		delete(ls.pending, k)
		if key, ok := ls.byOC[k]; ok {
			delete(ls.byOC, k)
			if n := ls.neighbors[key]; n != nil && n.ocID == o.NeighborKey && n.NeighborState == Present {
				ls.removeNeighbor(n, o.RecvTS)
				record(n, "disappeared")
			}
		}
		return
	}
	k := ocKey{o.Interface, o.NeighborKey}
	if key, ok := ls.byOC[k]; ok {
		if n := ls.neighbors[key]; n != nil && n.NeighborState == Present {
			if n.applyLeaf(o) {
				record(n, "changed")
			} else {
				record(n, "")
			}
			return
		}
	}
	if o.Delete || o.Field == semantic.LLDPLastUpdate {
		return // leaf delete or heartbeat on an unknown neighbor
	}
	p := ls.pending[k]
	if p == nil {
		if ls.pending == nil {
			ls.pending = map[ocKey]*pending{}
		}
		p = &pending{fields: map[semantic.Field]string{}, firstRecv: o.RecvTS}
		ls.pending[k] = p
	}
	p.fields[o.Field] = o.Str
	chassis, port := p.fields[semantic.LLDPChassisID], p.fields[semantic.LLDPPortID]
	if chassis == "" || port == "" {
		return
	}
	key := identityKey(o.Interface, chassis, port)
	n := ls.neighbors[key]
	change := ""
	if n == nil {
		if ls.neighbors == nil {
			ls.neighbors = map[string]*neighbor{}
		}
		n = &neighbor{LLDPNeighbor: LLDPNeighbor{Device: dev.Name, LocalInterface: o.Interface, NeighborID: chassis + "|" + port,
			ChassisID: chassis, ChassisIDType: p.fields[semantic.LLDPChassisIDType], PortID: port, PortIDType: p.fields[semantic.LLDPPortIDType],
			NeighborState: Present, FirstSeen: p.firstRecv}}
		ls.neighbors[key] = n
		change = "appeared"
	} else if n.NeighborState == Removed {
		n.LLDPNeighbor = LLDPNeighbor{
			Device: dev.Name, LocalInterface: o.Interface, NeighborID: chassis + "|" + port,
			ChassisID: chassis, ChassisIDType: p.fields[semantic.LLDPChassisIDType],
			PortID: port, PortIDType: p.fields[semantic.LLDPPortIDType],
			NeighborState: Present, FirstSeen: o.RecvTS,
		}
		n.removedAt = time.Time{}
		n.flap = nil
		change = "appeared"
	}
	if n.ocID != "" && n.ocID != o.NeighborKey {
		old := ocKey{o.Interface, n.ocID}
		if ls.byOC[old] == key {
			delete(ls.byOC, old)
		}
	}
	n.ocID = o.NeighborKey
	if ls.byOC == nil {
		ls.byOC = map[ocKey]string{}
	}
	ls.byOC[k] = key
	delete(ls.pending, k)
	for f, v := range p.fields {
		if n.setAttr(f, v, o.RecvTS) && change == "" {
			change = "changed"
		}
	}
	n.LastSeen = o.RecvTS
	record(n, change)
}

func (ls *lldpStore) Reconcile(dev *device, since, now time.Time, _ *applyCtx) []Event {
	var events []Event
	for _, n := range ls.neighbors {
		if n.NeighborState == Present && n.LastSeen.Before(since) {
			ls.removeNeighbor(n, now)
			events = append(events, ls.store.neighborEvent(dev, n, "disappeared"))
		}
	}
	for k := range ls.byOC {
		if n := ls.neighbors[ls.byOC[k]]; n == nil || n.NeighborState == Removed {
			delete(ls.byOC, k)
		}
	}
	for k, p := range ls.pending {
		if p.firstRecv.Before(since) {
			delete(ls.pending, k)
		}
	}
	return events
}

func (ls *lldpStore) Tick(dev *device, now time.Time) []Event {
	var events []Event
	lldp := dev.domains[semantic.DomainLLDP]
	for key, n := range ls.neighbors {
		switch n.NeighborState {
		case Present:
			if dev.LLDPAging && lldp != nil && lldp.state == Live && now.Sub(n.LastSeen) > dev.lldpInterval(ls.store.opts)*5/2 {
				ls.removeNeighbor(n, now)
				events = append(events, ls.store.neighborEvent(dev, n, "disappeared"))
			} else if n.Unstable && n.reconsider(now) {
				events = append(events, ls.store.neighborEvent(dev, n, "changed"))
			}
		case Removed:
			if now.Sub(n.removedAt) > ls.store.opts.LLDPRemovedRetention {
				delete(ls.neighbors, key)
			}
		}
	}
	if len(ls.pending) > 0 {
		pendingTTL := ls.store.lldpPendingTTL(dev)
		for k, p := range ls.pending {
			if now.Sub(p.firstRecv) > pendingTTL {
				delete(ls.pending, k)
			}
		}
	}
	return events
}

// applyLocalLLDP records the device's own identity; it reports whether it changed.
func (dev *device) applyLocalLLDP(o semantic.Observation) bool {
	v := o.Str
	if o.Delete {
		v = ""
	}
	switch o.Field {
	case semantic.LLDPLocalChassisID:
		return swap(&dev.lldp.ChassisID, v)
	case semantic.LLDPLocalChassisIDType:
		return swap(&dev.lldp.ChassisIDType, v)
	case semantic.LLDPLocalSystemName:
		return swap(&dev.lldp.SystemName, v)
	}
	return false
}

func (ls *lldpStore) removeNeighbor(n *neighbor, at time.Time) {
	if n.ocID != "" {
		k := ocKey{n.LocalInterface, n.ocID}
		if ls.byOC[k] == identityKey(n.LocalInterface, n.ChassisID, n.PortID) {
			delete(ls.byOC, k)
		}
	}
	n.NeighborState = Removed
	n.removedAt = at
	n.ocID = ""
	n.Unstable, n.flap = false, nil
}

func (s *Store) lldpPendingTTL(dev *device) time.Duration {
	return max(dev.lldpInterval(s.opts)*5/2, time.Minute)
}

func (s *Store) neighborEvent(dev *device, n *neighbor, change string) Event {
	snap := n.LLDPNeighbor
	if dom := dev.domains[semantic.DomainLLDP]; dom != nil {
		snap.TelemetryState = dom.state
	}
	return Event{Kind: LLDPUpdate, Device: dev.Name, At: n.LastSeen, Neighbor: &snap, Change: change}
}

// applyLeaf updates a materialized neighbor; it reports whether a public field changed.
func (n *neighbor) applyLeaf(o semantic.Observation) bool {
	if o.RecvTS.After(n.LastSeen) {
		n.LastSeen = o.RecvTS
	}
	if o.Field == semantic.LLDPLastUpdate {
		return false
	}
	if o.Delete {
		return n.setAttr(o.Field, "", o.RecvTS)
	}
	return n.setAttr(o.Field, o.Str, o.RecvTS)
}

// setAttr applies one leaf through flap damping (see lldpFlap) and reports
// whether anything a consumer sees changed.
func (n *neighbor) setAttr(f semantic.Field, v string, now time.Time) bool {
	if f == semantic.LLDPChassisIDType || f == semantic.LLDPPortIDType {
		return n.setText(f, v) // identity types fill in once; they do not flap
	}
	if n.Unstable {
		if fl := n.flap; fl.cur[f] != v {
			fl.cur[f], fl.lastFlip, fl.dirty = v, now, true
		}
		return false
	}
	old := n.text(f)
	if old == v {
		return false
	}
	if n.flap != nil {
		if l, ok := n.flap.left[f]; ok && l.v == v && now.Sub(l.at) <= lldpHold {
			// Back to the value it just left: hold the display whole, follow the device in cur.
			cur := make(map[semantic.Field]string, len(lldpDescriptive))
			for _, g := range lldpDescriptive {
				cur[g] = n.text(g)
			}
			cur[f] = v
			n.Unstable, n.flap.cur, n.flap.lastFlip, n.flap.dirty = true, cur, now, true
			return true
		}
	}
	if old != "" { // a first value is learned, not left
		if n.flap == nil {
			n.flap = &lldpFlap{left: map[semantic.Field]leftValue{}}
		}
		n.flap.left[f] = leftValue{old, now}
	}
	return n.setText(f, v)
}

// reconsider runs on the tick for an Unstable neighbour and reports whether
// the display changed. After lldpHold without a change from the device the
// neighbour is stable again and shows what the device holds. Until then the
// display moves at most once, to the agent that announces an IP management
// address (the host, not a NIC's firmware) when the held one does not.
func (n *neighbor) reconsider(now time.Time) bool {
	fl := n.flap
	if now.Sub(fl.lastFlip) > lldpHold {
		n.Unstable, n.flap = false, nil
		n.show(fl.cur)
		return true
	}
	if !fl.dirty || now.Sub(fl.lastFlip) < lldpSettle {
		return false
	}
	fl.dirty = false
	if isIP(fl.cur[semantic.LLDPMgmtAddr]) && !isIP(n.text(semantic.LLDPMgmtAddr)) {
		return n.show(fl.cur)
	}
	return false
}

func (n *neighbor) show(attrs map[semantic.Field]string) bool {
	changed := false
	for f, v := range attrs {
		if n.setText(f, v) {
			changed = true
		}
	}
	return changed
}

// text reads the displayed value of a descriptive field.
func (n *neighbor) text(f semantic.Field) string {
	switch f {
	case semantic.LLDPSystemName:
		return n.RemoteSystemName
	case semantic.LLDPSystemDesc:
		return n.RemoteSystemDescription
	case semantic.LLDPPortDesc:
		return n.RemotePortDescription
	case semantic.LLDPMgmtAddrType:
		return n.ManagementAddressType
	case semantic.LLDPMgmtAddr:
		if len(n.ManagementAddresses) > 0 {
			return n.ManagementAddresses[0]
		}
	}
	return ""
}

func isIP(s string) bool {
	_, err := netip.ParseAddr(s)
	return err == nil
}

// setText sets a descriptive field and reports whether it changed. Chassis and
// port IDs are immutable on a materialized neighbor (a different identity is a
// different neighbor, which the device announces under its own id); their types
// are filled in when they arrive.
func (n *neighbor) setText(f semantic.Field, v string) bool {
	switch f {
	case semantic.LLDPChassisIDType:
		return swap(&n.ChassisIDType, v)
	case semantic.LLDPPortIDType:
		return swap(&n.PortIDType, v)
	case semantic.LLDPSystemName:
		return swap(&n.RemoteSystemName, v)
	case semantic.LLDPSystemDesc:
		return swap(&n.RemoteSystemDescription, v)
	case semantic.LLDPPortDesc:
		return swap(&n.RemotePortDescription, v)
	case semantic.LLDPMgmtAddrType:
		return swap(&n.ManagementAddressType, v)
	case semantic.LLDPMgmtAddr:
		var addrs []string
		if v != "" {
			addrs = []string{v}
		}
		if len(addrs) == len(n.ManagementAddresses) && (len(addrs) == 0 || addrs[0] == n.ManagementAddresses[0]) {
			return false
		}
		n.ManagementAddresses = addrs
		return true
	}
	return false
}

func swap(dst *string, v string) bool {
	if *dst == v {
		return false
	}
	*dst = v
	return true
}

func (s *Store) neighborsOf(dev *device, localInterface string) []LLDPNeighbor {
	ls := domainStoreOf[*lldpStore](dev, semantic.DomainLLDP)
	if ls == nil {
		return []LLDPNeighbor{}
	}
	domState := Unknown
	if dom := dev.domains[semantic.DomainLLDP]; dom != nil {
		domState = dom.state
	}
	out := []LLDPNeighbor{}
	for _, n := range ls.neighbors {
		if localInterface != "" && n.LocalInterface != localInterface {
			continue
		}
		snap := n.LLDPNeighbor
		snap.TelemetryState = domState
		out = append(out, snap)
	}
	sort.Slice(out, func(a, b int) bool {
		if out[a].LocalInterface != out[b].LocalInterface {
			return out[a].LocalInterface < out[b].LocalInterface
		}
		return out[a].NeighborID < out[b].NeighborID
	})
	return out
}

// Neighbors lists a device's LLDP neighbors (PRESENT and retained REMOVED).
func (s *Store) Neighbors(deviceName string) ([]LLDPNeighbor, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	return s.neighborsOf(dev, ""), true
}

// NeighborsOf lists the neighbors seen on one local interface.
func (s *Store) NeighborsOf(deviceName, localInterface string) ([]LLDPNeighbor, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	return s.neighborsOf(dev, localInterface), true
}

// AllNeighbors lists neighbors across devices.
func (s *Store) AllNeighbors() []LLDPNeighbor {
	var out []LLDPNeighbor
	for _, dev := range s.sortedDevices() {
		dev.mu.RLock()
		if !dev.removed {
			out = append(out, s.neighborsOf(dev, "")...)
		}
		dev.mu.RUnlock()
	}
	return out
}
