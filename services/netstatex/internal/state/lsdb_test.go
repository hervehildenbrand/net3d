package state

import (
	"fmt"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

const (
	lspA, lspB = "0000.0000.0001.00-00", "0000.0000.0001.00-01"
	nbrA, nbrB = "0000.0000.0002", "0000.0000.0003"
	pfxA, pfxB = "192.0.2.15/32", "192.0.2.38/31"
)

// newLSDBStore registers rr1 as an LSDB source.
func newLSDBStore() (*Store, *sink) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second}, sk)
	st.AddDevice(Device{Name: "rr1", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainLSDB}})
	return st, sk
}

// lo is one lsdb observation on rr1, received at t0. nbr, pfx and key name the
// entity below the LSP ("" for none, or all on an entity delete); v is its value
// by type, or nil for a delete.
func lo(level int, lsp string, f semantic.Field, nbr, pfx, key string, v any) semantic.Observation {
	o := semantic.Observation{Domain: semantic.DomainLSDB, Device: "rr1", Field: f,
		NeighborKey: nbr, Extra: &semantic.Scope{Level: level, LSP: lsp, Prefix: pfx, Key: key}, DeviceTS: t0, RecvTS: t0}
	switch v := v.(type) {
	case uint64:
		o.Uint = v
	case string:
		o.Str = v
	case []string:
		o.Strs = v
	case nil:
		o.Delete = true
	}
	return o
}

// fullLSP is one LSP as Junos sends it, header first, with two of everything
// that can be deleted one at a time.
func fullLSP(level int, lsp string, seq uint64) []semantic.Observation {
	obs := []semantic.Observation{
		lo(level, lsp, semantic.LSDBSequence, "", "", "", seq),
		lo(level, lsp, semantic.LSDBHostname, "", "", "", []string{"node-01"}),
		lo(level, lsp, semantic.LSDBRouterID, "", "", "", "192.0.2.15"),
		lo(level, lsp, semantic.LSDBSRFlags, "", "", "", []string{"MPLS_IPV4"}),
		lo(level, lsp, semantic.LSDBSRGBLabel, "", "", "65536", uint64(900000)),
		lo(level, lsp, semantic.LSDBSRGBLabel, "", "", "1000", uint64(16000)),
		lo(level, lsp, semantic.LSDBSRAlgorithms, "", "", "", []string{"SPF"}),
	}
	for _, n := range []string{nbrA, nbrB} {
		obs = append(obs,
			lo(level, lsp, semantic.LSDBMetric, n, "", "", uint64(10)),
			lo(level, lsp, semantic.LSDBLocalAddrs, n, "", "", []string{"192.0.2.58"}),
			lo(level, lsp, semantic.LSDBNeighborAddrs, n, "", "", []string{"192.0.2.59"}),
		)
		for _, sid := range []string{"19", "23"} {
			obs = append(obs,
				lo(level, lsp, semantic.LSDBAdjSIDFlags, n, "", sid, []string{"VALUE", "LOCAL"}),
				lo(level, lsp, semantic.LSDBAdjSIDWeight, n, "", sid, uint64(0)))
		}
	}
	for _, p := range []string{pfxA, pfxB} {
		obs = append(obs, lo(level, lsp, semantic.LSDBMetric, "", p, "", uint64(0)))
		for _, sid := range []string{"7", "8"} {
			obs = append(obs,
				lo(level, lsp, semantic.LSDBPrefixSIDFlags, "", p, sid, []string{"NODE"}),
				lo(level, lsp, semantic.LSDBPrefixSIDAlgorithm, "", p, sid, uint64(0)))
		}
	}
	return obs
}

