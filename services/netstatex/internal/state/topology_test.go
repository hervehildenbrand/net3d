package state

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"google.golang.org/protobuf/encoding/protojson"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

const sys1, sys2, sys3, sys9 = "0000.0000.0001", "0000.0000.0002", "0000.0000.0003", "0000.0000.0009"

// frag is the lsp-id of fragment n of a node's own LSP.
func frag(sys string, n int) string { return fmt.Sprintf("%s.00-%02d", sys, n) }

// topoStore registers the LSDB sources, plus leaf01, which streams adjacencies
// only and so is never a source.
func topoStore(sources ...string) (*Store, *sink) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second}, sk)
	for _, n := range sources {
		st.AddDevice(Device{Name: n, Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainLSDB}})
	}
	st.AddDevice(Device{Name: "leaf01", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainISIS}})
	return st, sk
}

// from readdresses level-2 lsdb observations to source, as one notification.
func from(source string, obs ...[]semantic.Observation) []semantic.Observation {
	var out []semantic.Observation
	for _, b := range obs {
		for _, o := range b {
			o.Device = source
			out = append(out, o)
		}
	}
	return out
}

// syncFrom runs one whole sync of source's LSDB.
func syncFrom(st *Store, source string, sec float64, obs ...[]semantic.Observation) {
	st.SetStream(source, semantic.DomainLSDB, gnmi.StreamConnected, nil, at(sec))
	st.Apply(from(source, obs...))
	st.SetStream(source, semantic.DomainLSDB, gnmi.StreamSynced, nil, at(sec+0.5))
}

// lspHeader is an LSP's sequence number, hostname and router-id ("" for none).
func lspHeader(lsp string, seq uint64, host, routerID string) []semantic.Observation {
	obs := []semantic.Observation{lo(2, lsp, semantic.LSDBSequence, "", "", "", seq)}
	if host != "" {
		obs = append(obs, lo(2, lsp, semantic.LSDBHostname, "", "", "", []string{host}))
	}
	if routerID != "" {
		obs = append(obs, lo(2, lsp, semantic.LSDBRouterID, "", "", "", routerID))
	}
	return obs
}

// lspSRGB is an LSP's SRGB, as (range, base) pairs.
func lspSRGB(lsp string, blocks ...uint64) []semantic.Observation {
	var obs []semantic.Observation
	for i := 0; i < len(blocks); i += 2 {
		obs = append(obs, lo(2, lsp, semantic.LSDBSRGBLabel, "", "", fmt.Sprint(blocks[i]), blocks[i+1]))
	}
	return obs
}

// lspReach is lsp advertising nbr: its metric, local and neighbour address
// ("" for none), and adj-SIDs flagged VALUE, LOCAL.
func lspReach(lsp, nbr string, metric uint64, local, remote string, adjSIDs ...string) []semantic.Observation {
	obs := []semantic.Observation{lo(2, lsp, semantic.LSDBMetric, nbr, "", "", metric)}
	if local != "" {
		obs = append(obs, lo(2, lsp, semantic.LSDBLocalAddrs, nbr, "", "", []string{local}))
	}
	if remote != "" {
		obs = append(obs, lo(2, lsp, semantic.LSDBNeighborAddrs, nbr, "", "", []string{remote}))
	}
	for _, v := range adjSIDs {
		obs = append(obs, lo(2, lsp, semantic.LSDBAdjSIDFlags, nbr, "", v, []string{"VALUE", "LOCAL"}))
	}
	return obs
}

// lspPrefixSID is lsp advertising pfx with the SID v, algorithm 0.
func lspPrefixSID(lsp, pfx, v string, flags ...string) []semantic.Observation {
	return []semantic.Observation{
		lo(2, lsp, semantic.LSDBPrefixSIDFlags, "", pfx, v, flags),
		lo(2, lsp, semantic.LSDBPrefixSIDAlgorithm, "", pfx, v, uint64(0)),
	}
}

func js(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(b)
}

func u64(v uint64) *uint64 { return &v }

