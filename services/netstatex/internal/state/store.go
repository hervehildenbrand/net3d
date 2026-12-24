package state

import (
	"math"
	"slices"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

// Store holds current state for all devices. s.mu protects only the devices map;
// each device carries its own mu and pubMu so gNMI streams across devices never
// contend on a single lock. Lock order: s.mu (released before acquiring any
// dev.mu) < dev.mu (in sorted Name order when multiple are needed) < dev.pubMu.
type Store struct {
	opts Options
	sink Sink

	mu      sync.RWMutex
	devices map[string]*device

	everSynced   atomic.Bool
	lsdbGen      atomic.Uint64
	hostCacheMu  sync.RWMutex
	hostCacheGen uint64
	hostCache    map[string]string
}

var unixEpoch = time.Unix(0, 0)

func validDeviceTS(t time.Time) bool {
	return !t.IsZero() && t.After(unixEpoch)
}

type domainState struct {
	state         TelemetryState
	everConnected bool
	connected     bool
	synced        bool
	connectedAt   time.Time
	lastRecv      time.Time
	lastErr       string
	lag           delayTrack
}

// delayTrack measures how late a domain's data arrives: collector receive time
// minus device timestamp, on interface counter samples. A router clock that is
// off shifts every sample alike, so the smallest value since the stream
// connected is taken as zero.
type delayTrack struct {
	window, baseline, delay          time.Duration // freshest sample since the last tick; smallest since connect; reported
	hasWindow, hasBaseline, hasDelay bool
	late                             bool      // delay passed Options.LateAfter and is not yet back under half of it
	newest                           time.Time // newest device timestamp of the stream so far
}

// observe keeps the freshest sample of the current tick window: an idle port
// re-sends old timestamps, so only the smallest lateness says anything.
func (t *delayTrack) observe(d time.Duration) {
	if !t.hasWindow || d < t.window {
		t.window, t.hasWindow = d, true
	}
}

// closeWindow turns the window into the reported delay and the late mark. Half
// the limit to recover keeps a delay hovering around the limit from flapping.
func (t *delayTrack) closeWindow(lateAfter time.Duration) {
	if !t.hasWindow {
		return
	}
	if !t.hasBaseline || t.window < t.baseline {
		t.baseline, t.hasBaseline = t.window, true
	}
	t.delay, t.hasDelay, t.hasWindow = t.window-t.baseline, true, false
	switch {
	case lateAfter > 0 && t.delay > lateAfter:
		t.late = true
	case t.delay < lateAfter/2:
		t.late = false
	}
}

type device struct {
	mu      sync.RWMutex
	pubMu   sync.Mutex // held while publishing this device's events, taken before mu is released
	removed bool

	Device
	lldp                LocalLLDP // the device's own identity, as its neighbours see it
	facts               Facts
	sysSoftwareVersion  string
	compSoftwareVersion string
	domains             map[semantic.Domain]*domainState
	stores              map[semantic.Domain]DomainStore
	lastTick            map[semantic.Domain]time.Time
	ifaces              *interfaceStore // fast-path concrete alias for stores[DomainInterface] (nil when disabled)
}

func (dev *device) interfaceInterval(opts Options) time.Duration {
	if dev.InterfaceInterval > 0 {
		return dev.InterfaceInterval
	}
	return opts.InterfaceInterval
}

func (dev *device) interfaceStaleAfter(opts Options) time.Duration {
	stale := opts.StaleAfter
	if iv := dev.interfaceInterval(opts); iv >= stale && 2*iv > stale {
		return 2 * iv
	}
	return stale
}

func (dev *device) lldpInterval(opts Options) time.Duration {
	if dev.LLDPInterval > 0 {
		return dev.LLDPInterval
	}
	return opts.LLDPInterval
}

type intf struct {
	InterfaceState
	counters           *counterTable // lazily allocated on first counter observation; cleared when active == 0
	stale              bool          // per-interface staleness while the domain is live
	lagDirty           bool          // LAG rollup needs recomputation on next finishInterface
	portSpeedBps       *uint64
	hasLag             bool
	lagType            string
	lagSpeedBps        *uint64
	lagMinLinks        *uint64
	explicitLagMembers []string
}

type interfaceStore struct {
	store      *Store
	interfaces map[string]*intf
	gen        uint64
}

// New creates an empty store.
func New(opts Options, sink Sink) *Store {
	return &Store{opts: opts, sink: sink, devices: map[string]*device{}}
}

// wantsFullSnapshot reports whether the configured sink wants a full-device
// snapshot on routine counter updates for domain d. Plain sinks without
// DomainSnapshotSink keep legacy behavior and return true.
func (s *Store) wantsFullSnapshot(d semantic.Domain) bool {
	if s == nil || s.sink == nil {
		return false
	}
	if ds, ok := s.sink.(DomainSnapshotSink); ok {
		return ds.WantsFullSnapshot(d)
	}
	return true
}

func (s *Store) wantsDeviceFullSnapshot(device string, d semantic.Domain) bool {
	if s == nil || s.sink == nil {
		return false
	}
	if dds, ok := s.sink.(DeviceDomainSnapshotSink); ok {
		return dds.WantsDeviceDomainSnapshot(device, d)
	}
	return s.wantsFullSnapshot(d)
}

// AddDevice registers a device; its domains start UNKNOWN. Only domain stores
// for configured domains are instantiated, leaving disabled domains nil.
func (s *Store) AddDevice(d Device) {
	s.mu.Lock()
	defer s.mu.Unlock()
	domains := d.Domains
	if domains == nil {
		domains = []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainOptics}
	}
	dev := &device{
		Device:  d,
		domains: make(map[semantic.Domain]*domainState, len(domains)),
		stores:  make(map[semantic.Domain]DomainStore, len(domains)),
	}
	for _, dom := range domains {
		if dev.domains[dom] != nil {
			continue
		}
		dev.domains[dom] = &domainState{state: Unknown}
		if factory := domainFactory[dom]; factory != nil {
			dev.stores[dom] = factory(s, dev)
		}
	}
	s.devices[d.Name] = dev
	if dev.stores[semantic.DomainLSDB] != nil {
		s.lsdbGen.Add(1)
	}
}

