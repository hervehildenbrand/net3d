package state

import (
	"sort"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/rate"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

const defaultQoSSampleInterval = 30 * time.Second

type qosKey struct {
	iface string
	key   string
}

const (
	qosHasTransmitPkts uint16 = 1 << iota
	qosHasTransmitOctets
	qosHasDroppedPkts
	qosHasDroppedOctets
	qosHasWREDDroppedPkts
	qosHasECNMarkedPkts
	qosHasMaxLenBytes
	qosHasAvgLenBytes
)

const (
	qosRateDroppedPps uint8 = 1 << iota
	qosRateDroppedBps
	qosRateWREDDroppedPps
	qosRateECNMarkedPps
)

type qosDropRates struct {
	droppedPktsBase   counterSlot
	droppedOctetsBase counterSlot
	wredDroppedBase   counterSlot
	ecnMarkedBase     counterSlot

	droppedPps     float64
	droppedBps     float64
	wredDroppedPps float64
	ecnMarkedPps   float64
	ratePresent    uint8
}

func (d *qosDropRates) empty() bool {
	return d.ratePresent == 0 &&
		d.droppedPktsBase.lastRecv.IsZero() &&
		d.droppedOctetsBase.lastRecv.IsZero() &&
		d.wredDroppedBase.lastRecv.IsZero() &&
		d.ecnMarkedBase.lastRecv.IsZero()
}

type qosQueueRecord struct {
	iface string
	queue string

	transmitPkts    uint64
	transmitOctets  uint64
	droppedPkts     uint64
	droppedOctets   uint64
	wredDroppedPkts uint64
	ecnMarkedPkts   uint64
	maxLenBytes     uint64
	avgLenBytes     uint64

	rates   *qosDropRates // lazily allocated only when any drop/WRED/ECN counter > 0
	present uint16

	lastUpdate time.Time
}

func (r *qosQueueRecord) hasData() bool {
	return r.present != 0
}

func (r *qosQueueRecord) hasActivity() bool {
	return r.droppedPkts > 0 || r.droppedOctets > 0 ||
		r.wredDroppedPkts > 0 || r.ecnMarkedPkts > 0 ||
		(r.rates != nil && r.rates.ratePresent&qosRateDroppedPps != 0 && r.rates.droppedPps > 0)
}

func (r *qosQueueRecord) dropRates() {
	r.rates = nil
}

func cloneUintIf(present, bit uint16, v uint64) *uint64 {
	if present&bit == 0 {
		return nil
	}
	return &v
}

func (r *qosQueueRecord) snapshot() QoSQueue {
	q := QoSQueue{
		Interface:       r.iface,
		Queue:           r.queue,
		TransmitPkts:    cloneUintIf(r.present, qosHasTransmitPkts, r.transmitPkts),
		TransmitOctets:  cloneUintIf(r.present, qosHasTransmitOctets, r.transmitOctets),
		DroppedPkts:     cloneUintIf(r.present, qosHasDroppedPkts, r.droppedPkts),
		DroppedOctets:   cloneUintIf(r.present, qosHasDroppedOctets, r.droppedOctets),
		WREDDroppedPkts: cloneUintIf(r.present, qosHasWREDDroppedPkts, r.wredDroppedPkts),
		ECNMarkedPkts:   cloneUintIf(r.present, qosHasECNMarkedPkts, r.ecnMarkedPkts),
		MaxLenBytes:     cloneUintIf(r.present, qosHasMaxLenBytes, r.maxLenBytes),
		AvgLenBytes:     cloneUintIf(r.present, qosHasAvgLenBytes, r.avgLenBytes),
		LastUpdate:      r.lastUpdate,
	}
	if dr := r.rates; dr != nil {
		if dr.ratePresent&qosRateDroppedPps != 0 {
			q.DroppedPps = floatPtr(dr.droppedPps)
		}
		if dr.ratePresent&qosRateDroppedBps != 0 {
			q.DroppedBps = floatPtr(dr.droppedBps)
		}
		if dr.ratePresent&qosRateWREDDroppedPps != 0 {
			q.WREDDroppedPps = floatPtr(dr.wredDroppedPps)
		}
		if dr.ratePresent&qosRateECNMarkedPps != 0 {
			q.ECNMarkedPps = floatPtr(dr.ecnMarkedPps)
		}
	}
	return q
}

func (r *qosQueueRecord) setUintField(bit uint16, dst *uint64, o semantic.Observation) bool {
	if o.Delete {
		if r.present&bit == 0 {
			return false
		}
		r.present &^= bit
		*dst = 0
		return true
	}
	r.present |= bit
	*dst = o.Uint
	return true
}

func (r *qosQueueRecord) updateDropCounter(
	valBit uint16, dstVal *uint64,
	rateBit uint8,
	slotFn func(*qosDropRates) *counterSlot,
	rateFn func(*qosDropRates) *float64,
	o semantic.Observation, scale float64, interval, maxGap time.Duration, cached bool,
) bool {
	if o.Delete {
		hadVal := r.present&valBit != 0
		hadRate := r.rates != nil && r.rates.ratePresent&rateBit != 0
		if !hadVal && !hadRate {
			return false
		}
		r.present &^= valBit
		*dstVal = 0
		if r.rates != nil {
			*slotFn(r.rates) = counterSlot{}
			*rateFn(r.rates) = 0
			r.rates.ratePresent &^= rateBit
			if r.rates.empty() {
				r.rates = nil
			}
		}
		return true
	}
	r.present |= valBit
	*dstVal = o.Uint
	if r.rates == nil {
		if o.Uint == 0 {
			return true
		}
		r.rates = &qosDropRates{}
	}
	ts := o.DeviceTS
	if ts.IsZero() || ts.UnixNano() <= 0 {
		ts = o.RecvTS
	}
	res, out := slotFn(r.rates).update(o.Uint, ts, o.RecvTS, interval, maxGap, cached)
	switch out {
	case rate.OK:
		*rateFn(r.rates) = res * scale
		r.rates.ratePresent |= rateBit
	case rate.Folded:
		// Preserve previous rate on cached duplicate timestamps.
	default:
		*rateFn(r.rates) = 0
		r.rates.ratePresent &^= rateBit
	}
	return true
}

func isDropQueueField(f semantic.Field) bool {
	switch f {
	case semantic.QoSQueueDroppedPkts, semantic.QoSQueueDroppedOctets,
		semantic.QoSQueueWREDDroppedPkts, semantic.QoSQueueECNMarkedPkts:
		return true
	default:
		return false
	}
}

type qosPFCRecord struct {
	iface    string
	priority string

	rxPausePkts      *uint64
	txPausePkts      *uint64
	watchdogDetected *uint64
	watchdogRestored *uint64

	rxPauseBase counterSlot
	txPauseBase counterSlot

	rxPausePps *float64
	txPausePps *float64

	lastUpdate time.Time
}

func (r *qosPFCRecord) hasData() bool {
	return r.rxPausePkts != nil || r.txPausePkts != nil ||
		r.watchdogDetected != nil || r.watchdogRestored != nil
}

func (r *qosPFCRecord) hasActivity() bool {
	return (r.rxPausePkts != nil && *r.rxPausePkts > 0) ||
		(r.txPausePkts != nil && *r.txPausePkts > 0) ||
		(r.rxPausePps != nil && *r.rxPausePps > 0) ||
		(r.txPausePps != nil && *r.txPausePps > 0) ||
		(r.watchdogDetected != nil && *r.watchdogDetected > 0) ||
		(r.watchdogRestored != nil && *r.watchdogRestored > 0)
}

func (r *qosPFCRecord) dropRates() {
	r.rxPauseBase = counterSlot{}
	r.txPauseBase = counterSlot{}
	r.rxPausePps = nil
	r.txPausePps = nil
}

func (r *qosPFCRecord) snapshot() QoSPFC {
	return QoSPFC{
		Interface:        r.iface,
		Priority:         r.priority,
		RxPausePkts:      cloneUintPtr(r.rxPausePkts),
		TxPausePkts:      cloneUintPtr(r.txPausePkts),
		RxPausePps:       cloneFloatPtr(r.rxPausePps),
		TxPausePps:       cloneFloatPtr(r.txPausePps),
		WatchdogDetected: cloneUintPtr(r.watchdogDetected),
		WatchdogRestored: cloneUintPtr(r.watchdogRestored),
		LastUpdate:       r.lastUpdate,
	}
}

type qosStore struct {
	store        *Store
	queues       map[qosKey]*qosQueueRecord
	pfc          map[qosKey]*qosPFCRecord
	dropsOnly    bool
	maxEntities  int
	pendingEvent bool
	pendingAt    time.Time
	lastEmit     time.Time
}

func (qs *qosStore) hasData() bool {
	return len(qs.queues) > 0 || len(qs.pfc) > 0
}

func (qs *qosStore) sampleInterval(dev *device) time.Duration {
	if dev.QoSInterval > 0 {
		return dev.QoSInterval
	}
	return defaultQoSSampleInterval
}

func (qs *qosStore) staleThreshold(dev *device) time.Duration {
	th := 3 * qs.sampleInterval(dev)
	if qs.store != nil && qs.store.opts.StaleAfter > th {
		th = qs.store.opts.StaleAfter
	}
	return th
}

func (qs *qosStore) maxGap(dev *device) time.Duration {
	mg := qs.staleThreshold(dev)
	if dev.CounterMaxGap > mg {
		mg = dev.CounterMaxGap
	}
	return mg
}

// setUintPtrInPlace mutates a private *uint64 slot under dev.mu.Lock() without
// heap-allocating on steady-state updates; returns true when nil -> value or value changed.
func setUintPtrInPlace(dst **uint64, v uint64) bool {
	if *dst == nil {
		x := v
		*dst = &x
		return true
	}
	changed := **dst != v
	**dst = v
	return changed
}

func setFloatPtrInPlace(dst **float64, v float64) bool {
	if *dst == nil {
		x := v
		*dst = &x
		return true
	}
	changed := **dst != v
	**dst = v
	return changed
}

func setBoolPtrInPlace(dst **bool, v bool) bool {
	if *dst == nil {
		x := v
		*dst = &x
		return true
	}
	changed := **dst != v
	**dst = v
	return changed
}

// setUintInPlace mutates a private *uint64 slot under dev.mu.Lock() without
// heap-allocating on steady-state counter updates.
func setUintInPlace(dst **uint64, o semantic.Observation) (touched, valChanged bool) {
	if o.Delete {
		if *dst == nil {
			return false, false
		}
		*dst = nil
		return true, true
	}
	return true, setUintPtrInPlace(dst, o.Uint)
}

func setFloatInPlace(dst **float64, o semantic.Observation) (touched, valChanged bool) {
	if o.Delete {
		if *dst == nil {
			return false, false
		}
		*dst = nil
		return true, true
	}
	return true, setFloatPtrInPlace(dst, o.Float)
}

func setBoolInPlace(dst **bool, o semantic.Observation) (touched, valChanged bool) {
	if o.Delete {
		if *dst == nil {
			return false, false
		}
		*dst = nil
		return true, true
	}
	return true, setBoolPtrInPlace(dst, o.Bool)
}

func updateCounterRate(dstVal **uint64, dstRate **float64, slot *counterSlot, o semantic.Observation, scale float64, interval, maxGap time.Duration, cached bool) (touched, valChanged bool) {
	if o.Delete {
		if *dstVal == nil && *dstRate == nil {
			return false, false
		}
		*dstVal = nil
		*dstRate = nil
		*slot = counterSlot{}
		return true, true
	}
	if *dstVal == nil {
		v := o.Uint
		*dstVal = &v
		valChanged = true
	} else {
		valChanged = **dstVal != o.Uint
		**dstVal = o.Uint
	}
	ts := o.DeviceTS
	if ts.IsZero() || ts.UnixNano() <= 0 {
		ts = o.RecvTS
	}
	r, out := slot.update(o.Uint, ts, o.RecvTS, interval, maxGap, cached)
	switch out {
	case rate.OK:
		v := r * scale
		if *dstRate == nil {
			*dstRate = &v
		} else {
			**dstRate = v
		}
	case rate.Folded:
		// Preserve previous rate on cached duplicate timestamps.
	default:
		*dstRate = nil
	}
	return true, valChanged
}

func (qs *qosStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	hadData := qs.hasData()
	interval := qs.sampleInterval(dev)
	maxGap := qs.maxGap(dev)
	cached := dev.CounterMaxGap > 0
	var touched, journalDirty bool
	var latestTS time.Time
	for _, o := range batch {
		t, jd := qs.applyObs(o, interval, maxGap, cached)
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
	wantsFull := qs.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainQoS)
	if !wantsFull && !journalDirty {
		return
	}
	dom := dev.domains[semantic.DomainQoS]
	// During a live stream's initial sync burst (up to ~900 separate queue
	// notifications per switch), coalesce into a single snapshot emitted on
	// StreamSynced/Reconcile instead of building O(N^2) snapshots per message.
	if dom != nil && dom.connected && !dom.synced {
		qs.pendingEvent = true
		if latestTS.After(qs.pendingAt) {
			qs.pendingAt = latestTS
		}
		return
	}
	// Post-sync bursts on a live stream also coalesce to at most one snapshot
	// per tick when a WS subscriber is active (journal-dirty PFC watchdog changes
	// still emit immediately).
	if dom != nil && dom.connected && dom.synced && !journalDirty && !qs.lastEmit.IsZero() && latestTS.Sub(qs.lastEmit) < time.Second {
		qs.pendingEvent = true
		if latestTS.After(qs.pendingAt) {
			qs.pendingAt = latestTS
		}
		return
	}
	snap := qs.snapshot(dev)
	if snap.HasData() || hadData {
		at := latestTS
		if snap.LastUpdate.After(at) {
			at = snap.LastUpdate
		}
		qs.lastEmit = at
		qs.pendingEvent = false
		ctx.events = append(ctx.events, Event{Kind: QoSUpdate, Device: dev.Name, At: at, QoS: &snap})
	}
}

func (qs *qosStore) applyObs(o semantic.Observation, interval, maxGap time.Duration, cached bool) (touched, journalDirty bool) {
	if o.Delete && (o.Field == "" || o.Field == semantic.QoSQueueEntity || o.Field == semantic.QoSPFCEntity) {
		return qs.applyEntityDelete(o)
	}
	if o.Interface == "" || o.NeighborKey == "" {
		return false, false
	}
	switch o.Field {
	case semantic.QoSQueueTransmitPkts, semantic.QoSQueueTransmitOctets,
		semantic.QoSQueueDroppedPkts, semantic.QoSQueueDroppedOctets,
		semantic.QoSQueueWREDDroppedPkts, semantic.QoSQueueECNMarkedPkts,
		semantic.QoSQueueMaxLenBytes, semantic.QoSQueueAvgLenBytes:
		return qs.applyQueueObs(o, interval, maxGap, cached), false
	case semantic.QoSPFCRxPausePkts, semantic.QoSPFCTxPausePkts,
		semantic.QoSPFCWatchdogDetected, semantic.QoSPFCWatchdogRestored:
		return qs.applyPFCObs(o, interval, maxGap, cached)
	default:
		return false, false
	}
}

func (qs *qosStore) applyEntityDelete(o semantic.Observation) (touched, journalDirty bool) {
	switch o.Field {
	case semantic.QoSQueueEntity:
		if o.Interface == "" || o.NeighborKey == "" {
			return false, false
		}
		return deleteMapKey(qs.queues, qosKey{iface: o.Interface, key: o.NeighborKey}), false
	case semantic.QoSPFCEntity:
		if o.Interface == "" || o.NeighborKey == "" {
			return false, false
		}
		k := qosKey{iface: o.Interface, key: o.NeighborKey}
		r := qs.pfc[k]
		if r == nil {
			return false, false
		}
		hadWD := r.watchdogDetected != nil
		delete(qs.pfc, k)
		return true, hadWD
	case "":
		if o.Interface == "" {
			if !qs.hasData() {
				return false, false
			}
			for _, r := range qs.pfc {
				if r.watchdogDetected != nil {
					journalDirty = true
					break
				}
			}
			qs.queues = nil
			qs.pfc = nil
			return true, journalDirty
		}
		var removed bool
		for k := range qs.queues {
			if k.iface == o.Interface {
				delete(qs.queues, k)
				removed = true
			}
		}
		for k, r := range qs.pfc {
			if k.iface == o.Interface {
				if r.watchdogDetected != nil {
					journalDirty = true
				}
				delete(qs.pfc, k)
				removed = true
			}
		}
		return removed, journalDirty
	default:
		return false, false
	}
}

func (qs *qosStore) applyQueueObs(o semantic.Observation, interval, maxGap time.Duration, cached bool) bool {
	k := qosKey{iface: o.Interface, key: o.NeighborKey}
	r := qs.queues[k]
	if r == nil {
		if o.Delete {
			return false
		}
		if qs.dropsOnly && (!isDropQueueField(o.Field) || o.Uint == 0) {
			return false
		}
		if !canInsertEntity(len(qs.queues)+len(qs.pfc), qs.maxEntities) {
			return false
		}
		if qs.queues == nil {
			qs.queues = map[qosKey]*qosQueueRecord{}
		}
		r = &qosQueueRecord{iface: o.Interface, queue: o.NeighborKey}
		qs.queues[k] = r
	}
	var changed bool
	switch o.Field {
	case semantic.QoSQueueTransmitPkts:
		changed = r.setUintField(qosHasTransmitPkts, &r.transmitPkts, o)
	case semantic.QoSQueueTransmitOctets:
		changed = r.setUintField(qosHasTransmitOctets, &r.transmitOctets, o)
	case semantic.QoSQueueDroppedPkts:
		changed = r.updateDropCounter(qosHasDroppedPkts, &r.droppedPkts, qosRateDroppedPps,
			func(d *qosDropRates) *counterSlot { return &d.droppedPktsBase },
			func(d *qosDropRates) *float64 { return &d.droppedPps },
			o, 1, interval, maxGap, cached)
	case semantic.QoSQueueDroppedOctets:
		changed = r.updateDropCounter(qosHasDroppedOctets, &r.droppedOctets, qosRateDroppedBps,
			func(d *qosDropRates) *counterSlot { return &d.droppedOctetsBase },
			func(d *qosDropRates) *float64 { return &d.droppedBps },
			o, 8, interval, maxGap, cached)
	case semantic.QoSQueueWREDDroppedPkts:
		changed = r.updateDropCounter(qosHasWREDDroppedPkts, &r.wredDroppedPkts, qosRateWREDDroppedPps,
			func(d *qosDropRates) *counterSlot { return &d.wredDroppedBase },
			func(d *qosDropRates) *float64 { return &d.wredDroppedPps },
			o, 1, interval, maxGap, cached)
	case semantic.QoSQueueECNMarkedPkts:
		changed = r.updateDropCounter(qosHasECNMarkedPkts, &r.ecnMarkedPkts, qosRateECNMarkedPps,
			func(d *qosDropRates) *counterSlot { return &d.ecnMarkedBase },
			func(d *qosDropRates) *float64 { return &d.ecnMarkedPps },
			o, 1, interval, maxGap, cached)
	case semantic.QoSQueueMaxLenBytes:
		changed = r.setUintField(qosHasMaxLenBytes, &r.maxLenBytes, o)
	case semantic.QoSQueueAvgLenBytes:
		changed = r.setUintField(qosHasAvgLenBytes, &r.avgLenBytes, o)
	}
	if changed {
		if o.Delete && !r.hasData() {
			delete(qs.queues, k)
		} else if o.RecvTS.After(r.lastUpdate) {
			r.lastUpdate = o.RecvTS
		}
	}
	return changed
}

func (qs *qosStore) applyPFCObs(o semantic.Observation, interval, maxGap time.Duration, cached bool) (touched, journalDirty bool) {
	k := qosKey{iface: o.Interface, key: o.NeighborKey}
	r := qs.pfc[k]
	if r == nil {
		if o.Delete {
			return false, false
		}
		if !canInsertEntity(len(qs.queues)+len(qs.pfc), qs.maxEntities) {
			return false, false
		}
		if qs.pfc == nil {
			qs.pfc = map[qosKey]*qosPFCRecord{}
		}
		r = &qosPFCRecord{iface: o.Interface, priority: o.NeighborKey}
		qs.pfc[k] = r
	}
	switch o.Field {
	case semantic.QoSPFCRxPausePkts:
		touched, _ = updateCounterRate(&r.rxPausePkts, &r.rxPausePps, &r.rxPauseBase, o, 1, interval, maxGap, cached)
	case semantic.QoSPFCTxPausePkts:
		touched, _ = updateCounterRate(&r.txPausePkts, &r.txPausePps, &r.txPauseBase, o, 1, interval, maxGap, cached)
	case semantic.QoSPFCWatchdogDetected:
		touched, journalDirty = setUintInPlace(&r.watchdogDetected, o)
	case semantic.QoSPFCWatchdogRestored:
		touched, _ = setUintInPlace(&r.watchdogRestored, o)
	}
	if touched {
		if o.Delete && !r.hasData() {
			delete(qs.pfc, k)
		} else if o.RecvTS.After(r.lastUpdate) {
			r.lastUpdate = o.RecvTS
		}
	}
	return touched, journalDirty
}

func (qs *qosStore) Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event {
	removedQ := pruneBefore(qs.queues, since, func(r *qosQueueRecord) time.Time { return r.lastUpdate })
	var removedP, removedWD bool
	for k, r := range qs.pfc {
		if r.lastUpdate.Before(since) {
			if r.watchdogDetected != nil {
				removedWD = true
			}
			delete(qs.pfc, k)
			removedP = true
		}
	}
	pending := qs.pendingEvent
	qs.pendingEvent = false
	qs.pendingAt = time.Time{}
	if ctx == nil || !ctx.hasSink {
		return nil
	}
	wantsFull := qs.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainQoS)
	if !pending && !removedWD && (!wantsFull || (!removedQ && !removedP)) {
		return nil
	}
	qs.lastEmit = now
	snap := qs.snapshot(dev)
	return []Event{{Kind: QoSUpdate, Device: dev.Name, At: now, QoS: &snap}}
}

