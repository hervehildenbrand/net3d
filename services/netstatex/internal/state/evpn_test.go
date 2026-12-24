package state

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"google.golang.org/protobuf/encoding/protojson"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func newEVPNTestStore(sink Sink, devs ...Device) *Store {
	st := New(Options{
		StaleAfter:        5 * time.Second,
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
	}, sink)
	for _, d := range devs {
		if d.Domains == nil {
			d.Domains = []semantic.Domain{semantic.DomainEVPN}
		}
		st.AddDevice(d)
	}
	return st
}

func evpnFixtureBatches(t *testing.T, platform, device, name string, baseTS time.Time) ([][]semantic.Observation, int) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", platform, name))
	if err != nil {
		t.Fatal(err)
	}
	var raw []json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		t.Fatal(err)
	}
	batches := make([][]semantic.Observation, 0, len(raw))
	var decodeErrs int
	for i, r := range raw {
		resp := &gnmipb.SubscribeResponse{}
		if err := protojson.Unmarshal(r, resp); err != nil {
			t.Fatalf("%s[%d]: %v", name, i, err)
		}
		res := semantic.Normalize(device, resp, baseTS.Add(time.Duration(i)*time.Millisecond))
		decodeErrs += res.DecodeErrors
		if len(res.Observations) > 0 {
			batches = append(batches, res.Observations)
		}
	}
	return batches, decodeErrs
}