// RemoveDevice forgets a device and everything under it and tells consumers
// with one device event flagged Removed. Observations that a stopping session
// still delivers afterwards fall through the unknown-device checks in Apply
// and SetStream, so nothing comes back.
func (s *Store) RemoveDevice(name string, now time.Time) {
	s.mu.Lock()
	dev := s.devices[name]
	delete(s.devices, name)
	s.mu.Unlock()
	if dev == nil {
		return
	}
	dev.mu.Lock()
	dev.removed = true
	if dev.stores[semantic.DomainLSDB] != nil {
		s.lsdbGen.Add(1)
	}
	events := []Event{{Kind: DeviceUpdate, Device: name, At: now, Removed: true,
		State: &DeviceState{Name: name, Domains: map[semantic.Domain]DomainHealth{}}}}
	s.unlockPublish(dev, events)
}

func (s *Store) getDevice(name string) *device {
	s.mu.RLock()
	dev := s.devices[name]
	s.mu.RUnlock()
	return dev
}

func (s *Store) sortedDevices() []*device {
	return s.sortedDevicesFiltered(nil)
}

func (s *Store) sortedDevicesFiltered(devices map[string]struct{}) []*device {
	s.mu.RLock()
	var devs []*device
	if devices == nil {
		devs = make([]*device, 0, len(s.devices))
		for _, dev := range s.devices {
			devs = append(devs, dev)
		}
	} else {
		devs = make([]*device, 0, len(devices))
		for name := range devices {
			if dev := s.devices[name]; dev != nil {
				devs = append(devs, dev)
			}
		}
	}
	s.mu.RUnlock()
	sort.Slice(devs, func(i, j int) bool { return devs[i].Name < devs[j].Name })
	return devs
}

func readDeviceDomain[S DomainStore, R any](s *Store, deviceName string, dom semantic.Domain, fn func(*device, S) R) (R, bool) {
	var zero R
	dev := s.getDevice(deviceName)
	if dev == nil {
		return zero, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return zero, false
	}
	ds, ok := dev.stores[dom].(S)
	if !ok {
		return zero, false
	}
	return fn(dev, ds), true
}

func readAllDeviceDomains[S interface {
	DomainStore
	hasData() bool
}, R any](s *Store, dom semantic.Domain, fn func(*device, S) R) []R {
	return readDeviceDomains(s, nil, dom, fn)
}

func readDeviceDomains[S interface {
	DomainStore
	hasData() bool
}, R any](s *Store, devices map[string]struct{}, dom semantic.Domain, fn func(*device, S) R) []R {
	devs := s.sortedDevicesFiltered(devices)
	out := make([]R, 0, len(devs))
	for _, dev := range devs {
		dev.mu.RLock()
		if !dev.removed {
			if ds, ok := dev.stores[dom].(S); ok && ds.hasData() {
				out = append(out, fn(dev, ds))
			}
		}
		dev.mu.RUnlock()
	}
	return out
}