func (qs *qosStore) Tick(dev *device, now time.Time) []Event {
	dom := dev.domains[semantic.DomainQoS]
	// Empty-but-synced streams (e.g. IOS-XR with no egress policy-maps) have no
	// data, and zero-suppressing platforms (Junos/EVO) can legitimately go quiet
	// while connected; measure silence from max(lastRecv, connectedAt) so a
	// post-outage reconnect does not immediately trip staleness before its first
	// post-sync sample arrives.
	if dom != nil && dom.state == Live && !dom.lastRecv.IsZero() && qs.hasData() && dev.PerInterfaceStaleness {
		ref := dom.lastRecv
		if dom.connectedAt.After(ref) {
			ref = dom.connectedAt
		}
		if now.Sub(ref) > qs.staleThreshold(dev) {
			return qs.store.goStale(dev, semantic.DomainQoS, now)
		}
	}
	if qs.pendingEvent && dom != nil && dom.synced {
		at := qs.pendingAt
		if at.IsZero() {
			at = now
		}
		qs.pendingEvent = false
		qs.pendingAt = time.Time{}
		if qs.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainQoS) {
			qs.lastEmit = now
			snap := qs.snapshot(dev)
			if snap.LastUpdate.After(at) {
				at = snap.LastUpdate
			}
			return []Event{{Kind: QoSUpdate, Device: dev.Name, At: at, QoS: &snap}}
		}
	}
	return nil
}

