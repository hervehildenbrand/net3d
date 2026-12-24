package state

import (
	"fmt"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

// twoLeaves builds leaf01 (chassis ...aa:01) and leaf02 (chassis ...aa02) with their identities known.
// leaf02 advertises its own id in the dotted form IOS XR uses, the neighbours who see it
// report the colon form: the join must not depend on the notation.
func twoLeaves() *Store {
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, &sink{})
	for _, d := range []string{"leaf01", "leaf02"} {
		st.AddDevice(Device{Name: d, Platform: "arista-eos", Address: "192.0.2.1:6030", Capacity: gigCapacity})
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Field: semantic.LLDPLocalChassisID, Str: "AA:AA:AA:AA:AA:01", RecvTS: at(0)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Field: semantic.LLDPLocalSystemName, Str: "leaf01", RecvTS: at(0)},
		{Domain: semantic.DomainLLDP, Device: "leaf02", Field: semantic.LLDPLocalChassisID, Str: "aaaa.aaaa.aa02", RecvTS: at(0)},
		{Domain: semantic.DomainLLDP, Device: "leaf02", Field: semantic.LLDPLocalSystemName, Str: "leaf02", RecvTS: at(0)},
	})
	return st
}

func neighborOn(st *Store, dev, local, ocID, chassis, portIDType, port, name string, sec float64) {
	o := func(f semantic.Field, v string) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainLLDP, Device: dev, Interface: local, NeighborKey: ocID, Field: f, Str: v, DeviceTS: at(sec), RecvTS: at(sec)}
	}
	st.Apply([]semantic.Observation{o(semantic.LLDPChassisID, chassis), o(semantic.LLDPPortID, port), o(semantic.LLDPPortIDType, portIDType), o(semantic.LLDPSystemName, name)})
}

