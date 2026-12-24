package state

import (
	"cmp"
	"maps"
	"slices"
	"strings"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

// lspCopy is one source's copy of an LSP.
type lspCopy struct {
	source string
	*lsp
}

type linkKey struct {
	level int
	a, b  string // a < b
}

// Topology joins the LSDB sources into nodes and links: what the LSPs
// advertise, with nothing inferred. Per LSP the copy with the highest sequence
// number wins, ties going to the first source by name. A node merges its
// fragments in fragment order: the first fragment to carry a field sets it,
// and neighbours and SIDs add up. A neighbour's metric and addresses come from
// the lowest fragment carrying it. A hostname or neighbour address that no
// winning copy carries is taken from any other copy (of that same fragment,
// for an address).
func (s *Store) Topology() Topology {
	devs := s.lsdbDevices()
	for _, dev := range devs {
		dev.mu.RLock()
	}
	defer func() {
		for _, dev := range devs {
			dev.mu.RUnlock()
		}
	}()
	// ponytail: recomputed on every read, O(LSPs × sources). Add a cache keyed on the sources' LastUpdate if /isis/topology becomes hot.
	sources := lsdbSourcesLocked(devs)
	var t Topology
	for _, dev := range sources {
		ls := domainStoreOf[*lsdbSource](dev, semantic.DomainLSDB)
		t.Sources = append(t.Sources, TopologySource{Device: dev.Name, TelemetryState: dev.domains[semantic.DomainLSDB].state, SyncedAt: ls.syncedAt})
	}
	keys, copies := lspCopiesLocked(sources)
	names := hostnamesFromCopies(keys, copies)
	links := map[linkKey]*ISISLink{}
	for len(keys) > 0 {
		n := 1 // a node's fragments are consecutive keys
		for n < len(keys) && sameNode(keys[n], keys[0]) {
			n++
		}
		node, ends := mergeNode(keys[:n], copies)
		keys = keys[n:]
		node.Hostname = names[node.SystemID]
		t.Nodes = append(t.Nodes, node)
		for nbr, end := range ends {
			key := linkKey{node.Level, min(node.SystemID, nbr), max(node.SystemID, nbr)}
			l := links[key]
			if l == nil {
				l = &ISISLink{Level: key.level, A: ISISLinkEnd{SystemID: key.a, Hostname: names[key.a]}, B: ISISLinkEnd{SystemID: key.b, Hostname: names[key.b]}}
				links[key] = l
			} else {
				l.TwoWay = true // the other end advertised it first
			}
			end.SystemID, end.Hostname = node.SystemID, node.Hostname
			if node.SystemID == key.a {
				l.A = *end
			} else {
				l.B = *end
			}
		}
	}
	for _, l := range links {
		t.Links = append(t.Links, *l)
	}
	slices.SortFunc(t.Links, func(a, b ISISLink) int {
		return cmp.Or(cmp.Compare(a.Level, b.Level), strings.Compare(a.A.SystemID, b.A.SystemID), strings.Compare(a.B.SystemID, b.B.SystemID))
	})
	return t
}

// mergeNode merges one node's fragments, given in fragment order, and returns
// its end of each link it advertises, by neighbour system-id.
func mergeNode(frags []lspKey, copies map[lspKey][]lspCopy) (ISISNode, map[string]*ISISLinkEnd) {
	sysid, _ := systemID(frags[0].id)
	node := ISISNode{Level: frags[0].level, SystemID: sysid}
	var srgb map[uint64]uint64
	prefixSIDs := map[string]map[uint64]*sidEntry{}
	ends := map[string]*ISISLinkEnd{}
	home := map[string]lspKey{} // the lowest fragment carrying each neighbour
	adjSIDs := map[string]map[uint64]*sidEntry{}
	for _, k := range frags {
		for _, c := range copies[k] {
			if !slices.Contains(node.Sources, c.source) {
				node.Sources = append(node.Sources, c.source)
			}
		}
		w := copies[k][0]
		if w.LastUpdate.After(node.LastUpdate) {
			node.LastUpdate = w.LastUpdate
		}
		node.RouterID = cmp.Or(node.RouterID, w.RouterID)
		if len(srgb) == 0 {
			srgb = w.SRGB
		}
		if len(node.SRFlags) == 0 {
			node.SRFlags = w.SRFlags
		}
		if len(node.SRAlgorithms) == 0 {
			node.SRAlgorithms = w.SRAlgorithms
		}
		for pfx, p := range w.Prefixes {
			prefixSIDs[pfx] = union(prefixSIDs[pfx], p.SIDs)
		}
		for nbr, n := range w.Neighbors {
			adjSIDs[nbr] = union(adjSIDs[nbr], n.AdjSIDs)
			if ends[nbr] != nil {
				continue // a higher fragment adds only its adj-SIDs
			}
			end := &ISISLinkEnd{}
			if n.Metric != nil {
				m := *n.Metric
				end.Metric = &m
			}
			fill(end, n)
			ends[nbr], home[nbr] = end, k
		}
	}
	for nbr, end := range ends {
		// The fallback: other sources' copies of the same fragment. Another
		// fragment carries another parallel link, whose address would not pair.
		for _, c := range copies[home[nbr]][1:] {
			if n := c.Neighbors[nbr]; n != nil {
				fill(end, n)
			}
		}
		for _, v := range slices.Sorted(maps.Keys(adjSIDs[nbr])) {
			e := adjSIDs[nbr][v]
			end.AdjSIDs = append(end.AdjSIDs, AdjSID{Value: v, Label: valueLabel(v, e.Flags), Flags: e.Flags, Weight: e.Weight})
		}
	}
	slices.Sort(node.Sources)
	for r, base := range srgb {
		node.SRGB = append(node.SRGB, LabelBlock{Base: base, Range: r})
	}
	slices.SortFunc(node.SRGB, func(a, b LabelBlock) int { return cmp.Compare(a.Base, b.Base) })
	for _, pfx := range slices.Sorted(maps.Keys(prefixSIDs)) {
		for _, v := range slices.Sorted(maps.Keys(prefixSIDs[pfx])) {
			e := prefixSIDs[pfx][v]
			node.PrefixSIDs = append(node.PrefixSIDs, PrefixSID{Prefix: pfx, Index: v, Label: prefixLabel(v, e.Flags, srgb), Flags: e.Flags, Algorithm: e.Algorithm})
		}
	}
	return node, ends
}

// fill sets the addresses end lacks from n.
func fill(end *ISISLinkEnd, n *lsdbNeighbor) {
	if len(end.Addresses) == 0 {
		end.Addresses = n.LocalAddrs
	}
	if len(end.NeighborAddresses) == 0 {
		end.NeighborAddresses = n.NeighborAddrs
	}
}

// union adds the SIDs of add that m lacks: an earlier fragment's entry wins.
func union(m, add map[uint64]*sidEntry) map[uint64]*sidEntry {
	if m == nil {
		m = map[uint64]*sidEntry{}
	}
	for v, e := range add {
		if m[v] == nil {
			m[v] = e
		}
	}
	return m
}

// valueLabel is the SID itself when it is flagged VALUE (an absolute label).
func valueLabel(v uint64, flags []string) *uint64 {
	if slices.Contains(flags, "VALUE") {
		return &v
	}
	return nil
}

// prefixLabel is the value, or SRGB base + index when the node has exactly one
// SRGB block and the index falls inside it; nil otherwise.
func prefixLabel(v uint64, flags []string, srgb map[uint64]uint64) *uint64 {
	if l := valueLabel(v, flags); l != nil || len(srgb) != 1 {
		return l
	}
	for r, base := range srgb {
		if v < r {
			l := base + v
			return &l
		}
	}
	return nil
}

// hostnames maps system-id → hostname across the LSDB sources: from the
// winning copies first, lowest level and fragment first, then from any copy.
// Results are cached across calls by s.lsdbGen and invalidated on LSDB
// updates and stream transitions. Returned maps are read-only.
func (s *Store) hostnames() map[string]string {
	gen := s.lsdbGen.Load()
	s.hostCacheMu.RLock()
	if s.hostCache != nil && s.hostCacheGen == gen {
		cached := s.hostCache
		s.hostCacheMu.RUnlock()
		return cached
	}
	s.hostCacheMu.RUnlock()

	devs := s.lsdbDevices()
	if len(devs) == 0 {
		return nil
	}
	for _, dev := range devs {
		dev.mu.RLock()
	}
	keys, copies := lspCopiesLocked(lsdbSourcesLocked(devs))
	names := hostnamesFromCopies(keys, copies)
	for _, dev := range devs {
		dev.mu.RUnlock()
	}

	s.hostCacheMu.Lock()
	if s.lsdbGen.Load() == gen {
		s.hostCache = names
		s.hostCacheGen = gen
	}
	s.hostCacheMu.Unlock()
	return names
}

// hostnamesFromCopies is hostnames's core, taking a precomputed
// lspCopiesLocked result so Topology need not compute it twice.
func hostnamesFromCopies(keys []lspKey, copies map[lspKey][]lspCopy) map[string]string {
	names := map[string]string{}
	for _, winnersOnly := range []bool{true, false} {
		for _, k := range keys {
			sysid, _ := systemID(k.id)
			for i, c := range copies[k] {
				if names[sysid] == "" && c.Hostname != "" && (i == 0 || !winnersOnly) {
					names[sysid] = c.Hostname
				}
			}
		}
	}
	return names
}

// lspCopiesLocked returns every source's copy of each node LSP (pseudonodes
// skipped). Keys are sorted by level then lsp-id, which puts a node's
// fragments together in fragment order; copies are sorted by sequence number,
// highest first, then by source name, so [0] is the copy that wins.
//
// When at least one source's lsdb domain is LIVE, only LIVE sources' copies
// are used: a source that went STALE while disconnected keeps its last
// committed copy, but a node purged from the LSDB during the outage must not
// linger just because that stale copy is still on file. When no source is
// LIVE, every committed copy is used regardless of state, so the last known
// topology stays visible instead of vanishing.
func lspCopiesLocked(sources []*device) ([]lspKey, map[lspKey][]lspCopy) {
	anySynced := false
	for _, dev := range sources {
		dom := dev.domains[semantic.DomainLSDB]
		if dom.state == Live && dom.synced {
			anySynced = true
			break
		}
	}
	copies := map[lspKey][]lspCopy{}
	for _, dev := range sources {
		dom := dev.domains[semantic.DomainLSDB]
		if anySynced && (dom.state != Live || !dom.synced) {
			continue
		}
		ls := domainStoreOf[*lsdbSource](dev, semantic.DomainLSDB)
		for k, p := range ls.committed {
			if _, ok := systemID(k.id); ok {
				copies[k] = append(copies[k], lspCopy{dev.Name, p})
			}
		}
	}
	keys := make([]lspKey, 0, len(copies))
	for k, cs := range copies {
		keys = append(keys, k)
		slices.SortStableFunc(cs, func(a, b lspCopy) int { return cmp.Compare(b.Sequence, a.Sequence) })
	}
	slices.SortFunc(keys, func(a, b lspKey) int { return cmp.Or(cmp.Compare(a.level, b.level), strings.Compare(a.id, b.id)) })
	return keys, copies
}

// lsdbSourcesLocked filters already-sorted LSDB devices to synced, non-removed ones.
func lsdbSourcesLocked(devs []*device) []*device {
	var out []*device
	for _, dev := range devs {
		ls := domainStoreOf[*lsdbSource](dev, semantic.DomainLSDB)
		if !dev.removed && ls != nil && ls.committed != nil {
			out = append(out, dev)
		}
	}
	return out
}

// systemID reads the system-id out of a node's own lsp-id
// (0000.0000.0001.00-01); false for a pseudonode's.
func systemID(lspID string) (string, bool) {
	id, _, _ := strings.Cut(lspID, "-")
	return strings.CutSuffix(id, ".00")
}

func sameNode(a, b lspKey) bool {
	x, _ := systemID(a.id)
	y, _ := systemID(b.id)
	return a.level == b.level && x == y
}