func (qs *qosStore) onStale(dev *device, now time.Time) []Event {
	for _, r := range qs.queues {
		r.dropRates()
	}
	for _, r := range qs.pfc {
		r.dropRates()
	}
	qs.pendingEvent = false
	qs.pendingAt = time.Time{}
	if !qs.store.wantsDeviceFullSnapshot(dev.Name, semantic.DomainQoS) || !qs.hasData() {
		return nil
	}
	snap := qs.snapshot(dev)
	return []Event{{Kind: QoSUpdate, Device: dev.Name, At: now, QoS: &snap}}
}

func (qs *qosStore) snapshot(dev *device) DeviceQoS {
	return qs.snapshotFiltered(dev, false)
}

func (qs *qosStore) snapshotFiltered(dev *device, dropsOnly bool) DeviceQoS {
	st := Unknown
	if dom := dev.domains[semantic.DomainQoS]; dom != nil {
		st = dom.state
	}
	qCap := len(qs.queues)
	pfcCap := len(qs.pfc)
	if dropsOnly {
		qCap = 0
		pfcCap = 0
	}
	out := DeviceQoS{
		Device:         dev.Name,
		Queues:         make([]QoSQueue, 0, qCap),
		PFC:            make([]QoSPFC, 0, pfcCap),
		QueuesTotal:    len(qs.queues),
		TelemetryState: st,
	}
	var (
		totalDroppedPkts uint64
		hasDroppedPkts   bool
		totalDroppedPps  float64
		hasDroppedPps    bool
		dropIfaces       map[string]struct{}
	)
	for _, r := range qs.queues {
		if r.lastUpdate.After(out.LastUpdate) {
			out.LastUpdate = r.lastUpdate
		}
		if r.present&qosHasDroppedPkts != 0 {
			totalDroppedPkts += r.droppedPkts
			hasDroppedPkts = true
		}
		if r.rates != nil && r.rates.ratePresent&qosRateDroppedPps != 0 {
			totalDroppedPps += r.rates.droppedPps
			hasDroppedPps = true
		}
		if r.droppedPkts > 0 || r.wredDroppedPkts > 0 {
			out.QueuesWithDrops++
			if dropIfaces == nil {
				dropIfaces = map[string]struct{}{}
			}
			dropIfaces[r.iface] = struct{}{}
		}
		if !dropsOnly || r.hasActivity() {
			out.Queues = append(out.Queues, r.snapshot())
		}
	}
	for _, r := range qs.pfc {
		if r.lastUpdate.After(out.LastUpdate) {
			out.LastUpdate = r.lastUpdate
		}
		if !dropsOnly || r.hasActivity() {
			out.PFC = append(out.PFC, r.snapshot())
		}
	}
	sort.Slice(out.Queues, func(i, j int) bool {
		if out.Queues[i].Interface != out.Queues[j].Interface {
			return out.Queues[i].Interface < out.Queues[j].Interface
		}
		return out.Queues[i].Queue < out.Queues[j].Queue
	})
	sort.Slice(out.PFC, func(i, j int) bool {
		if out.PFC[i].Interface != out.PFC[j].Interface {
			return out.PFC[i].Interface < out.PFC[j].Interface
		}
		return out.PFC[i].Priority < out.PFC[j].Priority
	})
	if hasDroppedPkts {
		out.TotalDroppedPkts = uintPtr(totalDroppedPkts)
	}
	if hasDroppedPps {
		out.TotalDroppedPps = floatPtr(totalDroppedPps)
	}
	out.InterfacesWithDrops = len(dropIfaces)
	return out
}