// topology reads st's topology, and reads it again to check that nothing in it
// depends on map order.
func topology(t *testing.T, st *Store) Topology {
	t.Helper()
	first := st.Topology()
	for range 20 {
		if again := st.Topology(); js(again) != js(first) {
			t.Fatalf("the topology depends on map order:\n%s\n%s", js(first), js(again))
		}
	}
	return first
}

func TestTopology_highestSequenceWinsPerLSP_thenName(t *testing.T) {
	st, _ := topoStore("rr1", "rr2", "rr3")
	syncFrom(st, "rr1", 0,
		lspHeader(frag(sys1, 0), 5, "node-01", "192.0.2.15"),
		lspHeader(frag(sys2, 0), 7, "node-02", "192.0.2.16"))
	syncFrom(st, "rr2", 1,
		lspHeader(frag(sys1, 0), 6, "node-01", "192.0.2.27"), // newer than rr1's
		lspHeader(frag(sys2, 0), 7, "node-02", "192.0.2.28")) // a tie: rr1 sorts first
	// rr3 has not synced: its copy in progress is no source, however new.
	st.SetStream("rr3", semantic.DomainLSDB, gnmi.StreamConnected, nil, at(2))
	st.Apply(from("rr3", lspHeader(frag(sys1, 0), 9, "node-01", "192.0.2.33")))

	topo := topology(t, st)
	want := []TopologySource{{Device: "rr1", TelemetryState: Live, SyncedAt: at(0.5)}, {Device: "rr2", TelemetryState: Live, SyncedAt: at(1.5)}}
	if js(topo.Sources) != js(want) {
		t.Fatalf("sources = %s, want %s", js(topo.Sources), js(want))
	}
	var got []string
	for _, n := range topo.Nodes {
		got = append(got, fmt.Sprintf("%d/%s %s %s %v", n.Level, n.SystemID, n.Hostname, n.RouterID, n.Sources))
	}
	if g, w := strings.Join(got, " | "), "2/"+sys1+" node-01 192.0.2.27 [rr1 rr2] | 2/"+sys2+" node-02 192.0.2.16 [rr1 rr2]"; g != w {
		t.Fatalf("nodes\n got %s\nwant %s", g, w)
	}
}

// Junos splits a large LSP: one node has its SRGB in fragment -00 and its node
// SID in -01, and one adjacency is split across both fragments.
func TestTopology_mergesFragments(t *testing.T) {
	st, _ := topoStore("rr1")
	s14, s17 := "0000.0000.0014", "0000.0000.0017"
	sid := lspPrefixSID(frag(sys2, 1), "192.0.2.128/32", "128", "NODE")
	for i := range sid {
		sid[i].RecvTS = at(0.2)
	}
	syncFrom(st, "rr1", 0,
		lspHeader(frag(sys2, 0), 3, "node-02", "192.0.2.128"), lspSRGB(frag(sys2, 0), 65536, 900000),
		lspHeader(frag(sys2, 1), 3, "", ""), sid,
		lspHeader(frag(s14, 0), 4, "node-05", ""), lspReach(frag(s14, 0), s17, 1, "192.0.2.68", "192.0.2.69", "18"),
		// The lowest fragment's metric and addresses win; the adj-SIDs add up.
		lspHeader(frag(s14, 1), 4, "", ""), lspReach(frag(s14, 1), s17, 7, "192.0.2.72", "192.0.2.73", "30"))

	topo := topology(t, st)
	wantNodes := []ISISNode{
		{Level: 2, SystemID: sys2, Hostname: "node-02", RouterID: "192.0.2.128", SRGB: []LabelBlock{{Base: 900000, Range: 65536}},
			PrefixSIDs: []PrefixSID{{Prefix: "192.0.2.128/32", Index: 128, Label: u64(900128), Flags: []string{"NODE"}}},
			Sources:    []string{"rr1"}, LastUpdate: at(0.2)},
		{Level: 2, SystemID: s14, Hostname: "node-05", Sources: []string{"rr1"}, LastUpdate: t0},
	}
	if js(topo.Nodes) != js(wantNodes) {
		t.Fatalf("nodes\n got %s\nwant %s", js(topo.Nodes), js(wantNodes))
	}
	flags := []string{"VALUE", "LOCAL"}
	wantLinks := []ISISLink{{Level: 2,
		A: ISISLinkEnd{SystemID: s14, Hostname: "node-05", Metric: u64(1), Addresses: []string{"192.0.2.68"}, NeighborAddresses: []string{"192.0.2.69"},
			AdjSIDs: []AdjSID{{Value: 18, Label: u64(18), Flags: flags}, {Value: 30, Label: u64(30), Flags: flags}}},
		B: ISISLinkEnd{SystemID: s17}}}
	if js(topo.Links) != js(wantLinks) {
		t.Fatalf("links\n got %s\nwant %s", js(topo.Links), js(wantLinks))
	}
}