func TestLinks_confirmedPairOnce_halfLinks_andReverseResolution(t *testing.T) {
	st := twoLeaves()
	// leaf01 Ethernet1 <-> leaf02 Ethernet2, seen from both sides, chassis ids in different case.
	neighborOn(st, "leaf01", "Ethernet1", "1", "aa:aa:aa:aa:aa:02", "INTERFACE_NAME", "Ethernet2", "leaf02", 1)
	neighborOn(st, "leaf02", "Ethernet2", "1", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet1", "leaf01", 1)
	// leaf01 Management1 -> an unmonitored OOB switch.
	neighborOn(st, "leaf01", "Management1", "2", "cc:cc:cc:cc:cc:cc", "INTERFACE_NAME", "Ethernet1/21", "oob-switch01", 1)
	// leaf02 Ethernet3 -> leaf01, advertised with a MAC port id; leaf01 sees it back on Ethernet3 (reverse resolution), and it is confirmed.
	neighborOn(st, "leaf02", "Ethernet3", "2", "aa:aa:aa:aa:aa:01", "MAC_ADDRESS", "aa:aa:aa:aa:aa:31", "leaf01", 1)
	neighborOn(st, "leaf01", "Ethernet3", "3", "aa:aa:aa:aa:aa:02", "INTERFACE_NAME", "Ethernet3", "leaf02", 1)
	// leaf01 Ethernet4 -> leaf02 Ethernet4, seen from leaf01 only: monitored far end, unconfirmed.
	neighborOn(st, "leaf01", "Ethernet4", "4", "aa:aa:aa:aa:aa:02", "INTERFACE_NAME", "Ethernet4", "leaf02", 1)

	links := st.Links()
	type key struct{ a, ai, b, bi string }
	got := map[key]Link{}
	for _, l := range links {
		got[key{l.A.Device, l.A.Interface, l.B.Device, l.B.Interface}] = l
	}
	if len(links) != 4 {
		t.Fatalf("links = %d: %+v", len(links), links)
	}
	if l, ok := got[key{"leaf01", "Ethernet1", "leaf02", "Ethernet2"}]; !ok || !l.Confirmed || l.State != Present || l.B.SystemName != "leaf02" || l.A.ChassisID != "AA:AA:AA:AA:AA:01" {
		t.Fatalf("confirmed pair: %+v (all %+v)", l, links)
	}
	if _, dup := got[key{"leaf02", "Ethernet2", "leaf01", "Ethernet1"}]; dup {
		t.Fatal("confirmed pair reported twice")
	}
	if l, ok := got[key{"leaf01", "Management1", "", ""}]; !ok || l.Confirmed || l.B.SystemName != "oob-switch01" || l.B.PortID != "Ethernet1/21" || l.B.ChassisID != "cc:cc:cc:cc:cc:cc" {
		t.Fatalf("half link: %+v", l)
	}
	if l, ok := got[key{"leaf01", "Ethernet3", "leaf02", "Ethernet3"}]; !ok || !l.Confirmed {
		t.Fatalf("reverse-resolved MAC port id: %+v", l)
	}
	if l, ok := got[key{"leaf01", "Ethernet4", "leaf02", "Ethernet4"}]; !ok || l.Confirmed {
		t.Fatalf("one-sided monitored link: %+v", l)
	}
	if links[0].A.Device != "leaf01" || links[0].A.Interface != "Ethernet1" {
		t.Fatalf("not sorted by A: %+v", links[0].A)
	}
}

func TestLinks_removedNeighbourKeepsStateAndNoIdentityMeansNoJoin(t *testing.T) {
	st := twoLeaves()
	neighborOn(st, "leaf01", "Ethernet1", "1", "aa:aa:aa:aa:aa:02", "INTERFACE_NAME", "Ethernet2", "leaf02", 1)
	neighborOn(st, "leaf02", "Ethernet2", "1", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet1", "leaf01", 1)
	// Withdrawn on both sides: still one link, still one entry.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainLLDP, Device: "leaf02", Interface: "Ethernet2", NeighborKey: "1", Delete: true, RecvTS: at(2)},
	})
	links := st.Links()
	if len(links) != 1 || links[0].State != Removed || links[0].B.Device != "leaf02" {
		t.Fatalf("removed link: %+v", links)
	}
	// A device without a known chassis id can be seen but never resolved.
	st.AddDevice(Device{Name: "leaf03", Platform: "openconfig", Address: "192.0.2.3:6030", Capacity: gigCapacity})
	neighborOn(st, "leaf01", "Ethernet5", "5", "dd:dd:dd:dd:dd:dd", "INTERFACE_NAME", "Ethernet1", "leaf03", 3)
	// leaf03's own identity has not arrived yet, but the chassis id it reports is
	// leaf01's: the far device resolves, the adjacency stays unconfirmed.
	neighborOn(st, "leaf03", "Ethernet1", "1", "aa:aa:aa:aa:aa:01", "INTERFACE_NAME", "Ethernet7", "leaf01", 3)
	byA := map[string]Link{}
	for _, l := range st.Links() {
		byA[l.A.Device+" "+l.A.Interface] = l
	}
	if l, ok := byA["leaf01 Ethernet5"]; !ok || l.B.Device != "" {
		t.Fatalf("joined by system name, which is not identity: %+v (present=%v)", l, ok)
	}
	if l, ok := byA["leaf03 Ethernet1"]; !ok || l.B.Device != "leaf01" || l.Confirmed {
		t.Fatalf("far device resolves from its chassis id alone: %+v (present=%v)", l, ok)
	}
}

func TestLinks_removedEntryKeepsPortIDInterfaceWhenFarHasNoMirror(t *testing.T) {
	st := twoLeaves()
	// leaf01 Ethernet1 moved from leaf02 Ethernet2 to Ethernet5, and leaf02's own
	// retained REMOVED entry has already expired: only its live entry is left.
	neighborOn(st, "leaf01", "Ethernet1", "1", "aa:aa:aa:aa:aa:02", "INTERFACE_NAME", "Ethernet2", "leaf02", 1)
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Delete: true, RecvTS: at(2)}})
	neighborOn(st, "leaf01", "Ethernet1", "2", "aa:aa:aa:aa:aa:02", "INTERFACE_NAME", "Ethernet5", "leaf02", 3)
	neighborOn(st, "leaf02", "Ethernet5", "2", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet1", "leaf01", 3)

	links := st.Links()
	if len(links) != 2 {
		t.Fatalf("links = %d: %+v", len(links), links)
	}
	// Same A, ordered by the far port id: the withdrawn Ethernet2 entry, then the live one.
	gone, live := links[0], links[1]
	if gone.B.Interface != "Ethernet2" || gone.State != Removed || gone.Confirmed {
		t.Fatalf("a named port id must never pair with a far entry on another interface: %+v", gone)
	}
	if live.B.Interface != "Ethernet5" || live.State != Present || !live.Confirmed {
		t.Fatalf("the live pair: %+v", live)
	}
}

