package state

import (
	"fmt"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func newVXLANTestStore(sink Sink, devs ...Device) *Store {
	st := New(Options{
		StaleAfter:        5 * time.Second,
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
	}, sink)
	for _, d := range devs {
		if d.Domains == nil {
			d.Domains = []semantic.Domain{semantic.DomainVXLAN}
		}
		st.AddDevice(d)
	}
	return st
}

func TestVXLANStore_eosFixtureReplay(t *testing.T) {
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	batches, decodeErrs := evpnFixtureBatches(t, "eos-4.34.0F", "eos1", "vxlan.json", t0)
	if decodeErrs != 0 {
		t.Fatalf("vxlan.json decodeErrs = %d, want 0", decodeErrs)
	}

	var events []Event
	st := newVXLANTestStore(SinkFunc(func(e Event) { events = append(events, e) }), Device{Name: "eos1", Platform: "arista-eos"})
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	for _, batch := range batches {
		st.Apply(batch)
	}
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	snap, ok := st.VXLAN("eos1")
	if !ok {
		t.Fatal("VXLAN(eos1) = false, want true")
	}
	if !snap.HasData() || snap.TelemetryState != Live {
		t.Fatalf("unexpected snap state: hasData=%v state=%s", snap.HasData(), snap.TelemetryState)
	}
	if snap.Interface != "Vxlan1" || snap.OperState != "UP" || snap.AdminState != "UP" ||
		snap.SourceInterface != "Loopback3" || snap.SourceVTEP != "198.51.100.10" ||
		snap.UDPPort == nil || *snap.UDPPort != 4789 {
		t.Fatalf("primary tunnel summary mismatch: %+v", snap)
	}
	if snap.L2VNICount != 2 || snap.L3VNICount != 2 || snap.VNIDownCount != 0 {
		t.Fatalf("VNI counts = (l2=%d l3=%d down=%d), want (2, 2, 0)", snap.L2VNICount, snap.L3VNICount, snap.VNIDownCount)
	}
	wantVTEPs := []string{"198.51.100.11", "198.51.100.12", "198.51.100.13"}
	if snap.RemoteVTEPCount != 3 || !slices.Equal(snap.RemoteVTEPs, wantVTEPs) {
		t.Fatalf("remote VTEPs = (%d, %v), want (3, %v)", snap.RemoteVTEPCount, snap.RemoteVTEPs, wantVTEPs)
	}
	if len(snap.Tunnels) != 1 || snap.Tunnels[0].Interface != "Vxlan1" || len(snap.Tunnels[0].VNIs) != 4 || len(snap.VNIs) != 4 {
		t.Fatalf("tunnels/VNIs mismatch: tunnels=%+v vnis=%+v", snap.Tunnels, snap.VNIs)
	}

	wantVNIs := []struct {
		vni  uint64
		typ  string
		vlan string
		vrf  string
	}{
		{30403, "l2", "403", ""},
		{30503, "l2", "503", ""},
		{360001, "l3", "3001", "VRF_TENANT_1"},
		{360002, "l3", "3002", "VRF_TENANT_2"},
	}
	for i, w := range wantVNIs {
		got := snap.VNIs[i]
		if got.VNI != w.vni || got.Type != w.typ || got.VLAN != w.vlan || got.VRF != w.vrf {
			t.Errorf("VNIs[%d] = %+v, want %+v", i, got, w)
		}
		if gotT := snap.Tunnels[0].VNIs[i]; gotT.VNI != w.vni || gotT.Type != w.typ || gotT.VLAN != w.vlan || gotT.VRF != w.vrf {
			t.Errorf("Tunnel.VNIs[%d] = %+v, want %+v", i, gotT, w)
		}
	}

	all := st.AllVXLAN()
	if len(all) != 1 || all[0].Device != "eos1" {
		t.Fatalf("AllVXLAN() = %+v, want [eos1]", all)
	}

	var vxlanEvs int
	for _, ev := range events {
		if ev.Kind == VXLANUpdate && ev.VXLAN != nil {
			vxlanEvs++
		}
	}
	if vxlanEvs != 1 {
		t.Fatalf("coalesced VXLANUpdate events during initial sync = %d, want 1", vxlanEvs)
	}
}

func TestVXLANStore_vniDeduplicationExtrasDeletesAndReconcile(t *testing.T) {
	st := newVXLANTestStore(nil, Device{Name: "r1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(60 * time.Second)
	t2 := t1.Add(10 * time.Second)

	st.SetStream("r1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANAdminState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANSourceInterface, Str: "Loopback3", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANSourceVTEP, Str: "198.51.100.10", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANUDPPort, Uint: 4789, RecvTS: t0},
		// L2 VNI + SBD+VRF L3 VNI + stale L2 VNI 999.
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "vlan:403", Extra: &semantic.Scope{Key: "403"}, Field: semantic.VXLANVNIVlan, Uint: 30403, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "vlan:999", Extra: &semantic.Scope{Key: "999"}, Field: semantic.VXLANVNIVlan, Uint: 30999, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "vlan:3001", Extra: &semantic.Scope{Key: "3001"}, Field: semantic.VXLANVNIVlan, Uint: 360001, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "vrf:VRF_TENANT_1", Extra: &semantic.Scope{NetworkInstance: "VRF_TENANT_1"}, Field: semantic.VXLANVNIVrf, Uint: 360001, RecvTS: t0},
		// Optional VNI extras (operState + floodVTEPCount).
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "30403", Extra: &semantic.Scope{Key: "30403"}, Field: semantic.VXLANVNIOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "30403", Extra: &semantic.Scope{Key: "30403"}, Field: semantic.VXLANVNIFloodVTEPCount, Uint: 3, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "360001", Extra: &semantic.Scope{Key: "360001"}, Field: semantic.VXLANVNIOperState, Str: "DOWN", RecvTS: t0},
		// Remote VTEPs across two EOS tunnel types.
		{Domain: semantic.DomainVXLAN, Device: "r1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 100, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", NeighborKey: "198.51.100.12", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "r1", NeighborKey: "198.51.100.13", Extra: &semantic.Scope{Key: "vxlanTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 200, RecvTS: t0},
	})
	st.SetStream("r1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	snap, _ := st.VXLAN("r1")
	if snap.L2VNICount != 2 || snap.L3VNICount != 1 || snap.VNIDownCount != 1 || snap.RemoteVTEPCount != 3 {
		t.Fatalf("initial counts = (l2=%d l3=%d down=%d vtep=%d), want (2,1,1,3)",
			snap.L2VNICount, snap.L3VNICount, snap.VNIDownCount, snap.RemoteVTEPCount)
	}

	// ON_CHANGE stays Live across Tick and goes Stale only on StreamDisconnected.
	st.Tick(t0.Add(10 * time.Minute))
	if snap, _ = st.VXLAN("r1"); snap.TelemetryState != Live {
		t.Fatalf("ON_CHANGE VXLAN went %s on Tick, want LIVE", snap.TelemetryState)
	}

	// Delete VLAN 999, delete VRF_TENANT_1 (360001 falls back to L2 via VLAN 3001),
	// and delete one tunnelType from 198.51.100.11 (still present via vxlanTunnel),
	// plus delete tunnelType vxlanTunnel (198.51.100.13 disappears; 198.51.100.11 stays via vxlanHwHerTunnel).
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "vlan:999", Extra: &semantic.Scope{Key: "999"}, Field: semantic.VXLANVNIVlan, Delete: true, RecvTS: t0.Add(2 * time.Second)},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "vrf:VRF_TENANT_1", Extra: &semantic.Scope{NetworkInstance: "VRF_TENANT_1"}, Field: semantic.VXLANVNIVrf, Delete: true, RecvTS: t0.Add(2 * time.Second)},
		{Domain: semantic.DomainVXLAN, Device: "r1", NeighborKey: "198.51.100.13", Extra: &semantic.Scope{Key: "vxlanTunnel"}, Field: semantic.VXLANRemoteVTEP, Delete: true, RecvTS: t0.Add(2 * time.Second)},
	})
	snap, _ = st.VXLAN("r1")
	if snap.L2VNICount != 2 || snap.L3VNICount != 0 || snap.RemoteVTEPCount != 2 {
		t.Fatalf("after binding/VTEP delete counts = (l2=%d l3=%d vtep=%d), want (2,0,2)", snap.L2VNICount, snap.L3VNICount, snap.RemoteVTEPCount)
	}
	if snap.VNIs[1].VNI != 360001 || snap.VNIs[1].Type != "l2" || snap.VNIs[1].VLAN != "3001" || snap.VNIs[1].VRF != "" {
		t.Fatalf("360001 after VRF delete = %+v, want l2 vlan=3001 vrf=''", snap.VNIs[1])
	}

	// Re-add VRF_TENANT_1 and test Reconcile pruning on reconnect:
	// only Vxlan1 operState, VLAN 403, and 198.51.100.11 (vxlanHwHerTunnel) are refreshed -> 360001 & 198.51.100.12 are pruned!
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "vrf:VRF_TENANT_1", Extra: &semantic.Scope{NetworkInstance: "VRF_TENANT_1"}, Field: semantic.VXLANVNIVrf, Uint: 360001, RecvTS: t0.Add(3 * time.Second)},
	})
	st.SetStream("r1", semantic.DomainVXLAN, gnmi.StreamDisconnected, nil, t0.Add(10*time.Second))
	if snap, _ = st.VXLAN("r1"); snap.TelemetryState != Stale {
		t.Fatalf("disconnected VXLAN state = %s, want STALE", snap.TelemetryState)
	}
	st.SetStream("r1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t1)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t1.Add(time.Second)},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "vlan:403", Extra: &semantic.Scope{Key: "403"}, Field: semantic.VXLANVNIVlan, Uint: 30403, RecvTS: t1.Add(time.Second)},
		{Domain: semantic.DomainVXLAN, Device: "r1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t1.Add(time.Second)},
	})
	st.SetStream("r1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t2)
	snap, _ = st.VXLAN("r1")
	if snap.L2VNICount != 1 || snap.L3VNICount != 0 || snap.VNIDownCount != 0 ||
		len(snap.VNIs) != 1 || snap.VNIs[0].VNI != 30403 ||
		snap.RemoteVTEPCount != 1 || !slices.Equal(snap.RemoteVTEPs, []string{"198.51.100.11"}) {
		t.Fatalf("after Reconcile snap = %+v", snap)
	}

	// Tunnel-type container delete removes 198.51.100.11, and VXLANTunnelEntity delete clears Vxlan1.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "r1", Field: semantic.VXLANRemoteVTEP, Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Delete: true, RecvTS: t2.Add(time.Second)},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANTunnelEntity, Delete: true, RecvTS: t2.Add(time.Second)},
	})
	snap, _ = st.VXLAN("r1")
	if snap.HasData() || snap.RemoteVTEPCount != 0 || len(snap.Tunnels) != 0 || len(snap.VNIs) != 0 {
		t.Fatalf("after container deletes snap still has data: %+v", snap)
	}

	// Whole-domain delete + leaf deletes + multi-tunnel sorting.
	t3 := t2.Add(10 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan2", Field: semantic.VXLANOperState, Str: "DOWN", RecvTS: t3},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t3},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANAdminState, Str: "UP", RecvTS: t3},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANSourceInterface, Str: "Lo0", RecvTS: t3},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANSourceVTEP, Str: "198.51.100.1", RecvTS: t3},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANUDPPort, Uint: 4789, RecvTS: t3},
		{Domain: semantic.DomainVXLAN, Device: "r1", NeighborKey: "198.51.100.99", Extra: &semantic.Scope{Key: "vxlanTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t3},
	})
	snap, _ = st.VXLAN("r1")
	if len(snap.Tunnels) != 2 || snap.Tunnels[0].Interface != "Vxlan1" || snap.Tunnels[1].Interface != "Vxlan2" || snap.Interface != "Vxlan1" {
		t.Fatalf("multi-tunnel sorting mismatch: %+v", snap)
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANAdminState, Delete: true, RecvTS: t3.Add(time.Second)},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANSourceInterface, Delete: true, RecvTS: t3.Add(time.Second)},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANSourceVTEP, Delete: true, RecvTS: t3.Add(time.Second)},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANUDPPort, Delete: true, RecvTS: t3.Add(time.Second)},
	})
	snap, _ = st.VXLAN("r1")
	if snap.AdminState != "" || snap.SourceInterface != "" || snap.SourceVTEP != "" || snap.UDPPort != nil {
		t.Fatalf("leaf deletes did not clear fields: %+v", snap)
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "r1", Delete: true, RecvTS: t3.Add(2 * time.Second)},
	})
	snap, _ = st.VXLAN("r1")
	if snap.HasData() {
		t.Fatalf("after whole-domain delete HasData() = true: %+v", snap)
	}

	if _, ok := st.VXLAN("unknown"); ok {
		t.Fatal("VXLAN(unknown) = true, want false")
	}
	st.RemoveDevice("r1", t3.Add(3*time.Second))
	if _, ok := st.VXLAN("r1"); ok {
		t.Fatal("VXLAN(removed) = true, want false")
	}
}