// unlockPublish releases dev.mu and hands events to the sink. Each gNMI stream
// runs on its own goroutine and every device event carries all domains, so
// publishing after a plain unlock could deliver an older snapshot last;
// dev.pubMu, taken before dev.mu is released, makes sinks see a device's events
// in state order without serializing unrelated devices.
func (s *Store) unlockPublish(dev *device, events []Event) {
	if s.sink == nil || len(events) == 0 {
		dev.mu.Unlock()
		return
	}
	dev.pubMu.Lock()
	dev.mu.Unlock()
	for _, e := range events {
		s.sink.Publish(e)
	}
	dev.pubMu.Unlock()
}

// ---------------------------------------------------------------------------
// Apply

// Apply applies the observations of one notification. One event is emitted per
// touched interface or neighbor, plus a device event when telemetry health changes.
func (s *Store) Apply(obs []semantic.Observation) {
	if len(obs) == 0 {
		return
	}
	// Fast path: every gNMI notification carries observations for a single device.
	firstDev := obs[0].Device
	single := true
	for i := 1; i < len(obs); i++ {
		if obs[i].Device != firstDev {
			single = false
			break
		}
	}
	if single {
		s.applyDevice(firstDev, obs)
		return
	}
	// Mixed-device batch (tests): apply contiguous per-device slices in order.
	for start := 0; start < len(obs); {
		name := obs[start].Device
		end := start + 1
		for end < len(obs) && obs[end].Device == name {
			end++
		}
		s.applyDevice(name, obs[start:end])
		start = end
	}
}

// dropNonFinite removes observations holding NaN or an infinity, which JSON cannot
// carry: one kept in any store would fail every answer that includes the device.
func dropNonFinite(obs []semantic.Observation) []semantic.Observation {
	bad := func(o semantic.Observation) bool { return math.IsNaN(o.Float) || math.IsInf(o.Float, 0) }
	for i := range obs {
		if math.IsNaN(obs[i].Float) || math.IsInf(obs[i].Float, 0) {
			return slices.DeleteFunc(slices.Clone(obs), bad)
		}
	}
	return obs
}

func (s *Store) applyDevice(devName string, obs []semantic.Observation) {
	if obs = dropNonFinite(obs); len(obs) == 0 {
		return
	}
	dev := s.getDevice(devName)
	if dev == nil {
		return
	}
	firstDom := obs[0].Domain
	singleDom := true
	hasISIS := firstDom == semantic.DomainISIS
	for i := 1; i < len(obs); i++ {
		d := obs[i].Domain
		if d != firstDom {
			singleDom = false
		}
		if d == semantic.DomainISIS {
			hasISIS = true
		}
	}
	var names map[string]string
	if hasISIS && dev.stores[semantic.DomainISIS] != nil {
		names = s.hostnames()
	}

	dev.mu.Lock()
	if dev.removed {
		dev.mu.Unlock()
		return
	}

	// Fast path: single-domain interface notification stays stack-allocated with
	// direct concrete dispatch (zero interface escape overhead on counter batches).
	if singleDom && firstDom == semantic.DomainInterface {
		dom := dev.domains[semantic.DomainInterface]
		is := dev.ifaces
		if dom == nil || is == nil {
			dev.mu.Unlock()
			return
		}
		var evBuf [4]Event
		events := s.markDomainLive(dev, semantic.DomainInterface, dom, obs, evBuf[:0])
		events = is.applyBatch(dev, obs, s.sink != nil, events)
		s.unlockPublish(dev, events)
		return
	}

	if singleDom && (dev.domains[firstDom] == nil || dev.stores[firstDom] == nil) {
		dev.mu.Unlock()
		return
	}

	s.applyDeviceDomainsLocked(dev, obs, firstDom, singleDom, names)
}