// lsdbFacts renders a database as sorted lines, one per leaf or entity.
func lsdbFacts(db map[lspKey]*lsp) []string {
	var out []string
	add := func(format string, a ...any) { out = append(out, fmt.Sprintf(format, a...)) }
	for k, p := range db {
		at := fmt.Sprintf("%d/%s", k.level, k.id)
		add("%s seq=%d", at, p.Sequence)
		if p.Hostname != "" {
			add("%s hostname=%s", at, p.Hostname)
		}
		if p.RouterID != "" {
			add("%s router_id=%s", at, p.RouterID)
		}
		for r, base := range p.SRGB {
			add("%s srgb %d=%d", at, r, base)
		}
		if p.SRFlags != nil {
			add("%s sr_flags=%v", at, p.SRFlags)
		}
		if p.SRAlgorithms != nil {
			add("%s sr_algorithms=%v", at, p.SRAlgorithms)
		}
		for id, n := range p.Neighbors {
			add("%s nbr %s", at, id)
			if n.Metric != nil {
				add("%s nbr %s metric=%d", at, id, *n.Metric)
			}
			if n.LocalAddrs != nil {
				add("%s nbr %s local=%v", at, id, n.LocalAddrs)
			}
			if n.NeighborAddrs != nil {
				add("%s nbr %s remote=%v", at, id, n.NeighborAddrs)
			}
			for v, e := range n.AdjSIDs {
				add("%s nbr %s adj %d flags=%v weight=%d", at, id, v, e.Flags, e.Weight)
			}
		}
		for id, pf := range p.Prefixes {
			add("%s pfx %s", at, id)
			if pf.Metric != nil {
				add("%s pfx %s metric=%d", at, id, *pf.Metric)
			}
			for v, e := range pf.SIDs {
				add("%s pfx %s sid %d flags=%v alg=%d", at, id, v, e.Flags, e.Algorithm)
			}
		}
	}
	sort.Strings(out)
	return out
}

func lsdbOf(st *Store) *lsdbSource {
	return domainStoreOf[*lsdbSource](st.devices["rr1"], semantic.DomainLSDB)
}

func setLSDB(st *Store, s gnmi.StreamState, sec float64) {
	st.SetStream("rr1", semantic.DomainLSDB, s, nil, at(sec))
}

// syncLSDB runs one whole sync: connect, the observations, sync.
func syncLSDB(st *Store, sec float64, obs ...[]semantic.Observation) {
	setLSDB(st, gnmi.StreamConnected, sec)
	for _, o := range obs {
		st.Apply(o)
	}
	setLSDB(st, gnmi.StreamSynced, sec+0.5)
}

func TestLSDB_buildsAndSwapsAtSync_readersKeepLastComplete(t *testing.T) {
	st, sk := newLSDBStore()
	setLSDB(st, gnmi.StreamConnected, 0)
	st.Apply(fullLSP(2, lspA, 1))
	st.Apply(fullLSP(2, lspB, 1))
	if l := lsdbOf(st); l.committed != nil || len(l.building) != 2 {
		t.Fatalf("before the first sync: committed=%v building=%d LSPs, want no source yet", l.committed, len(l.building))
	}
	setLSDB(st, gnmi.StreamSynced, 1)
	if l := lsdbOf(st); len(l.committed) != 2 || l.building != nil || !l.syncedAt.Equal(at(1)) {
		t.Fatalf("after the sync: committed=%d LSPs building=%v syncedAt=%v", len(l.committed), l.building, l.syncedAt)
	}
	if n := sk.count(ISISUpdate); n != 0 {
		t.Fatalf("the lsdb published %d isis_update events, want none", n)
	}

	// Between syncs, updates land in the committed copy.
	host := lo(2, lspA, semantic.LSDBHostname, "", "", "", []string{"node-02"})
	host.RecvTS = at(2)
	st.Apply([]semantic.Observation{host})
	if p := lsdbOf(st).committed[lspKey{2, lspA}]; p.Hostname != "node-02" || !p.LastUpdate.Equal(at(2)) {
		t.Fatalf("post-sync update: hostname=%q lastUpdate=%v", p.Hostname, p.LastUpdate)
	}

	// A reconnect builds a new copy; readers keep the last complete one.
	setLSDB(st, gnmi.StreamDisconnected, 3)
	setLSDB(st, gnmi.StreamConnected, 4)
	st.Apply(fullLSP(2, lspA, 2))
	if l := lsdbOf(st); len(l.committed) != 2 || l.committed[lspKey{2, lspA}].Sequence != 1 || l.committed[lspKey{2, lspA}].Hostname != "node-02" {
		t.Fatalf("during the reconnect readers lost the last complete copy: %v", lsdbFacts(l.committed))
	}

	// The sync swaps it in: lspB, which the new sync did not re-send, is gone.
	setLSDB(st, gnmi.StreamSynced, 5)
	l := lsdbOf(st)
	if len(l.committed) != 1 || l.committed[lspKey{2, lspA}].Sequence != 2 || l.committed[lspKey{2, lspA}].Hostname != "node-01" || !l.syncedAt.Equal(at(5)) {
		t.Fatalf("after the resync: %v syncedAt=%v", lsdbFacts(l.committed), l.syncedAt)
	}
}