func TestEVPNStore_eosFixtureReplay(t *testing.T) {
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	batches, decodeErrs := evpnFixtureBatches(t, "eos-4.34.0F", "eos1", "evpn.json", t0)
	if decodeErrs != 0 {
		t.Fatalf("evpn.json decodeErrs = %d, want 0", decodeErrs)
	}

	var events []Event
	st := newEVPNTestStore(SinkFunc(func(e Event) { events = append(events, e) }), Device{Name: "eos1", Platform: "arista-eos"})
	st.SetStream("eos1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	for _, batch := range batches {
		st.Apply(batch)
	}
	st.SetStream("eos1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	snap, ok := st.EVPN("eos1")
	if !ok {
		t.Fatal("EVPN(eos1) = false, want true")
	}
	if !snap.HasData() || snap.TelemetryState != Live {
		t.Fatalf("unexpected snap state: hasData=%v state=%s", snap.HasData(), snap.TelemetryState)
	}
	if snap.VXLANEnabled == nil || !*snap.VXLANEnabled {
		t.Fatalf("VXLANEnabled = %v, want true", snap.VXLANEnabled)
	}
	if snap.EVICount != 5 || snap.L2VNICount != 3 || snap.L3VNICount != 2 || snap.ESICount != 0 || snap.ESIDownCount != 0 {
		t.Fatalf("counts = (evi=%d l2=%d l3=%d esi=%d esiDown=%d), want (5,3,2,0,0)",
			snap.EVICount, snap.L2VNICount, snap.L3VNICount, snap.ESICount, snap.ESIDownCount)
	}
	if snap.MACCount != nil || snap.IPCount != nil || snap.Type2Routes != nil || snap.Type3Routes != nil || snap.Type5Routes != nil {
		t.Fatalf("unreported EOS counts must stay nil: %+v", snap)
	}

	wantNames := []string{"403", "503", "523", "l3:16778001", "l3:16778002"}
	if len(snap.Instances) != len(wantNames) {
		t.Fatalf("len(Instances) = %d, want %d: %+v", len(snap.Instances), len(wantNames), snap.Instances)
	}
	for i, w := range wantNames {
		if snap.Instances[i].Name != w {
			t.Fatalf("Instances[%d].Name = %q, want %q", i, snap.Instances[i].Name, w)
		}
	}
	i403 := snap.Instances[0]
	if i403.VNI == nil || *i403.VNI != 30403 || i403.VLAN == nil || *i403.VLAN != 403 ||
		i403.VRF != "" || i403.RouteDistinguisher != "198.51.100.10:403" ||
		!slices.Equal(i403.ImportRTs, []string{"3:403"}) || !slices.Equal(i403.ExportRTs, []string{"3:403"}) ||
		i403.OperState != "" {
		t.Fatalf("EVI 403 mismatch: %+v", i403)
	}
	iL3 := snap.Instances[3]
	if iL3.VRF != "VRF_TENANT_1" || iL3.VNI != nil || iL3.VLAN != nil {
		t.Fatalf("EVI l3:16778001 mismatch: %+v", iL3)
	}

	all := st.AllEVPN()
	if len(all) != 1 || all[0].Device != "eos1" {
		t.Fatalf("AllEVPN() = %+v, want [eos1]", all)
	}

	var evpnEvs int
	for _, ev := range events {
		if ev.Kind == EVPNUpdate && ev.EVPN != nil {
			evpnEvs++
		}
	}
	if evpnEvs != 1 {
		t.Fatalf("coalesced EVPNUpdate events during initial sync = %d, want 1", evpnEvs)
	}
}

func TestEVPNStore_openConfigInstancesESIsRollupsAndLifecycle(t *testing.T) {
	st := newEVPNTestStore(nil, Device{Name: "oc1", Platform: "openconfig"})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	esi1 := "00:11:22:33:44:55:66:77:88:99"
	esi2 := "00:11:22:33:44:55:66:77:88:aa"
	esi3 := "00:11:22:33:44:55:66:77:88:bb"

	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNVrf, Str: "VRF_PROD", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNVNI, Uint: 20200, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNType5Routes, Uint: 30, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNIpCount, Uint: 15, RecvTS: t0},

		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNVNI, Uint: 10100, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNVlan, Uint: 100, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNType2Routes, Uint: 42, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNType3Routes, Uint: 8, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNMacCount, Uint: 35, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNIpCount, Uint: 12, RecvTS: t0},

		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi2, Field: semantic.EVPNESIState, Str: "DOWN", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi2, Field: semantic.EVPNESIDesignatedForwarder, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi2, Field: semantic.EVPNESIInterface, Str: "Port-Channel20", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi2, Field: semantic.EVPNESIRedundancyMode, Str: "SINGLE_ACTIVE", RecvTS: t0},

		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIDesignatedForwarder, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIInterface, Str: "Port-Channel10", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIRedundancyMode, Str: "ALL_ACTIVE", RecvTS: t0},

		// ESI without oper-state must not increment ESIDownCount.
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi3, Field: semantic.EVPNESIInterface, Str: "Port-Channel30", RecvTS: t0},
	})
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	snap, ok := st.EVPN("oc1")
	if !ok {
		t.Fatal("EVPN(oc1) = false, want true")
	}
	if snap.EVICount != 2 || snap.L2VNICount != 1 || snap.L3VNICount != 1 || snap.ESICount != 3 || snap.ESIDownCount != 1 {
		t.Fatalf("rollups = (evi=%d l2=%d l3=%d esi=%d down=%d), want (2,1,1,3,1)",
			snap.EVICount, snap.L2VNICount, snap.L3VNICount, snap.ESICount, snap.ESIDownCount)
	}
	if snap.MACCount == nil || *snap.MACCount != 35 ||
		snap.IPCount == nil || *snap.IPCount != 27 ||
		snap.Type2Routes == nil || *snap.Type2Routes != 42 ||
		snap.Type3Routes == nil || *snap.Type3Routes != 8 ||
		snap.Type5Routes == nil || *snap.Type5Routes != 30 {
		t.Fatalf("summed counts mismatch: %+v", snap)
	}
	if snap.Instances[0].Name != "100" || snap.Instances[1].Name != "200" {
		t.Fatalf("Instances not sorted: %+v", snap.Instances)
	}
	if snap.ESIs[0].ESI != esi1 || snap.ESIs[1].ESI != esi2 || snap.ESIs[2].ESI != esi3 {
		t.Fatalf("ESIs not sorted: %+v", snap.ESIs)
	}

	// ON_CHANGE stays Live across Tick, goes Stale only on StreamDisconnected.
	st.Tick(t0.Add(10 * time.Minute))
	if snap, _ = st.EVPN("oc1"); snap.TelemetryState != Live {
		t.Fatalf("ON_CHANGE EVPN went %s on Tick, want LIVE", snap.TelemetryState)
	}
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamDisconnected, nil, t0.Add(11*time.Minute))
	if snap, _ = st.EVPN("oc1"); snap.TelemetryState != Stale {
		t.Fatalf("disconnected EVPN state = %s, want STALE", snap.TelemetryState)
	}

	// Device with only VXLANEnabled has HasData() == true and valid LastUpdate.
	st.AddDevice(Device{Name: "vx1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainEVPN}})
	tVx := t0.Add(2 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "vx1", Field: semantic.EVPNVXLANEnabled, Bool: false, RecvTS: tVx},
	})
	vxSnap, ok := st.EVPN("vx1")
	if !ok || !vxSnap.HasData() || vxSnap.VXLANEnabled == nil || *vxSnap.VXLANEnabled || !vxSnap.LastUpdate.Equal(tVx) {
		t.Fatalf("vx1 snapshot = %+v, want HasData=true VXLANEnabled=false LastUpdate=%v", vxSnap, tVx)
	}
}

