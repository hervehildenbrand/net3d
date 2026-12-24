package api

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"
	"google.golang.org/protobuf/encoding/protojson"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func replayEVPNFixture(t *testing.T, st *state.Store, platform, device, name string, baseTS time.Time) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", platform, name))
	if err != nil {
		t.Fatal(err)
	}
	var raw []json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		t.Fatal(err)
	}
	st.SetStream(device, semantic.DomainEVPN, gnmi.StreamConnected, nil, baseTS)
	for i, r := range raw {
		resp := &gnmipb.SubscribeResponse{}
		if err := protojson.Unmarshal(r, resp); err != nil {
			t.Fatalf("%s[%d]: %v", name, i, err)
		}
		res := semantic.Normalize(device, resp, baseTS.Add(time.Duration(i)*time.Millisecond))
		if res.DecodeErrors != 0 {
			t.Fatalf("%s[%d] decodeErrors = %d", name, i, res.DecodeErrors)
		}
		if len(res.Observations) > 0 {
			st.Apply(res.Observations)
		}
	}
	st.SetStream(device, semantic.DomainEVPN, gnmi.StreamSynced, nil, baseTS.Add(time.Second))
}

func evpnFixtureStore(t *testing.T) (*state.Store, *Journal) {
	t.Helper()
	j := NewJournal(128)
	st := state.New(state.Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, j)

	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.1:6030",
		Domains: []semantic.Domain{semantic.DomainEVPN},
	})
	st.AddDevice(state.Device{
		Name: "oc1", Platform: "openconfig", Address: "192.0.2.2:57400",
		Domains: []semantic.Domain{semantic.DomainEVPN},
	})
	st.AddDevice(state.Device{
		Name: "noevpn1", Platform: "arista-eos", Address: "192.0.2.3:6030",
		Domains: []semantic.Domain{semantic.DomainInterface},
	})

	replayEVPNFixture(t, st, "eos-4.34.0F", "eos1", "evpn.json", t0)

	esi1 := "00:11:22:33:44:55:66:77:88:99"
	esi2 := "00:11:22:33:44:55:66:77:88:aa"
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNVNI, Uint: 10100, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNVlan, Uint: 100, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNRouteDistinguisher, Str: "198.51.100.2:100", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNImportRT, Strs: []string{"65001:100"}, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNExportRT, Strs: []string{"65001:100"}, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNType2Routes, Uint: 42, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNType3Routes, Uint: 8, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNMacCount, Uint: 35, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNIpCount, Uint: 19, RecvTS: t0},

		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNVrf, Str: "VRF_PROD", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNVNI, Uint: 20200, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNType5Routes, Uint: 12, RecvTS: t0},

		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIInterface, Str: "Port-Channel10", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIDesignatedForwarder, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIRedundancyMode, Str: "ALL_ACTIVE", RecvTS: t0},

		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi2, Field: semantic.EVPNESIInterface, Str: "Port-Channel20", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi2, Field: semantic.EVPNESIState, Str: "DOWN", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi2, Field: semantic.EVPNESIDesignatedForwarder, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi2, Field: semantic.EVPNESIRedundancyMode, Str: "SINGLE_ACTIVE", RecvTS: t0},
	})
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	return st, j
}