func TestVXLANStore_initialSyncCoalescingAndDomainSnapshotSinkGating(t *testing.T) {
	// 1. Journal-like sink (WantsFullSnapshot == false):
	//    - 100 pre-sync updates coalesce to 1 snapshot on StreamSynced (because VTI operState / remote VTEP is present).
	//    - Post-sync non-journal refreshes (VNI bindings, flood count, identical VTEP refresh) emit 0 snapshots.
	//    - Post-sync VTI operState, VNI operState, and new/removed remote VTEP transitions emit immediately.
	sink := &domainFilteredSink{wantsFull: false}
	st := newVXLANTestStore(sink, Device{Name: "eos1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(30 * time.Second)
	t2 := t1.Add(30 * time.Second)

	countVXLAN := func() int {
		var n int
		for _, ev := range sink.events {
			if ev.Kind == VXLANUpdate {
				n++
			}
		}
		return n
	}

	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t0},
	})
	for i := 0; i < 100; i++ {
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: fmt.Sprintf("vlan:%d", 100+i), Extra: &semantic.Scope{Key: fmt.Sprintf("%d", 100+i)}, Field: semantic.VXLANVNIVlan, Uint: uint64(30100 + i), RecvTS: t0},
		})
	}
	if got := countVXLAN(); got != 0 {
		t.Fatalf("pre-sync VXLANUpdate events = %d, want 0", got)
	}
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))
	if got := countVXLAN(); got != 1 {
		t.Fatalf("post-sync VXLANUpdate events = %d, want 1", got)
	}

	// Non-journal updates and identical state refreshes emit 0 events when wantsFull == false.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANAdminState, Str: "UP", RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANUDPPort, Uint: 4789, RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "30100", Extra: &semantic.Scope{Key: "30100"}, Field: semantic.VXLANVNIFloodVTEPCount, Uint: 5, RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 2, RecvTS: t1},
	})
	if got := countVXLAN(); got != 1 {
		t.Fatalf("after routine non-journal updates VXLANUpdate events = %d, want still 1", got)
	}

	// Journal-tracked transitions emit immediately even when wantsFull == false.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "DOWN", RecvTS: t2},
	})
	if got := countVXLAN(); got != 2 {
		t.Fatalf("after VTI operState change VXLANUpdate events = %d, want 2", got)
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.12", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t2.Add(time.Second)},
	})
	if got := countVXLAN(); got != 3 {
		t.Fatalf("after new remote VTEP VXLANUpdate events = %d, want 3", got)
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "30100", Extra: &semantic.Scope{Key: "30100"}, Field: semantic.VXLANVNIOperState, Str: "DOWN", RecvTS: t2.Add(2 * time.Second)},
	})
	if got := countVXLAN(); got != 4 {
		t.Fatalf("after VNI operState change VXLANUpdate events = %d, want 4", got)
	}

	// 2. Non-journal-only device with wantsFull == false emits 0 events even across initial sync.
	sink2 := &domainFilteredSink{wantsFull: false}
	stNoJ := newVXLANTestStore(sink2, Device{Name: "eos2", Platform: "arista-eos"})
	stNoJ.SetStream("eos2", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	for i := 0; i < 50; i++ {
		stNoJ.Apply([]semantic.Observation{
			{Domain: semantic.DomainVXLAN, Device: "eos2", Interface: "Vxlan1", NeighborKey: fmt.Sprintf("vlan:%d", 100+i), Extra: &semantic.Scope{Key: fmt.Sprintf("%d", 100+i)}, Field: semantic.VXLANVNIVlan, Uint: uint64(30100 + i), RecvTS: t0},
		})
	}
	stNoJ.SetStream("eos2", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))
	for _, ev := range sink2.events {
		if ev.Kind == VXLANUpdate {
			t.Fatalf("non-journal sync with wantsFull=false emitted unexpected VXLANUpdate: %+v", ev)
		}
	}

	// 3. WS subscriber sink (wantsFull == true): pre-sync updates coalesce to 1 on StreamSynced,
	//    and post-sync non-journal updates emit immediately.
	wsSink := &domainFilteredSink{wantsFull: true}
	stWS := newVXLANTestStore(wsSink, Device{Name: "eos3", Platform: "arista-eos"})
	stWS.SetStream("eos3", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	for i := 0; i < 50; i++ {
		stWS.Apply([]semantic.Observation{
			{Domain: semantic.DomainVXLAN, Device: "eos3", Interface: "Vxlan1", NeighborKey: fmt.Sprintf("vlan:%d", 100+i), Extra: &semantic.Scope{Key: fmt.Sprintf("%d", 100+i)}, Field: semantic.VXLANVNIVlan, Uint: uint64(30100 + i), RecvTS: t0},
		})
	}
	for _, ev := range wsSink.events {
		if ev.Kind == VXLANUpdate {
			t.Fatalf("wsSink pre-sync emitted unexpected VXLANUpdate: %+v", ev)
		}
	}
	stWS.SetStream("eos3", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))
	stWS.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos3", Interface: "Vxlan1", Field: semantic.VXLANUDPPort, Uint: 4789, RecvTS: t1},
	})
	var wsEvs int
	for _, ev := range wsSink.events {
		if ev.Kind == VXLANUpdate {
			wsEvs++
		}
	}
	if wsEvs != 2 {
		t.Fatalf("wsSink VXLANUpdate events = %d, want 2 (1 coalesced sync + 1 live update)", wsEvs)
	}
}