func TestLinks_namedPortIDPairsOnlyWithTheFarEntryItNames(t *testing.T) {
	st := twoLeaves()
	// The cable moved from leaf02 Ethernet2 to Ethernet5; the old entry is retained
	// REMOVED. leaf01 Ethernet1 names Ethernet5, so the retained Ethernet2 entry is
	// not a candidate at all: nothing has to rank two mirroring entries here.
	neighborOn(st, "leaf02", "Ethernet2", "1", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet1", "leaf01", 1)
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf02", Interface: "Ethernet2", NeighborKey: "1", Delete: true, RecvTS: at(2)}})
	neighborOn(st, "leaf02", "Ethernet5", "2", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet1", "leaf01", 3)
	neighborOn(st, "leaf01", "Ethernet1", "1", "aa:aa:aa:aa:aa:02", "INTERFACE_NAME", "Ethernet5", "leaf02", 3)

	links := st.Links()
	// The live pair, emitted once from leaf01; and the withdrawn adjacency, which
	// the live entry does not mirror back, still listed with its own far interface.
	if len(links) != 2 {
		t.Fatalf("links = %d: %+v", len(links), links)
	}
	live, gone := links[0], links[1] // sorted by A: leaf01 before leaf02
	if live.A.Device != "leaf01" || live.A.Interface != "Ethernet1" || live.B.Interface != "Ethernet5" || !live.Confirmed || live.State != Present {
		t.Fatalf("a named port id pairs only with the interface it names: %+v", live)
	}
	if gone.A.Device != "leaf02" || gone.A.Interface != "Ethernet2" || gone.B.Interface != "Ethernet1" || gone.Confirmed || gone.State != Removed {
		t.Fatalf("withdrawn adjacency must survive the deduplication: %+v", gone)
	}
}

func TestLinks_recabledPortListsBothFarInterfaces(t *testing.T) {
	st := twoLeaves()
	// leaf01 Ethernet1 was cabled to leaf02 Ethernet2, then moved to Ethernet5:
	// both ends keep the withdrawn entry next to the live one.
	neighborOn(st, "leaf01", "Ethernet1", "1", "aa:aa:aa:aa:aa:02", "INTERFACE_NAME", "Ethernet2", "leaf02", 1)
	neighborOn(st, "leaf02", "Ethernet2", "1", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet1", "leaf01", 1)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainLLDP, Device: "leaf02", Interface: "Ethernet2", NeighborKey: "1", Delete: true, RecvTS: at(2)},
	})
	neighborOn(st, "leaf01", "Ethernet1", "2", "aa:aa:aa:aa:aa:02", "INTERFACE_NAME", "Ethernet5", "leaf02", 3)
	neighborOn(st, "leaf02", "Ethernet5", "2", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet1", "leaf01", 3)

	links := st.Links()
	if len(links) != 2 {
		t.Fatalf("links = %d: %+v", len(links), links)
	}
	// Sorted by B.ChassisID+B.PortID within the interface: the old pair first.
	gone, live := links[0], links[1]
	if gone.B.Interface != "Ethernet2" || gone.State != Removed || gone.Confirmed {
		t.Fatalf("the withdrawn pair must keep its own far interface: %+v", gone)
	}
	if live.B.Interface != "Ethernet5" || live.State != Present || !live.Confirmed {
		t.Fatalf("the live pair: %+v", live)
	}
}

func TestLinks_macPortIDPairsWithTheLiveFarEntryNotTheWithdrawnOne(t *testing.T) {
	st := twoLeaves()
	// leaf01 Ethernet3 advertises a MAC as its port id, so only leaf02's entries can
	// name an interface. The cable moved from leaf02 Ethernet3 to Ethernet7, and both
	// of leaf02's entries name leaf01 Ethernet3: both mirror leaf01's live adjacency,
	// so only the state tells them apart.
	neighborOn(st, "leaf01", "Ethernet3", "1", "aa:aa:aa:aa:aa:02", "MAC_ADDRESS", "aa:aa:aa:aa:aa:32", "leaf02", 1)
	neighborOn(st, "leaf02", "Ethernet3", "1", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet3", "leaf01", 1)
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf02", Interface: "Ethernet3", NeighborKey: "1", Delete: true, RecvTS: at(2)}})
	neighborOn(st, "leaf02", "Ethernet7", "2", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet3", "leaf01", 3)

	links := st.Links()
	if len(links) != 2 {
		t.Fatalf("links = %d: %+v", len(links), links)
	}
	live, gone := links[0], links[1] // sorted by A: leaf01 before leaf02
	if live.A.Device != "leaf01" || live.A.Interface != "Ethernet3" || live.B.Device != "leaf02" || live.B.Interface != "Ethernet7" || !live.Confirmed || live.State != Present {
		t.Fatalf("the live far entry must win over the withdrawn one that names the same port: %+v", live)
	}
	if gone.A.Device != "leaf02" || gone.A.Interface != "Ethernet3" || gone.B.Interface != "Ethernet3" || gone.Confirmed || gone.State != Removed {
		t.Fatalf("withdrawn adjacency listed once, on its own: %+v", gone)
	}
}

// linksBruteForce is the reference O(neighbors^2) oracle matching Links()'s
// original scan semantics for differential equivalence testing.
func linksBruteForce(s *Store) []Link {
	type devSnap struct {
		name      string
		lldp      LocalLLDP
		neighbors []*neighbor
	}
	devs := s.sortedDevices()
	snaps := make([]*devSnap, 0, len(devs))
	for _, dev := range devs {
		dev.mu.RLock()
		if dev.removed {
			dev.mu.RUnlock()
			continue
		}
		var ns []*neighbor
		if ls := domainStoreOf[*lldpStore](dev, semantic.DomainLLDP); ls != nil {
			for _, n := range ls.neighbors {
				cp := *n
				ns = append(ns, &cp)
			}
		}
		snaps = append(snaps, &devSnap{name: dev.Name, lldp: dev.lldp, neighbors: ns})
		dev.mu.RUnlock()
	}
	byChassis := map[string]*devSnap{}
	for _, dev := range snaps {
		id := chassisKey(dev.lldp.ChassisID)
		if id == "" {
			continue
		}
		if _, dup := byChassis[id]; dup {
			byChassis[id] = nil
		} else {
			byChassis[id] = dev
		}
	}
	refBestReverse := func(far *devSnap, ourKey string, n *neighbor) *neighbor {
		var best *neighbor
		for _, m := range far.neighbors {
			if chassisKey(m.ChassisID) != ourKey || !mirrors(n, m) {
				continue
			}
			if best == nil || preferable(m, best, n.NeighborState) {
				best = m
			}
		}
		return best
	}
	var out []Link
	for _, dev := range snaps {
		ourKey := chassisKey(dev.lldp.ChassisID)
		for _, n := range dev.neighbors {
			l := Link{
				A:        LinkEnd{Device: dev.name, Interface: n.LocalInterface, ChassisID: dev.lldp.ChassisID, SystemName: dev.lldp.SystemName},
				B:        LinkEnd{ChassisID: n.ChassisID, PortID: n.PortID, SystemName: n.RemoteSystemName},
				State:    n.NeighborState,
				LastSeen: n.LastSeen,
			}
			farKey := chassisKey(n.ChassisID)
			if far := byChassis[farKey]; far != nil {
				l.B.Device = far.name
				if n.PortIDType == "INTERFACE_NAME" {
					l.B.Interface = n.PortID
				}
				if byChassis[ourKey] == dev {
					if rev := refBestReverse(far, ourKey, n); rev != nil {
						l.B.Interface = rev.LocalInterface
						l.Confirmed = rev.NeighborState == Present && n.NeighborState == Present
						if refBestReverse(dev, farKey, rev) == n {
							a, b := [2]string{l.A.Device, l.A.Interface}, [2]string{l.B.Device, l.B.Interface}
							if b[0] < a[0] || (b[0] == a[0] && b[1] < a[1]) {
								continue
							}
						}
					}
				}
			}
			out = append(out, l)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].A.Device != out[j].A.Device {
			return out[i].A.Device < out[j].A.Device
		}
		if out[i].A.Interface != out[j].A.Interface {
			return out[i].A.Interface < out[j].A.Interface
		}
		return out[i].B.ChassisID+out[i].B.PortID < out[j].B.ChassisID+out[j].B.PortID
	})
	return out
}

func TestLinks_localReverseIndex_matchesBruteForceAndAvoidsQuadraticAllocs(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	const numDevs = 30
	chassis := make([]string, numDevs)
	for d := range numDevs {
		name := fmt.Sprintf("dev%02d", d)
		if d%2 == 0 {
			chassis[d] = fmt.Sprintf("AA:BB:CC:00:00:%02x", d)
		} else {
			chassis[d] = fmt.Sprintf("aabb.cc00.00%02x", d)
		}
		st.AddDevice(Device{Name: name, Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainLLDP}})
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainLLDP, Device: name, Field: semantic.LLDPLocalChassisID, Str: chassis[d], RecvTS: at(0)},
			{Domain: semantic.DomainLLDP, Device: name, Field: semantic.LLDPLocalSystemName, Str: name, RecvTS: at(0)},
		})
	}
	// Duplicate chassis ID pair + unknown chassis device to cover ambiguity edges.
	for _, dup := range []string{"dupA", "dupB"} {
		st.AddDevice(Device{Name: dup, Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainLLDP}})
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainLLDP, Device: dup, Field: semantic.LLDPLocalChassisID, Str: "de:ad:be:ef:00:01", RecvTS: at(0)},
		})
	}
	st.AddDevice(Device{Name: "noid", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainLLDP}})

	// Build parallel links, MAC<->IFNAME, MAC<->MAC, one-sided, unmonitored, and re-cabled withdrawn pairs.
	for d := range numDevs {
		devName := fmt.Sprintf("dev%02d", d)
		for k := 1; k <= 6; k++ {
			far := (d + k) % numDevs
			farName := fmt.Sprintf("dev%02d", far)
			pA := fmt.Sprintf("Ethernet%d", 2*k-1)
			pB := fmt.Sprintf("Ethernet%d", 2*k)
			neighborOn(st, devName, pA, fmt.Sprintf("%d", 2*k-1), strings.ToLower(chassis[far]), "INTERFACE_NAME", pB, farName, 1)
			pType, pVal := "INTERFACE_NAME", pA
			if k == 6 {
				pType, pVal = "MAC_ADDRESS", fmt.Sprintf("00:11:22:33:%02x:%02x", far, d)
			}
			neighborOn(st, farName, pB, fmt.Sprintf("%d", 2*k), strings.ToUpper(chassis[d]), pType, pVal, devName, 1)
		}
		// Parallel second link to (d+1)%numDevs so byFar[ourKey] holds multiple neighbors.
		far1 := (d + 1) % numDevs
		far1Name := fmt.Sprintf("dev%02d", far1)
		neighborOn(st, devName, "Ethernet13", "13", chassis[far1], "INTERFACE_NAME", "Ethernet14", far1Name, 1)
		neighborOn(st, far1Name, "Ethernet14", "14", chassis[d], "INTERFACE_NAME", "Ethernet13", devName, 1)
		// Unmonitored neighbor + one-sided neighbor.
		neighborOn(st, devName, "Ethernet15", "15", fmt.Sprintf("ee:ee:ee:00:%02x:01", d), "INTERFACE_NAME", "eth0", "host", 1)
		neighborOn(st, devName, "Ethernet16", "16", chassis[(d+7)%numDevs], "INTERFACE_NAME", "Ethernet99", fmt.Sprintf("dev%02d", (d+7)%numDevs), 1)
	}
	// MAC<->MAC pair (unconfirmed on both sides) + re-cabled withdrawn entry + dup/noid edges.
	neighborOn(st, "dev00", "Ethernet20", "20", chassis[1], "MAC_ADDRESS", "aa:00:00:00:00:20", "dev01", 1)
	neighborOn(st, "dev01", "Ethernet20", "20", chassis[0], "MAC_ADDRESS", "aa:00:00:00:00:21", "dev00", 1)
	neighborOn(st, "dev00", "Ethernet21", "21", chassis[2], "INTERFACE_NAME", "Ethernet21", "dev02", 1)
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "dev00", Interface: "Ethernet21", NeighborKey: "21", Delete: true, RecvTS: at(2)}})
	neighborOn(st, "dev00", "Ethernet21", "22", chassis[2], "INTERFACE_NAME", "Ethernet22", "dev02", 3)
	neighborOn(st, "dev02", "Ethernet22", "22", chassis[0], "INTERFACE_NAME", "Ethernet21", "dev00", 3)
	neighborOn(st, "dupA", "Ethernet1", "1", chassis[0], "INTERFACE_NAME", "Ethernet30", "dev00", 1)
	neighborOn(st, "noid", "Ethernet1", "1", chassis[0], "INTERFACE_NAME", "Ethernet31", "dev00", 1)

	got := st.Links()
	want := linksBruteForce(st)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Links() diverged from brute-force oracle: len(got)=%d len(want)=%d", len(got), len(want))
	}

	// Regression guard: local reverse index must keep per-call allocations linear
	// in total neighbors (~490 neighbors), not O(neighbors * deg) (~20,000+ allocs).
	allocs := testing.AllocsPerRun(5, func() {
		_ = st.Links()
	})
	if allocs > 5000 {
		t.Fatalf("Links() allocated %.0f objects/op for ~490 neighbors; want <= 5000 (linear in neighbors)", allocs)
	}
}

