package state

import (
	"sort"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

// adjacencyRetention is how long a REMOVED adjacency stays listed.
const adjacencyRetention = 10 * time.Minute

type adjKey struct {
	iface string
	level int
	sysid string
}

type isisStore struct {
	store       *Store
	adjacencies retainedTable[adjKey, ISISAdjacency]
}

func isisVisible(a *ISISAdjacency) bool {
	return a.State != "" && a.State != string(Removed)
}

func (is *isisStore) Apply(dev *device, batch []semantic.Observation, ctx *applyCtx) {
	var touched map[*ISISAdjacency]string
	var order []*ISISAdjacency
	record := func(a *ISISAdjacency, change string) {
		if touched == nil {
			touched = map[*ISISAdjacency]string{}
		}
		// >= rather than LLDP's >: an adjacency that appears and is
		// deleted in one notification ends REMOVED, so it says disappeared.
		if prev, ok := touched[a]; !ok {
			touched[a] = change
			order = append(order, a)
		} else if rank(change) >= rank(prev) {
			touched[a] = change
		}
	}

	for _, o := range batch {
		sc := o.Scope()
		if o.Delete && o.Field == "" { // the keys present select; "" and 0 mean all
			is.adjacencies.DeleteWhere(func(k adjKey, _ *ISISAdjacency) bool {
				return (o.Interface == "" || k.iface == o.Interface) &&
					(sc.Level == 0 || k.level == sc.Level) &&
					(o.NeighborKey == "" || k.sysid == o.NeighborKey)
			}, o.RecvTS, isisVisible, func(a *ISISAdjacency) {
				a.State = string(Removed)
				a.LastUpdate = o.RecvTS
				record(a, "disappeared")
			})
			continue
		}
		k := adjKey{o.Interface, sc.Level, o.NeighborKey}
		var a *ISISAdjacency
		if o.Delete {
			a = is.adjacencies.Get(k)
			if a == nil {
				continue // leaf delete on an unknown adjacency
			}
		} else {
			a = is.adjacencies.GetOrRevive(k, func() ISISAdjacency {
				return ISISAdjacency{Device: dev.Name, Interface: o.Interface, Level: sc.Level, SystemID: o.NeighborKey}
			})
		}
		is.adjacencies.Touch(k, o.RecvTS)
		if o.RecvTS.After(a.LastUpdate) {
			a.LastUpdate = o.RecvTS
		}
		change := ""
		if o.Delete {
			o = semantic.Observation{Field: o.Field, Delete: true} // a leaf delete nulls the leaf
			// (adjacency-state never gets here: Normalize makes its delete an entity delete)
		}
		switch o.Field {
		case semantic.ISISAdjState:
			switch {
			case !isisVisible(a):
				change = "appeared"
				is.adjacencies.MarkPresent(k)
			case a.State != o.Str:
				change = "changed"
			}
			a.State = o.Str
		case semantic.ISISAdjType:
			a.Type = o.Str
		case semantic.ISISNeighborIPv4:
			a.NeighborIPv4 = optional(o.Str)
		case semantic.ISISNeighborIPv6:
			a.NeighborIPv6 = optional(o.Str)
		case semantic.ISISAreaAddresses:
			a.AreaAddresses = o.Strs
		case semantic.ISISUpTimestamp:
			a.UpSince = nil
			if o.Uint != 0 {
				t := time.Unix(0, int64(o.Uint))
				a.UpSince = &t
			}
		}
		record(a, change)
	}

	if !ctx.hasSink {
		return
	}
	for _, a := range order {
		if is.adjacencies.Get(adjKey{a.Interface, a.Level, a.SystemID}) != a || (touched[a] == "" && !isisVisible(a)) {
			continue // a hidden one deleted later in this batch, or still hidden or REMOVED
		}
		ctx.events = append(ctx.events, is.store.adjacencyEvent(dev, a, touched[a], a.LastUpdate, ctx.names))
	}
}

func (is *isisStore) Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event {
	var events []Event
	is.adjacencies.Reconcile(since, now, isisVisible, func(a *ISISAdjacency) {
		a.State = string(Removed)
		events = append(events, is.store.adjacencyEvent(dev, a, "disappeared", now, ctx.names))
	})
	return events
}

func (is *isisStore) Tick(_ *device, now time.Time) []Event {
	is.adjacencies.Purge(now, adjacencyRetention)
	return nil
}

// optional reads "" as unknown.
func optional(v string) *string {
	if v == "" {
		return nil
	}
	return &v
}

// adjacencyEvent snapshots a with the neighbour's hostname from names.
func (s *Store) adjacencyEvent(dev *device, a *ISISAdjacency, change string, at time.Time, names map[string]string) Event {
	snap := *a
	if dom := dev.domains[semantic.DomainISIS]; dom != nil {
		snap.TelemetryState = dom.state
	}
	snap.NeighborHostname = optional(names[a.SystemID])
	return Event{Kind: ISISUpdate, Device: dev.Name, At: at, Adjacency: &snap, Change: change}
}

func (s *Store) adjacenciesOf(dev *device, names map[string]string) []ISISAdjacency {
	is := domainStoreOf[*isisStore](dev, semantic.DomainISIS)
	if is == nil {
		return []ISISAdjacency{}
	}
	domState := Unknown
	if dom := dev.domains[semantic.DomainISIS]; dom != nil {
		domState = dom.state
	}
	out := make([]ISISAdjacency, 0, is.adjacencies.Len())
	is.adjacencies.Range(func(_ adjKey, a *ISISAdjacency) {
		if a.State == "" {
			return // leaves arrived, adjacency_state has not yet
		}
		snap := *a
		snap.TelemetryState = domState
		snap.NeighborHostname = optional(names[a.SystemID])
		out = append(out, snap)
	})
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Interface != b.Interface {
			return a.Interface < b.Interface
		}
		if a.Level != b.Level {
			return a.Level < b.Level
		}
		return a.SystemID < b.SystemID
	})
	return out
}

// Adjacencies lists a device's IS-IS adjacencies (listed and retained REMOVED),
// sorted by interface, level and system-id.
func (s *Store) Adjacencies(deviceName string) ([]ISISAdjacency, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, false
	}
	var names map[string]string
	if dev.stores[semantic.DomainISIS] != nil {
		names = s.hostnames()
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	return s.adjacenciesOf(dev, names), true
}

// AdjacenciesRaw lists a device's IS-IS adjacencies without resolving LSDB
// neighbor hostnames, for callers (such as Prometheus scrapes) that do not use
// NeighborHostname.
func (s *Store) AdjacenciesRaw(deviceName string) ([]ISISAdjacency, bool) {
	dev := s.getDevice(deviceName)
	if dev == nil {
		return nil, false
	}
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	if dev.removed {
		return nil, false
	}
	return s.adjacenciesOf(dev, nil), true
}

// AllAdjacencies lists adjacencies across devices, devices sorted by name.
func (s *Store) AllAdjacencies() []ISISAdjacency {
	devs := s.sortedDevices()
	hostnames := s.hostnames()
	var out []ISISAdjacency
	for _, dev := range devs {
		dev.mu.RLock()
		if !dev.removed {
			out = append(out, s.adjacenciesOf(dev, hostnames)...)
		}
		dev.mu.RUnlock()
	}
	return out
}