func TestVXLANStore_inPlaceLeafMutationAndDisabledZeroAlloc(t *testing.T) {
	sink := &domainFilteredSink{wantsFull: false}
	st := newVXLANTestStore(sink, Device{Name: "eos1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANUDPPort, Uint: 4789, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "vlan:403", Extra: &semantic.Scope{Key: "403"}, Field: semantic.VXLANVNIVlan, Uint: 30403, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "30403", Extra: &semantic.Scope{Key: "30403"}, Field: semantic.VXLANVNIFloodVTEPCount, Uint: 3, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t0},
	})
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	dev := st.getDevice("eos1")
	vs := domainStoreOf[*vxlanStore](dev, semantic.DomainVXLAN)
	origUDPPortPtr := vs.tunnels["Vxlan1"].udpPort
	origFloodPtr := vs.tunnels["Vxlan1"].vniExtras[30403].floodVTEPCount

	batch := []semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANUDPPort, Uint: 4789, RecvTS: t0.Add(2 * time.Second)},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "30403", Extra: &semantic.Scope{Key: "30403"}, Field: semantic.VXLANVNIFloodVTEPCount, Uint: 4, RecvTS: t0.Add(2 * time.Second)},
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t0.Add(2 * time.Second)},
	}
	for i := 0; i < 10; i++ {
		batch[1].Uint++
		st.Apply(batch)
	}
	if vs.tunnels["Vxlan1"].udpPort != origUDPPortPtr || vs.tunnels["Vxlan1"].vniExtras[30403].floodVTEPCount != origFloodPtr {
		t.Fatal("steady-state leaf pointers were reallocated instead of mutated in place")
	}
	if *vs.tunnels["Vxlan1"].vniExtras[30403].floodVTEPCount != 14 {
		t.Fatalf("floodVTEPCount = %d, want 14", *vs.tunnels["Vxlan1"].vniExtras[30403].floodVTEPCount)
	}
	ctx := applyCtx{hasSink: true}
	allocs := testing.AllocsPerRun(100, func() {
		batch[1].Uint++
		vs.Apply(dev, batch, &ctx)
	})
	if allocs != 0 {
		t.Fatalf("steady-state vxlanStore.Apply allocs = %.1f, want 0", allocs)
	}

	// Disabled DomainVXLAN allocates nil store and 0 heap allocations on Apply.
	stDis := New(Options{StaleAfter: 5 * time.Second}, nil)
	stDis.AddDevice(Device{Name: "novxlan", Domains: []semantic.Domain{semantic.DomainInterface}})
	disDev := stDis.getDevice("novxlan")
	if disDev.stores[semantic.DomainVXLAN] != nil {
		t.Fatal("disabled DomainVXLAN allocated a store; want nil")
	}
	if _, ok := stDis.VXLAN("novxlan"); ok {
		t.Fatal("Store.VXLAN(novxlan) = true when disabled; want false")
	}
	if len(stDis.AllVXLAN()) != 0 {
		t.Fatal("Store.AllVXLAN() non-empty when disabled")
	}
	disBatch := []semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "novxlan", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t0},
	}
	disAllocs := testing.AllocsPerRun(100, func() {
		stDis.Apply(disBatch)
	})
	if disAllocs != 0 {
		t.Fatalf("disabled DomainVXLAN Apply allocs = %.1f, want 0", disAllocs)
	}
}