func TestLinks_chassisKey_handlesLongAndUnicodeInputs(t *testing.T) {
	longID := strings.Repeat("AA:BB-", 20)
	wantLong := strings.Repeat("aabb", 20)
	if got := chassisKey(longID); got != wantLong {
		t.Errorf("chassisKey(long) = %q; want %q", got, wantLong)
	}
	if got := chassisKey("ÅA:BB.CC-dd"); got != "åabbccdd" {
		t.Errorf("chassisKey(unicode) = %q; want %q", got, "åabbccdd")
	}
}

func TestLLDP_byOCReuse_reconnectAndLiveRecablingUpdatesNeighborsAndLinks(t *testing.T) {
	setup := func(t *testing.T) *Store {
		t.Helper()
		st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
		for _, d := range []struct{ name, chassis string }{
			{"leaf01", "AA:AA:AA:AA:AA:01"},
			{"leaf02", "AA:AA:AA:AA:AA:02"},
			{"leaf03", "AA:AA:AA:AA:AA:03"},
		} {
			st.AddDevice(Device{Name: d.name, Platform: "arista-eos", Address: "192.0.2.1:6030", Capacity: gigCapacity, LLDPAging: false})
			st.SetStream(d.name, semantic.DomainLLDP, gnmi.StreamConnected, nil, at(0))
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainLLDP, Device: d.name, Field: semantic.LLDPLocalChassisID, Str: d.chassis, RecvTS: at(0)},
				{Domain: semantic.DomainLLDP, Device: d.name, Field: semantic.LLDPLocalSystemName, Str: d.name, RecvTS: at(0)},
			})
			st.SetStream(d.name, semantic.DomainLLDP, gnmi.StreamSynced, nil, at(0.1))
		}
		return st
	}

	t.Run("live_recabling_reusing_ocID_in_split_notifications_no_mixed_ids_no_ghost", func(t *testing.T) {
		st := setup(t)
		neighborOn(st, "leaf01", "Ethernet1", "1", "AA:AA:AA:AA:AA:02", "INTERFACE_NAME", "Ethernet2", "leaf02", 1)
		neighborOn(st, "leaf02", "Ethernet2", "1", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet1", "leaf01", 1)
		if links := st.Links(); len(links) != 1 || links[0].B.Device != "leaf02" {
			t.Fatalf("initial links = %+v, want leaf01<->leaf02", links)
		}

		// Re-cable leaf01:Ethernet1 to leaf03:Ethernet3; router reuses OC neighbor id "1" across split notifications.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPChassisID, Str: "AA:AA:AA:AA:AA:03", RecvTS: at(2)},
		})
		// Must NOT materialize bogus mixed neighbor AA:03|Ethernet2!
		ns, _ := st.NeighborsOf("leaf01", "Ethernet1")
		for _, n := range ns {
			if n.ChassisID == "AA:AA:AA:AA:AA:03" && n.PortID == "Ethernet2" {
				t.Fatalf("mixed old+new neighbor identity created: %+v", n)
			}
			if n.ChassisID == "AA:AA:AA:AA:AA:02" && n.NeighborState == Present {
				t.Fatalf("old neighbor stayed PRESENT on !LLDPAging after ocID reuse: %+v", n)
			}
		}
		// Second notification delivers new PortID + SystemName.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPPortID, Str: "Ethernet3", RecvTS: at(3)},
			{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPPortIDType, Str: "INTERFACE_NAME", RecvTS: at(3)},
			{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPSystemName, Str: "leaf03", RecvTS: at(3)},
		})
		neighborOn(st, "leaf03", "Ethernet3", "1", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet1", "leaf01", 3)
		st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf02", Interface: "Ethernet2", NeighborKey: "1", Delete: true, RecvTS: at(3)}})

		ns, _ = st.NeighborsOf("leaf01", "Ethernet1")
		var present []LLDPNeighbor
		for _, n := range ns {
			if n.NeighborState == Present {
				present = append(present, n)
			}
		}
		if len(present) != 1 || present[0].ChassisID != "AA:AA:AA:AA:AA:03" || present[0].PortID != "Ethernet3" {
			t.Fatalf("present neighbors on leaf01:Ethernet1 = %+v, want only AA:03|Ethernet3", present)
		}
		var presentLinks []Link
		for _, l := range st.Links() {
			if l.State == Present {
				presentLinks = append(presentLinks, l)
			}
		}
		if len(presentLinks) != 1 || presentLinks[0].A.Device != "leaf01" || presentLinks[0].B.Device != "leaf03" || presentLinks[0].B.Interface != "Ethernet3" || !presentLinks[0].Confirmed {
			t.Fatalf("present links after recabling = %+v, want only confirmed leaf01:Ethernet1<->leaf03:Ethernet3", presentLinks)
		}
	})

	t.Run("reconnect_reusing_ocID_replaces_neighbor_on_sync", func(t *testing.T) {
		st := setup(t)
		neighborOn(st, "leaf01", "Ethernet1", "1", "AA:AA:AA:AA:AA:02", "INTERFACE_NAME", "Ethernet2", "leaf02", 1)
		st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamDisconnected, nil, at(5))
		st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamConnected, nil, at(10))
		// After reconnect, OC id "1" now belongs to leaf03:Ethernet3.
		neighborOn(st, "leaf01", "Ethernet1", "1", "AA:AA:AA:AA:AA:03", "INTERFACE_NAME", "Ethernet3", "leaf03", 11)
		st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamSynced, nil, at(12))

		ns, _ := st.NeighborsOf("leaf01", "Ethernet1")
		var present []LLDPNeighbor
		for _, n := range ns {
			if n.NeighborState == Present {
				present = append(present, n)
			}
		}
		if len(present) != 1 || present[0].ChassisID != "AA:AA:AA:AA:AA:03" || present[0].PortID != "Ethernet3" {
			t.Fatalf("present neighbors after reconnect reuse = %+v, want only AA:03|Ethernet3", present)
		}
	})
}

