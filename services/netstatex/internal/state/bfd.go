package state

import (
	"slices"
	"sort"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

const bfdRetention = 10 * time.Minute

type bfdKey struct {
	iface string
	disc  string
}

type bfdIfaceTimers struct {
	desiredMinTx  *uint64
	detectionMult *uint64
	lastUpdate    time.Time
}

type bfdStore struct {
	store       *Store
	sessions    retainedTable[bfdKey, BFDSession]
	ifaceTimers map[string]bfdIfaceTimers
}

func bfdVisible(b *BFDSession) bool {
	return b.SessionState != "" && b.SessionState != string(Removed)
}

func cloneBFDSession(b BFDSession) BFDSession {
	cp := b
	cp.FailureTransitions = cloneUintPtr(b.FailureTransitions)
	cp.LastFailureTime = cloneTimePtr(b.LastFailureTime)
	cp.RemoteMinRxInterval = cloneUintPtr(b.RemoteMinRxInterval)
	cp.DesiredMinTxInterval = cloneUintPtr(b.DesiredMinTxInterval)
	cp.DetectionMultiplier = cloneUintPtr(b.DetectionMultiplier)
	if b.SubscribedProtocols != nil {
		cp.SubscribedProtocols = slices.Clone(b.SubscribedProtocols)
	}
	return cp
}

func swapUintPtr(dst **uint64, v *uint64) bool {
	if *dst == nil && v == nil {
		return false
	}
	if *dst != nil && v != nil && **dst == *v {
		return false
	}
	*dst = cloneUintPtr(v)
	return true
}

func (bs *bfdStore) applyInterfaceTimer(o semantic.Observation, record func(*BFDSession, string)) bool {
	if o.Field != semantic.BFDDesiredMinTxInterval && o.Field != semantic.BFDDetectionMultiplier {
		return false
	}
	if bs.ifaceTimers == nil {
		bs.ifaceTimers = map[string]bfdIfaceTimers{}
	}
	t := bs.ifaceTimers[o.Interface]
	if o.RecvTS.After(t.lastUpdate) {
		t.lastUpdate = o.RecvTS
	}
	if o.Field == semantic.BFDDesiredMinTxInterval {
		setUintObs(&t.desiredMinTx, o)
	} else {
		setUintObs(&t.detectionMult, o)
	}
	if t.desiredMinTx == nil && t.detectionMult == nil {
		delete(bs.ifaceTimers, o.Interface)
	} else {
		bs.ifaceTimers[o.Interface] = t
	}
	bs.sessions.Range(func(k bfdKey, b *BFDSession) {
		if k.iface != o.Interface || b.SessionState == string(Removed) {
			return
		}
		var changed bool
		if o.Field == semantic.BFDDesiredMinTxInterval {
			changed = swapUintPtr(&b.DesiredMinTxInterval, t.desiredMinTx)
		} else {
			changed = swapUintPtr(&b.DetectionMultiplier, t.detectionMult)
		}
		if o.RecvTS.After(b.LastUpdate) {
			b.LastUpdate = o.RecvTS
		}
		if changed && bfdVisible(b) && record != nil {
			record(b, "")
		}
	})
	return true
}

func (bs *bfdStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	var touched map[*BFDSession]string
	var order []*BFDSession
	record := func(b *BFDSession, change string) {
		if !ctx.hasSink {
			return
		}
		if touched == nil {
			touched = map[*BFDSession]string{}
		}
		if prev, ok := touched[b]; !ok {
			touched[b] = change
			order = append(order, b)
		} else if rank(change) >= rank(prev) {
			touched[b] = change
		}
	}

	// Sessions that appeared or learned an address: each may replace an older one.
	var fresh []bfdKey

	for _, o := range batch {
		if o.Delete && o.Field == "" {
			if o.NeighborKey == "" {
				if o.Interface == "" {
					clear(bs.ifaceTimers)
				} else {
					delete(bs.ifaceTimers, o.Interface)
				}
			}
			bs.sessions.DeleteWhere(func(k bfdKey, _ *BFDSession) bool {
				return (o.Interface == "" || k.iface == o.Interface) &&
					(o.NeighborKey == "" || k.disc == o.NeighborKey)
			}, o.RecvTS, bfdVisible, func(b *BFDSession) {
				b.SessionState = string(Removed)
				b.LastUpdate = o.RecvTS
				record(b, "disappeared")
			})
			continue
		}
		if o.Interface == "" {
			continue
		}
		if o.NeighborKey == "" {
			bs.applyInterfaceTimer(o, record)
			continue
		}
		k := bfdKey{iface: o.Interface, disc: o.NeighborKey}
		var b *BFDSession
		if o.Delete {
			b = bs.sessions.Get(k)
			if b == nil {
				continue
			}
		} else {
			b = bs.sessions.GetOrRevive(k, func() BFDSession {
				t := bs.ifaceTimers[o.Interface]
				return BFDSession{
					Device:               dev.Name,
					Interface:            o.Interface,
					LocalDiscriminator:   o.NeighborKey,
					DesiredMinTxInterval: cloneUintPtr(t.desiredMinTx),
					DetectionMultiplier:  cloneUintPtr(t.detectionMult),
				}
			})
		}
		bs.sessions.Touch(k, o.RecvTS)
		if o.RecvTS.After(b.LastUpdate) {
			b.LastUpdate = o.RecvTS
		}
		change := ""
		if o.Delete {
			o = semantic.Observation{Field: o.Field, Delete: true}
		}
		switch o.Field {
		case semantic.BFDSessionState:
			switch {
			case !bfdVisible(b):
				change = "appeared"
				bs.sessions.MarkPresent(k)
				fresh = append(fresh, k)
			case b.SessionState != o.Str:
				change = "changed"
			}
			b.SessionState = o.Str
		case semantic.BFDRemoteSessionState:
			b.RemoteSessionState = o.Str
		case semantic.BFDLocalDiag:
			b.LocalDiagnosticCode = o.Str
		case semantic.BFDRemoteDiag:
			b.RemoteDiagnosticCode = o.Str
		case semantic.BFDLocalAddress:
			if b.LocalAddress != o.Str {
				fresh = append(fresh, k)
			}
			b.LocalAddress = o.Str
		case semantic.BFDRemoteAddress:
			if b.RemoteAddress != o.Str {
				fresh = append(fresh, k)
			}
			b.RemoteAddress = o.Str
		case semantic.BFDSubscribedProtocols:
			b.SubscribedProtocols = slices.Clone(o.Strs)
		case semantic.BFDFailureTransitions:
			if o.Delete {
				b.FailureTransitions = nil
			} else {
				if bfdVisible(b) && b.FailureTransitions != nil && o.Uint > *b.FailureTransitions {
					change = "changed"
				}
				b.FailureTransitions = uintPtr(o.Uint)
			}
		case semantic.BFDLastFailureTime:
			setEpochObs(&b.LastFailureTime, o)
		case semantic.BFDRemoteMinRxInterval:
			setUintObs(&b.RemoteMinRxInterval, o)
		case semantic.BFDDesiredMinTxInterval:
			setUintObs(&b.DesiredMinTxInterval, o)
		case semantic.BFDDetectionMultiplier:
			setUintObs(&b.DetectionMultiplier, o)
		}
		record(b, change)
	}

	// IOS-XR replaces a failed session with one under another discriminator and
	// never deletes the old peer, so the newest session between two addresses
	// removes the others. Last first: within a batch the later one is current.
	for _, k := range slices.Backward(fresh) {
		b := bs.sessions.Get(k)
		if b == nil || !bfdVisible(b) || b.LocalAddress == "" || b.RemoteAddress == "" {
			continue
		}
		bs.sessions.DeleteWhere(func(ok bfdKey, old *BFDSession) bool {
			return ok != k && ok.iface == k.iface && bfdVisible(old) &&
				old.LocalAddress == b.LocalAddress && old.RemoteAddress == b.RemoteAddress
		}, b.LastUpdate, bfdVisible, func(old *BFDSession) {
			old.SessionState = string(Removed)
			old.LastUpdate = b.LastUpdate
			record(old, "disappeared")
		})
	}

	if !ctx.hasSink {
		return
	}
	for _, b := range order {
		if bs.sessions.Get(bfdKey{b.Interface, b.LocalDiscriminator}) != b || (touched[b] == "" && !bfdVisible(b)) {
			continue
		}
		ctx.events = append(ctx.events, bs.store.bfdEvent(dev, b, touched[b], b.LastUpdate))
	}
}

func (s *Store) bfdEvent(dev *device, b *BFDSession, change string, at time.Time) Event {
	snap := cloneBFDSession(*b)
	if dom := dev.domains[semantic.DomainBFD]; dom != nil {
		snap.TelemetryState = dom.state
	}
	return Event{Kind: BFDUpdate, Device: dev.Name, At: at, BFDSession: &snap, Change: change}
}

func (bs *bfdStore) Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event {
	var events []Event
	for iface, t := range bs.ifaceTimers {
		if t.lastUpdate.Before(since) {
			delete(bs.ifaceTimers, iface)
		}
	}
	bs.sessions.Reconcile(since, now, bfdVisible, func(b *BFDSession) {
		b.SessionState = string(Removed)
		if ctx != nil && ctx.hasSink {
			events = append(events, bs.store.bfdEvent(dev, b, "disappeared", now))
		}
	})
	return events
}

func (bs *bfdStore) Tick(_ *device, now time.Time) []Event {
	bs.sessions.Purge(now, bfdRetention)
	return nil
}

func (s *Store) bfdSessionsOf(dev *device) []BFDSession {
	bs := domainStoreOf[*bfdStore](dev, semantic.DomainBFD)
	if bs == nil {
		return []BFDSession{}
	}
	domState := Unknown
	if dom := dev.domains[semantic.DomainBFD]; dom != nil {
		domState = dom.state
	}
	out := make([]BFDSession, 0, bs.sessions.Len())
	bs.sessions.Range(func(_ bfdKey, b *BFDSession) {
		if b.SessionState == "" {
			return
		}
		snap := cloneBFDSession(*b)
		snap.TelemetryState = domState
		out = append(out, snap)
	})
	sort.Slice(out, func(i, j int) bool {
		if out[i].Interface != out[j].Interface {
			return out[i].Interface < out[j].Interface
		}
		return out[i].LocalDiscriminator < out[j].LocalDiscriminator
	})
	return out
}

// BFDSessions lists a device's BFD peer sessions (visible and retained REMOVED).
func (s *Store) BFDSessions(deviceName string) ([]BFDSession, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	return s.bfdSessionsOf(dev), true
}

// AllBFDSessions lists BFD sessions across all devices, devices sorted by name.
func (s *Store) AllBFDSessions() []BFDSession {
	var out []BFDSession
	for _, dev := range s.sortedDevices() {
		dev.mu.RLock()
		if !dev.removed {
			out = append(out, s.bfdSessionsOf(dev)...)
		}
		dev.mu.RUnlock()
	}
	return out
}
