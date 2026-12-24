package state

import (
	"reflect"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func TestStore_lag_eosFixturesCapacityDerivedMembersAndDegraded(t *testing.T) {
	st, _ := newStore(true, false)
	for _, fn := range []string{"aggregation.json", "lacp.json"} {
		for _, resp := range loadFixture(t, "eos-4.34.0F", fn) {
			r := semantic.Normalize("leaf01", resp, at(1))
			if r.DecodeErrors != 0 {
				t.Fatalf("%s decode errors = %d", fn, r.DecodeErrors)
			}
			st.Apply(r.Observations)
		}
	}
	// Mark interfaces UP/DOWN as in the capture.
	st.Apply([]semantic.Observation{
		str("Port-Channel11", semantic.OperStatus, "UP", 2),
		str("Ethernet11", semantic.OperStatus, "UP", 2),
		str("Ethernet12", semantic.OperStatus, "UP", 2),
		str("Port-Channel1", semantic.OperStatus, "DOWN", 2),
		str("Ethernet2", semantic.OperStatus, "DOWN", 2),
	})

	pc11, ok := st.Interface("leaf01", "Port-Channel11")
	if !ok {
		t.Fatal("Port-Channel11 missing")
	}
	if pc11.CapacityBps == nil || *pc11.CapacityBps != 50_000_000_000 {
		t.Fatalf("Port-Channel11 CapacityBps = %v, want 50Gbps", pc11.CapacityBps)
	}
	if pc11.LAG == nil || pc11.LAG.Type != "LACP" || pc11.LAG.ActiveMembers != 2 || pc11.LAG.Degraded {
		t.Fatalf("Port-Channel11 LAG = %+v", pc11.LAG)
	}
	if !reflect.DeepEqual(pc11.LAG.Members, []string{"Ethernet11", "Ethernet12"}) {
		t.Fatalf("Port-Channel11 members = %v, want [Ethernet11 Ethernet12]", pc11.LAG.Members)
	}

	pc1, ok := st.Interface("leaf01", "Port-Channel1")
	if !ok {
		t.Fatal("Port-Channel1 missing")
	}
	if pc1.CapacityBps != nil {
		t.Fatalf("Port-Channel1 CapacityBps = %v, want nil when lag-speed is 0", *pc1.CapacityBps)
	}
	if pc1.LAG == nil || !pc1.LAG.Degraded || pc1.LAG.ActiveMembers != 0 || !reflect.DeepEqual(pc1.LAG.Members, []string{"Ethernet2"}) {
		t.Fatalf("Port-Channel1 LAG = %+v", pc1.LAG)
	}

	e11, _ := st.Interface("leaf01", "Ethernet11")
	if e11.AggregateID != "Port-Channel11" || e11.LACP == nil || e11.LACP.Bundle != "Port-Channel11" ||
		e11.LACP.SyncState != "IN_SYNC" || e11.LACP.Activity != "ACTIVE" ||
		e11.LACP.Collecting == nil || !*e11.LACP.Collecting ||
		e11.LACP.Distributing == nil || !*e11.LACP.Distributing {
		t.Fatalf("Ethernet11 = %+v, LACP = %+v", e11, e11.LACP)
	}
	e12, _ := st.Interface("leaf01", "Ethernet12")
	if e12.LACP == nil || e12.LACP.LACPErrors == nil || *e12.LACP.LACPErrors != 0 ||
		e12.LACP.LACPRxErrors == nil || *e12.LACP.LACPRxErrors != 0 ||
		e12.LACP.LACPTxErrors == nil || *e12.LACP.LACPTxErrors != 0 ||
		e12.LACP.ActorSyncTransitions == nil || *e12.LACP.ActorSyncTransitions != 37 ||
		e12.LACP.PartnerSyncTransitions == nil || *e12.LACP.PartnerSyncTransitions != 32 ||
		e12.LACP.Selected == nil || !*e12.LACP.Selected ||
		e12.LACP.Timeout != "LONG" {
		t.Fatalf("Ethernet12 enriched LACP = %+v", e12.LACP)
	}
	// Deep-copy safety on new LACP pointer fields.
	*e12.LACP.ActorSyncTransitions = 999
	*e12.LACP.Selected = false
	e12Again, _ := st.Interface("leaf01", "Ethernet12")
	if *e12Again.LACP.ActorSyncTransitions != 37 || !*e12Again.LACP.Selected {
		t.Fatalf("LACP pointer mutation leaked into store: %+v", e12Again.LACP)
	}
}

func TestStore_lag_memberLacpOutSyncMarksParentBundleDegradedAndEmitsEvent(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "ae0", Field: semantic.LagType, Str: "LACP", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "ae0", Field: semantic.LagSpeed, Uint: 200000, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "ae0", Field: semantic.LagMembers, Strs: []string{"et-0/0/1", "et-0/0/2"}, RecvTS: at(1)},
		str("ae0", semantic.OperStatus, "UP", 1),
		str("et-0/0/1", semantic.OperStatus, "UP", 1),
		str("et-0/0/2", semantic.OperStatus, "UP", 1),
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPSyncState, Str: "IN_SYNC", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPCollecting, Bool: true, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPDistributing, Bool: true, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/2", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPSyncState, Str: "IN_SYNC", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/2", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPCollecting, Bool: true, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/2", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPDistributing, Bool: true, RecvTS: at(1)},
	})
	ae0, _ := st.Interface("leaf01", "ae0")
	if ae0.LAG == nil || ae0.LAG.Degraded || ae0.LAG.ActiveMembers != 2 {
		t.Fatalf("healthy ae0 LAG = %+v", ae0.LAG)
	}

	// Flip et-0/0/2 to OUT_SYNC while interface oper-status is still UP!
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/2", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPSyncState, Str: "OUT_SYNC", RecvTS: at(2)},
	})
	ae0, _ = st.Interface("leaf01", "ae0")
	if !ae0.LAG.Degraded || ae0.LAG.ActiveMembers != 1 {
		t.Fatalf("degraded ae0 LAG = %+v", ae0.LAG)
	}
	var sawBundleEv bool
	for _, ev := range sk.events {
		if ev.Kind == InterfaceUpdate && ev.Interface.Name == "ae0" && ev.Interface.LAG != nil && ev.Interface.LAG.Degraded {
			sawBundleEv = true
		}
	}
	if !sawBundleEv {
		t.Fatalf("parent bundle ae0 did not emit degraded InterfaceUpdate event: %+v", sk.events)
	}

	// Deep-copy safety on Members slice.
	ae0.LAG.Members[0] = "MUTATED"
	ae0Again, _ := st.Interface("leaf01", "ae0")
	if ae0Again.LAG.Members[0] == "MUTATED" {
		t.Fatal("LAG.Members mutation leaked into store")
	}
}