func TestVXLANStore_concurrentAccessAndDeepCopy(t *testing.T) {
	st := newVXLANTestStore(nil, Device{Name: "r1", Platform: "arista-eos"})
	base := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: base},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", Field: semantic.VXLANUDPPort, Uint: 4789, RecvTS: base},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "vlan:403", Extra: &semantic.Scope{Key: "403"}, Field: semantic.VXLANVNIVlan, Uint: 30403, RecvTS: base},
		{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "30403", Extra: &semantic.Scope{Key: "30403"}, Field: semantic.VXLANVNIFloodVTEPCount, Uint: 3, RecvTS: base},
		{Domain: semantic.DomainVXLAN, Device: "r1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: base},
	})

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			ts := base.Add(time.Duration(i*30) * time.Second)
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainVXLAN, Device: "r1", Interface: "Vxlan1", NeighborKey: "30403", Extra: &semantic.Scope{Key: "30403"}, Field: semantic.VXLANVNIFloodVTEPCount, Uint: uint64(3 + i), RecvTS: ts},
				{Domain: semantic.DomainVXLAN, Device: "r1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: ts},
			})
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			if snap, ok := st.VXLAN("r1"); ok {
				if snap.UDPPort != nil {
					*snap.UDPPort = 9999
				}
				if len(snap.RemoteVTEPs) > 0 {
					snap.RemoteVTEPs[0] = "corrupt"
				}
				if len(snap.VNIs) > 0 && snap.VNIs[0].FloodVTEPCount != nil {
					*snap.VNIs[0].FloodVTEPCount = 777777
				}
				if len(snap.Tunnels) > 0 {
					if snap.Tunnels[0].UDPPort != nil {
						*snap.Tunnels[0].UDPPort = 8888
					}
					if len(snap.Tunnels[0].VNIs) > 0 && snap.Tunnels[0].VNIs[0].FloodVTEPCount != nil {
						*snap.Tunnels[0].VNIs[0].FloodVTEPCount = 666666
					}
				}
			}
			_ = st.AllVXLAN()
		}
	}()
	wg.Wait()

	snap, ok := st.VXLAN("r1")
	if !ok || snap.UDPPort == nil || *snap.UDPPort != 4789 ||
		*snap.Tunnels[0].UDPPort != 4789 ||
		*snap.VNIs[0].FloodVTEPCount != 62 ||
		*snap.Tunnels[0].VNIs[0].FloodVTEPCount != 62 ||
		!slices.Equal(snap.RemoteVTEPs, []string{"198.51.100.11"}) {
		t.Fatalf("final snapshot corrupted: %+v", snap)
	}
}