func TestEVPNStore_deletesAndReconcilePruning(t *testing.T) {
	st := newEVPNTestStore(nil, Device{Name: "r1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(60 * time.Second)
	t2 := t1.Add(10 * time.Second)
	esi1 := "00:11:22:33:44:55:66:77:88:01"
	esi2 := "00:11:22:33:44:55:66:77:88:02"

	st.SetStream("r1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "r1", Field: semantic.EVPNVXLANEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNVNI, Uint: 30403, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNImportRT, Strs: []string{"3:403"}, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNRouteDistinguisher, Str: "198.51.100.10:403", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "503", Field: semantic.EVPNVNI, Uint: 30503, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "999", Field: semantic.EVPNVNI, Uint: 30999, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi2, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t0},
	})

	// Leaf delete of last leaf on 999 prunes 999; explicit entity delete removes esi2.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "999", Field: semantic.EVPNVNI, Delete: true, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNImportRT, Delete: true, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNRouteDistinguisher, Str: "", RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi2, Field: semantic.EVPNESIEntity, Delete: true, RecvTS: t0.Add(time.Second)},
	})
	snap, _ := st.EVPN("r1")
	if snap.EVICount != 2 || snap.ESICount != 1 || len(snap.Instances[0].ImportRTs) != 0 || snap.Instances[0].RouteDistinguisher != "" {
		t.Fatalf("after leaf/entity delete snap = %+v", snap)
	}

	// Reconnect + resync with only VXLANEnabled, EVI 403, and esi1 -> Reconcile prunes EVI 503.
	st.SetStream("r1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t1)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "r1", Field: semantic.EVPNVXLANEnabled, Bool: true, RecvTS: t1.Add(time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNVNI, Uint: 30403, RecvTS: t1.Add(time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t1.Add(time.Second)},
	})
	st.SetStream("r1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t2)
	snap, _ = st.EVPN("r1")
	if snap.EVICount != 1 || snap.Instances[0].Name != "403" || snap.ESICount != 1 {
		t.Fatalf("after Reconcile snap = %+v, want only 403 + esi1", snap)
	}

	// EVPNEntity container delete clears all instances while preserving ESIs and VXLANEnabled.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "r1", Field: semantic.EVPNEntity, Delete: true, RecvTS: t2.Add(time.Second)},
	})
	snap, _ = st.EVPN("r1")
	if snap.EVICount != 0 || snap.ESICount != 1 || snap.VXLANEnabled == nil {
		t.Fatalf("after EVPNEntity container delete snap = %+v", snap)
	}

	// Whole-domain delete (Field == "") clears ESIs and VXLANEnabled too.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "r1", Delete: true, RecvTS: t2.Add(2 * time.Second)},
	})
	snap, _ = st.EVPN("r1")
	if snap.HasData() {
		t.Fatalf("after whole-domain delete HasData() = true: %+v", snap)
	}

	// Targeted leaf/entity/reconcile deletes for instances, ESIs, and VXLANEnabled.
	t3 := t2.Add(10 * time.Second)
	t4 := t3.Add(60 * time.Second)
	t5 := t4.Add(10 * time.Second)
	st.SetStream("r1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t3)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "r1", Field: semantic.EVPNVXLANEnabled, Bool: true, RecvTS: t3},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNExportRT, Strs: []string{"3:403"}, RecvTS: t3},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNOperState, Str: "UP", RecvTS: t3},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "503", Field: semantic.EVPNOperState, Str: "UP", RecvTS: t3},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t3},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi1, Field: semantic.EVPNESIRedundancyMode, Str: "ALL_ACTIVE", RecvTS: t3},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi1, Field: semantic.EVPNESIInterface, Str: "Po1", RecvTS: t3},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi2, Field: semantic.EVPNESIDesignatedForwarder, Bool: true, RecvTS: t3},
	})
	st.SetStream("r1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t3.Add(time.Second))

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNExportRT, Delete: true, RecvTS: t3.Add(2 * time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNOperState, Delete: true, RecvTS: t3.Add(2 * time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi1, Field: semantic.EVPNESIState, Delete: true, RecvTS: t3.Add(2 * time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi1, Field: semantic.EVPNESIRedundancyMode, Delete: true, RecvTS: t3.Add(2 * time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi1, Field: semantic.EVPNESIInterface, Delete: true, RecvTS: t3.Add(2 * time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi2, Field: semantic.EVPNESIDesignatedForwarder, Delete: true, RecvTS: t3.Add(2 * time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", Field: semantic.EVPNVXLANEnabled, Delete: true, RecvTS: t3.Add(2 * time.Second)},
	})
	snap, _ = st.EVPN("r1")
	if snap.EVICount != 1 || snap.ESICount != 0 || snap.VXLANEnabled != nil {
		t.Fatalf("after leaf deletes snap = %+v, want EVI 503 only", snap)
	}

	// Reconnect + resync without refreshing 503/vxlan -> Reconcile prunes stale 503 + stale VXLANEnabled + stale ESI.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "r1", Field: semantic.EVPNVXLANEnabled, Bool: true, RecvTS: t3.Add(3 * time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t3.Add(3 * time.Second)},
	})
	st.SetStream("r1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t4)
	st.SetStream("r1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t5)
	snap, _ = st.EVPN("r1")
	if snap.HasData() {
		t.Fatalf("after stale Reconcile snap still has data: %+v", snap)
	}

	// Explicit single EVI delete and all-ESI container delete.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNVNI, Uint: 30403, RecvTS: t5},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t5},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNEntity, Delete: true, RecvTS: t5.Add(time.Second)},
		{Domain: semantic.DomainEVPN, Device: "r1", Field: semantic.EVPNESIEntity, Delete: true, RecvTS: t5.Add(time.Second)},
	})
	snap, _ = st.EVPN("r1")
	if snap.HasData() {
		t.Fatalf("after EVPNEntity(403) + EVPNESIEntity('') deletes HasData() = true: %+v", snap)
	}

	// Unknown and removed device return false.
	if _, ok := st.EVPN("unknown"); ok {
		t.Fatal("EVPN(unknown) = true, want false")
	}
	st.RemoveDevice("r1", t5.Add(2*time.Second))
	if _, ok := st.EVPN("r1"); ok {
		t.Fatal("EVPN(removed) = true, want false")
	}
}

func TestEVPNStore_initialSyncCoalescingAndDomainSnapshotSinkGating(t *testing.T) {
	// 1. Journal-like sink (WantsFullSnapshot == false):
	//    - 100 pre-sync updates coalesce to 1 snapshot on StreamSynced (because ESI/EVI state is present).
	//    - Post-sync count fluctuations & unchanged refreshes emit 0 snapshots.
	//    - Post-sync ESI/EVI state transitions emit immediately.
	sink := &domainFilteredSink{wantsFull: false}
	st := newEVPNTestStore(sink, Device{Name: "oc1", Platform: "openconfig"})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(30 * time.Second)
	t2 := t1.Add(30 * time.Second)
	esi1 := "00:11:22:33:44:55:66:77:88:99"

	countEVPN := func() int {
		var n int
		for _, ev := range sink.events {
			if ev.Kind == EVPNUpdate {
				n++
			}
		}
		return n
	}

	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	for i := 0; i < 100; i++ {
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainEVPN, Device: "oc1", Interface: fmt.Sprintf("%d", 100+i), Field: semantic.EVPNVNI, Uint: uint64(10100 + i), RecvTS: t0},
			{Domain: semantic.DomainEVPN, Device: "oc1", Interface: fmt.Sprintf("%d", 100+i), Field: semantic.EVPNMacCount, Uint: uint64(i), RecvTS: t0},
		})
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIDesignatedForwarder, Bool: true, RecvTS: t0},
	})
	if got := countEVPN(); got != 0 {
		t.Fatalf("pre-sync EVPNUpdate events = %d, want 0", got)
	}
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))
	if got := countEVPN(); got != 1 {
		t.Fatalf("post-sync EVPNUpdate events = %d, want 1", got)
	}

	// Routine count updates and identical state refreshes emit 0 events when wantsFull == false.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNMacCount, Uint: 999, RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNIpCount, Uint: 555, RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNType2Routes, Uint: 123, RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNType3Routes, Uint: 10, RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNType5Routes, Uint: 44, RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNOperState, Str: "UP", RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIDesignatedForwarder, Bool: true, RecvTS: t1},
	})
	if got := countEVPN(); got != 1 {
		t.Fatalf("after routine count/refresh EVPNUpdate events = %d, want still 1", got)
	}

	// ESI oper-state transition emits immediately even with wantsFull == false.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "DOWN", RecvTS: t2},
	})
	if got := countEVPN(); got != 2 {
		t.Fatalf("after ESI state change EVPNUpdate events = %d, want 2", got)
	}

	// 2. Count-only device with wantsFull == false emits 0 events even across initial sync.
	sink2 := &domainFilteredSink{wantsFull: false}
	stNoJ := newEVPNTestStore(sink2, Device{Name: "eos1", Platform: "arista-eos"})
	stNoJ.SetStream("eos1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	for i := 0; i < 100; i++ {
		stNoJ.Apply([]semantic.Observation{
			{Domain: semantic.DomainEVPN, Device: "eos1", Interface: fmt.Sprintf("%d", 100+i), Field: semantic.EVPNVNI, Uint: uint64(10100 + i), RecvTS: t0},
		})
	}
	stNoJ.SetStream("eos1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))
	for _, ev := range sink2.events {
		if ev.Kind == EVPNUpdate {
			t.Fatalf("count-only sync with wantsFull=false emitted unexpected EVPNUpdate: %+v", ev)
		}
	}

	// 3. WS subscriber sink (wantsFull == true): 100 pre-sync updates coalesce to 1 on StreamSynced,
	//    and post-sync count updates emit immediately.
	wsSink := &domainFilteredSink{wantsFull: true}
	stWS := newEVPNTestStore(wsSink, Device{Name: "eos2", Platform: "arista-eos"})
	stWS.SetStream("eos2", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	for i := 0; i < 100; i++ {
		stWS.Apply([]semantic.Observation{
			{Domain: semantic.DomainEVPN, Device: "eos2", Interface: fmt.Sprintf("%d", 100+i), Field: semantic.EVPNMacCount, Uint: uint64(i), RecvTS: t0},
		})
	}
	for _, ev := range wsSink.events {
		if ev.Kind == EVPNUpdate {
			t.Fatalf("wsSink pre-sync emitted unexpected EVPNUpdate: %+v", ev)
		}
	}
	stWS.SetStream("eos2", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))
	stWS.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "eos2", Interface: "100", Field: semantic.EVPNMacCount, Uint: 500, RecvTS: t1},
	})
	var wsEvs int
	for _, ev := range wsSink.events {
		if ev.Kind == EVPNUpdate {
			wsEvs++
		}
	}
	if wsEvs != 2 {
		t.Fatalf("wsSink EVPNUpdate events = %d, want 2 (1 coalesced sync + 1 live count update)", wsEvs)
	}
}

