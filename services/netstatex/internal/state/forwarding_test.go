package state

import (
	"sync"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func newForwardingTestStore(sink Sink, devs ...Device) *Store {
	st := New(Options{
		StaleAfter:        5 * time.Second,
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
	}, sink)
	for _, d := range devs {
		if d.Domains == nil {
			d.Domains = []semantic.Domain{semantic.DomainForwarding}
		}
		st.AddDevice(d)
	}
	return st
}

func TestForwardingStore_vrfAndRouteSummaryRollup(t *testing.T) {
	var events []Event
	st := newForwardingTestStore(SinkFunc(func(e Event) { events = append(events, e) }), Device{Name: "r1", Platform: "openconfig"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

	st.SetStream("r1", semantic.DomainForwarding, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "INET", Field: semantic.FwdNIType, Str: "L3VRF", RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "INET", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "INET", Field: semantic.FwdNIRouteDistinguisher, Str: "65001:100", RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "INET", Field: semantic.FwdAFTStateSynced, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "INET", Field: semantic.FwdIPv4UnicastEntries, Uint: 800000, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "INET", Field: semantic.FwdIPv6UnicastEntries, Uint: 200000, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "INET", Field: semantic.FwdNextHopEntries, Uint: 30, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdNIType, Str: "DEFAULT_INSTANCE", RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdAFTStateSynced, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 500, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdMPLSEntries, Uint: 120, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdNextHopEntries, Uint: 10, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdMACEntries, Uint: 55, RecvTS: t0},
	})
	st.SetStream("r1", semantic.DomainForwarding, gnmi.StreamSynced, nil, t0.Add(time.Second))

	snap, ok := st.Forwarding("r1")
	if !ok {
		t.Fatal("Forwarding(r1) = false, want true")
	}
	if snap.VRFCount != 2 || len(snap.Instances) != 2 || snap.Instances[0].Name != "DEFAULT" || snap.Instances[1].Name != "INET" {
		t.Fatalf("unexpected VRF list: %+v", snap)
	}
	if snap.TotalIPv4Entries == nil || *snap.TotalIPv4Entries != 800500 ||
		snap.TotalIPv6Entries == nil || *snap.TotalIPv6Entries != 200000 ||
		snap.TotalMPLSEntries == nil || *snap.TotalMPLSEntries != 120 ||
		snap.TotalNextHops == nil || *snap.TotalNextHops != 40 {
		t.Fatalf("unexpected route totals: %+v", snap)
	}
	if snap.AllSynced == nil || !*snap.AllSynced {
		t.Fatalf("AllSynced = %v, want true", snap.AllSynced)
	}

	// Flipping one VRF to AFTStateSynced=false flips AllSynced to false.
	t1 := t0.Add(60 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "INET", Field: semantic.FwdAFTStateSynced, Bool: false, RecvTS: t1},
	})
	snap, _ = st.Forwarding("r1")
	if snap.AllSynced == nil || *snap.AllSynced {
		t.Fatalf("AllSynced after INET unsync = %v, want false", snap.AllSynced)
	}

	// IOS-XR multi-node deduplication: 0/0/CPU0 and 0/RP0/CPU0 report the same VRF; must NOT double-count.
	st.AddDevice(Device{Name: "xr1", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainForwarding}})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 356, Extra: &semantic.Scope{Key: "0/0/CPU0", AFI: "ipv4"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 356, Extra: &semantic.Scope{Key: "0/RP0/CPU0", AFI: "ipv4"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdNextHopEntries, Uint: 7, Extra: &semantic.Scope{Key: "0/0/CPU0", AFI: "ipv4"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdNextHopEntries, Uint: 7, Extra: &semantic.Scope{Key: "0/RP0/CPU0", AFI: "ipv4"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdFIBAnomalies, Uint: 2, Extra: &semantic.Scope{Key: "0/0/CPU0", AFI: "ipv4"}, RecvTS: t0},
	})
	xrSnap, ok := st.Forwarding("xr1")
	if !ok || xrSnap.TotalIPv4Entries == nil || *xrSnap.TotalIPv4Entries != 356 ||
		xrSnap.TotalNextHops == nil || *xrSnap.TotalNextHops != 7 ||
		xrSnap.FIBAnomalies == nil || *xrSnap.FIBAnomalies != 2 {
		t.Fatalf("XR deduplicated snapshot = %+v, want ipv4=356 nh=7 anom=2", xrSnap)
	}

	all := st.AllForwarding()
	if len(all) != 2 || all[0].Device != "r1" || all[1].Device != "xr1" {
		t.Fatalf("AllForwarding() = %+v", all)
	}
	var fwdEvs int
	for _, ev := range events {
		if ev.Kind == ForwardingUpdate && ev.Forwarding != nil {
			fwdEvs++
		}
	}
	if fwdEvs < 2 {
		t.Fatalf("ForwardingUpdate events = %d, want >= 2", fwdEvs)
	}
}