func TestStore_lag_minLinksAdminDownAndLacpMemberDelete(t *testing.T) {
	st, _ := newStore(true, false)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "ae1", Field: semantic.LagType, Str: "LACP", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "ae1", Field: semantic.LagMinLinks, Uint: 2, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/3", Field: semantic.AggregateID, Str: "ae1", RecvTS: at(1)},
		str("et-0/0/3", semantic.OperStatus, "UP", 1),
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/3", Extra: &semantic.Scope{Key: "ae1"}, Field: semantic.LACPSyncState, Str: "IN_SYNC", RecvTS: at(1)},
	})
	ae1, _ := st.Interface("leaf01", "ae1")
	if ae1.LAG == nil || !ae1.LAG.Degraded || ae1.LAG.ActiveMembers != 1 || *ae1.LAG.MinLinks != 2 {
		t.Fatalf("min-links ae1 = %+v", ae1.LAG)
	}
	// Admin-down bundle is not flagged as degraded.
	st.Apply([]semantic.Observation{str("ae1", semantic.AdminStatus, "DOWN", 2)})
	ae1, _ = st.Interface("leaf01", "ae1")
	if ae1.LAG.Degraded {
		t.Fatalf("admin-down bundle must not be degraded: %+v", ae1.LAG)
	}
	// Deleting LACP member clears LACP state without deleting the physical interface.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/3", Extra: &semantic.Scope{Key: "ae1"}, Field: semantic.LACPMember, Delete: true, RecvTS: at(3)},
	})
	m, ok := st.Interface("leaf01", "et-0/0/3")
	if !ok || m.LACP != nil {
		t.Fatalf("after LACPMember delete: ok=%v LACP=%+v", ok, m.LACP)
	}
}