func (s *Store) applyDeviceDomainsLocked(dev *device, obs []semantic.Observation, firstDom semantic.Domain, singleDom bool, names map[string]string) {
	ctx := applyCtx{hasSink: s.sink != nil, names: names}
	if singleDom {
		dom := dev.domains[firstDom]
		ds := dev.stores[firstDom]
		if dom != nil && ds != nil {
			ctx.events = s.markDomainLive(dev, firstDom, dom, obs, ctx.events)
			ds.Apply(dev, obs, &ctx)
			if ctx.hasSink && ctx.touchedFacts {
				ctx.events = append(ctx.events, s.deviceEvent(dev, ctx.factsAt))
			}
		}
		s.unlockPublish(dev, ctx.events)
		return
	}

	// Mixed-domain batch (tests): group by domain and dispatch in canonical order.
	byDom := map[semantic.Domain][]semantic.Observation{}
	for _, o := range obs {
		if dev.domains[o.Domain] == nil {
			continue
		}
		byDom[o.Domain] = append(byDom[o.Domain], o)
	}
	for _, domName := range canonicalDomains {
		batch := byDom[domName]
		if len(batch) == 0 {
			continue
		}
		dom := dev.domains[domName]
		ds := dev.stores[domName]
		if dom == nil || ds == nil {
			continue
		}
		ctx.events = s.markDomainLive(dev, domName, dom, batch, ctx.events)
		ds.Apply(dev, batch, &ctx)
	}
	if ctx.hasSink && ctx.touchedFacts {
		ctx.events = append(ctx.events, s.deviceEvent(dev, ctx.factsAt))
	}
	s.unlockPublish(dev, ctx.events)
}

func (s *Store) markDomainLive(dev *device, domName semantic.Domain, dom *domainState, batch []semantic.Observation, events []Event) []Event {
	if dom.everConnected && !dom.connected {
		return events
	}
	if dom.state != Live && !dom.lag.late { // late data does not bring a domain back
		if batch[0].RecvTS.After(dom.lastRecv) {
			dom.lastRecv = batch[0].RecvTS
		}
		dom.state = Live
		events = append(events, s.deviceEvent(dev, batch[0].RecvTS))
		if domName == semantic.DomainInterface && dom.synced && dev.ifaces != nil {
			events = append(events, dev.ifaces.reviveCounterless(dev, batch[0].RecvTS)...)
		}
	}
	for i := range batch {
		if batch[i].RecvTS.After(dom.lastRecv) {
			dom.lastRecv = batch[i].RecvTS
		}
	}
	return events
}

// ---------------------------------------------------------------------------
// Interfaces (DomainInterface)

func (is *interfaceStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	ctx.events = is.applyBatch(dev, batch, ctx.hasSink, ctx.events)
}

type ifaceJournalSnap struct {
	oper        string
	admin       string
	telemetry   TelemetryState
	lagDegraded int8 // -1: no LAG, 0: healthy, 1: degraded
	created     bool
}

func lagDegradedState(l *LAG) int8 {
	if l == nil {
		return -1
	}
	if l.Degraded {
		return 1
	}
	return 0
}

func journalSnapOf(i *intf) ifaceJournalSnap {
	return ifaceJournalSnap{
		oper:        i.OperState,
		admin:       i.AdminState,
		telemetry:   i.TelemetryState,
		lagDegraded: lagDegradedState(i.LAG),
	}
}

func (is *interfaceStore) applyBatch(dev *device, batch []semantic.Observation, hasSink bool, events []Event) []Event {
	trackJournal := hasSink && !is.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainInterface)
	var orderBuf [4]*intf
	order := orderBuf[:0]
	var prevBuf [4]ifaceJournalSnap
	prev := prevBuf[:0]
	var touchedIf map[*intf]bool

	addIf := func(x *intf, snap ifaceJournalSnap) {
		if len(order) == 0 {
			order = append(order, x)
			if trackJournal {
				prev = append(prev, snap)
			}
			return
		}
		if touchedIf == nil {
			if order[0] == x {
				return
			}
			touchedIf = make(map[*intf]bool, 4)
			touchedIf[order[0]] = true
		}
		if !touchedIf[x] {
			touchedIf[x] = true
			order = append(order, x)
			if trackJournal {
				prev = append(prev, snap)
			}
		}
	}

	lag := &dev.domains[semantic.DomainInterface].lag
	for _, o := range batch {
		lagAffected := affectsLAG(o)
		var prevAgg, prevLacp string
		var snap ifaceJournalSnap
		var existing *intf
		if lagAffected || trackJournal {
			existing = is.interfaces[o.Interface]
		}
		if lagAffected && existing != nil {
			prevAgg = existing.AggregateID
			if existing.LACP != nil {
				prevLacp = existing.LACP.Bundle
			}
		}
		if trackJournal {
			if existing == nil {
				snap = ifaceJournalSnap{created: true}
			} else {
				snap = journalSnapOf(existing)
			}
		}
		i, removed := is.applyInterface(dev, o, lag)
		if lagAffected {
			if i != nil {
				i.lagDirty = true
			}
			for _, bName := range is.bundlesForMember(o.Interface, prevAgg, prevLacp) {
				if b := is.interfaces[bName]; b != nil && b.hasLag {
					var bSnap ifaceJournalSnap
					if trackJournal {
						bSnap = journalSnapOf(b)
					}
					b.lagDirty = true
					if o.RecvTS.After(b.LastUpdate) {
						b.LastUpdate = o.RecvTS
					}
					addIf(b, bSnap)
				}
			}
		}
		if removed {
			if hasSink {
				events = append(events, Event{Kind: InterfaceUpdate, Device: dev.Name, At: o.RecvTS, Removed: true,
					Interface: &InterfaceState{Device: dev.Name, Name: o.Interface}})
			}
			continue
		}
		if i != nil {
			addIf(i, snap)
		}
	}

	for idx, i := range order {
		if is.interfaces[i.Name] != i {
			continue // deleted later in this same batch
		}
		is.finishInterface(dev, i)
		if hasSink {
			if trackJournal && !prev[idx].created && prev[idx] == journalSnapOf(i) {
				continue
			}
			snap := snapshotInterface(i)
			events = append(events, Event{Kind: InterfaceUpdate, Device: dev.Name, At: i.LastUpdate, Interface: &snap})
		}
	}
	return events
}