func TestREST_evpn_endpointsAndNotFound(t *testing.T) {
	// Empty fleet returns [] (never null).
	emptySt := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	emptyH := NewREST(emptySt, "1.2.3", nil, nil)
	code, body := get(t, emptyH, "/api/v1/evpn")
	if code != 200 || strings.TrimSpace(body) != "[]" {
		t.Fatalf("empty /api/v1/evpn = (%d, %q), want (200, [])", code, body)
	}

	st, j := evpnFixtureStore(t)
	h := NewREST(st, "1.2.3", nil, j)

	code, body = get(t, h, "/api/v1/evpn")
	if code != 200 {
		t.Fatalf("/api/v1/evpn: code=%d body=%s", code, body)
	}
	var all []EVPNStateDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 2 || all[0].Device != "eos1" || all[1].Device != "oc1" {
		t.Fatalf("all=%+v err=%v", all, err)
	}

	code, body = get(t, h, "/api/v1/devices/eos1/evpn")
	if code != 200 {
		t.Fatalf("/api/v1/devices/eos1/evpn: code=%d body=%s", code, body)
	}
	var rawEOS map[string]any
	if err := json.Unmarshal([]byte(body), &rawEOS); err != nil {
		t.Fatal(err)
	}
	if rawEOS["device"] != "eos1" || rawEOS["telemetry_state"] != "LIVE" || rawEOS["vxlan_enabled"] != true ||
		rawEOS["evi_count"] != float64(5) || rawEOS["l2_vni_count"] != float64(3) || rawEOS["l3_vni_count"] != float64(2) ||
		rawEOS["esi_count"] != float64(0) || rawEOS["esi_down_count"] != float64(0) {
		t.Fatalf("eos1 JSON mismatch: %v", rawEOS)
	}
	for _, omitted := range []string{"mac_count", "ip_count", "type2_routes", "type3_routes", "type5_routes"} {
		if _, exists := rawEOS[omitted]; exists {
			t.Errorf("eos1 expected %q omitted when nil, got %v", omitted, rawEOS[omitted])
		}
	}
	if esis, ok := rawEOS["esis"].([]any); !ok || len(esis) != 0 {
		t.Fatalf("eos1 esis = %T %v, want non-nil empty []", rawEOS["esis"], rawEOS["esis"])
	}

	code, body = get(t, h, "/api/v1/devices/oc1/evpn")
	if code != 200 {
		t.Fatalf("/api/v1/devices/oc1/evpn: code=%d body=%s", code, body)
	}
	var ocDTO EVPNStateDTO
	if err := json.Unmarshal([]byte(body), &ocDTO); err != nil {
		t.Fatal(err)
	}
	if ocDTO.EVICount != 2 || ocDTO.L2VNICount != 1 || ocDTO.L3VNICount != 1 || ocDTO.ESICount != 2 || ocDTO.ESIDownCount != 1 ||
		ocDTO.MACCount == nil || *ocDTO.MACCount != 35 || ocDTO.IPCount == nil || *ocDTO.IPCount != 19 ||
		ocDTO.Type2Routes == nil || *ocDTO.Type2Routes != 42 ||
		ocDTO.Type3Routes == nil || *ocDTO.Type3Routes != 8 ||
		ocDTO.Type5Routes == nil || *ocDTO.Type5Routes != 12 ||
		len(ocDTO.Instances) != 2 || len(ocDTO.ESIs) != 2 {
		t.Fatalf("oc1 DTO mismatch: %+v", ocDTO)
	}

	if code, body = get(t, h, "/api/v1/devices/noevpn1/evpn"); code != 404 || !strings.Contains(body, "DOMAIN_NOT_ENABLED") {
		t.Errorf("disabled device /evpn: code=%d body=%s, want 404 DOMAIN_NOT_ENABLED", code, body)
	}
	if code, _ = get(t, h, "/api/v1/devices/nope/evpn"); code != 404 {
		t.Errorf("unknown device /evpn: code=%d, want 404", code)
	}
}

func TestWS_evpn_snapshotAndUpdates(t *testing.T) {
	_, st, srv := newHubServer(t)
	st.AddDevice(state.Device{
		Name: "oc1", Platform: "openconfig", Address: "192.0.2.10:57400",
		Domains: []semantic.Domain{semantic.DomainEVPN},
	})
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNVNI, Uint: 10100, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNMacCount, Uint: 25, RecvTS: t0},
	})
	st.SetStream("oc1", semantic.DomainEVPN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	ws := dial(t, srv)
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"oc1"}, "metrics": []string{"evpn.*"}, "snapshot": true}})
	if ack := ws.read(); ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 2 {
		t.Fatalf("expected subscribed with 2 metrics, got %+v", ack)
	}
	snap := ws.readUntil(func(m msg) bool { return m["type"] == "evpn_update" && m["snapshot"] == true })
	if snap["device"] != "oc1" || snap["telemetry_state"] != "LIVE" || snap["evpn"] == nil {
		t.Fatalf("unexpected evpn snapshot: %+v", snap)
	}

	t1 := t0.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNMacCount, Uint: 40, RecvTS: t1},
	})
	live := ws.readUntil(func(m msg) bool { return m["type"] == "evpn_update" && m["snapshot"] == nil })
	evpnObj := live["evpn"].(map[string]any)
	if evpnObj["evi_count"] != float64(1) || evpnObj["mac_count"] != float64(40) {
		t.Fatalf("unexpected live evpn update: %+v", evpnObj)
	}

	sub := &subscription{domains: map[semantic.Domain]bool{semantic.DomainEVPN: true}}
	eSnap, _ := st.EVPN("oc1")
	for _, isSnap := range []bool{false, true} {
		q := queued{ev: state.Event{Kind: state.EVPNUpdate, Device: "oc1", At: t1, EVPN: &eSnap}, snapshot: isSnap}
		if got, want := len(encodeEvent(q, sub)), eventMapCap(q, sub); got != want {
			t.Errorf("snapshot=%v: len(encodeEvent)=%d != eventMapCap=%d", isSnap, got, want)
		}
	}
}

