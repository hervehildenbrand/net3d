package state

import (
	"time"

	"github.com/hervehildenbrand/netstatex/internal/rate"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

const (
	idxRxOctets = iota
	idxTxOctets
	idxRxPkts
	idxTxPkts
	idxRxErrors
	idxTxErrors
	idxRxDiscards
	idxTxDiscards
	idxRxFCSErrors
	idxRxUnicastPkts
	idxTxUnicastPkts
	idxRxMulticastPkts
	idxTxMulticastPkts
	idxRxBroadcastPkts
	idxTxBroadcastPkts
	idxRxPausePkts
	idxTxPausePkts
	numCounterSlots
)

// counterIndex maps the 17 cumulative interface rate counters to compact slot
// indices 0..16. Non-counter fields return (0, false).
func counterIndex(f semantic.Field) (int, bool) {
	switch f {
	case semantic.RxOctets:
		return idxRxOctets, true
	case semantic.TxOctets:
		return idxTxOctets, true
	case semantic.RxPkts:
		return idxRxPkts, true
	case semantic.TxPkts:
		return idxTxPkts, true
	case semantic.RxErrors:
		return idxRxErrors, true
	case semantic.TxErrors:
		return idxTxErrors, true
	case semantic.RxDiscards:
		return idxRxDiscards, true
	case semantic.TxDiscards:
		return idxTxDiscards, true
	case semantic.RxFCSErrors:
		return idxRxFCSErrors, true
	case semantic.RxUnicastPkts:
		return idxRxUnicastPkts, true
	case semantic.TxUnicastPkts:
		return idxTxUnicastPkts, true
	case semantic.RxMulticastPkts:
		return idxRxMulticastPkts, true
	case semantic.TxMulticastPkts:
		return idxTxMulticastPkts, true
	case semantic.RxBroadcastPkts:
		return idxRxBroadcastPkts, true
	case semantic.TxBroadcastPkts:
		return idxTxBroadcastPkts, true
	case semantic.RxPausePkts:
		return idxRxPausePkts, true
	case semantic.TxPausePkts:
		return idxTxPausePkts, true
	default:
		return 0, false
	}
}

// counterSlot holds the baseline and last collector receive time for one
// cumulative interface counter (64 bytes, one cache line).
type counterSlot struct {
	rate.Baseline
	lastRecv time.Time
}

// counterTable stores compact per-counter tracking for one interface. It is
// allocated lazily on the first counter observation and cleared back to nil
// when active reaches 0, so counterless interfaces pay only one pointer (8 B).
type counterTable struct {
	slots  [numCounterSlots]counterSlot
	active uint32
}

// hasAny reports whether the interface currently tracks at least one counter.
func (c *counterTable) hasAny() bool {
	return c != nil && c.active != 0
}

// dropAll clears every counter baseline and collector receive time while
// keeping active intact so the store still knows this interface carries counters.
func (c *counterTable) dropAll() {
	if c == nil {
		return
	}
	c.slots = [numCounterSlots]counterSlot{}
}

// clear removes one counter slot's baseline, receive time, and active bit.
func (c *counterTable) clear(idx int) {
	if c == nil {
		return
	}
	c.slots[idx] = counterSlot{}
	c.active &^= 1 << idx
}

// update feeds one sample into a counter slot, adding the collector-time
// maxGap check on lastRecv before delegating rate math to rate.Baseline.Update.
func (c *counterSlot) update(v uint64, devTS, recvTS time.Time, interval, maxGap time.Duration, cached bool) (float64, rate.Outcome) {
	// A held baseline bridges device time; only collector time can show that
	// this counter itself stopped arriving.
	if !c.lastRecv.IsZero() && !recvTS.IsZero() && recvTS.Sub(c.lastRecv) > maxGap {
		c.Drop()
	}
	if !recvTS.IsZero() {
		c.lastRecv = recvTS
	}
	return c.Update(v, devTS, interval, maxGap, cached)
}

// counterSample pairs an immutable raw counter and its derived rate in one
// 16-byte allocation on the steady-state rate.OK path so InterfaceState keeps
// immutable pointers for race-free snapshots at half the allocation count.
type counterSample struct {
	raw  uint64
	rate float64
}

func (i *intf) applyCounter(idx int, v uint64, devTS, recvTS time.Time, interval, maxGap time.Duration, cached bool) {
	if i.counters == nil {
		i.counters = &counterTable{}
	}
	i.counters.active |= 1 << idx
	r, out := i.counters.slots[idx].update(v, devTS, recvTS, interval, maxGap, cached)
	switch out {
	case rate.OK:
		if idx == idxRxOctets || idx == idxTxOctets {
			r *= 8
		}
		pair := &counterSample{raw: v, rate: r}
		i.setCounter(idx, &pair.raw)
		i.setRate(idx, &pair.rate)
	case rate.Folded:
		raw := v
		i.setCounter(idx, &raw)
	default:
		raw := v
		i.setCounter(idx, &raw)
		i.setRate(idx, nil)
	}
}

func (i *intf) clearCounter(idx int) {
	i.setCounter(idx, nil)
	i.setRate(idx, nil)
	if i.counters != nil {
		i.counters.clear(idx)
		if !i.counters.hasAny() {
			i.counters = nil
		}
	}
}

func (i *intf) setCounter(idx int, p *uint64) {
	switch idx {
	case idxRxOctets:
		i.RxOctets = p
	case idxTxOctets:
		i.TxOctets = p
	case idxRxPkts:
		i.RxPkts = p
	case idxTxPkts:
		i.TxPkts = p
	case idxRxErrors:
		i.RxErrors = p
	case idxTxErrors:
		i.TxErrors = p
	case idxRxDiscards:
		i.RxDiscards = p
	case idxTxDiscards:
		i.TxDiscards = p
	case idxRxFCSErrors:
		i.RxFCSErrors = p
	case idxRxUnicastPkts:
		i.RxUnicastPkts = p
	case idxTxUnicastPkts:
		i.TxUnicastPkts = p
	case idxRxMulticastPkts:
		i.RxMulticastPkts = p
	case idxTxMulticastPkts:
		i.TxMulticastPkts = p
	case idxRxBroadcastPkts:
		i.RxBroadcastPkts = p
	case idxTxBroadcastPkts:
		i.TxBroadcastPkts = p
	case idxRxPausePkts:
		i.RxPausePkts = p
	case idxTxPausePkts:
		i.TxPausePkts = p
	}
}

func (i *intf) setRate(idx int, p *float64) {
	switch idx {
	case idxRxOctets:
		i.RxBps = p
	case idxTxOctets:
		i.TxBps = p
	case idxRxPkts:
		i.RxPps = p
	case idxTxPkts:
		i.TxPps = p
	case idxRxErrors:
		i.RxErrorsRate = p
	case idxTxErrors:
		i.TxErrorsRate = p
	case idxRxDiscards:
		i.RxDiscardsRate = p
	case idxTxDiscards:
		i.TxDiscardsRate = p
	case idxRxFCSErrors:
		i.RxFCSErrorsRate = p
	case idxRxUnicastPkts:
		i.RxUnicastPps = p
	case idxTxUnicastPkts:
		i.TxUnicastPps = p
	case idxRxMulticastPkts:
		i.RxMulticastPps = p
	case idxTxMulticastPkts:
		i.TxMulticastPps = p
	case idxRxBroadcastPkts:
		i.RxBroadcastPps = p
	case idxTxBroadcastPkts:
		i.TxBroadcastPps = p
	case idxRxPausePkts:
		i.RxPausePps = p
	case idxTxPausePkts:
		i.TxPausePps = p
	}
}

// dropRates forgets every counter baseline and nulls the derived rates.
func (i *intf) dropRates() {
	if i.counters == nil {
		return
	}
	i.counters.dropAll()
	i.RxBps, i.TxBps = nil, nil
	i.RxPps, i.TxPps = nil, nil
	i.RxErrorsRate, i.TxErrorsRate = nil, nil
	i.RxDiscardsRate, i.TxDiscardsRate = nil, nil
	i.RxFCSErrorsRate = nil
	i.RxUnicastPps, i.TxUnicastPps = nil, nil
	i.RxMulticastPps, i.TxMulticastPps = nil, nil
	i.RxBroadcastPps, i.TxBroadcastPps = nil, nil
	i.RxPausePps, i.TxPausePps = nil, nil
}