// applyInterface returns the touched interface, or removed=true for an entity delete.
func (is *interfaceStore) applyInterface(dev *device, o semantic.Observation, lag *delayTrack) (*intf, bool) {
	if o.Delete && o.Field == "" {
		if _, ok := is.interfaces[o.Interface]; !ok {
			return nil, false
		}
		delete(is.interfaces, o.Interface)
		is.gen++
		return nil, true
	}
	i := is.interfaces[o.Interface]
	if i == nil {
		if is.interfaces == nil {
			is.interfaces = map[string]*intf{}
		}
		i = &intf{InterfaceState: InterfaceState{Device: dev.Name, Name: o.Interface, TelemetryState: Live, RateState: RateInitializing}}
		is.interfaces[o.Interface] = i
		is.gen++
	}
	validDevTS := validDeviceTS(o.DeviceTS)
	if o.RecvTS.After(i.LastUpdate) {
		i.LastUpdate = o.RecvTS
	}
	if validDevTS && o.DeviceTS.After(i.DeviceTS) {
		i.DeviceTS = o.DeviceTS
	}
	if lag.late {
		i.TelemetryState = Stale
	} else if i.stale || i.TelemetryState != Live {
		i.stale = false
		i.TelemetryState = Live
	}
	if i.applyLAGOrLACP(o) {
		return i, false
	}
	if o.Delete {
		prevType := i.Type
		i.clearField(o.Field)
		if i.Type != prevType {
			is.gen++
		}
		return i, false
	}
	if idx, ok := counterIndex(o.Field); ok {
		// Only a valid device timestamp that advanced measures delivery: an idle
		// counter is re-sent under its old one (EOS stamps the last change), and
		// missing/epoch timestamps (<= 0) must not poison delay tracking.
		if validDevTS && o.DeviceTS.After(lag.newest) {
			lag.newest = o.DeviceTS
			lag.observe(o.RecvTS.Sub(o.DeviceTS))
		}
		if lag.late { // the counter stays current; no rate is derived from data this old
			if i.counters == nil {
				i.counters = &counterTable{}
			}
			i.counters.active |= 1 << idx
			v := o.Uint
			i.setCounter(idx, &v)
			return i, false
		}
		maxGap := dev.interfaceStaleAfter(is.store.opts)
		if dev.CounterMaxGap > maxGap {
			maxGap = dev.CounterMaxGap
		}
		sampleTS := o.DeviceTS
		if !validDevTS {
			sampleTS = o.RecvTS
		}
		i.applyCounter(idx, o.Uint, sampleTS, o.RecvTS, dev.interfaceInterval(is.store.opts), maxGap, dev.CounterMaxGap > 0)
		return i, false
	}
	switch o.Field {
	case semantic.OperStatus:
		i.OperState = o.Str
	case semantic.AdminStatus:
		i.AdminState = o.Str
	case semantic.PortSpeed:
		i.portSpeedBps, i.CapacityBps = nil, nil
		if dev.Capacity != nil {
			if c, ok := dev.Capacity(o.Str); ok {
				i.portSpeedBps = &c
				i.CapacityBps = cloneUintPtr(i.portSpeedBps)
			}
		}
	case semantic.Description:
		i.Description = o.Str
	case semantic.IfType:
		if i.Type != o.Str {
			i.Type = o.Str
			is.gen++
		}
	case semantic.MTU:
		v := o.Uint
		i.MTU = &v
	case semantic.CarrierTransitions:
		v := o.Uint
		i.CarrierTransitions = &v
	}
	return i, false
}