func TestLSDB_disconnectDiscardsBuilding(t *testing.T) {
	st, _ := newLSDBStore()
	// Before any sync: the partial copy is dropped and there is still no source.
	setLSDB(st, gnmi.StreamConnected, 0)
	st.Apply(fullLSP(2, lspA, 1))
	setLSDB(st, gnmi.StreamDisconnected, 1)
	if l := lsdbOf(st); l.committed != nil || l.building != nil {
		t.Fatalf("after a disconnect before sync: committed=%v building=%v", l.committed, l.building)
	}

	// After a sync: the partial resync is dropped, the committed copy stays.
	syncLSDB(st, 2, fullLSP(2, lspA, 1))
	setLSDB(st, gnmi.StreamDisconnected, 3)
	setLSDB(st, gnmi.StreamConnected, 4)
	st.Apply(fullLSP(2, lspB, 1))
	setLSDB(st, gnmi.StreamDisconnected, 5)
	l := lsdbOf(st)
	if _, partial := l.committed[lspKey{2, lspB}]; l.building != nil || len(l.committed) != 1 || partial {
		t.Fatalf("after a disconnect mid-resync: building=%v committed=%v", l.building, lsdbFacts(l.committed))
	}

	// A sync without a copy in progress (a second sync signal) keeps the committed copy.
	setLSDB(st, gnmi.StreamConnected, 6)
	setLSDB(st, gnmi.StreamSynced, 7)
	setLSDB(st, gnmi.StreamSynced, 8)
	if l := lsdbOf(st); l.committed == nil || !l.syncedAt.Equal(at(7)) {
		t.Fatalf("a second sync signal replaced the committed copy: committed=%v syncedAt=%v", l.committed, l.syncedAt)
	}
}

// Parallel links in one fragment collide on instance 0: the device overwrites
// the metric and addresses, but the adj-SIDs, keyed by value, all survive.
func TestLSDB_parallelLinksKeepAllAdjSIDs(t *testing.T) {
	st, _ := newLSDBStore()
	syncLSDB(st, 0, []semantic.Observation{
		lo(2, lspA, semantic.LSDBSequence, "", "", "", uint64(1)),
		lo(2, lspA, semantic.LSDBMetric, nbrA, "", "", uint64(10)),
		lo(2, lspA, semantic.LSDBLocalAddrs, nbrA, "", "", []string{"192.0.2.58"}),
		lo(2, lspA, semantic.LSDBAdjSIDFlags, nbrA, "", "19", []string{"VALUE", "LOCAL"}),
		lo(2, lspA, semantic.LSDBAdjSIDWeight, nbrA, "", "19", uint64(0)),
		lo(2, lspA, semantic.LSDBMetric, nbrA, "", "", uint64(20)),
		lo(2, lspA, semantic.LSDBLocalAddrs, nbrA, "", "", []string{"192.0.2.68"}),
		lo(2, lspA, semantic.LSDBAdjSIDFlags, nbrA, "", "23", []string{"VALUE", "LOCAL", "BACKUP"}),
		lo(2, lspA, semantic.LSDBAdjSIDWeight, nbrA, "", "23", uint64(1)),
	})
	want := strings.Join([]string{
		"2/" + lspA + " nbr " + nbrA,
		"2/" + lspA + " nbr " + nbrA + " adj 19 flags=[VALUE LOCAL] weight=0",
		"2/" + lspA + " nbr " + nbrA + " adj 23 flags=[VALUE LOCAL BACKUP] weight=1",
		"2/" + lspA + " nbr " + nbrA + " local=[192.0.2.68]",
		"2/" + lspA + " nbr " + nbrA + " metric=20",
		"2/" + lspA + " seq=1",
	}, "\n")
	if got := strings.Join(lsdbFacts(lsdbOf(st).committed), "\n"); got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
}