func TestForwardingStore_missingCountsStayNil(t *testing.T) {
	st := newForwardingTestStore(nil, Device{Name: "mx1", Platform: "juniper-junos"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "mx1", Interface: "DEFAULT", Field: semantic.FwdNIType, Str: "DEFAULT_INSTANCE", RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "mx1", Interface: "DEFAULT", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t0},
	})
	snap, ok := st.Forwarding("mx1")
	if !ok || snap.VRFCount != 1 {
		t.Fatalf("mx1 snapshot = (%+v, %v)", snap, ok)
	}
	if snap.TotalIPv4Entries != nil || snap.TotalIPv6Entries != nil || snap.TotalMPLSEntries != nil ||
		snap.TotalNextHops != nil || snap.AllSynced != nil || snap.FIBAnomalies != nil {
		t.Fatalf("missing counts must stay nil (never 0): %+v", snap)
	}
	inst := snap.Instances[0]
	if inst.IPv4UnicastEntries != nil || inst.IPv6UnicastEntries != nil || inst.MPLSEntries != nil || inst.AFTStateSynced != nil {
		t.Fatalf("instance missing counts must stay nil: %+v", inst)
	}
}

func TestForwardingStore_reconcileRemovesDeletedVRF(t *testing.T) {
	var events []Event
	st := newForwardingTestStore(SinkFunc(func(e Event) { events = append(events, e) }), Device{Name: "r1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(60 * time.Second)
	t2 := t1.Add(10 * time.Second)

	st.SetStream("r1", semantic.DomainForwarding, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "VRF_OLD", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "VRF_DEL", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t0},
	})
	// Explicit entity delete removes VRF_DEL immediately.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "VRF_DEL", Field: semantic.FwdNIEntity, Delete: true, RecvTS: t0.Add(time.Second)},
	})
	snap, _ := st.Forwarding("r1")
	if snap.VRFCount != 2 {
		t.Fatalf("after explicit delete VRFCount = %d, want 2", snap.VRFCount)
	}

	// Reconnect & resync with only DEFAULT -> Reconcile prunes VRF_OLD.
	st.SetStream("r1", semantic.DomainForwarding, gnmi.StreamConnected, nil, t1)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t1.Add(time.Second)},
	})
	st.SetStream("r1", semantic.DomainForwarding, gnmi.StreamSynced, nil, t2)
	snap, _ = st.Forwarding("r1")
	if snap.VRFCount != 1 || snap.Instances[0].Name != "DEFAULT" {
		t.Fatalf("after reconcile snapshot = %+v, want only DEFAULT", snap)
	}
	_ = events
}

