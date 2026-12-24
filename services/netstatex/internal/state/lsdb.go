package state

import (
	"sort"
	"strconv"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

// lsdbSource is one device's copy of the IS-IS link-state database. A (re)connect
// builds a new copy while readers keep the last complete one, and the sync swaps
// it in, so LSPs the new sync did not re-send are gone with no per-LSP stamps.
type lsdbSource struct {
	store               *Store
	committed, building map[lspKey]*lsp // committed nil: never synced, not a source
	syncedAt            time.Time
}

func (l *lsdbSource) Apply(_ *device, batch []semantic.Observation, _ *applyCtx) {
	liveUpdate := l.building == nil && l.committed != nil
	for _, o := range batch {
		l.apply(o) // no per-LSP events: the topology is computed on read
	}
	if liveUpdate && len(batch) > 0 && l.store != nil {
		l.store.lsdbGen.Add(1)
	}
}

func (l *lsdbSource) Reconcile(_ *device, _, now time.Time, _ *applyCtx) []Event {
	// The new copy is complete: swapping it in drops whatever the sync did not
	// re-send. No copy in progress (a repeated sync signal) keeps the committed one.
	if l.building != nil {
		l.committed, l.building, l.syncedAt = l.building, nil, now
		if l.store != nil {
			l.store.lsdbGen.Add(1)
		}
	}
	return nil
}

func (l *lsdbSource) Tick(_ *device, _ time.Time) []Event { return nil }

func (s *Store) lsdbDevices() []*device {
	s.mu.RLock()
	var devs []*device
	for _, dev := range s.devices {
		if dev.stores[semantic.DomainLSDB] != nil {
			devs = append(devs, dev)
		}
	}
	s.mu.RUnlock()
	sort.Slice(devs, func(i, j int) bool { return devs[i].Name < devs[j].Name })
	return devs
}

type lspKey struct {
	level int
	id    string // lsp-id
}

type lsp struct {
	Sequence              uint64
	Hostname, RouterID    string
	SRGB                  map[uint64]uint64 // range → base label
	SRFlags, SRAlgorithms []string
	Neighbors             map[string]*lsdbNeighbor // by system-id
	Prefixes              map[string]*lsdbPrefix
	LastUpdate            time.Time
}

// lsdbNeighbor is one extended IS reachability entry. Junos sends parallel links
// in one fragment as instance 0 each: the last metric and addresses win, and the
// adj-SIDs, keyed by value, add up.
type lsdbNeighbor struct {
	Metric                    *uint64
	LocalAddrs, NeighborAddrs []string
	AdjSIDs                   map[uint64]*sidEntry // by SID value
}

type lsdbPrefix struct {
	Metric *uint64
	SIDs   map[uint64]*sidEntry // by SID value
}

type sidEntry struct {
	Flags             []string
	Weight, Algorithm uint64 // Weight on adj-SIDs, Algorithm on prefix-SIDs
}

// apply writes one observation to the copy being built, or between syncs to the
// committed one. It publishes nothing: the topology is computed on read.
func (l *lsdbSource) apply(o semantic.Observation) {
	db := l.building
	if db == nil {
		db = l.committed
	}
	sc := o.Scope()
	key, err := strconv.ParseUint(sc.Key, 10, 64) // SRGB range or SID value
	if db == nil || (err != nil && sc.Key != "") {
		return
	}
	if o.Delete && o.Field == "" { // an LSP, or every LSP of a level ("" and 0 mean all)
		for k := range db {
			if (sc.Level == 0 || k.level == sc.Level) && (sc.LSP == "" || k.id == sc.LSP) {
				delete(db, k)
			}
		}
		return
	}
	p := db[lspKey{sc.Level, sc.LSP}]
	if p == nil {
		if o.Delete {
			return
		}
		p = &lsp{}
		db[lspKey{sc.Level, sc.LSP}] = p
	}
	if o.RecvTS.After(p.LastUpdate) {
		p.LastUpdate = o.RecvTS
	}
	// A leaf delete nulls the leaf: Normalize leaves a delete's values zero.
	switch o.Field {
	case semantic.LSDBSequence:
		// Junos re-sends the whole LSP, header first, on every new
		// sequence number, so a new one replaces the content.
		if !o.Delete && p.Sequence != 0 && p.Sequence != o.Uint {
			*p = lsp{LastUpdate: p.LastUpdate}
		}
		p.Sequence = o.Uint
	case semantic.LSDBHostname:
		p.Hostname = ""
		if len(o.Strs) > 0 {
			p.Hostname = o.Strs[0]
		}
	case semantic.LSDBRouterID:
		p.RouterID = o.Str
	case semantic.LSDBSRFlags:
		p.SRFlags = o.Strs
	case semantic.LSDBSRAlgorithms:
		p.SRAlgorithms = o.Strs
	case semantic.LSDBRouterCap:
		p.RouterID, p.SRGB, p.SRFlags, p.SRAlgorithms = "", nil, nil, nil
	case semantic.LSDBSRGBLabel:
		if o.Delete {
			drop(p.SRGB, key, sc.Key == "")
			break
		}
		if p.SRGB == nil {
			p.SRGB = map[uint64]uint64{}
		}
		p.SRGB[key] = o.Uint
	case semantic.LSDBNeighbor:
		drop(p.Neighbors, o.NeighborKey, o.NeighborKey == "")
	case semantic.LSDBPrefix:
		drop(p.Prefixes, sc.Prefix, sc.Prefix == "")
	case semantic.LSDBMetric:
		var metric *uint64 // 0 is a real metric (loopbacks), so null needs the pointer
		if !o.Delete {
			metric = &o.Uint
		}
		if o.NeighborKey != "" {
			if n := p.neighbor(o); n != nil {
				n.Metric = metric
			}
		} else if pf := p.prefix(o); pf != nil {
			pf.Metric = metric
		}
	case semantic.LSDBLocalAddrs:
		if n := p.neighbor(o); n != nil {
			n.LocalAddrs = o.Strs
		}
	case semantic.LSDBNeighborAddrs:
		if n := p.neighbor(o); n != nil {
			n.NeighborAddrs = o.Strs
		}
	case semantic.LSDBAdjSID:
		if n := p.neighbor(o); n != nil {
			drop(n.AdjSIDs, key, sc.Key == "")
		}
	case semantic.LSDBAdjSIDFlags, semantic.LSDBAdjSIDWeight:
		if n := p.neighbor(o); n != nil {
			e := sid(n.AdjSIDs, key)
			if o.Field == semantic.LSDBAdjSIDFlags {
				e.Flags = o.Strs
			} else {
				e.Weight = o.Uint
			}
		}
	case semantic.LSDBPrefixSID:
		if pf := p.prefix(o); pf != nil {
			drop(pf.SIDs, key, sc.Key == "")
		}
	case semantic.LSDBPrefixSIDFlags, semantic.LSDBPrefixSIDAlgorithm:
		if pf := p.prefix(o); pf != nil {
			e := sid(pf.SIDs, key)
			if o.Field == semantic.LSDBPrefixSIDFlags {
				e.Flags = o.Strs
			} else {
				e.Algorithm = o.Uint
			}
		}
	}
}

// neighbor returns the neighbour o names. An update creates it; a delete does
// not, so deleting under an unknown neighbour cannot make it look advertised.
func (p *lsp) neighbor(o semantic.Observation) *lsdbNeighbor {
	n := p.Neighbors[o.NeighborKey]
	if n == nil && !o.Delete {
		if p.Neighbors == nil {
			p.Neighbors = map[string]*lsdbNeighbor{}
		}
		n = &lsdbNeighbor{AdjSIDs: map[uint64]*sidEntry{}}
		p.Neighbors[o.NeighborKey] = n
	}
	return n
}

// prefix is neighbor for prefixes.
func (p *lsp) prefix(o semantic.Observation) *lsdbPrefix {
	pfx := o.Scope().Prefix
	pf := p.Prefixes[pfx]
	if pf == nil && !o.Delete {
		if p.Prefixes == nil {
			p.Prefixes = map[string]*lsdbPrefix{}
		}
		pf = &lsdbPrefix{SIDs: map[uint64]*sidEntry{}}
		p.Prefixes[pfx] = pf
	}
	return pf
}

// sid returns the SID keyed by value, created on first use.
func sid(m map[uint64]*sidEntry, value uint64) *sidEntry {
	e := m[value]
	if e == nil {
		e = &sidEntry{}
		m[value] = e
	}
	return e
}

// drop removes key from m, or everything when all.
func drop[K comparable, V any](m map[K]V, key K, all bool) {
	if all {
		clear(m)
		return
	}
	delete(m, key)
}