// Each LSDB delete scope removes exactly the facts under its prefixes.
func TestLSDB_deleteScopes(t *testing.T) {
	a := "2/" + lspA + " "
	cases := []struct {
		name string
		del  semantic.Observation
		gone []string // fact prefixes the delete removes
	}{
		{"every level", lo(0, "", "", "", "", "", nil), []string{""}},
		{"level", lo(2, "", "", "", "", "", nil), []string{"2/"}},
		{"lsp", lo(2, lspA, "", "", "", "", nil), []string{a}},
		{"hostname", lo(2, lspA, semantic.LSDBHostname, "", "", "", nil), []string{a + "hostname"}},
		{"router capability", lo(2, lspA, semantic.LSDBRouterCap, "", "", "", nil), []string{a + "router_id", a + "srgb", a + "sr_flags", a + "sr_algorithms"}},
		{"every srgb block", lo(2, lspA, semantic.LSDBSRGBLabel, "", "", "", nil), []string{a + "srgb"}},
		{"one srgb block", lo(2, lspA, semantic.LSDBSRGBLabel, "", "", "1000", nil), []string{a + "srgb 1000="}},
		{"every neighbour", lo(2, lspA, semantic.LSDBNeighbor, "", "", "", nil), []string{a + "nbr"}},
		{"one neighbour", lo(2, lspA, semantic.LSDBNeighbor, nbrA, "", "", nil), []string{a + "nbr " + nbrA}},
		{"neighbour metric", lo(2, lspA, semantic.LSDBMetric, nbrA, "", "", nil), []string{a + "nbr " + nbrA + " metric"}},
		{"local addresses", lo(2, lspA, semantic.LSDBLocalAddrs, nbrA, "", "", nil), []string{a + "nbr " + nbrA + " local"}},
		{"neighbour addresses", lo(2, lspA, semantic.LSDBNeighborAddrs, nbrA, "", "", nil), []string{a + "nbr " + nbrA + " remote"}},
		{"every adj-SID", lo(2, lspA, semantic.LSDBAdjSID, nbrA, "", "", nil), []string{a + "nbr " + nbrA + " adj"}},
		{"one adj-SID", lo(2, lspA, semantic.LSDBAdjSID, nbrA, "", "19", nil), []string{a + "nbr " + nbrA + " adj 19 "}},
		{"every prefix", lo(2, lspA, semantic.LSDBPrefix, "", "", "", nil), []string{a + "pfx"}},
		{"one prefix", lo(2, lspA, semantic.LSDBPrefix, "", pfxA, "", nil), []string{a + "pfx " + pfxA}},
		{"prefix metric", lo(2, lspA, semantic.LSDBMetric, "", pfxA, "", nil), []string{a + "pfx " + pfxA + " metric"}},
		{"every prefix-SID", lo(2, lspA, semantic.LSDBPrefixSID, "", pfxA, "", nil), []string{a + "pfx " + pfxA + " sid"}},
		{"one prefix-SID", lo(2, lspA, semantic.LSDBPrefixSID, "", pfxA, "7", nil), []string{a + "pfx " + pfxA + " sid 7 "}},
		// A delete below something unknown creates nothing.
		{"unknown lsp", lo(2, "0000.0000.0009.00-00", semantic.LSDBHostname, "", "", "", nil), nil},
		{"unknown neighbour", lo(2, lspA, semantic.LSDBMetric, "0000.0000.0009", "", "", nil), nil},
		{"unknown prefix", lo(2, lspA, semantic.LSDBPrefixSID, "", "192.0.2.76/24", "", nil), nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			st, _ := newLSDBStore()
			syncLSDB(st, 0, fullLSP(2, lspA, 1), fullLSP(2, lspB, 1), fullLSP(1, lspA, 1))
			before := lsdbFacts(lsdbOf(st).committed)
			if len(before) != 3*27 {
				t.Fatalf("fixture: %d facts, want 3 LSPs of 27", len(before))
			}
			var want []string
			for _, f := range before {
				gone := false
				for _, g := range c.gone {
					gone = gone || strings.HasPrefix(f, g)
				}
				if !gone {
					want = append(want, f)
				}
			}
			st.Apply([]semantic.Observation{c.del})
			if got := lsdbFacts(lsdbOf(st).committed); strings.Join(got, "\n") != strings.Join(want, "\n") {
				t.Fatalf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
			}
		})
	}
}