func (i *intf) clearField(f semantic.Field) {
	if idx, ok := counterIndex(f); ok {
		i.clearCounter(idx)
		return
	}
	switch f {
	case semantic.OperStatus:
		i.OperState = ""
	case semantic.AdminStatus:
		i.AdminState = ""
	case semantic.PortSpeed:
		i.portSpeedBps = nil
		i.CapacityBps = nil
	case semantic.Description:
		i.Description = ""
	case semantic.IfType:
		i.Type = ""
	case semantic.MTU:
		i.MTU = nil
	case semantic.CarrierTransitions:
		i.CarrierTransitions = nil
	}
}

// finishInterface recomputes LAG state (when dirty), utilization and rate_state
// after an Apply or a staleness transition.
func (is *interfaceStore) finishInterface(dev *device, i *intf) {
	if i.lagDirty {
		i.lagDirty = false
		is.recomputeLAG(i)
	}
	i.RxUtilization = utilization(i.RxBps, i.CapacityBps)
	i.TxUtilization = utilization(i.TxBps, i.CapacityBps)
	switch {
	case i.TelemetryState == Stale:
		i.RateState = RateStale
	case i.RxBps != nil && i.TxBps != nil:
		i.RateState = RateOK
	case !i.counters.hasAny() && dev.NoPortCounters:
		i.RateState = RateUnsupported
	default:
		i.RateState = RateInitializing
	}
}

func utilization(bps *float64, capacity *uint64) *float64 {
	if bps == nil || capacity == nil || *capacity == 0 {
		return nil
	}
	u := *bps * 100 / float64(*capacity) // multiply first: exact decimal percentages in JSON
	return &u
}

func (is *interfaceStore) finishEvent(dev *device, i *intf, at time.Time) Event {
	is.finishInterface(dev, i)
	snap := snapshotInterface(i)
	return Event{Kind: InterfaceUpdate, Device: dev.Name, At: at, Interface: &snap}
}

func (is *interfaceStore) Reconcile(dev *device, since, now time.Time, _ *applyCtx) []Event {
	var events []Event
	var removedAny bool
	for name, i := range is.interfaces {
		if i.LastUpdate.Before(since) {
			delete(is.interfaces, name)
			is.gen++
			removedAny = true
			events = append(events, Event{Kind: InterfaceUpdate, Device: dev.Name, At: now, Removed: true,
				Interface: &InterfaceState{Device: dev.Name, Name: name}})
		}
	}
	if removedAny {
		for _, b := range is.interfaces {
			if !b.hasLag {
				continue
			}
			b.lagDirty = true
			events = append(events, is.finishEvent(dev, b, now))
		}
	}
	return events
}

func (is *interfaceStore) Tick(dev *device, now time.Time) []Event {
	dom := dev.domains[semantic.DomainInterface]
	if dom == nil {
		return nil
	}
	dom.lag.closeWindow(is.store.opts.LateAfter)
	if dom.state != Live {
		return nil
	}
	staleAfter := dev.interfaceStaleAfter(is.store.opts)
	if dom.lag.late || now.Sub(dom.lastRecv) > staleAfter {
		return is.store.goStale(dev, semantic.DomainInterface, now)
	}
	if !dev.PerInterfaceStaleness {
		return nil
	}
	var events []Event
	for _, i := range is.interfaces {
		// Only an interface the device samples can stop reporting. One that never
		// carried a counter (EOS exports none for Vlan, Loopback or Vxlan) gets
		// ON_CHANGE and metadata updates only, however long it stays quiet.
		if !i.stale && i.counters.hasAny() && now.Sub(i.LastUpdate) > staleAfter {
			i.stale, i.TelemetryState = true, Stale
			i.dropRates()
			events = append(events, is.finishEvent(dev, i, now))
		}
	}
	return events
}