func TestEVPNStore_inPlaceLeafMutationAndDisabledZeroAlloc(t *testing.T) {
	// Steady-state uint64/bool updates mutate leaf pointers in place (0 allocs when wantsFull=false).
	sink := &domainFilteredSink{wantsFull: false}
	st := newEVPNTestStore(sink, Device{Name: "oc1", Platform: "openconfig"})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Field: semantic.EVPNVXLANEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNMacCount, Uint: 10, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: "00:11", Field: semantic.EVPNESIDesignatedForwarder, Bool: true, RecvTS: t0},
	})
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	dev := st.getDevice("oc1")
	es := domainStoreOf[*evpnStore](dev, semantic.DomainEVPN)
	origVXLANPtr := es.vxlanEnabled
	origMACPtr := es.instances["100"].macCount
	origDFPtr := es.esis["00:11"].designatedForwarder

	batch := []semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Field: semantic.EVPNVXLANEnabled, Bool: true, RecvTS: t0.Add(2 * time.Second)},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNMacCount, Uint: 11, RecvTS: t0.Add(2 * time.Second)},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: "00:11", Field: semantic.EVPNESIDesignatedForwarder, Bool: true, RecvTS: t0.Add(2 * time.Second)},
	}
	for i := 0; i < 10; i++ {
		batch[1].Uint++
		st.Apply(batch)
	}
	if es.vxlanEnabled != origVXLANPtr || es.instances["100"].macCount != origMACPtr || es.esis["00:11"].designatedForwarder != origDFPtr {
		t.Fatal("steady-state leaf pointers were reallocated instead of mutated in place")
	}
	if *es.instances["100"].macCount != 21 {
		t.Fatalf("macCount = %d, want 21", *es.instances["100"].macCount)
	}
	ctx := applyCtx{hasSink: true}
	allocs := testing.AllocsPerRun(100, func() {
		batch[1].Uint++
		es.Apply(dev, batch, &ctx)
	})
	if allocs != 0 {
		t.Fatalf("steady-state evpnStore.Apply allocs = %.1f, want 0", allocs)
	}

	// Disabled DomainEVPN allocates nil store and 0 heap allocations on Apply.
	stDis := New(Options{StaleAfter: 5 * time.Second}, nil)
	stDis.AddDevice(Device{Name: "noevpn", Domains: []semantic.Domain{semantic.DomainInterface}})
	disDev := stDis.getDevice("noevpn")
	if disDev.stores[semantic.DomainEVPN] != nil {
		t.Fatal("disabled DomainEVPN allocated a store; want nil")
	}
	if _, ok := stDis.EVPN("noevpn"); ok {
		t.Fatal("Store.EVPN(noevpn) = true when disabled; want false")
	}
	if len(stDis.AllEVPN()) != 0 {
		t.Fatal("Store.AllEVPN() non-empty when disabled")
	}
	disBatch := []semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "noevpn", Interface: "403", Field: semantic.EVPNVNI, Uint: 30403, RecvTS: t0},
	}
	disAllocs := testing.AllocsPerRun(100, func() {
		stDis.Apply(disBatch)
	})
	if disAllocs != 0 {
		t.Fatalf("disabled DomainEVPN Apply allocs = %.1f, want 0", disAllocs)
	}
}