func TestVXLANStore_multiTunnelOverlappingVNICountDeduplication(t *testing.T) {
	st := newVXLANTestStore(nil, Device{Name: "eos1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)

	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		// Vxlan1: overlapping 360001 (l2 DOWN) + unique 30403 (l2 UP)
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "vlan:403", Extra: &semantic.Scope{Key: "403"}, Field: semantic.VXLANVNIVlan, Uint: 30403, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "30403", Extra: &semantic.Scope{Key: "30403"}, Field: semantic.VXLANVNIOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "vlan:3001", Extra: &semantic.Scope{Key: "3001"}, Field: semantic.VXLANVNIVlan, Uint: 360001, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "360001", Extra: &semantic.Scope{Key: "360001"}, Field: semantic.VXLANVNIOperState, Str: "DOWN", RecvTS: t0},
		// Vxlan2: overlapping 360001 (l3 DOWN) + unique 30503 (l2 DOWN)
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan2", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan2", NeighborKey: "vrf:VRF_TENANT_1", Extra: &semantic.Scope{NetworkInstance: "VRF_TENANT_1"}, Field: semantic.VXLANVNIVrf, Uint: 360001, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan2", NeighborKey: "360001", Extra: &semantic.Scope{Key: "360001"}, Field: semantic.VXLANVNIOperState, Str: "DOWN", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan2", NeighborKey: "vlan:503", Extra: &semantic.Scope{Key: "503"}, Field: semantic.VXLANVNIVlan, Uint: 30503, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan2", NeighborKey: "30503", Extra: &semantic.Scope{Key: "30503"}, Field: semantic.VXLANVNIOperState, Str: "DOWN", RecvTS: t0},
	})
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	snap, ok := st.VXLAN("eos1")
	if !ok {
		t.Fatal("VXLAN(eos1) = false, want true")
	}
	if len(snap.Tunnels) != 2 || len(snap.VNIs) != 3 {
		t.Fatalf("tunnels=%d vnis=%d (%+v), want 2 tunnels and 3 deduplicated VNIs", len(snap.Tunnels), len(snap.VNIs), snap.VNIs)
	}
	if snap.L2VNICount != 2 || snap.L3VNICount != 1 || snap.VNIDownCount != 2 {
		t.Fatalf("deduplicated counts = (l2=%d l3=%d down=%d), want (2, 1, 2); vnis=%+v",
			snap.L2VNICount, snap.L3VNICount, snap.VNIDownCount, snap.VNIs)
	}
	if snap.L2VNICount+snap.L3VNICount != len(snap.VNIs) {
		t.Fatalf("l2(%d)+l3(%d) != len(VNIs)(%d)", snap.L2VNICount, snap.L3VNICount, len(snap.VNIs))
	}
	if snap.VNIs[2].VNI != 360001 || snap.VNIs[2].Type != "l3" || snap.VNIs[2].VLAN != "3001" ||
		snap.VNIs[2].VRF != "VRF_TENANT_1" || snap.VNIs[2].OperState != "DOWN" {
		t.Fatalf("merged VNI 360001 = %+v", snap.VNIs[2])
	}
}