// Empty-prefix orphans lose different leaves on each source: a hostname or a
// neighbour address the winning copy lacks comes from another source's copy.
func TestTopology_fieldFallbackAcrossSources(t *testing.T) {
	st, _ := topoStore("rr1", "rr2")
	syncFrom(st, "rr1", 0, lspHeader(frag(sys1, 0), 6, "", "192.0.2.15"), lspReach(frag(sys1, 0), sys2, 10, "192.0.2.58", "", "19"),
		// 0131→0130 is two parallel links, one per fragment; rr1's -00 lost its local address.
		lspHeader(frag(sys3, 0), 6, "", ""), lspReach(frag(sys3, 0), sys9, 10, "", "203.0.113.34", "40"),
		lspHeader(frag(sys3, 1), 6, "", ""), lspReach(frag(sys3, 1), sys9, 10, "203.0.113.37", "203.0.113.36", "41"))
	syncFrom(st, "rr2", 1, lspHeader(frag(sys1, 0), 5, "node-01", "192.0.2.15"), lspReach(frag(sys1, 0), sys2, 10, "192.0.2.76", "192.0.2.59", "19"),
		lspHeader(frag(sys3, 0), 5, "", ""), lspReach(frag(sys3, 0), sys9, 10, "203.0.113.35", "203.0.113.34", "40"))

	topo := topology(t, st)
	if len(topo.Nodes) != 2 || topo.Nodes[0].Hostname != "node-01" {
		t.Fatalf("nodes = %s, want node-01 from rr2", js(topo.Nodes))
	}
	a := topo.Links[0].A
	if a.Hostname != "node-01" || js(a.Addresses) != `["192.0.2.58"]` || js(a.NeighborAddresses) != `["192.0.2.59"]` {
		t.Fatalf("link end = %s, want rr1's own address and rr2's neighbour address", js(a))
	}
	// The address comes from rr2's -00, the same link, not from the other link in rr1's -01.
	flags := []string{"VALUE", "LOCAL"}
	want := ISISLinkEnd{SystemID: sys3, Metric: u64(10), Addresses: []string{"203.0.113.35"}, NeighborAddresses: []string{"203.0.113.34"},
		AdjSIDs: []AdjSID{{Value: 40, Label: u64(40), Flags: flags}, {Value: 41, Label: u64(41), Flags: flags}}}
	if js(topo.Links[1].A) != js(want) {
		t.Fatalf("split-fragment link end\n got %s\nwant %s", js(topo.Links[1].A), js(want))
	}
}