func TestEVPNStore_concurrentAccessAndDeepCopy(t *testing.T) {
	st := newEVPNTestStore(nil, Device{Name: "r1", Platform: "openconfig"})
	base := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	esi := "00:11:22:33:44:55:66:77:88:99"

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "r1", Field: semantic.EVPNVXLANEnabled, Bool: true, RecvTS: base},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNVNI, Uint: 30403, RecvTS: base},
		{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNImportRT, Strs: []string{"3:403"}, RecvTS: base},
		{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi, Field: semantic.EVPNESIDesignatedForwarder, Bool: true, RecvTS: base},
	})

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			ts := base.Add(time.Duration(i*30) * time.Second)
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainEVPN, Device: "r1", Interface: "403", Field: semantic.EVPNMacCount, Uint: uint64(100 + i), RecvTS: ts},
				{Domain: semantic.DomainEVPN, Device: "r1", NeighborKey: esi, Field: semantic.EVPNESIDesignatedForwarder, Bool: true, RecvTS: ts},
			})
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			if snap, ok := st.EVPN("r1"); ok {
				if snap.VXLANEnabled != nil {
					*snap.VXLANEnabled = false
				}
				if snap.MACCount != nil {
					*snap.MACCount = 777777
				}
				if len(snap.Instances) > 0 {
					if snap.Instances[0].VNI != nil {
						*snap.Instances[0].VNI = 999999
					}
					if len(snap.Instances[0].ImportRTs) > 0 {
						snap.Instances[0].ImportRTs[0] = "corrupt"
					}
				}
				if len(snap.ESIs) > 0 && snap.ESIs[0].DesignatedForwarder != nil {
					*snap.ESIs[0].DesignatedForwarder = false
				}
			}
			_ = st.AllEVPN()
		}
	}()
	wg.Wait()

	snap, ok := st.EVPN("r1")
	if !ok || snap.VXLANEnabled == nil || !*snap.VXLANEnabled ||
		snap.MACCount == nil || *snap.MACCount != 159 ||
		*snap.Instances[0].VNI != 30403 || !slices.Equal(snap.Instances[0].ImportRTs, []string{"3:403"}) ||
		!*snap.ESIs[0].DesignatedForwarder {
		t.Fatalf("final snapshot corrupted: %+v", snap)
	}
}