func TestVXLANStore_partialTunnelTypeDeleteKeepsRemoteVTEP(t *testing.T) {
	sink := &domainFilteredSink{wantsFull: false}
	st := newVXLANTestStore(sink, Device{Name: "eos1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)

	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 100, RecvTS: t0},
	})
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	before := len(sink.events)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Delete: true, RecvTS: t0.Add(2 * time.Second)},
	})

	snap, ok := st.VXLAN("eos1")
	if !ok || snap.RemoteVTEPCount != 1 || !slices.Equal(snap.RemoteVTEPs, []string{"198.51.100.11"}) {
		t.Fatalf("after partial tunnel-type delete snap = %+v, want .11 retained", snap)
	}
	if len(sink.events) != before {
		t.Fatalf("partial tunnel-type delete when wantsFull=false emitted %d unexpected events", len(sink.events)-before)
	}
}

func TestVXLANStore_reconcilePrunesStaleVNIExtrasWithWantsFullFalse(t *testing.T) {
	sink := &domainFilteredSink{wantsFull: false}
	st := newVXLANTestStore(sink, Device{Name: "eos1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(60 * time.Second)
	t2 := t1.Add(10 * time.Second)

	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "vlan:403", Extra: &semantic.Scope{Key: "403"}, Field: semantic.VXLANVNIVlan, Uint: 30403, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "30403", Extra: &semantic.Scope{Key: "30403"}, Field: semantic.VXLANVNIOperState, Str: "DOWN", RecvTS: t0},
	})
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	eventsBefore := 0
	for _, ev := range sink.events {
		if ev.Kind == VXLANUpdate {
			eventsBefore++
		}
	}
	if eventsBefore != 1 {
		t.Fatalf("initial VXLANUpdate events = %d, want 1", eventsBefore)
	}

	// Reconnect and refresh Vxlan1 + vlan:403, omitting vniExtras[30403].
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamDisconnected, nil, t0.Add(10*time.Second))
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t1)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t1.Add(time.Second)},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "vlan:403", Extra: &semantic.Scope{Key: "403"}, Field: semantic.VXLANVNIVlan, Uint: 30403, RecvTS: t1.Add(time.Second)},
	})
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t2)

	eventsAfter := 0
	var lastVXLAN *VXLANState
	for _, ev := range sink.events {
		if ev.Kind == VXLANUpdate {
			eventsAfter++
			lastVXLAN = ev.VXLAN
		}
	}
	if eventsAfter != 2 || lastVXLAN == nil {
		t.Fatalf("after Reconcile with stale vniExtras(operState!=empty) VXLANUpdate events = %d, want 2", eventsAfter)
	}
	snap, _ := st.VXLAN("eos1")
	if snap.VNIDownCount != 0 || len(snap.VNIs) != 1 || snap.VNIs[0].OperState != "" || lastVXLAN.VNIDownCount != 0 {
		t.Fatalf("stale vniExtras not pruned cleanly: snap=%+v event=%+v", snap, lastVXLAN)
	}
}

