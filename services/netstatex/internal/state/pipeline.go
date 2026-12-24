package state

import (
	"sort"
	"strings"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

const defaultPipelineSampleInterval = 30 * time.Second

type pipelineCounterRecord struct {
	reason     string
	count      *uint64
	ratePerSec *float64
	base       counterSlot
	lastUpdate time.Time
}

func (r *pipelineCounterRecord) dropRate() {
	r.base = counterSlot{}
	r.ratePerSec = nil
}

func (r *pipelineCounterRecord) snapshot() PipelineCounter {
	return PipelineCounter{
		Reason:     r.reason,
		Count:      cloneUintPtr(r.count),
		RatePerSec: cloneFloatPtr(r.ratePerSec),
		LastUpdate: r.lastUpdate,
	}
}

type pipelineResourceRecord struct {
	resource        string
	used            *uint64
	max             *uint64
	explicitUtilPct *float64
	lastUpdate      time.Time
}

func (r *pipelineResourceRecord) snapshot() PipelineResource {
	var util *float64
	if r.used != nil && r.max != nil && *r.max > 0 {
		util = floatPtr(float64(*r.used) / float64(*r.max) * 100.0)
	} else if r.explicitUtilPct != nil {
		util = cloneFloatPtr(r.explicitUtilPct)
	}
	return PipelineResource{
		Resource:       r.resource,
		Used:           cloneUintPtr(r.used),
		Max:            cloneUintPtr(r.max),
		UtilizationPct: util,
		LastUpdate:     r.lastUpdate,
	}
}

type pipelineComponentRecord struct {
	name         string
	drops        map[string]*pipelineCounterRecord
	errors       map[string]*pipelineCounterRecord
	controlPlane map[string]*pipelineCounterRecord
	fabric       map[string]*pipelineCounterRecord
	resources    map[string]*pipelineResourceRecord
	lastUpdate   time.Time
}

func (c *pipelineComponentRecord) hasData() bool {
	return len(c.drops) > 0 || len(c.errors) > 0 || len(c.controlPlane) > 0 || len(c.fabric) > 0 || len(c.resources) > 0
}

func (c *pipelineComponentRecord) dropRates() {
	for _, m := range []map[string]*pipelineCounterRecord{c.drops, c.errors, c.controlPlane, c.fabric} {
		for _, r := range m {
			r.dropRate()
		}
	}
}

func snapshotCounterMap(m map[string]*pipelineCounterRecord) []PipelineCounter {
	out := make([]PipelineCounter, 0, len(m))
	for _, r := range m {
		out = append(out, r.snapshot())
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Reason < out[j].Reason })
	return out
}

func (c *pipelineComponentRecord) snapshot() PipelineComponent {
	res := make([]PipelineResource, 0, len(c.resources))
	for _, r := range c.resources {
		res = append(res, r.snapshot())
	}
	sort.Slice(res, func(i, j int) bool { return res[i].Resource < res[j].Resource })
	return PipelineComponent{
		Component:    c.name,
		Drops:        snapshotCounterMap(c.drops),
		Errors:       snapshotCounterMap(c.errors),
		ControlPlane: snapshotCounterMap(c.controlPlane),
		Fabric:       snapshotCounterMap(c.fabric),
		Resources:    res,
		LastUpdate:   c.lastUpdate,
	}
}

type pipelineStore struct {
	store        *Store
	components   map[string]*pipelineComponentRecord
	pendingEvent bool
}

func (ps *pipelineStore) hasData() bool {
	return len(ps.components) > 0
}

func (ps *pipelineStore) sampleInterval(dev *device) time.Duration {
	if dev.PipelineInterval > 0 {
		return dev.PipelineInterval
	}
	return defaultPipelineSampleInterval
}

func (ps *pipelineStore) staleThreshold(dev *device) time.Duration {
	th := 3 * ps.sampleInterval(dev)
	if ps.store != nil && ps.store.opts.StaleAfter > th {
		th = ps.store.opts.StaleAfter
	}
	return th
}