// TestTopology_liveSourcesShadowStaleOnes: a disconnected source's stale copy
// must not shadow a live one. rrA is LIVE with sys1 only; rrB is STALE with
// sys1 and sys2 (an LSP purged from rrB's LSDB while it was disconnected, so
// sys2 survives only in rrB's stale committed copy). sys2 must not appear
// while rrA is live. Once rrA is also stale, the last known topology
// (including sys2) stays visible.
func TestTopology_liveSourcesShadowStaleOnes(t *testing.T) {
	st, _ := topoStore("rrA", "rrB")
	syncFrom(st, "rrA", 0, lspHeader(frag(sys1, 0), 5, "node-01", ""))
	syncFrom(st, "rrB", 1,
		lspHeader(frag(sys1, 0), 5, "node-01", ""),
		lspHeader(frag(sys2, 0), 5, "node-02", ""))
	st.SetStream("rrB", semantic.DomainLSDB, gnmi.StreamDisconnected, nil, at(2))

	topo := topology(t, st)
	var got []string
	for _, n := range topo.Nodes {
		got = append(got, n.SystemID)
	}
	if slices.Contains(got, sys2) {
		t.Fatalf("sys2 should not appear from rrB's stale copy while rrA is live: %v", got)
	}
	if !slices.Contains(got, sys1) {
		t.Fatalf("sys1 missing: %v", got)
	}

	st.SetStream("rrA", semantic.DomainLSDB, gnmi.StreamDisconnected, nil, at(3))
	topo2 := topology(t, st)
	var got2 []string
	for _, n := range topo2.Nodes {
		got2 = append(got2, n.SystemID)
	}
	if !slices.Contains(got2, sys2) {
		t.Fatalf("sys2 should reappear once every source is stale: %v", got2)
	}
}

func TestTopology_labels(t *testing.T) {
	st, _ := topoStore("rr1")
	syncFrom(st, "rr1", 0,
		lspHeader(frag(sys1, 0), 1, "", ""), lspSRGB(frag(sys1, 0), 65536, 900000),
		lspPrefixSID(frag(sys1, 0), "192.0.2.15/32", "7", "NODE"),               // base + index
		lspPrefixSID(frag(sys1, 0), "192.0.2.16/32", "16005", "VALUE", "LOCAL"), // the value
		lspPrefixSID(frag(sys1, 0), "192.0.2.17/32", "65536", "NODE"),           // index not below the range
		lspReach(frag(sys1, 0), sys2, 10, "", "", "19"),                         // VALUE: the value
		[]semantic.Observation{lo(2, frag(sys1, 0), semantic.LSDBAdjSIDFlags, sys2, "", "23", []string{"LOCAL"})},
		lspHeader(frag(sys2, 0), 1, "", ""), lspSRGB(frag(sys2, 0), 65536, 900000, 1000, 16000),
		lspPrefixSID(frag(sys2, 0), "192.0.2.18/32", "7", "NODE"), // two blocks
		lspHeader(frag(sys3, 0), 1, "", ""),
		lspPrefixSID(frag(sys3, 0), "192.0.2.19/32", "7", "NODE")) // no SRGB

	topo := topology(t, st)
	label := func(l *uint64) string {
		if l == nil {
			return "null"
		}
		return fmt.Sprint(*l)
	}
	var got []string
	for _, n := range topo.Nodes {
		for _, p := range n.PrefixSIDs {
			got = append(got, fmt.Sprintf("%s index %d label %s", p.Prefix, p.Index, label(p.Label)))
		}
	}
	for _, l := range topo.Links {
		for _, a := range l.A.AdjSIDs {
			got = append(got, fmt.Sprintf("adj %d label %s", a.Value, label(a.Label)))
		}
	}
	want := strings.Join([]string{
		"192.0.2.15/32 index 7 label 900007",
		"192.0.2.16/32 index 16005 label 16005",
		"192.0.2.17/32 index 65536 label null",
		"192.0.2.18/32 index 7 label null",
		"192.0.2.19/32 index 7 label null",
		"adj 19 label 19",
		"adj 23 label null",
	}, "\n")
	if g := strings.Join(got, "\n"); g != want {
		t.Fatalf("labels\n got\n%s\nwant\n%s", g, want)
	}
	if g := js(topo.Nodes[1].SRGB); g != `[{"Base":16000,"Range":1000},{"Base":900000,"Range":65536}]` {
		t.Fatalf("two-block SRGB = %s", g)
	}
}