func TestForwardingStore_eosNativeRouteSummaryAndVRFResolution(t *testing.T) {
	var events []Event
	st := newForwardingTestStore(SinkFunc(func(e Event) { events = append(events, e) }),
		Device{Name: "bl1", Platform: "arista-eos"},
		Device{Name: "lf436", Platform: "arista-eos"},
	)
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)

	// 1. Out-of-order: routeSummary buckets arrive BEFORE intfStatus VRF mapping,
	//    while OpenConfig NI state provides RD for VRF_A (but omits default & Management).
	st.SetStream("bl1", semantic.DomainForwarding, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "VRF_A", Field: semantic.FwdNIRouteDistinguisher, Str: "65001:141", RecvTS: t0},
		// vrfId=0 (default): 221 ospf + 290 isis + 2 martian + 7 receive = 511 real v4; 3 martian v6 = 0 real v6.
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "0", Field: semantic.FwdEOSRouteBucket, Uint: 221, Extra: &semantic.Scope{AFI: "ipv4", Key: "ospfIntraArea|2"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "0", Field: semantic.FwdEOSRouteBucket, Uint: 290, Extra: &semantic.Scope{AFI: "ipv4", Key: "isisL2|2"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "0", Field: semantic.FwdEOSRouteBucket, Uint: 2, Extra: &semantic.Scope{AFI: "ipv4", Key: "martian|1"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "0", Field: semantic.FwdEOSRouteBucket, Uint: 7, Extra: &semantic.Scope{AFI: "ipv4", Key: "receive|3"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "0", Field: semantic.FwdEOSRouteBucket, Uint: 3, Extra: &semantic.Scope{AFI: "ipv6", Key: "martian|1"}, RecvTS: t0},
		// vrfId=1 (Management): EOS 4.28 single-bucket attached=11.
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "1", Field: semantic.FwdEOSRouteBucket, Uint: 11, Extra: &semantic.Scope{AFI: "ipv4", Key: "attached|"}, RecvTS: t0},
		// vrfId=141 (VRF_A): 238 lbgp + 3 ibgp = 241 v4; 2 ibgp v6.
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "141", Field: semantic.FwdEOSRouteBucket, Uint: 238, Extra: &semantic.Scope{AFI: "ipv4", Key: "lbgp|1"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "141", Field: semantic.FwdEOSRouteBucket, Uint: 3, Extra: &semantic.Scope{AFI: "ipv4", Key: "ibgp|1"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "141", Field: semantic.FwdEOSRouteBucket, Uint: 2, Extra: &semantic.Scope{AFI: "ipv6", Key: "ibgp|1"}, RecvTS: t0},
		// Now intfStatus resolves vrfId=1 -> Management and vrfId=141 -> VRF_A.
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "Management1", Field: semantic.FwdIntfVRFName, Str: "Management", RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "Management1", Field: semantic.FwdIntfVRFID, Uint: 1, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "Vlan1318", Field: semantic.FwdIntfVRFName, Str: "VRF_A", RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "Vlan1318", Field: semantic.FwdIntfVRFID, Uint: 141, RecvTS: t0},
	})
	st.SetStream("bl1", semantic.DomainForwarding, gnmi.StreamSynced, nil, t0.Add(time.Second))

	snap, ok := st.Forwarding("bl1")
	if !ok {
		t.Fatal("Forwarding(bl1) = false, want true")
	}
	if snap.VRFCount != 3 {
		t.Fatalf("bl1 VRFCount = %d, want 3 (instances=%+v)", snap.VRFCount, snap.Instances)
	}
	if snap.TotalIPv4Entries == nil || *snap.TotalIPv4Entries != 511+11+241 {
		t.Fatalf("bl1 TotalIPv4Entries = %v, want %d", snap.TotalIPv4Entries, 511+11+241)
	}
	if snap.TotalIPv6Entries == nil || *snap.TotalIPv6Entries != 2 {
		t.Fatalf("bl1 TotalIPv6Entries = %v, want 2", snap.TotalIPv6Entries)
	}
	byName := map[string]NetworkInstanceForwarding{}
	for _, inst := range snap.Instances {
		byName[inst.Name] = inst
	}
	if byName["default"].IPv4UnicastEntries == nil || *byName["default"].IPv4UnicastEntries != 511 ||
		byName["default"].IPv6UnicastEntries == nil || *byName["default"].IPv6UnicastEntries != 0 {
		t.Fatalf("default VRF = %+v, want v4=511 v6=0", byName["default"])
	}
	if byName["VRF_A"].RouteDistinguisher != "65001:141" ||
		byName["VRF_A"].IPv4UnicastEntries == nil || *byName["VRF_A"].IPv4UnicastEntries != 241 ||
		byName["VRF_A"].IPv6UnicastEntries == nil || *byName["VRF_A"].IPv6UnicastEntries != 2 {
		t.Fatalf("VRF_A = %+v, want RD=65001:141 v4=241 v6=2", byName["VRF_A"])
	}
	if byName["Management"].IPv4UnicastEntries == nil || *byName["Management"].IPv4UnicastEntries != 11 ||
		byName["Management"].IPv6UnicastEntries != nil {
		t.Fatalf("Management = %+v, want v4=11 v6=nil", byName["Management"])
	}

	// 2. Incremental update & route-type prefix delete & VRF delete.
	t1 := t0.Add(10 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "141", Field: semantic.FwdEOSRouteBucket, Uint: 250, Extra: &semantic.Scope{AFI: "ipv4", Key: "lbgp|1"}, RecvTS: t1},
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "141", Field: semantic.FwdEOSRouteBucket, Delete: true, Extra: &semantic.Scope{AFI: "ipv4", Key: "ibgp|"}, RecvTS: t1},
	})
	snap, _ = st.Forwarding("bl1")
	if snap.TotalIPv4Entries == nil || *snap.TotalIPv4Entries != 511+11+250 {
		t.Fatalf("after incremental update/delete TotalIPv4Entries = %v, want %d", snap.TotalIPv4Entries, 511+11+250)
	}

	// 3. EOS 4.36 switch with ZERO OpenConfig NIs still exposes default + Management via AllForwarding().
	st.SetStream("lf436", semantic.DomainForwarding, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "lf436", Interface: "0", Field: semantic.FwdEOSRouteBucket, Uint: 222, Extra: &semantic.Scope{AFI: "ipv4", Key: "ospfIntraArea|2"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "lf436", Interface: "0", Field: semantic.FwdEOSRouteBucket, Uint: 3, Extra: &semantic.Scope{AFI: "ipv6", Key: "martian|1"}, RecvTS: t0},
	})
	st.SetStream("lf436", semantic.DomainForwarding, gnmi.StreamSynced, nil, t0.Add(time.Second))
	all := st.AllForwarding()
	if len(all) != 2 {
		t.Fatalf("AllForwarding() len = %d, want 2 (bl1 + lf436)", len(all))
	}
	lfSnap, ok := st.Forwarding("lf436")
	if !ok || lfSnap.VRFCount != 1 || lfSnap.TotalIPv4Entries == nil || *lfSnap.TotalIPv4Entries != 222 || lfSnap.TotalIPv6Entries == nil || *lfSnap.TotalIPv6Entries != 0 {
		t.Fatalf("lf436 snapshot = %+v, want default v4=222 v6=0", lfSnap)
	}

	// 4. OpenConfig aft-summaries takes precedence over EOS native summary if both report.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "VRF_A", Field: semantic.FwdIPv4UnicastEntries, Uint: 999, RecvTS: t1},
	})
	snap, _ = st.Forwarding("bl1")
	for _, inst := range snap.Instances {
		if inst.Name == "VRF_A" && (inst.IPv4UnicastEntries == nil || *inst.IPv4UnicastEntries != 999) {
			t.Fatalf("OC aft-summaries precedence failed: VRF_A=%+v, want 999", inst)
		}
	}

	// 5. Reconcile prunes stale EOS native vrfRouteSummary & intfStatus entries after reconnect.
	t2 := t1.Add(60 * time.Second)
	st.SetStream("bl1", semantic.DomainForwarding, gnmi.StreamConnected, nil, t2)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "bl1", Interface: "0", Field: semantic.FwdEOSRouteBucket, Uint: 100, Extra: &semantic.Scope{AFI: "ipv4", Key: "ospfIntraArea|2"}, RecvTS: t2.Add(time.Second)},
	})
	st.SetStream("bl1", semantic.DomainForwarding, gnmi.StreamSynced, nil, t2.Add(2*time.Second))
	snap, _ = st.Forwarding("bl1")
	if snap.VRFCount != 1 || snap.Instances[0].Name != "default" || snap.TotalIPv4Entries == nil || *snap.TotalIPv4Entries != 100 {
		t.Fatalf("after reconcile bl1 = %+v, want only default v4=100", snap)
	}
	_ = events
}