func (ps *pipelineStore) maxGap(dev *device) time.Duration {
	mg := ps.staleThreshold(dev)
	if dev.CounterMaxGap > mg {
		mg = dev.CounterMaxGap
	}
	return mg
}

func (ps *pipelineStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	hadData := ps.hasData()
	interval := ps.sampleInterval(dev)
	maxGap := ps.maxGap(dev)
	cached := dev.CounterMaxGap > 0
	var touched, journalDirty bool
	var latestTS time.Time
	for _, o := range batch {
		t, jd := ps.applyObs(o, interval, maxGap, cached)
		if t {
			touched = true
			if o.RecvTS.After(latestTS) {
				latestTS = o.RecvTS
			}
		}
		if jd {
			journalDirty = true
		}
	}
	if !ctx.hasSink || (!touched && !journalDirty) {
		return
	}
	wantsFull := ps.store.wantsFullSnapshot(semantic.DomainPipeline)
	if !wantsFull && !journalDirty {
		return
	}
	dom := dev.domains[semantic.DomainPipeline]
	if dom != nil && dom.connected && !dom.synced {
		ps.pendingEvent = true
		return
	}
	snap := ps.snapshot(dev)
	if snap.HasData() || hadData {
		at := latestTS
		if snap.LastUpdate.After(at) {
			at = snap.LastUpdate
		}
		ctx.events = append(ctx.events, Event{Kind: PipelineUpdate, Device: dev.Name, At: at, Pipeline: &snap})
	}
}

func (ps *pipelineStore) getOrCreateComponent(name string, create bool) *pipelineComponentRecord {
	c := ps.components[name]
	if c != nil || !create {
		return c
	}
	if ps.components == nil {
		ps.components = map[string]*pipelineComponentRecord{}
	}
	c = &pipelineComponentRecord{name: name}
	ps.components[name] = c
	return c
}

func applyPipelineCounter(m *map[string]*pipelineCounterRecord, o semantic.Observation, interval, maxGap time.Duration, cached bool) (touched, valChanged bool) {
	if o.Delete {
		if *m == nil {
			return false, false
		}
		deleted := deleteMapKey(*m, o.NeighborKey)
		return deleted, deleted
	}
	if *m == nil {
		*m = map[string]*pipelineCounterRecord{}
	}
	r := (*m)[o.NeighborKey]
	if r == nil {
		r = &pipelineCounterRecord{reason: o.NeighborKey}
		(*m)[o.NeighborKey] = r
	}
	touched, valChanged = updateCounterRate(&r.count, &r.ratePerSec, &r.base, o, 1, interval, maxGap, cached)
	if touched && o.RecvTS.After(r.lastUpdate) {
		r.lastUpdate = o.RecvTS
	}
	return touched, valChanged
}

func (ps *pipelineStore) applyObs(o semantic.Observation, interval, maxGap time.Duration, cached bool) (touched, journalDirty bool) {
	if o.Delete && (o.Field == "" || o.Field == semantic.PipelineComponentEntity) {
		if o.Interface == "" {
			if !ps.hasData() {
				return false, false
			}
			for _, c := range ps.components {
				if len(c.errors) > 0 {
					journalDirty = true
					break
				}
			}
			ps.components = nil
			return true, journalDirty
		}
		c := ps.components[o.Interface]
		if c == nil {
			return false, false
		}
		hadErr := len(c.errors) > 0
		delete(ps.components, o.Interface)
		return true, hadErr
	}
	if o.Interface == "" || o.NeighborKey == "" {
		return false, false
	}
	c := ps.getOrCreateComponent(o.Interface, !o.Delete)
	if c == nil {
		return false, false
	}
	switch o.Field {
	case semantic.PipelineDropCounter:
		touched, _ = applyPipelineCounter(&c.drops, o, interval, maxGap, cached)
	case semantic.PipelineErrorCounter:
		touched, journalDirty = applyPipelineCounter(&c.errors, o, interval, maxGap, cached)
	case semantic.PipelineControlPlaneCounter:
		touched, _ = applyPipelineCounter(&c.controlPlane, o, interval, maxGap, cached)
	case semantic.PipelineFabricCounter:
		touched, _ = applyPipelineCounter(&c.fabric, o, interval, maxGap, cached)
	case semantic.PipelineResourceUsed, semantic.PipelineResourceMax, semantic.PipelineResourceUtilPct:
		touched = applyPipelineResource(c, o)
	default:
		return false, false
	}
	if touched {
		if o.RecvTS.After(c.lastUpdate) {
			c.lastUpdate = o.RecvTS
		}
		if !c.hasData() {
			delete(ps.components, o.Interface)
		}
	}
	return touched, journalDirty
}

