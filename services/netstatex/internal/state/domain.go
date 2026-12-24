package state

import (
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

// DomainStore owns per-device state for a single semantic domain.
// Factories are invoked only for domains enabled on a device so disabled
// domains stay nil with zero map allocations.
type DomainStore interface {
	Apply(dev *device, batch []semantic.Observation, ctx *applyCtx)
	Reconcile(dev *device, since, now time.Time, ctx *applyCtx) []Event
	Tick(dev *device, now time.Time) []Event
}

// staleResetter is optionally implemented by domain stores that derive rates
// from cumulative counters and must drop baselines and null rates on STALE.
type staleResetter interface {
	onStale(dev *device, now time.Time) []Event
}

// tickScheduler is optionally implemented by domain stores whose Tick work
// does not need to run on every Store.Tick sweep. Returning 0 ticks every sweep.
type tickScheduler interface {
	TickInterval(dev *device) time.Duration
}

// applyCtx carries batch-scoped context shared across DomainStore.Apply and
// DomainStore.Reconcile calls.
type applyCtx struct {
	hasSink      bool
	names        map[string]string // LSDB hostnames snapshot for IS-IS
	events       []Event
	touchedFacts bool
	factsAt      time.Time
}

func (c *applyCtx) markFacts(ts time.Time) {
	if !c.touchedFacts || ts.After(c.factsAt) {
		c.factsAt = ts
	}
	c.touchedFacts = true
}

// domainFactory constructs the DomainStore for each canonical semantic domain.
// AddDevice invokes only factories present in the device's configured Domains.
var domainFactory = map[semantic.Domain]func(*Store, *device) DomainStore{
	semantic.DomainInterface: func(s *Store, dev *device) DomainStore {
		is := &interfaceStore{store: s}
		dev.ifaces = is
		return is
	},
	semantic.DomainLLDP:   func(s *Store, _ *device) DomainStore { return &lldpStore{store: s} },
	semantic.DomainOptics: func(s *Store, _ *device) DomainStore { return &opticsStore{store: s} },
	semantic.DomainISIS:   func(s *Store, _ *device) DomainStore { return &isisStore{store: s} },
	semantic.DomainLSDB:   func(s *Store, _ *device) DomainStore { return &lsdbSource{store: s} },
	semantic.DomainBGP:    func(*Store, *device) DomainStore { return &bgpStore{} },
	semantic.DomainSystem: func(*Store, *device) DomainStore { return systemStoreSingleton },
	semantic.DomainHardware: func(s *Store, dev *device) DomainStore {
		return &hardwareStore{store: s, storeAll: dev.StoreAllComponents, maxEntities: dev.maxEntities(semantic.DomainHardware)}
	},
	semantic.DomainBFD:       func(s *Store, _ *device) DomainStore { return &bfdStore{store: s} },
	semantic.DomainOSPF:      func(s *Store, _ *device) DomainStore { return &ospfStore{store: s} },
	semantic.DomainAlarms:    func(s *Store, _ *device) DomainStore { return &alarmsStore{store: s} },
	semantic.DomainResources: func(s *Store, _ *device) DomainStore { return &resourcesStore{store: s} },
	semantic.DomainNTP:       func(s *Store, _ *device) DomainStore { return &ntpStore{store: s} },
	semantic.DomainQoS: func(s *Store, dev *device) DomainStore {
		return &qosStore{store: s, dropsOnly: dev.DropsOnlyStore, maxEntities: dev.maxEntities(semantic.DomainQoS)}
	},
	semantic.DomainPipeline:   func(s *Store, _ *device) DomainStore { return &pipelineStore{store: s} },
	semantic.DomainForwarding: func(s *Store, _ *device) DomainStore { return &forwardingStore{store: s} },
	semantic.DomainEVPN:       func(s *Store, _ *device) DomainStore { return &evpnStore{store: s} },
	semantic.DomainVXLAN:      func(s *Store, _ *device) DomainStore { return &vxlanStore{store: s} },
}

// canonicalDomains caches semantic.AllDomains() once for zero-alloc ordered dispatch.
var canonicalDomains = semantic.AllDomains()

func domainStoreOf[T DomainStore](dev *device, dom semantic.Domain) T {
	st, _ := dev.stores[dom].(T)
	return st
}

func (dev *device) maxEntities(dom semantic.Domain) int {
	if dev == nil || len(dev.MaxEntities) == 0 {
		return 0
	}
	if n := dev.MaxEntities[dom]; n > 0 {
		return n
	}
	return 0
}

func canInsertEntity(curLen, limit int) bool {
	return limit <= 0 || curLen < limit
}

func rank(change string) int {
	switch change {
	case "appeared", "disappeared":
		return 2
	case "changed":
		return 1
	}
	return 0
}