func TestJournal_evpn_meaningfulTransitionsOnly(t *testing.T) {
	st, j := evpnFixtureStore(t)
	seq0 := j.Since(0, "oc1", 100).Newest
	esi1 := "00:11:22:33:44:55:66:77:88:99"
	esi3 := "00:11:22:33:44:55:66:77:88:bb"

	// Initial fixture should have recorded ESI appear entries for esi1 & esi2 on oc1, and 0 evpn entries on eos1.
	if eosEvents := j.Since(0, "eos1", 100).Events; true {
		for _, e := range eosEvents {
			if e.Type == "evpn" {
				t.Fatalf("EOS fixture with no ESIs/operState produced evpn journal entry: %+v", e)
			}
		}
	}
	var initAppeared int
	for _, e := range j.Since(0, "oc1", 100).Events {
		if e.Type == "evpn" && e.Change == "appeared" {
			initAppeared++
		}
	}
	if initAppeared != 2 {
		t.Fatalf("initial oc1 ESI appeared count = %d, want 2", initAppeared)
	}

	// Routine MAC/IP/route count fluctuations & identical refreshes must emit 0 journal entries.
	t1 := t0.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNMacCount, Uint: 90, RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNIpCount, Uint: 50, RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNType2Routes, Uint: 110, RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNType3Routes, Uint: 12, RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "200", Field: semantic.EVPNType5Routes, Uint: 99, RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNOperState, Str: "UP", RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t1},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIDesignatedForwarder, Bool: true, RecvTS: t1},
	})
	if got := j.Since(seq0, "oc1", 100).Events; len(got) != 0 {
		t.Fatalf("routine count/refresh emitted journal entries: %+v", got)
	}

	// Meaningful transitions: esi1 state UP->DOWN, esi1 DF true->false, EVI 100 UP->DOWN then DOWN->UP, esi3 appear & disappear.
	t2 := t1.Add(30 * time.Second)
	t3 := t2.Add(30 * time.Second)
	t4 := t3.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "DOWN", RecvTS: t2},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIDesignatedForwarder, Bool: false, RecvTS: t2},
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNOperState, Str: "DOWN", RecvTS: t2},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi3, Field: semantic.EVPNESIInterface, Str: "Port-Channel30", RecvTS: t2},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi3, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t2},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNOperState, Str: "UP", RecvTS: t3},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi3, Field: semantic.EVPNESIEntity, Delete: true, RecvTS: t3},
	})
	_ = t4

	events := j.Since(seq0, "oc1", 100).Events
	var esiDown, dfFlip, eviDown, eviUp, esi3Appear, esi3Remove int
	for _, e := range events {
		if e.Type != "evpn" || e.Domain != "evpn" {
			t.Fatalf("unexpected non-evpn entry: %+v", e)
		}
		switch {
		case e.NeighborID == esi1 && e.Field == "esi_state" && e.From == "UP" && e.To == "DOWN":
			esiDown++
		case e.NeighborID == esi1 && e.Field == "esi_df" && e.From == "true" && e.To == "false":
			dfFlip++
		case e.Interface == "100" && e.Field == "evi_state" && e.From == "UP" && e.To == "DOWN":
			eviDown++
		case e.Interface == "100" && e.Field == "evi_state" && e.From == "DOWN" && e.To == "UP":
			eviUp++
		case e.NeighborID == esi3 && e.Change == "appeared":
			esi3Appear++
		case e.NeighborID == esi3 && e.Change == "removed":
			esi3Remove++
		}
	}
	if esiDown != 1 || dfFlip != 1 || eviDown != 1 || eviUp != 1 || esi3Appear != 1 || esi3Remove != 1 {
		t.Fatalf("evpn journal counts = esiDown:%d dfFlip:%d eviDown:%d eviUp:%d esi3Appear:%d esi3Remove:%d (events=%+v)",
			esiDown, dfFlip, eviDown, eviUp, esi3Appear, esi3Remove, events)
	}

	// Steady-state Journal.Publish on unchanged EVPNUpdate is 0 allocs.
	snap, _ := st.EVPN("oc1")
	ev := state.Event{Kind: state.EVPNUpdate, Device: "oc1", At: t4, EVPN: &snap}
	j.Publish(ev)
	allocs := testing.AllocsPerRun(100, func() {
		j.Publish(ev)
	})
	if allocs != 0 {
		t.Fatalf("steady-state EVPN Journal.Publish allocs = %.1f, want 0", allocs)
	}

	// Deleting EVI 100 from snapshot forgets its prior oper_state so re-appearing with DOWN does not transition from UP.
	seqBeforeEVIDel := j.Since(0, "oc1", 100).Newest
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNEntity, Delete: true, RecvTS: t4.Add(time.Second)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", Interface: "100", Field: semantic.EVPNOperState, Str: "DOWN", RecvTS: t4.Add(2 * time.Second)},
	})
	if got := j.Since(seqBeforeEVIDel, "oc1", 100).Events; len(got) != 0 {
		t.Fatalf("EVI re-appearance after deletion emitted unexpected journal entries: %+v", got)
	}

	// Clearing esi1 interface before removing esi1 updates cached interface to "" instead of keeping stale Port-Channel10.
	seqBeforeESIClear := j.Since(0, "oc1", 100).Newest
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIInterface, Delete: true, RecvTS: t4.Add(3 * time.Second)},
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIState, Str: "UP", RecvTS: t4.Add(3 * time.Second)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainEVPN, Device: "oc1", NeighborKey: esi1, Field: semantic.EVPNESIEntity, Delete: true, RecvTS: t4.Add(4 * time.Second)},
	})
	var removedESI []Entry
	for _, e := range j.Since(seqBeforeESIClear, "oc1", 100).Events {
		if e.Type == "evpn" && e.Change == "removed" && e.NeighborID == esi1 {
			removedESI = append(removedESI, e)
		}
	}
	if len(removedESI) != 1 || removedESI[0].Interface != "" {
		t.Fatalf("removed ESI after interface clear = %+v, want Interface=\"\"", removedESI)
	}
}