func TestForwardingStore_disabledDomainStaysNil(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "r1", Domains: []semantic.Domain{semantic.DomainInterface}})
	dev := st.getDevice("r1")
	if dev.stores[semantic.DomainForwarding] != nil {
		t.Fatal("disabled DomainForwarding allocated a store; want nil")
	}
	if _, ok := st.Forwarding("r1"); ok {
		t.Fatal("Store.Forwarding(r1) = true when disabled; want false")
	}
	if len(st.AllForwarding()) != 0 {
		t.Fatal("Store.AllForwarding() non-empty when disabled")
	}
}

func TestForwardingStore_concurrentAccess(t *testing.T) {
	st := newForwardingTestStore(nil, Device{Name: "r1", Platform: "openconfig"})
	base := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			ts := base.Add(time.Duration(i*60) * time.Second)
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: uint64(1000 + i), RecvTS: ts},
			})
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			if snap, ok := st.Forwarding("r1"); ok && len(snap.Instances) > 0 && snap.Instances[0].IPv4UnicastEntries != nil {
				*snap.Instances[0].IPv4UnicastEntries = 777777
			}
			_ = st.AllForwarding()
		}
	}()
	wg.Wait()

	snap, ok := st.Forwarding("r1")
	if !ok || snap.TotalIPv4Entries == nil || *snap.TotalIPv4Entries != 1059 {
		t.Fatalf("final snapshot corrupted: %+v", snap)
	}
}