func TestVXLANStore_promSummaryMatchesSnapshotSingleAndMultiTunnel(t *testing.T) {
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	st := newVXLANTestStore(nil,
		Device{Name: "eos1", Platform: "arista-eos"},
		Device{Name: "multi1", Platform: "arista-eos"},
		Device{Name: "vteponly", Platform: "arista-eos"},
		Device{Name: "empty1", Platform: "arista-eos"},
		Device{Name: "novxlan", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainInterface}},
	)

	// eos1: single tunnel from fixture (overlapping vlan 3001 + vrf VRF_TENANT_1 -> 360001)
	batches, decodeErrs := evpnFixtureBatches(t, "eos-4.34.0F", "eos1", "vxlan.json", t0)
	if decodeErrs != 0 {
		t.Fatalf("decodeErrs = %d", decodeErrs)
	}
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	for _, b := range batches {
		st.Apply(b)
	}
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	// multi1: 2 tunnels with overlapping VNI across tunnels (l3 wins over l2) + vniExtras-only VNI + 2 VTEPs
	st.SetStream("multi1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "multi1", Interface: "Vxlan2", Field: semantic.VXLANOperState, Str: "DOWN", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "multi1", Interface: "Vxlan2", NeighborKey: "vrf:VRF_A", Extra: &semantic.Scope{NetworkInstance: "VRF_A"}, Field: semantic.VXLANVNIVrf, Uint: 360001, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "multi1", Interface: "Vxlan2", NeighborKey: "vlan:503", Extra: &semantic.Scope{Key: "503"}, Field: semantic.VXLANVNIVlan, Uint: 30503, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "multi1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "multi1", Interface: "Vxlan1", NeighborKey: "vlan:3001", Extra: &semantic.Scope{Key: "3001"}, Field: semantic.VXLANVNIVlan, Uint: 360001, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "multi1", Interface: "Vxlan1", NeighborKey: "vlan:403", Extra: &semantic.Scope{Key: "403"}, Field: semantic.VXLANVNIVlan, Uint: 30403, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "multi1", Interface: "Vxlan1", NeighborKey: "30999", Extra: &semantic.Scope{Key: "30999"}, Field: semantic.VXLANVNIOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "multi1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "multi1", NeighborKey: "198.51.100.12", Extra: &semantic.Scope{Key: "vxlanTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 2, RecvTS: t0},
	})
	st.SetStream("multi1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))
	st.SetStream("multi1", semantic.DomainVXLAN, gnmi.StreamDisconnected, nil, t0.Add(10*time.Second))

	// vteponly: only remote VTEP, 0 tunnels -> HasData() must be true
	st.SetStream("vteponly", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "vteponly", NeighborKey: "198.51.100.50", Extra: &semantic.Scope{Key: "vxlanTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t0},
	})
	st.SetStream("vteponly", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	promTunnelsOf := func(ts []VXLANTunnel) []VXLANPromTunnel {
		out := make([]VXLANPromTunnel, len(ts))
		for i, tun := range ts {
			out[i] = VXLANPromTunnel{Interface: tun.Interface, OperState: tun.OperState}
		}
		return out
	}

	assertMatchesSnap := func(dev string) {
		t.Helper()
		full, fok := st.VXLAN(dev)
		sum, sok := st.VXLANPromSummary(dev)
		if fok != sok {
			t.Fatalf("%s: ok mismatch full=%v summary=%v", dev, fok, sok)
		}
		if !fok {
			return
		}
		if sum.HasData() != full.HasData() || sum.Device != full.Device || sum.TelemetryState != full.TelemetryState ||
			sum.L2VNICount != full.L2VNICount || sum.L3VNICount != full.L3VNICount ||
			sum.RemoteVTEPCount != full.RemoteVTEPCount ||
			!slices.Equal(sum.Tunnels, promTunnelsOf(full.Tunnels)) {
			t.Fatalf("%s: summary %+v != full %+v", dev, sum, full)
		}
	}

	for _, dev := range []string{"eos1", "multi1", "vteponly", "empty1", "novxlan", "unknown"} {
		assertMatchesSnap(dev)
	}

	allFull := st.AllVXLAN()
	allSum := st.AllVXLANPromSummaries()
	if len(allSum) != len(allFull) || len(allSum) != 3 {
		t.Fatalf("AllVXLANPromSummaries len = %d, AllVXLAN len = %d, want 3", len(allSum), len(allFull))
	}
	for i := range allFull {
		if allSum[i].Device != allFull[i].Device || allSum[i].TelemetryState != allFull[i].TelemetryState ||
			allSum[i].L2VNICount != allFull[i].L2VNICount || allSum[i].L3VNICount != allFull[i].L3VNICount ||
			allSum[i].RemoteVTEPCount != allFull[i].RemoteVTEPCount ||
			!slices.Equal(allSum[i].Tunnels, promTunnelsOf(allFull[i].Tunnels)) {
			t.Fatalf("AllVXLANPromSummaries[%d] %+v != AllVXLAN[%d] %+v", i, allSum[i], i, allFull[i])
		}
	}

	// Mutating summary Tunnels slice must not corrupt store state.
	mSum, _ := st.VXLANPromSummary("multi1")
	mSum.Tunnels[0].OperState = "CORRUPT"
	mCheck, _ := st.VXLAN("multi1")
	if mCheck.Tunnels[0].OperState != "UP" {
		t.Fatalf("VXLANPromSummary mutation leaked into store: %+v", mCheck)
	}

	st.RemoveDevice("vteponly", t0.Add(20*time.Second))
	if _, ok := st.VXLANPromSummary("vteponly"); ok {
		t.Fatal("VXLANPromSummary(removed) = true, want false")
	}
}

func TestVXLANStore_allFilteredMultiTunnelMatchesSnapshot(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "leaf1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainVXLAN}})
	st.SetStream("leaf1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	t1 := t0.Add(5 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "leaf1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "leaf1", Interface: "Vxlan1", NeighborKey: "vlan:10", Extra: &semantic.Scope{Key: "10"}, Field: semantic.VXLANVNIVlan, Uint: 10010, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "leaf1", Interface: "Vxlan1", NeighborKey: "10010", Extra: &semantic.Scope{Key: "10010"}, Field: semantic.VXLANVNIOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "leaf1", Interface: "Vxlan1", NeighborKey: "vlan:20", Extra: &semantic.Scope{Key: "20"}, Field: semantic.VXLANVNIVlan, Uint: 10020, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "leaf1", Interface: "Vxlan2", Field: semantic.VXLANOperState, Str: "DOWN", RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "leaf1", Interface: "Vxlan2", NeighborKey: "10010", Extra: &semantic.Scope{Key: "10010"}, Field: semantic.VXLANVNIOperState, Str: "DOWN", RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "leaf1", Interface: "Vxlan2", NeighborKey: "vrf:VRF1", Extra: &semantic.Scope{NetworkInstance: "VRF1"}, Field: semantic.VXLANVNIVrf, Uint: 10020, RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "leaf1", Interface: "Vxlan2", NeighborKey: "vlan:30", Extra: &semantic.Scope{Key: "30"}, Field: semantic.VXLANVNIVlan, Uint: 10030, RecvTS: t1},
	})
	st.SetStream("leaf1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t1)

	full := st.AllVXLAN()[0]

	// includeVNIs=true, includeTunnels=false: merges multi-tunnel VNIs, drops tunnels[].
	noTuns := st.AllVXLANFiltered(map[string]struct{}{"leaf1": {}}, true, false)[0]
	if len(noTuns.Tunnels) != 0 || len(noTuns.VNIs) != len(full.VNIs) ||
		noTuns.L2VNICount != full.L2VNICount || noTuns.L3VNICount != full.L3VNICount || noTuns.VNIDownCount != full.VNIDownCount ||
		!noTuns.LastUpdate.Equal(full.LastUpdate) {
		t.Fatalf("noTuns mismatch:\n got=%+v\nfull=%+v", noTuns, full)
	}

	// includeVNIs=false, includeTunnels=true: keeps tunnel headers & per-tunnel counts, drops VNI slices.
	noVNIs := st.AllVXLANFiltered(nil, false, true)[0]
	if len(noVNIs.VNIs) != 0 || len(noVNIs.Tunnels) != 2 ||
		noVNIs.L2VNICount != full.L2VNICount || noVNIs.L3VNICount != full.L3VNICount || noVNIs.VNIDownCount != full.VNIDownCount ||
		!noVNIs.LastUpdate.Equal(full.LastUpdate) {
		t.Fatalf("noVNIs mismatch:\n got=%+v\nfull=%+v", noVNIs, full)
	}
	for i := range full.Tunnels {
		if noVNIs.Tunnels[i].Interface != full.Tunnels[i].Interface ||
			noVNIs.Tunnels[i].L2VNICount != full.Tunnels[i].L2VNICount ||
			noVNIs.Tunnels[i].L3VNICount != full.Tunnels[i].L3VNICount ||
			noVNIs.Tunnels[i].VNIDownCount != full.Tunnels[i].VNIDownCount ||
			len(noVNIs.Tunnels[i].VNIs) != 0 {
			t.Fatalf("noVNIs.Tunnels[%d] mismatch: got=%+v full=%+v", i, noVNIs.Tunnels[i], full.Tunnels[i])
		}
	}

	// includeVNIs=false, includeTunnels=false: summary counts match full snapshot exactly.
	sum := st.AllVXLANFiltered(nil, false, false)[0]
	if len(sum.VNIs) != 0 || len(sum.Tunnels) != 0 ||
		sum.L2VNICount != full.L2VNICount || sum.L3VNICount != full.L3VNICount || sum.VNIDownCount != full.VNIDownCount ||
		sum.Interface != full.Interface || sum.OperState != full.OperState || !sum.LastUpdate.Equal(full.LastUpdate) {
		t.Fatalf("sum mismatch:\n got=%+v\nfull=%+v", sum, full)
	}
}