// reviveCounterless returns to LIVE, with their domain, the interfaces the
// device never samples (every port of a platform without port counters, an EOS
// Vlan): after a stall without a disconnect they have no arrival of their own to
// come back with, and nothing re-sends them. Interfaces with counters wait for
// their own next sample. Apply calls it only while the stream stays synced: on
// a reconnect, reconcile drops every interface the re-sync did not re-send.
func (is *interfaceStore) reviveCounterless(dev *device, now time.Time) []Event {
	var events []Event
	for _, i := range is.interfaces {
		if i.TelemetryState == Stale && !i.counters.hasAny() {
			i.TelemetryState = Live
			events = append(events, is.finishEvent(dev, i, now))
		}
	}
	return events
}

// ---------------------------------------------------------------------------
// Stream state and time

// SetStream records a stream lifecycle transition for one device domain.
func (s *Store) SetStream(deviceName string, domain semantic.Domain, st gnmi.StreamState, err error, now time.Time) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return
	}
	var names map[string]string
	if domain == semantic.DomainISIS && st == gnmi.StreamSynced && dev.stores[semantic.DomainISIS] != nil {
		names = s.hostnames()
	}
	dev.mu.Lock()
	if dev.removed {
		dev.mu.Unlock()
		return
	}
	var events []Event
	dom := dev.domains[domain]
	if dom == nil { // a domain the device does not stream
		dev.mu.Unlock()
		return
	}
	switch st {
	case gnmi.StreamConnected:
		dom.everConnected = true
		dom.connected, dom.connectedAt, dom.lastErr = true, now, ""
		dom.lag = delayTrack{}             // a new stream starts without a backlog
		if domain == semantic.DomainLLDP { // OpenConfig neighbor IDs are scoped to one connection
			if ls := domainStoreOf[*lldpStore](dev, semantic.DomainLLDP); ls != nil {
				clear(ls.byOC)
			}
		}
		if domain == semantic.DomainLSDB { // readers keep the committed copy until the sync
			if ls := domainStoreOf[*lsdbSource](dev, semantic.DomainLSDB); ls != nil {
				ls.building = map[lspKey]*lsp{}
			}
			s.lsdbGen.Add(1)
		}
	case gnmi.StreamSynced:
		dom.synced = true
		s.everSynced.Store(true)
		if dom.state != Live && !dom.lag.late {
			dom.state = Live
			events = append(events, s.deviceEvent(dev, now))
		}
		events = append(events, s.reconcile(dev, domain, now, names)...)
		if domain == semantic.DomainLSDB {
			s.lsdbGen.Add(1)
		}
	case gnmi.StreamDisconnected:
		dom.connected, dom.synced = false, false
		if domain == semantic.DomainLSDB { // a partial copy is never read
			if ls := domainStoreOf[*lsdbSource](dev, semantic.DomainLSDB); ls != nil {
				ls.building = nil
			}
			s.lsdbGen.Add(1)
		}
		if err != nil {
			dom.lastErr = err.Error()
		}
		if dom.state == Live {
			events = append(events, s.goStale(dev, domain, now)...)
		}
	}
	s.unlockPublish(dev, events)
}

// reconcile removes entities not seen since the stream (re)connected: without
// this, anything that vanished during an outage would be a ghost under ON_CHANGE.
func (s *Store) reconcile(dev *device, domain semantic.Domain, now time.Time, names map[string]string) []Event {
	dom := dev.domains[domain]
	if dom.connectedAt.IsZero() {
		return nil
	}
	ds := dev.stores[domain]
	if ds == nil {
		return nil
	}
	ctx := applyCtx{hasSink: s.sink != nil, names: names}
	return ds.Reconcile(dev, dom.connectedAt, now, &ctx)
}

// goStale marks a domain stale. For the interface domain every rate baseline is
// dropped and every interface reports null rates.
func (s *Store) goStale(dev *device, domain semantic.Domain, now time.Time) []Event {
	dom := dev.domains[domain]
	dom.state = Stale
	events := []Event{s.deviceEvent(dev, now)}
	if domain == semantic.DomainInterface && dev.ifaces != nil {
		for _, i := range dev.ifaces.interfaces {
			i.TelemetryState = Stale
			i.dropRates()
			events = append(events, dev.ifaces.finishEvent(dev, i, now))
		}
	} else if sr, ok := dev.stores[domain].(staleResetter); ok {
		events = append(events, sr.onStale(dev, now)...)
	}
	return events
}