func TestForwardingStore_multiNodeAnomaliesMultiAFISyncReconcileProtoAndLeafDelete(t *testing.T) {
	st := newForwardingTestStore(nil,
		Device{Name: "xr1", Platform: "cisco-iosxr"},
		Device{Name: "oc1", Platform: "openconfig"},
	)
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(60 * time.Second)
	t2 := t1.Add(10 * time.Second)

	// 1. Multi-node IOS-XR: healthy LC 0/0/CPU0 has 1000 routes & 0 anomalies;
	//    degraded LC 0/1/CPU0 has only 200 routes & 7 anomalies; 0/RSP0/CPU0 has 1000 routes & 0 anomalies.
	//    Routes pick 0/0/CPU0 (non-RSP tie-break, 1000 routes), while FIBAnomalies MUST sum across ALL nodes (7).
	st.SetStream("xr1", semantic.DomainForwarding, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 1000, Extra: &semantic.Scope{Key: "0/RSP0/CPU0", AFI: "ipv4"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 1000, Extra: &semantic.Scope{Key: "0/0/CPU0", AFI: "ipv4"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdNextHopEntries, Uint: 25, Extra: &semantic.Scope{Key: "0/0/CPU0", AFI: "ipv4"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdNextHopEntries, Uint: 10, Extra: &semantic.Scope{Key: "0/0/CPU0", AFI: "ipv6"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdFIBAnomalies, Uint: 0, Extra: &semantic.Scope{Key: "0/0/CPU0", AFI: "ipv4"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 200, Extra: &semantic.Scope{Key: "0/1/CPU0", AFI: "ipv4"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdFIBAnomalies, Uint: 7, Extra: &semantic.Scope{Key: "0/1/CPU0", AFI: "ipv4"}, RecvTS: t0},
	})
	xrSnap, ok := st.Forwarding("xr1")
	if !ok || xrSnap.TotalIPv4Entries == nil || *xrSnap.TotalIPv4Entries != 1000 ||
		xrSnap.TotalNextHops == nil || *xrSnap.TotalNextHops != 35 ||
		xrSnap.FIBAnomalies == nil || *xrSnap.FIBAnomalies != 7 {
		t.Fatalf("XR multi-node snapshot = %+v, want ipv4=1000 nh=35 anom=7", xrSnap)
	}

	// Reconnect & resync with only ipv4 on 0/0/CPU0 (no ipv6) -> Reconcile must prune stale ipv6 byProto.
	st.SetStream("xr1", semantic.DomainForwarding, gnmi.StreamConnected, nil, t1)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 1000, Extra: &semantic.Scope{Key: "0/0/CPU0", AFI: "ipv4"}, RecvTS: t1.Add(time.Second)},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdNextHopEntries, Uint: 25, Extra: &semantic.Scope{Key: "0/0/CPU0", AFI: "ipv4"}, RecvTS: t1.Add(time.Second)},
	})
	st.SetStream("xr1", semantic.DomainForwarding, gnmi.StreamSynced, nil, t2)
	xrSnap, _ = st.Forwarding("xr1")
	if xrSnap.TotalNextHops == nil || *xrSnap.TotalNextHops != 25 {
		t.Fatalf("after Reconcile pruning stale ipv6 proto, TotalNextHops = %v, want 25", xrSnap.TotalNextHops)
	}

	// 2. Multi-AFI AFTStateSynced: logical AND across ipv4 & ipv6.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "oc1", Interface: "DEFAULT", Field: semantic.FwdAFTStateSynced, Bool: true, Extra: &semantic.Scope{AFI: "ipv4"}, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "oc1", Interface: "DEFAULT", Field: semantic.FwdAFTStateSynced, Bool: false, Extra: &semantic.Scope{AFI: "ipv6"}, RecvTS: t0},
	})
	ocSnap, _ := st.Forwarding("oc1")
	if ocSnap.AllSynced == nil || *ocSnap.AllSynced || ocSnap.Instances[0].AFTStateSynced == nil || *ocSnap.Instances[0].AFTStateSynced {
		t.Fatalf("ipv4=true, ipv6=false must yield synced=false, got %+v", ocSnap)
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "oc1", Interface: "DEFAULT", Field: semantic.FwdAFTStateSynced, Bool: true, Extra: &semantic.Scope{AFI: "ipv6"}, RecvTS: t1},
	})
	ocSnap, _ = st.Forwarding("oc1")
	if ocSnap.AllSynced == nil || !*ocSnap.AllSynced || ocSnap.Instances[0].AFTStateSynced == nil || !*ocSnap.Instances[0].AFTStateSynced {
		t.Fatalf("ipv4=true, ipv6=true must yield synced=true, got %+v", ocSnap)
	}

	// 3. Leaf delete of the last leaf on a VRF prunes the empty VRF instance.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "oc1", Interface: "TEMP_VRF", Field: semantic.FwdIPv4UnicastEntries, Uint: 10, RecvTS: t1},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "oc1", Interface: "TEMP_VRF", Field: semantic.FwdIPv4UnicastEntries, Delete: true, RecvTS: t2},
	})
	ocSnap, _ = st.Forwarding("oc1")
	if ocSnap.VRFCount != 1 {
		t.Fatalf("after deleting last leaf on TEMP_VRF, VRFCount = %d, want 1", ocSnap.VRFCount)
	}
}