func TestProm_evpn_seriesBoundedCardinalityAndPedantic(t *testing.T) {
	st, _ := evpnFixtureStore(t)
	reg := prometheus.NewPedanticRegistry()
	c := NewCollector(st, nil)
	if err := reg.Register(c); err != nil {
		t.Fatalf("PedanticRegistry.Register: %v", err)
	}

	want := `
		# HELP network_evpn_esi_up Whether an EVPN Ethernet Segment (ESI) is operationally UP (1) or not (0).
		# TYPE network_evpn_esi_up gauge
		network_evpn_esi_up{device="oc1",esi="00:11:22:33:44:55:66:77:88:99",interface="Port-Channel10"} 1
		network_evpn_esi_up{device="oc1",esi="00:11:22:33:44:55:66:77:88:aa",interface="Port-Channel20"} 0
		# HELP network_evpn_instances_total Number of active EVPN instances (EVIs) reported on a device.
		# TYPE network_evpn_instances_total gauge
		network_evpn_instances_total{device="eos1"} 5
		network_evpn_instances_total{device="oc1"} 2
		# HELP network_evpn_mac_entries_total Total EVPN MAC entries across all EVPN instances on a device.
		# TYPE network_evpn_mac_entries_total gauge
		network_evpn_mac_entries_total{device="oc1"} 35
		# HELP network_evpn_routes_total Total EVPN routes across all EVPN instances on a device by route type.
		# TYPE network_evpn_routes_total gauge
		network_evpn_routes_total{device="oc1",route_type="type2"} 42
		network_evpn_routes_total{device="oc1",route_type="type3"} 8
		network_evpn_routes_total{device="oc1",route_type="type5"} 12
	`
	if err := testutil.GatherAndCompare(reg, strings.NewReader(want),
		"network_evpn_instances_total",
		"network_evpn_mac_entries_total",
		"network_evpn_routes_total",
		"network_evpn_esi_up",
	); err != nil {
		t.Fatal(err)
	}

	// Verify bounded cardinality: no EVPN family carries evi, mac, vtep, or ip labels.
	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("PedanticRegistry.Gather: %v", err)
	}
	for _, mf := range mfs {
		if !strings.HasPrefix(mf.GetName(), "network_evpn_") {
			continue
		}
		for _, m := range mf.GetMetric() {
			for _, lp := range m.GetLabel() {
				switch lp.GetName() {
				case "device", "route_type", "esi", "interface":
				default:
					t.Fatalf("unbounded/unexpected label %q on %s", lp.GetName(), mf.GetName())
				}
			}
		}
	}
}