func TestTopology_linksBothEndsIdentified_andOneWay(t *testing.T) {
	st, _ := topoStore("rr1")
	syncFrom(st, "rr1", 0,
		lspHeader(frag(sys1, 0), 1, "node-01", ""), // advertises nobody
		lspHeader(frag(sys2, 0), 1, "node-02", ""),
		lspReach(frag(sys2, 0), sys1, 10, "192.0.2.59", "192.0.2.58", "20"),
		lspReach(frag(sys2, 0), sys3, 5, "192.0.2.68", "192.0.2.69", "21"),
		lspHeader(frag(sys3, 0), 1, "node-03", ""),
		lspReach(frag(sys3, 0), sys2, 5, "192.0.2.69", "192.0.2.68", "22"))

	topo := topology(t, st)
	flags := []string{"VALUE", "LOCAL"}
	want := []ISISLink{
		{Level: 2,
			A: ISISLinkEnd{SystemID: sys1, Hostname: "node-01"},
			B: ISISLinkEnd{SystemID: sys2, Hostname: "node-02", Metric: u64(10), Addresses: []string{"192.0.2.59"}, NeighborAddresses: []string{"192.0.2.58"},
				AdjSIDs: []AdjSID{{Value: 20, Label: u64(20), Flags: flags}}}},
		{Level: 2, TwoWay: true,
			A: ISISLinkEnd{SystemID: sys2, Hostname: "node-02", Metric: u64(5), Addresses: []string{"192.0.2.68"}, NeighborAddresses: []string{"192.0.2.69"},
				AdjSIDs: []AdjSID{{Value: 21, Label: u64(21), Flags: flags}}},
			B: ISISLinkEnd{SystemID: sys3, Hostname: "node-03", Metric: u64(5), Addresses: []string{"192.0.2.69"}, NeighborAddresses: []string{"192.0.2.68"},
				AdjSIDs: []AdjSID{{Value: 22, Label: u64(22), Flags: flags}}}},
	}
	if js(topo.Links) != js(want) {
		t.Fatalf("links\n got %s\nwant %s", js(topo.Links), js(want))
	}
}

func TestTopology_skipsPseudonodes(t *testing.T) {
	st, _ := topoStore("rr1")
	pn := sys1 + ".01-00" // sys1 as the DIS of a LAN
	syncFrom(st, "rr1", 0,
		lspHeader(frag(sys2, 0), 1, "", ""),
		lspHeader(frag(sys1, 0), 1, "", ""),
		lspHeader(pn, 1, "node-lan", ""), lspReach(pn, sys2, 0, "", ""), lspReach(pn, sys3, 0, "", ""),
		[]semantic.Observation{lo(1, frag(sys2, 0), semantic.LSDBSequence, "", "", "", uint64(1))})

	topo := topology(t, st)
	var got []string
	for _, n := range topo.Nodes {
		got = append(got, fmt.Sprintf("%d/%s %q", n.Level, n.SystemID, n.Hostname))
	}
	if g, w := strings.Join(got, " "), `1/`+sys2+` "" 2/`+sys1+` "" 2/`+sys2+` ""`; g != w || len(topo.Links) != 0 {
		t.Fatalf("nodes = %s, want %s; links = %s, want none", g, w, js(topo.Links))
	}
}