func TestEVPNStore_fivePartIMETLabelDeleteRemovesVLANVNI(t *testing.T) {
	st := newEVPNTestStore(nil, Device{Name: "eos1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	st.SetStream("eos1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)

	// Seed VLAN 503 with VNI from imetLabel/503/storage and VLAN 403 with both VLAN-ID and imetLabel VNI.
	seedResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: t0.UnixNano(),
		Update: []*gnmipb.Update{
			{
				Path: &gnmipb.Path{Origin: "eos_native", Elem: []*gnmipb.PathElem{
					{Name: "Sysdb"}, {Name: "evpn"}, {Name: "status"}, {Name: "imetLabel"}, {Name: "503"}, {Name: "storage"},
				}},
				Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 16807719}},
			},
			{
				Path: &gnmipb.Path{Origin: "eos_native", Elem: []*gnmipb.PathElem{
					{Name: "Sysdb"}, {Name: "evpn"}, {Name: "status"}, {Name: "imetLabel"}, {Name: "403"}, {Name: "storage"},
				}},
				Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 16807619}},
			},
			{
				Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{
					{Name: "arista"}, {Name: "eos"}, {Name: "evpn"}, {Name: "evpn-instances"},
					{Name: "evpn-instance", Key: map[string]string{"name": "403"}},
					{Name: "vlans"}, {Name: "vlan", Key: map[string]string{"vlan-id": "403"}}, {Name: "config"}, {Name: "vlan-id"},
				}},
				Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 403}},
			},
		},
	}}}
	res := semantic.Normalize("eos1", seedResp, t0)
	st.Apply(res.Observations)
	st.SetStream("eos1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	// Send 5-part ON_CHANGE deletes for imetLabel/503 and imetLabel/403.
	delResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: t0.Add(2 * time.Second).UnixNano(),
		Delete: []*gnmipb.Path{
			{Origin: "eos_native", Elem: []*gnmipb.PathElem{
				{Name: "Sysdb"}, {Name: "evpn"}, {Name: "status"}, {Name: "imetLabel"}, {Name: "503"},
			}},
			{Origin: "eos_native", Elem: []*gnmipb.PathElem{
				{Name: "Sysdb"}, {Name: "evpn"}, {Name: "status"}, {Name: "imetLabel"}, {Name: "403"},
			}},
		},
	}}}
	delRes := semantic.Normalize("eos1", delResp, t0.Add(2*time.Second))
	if delRes.Unmapped != 0 || delRes.DecodeErrors != 0 || len(delRes.Observations) != 2 {
		t.Fatalf("5-part imetLabel Delete normalize = %+v", delRes)
	}
	st.Apply(delRes.Observations)

	snap, _ := st.EVPN("eos1")
	if snap.EVICount != 1 || snap.Instances[0].Name != "403" || snap.Instances[0].VNI != nil ||
		snap.Instances[0].VLAN == nil || *snap.Instances[0].VLAN != 403 {
		t.Fatalf("after 5-part imetLabel deletes snap = %+v, want only EVI 403 with nil VNI and VLAN 403", snap)
	}
}