func TestLinks_concurrentReadsAndWritesRaceSafe(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	for _, d := range []string{"leaf01", "leaf02"} {
		st.AddDevice(Device{Name: d, Platform: "arista-eos", Address: "192.0.2.1:6030", Capacity: gigCapacity})
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Field: semantic.LLDPLocalChassisID, Str: "AA:AA:AA:AA:AA:01", RecvTS: at(0)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Field: semantic.LLDPLocalSystemName, Str: "leaf01", RecvTS: at(0)},
		{Domain: semantic.DomainLLDP, Device: "leaf02", Field: semantic.LLDPLocalChassisID, Str: "aaaa.aaaa.aa02", RecvTS: at(0)},
		{Domain: semantic.DomainLLDP, Device: "leaf02", Field: semantic.LLDPLocalSystemName, Str: "leaf02", RecvTS: at(0)},
	})
	neighborOn(st, "leaf01", "Ethernet1", "1", "aa:aa:aa:aa:aa:02", "INTERFACE_NAME", "Ethernet2", "leaf02", 1)
	neighborOn(st, "leaf02", "Ethernet2", "1", "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", "Ethernet1", "leaf01", 1)

	var wg sync.WaitGroup
	for g := range 4 {
		wg.Go(func() {
			for iter := range 100 {
				if g%2 == 0 {
					port := fmt.Sprintf("Ethernet%d", (iter%4)+10)
					neighborOn(st, "leaf01", port, fmt.Sprintf("oc-%d", iter%4), "aa:aa:aa:aa:aa:02", "INTERFACE_NAME", port, "leaf02", float64(2+iter))
					neighborOn(st, "leaf02", port, fmt.Sprintf("oc-%d", iter%4), "AA:AA:AA:AA:AA:01", "INTERFACE_NAME", port, "leaf01", float64(2+iter))
				} else {
					links := st.Links()
					if len(links) == 0 {
						t.Errorf("Links() unexpectedly empty")
						return
					}
				}
			}
		})
	}
	wg.Wait()
}