// The neighbour's hostname is joined from any LSDB source, under the lock the
// read or the Apply already holds: reads and writes race here under -race.
func TestAdjacencies_neighborHostnameFromLSDB(t *testing.T) {
	st, sk := topoStore("rr1")
	syncFrom(st, "rr1", 0, lspHeader(frag(sys2, 0), 1, "node-02", ""))
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamConnected, nil, at(1))

	var wg sync.WaitGroup
	for i := range 50 {
		wg.Go(func() { st.Apply(from("rr1", lspHeader(frag(sys3, 0), uint64(i+1), "node-03", ""))) })
		wg.Go(func() { st.Apply(adjacency("et-0/0/1.0", 2, sys2, "UP", 1)) })
		wg.Go(func() { st.Adjacencies("leaf01"); st.AllAdjacencies(); st.Topology() })
	}
	wg.Wait()
	st.Apply(adjacency("et-0/0/2.0", 2, sys9, "UP", 2)) // in no LSDB

	host := func(a ISISAdjacency) string {
		if a.NeighborHostname == nil {
			return a.SystemID + "=nil"
		}
		return a.SystemID + "=" + *a.NeighborHostname
	}
	want := sys2 + "=node-02 " + sys9 + "=nil"
	for name, as := range map[string][]ISISAdjacency{"Adjacencies": adjacencies(t, st), "AllAdjacencies": st.AllAdjacencies()} {
		var got []string
		for _, a := range as {
			got = append(got, host(a))
		}
		if g := strings.Join(got, " "); g != want {
			t.Fatalf("%s: %s, want %s", name, g, want)
		}
	}

	// Every isis_update carries it: Apply's, and reconcile's disappeared.
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamSynced, nil, at(3))
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamConnected, nil, at(4))
	st.Apply(adjacency("et-0/0/2.0", 2, sys9, "UP", 4))
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamSynced, nil, at(5))
	var events []string
	for _, e := range sk.events {
		if e.Kind == ISISUpdate && e.Change != "" {
			events = append(events, e.Change+" "+host(*e.Adjacency))
		}
	}
	if g, w := strings.Join(events, ", "), "appeared "+sys2+"=node-02, appeared "+sys9+"=nil, disappeared "+sys2+"=node-02"; g != w {
		t.Fatalf("isis_update events: %s, want %s", g, w)
	}
}

// lsdbFixture loads a real gNMI capture and normalizes every response for
// device, mirroring semantic.normalizeAll (unexported there, so state gets
// its own copy) since a Store-level test needs the resulting observations,
// not just semantic.Result.
func lsdbFixture(t *testing.T, platform, device, name string) (obs []semantic.Observation, unmapped, decodeErrors int) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", platform, name))
	if err != nil {
		t.Fatal(err)
	}
	var raw []json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		t.Fatal(err)
	}
	for _, r := range raw {
		resp := &gnmipb.SubscribeResponse{}
		if err := protojson.Unmarshal(r, resp); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		res := semantic.Normalize(device, resp, t0)
		obs = append(obs, res.Observations...)
		unmapped += res.Unmapped
		decodeErrors += res.DecodeErrors
	}
	return
}

// adjValues is an end's adj-SID values, sorted.
func adjValues(end ISISLinkEnd) []uint64 {
	vs := make([]uint64, len(end.AdjSIDs))
	for i, a := range end.AdjSIDs {
		vs[i] = a.Value
	}
	slices.Sort(vs)
	return vs
}

// nodeByID finds a node by system-id, failing the test if absent.
func nodeByID(t *testing.T, nodes []ISISNode, id string) ISISNode {
	t.Helper()
	for _, n := range nodes {
		if n.SystemID == id {
			return n
		}
	}
	t.Fatalf("no node %s in %s", id, js(nodes))
	return ISISNode{}
}

// linkBetween finds the undirected link A=a, B=b, failing the test if absent.
func linkBetween(t *testing.T, links []ISISLink, a, b string) ISISLink {
	t.Helper()
	for _, l := range links {
		if l.A.SystemID == a && l.B.SystemID == b {
			return l
		}
	}
	t.Fatalf("no link %s<->%s", a, b)
	return ISISLink{}
}