func applyPipelineResource(c *pipelineComponentRecord, o semantic.Observation) bool {
	r := c.resources[o.NeighborKey]
	if r == nil {
		if o.Delete {
			return false
		}
		if c.resources == nil {
			c.resources = map[string]*pipelineResourceRecord{}
		}
		r = &pipelineResourceRecord{resource: o.NeighborKey}
		c.resources[o.NeighborKey] = r
	}
	var changed bool
	switch o.Field {
	case semantic.PipelineResourceUsed:
		changed, _ = setUintInPlace(&r.used, o)
	case semantic.PipelineResourceMax:
		changed, _ = setUintInPlace(&r.max, o)
	case semantic.PipelineResourceUtilPct:
		changed, _ = setFloatInPlace(&r.explicitUtilPct, o)
	}
	if changed {
		if o.RecvTS.After(r.lastUpdate) {
			r.lastUpdate = o.RecvTS
		}
		if r.used == nil && r.max == nil && r.explicitUtilPct == nil {
			delete(c.resources, o.NeighborKey)
		}
	}
	return changed
}

func (ps *pipelineStore) Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event {
	var removed, removedErr bool
	for name, c := range ps.components {
		if pruneBefore(c.drops, since, func(r *pipelineCounterRecord) time.Time { return r.lastUpdate }) {
			removed = true
		}
		if pruneBefore(c.errors, since, func(r *pipelineCounterRecord) time.Time { return r.lastUpdate }) {
			removed = true
			removedErr = true
		}
		if pruneBefore(c.controlPlane, since, func(r *pipelineCounterRecord) time.Time { return r.lastUpdate }) {
			removed = true
		}
		if pruneBefore(c.fabric, since, func(r *pipelineCounterRecord) time.Time { return r.lastUpdate }) {
			removed = true
		}
		if pruneBefore(c.resources, since, func(r *pipelineResourceRecord) time.Time { return r.lastUpdate }) {
			removed = true
		}
		if !c.hasData() {
			delete(ps.components, name)
			removed = true
		}
	}
	pending := ps.pendingEvent
	ps.pendingEvent = false
	if ctx == nil || !ctx.hasSink {
		return nil
	}
	wantsFull := ps.store.wantsFullSnapshot(semantic.DomainPipeline)
	if !pending && !removedErr && (!wantsFull || !removed) {
		return nil
	}
	snap := ps.snapshot(dev)
	return []Event{{Kind: PipelineUpdate, Device: dev.Name, At: now, Pipeline: &snap}}
}

func (ps *pipelineStore) Tick(dev *device, now time.Time) []Event {
	dom := dev.domains[semantic.DomainPipeline]
	// Empty-but-synced streams (e.g. EOS 4.28 with empty integrated-circuit) have
	// no data, and zero-suppressing platforms (Junos/EVO) can legitimately go
	// quiet while connected; measure silence from max(lastRecv, connectedAt) so a
	// post-outage reconnect does not immediately trip staleness before its first
	// post-sync sample arrives.
	if dom == nil || dom.state != Live || dom.lastRecv.IsZero() || !ps.hasData() || !dev.PerInterfaceStaleness {
		return nil
	}
	ref := dom.lastRecv
	if dom.connectedAt.After(ref) {
		ref = dom.connectedAt
	}
	if now.Sub(ref) > ps.staleThreshold(dev) {
		return ps.store.goStale(dev, semantic.DomainPipeline, now)
	}
	return nil
}