func TestForwardingStore_domainSnapshotSink_skipsUnchangedRefreshesAndRouteTicks(t *testing.T) {
	sink := &domainFilteredSink{wantsFull: false}
	st := newForwardingTestStore(sink, Device{Name: "r1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(60 * time.Second)
	t2 := t1.Add(60 * time.Second)

	countFwd := func() int {
		var n int
		for _, ev := range sink.events {
			if ev.Kind == ForwardingUpdate {
				n++
			}
		}
		return n
	}

	st.SetStream("r1", semantic.DomainForwarding, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdAFTStateSynced, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 500, RecvTS: t0},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "INET", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "INET", Field: semantic.FwdAFTStateSynced, Bool: true, RecvTS: t0},
	})
	if got := countFwd(); got != 0 {
		t.Fatalf("pre-sync ForwardingUpdate events = %d, want 0", got)
	}
	st.SetStream("r1", semantic.DomainForwarding, gnmi.StreamSynced, nil, t0.Add(time.Second))
	if got := countFwd(); got != 1 {
		t.Fatalf("post-sync ForwardingUpdate events = %d, want 1", got)
	}

	// Route-count changes and identical enabled/synced 60s refreshes must emit 0 events.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t1},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdAFTStateSynced, Bool: true, RecvTS: t1},
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 750, RecvTS: t1},
	})
	if got := countFwd(); got != 1 {
		t.Fatalf("after routine refresh ForwardingUpdate events = %d, want still 1", got)
	}

	// Actual AFT desync emits immediately.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "r1", Interface: "INET", Field: semantic.FwdAFTStateSynced, Bool: false, RecvTS: t2},
	})
	if got := countFwd(); got != 2 {
		t.Fatalf("after AFT desync ForwardingUpdate events = %d, want 2", got)
	}
}