// TestNormalize_junosLSDBFixture_toTopology feeds the real, sanitized
// lab-rr-001 on-change LSDB capture through a store (Connected, the fixture,
// Synced) and checks the resulting topology against the facts
// read from that capture by hand.
func TestNormalize_junosLSDBFixture_toTopology(t *testing.T) {
	obs, unmapped, decodeErrors := lsdbFixture(t, "juniper-junos-23.4R2-S4.11", "lab-rr-001", "isis-lsdb-onchange.json")
	if decodeErrors != 0 {
		t.Fatalf("decode errors = %d, want 0", decodeErrors)
	}
	// Includes the 7 empty-prefix orphans (leaf-lists whose notification
	// carries no shared prefix, so they arrive with no LSP to attach to),
	// plus every TLV/sub-TLV type leaf and LSP-header field the model
	// doesn't carry.
	if unmapped != 1316 {
		t.Fatalf("unmapped = %d, want 1316 (includes the 7 orphans)", unmapped)
	}

	st, _ := topoStore("lab-rr-001")
	syncFrom(st, "lab-rr-001", 0, obs)

	topo := topology(t, st)
	if len(topo.Nodes) != 6 {
		t.Fatalf("nodes = %d, want 6: %s", len(topo.Nodes), js(topo.Nodes))
	}

	// Every node shares the same SRGB, and each node-SID label is 900000 + index.
	nodeSIDs := map[string]uint64{
		"0000.0000.0001": 900007, "0000.0000.0002": 900128, "0000.0000.0003": 900129,
		"0000.0000.0014": 900131, "0000.0000.0017": 900130, "0000.0000.0035": 901312,
	}
	for _, n := range topo.Nodes {
		if js(n.SRGB) != `[{"Base":900000,"Range":65536}]` {
			t.Fatalf("%s SRGB = %s, want 900000/65536", n.SystemID, js(n.SRGB))
		}
		want, ok := nodeSIDs[n.SystemID]
		if !ok {
			t.Fatalf("unexpected node %s", n.SystemID)
		}
		if len(n.PrefixSIDs) != 1 || n.PrefixSIDs[0].Index != want-900000 || js(n.PrefixSIDs[0].Label) != fmt.Sprint(want) {
			t.Fatalf("%s prefix-SID = %s, want index %d label %d (900000 + index)", n.SystemID, js(n.PrefixSIDs), want-900000, want)
		}
	}

	// The Arista border leaf: its hostname arrived as an orphan, so it stays
	// unknown, and OpenConfig never gave it sr-algorithms (Junos did).
	arista := nodeByID(t, topo.Nodes, "0000.0000.0035")
	if arista.Hostname != "" {
		t.Fatalf("Arista hostname = %q, want unknown", arista.Hostname)
	}
	if len(arista.SRAlgorithms) != 0 {
		t.Fatalf("Arista sr_algorithms = %v, want none", arista.SRAlgorithms)
	}

	l23 := linkBetween(t, topo.Links, "0000.0000.0002", "0000.0000.0003")
	if !l23.TwoWay || js(adjValues(l23.A)) != "[34,36]" || js(adjValues(l23.B)) != "[23,32]" {
		t.Fatalf("0000.0000.0002<->0000.0000.0003 = %s, want two-way, A{34,36} B{23,32}", js(l23))
	}

	// 0000.0000.0014's adjacency to 0000.0000.0017 spans -00 (18) and -01 (30).
	l45 := linkBetween(t, topo.Links, "0000.0000.0014", "0000.0000.0017")
	if !l45.TwoWay || js(adjValues(l45.A)) != "[18,30]" || js(adjValues(l45.B)) != "[35,36]" {
		t.Fatalf("0000.0000.0014<->0000.0000.0017 = %s, want two-way, A{18,30} merged across fragments, B{35,36}", js(l45))
	}

	// The other 4 two-way links, each single-fragment.
	for _, want := range []struct {
		a, b         string
		aSIDs, bSIDs string
	}{
		{"0000.0000.0001", "0000.0000.0002", "[19]", "[20]"},
		{"0000.0000.0001", "0000.0000.0003", "[21]", "[24]"},
		{"0000.0000.0002", "0000.0000.0014", "[40]", "[21]"},
		{"0000.0000.0003", "0000.0000.0017", "[34]", "[17]"},
	} {
		l := linkBetween(t, topo.Links, want.a, want.b)
		if !l.TwoWay || js(adjValues(l.A)) != want.aSIDs || js(adjValues(l.B)) != want.bSIDs {
			t.Fatalf("%s<->%s = %s, want two-way, A%s B%s", want.a, want.b, js(l), want.aSIDs, want.bSIDs)
		}
	}
}