// HasData reports whether DeviceQoS holds any queue or PFC telemetry.
func (q DeviceQoS) HasData() bool {
	return len(q.Queues) > 0 || len(q.PFC) > 0 || q.QueuesTotal > 0
}

// QoS returns a deep-copied snapshot of one device's QoS telemetry. Returns false
// when the device does not exist or does not have DomainQoS enabled.
func (s *Store) QoS(deviceName string) (DeviceQoS, bool) {
	return s.QoSFiltered(deviceName, false)
}

// QoSFiltered returns a deep-copied snapshot of one device's QoS telemetry.
// When dropsOnly is true, Queues contains only queues with drops/WRED/ECN and
// PFC contains only entries with non-zero pause frames or watchdog counters,
// while device-level rollups (QueuesTotal, QueuesWithDrops, TotalDropped*) stay
// complete.
func (s *Store) QoSFiltered(deviceName string, dropsOnly bool) (DeviceQoS, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return DeviceQoS{}, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return DeviceQoS{}, false
	}
	qs := domainStoreOf[*qosStore](dev, semantic.DomainQoS)
	if qs == nil {
		return DeviceQoS{}, false
	}
	return qs.snapshotFiltered(dev, dropsOnly), true
}

// InterfaceQoS returns deep-copied queue and PFC slices for one interface on a
// device. Returns false when the device/domain is unavailable or the interface
// has no QoS telemetry.
func (s *Store) InterfaceQoS(deviceName, iface string) ([]QoSQueue, []QoSPFC, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, nil, false
	}
	qs := domainStoreOf[*qosStore](dev, semantic.DomainQoS)
	if qs == nil {
		return nil, nil, false
	}
	queues := make([]QoSQueue, 0)
	for _, r := range qs.queues {
		if r.iface == iface {
			queues = append(queues, r.snapshot())
		}
	}
	pfc := make([]QoSPFC, 0)
	for _, r := range qs.pfc {
		if r.iface == iface {
			pfc = append(pfc, r.snapshot())
		}
	}
	if len(queues) == 0 && len(pfc) == 0 {
		return nil, nil, false
	}
	sort.Slice(queues, func(i, j int) bool { return queues[i].Queue < queues[j].Queue })
	sort.Slice(pfc, func(i, j int) bool { return pfc[i].Priority < pfc[j].Priority })
	return queues, pfc, true
}

// AllQoS returns QoS telemetry sorted by device name for every device that has
// DomainQoS enabled and reported queue or PFC data.
func (s *Store) AllQoS() []DeviceQoS {
	return s.AllQoSFiltered(false)
}

// AllQoSFiltered returns QoS telemetry sorted by device name. When dropsOnly is
// true, each device's Queues slice includes only queues with non-zero drops,
// WRED drops, ECN marks, or active drop rates, while device-level rollups
// (QueuesTotal, QueuesWithDrops, TotalDroppedPkts, TotalDroppedPps, PFC) stay
// complete across every queue.
func (s *Store) AllQoSFiltered(dropsOnly bool) []DeviceQoS {
	devs := s.sortedDevices()
	out := make([]DeviceQoS, 0, len(devs))
	for _, dev := range devs {
		dev.mu.RLock()
		if !dev.removed {
			if qs := domainStoreOf[*qosStore](dev, semantic.DomainQoS); qs != nil && qs.hasData() {
				out = append(out, qs.snapshotFiltered(dev, dropsOnly))
			}
		}
		dev.mu.RUnlock()
	}
	return out
}
