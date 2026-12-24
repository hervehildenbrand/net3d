package state

import (
	"sort"
	"strings"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

const ospfRetention = 10 * time.Minute

type ospfKey struct {
	networkInstance string
	iface           string
	area            string
	routerID        string
}

func ospfNetworkInstance(ni string) string {
	if strings.EqualFold(ni, "default") {
		return ""
	}
	return ni
}

type ospfStore struct {
	store       *Store
	adjacencies retainedTable[ospfKey, OSPFAdjacency]
}

func ospfVisible(a *OSPFAdjacency) bool {
	return a.State != "" && a.State != string(Removed)
}

func cloneOSPFAdjacency(a OSPFAdjacency) OSPFAdjacency {
	cp := a
	cp.Priority = cloneUintPtr(a.Priority)
	cp.StateChanges = cloneUintPtr(a.StateChanges)
	cp.DeadTime = cloneUintPtr(a.DeadTime)
	cp.RetransmissionQueueLength = cloneUintPtr(a.RetransmissionQueueLength)
	cp.UpSince = cloneTimePtr(a.UpSince)
	return cp
}

func (os *ospfStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	var touched map[*OSPFAdjacency]string
	var order []*OSPFAdjacency
	record := func(a *OSPFAdjacency, change string) {
		if touched == nil {
			touched = map[*OSPFAdjacency]string{}
		}
		if prev, ok := touched[a]; !ok {
			touched[a] = change
			order = append(order, a)
		} else if rank(change) >= rank(prev) {
			touched[a] = change
		}
	}

	for _, o := range batch {
		sc := o.Scope()
		rawNI := sc.NetworkInstance
		ni := ospfNetworkInstance(rawNI)
		area := sc.Area
		if o.Delete && o.Field == "" {
			os.adjacencies.DeleteWhere(func(k ospfKey, _ *OSPFAdjacency) bool {
				return (rawNI == "" || k.networkInstance == ni) &&
					(o.Interface == "" || k.iface == o.Interface) &&
					(area == "" || k.area == area) &&
					(o.NeighborKey == "" || k.routerID == o.NeighborKey)
			}, o.RecvTS, ospfVisible, func(a *OSPFAdjacency) {
				a.State = string(Removed)
				a.LastUpdate = o.RecvTS
				record(a, "disappeared")
			})
			continue
		}
		if o.Field == semantic.OSPFUpSeconds {
			// Enriches the adjacencies OpenConfig reports. It neither creates one nor
			// Touches it, so a resync still removes one only the native list names.
			os.adjacencies.Range(func(k ospfKey, a *OSPFAdjacency) {
				if k.networkInstance == ni && k.iface == o.Interface && k.routerID == o.NeighborKey && ospfVisible(a) && setUpSince(a, o) {
					a.LastUpdate = o.RecvTS
					record(a, "")
				}
			})
			continue
		}
		if o.Interface == "" || area == "" || o.NeighborKey == "" {
			continue
		}
		k := ospfKey{networkInstance: ni, iface: o.Interface, area: area, routerID: o.NeighborKey}
		var a *OSPFAdjacency
		if o.Delete {
			a = os.adjacencies.Get(k)
			if a == nil {
				continue
			}
		} else {
			a = os.adjacencies.GetOrRevive(k, func() OSPFAdjacency {
				return OSPFAdjacency{
					Device: dev.Name, NetworkInstance: ni, Interface: o.Interface, Area: area, NeighborRouterID: o.NeighborKey,
				}
			})
		}
		os.adjacencies.Touch(k, o.RecvTS)
		if o.RecvTS.After(a.LastUpdate) {
			a.LastUpdate = o.RecvTS
		}
		change := ""
		if o.Delete {
			o = semantic.Observation{Field: o.Field, Delete: true}
		}
		switch o.Field {
		case semantic.OSPFAdjState:
			switch {
			case !ospfVisible(a):
				change = "appeared"
				os.adjacencies.MarkPresent(k)
			case a.State != o.Str:
				change = "changed"
			}
			a.State = o.Str
		case semantic.OSPFRemoteAddress:
			a.RemoteAddress = o.Str
		case semantic.OSPFDesignatedRouter:
			a.DesignatedRouter = o.Str
		case semantic.OSPFBackupDesignatedRouter:
			a.BackupDesignatedRouter = o.Str
		case semantic.OSPFRetransmissionQueueLength:
			setUintObs(&a.RetransmissionQueueLength, o)
		case semantic.OSPFPriority:
			if o.Delete {
				a.Priority = nil
			} else {
				a.Priority = uintPtr(o.Uint)
			}
		case semantic.OSPFStateChanges:
			if o.Delete {
				a.StateChanges = nil
			} else {
				a.StateChanges = uintPtr(o.Uint)
			}
		case semantic.OSPFDeadTime:
			if o.Delete {
				a.DeadTime = nil
			} else {
				a.DeadTime = uintPtr(o.Uint)
			}
		case semantic.OSPFLastEstablished:
			if o.Delete {
				a.UpSince = nil
			} else {
				a.UpSince = decodeEpochTime(o.Uint)
			}
		}
		record(a, change)
	}

	if !ctx.hasSink {
		return
	}
	for _, a := range order {
		if os.adjacencies.Get(ospfKey{a.NetworkInstance, a.Interface, a.Area, a.NeighborRouterID}) != a || (touched[a] == "" && !ospfVisible(a)) {
			continue
		}
		ctx.events = append(ctx.events, os.store.ospfEvent(dev, a, touched[a], a.LastUpdate))
	}
}

// setUpSince sets a's start time, on the device's clock, from an uptime in
// seconds and reports whether it changed. Consecutive samples of one adjacency
// differ by rounding, so a value within 2 s of the held one is the same.
func setUpSince(a *OSPFAdjacency, o semantic.Observation) bool {
	var t *time.Time
	if now := o.DeviceTS.Unix(); !o.Delete && o.Uint > 0 && now > 0 && o.Uint < uint64(now) {
		t = decodeEpochTime(uint64(now) - o.Uint)
	}
	if t == nil && a.UpSince == nil || t != nil && a.UpSince != nil && t.Sub(*a.UpSince).Abs() <= 2*time.Second {
		return false
	}
	a.UpSince = t
	return true
}

func (s *Store) ospfEvent(dev *device, a *OSPFAdjacency, change string, at time.Time) Event {
	snap := cloneOSPFAdjacency(*a)
	if dom := dev.domains[semantic.DomainOSPF]; dom != nil {
		snap.TelemetryState = dom.state
	}
	return Event{Kind: OSPFUpdate, Device: dev.Name, At: at, OSPFAdjacency: &snap, Change: change}
}

func (os *ospfStore) Reconcile(dev *device, since, now time.Time, _ *applyCtx) []Event {
	var events []Event
	os.adjacencies.Reconcile(since, now, ospfVisible, func(a *OSPFAdjacency) {
		a.State = string(Removed)
		events = append(events, os.store.ospfEvent(dev, a, "disappeared", now))
	})
	return events
}

func (os *ospfStore) Tick(_ *device, now time.Time) []Event {
	os.adjacencies.Purge(now, ospfRetention)
	return nil
}

func (s *Store) ospfAdjacenciesOf(dev *device) []OSPFAdjacency {
	os := domainStoreOf[*ospfStore](dev, semantic.DomainOSPF)
	if os == nil {
		return []OSPFAdjacency{}
	}
	domState := Unknown
	if dom := dev.domains[semantic.DomainOSPF]; dom != nil {
		domState = dom.state
	}
	out := make([]OSPFAdjacency, 0, os.adjacencies.Len())
	os.adjacencies.Range(func(_ ospfKey, a *OSPFAdjacency) {
		if a.State == "" {
			return
		}
		snap := cloneOSPFAdjacency(*a)
		snap.TelemetryState = domState
		out = append(out, snap)
	})
	sort.Slice(out, func(i, j int) bool {
		if out[i].NetworkInstance != out[j].NetworkInstance {
			return out[i].NetworkInstance < out[j].NetworkInstance
		}
		if out[i].Interface != out[j].Interface {
			return out[i].Interface < out[j].Interface
		}
		if out[i].Area != out[j].Area {
			return out[i].Area < out[j].Area
		}
		return out[i].NeighborRouterID < out[j].NeighborRouterID
	})
	return out
}

// OSPFAdjacencies lists a device's OSPF neighbor adjacencies (visible and retained REMOVED).
func (s *Store) OSPFAdjacencies(deviceName string) ([]OSPFAdjacency, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	return s.ospfAdjacenciesOf(dev), true
}

// AllOSPFAdjacencies lists OSPF adjacencies across all devices, devices sorted by name.
func (s *Store) AllOSPFAdjacencies() []OSPFAdjacency {
	var out []OSPFAdjacency
	for _, dev := range s.sortedDevices() {
		dev.mu.RLock()
		if !dev.removed {
			out = append(out, s.ospfAdjacenciesOf(dev)...)
		}
		dev.mu.RUnlock()
	}
	return out
}