func TestEVPNStore_promSummaryMatchesSnapshotAndHandlesStaleEmpty(t *testing.T) {
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	st := newEVPNTestStore(nil,
		Device{Name: "eos1", Platform: "arista-eos"},
		Device{Name: "oc1", Platform: "openconfig"},
		Device{Name: "empty1", Platform: "arista-eos"},
		Device{Name: "vxonly", Platform: "arista-eos"},
		Device{Name: "noevpn", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainInterface}},
	)

	// eos1: EOS fixture replay (VXLANEnabled=true, 5 EVIs, 0 ESIs, nil MAC/route counts)
	batches, decodeErrs := evpnFixtureBatches(t, "eos-4.34.0F", "eos1", "evpn.json", t0)
	if decodeErrs != 0 {
		t.Fatalf("decodeErrs = %d", decodeErrs)
	}
	st.SetStream("eos1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	for _, b := range batches {
		st.Apply(b)
	}
	st.SetStream("eos1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	// oc1: 2 EVIs + 3 ESIs + MAC/route counts
	esi1 := "00:11:22:33:44:55:66:77:88:99"
	esi2 := "00:11:22:33:44:55:66:77:88:aa"
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNVNI, Uint: 10100, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNMacCount, Uint: 35, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNType2Routes, Uint: 42, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNType3Routes, Uint: 8, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNVrf, Str: "VRF_PROD", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNType5Routes, Uint: 12, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi2, Field: semantic.EVPNESIState, Str: "DOWN", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi2, Field: semantic.EVPNESIInterface, Str: "Po20", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIInterface, Str: "Po10", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIDesignatedForwarder, Bool: true, RecvTS: t0},
	})
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	// vxonly: only VXLANEnabled set -> HasData() must be true
	st.SetStream("vxonly", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "vxonly", Field: semantic.EVPNVXLANEnabled, Bool: true, RecvTS: t0},
	})
	st.SetStream("vxonly", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	// Mark oc1 stale to verify TelemetryState propagation.
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamDisconnected, nil, t0.Add(10*time.Second))

	assertMatchesSnap := func(dev string) {
		t.Helper()
		full, fok := st.EVPN(dev)
		sum, sok := st.EVPNPromSummary(dev)
		if fok != sok {
			t.Fatalf("%s: ok mismatch full=%v summary=%v", dev, fok, sok)
		}
		if !fok {
			return
		}
		if sum.HasData() != full.HasData() || sum.Device != full.Device || sum.TelemetryState != full.TelemetryState ||
			sum.EVICount != full.EVICount || !equalUintPtr(sum.MACCount, full.MACCount) ||
			!equalUintPtr(sum.Type2Routes, full.Type2Routes) || !equalUintPtr(sum.Type3Routes, full.Type3Routes) ||
			!equalUintPtr(sum.Type5Routes, full.Type5Routes) || !slices.EqualFunc(sum.ESIs, full.ESIs, equalEVPNESI) {
			t.Fatalf("%s: summary %+v != full %+v", dev, sum, full)
		}
	}

	for _, dev := range []string{"eos1", "oc1", "empty1", "vxonly", "noevpn", "unknown"} {
		assertMatchesSnap(dev)
	}

	allFull := st.AllEVPN()
	allSum := st.AllEVPNPromSummaries()
	if len(allSum) != len(allFull) || len(allSum) != 3 {
		t.Fatalf("AllEVPNPromSummaries len = %d, AllEVPN len = %d, want 3", len(allSum), len(allFull))
	}
	for i := range allFull {
		if allSum[i].Device != allFull[i].Device || allSum[i].TelemetryState != allFull[i].TelemetryState ||
			allSum[i].EVICount != allFull[i].EVICount || !equalUintPtr(allSum[i].MACCount, allFull[i].MACCount) ||
			!equalUintPtr(allSum[i].Type2Routes, allFull[i].Type2Routes) || !equalUintPtr(allSum[i].Type3Routes, allFull[i].Type3Routes) ||
			!equalUintPtr(allSum[i].Type5Routes, allFull[i].Type5Routes) || !slices.EqualFunc(allSum[i].ESIs, allFull[i].ESIs, equalEVPNESI) {
			t.Fatalf("AllEVPNPromSummaries[%d] %+v != AllEVPN[%d] %+v", i, allSum[i], i, allFull[i])
		}
	}

	// Mutating summary pointers/slices must not corrupt store state.
	ocSum, _ := st.EVPNPromSummary("oc1")
	*ocSum.MACCount = 999999
	*ocSum.ESIs[0].DesignatedForwarder = false
	ocCheck, _ := st.EVPN("oc1")
	if *ocCheck.MACCount != 35 || !*ocCheck.ESIs[0].DesignatedForwarder {
		t.Fatalf("EVPNPromSummary mutation leaked into store: %+v", ocCheck)
	}

	// Removed device returns false.
	st.RemoveDevice("vxonly", t0.Add(20*time.Second))
	if _, ok := st.EVPNPromSummary("vxonly"); ok {
		t.Fatal("EVPNPromSummary(removed) = true, want false")
	}

	// EOS summary with 0 ESIs and nil counts has 0 heap allocs.
	if allocs := testing.AllocsPerRun(100, func() {
		_, _ = st.EVPNPromSummary("eos1")
	}); allocs != 0 {
		t.Fatalf("EOS EVPNPromSummary allocs = %.1f, want 0", allocs)
	}
}

func equalUintPtr(a, b *uint64) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func equalEVPNESI(a, b EVPNESI) bool {
	dfEq := (a.DesignatedForwarder == nil && b.DesignatedForwarder == nil) ||
		(a.DesignatedForwarder != nil && b.DesignatedForwarder != nil && *a.DesignatedForwarder == *b.DesignatedForwarder)
	return a.ESI == b.ESI && a.Interface == b.Interface && a.OperState == b.OperState &&
		dfEq && a.RedundancyMode == b.RedundancyMode && a.LastUpdate.Equal(b.LastUpdate)
}