func TestStore_nilCapacityDoesNotPanicAndReconcileRecomputesBundle(t *testing.T) {
	// I-4: nil Capacity mapper receiving PortSpeed must not panic.
	stNil := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second}, nil)
	stNil.AddDevice(Device{Name: "nocap", Platform: "generic", Address: "192.0.2.9:6030", Domains: []semantic.Domain{semantic.DomainInterface}})
	stNil.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "nocap", Interface: "eth0", Field: semantic.PortSpeed, Str: "SPEED_10GB", RecvTS: at(1)},
	})
	if i, ok := stNil.Interface("nocap", "eth0"); !ok || i.CapacityBps != nil {
		t.Fatalf("nil Capacity: ok=%v cap=%v", ok, i.CapacityBps)
	}

	// I-7: reconcile deleting a vanished LAG member must recompute surviving bundle.
	st, sk := newStore(true, false)
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		str("ae0", semantic.OperStatus, "UP", 1),
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "ae0", Field: semantic.LagType, Str: "LACP", RecvTS: at(1)},
		str("et-0/0/1", semantic.OperStatus, "UP", 1),
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.AggregateID, Str: "ae0", RecvTS: at(1)},
		str("et-0/0/2", semantic.OperStatus, "UP", 1),
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/2", Field: semantic.AggregateID, Str: "ae0", RecvTS: at(1)},
	})
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamSynced, nil, at(1))

	// Reconnect: ae0 and et-0/0/1 refresh, et-0/0/2 vanishes before Synced.
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamDisconnected, nil, at(2))
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(3))
	st.Apply([]semantic.Observation{
		str("ae0", semantic.OperStatus, "UP", 4),
		str("et-0/0/1", semantic.OperStatus, "UP", 4),
	})
	sk.reset()
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamSynced, nil, at(4))

	ae0, _ := st.Interface("leaf01", "ae0")
	if ae0.LAG == nil || len(ae0.LAG.Members) != 1 || ae0.LAG.Members[0] != "et-0/0/1" || ae0.LAG.ActiveMembers != 1 {
		t.Fatalf("after reconcile ae0.LAG = %+v, want only et-0/0/1", ae0.LAG)
	}
	var sawBundleUpdate bool
	for _, ev := range sk.events {
		if ev.Kind == InterfaceUpdate && !ev.Removed && ev.Interface != nil && ev.Interface.Name == "ae0" {
			sawBundleUpdate = true
		}
	}
	if !sawBundleUpdate {
		t.Fatalf("reconcile did not emit updated InterfaceUpdate for surviving bundle ae0: %+v", sk.events)
	}
}

func TestStore_lag_memberCounterUpdateDoesNotEmitSpuriousBundleEvent(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Port-Channel1", Field: semantic.LagType, Str: "LACP", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Port-Channel1", Field: semantic.LagSpeed, Uint: 20000, RecvTS: at(1)},
		str("Port-Channel1", semantic.OperStatus, "UP", 1),
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.AggregateID, Str: "Port-Channel1", RecvTS: at(1)},
		str("Ethernet1", semantic.OperStatus, "UP", 1),
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: at(1), RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 1000, DeviceTS: at(1), RecvTS: at(1)},
	})
	pc1Before, _ := st.Interface("leaf01", "Port-Channel1")
	sk.reset()

	// Counter-only update on a LAG member must not recompute or republish the parent bundle
	// nor advance the bundle's LastUpdate.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 2000, DeviceTS: at(2), RecvTS: at(2)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 2000, DeviceTS: at(2), RecvTS: at(2)},
	})
	for _, ev := range sk.events {
		if ev.Kind == InterfaceUpdate && ev.Interface != nil && ev.Interface.Name == "Port-Channel1" {
			t.Fatalf("counter-only member update emitted spurious parent bundle event: %+v", ev)
		}
	}
	pc1, _ := st.Interface("leaf01", "Port-Channel1")
	if !pc1.LastUpdate.Equal(pc1Before.LastUpdate) {
		t.Fatalf("Port-Channel1 LastUpdate = %v, want %v (must not advance on member counter)", pc1.LastUpdate, pc1Before.LastUpdate)
	}
	if pc1.LAG == nil || pc1.LAG.ActiveMembers != 1 || pc1.LAG.Degraded || pc1.CapacityBps == nil || *pc1.CapacityBps != 20_000_000_000 {
		t.Fatalf("Port-Channel1 LAG state corrupted: %+v cap=%v", pc1.LAG, pc1.CapacityBps)
	}

	// Bundle's own counter updates still compute rates and utilization using cached CapacityBps.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Port-Channel1", Field: semantic.RxOctets, Uint: 1_000_000, DeviceTS: at(2), RecvTS: at(2)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Port-Channel1", Field: semantic.TxOctets, Uint: 1_000_000, DeviceTS: at(2), RecvTS: at(2)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Port-Channel1", Field: semantic.RxOctets, Uint: 2_000_000, DeviceTS: at(3), RecvTS: at(3)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Port-Channel1", Field: semantic.TxOctets, Uint: 2_000_000, DeviceTS: at(3), RecvTS: at(3)},
	})
	pc1, _ = st.Interface("leaf01", "Port-Channel1")
	if pc1.RateState != RateOK || pc1.RxBps == nil || pc1.RxUtilization == nil || *pc1.RxUtilization <= 0 {
		t.Fatalf("Port-Channel1 rate/util after counter update: state=%v rxBps=%v util=%v", pc1.RateState, pc1.RxBps, pc1.RxUtilization)
	}
}