func TestTopology_reconnectingUnsyncedLSDBSourceExcludedWhenSyncedSourceExists(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	for _, name := range []string{"srcA", "srcB"} {
		st.AddDevice(Device{Name: name, Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainLSDB}})
		st.SetStream(name, semantic.DomainLSDB, gnmi.StreamConnected, nil, at(0))
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainLSDB, Device: name, Field: semantic.LSDBSequence, Uint: 1, Extra: &semantic.Scope{Level: 2, LSP: "0000.0000.0001.00-00"}, RecvTS: at(1)},
			{Domain: semantic.DomainLSDB, Device: name, Field: semantic.LSDBSequence, Uint: 1, Extra: &semantic.Scope{Level: 2, LSP: "0000.0000.0099.00-00"}, RecvTS: at(1)},
		})
		st.SetStream(name, semantic.DomainLSDB, gnmi.StreamSynced, nil, at(2))
	}

	// srcB disconnects; meanwhile 0000.0000.0099 is purged from live synced srcA.
	st.SetStream("srcB", semantic.DomainLSDB, gnmi.StreamDisconnected, nil, at(3))
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLSDB, Device: "srcA", Delete: true, Extra: &semantic.Scope{Level: 2, LSP: "0000.0000.0099.00-00"}, RecvTS: at(4)},
	})

	// srcB reconnects and receives its first LSP update (making srcB Live && !Synced while its
	// old committed copy still holds the purged node 0000.0000.0099).
	st.SetStream("srcB", semantic.DomainLSDB, gnmi.StreamConnected, nil, at(5))
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLSDB, Device: "srcB", Field: semantic.LSDBSequence, Uint: 2, Extra: &semantic.Scope{Level: 2, LSP: "0000.0000.0001.00-00"}, RecvTS: at(6)},
	})

	topo := st.Topology()
	for _, n := range topo.Nodes {
		if n.SystemID == "0000.0000.0099" {
			t.Fatalf("reconnecting unsynced srcB leaked purged node 0000.0000.0099 while srcA is live+synced: %+v", topo.Nodes)
		}
	}

	// Fallback: when srcA also disconnects (no Live && Synced source exists), committed copies remain visible.
	st.SetStream("srcA", semantic.DomainLSDB, gnmi.StreamDisconnected, nil, at(7))
	fallback := st.Topology()
	if len(fallback.Nodes) == 0 {
		t.Fatalf("fallback topology empty when no synced source exists")
	}
}

func TestStore_hostnamesCache_reusesAndInvalidatesOnLSDBTransitions(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "srcA", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainLSDB}})
	st.SetStream("srcA", semantic.DomainLSDB, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLSDB, Device: "srcA", Field: semantic.LSDBHostname, Strs: []string{"rtr-a"}, Extra: &semantic.Scope{Level: 2, LSP: "0000.0000.0001.00-00"}, RecvTS: at(1)},
	})
	st.SetStream("srcA", semantic.DomainLSDB, gnmi.StreamSynced, nil, at(2))

	m1 := st.hostnames()
	m2 := st.hostnames()
	if m1["0000.0000.0001"] != "rtr-a" {
		t.Fatalf("hostnames = %v, want rtr-a", m1)
	}
	if reflect.ValueOf(m1).Pointer() != reflect.ValueOf(m2).Pointer() {
		t.Fatalf("hostnames() rebuilt map on unchanged LSDB instead of returning cached map")
	}

	// Post-sync LSP hostname update must invalidate cache.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLSDB, Device: "srcA", Field: semantic.LSDBHostname, Strs: []string{"rtr-a-renamed"}, Extra: &semantic.Scope{Level: 2, LSP: "0000.0000.0001.00-00"}, RecvTS: at(3)},
	})
	m3 := st.hostnames()
	if m3["0000.0000.0001"] != "rtr-a-renamed" {
		t.Fatalf("hostnames after post-sync update = %v, want rtr-a-renamed", m3)
	}
}