// Junos re-sends the whole LSP, header first, on every new sequence
// number, so a new sequence number replaces the LSP's content.
func TestLSDB_newSequenceReplacesContent(t *testing.T) {
	st, _ := newLSDBStore()
	syncLSDB(st, 0, fullLSP(2, lspA, 1))
	st.Apply([]semantic.Observation{
		lo(2, lspA, semantic.LSDBSequence, "", "", "", uint64(2)),
		lo(2, lspA, semantic.LSDBHostname, "", "", "", []string{"node-01"}),
		lo(2, lspA, semantic.LSDBMetric, nbrB, "", "", uint64(30)),
	})
	want := strings.Join([]string{
		"2/" + lspA + " hostname=node-01",
		"2/" + lspA + " nbr " + nbrB,
		"2/" + lspA + " nbr " + nbrB + " metric=30",
		"2/" + lspA + " seq=2",
	}, "\n")
	if got := strings.Join(lsdbFacts(lsdbOf(st).committed), "\n"); got != want {
		t.Fatalf("after a new sequence number: got\n%s\nwant\n%s", got, want)
	}

	// The same sequence number again changes nothing.
	st.Apply([]semantic.Observation{lo(2, lspA, semantic.LSDBSequence, "", "", "", uint64(2))})
	if got := strings.Join(lsdbFacts(lsdbOf(st).committed), "\n"); got != want {
		t.Fatalf("a repeated sequence number reset the LSP: got\n%s", got)
	}

	// The first sequence number of an LSP just sets it, even after other leaves.
	st.Apply([]semantic.Observation{
		lo(2, lspB, semantic.LSDBHostname, "", "", "", []string{"node-03"}),
		lo(2, lspB, semantic.LSDBSequence, "", "", "", uint64(5)),
	})
	if p := lsdbOf(st).committed[lspKey{2, lspB}]; p.Sequence != 5 || p.Hostname != "node-03" {
		t.Fatalf("first sequence number: %+v", p)
	}
}

func TestLSDB_syncedFlag(t *testing.T) {
	st, _ := newLSDBStore()
	synced := func() bool {
		d, _ := st.Device("rr1")
		return d.Domains[semantic.DomainLSDB].Synced
	}
	steps := []struct {
		st   gnmi.StreamState
		want bool
	}{
		{gnmi.StreamConnected, false},
		{gnmi.StreamSynced, true},
		{gnmi.StreamDisconnected, false},
		{gnmi.StreamConnected, false},
		{gnmi.StreamSynced, true},
	}
	if synced() {
		t.Fatal("synced before any stream")
	}
	for i, s := range steps {
		setLSDB(st, s.st, float64(i))
		if got := synced(); got != s.want {
			t.Fatalf("after %s: synced=%v, want %v", s.st, got, s.want)
		}
	}
}