func TestStore_lacpEnrichedLeafDeletes(t *testing.T) {
	st, _ := newStore(true, false)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPErrors, Uint: 1, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPRxErrors, Uint: 2, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPTxErrors, Uint: 3, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPActorSyncTransitions, Uint: 4, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPPartnerSyncTransitions, Uint: 5, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPSelected, Bool: true, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPTimeout, Str: "SHORT", RecvTS: at(1)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPErrors, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPRxErrors, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPTxErrors, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPActorSyncTransitions, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPPartnerSyncTransitions, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPSelected, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPTimeout, Delete: true, RecvTS: at(2)},
	})
	i, _ := st.Interface("leaf01", "et-0/0/1")
	if i.LACP == nil || i.LACP.LACPErrors != nil || i.LACP.LACPRxErrors != nil || i.LACP.LACPTxErrors != nil ||
		i.LACP.ActorSyncTransitions != nil || i.LACP.PartnerSyncTransitions != nil || i.LACP.Selected != nil || i.LACP.Timeout != "" {
		t.Fatalf("after LACP leaf deletes: %+v", i.LACP)
	}
}

func TestStore_lacpMemberMove_ignoresStaleDeleteResetsStateAndRecomputesBothBundles(t *testing.T) {
	st, _ := newStore(true, false)
	// Seed bundles ae0 and ae1, and member et-0/0/1 in ae0 with error/out-of-sync state.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "ae0", Field: semantic.LagType, Str: "LACP", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "ae1", Field: semantic.LagType, Str: "LACP", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.OperStatus, Str: "UP", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPSyncState, Str: "OUT_OF_SYNC", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPCollecting, Bool: false, RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPErrors, Uint: 7, RecvTS: at(1)},
	})

	// Member moves to ae1; old ae0 state (Collecting=false, LACPErrors=7) must be reset and both bundles recomputed.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae1"}, Field: semantic.LACPSyncState, Str: "IN_SYNC", RecvTS: at(2)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae1"}, Field: semantic.LACPSelected, Bool: true, RecvTS: at(2)},
	})
	m, _ := st.Interface("leaf01", "et-0/0/1")
	if m.LACP == nil || m.LACP.Bundle != "ae1" || m.LACP.Collecting != nil || m.LACP.LACPErrors != nil || m.LACP.SyncState != "IN_SYNC" {
		t.Fatalf("after move to ae1, LACP = %+v (want Bundle=ae1, stale Collecting/LACPErrors reset)", m.LACP)
	}
	ae0, _ := st.Interface("leaf01", "ae0")
	ae1, _ := st.Interface("leaf01", "ae1")
	if len(ae0.LAG.Members) != 0 || len(ae1.LAG.Members) != 1 || ae1.LAG.ActiveMembers != 1 || ae1.LAG.Degraded {
		t.Fatalf("bundles after move: ae0=%+v ae1=%+v", ae0.LAG, ae1.LAG)
	}

	// Late stale deletes from old bundle ae0 must NOT clear ae1's LACP state or membership.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPSyncState, Delete: true, RecvTS: at(3)},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Extra: &semantic.Scope{Key: "ae0"}, Field: semantic.LACPMember, Delete: true, RecvTS: at(3)},
	})
	m, _ = st.Interface("leaf01", "et-0/0/1")
	if m.LACP == nil || m.LACP.Bundle != "ae1" || m.LACP.SyncState != "IN_SYNC" {
		t.Fatalf("stale ae0 delete corrupted ae1 LACP state: %+v", m.LACP)
	}
	ae1, _ = st.Interface("leaf01", "ae1")
	if len(ae1.LAG.Members) != 1 || ae1.LAG.ActiveMembers != 1 {
		t.Fatalf("stale ae0 delete corrupted ae1 LAG membership: %+v", ae1.LAG)
	}
}