func (ps *pipelineStore) onStale(dev *device, now time.Time) []Event {
	for _, c := range ps.components {
		c.dropRates()
	}
	ps.pendingEvent = false
	if !ps.store.wantsFullSnapshot(semantic.DomainPipeline) || !ps.hasData() {
		return nil
	}
	snap := ps.snapshot(dev)
	return []Event{{Kind: PipelineUpdate, Device: dev.Name, At: now, Pipeline: &snap}}
}

func (ps *pipelineStore) snapshot(dev *device) DevicePipeline {
	st := Unknown
	if dom := dev.domains[semantic.DomainPipeline]; dom != nil {
		st = dom.state
	}
	out := DevicePipeline{
		Device:         dev.Name,
		Components:     make([]PipelineComponent, 0, len(ps.components)),
		TelemetryState: st,
	}
	var (
		totalDropRate  float64
		hasDropRate    bool
		totalErrorRate float64
		hasErrorRate   bool
		maxUtil        float64
		hasUtil        bool
	)
	for _, c := range ps.components {
		cs := c.snapshot()
		out.Components = append(out.Components, cs)
		if cs.LastUpdate.After(out.LastUpdate) {
			out.LastUpdate = cs.LastUpdate
		}
		var hasDetailDropRate bool
		for _, d := range cs.Drops {
			if d.RatePerSec != nil && !strings.HasSuffix(d.Reason, "_aggregate") {
				hasDetailDropRate = true
				break
			}
		}
		for _, d := range cs.Drops {
			if d.RatePerSec == nil {
				continue
			}
			// Avoid double-counting *_aggregate alongside its constituent detail reasons.
			if hasDetailDropRate && strings.HasSuffix(d.Reason, "_aggregate") {
				continue
			}
			totalDropRate += *d.RatePerSec
			hasDropRate = true
		}
		for _, e := range cs.Errors {
			if e.RatePerSec != nil {
				totalErrorRate += *e.RatePerSec
				hasErrorRate = true
			}
		}
		for _, r := range cs.Resources {
			if r.UtilizationPct != nil {
				if !hasUtil || *r.UtilizationPct > maxUtil {
					maxUtil = *r.UtilizationPct
					hasUtil = true
				}
			}
		}
	}
	sort.Slice(out.Components, func(i, j int) bool { return out.Components[i].Component < out.Components[j].Component })
	if hasDropRate {
		out.TotalDropRate = floatPtr(totalDropRate)
	}
	if hasErrorRate {
		out.TotalErrorRate = floatPtr(totalErrorRate)
	}
	if hasUtil {
		out.MaxResourceUtilizationPct = floatPtr(maxUtil)
	}
	return out
}

// HasData reports whether DevicePipeline holds any component telemetry.
func (p DevicePipeline) HasData() bool {
	return len(p.Components) > 0
}

// Pipeline returns a deep-copied snapshot of one device's pipeline telemetry.
// Returns false when the device does not exist or does not have DomainPipeline enabled.
func (s *Store) Pipeline(deviceName string) (DevicePipeline, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return DevicePipeline{}, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return DevicePipeline{}, false
	}
	ps := domainStoreOf[*pipelineStore](dev, semantic.DomainPipeline)
	if ps == nil {
		return DevicePipeline{}, false
	}
	return ps.snapshot(dev), true
}

// AllPipeline returns pipeline telemetry sorted by device name for every device
// that has DomainPipeline enabled and reported data.
func (s *Store) AllPipeline() []DevicePipeline {
	devs := s.sortedDevices()
	out := make([]DevicePipeline, 0, len(devs))
	for _, dev := range devs {
		dev.mu.RLock()
		if !dev.removed {
			if ps := domainStoreOf[*pipelineStore](dev, semantic.DomainPipeline); ps != nil && ps.hasData() {
				out = append(out, ps.snapshot(dev))
			}
		}
		dev.mu.RUnlock()
	}
	return out
}