// Tick runs time-based transitions across every enabled domain on every device.
func (s *Store) Tick(now time.Time) {
	for _, dev := range s.sortedDevices() {
		dev.mu.Lock()
		if dev.removed {
			dev.mu.Unlock()
			continue
		}
		var events []Event
		for _, dom := range canonicalDomains {
			ds := dev.stores[dom]
			if ds == nil {
				continue
			}
			if ts, ok := ds.(tickScheduler); ok {
				if iv := ts.TickInterval(dev); iv > 0 {
					if dev.lastTick != nil {
						if last, seen := dev.lastTick[dom]; seen && now.Sub(last) < iv {
							continue
						}
					}
					if dev.lastTick == nil {
						dev.lastTick = map[semantic.Domain]time.Time{}
					}
					dev.lastTick[dom] = now
				}
			}
			if evs := ds.Tick(dev, now); len(evs) > 0 {
				events = append(events, evs...)
			}
		}
		s.unlockPublish(dev, events)
	}
}

func (s *Store) deviceEvent(dev *device, at time.Time) Event {
	snap := s.snapshotDevice(dev)
	return Event{Kind: DeviceUpdate, Device: dev.Name, At: at, State: &snap}
}

// ---------------------------------------------------------------------------
// Reads (snapshots)

func (s *Store) snapshotDevice(dev *device) DeviceState {
	out := DeviceState{Name: dev.Name, Platform: dev.Platform, Address: dev.Address, LLDP: dev.lldp, Facts: cloneFacts(dev.facts), Domains: map[semantic.Domain]DomainHealth{}}
	for d, st := range dev.domains {
		h := DomainHealth{TelemetryState: st.state, Connected: st.connected, LastReceive: st.lastRecv, LastError: st.lastErr, Synced: st.synced}
		if st.lag.hasDelay {
			delay := st.lag.delay
			h.Delay = &delay
		}
		out.Domains[d] = h
	}
	return out
}

// Devices lists all devices sorted by name.
func (s *Store) Devices() []DeviceState {
	devs := s.sortedDevices()
	out := make([]DeviceState, 0, len(devs))
	for _, dev := range devs {
		dev.mu.RLock()
		if !dev.removed {
			out = append(out, s.snapshotDevice(dev))
		}
		dev.mu.RUnlock()
	}
	return out
}

// Device returns one device.
func (s *Store) Device(name string) (DeviceState, bool) {
	dev := s.getDevice(name)
	if dev == nil {
		return DeviceState{}, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return DeviceState{}, false
	}
	return s.snapshotDevice(dev), true
}

// DomainConnected reports whether device's stream for domain d is currently connected.
func (s *Store) DomainConnected(device string, d semantic.Domain) bool {
	dev := s.getDevice(device)
	if dev == nil {
		return false
	}
	dev.mu.RLock()
	dom := dev.domains[d]
	connected := !dev.removed && dom != nil && dom.connected
	dev.mu.RUnlock()
	return connected
}

// Interfaces lists a device's interfaces sorted by name.
func (s *Store) Interfaces(deviceName string) ([]InterfaceState, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	if dev.ifaces == nil {
		return []InterfaceState{}, true
	}
	out := make([]InterfaceState, 0, len(dev.ifaces.interfaces))
	for _, i := range dev.ifaces.interfaces {
		out = append(out, snapshotInterface(i))
	}
	sort.Slice(out, func(a, b int) bool { return out[a].Name < out[b].Name })
	return out, true
}

// Interface returns one interface.
func (s *Store) Interface(deviceName, name string) (InterfaceState, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return InterfaceState{}, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return InterfaceState{}, false
	}
	if dev.ifaces == nil {
		return InterfaceState{}, false
	}
	i := dev.ifaces.interfaces[name]
	if i == nil {
		return InterfaceState{}, false
	}
	return snapshotInterface(i), true
}

// EverSynced reports whether any device stream has completed initial sync.
func (s *Store) EverSynced() bool {
	return s.everSynced.Load()
}

// Health counts devices by worst domain: any STALE → stale; else any LIVE → live.
func (s *Store) Health() Health {
	devs := s.sortedDevices()
	var h Health
	for _, dev := range devs {
		dev.mu.RLock()
		if dev.removed {
			dev.mu.RUnlock()
			continue
		}
		h.Total++
		stale, live := false, false
		for _, d := range dev.domains {
			stale = stale || d.state == Stale
			live = live || d.state == Live
		}
		dev.mu.RUnlock()
		switch {
		case stale:
			h.Stale++
		case live:
			h.Live++
		default:
			h.Unknown++
		}
	}
	return h
}
