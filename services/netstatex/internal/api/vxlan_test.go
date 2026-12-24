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

func replayVXLANFixture(t *testing.T, st *state.Store, platform, device, name string, baseTS time.Time) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", platform, name))
	if err != nil {
		t.Fatal(err)
	}
	var raw []json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		t.Fatal(err)
	}
	st.SetStream(device, semantic.DomainVXLAN, gnmi.StreamConnected, nil, baseTS)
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
	st.SetStream(device, semantic.DomainVXLAN, gnmi.StreamSynced, nil, baseTS.Add(time.Second))
}

func vxlanFixtureStore(t *testing.T) (*state.Store, *Journal) {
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
		Domains: []semantic.Domain{semantic.DomainVXLAN},
	})
	st.AddDevice(state.Device{
		Name: "eos2", Platform: "arista-eos", Address: "192.0.2.2:6030",
		Domains: []semantic.Domain{semantic.DomainVXLAN},
	})
	st.AddDevice(state.Device{
		Name: "novxlan1", Platform: "arista-eos", Address: "192.0.2.3:6030",
		Domains: []semantic.Domain{semantic.DomainInterface},
	})

	replayVXLANFixture(t, st, "eos-4.34.0F", "eos1", "vxlan.json", t0)

	st.SetStream("eos2", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos2", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "DOWN", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos2", Interface: "Vxlan1", Field: semantic.VXLANAdminState, Str: "DOWN", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos2", Interface: "Vxlan1", NeighborKey: "vlan:100", Extra: &semantic.Scope{Key: "100"}, Field: semantic.VXLANVNIVlan, Uint: 10100, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos2", Interface: "Vxlan1", NeighborKey: "10100", Extra: &semantic.Scope{Key: "10100"}, Field: semantic.VXLANVNIOperState, Str: "DOWN", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos2", Interface: "Vxlan1", NeighborKey: "10100", Extra: &semantic.Scope{Key: "10100"}, Field: semantic.VXLANVNIFloodVTEPCount, Uint: 2, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos2", NeighborKey: "198.51.100.21", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t0},
	})
	st.SetStream("eos2", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	return st, j
}

func TestREST_vxlan_endpointsAndNotFound(t *testing.T) {
	// Empty fleet returns [] (never null).
	emptySt := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	emptyH := NewREST(emptySt, "1.2.3", nil, nil)
	code, body := get(t, emptyH, "/api/v1/vxlan")
	if code != 200 || strings.TrimSpace(body) != "[]" {
		t.Fatalf("empty /api/v1/vxlan = (%d, %q), want (200, [])", code, body)
	}

	st, j := vxlanFixtureStore(t)
	h := NewREST(st, "1.2.3", nil, j)

	code, body = get(t, h, "/api/v1/vxlan")
	if code != 200 {
		t.Fatalf("/api/v1/vxlan: code=%d body=%s", code, body)
	}
	var all []VXLANStateDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 2 || all[0].Device != "eos1" || all[1].Device != "eos2" {
		t.Fatalf("all=%+v err=%v", all, err)
	}

	code, body = get(t, h, "/api/v1/devices/eos1/vxlan")
	if code != 200 {
		t.Fatalf("/api/v1/devices/eos1/vxlan: code=%d body=%s", code, body)
	}
	var rawEOS map[string]any
	if err := json.Unmarshal([]byte(body), &rawEOS); err != nil {
		t.Fatal(err)
	}
	if rawEOS["device"] != "eos1" || rawEOS["telemetry_state"] != "LIVE" ||
		rawEOS["interface"] != "Vxlan1" || rawEOS["oper_state"] != "UP" || rawEOS["admin_state"] != "UP" ||
		rawEOS["source_interface"] != "Loopback3" || rawEOS["source_vtep"] != "198.51.100.10" ||
		rawEOS["udp_port"] != float64(4789) ||
		rawEOS["l2_vni_count"] != float64(2) || rawEOS["l3_vni_count"] != float64(2) ||
		rawEOS["vni_down_count"] != float64(0) || rawEOS["remote_vtep_count"] != float64(3) {
		t.Fatalf("eos1 JSON mismatch: %v", rawEOS)
	}
	if vteps, ok := rawEOS["remote_vteps"].([]any); !ok || len(vteps) != 3 {
		t.Fatalf("eos1 remote_vteps = %T %v, want 3 entries", rawEOS["remote_vteps"], rawEOS["remote_vteps"])
	}
	if tuns, ok := rawEOS["tunnels"].([]any); !ok || len(tuns) != 1 {
		t.Fatalf("eos1 tunnels = %T %v, want 1 entry", rawEOS["tunnels"], rawEOS["tunnels"])
	}
	vnis, ok := rawEOS["vnis"].([]any)
	if !ok || len(vnis) != 4 {
		t.Fatalf("eos1 vnis = %T %v, want 4 unique VNIs", rawEOS["vnis"], rawEOS["vnis"])
	}
	firstVNI := vnis[0].(map[string]any)
	for _, omitted := range []string{"vrf", "oper_state", "flood_vtep_count"} {
		if _, exists := firstVNI[omitted]; exists {
			t.Errorf("eos1 L2 VNI expected %q omitted when nil/empty, got %v", omitted, firstVNI[omitted])
		}
	}

	code, body = get(t, h, "/api/v1/devices/eos2/vxlan")
	if code != 200 {
		t.Fatalf("/api/v1/devices/eos2/vxlan: code=%d body=%s", code, body)
	}
	var eos2DTO VXLANStateDTO
	if err := json.Unmarshal([]byte(body), &eos2DTO); err != nil {
		t.Fatal(err)
	}
	if eos2DTO.L2VNICount != 1 || eos2DTO.L3VNICount != 0 || eos2DTO.VNIDownCount != 1 ||
		eos2DTO.RemoteVTEPCount != 1 || len(eos2DTO.VNIs) != 1 ||
		eos2DTO.VNIs[0].OperState == nil || *eos2DTO.VNIs[0].OperState != "DOWN" ||
		eos2DTO.VNIs[0].FloodVTEPCount == nil || *eos2DTO.VNIs[0].FloodVTEPCount != 2 {
		t.Fatalf("eos2 DTO mismatch: %+v", eos2DTO)
	}

	if code, body = get(t, h, "/api/v1/devices/novxlan1/vxlan"); code != 404 || !strings.Contains(body, "DOMAIN_NOT_ENABLED") {
		t.Errorf("disabled device /vxlan: code=%d body=%s, want 404 DOMAIN_NOT_ENABLED", code, body)
	}
	if code, body = get(t, h, "/api/v1/devices/nope/vxlan"); code != 404 || !strings.Contains(body, "DEVICE_NOT_FOUND") {
		t.Errorf("unknown device /vxlan: code=%d body=%s, want 404 DEVICE_NOT_FOUND", code, body)
	}
}

func TestWS_vxlan_snapshotAndUpdates(t *testing.T) {
	_, st, srv := newHubServer(t)
	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainVXLAN},
	})
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "vlan:403", Extra: &semantic.Scope{Key: "403"}, Field: semantic.VXLANVNIVlan, Uint: 30403, RecvTS: t0},
	})
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	ws := dial(t, srv)
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"eos1"}, "metrics": []string{"vxlan.*"}, "snapshot": true}})
	if ack := ws.read(); ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 2 {
		t.Fatalf("expected subscribed with 2 metrics, got %+v", ack)
	}
	snap := ws.readUntil(func(m msg) bool { return m["type"] == "vxlan_update" && m["snapshot"] == true })
	if snap["device"] != "eos1" || snap["telemetry_state"] != "LIVE" || snap["vxlan"] == nil {
		t.Fatalf("unexpected vxlan snapshot: %+v", snap)
	}

	t1 := t0.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t1},
	})
	live := ws.readUntil(func(m msg) bool { return m["type"] == "vxlan_update" && m["snapshot"] == nil })
	vxObj := live["vxlan"].(map[string]any)
	if vxObj["l2_vni_count"] != float64(1) || vxObj["remote_vtep_count"] != float64(1) {
		t.Fatalf("unexpected live vxlan update: %+v", vxObj)
	}

	sub := &subscription{domains: map[semantic.Domain]bool{semantic.DomainVXLAN: true}}
	vSnap, _ := st.VXLAN("eos1")
	for _, isSnap := range []bool{false, true} {
		q := queued{ev: state.Event{Kind: state.VXLANUpdate, Device: "eos1", At: t1, VXLAN: &vSnap}, snapshot: isSnap}
		if got, want := len(encodeEvent(q, sub)), eventMapCap(q, sub); got != want {
			t.Errorf("snapshot=%v: len(encodeEvent)=%d != eventMapCap=%d", isSnap, got, want)
		}
	}
}

func TestJournal_vxlan_transitionsOnly(t *testing.T) {
	st, j := vxlanFixtureStore(t)
	seq0 := j.Since(0, "eos1", 100).Newest

	// Initial eos1 fixture sync recorded 3 vtep_appeared entries (198.51.100.11/.12/.13) and 0 vti_state/vni_state entries.
	var initVTEPAppear, initOther int
	for _, e := range j.Since(0, "eos1", 100).Events {
		if e.Type != "vxlan" {
			continue
		}
		if e.Change == "appeared" && e.Field == "vtep_appeared" && e.NeighborID != "" && e.To == e.NeighborID {
			initVTEPAppear++
		} else {
			initOther++
		}
	}
	if initVTEPAppear != 3 || initOther != 0 {
		t.Fatalf("initial eos1 vxlan journal = (appear=%d other=%d), want (3, 0)", initVTEPAppear, initOther)
	}

	// Non-journal updates (admin_state, udp_port, flood_vtep_count, VNI binding, identical refreshes) must emit 0 journal entries.
	t1 := t0.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANAdminState, Str: "DOWN", RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANUDPPort, Uint: 4790, RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "vlan:600", Extra: &semantic.Scope{Key: "600"}, Field: semantic.VXLANVNIVlan, Uint: 30600, RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "30600", Extra: &semantic.Scope{Key: "30600"}, Field: semantic.VXLANVNIFloodVTEPCount, Uint: 10, RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t1},
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 99, RecvTS: t1},
	})
	if got := j.Since(seq0, "eos1", 100).Events; len(got) != 0 {
		t.Fatalf("routine/non-journal updates emitted journal entries: %+v", got)
	}

	// Transitions: VTI UP->DOWN->UP, VNI 30403 UP->DOWN, remote VTEP .14 appear & disappear.
	t2 := t1.Add(30 * time.Second)
	t3 := t2.Add(30 * time.Second)
	t4 := t3.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "DOWN", RecvTS: t2},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "30403", Extra: &semantic.Scope{Key: "30403"}, Field: semantic.VXLANVNIOperState, Str: "UP", RecvTS: t2},
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.14", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t2},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t3},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "30403", Extra: &semantic.Scope{Key: "30403"}, Field: semantic.VXLANVNIOperState, Str: "DOWN", RecvTS: t3},
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.14", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Delete: true, RecvTS: t3},
	})

	events := j.Since(seq0, "eos1", 100).Events
	var vtiDown, vtiUp, vniDown, vtepAppear, vtepDisappear int
	for _, e := range events {
		if e.Type != "vxlan" || e.Domain != "vxlan" {
			t.Fatalf("unexpected non-vxlan entry: %+v", e)
		}
		switch {
		case e.Interface == "Vxlan1" && e.Change == "changed" && e.Field == "vti_state" && e.From == "UP" && e.To == "DOWN":
			vtiDown++
		case e.Interface == "Vxlan1" && e.Change == "changed" && e.Field == "vti_state" && e.From == "DOWN" && e.To == "UP":
			vtiUp++
		case e.Interface == "Vxlan1" && e.NeighborID == "30403" && e.Change == "changed" && e.Field == "vni_state" && e.From == "UP" && e.To == "DOWN":
			vniDown++
		case e.NeighborID == "198.51.100.14" && e.Change == "appeared" && e.Field == "vtep_appeared" && e.To == "198.51.100.14":
			vtepAppear++
		case e.NeighborID == "198.51.100.14" && e.Change == "disappeared" && e.Field == "vtep_disappeared" && e.From == "198.51.100.14":
			vtepDisappear++
		default:
			t.Errorf("unexpected vxlan journal entry: %+v", e)
		}
	}
	if vtiDown != 1 || vtiUp != 1 || vniDown != 1 || vtepAppear != 1 || vtepDisappear != 1 {
		t.Fatalf("vxlan journal counts = vtiDown:%d vtiUp:%d vniDown:%d vtepAppear:%d vtepDisappear:%d (events=%+v)",
			vtiDown, vtiUp, vniDown, vtepAppear, vtepDisappear, events)
	}

	// Steady-state Journal.Publish on unchanged VXLANUpdate is 0 allocs.
	snap, _ := st.VXLAN("eos1")
	ev := state.Event{Kind: state.VXLANUpdate, Device: "eos1", At: t4, VXLAN: &snap}
	j.Publish(ev)
	allocs := testing.AllocsPerRun(100, func() {
		j.Publish(ev)
	})
	if allocs != 0 {
		t.Fatalf("steady-state VXLAN Journal.Publish allocs = %.1f, want 0", allocs)
	}

	// Deleting tunnel forgets prior oper_state so re-appearing with DOWN emits no stale transition.
	seqBeforeDel := j.Since(0, "eos1", 100).Newest
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANTunnelEntity, Delete: true, RecvTS: t4.Add(time.Second)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "DOWN", RecvTS: t4.Add(2 * time.Second)},
	})
	if got := j.Since(seqBeforeDel, "eos1", 100).Events; len(got) != 0 {
		t.Fatalf("tunnel re-appearance after deletion emitted unexpected journal entries: %+v", got)
	}
}

func TestJournal_vxlan_partialTunnelTypeDeleteAndDeterministicDisappear(t *testing.T) {
	// 1. Partial tunnel-type delete on an EOS VTEP present under two tunnel types emits 0 vtep_disappeared entries.
	st, j := vxlanFixtureStore(t)
	seq0 := j.Since(0, "eos1", 100).Newest
	t1 := t0.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Delete: true, RecvTS: t1},
	})
	if snap, _ := st.VXLAN("eos1"); !strings.Contains(strings.Join(snap.RemoteVTEPs, ","), "198.51.100.11") {
		t.Fatalf("expected 198.51.100.11 to remain via vxlanTunnel, got %v", snap.RemoteVTEPs)
	}
	if got := j.Since(seq0, "eos1", 100).Events; len(got) != 0 {
		t.Fatalf("partial tunnel-type delete emitted unexpected journal entries: %+v", got)
	}

	// 2. Simultaneous multi-VTEP disappearance always emits sorted vtep_disappeared entries,
	//    and VNI oper-state disappearance prunes stale VNI tracking cleanly.
	for iter := 0; iter < 20; iter++ {
		pj := NewJournal(64)
		dev := "d"
		ts := t0.Add(time.Duration(iter) * time.Minute)
		pj.Publish(state.Event{
			Kind: state.VXLANUpdate, Device: dev, At: ts,
			VXLAN: &state.VXLANState{
				Device:      dev,
				RemoteVTEPs: []string{"198.51.100.10", "198.51.100.20", "198.51.100.30", "198.51.100.40", "198.51.100.50"},
				Tunnels: []state.VXLANTunnel{{
					Interface: "Vxlan1",
					OperState: "UP",
					VNIs: []state.VXLANVNI{
						{VNI: 30403, Type: "l2", OperState: "UP"},
						{VNI: 30503, Type: "l2"},
					},
				}},
			},
		})
		seq := pj.Since(0, dev, 100).Newest
		pj.Publish(state.Event{
			Kind: state.VXLANUpdate, Device: dev, At: ts.Add(time.Second),
			VXLAN: &state.VXLANState{
				Device:      dev,
				RemoteVTEPs: []string{"198.51.100.50"},
				Tunnels: []state.VXLANTunnel{{
					Interface: "Vxlan1",
					OperState: "UP",
					VNIs:      []state.VXLANVNI{{VNI: 30503, Type: "l2"}},
				}},
			},
		})
		var disappeared []string
		for _, e := range pj.Since(seq, dev, 100).Events {
			if e.Change == "disappeared" && e.Field == "vtep_disappeared" {
				disappeared = append(disappeared, e.From)
			}
		}
		want := "198.51.100.10,198.51.100.20,198.51.100.30,198.51.100.40"
		if got := strings.Join(disappeared, ","); got != want {
			t.Fatalf("iter %d: vtep_disappeared order = %q, want %q", iter, got, want)
		}

		// Re-appearing VNI 30403 with DOWN must be learned without emitting a false UP->DOWN transition.
		seqReappear := pj.Since(0, dev, 100).Newest
		pj.Publish(state.Event{
			Kind: state.VXLANUpdate, Device: dev, At: ts.Add(2 * time.Second),
			VXLAN: &state.VXLANState{
				Device:      dev,
				RemoteVTEPs: []string{"198.51.100.50"},
				Tunnels: []state.VXLANTunnel{{
					Interface: "Vxlan1",
					OperState: "UP",
					VNIs: []state.VXLANVNI{
						{VNI: 30403, Type: "l2", OperState: "DOWN"},
						{VNI: 30503, Type: "l2"},
					},
				}},
			},
		})
		if got := pj.Since(seqReappear, dev, 100).Events; len(got) != 0 {
			t.Fatalf("re-appeared VNI emitted unexpected transition: %+v", got)
		}
	}

	// 3. EOS case (all VNIs have empty OperState): Journal.Publish allocates 0 bytes.
	eosJournal := NewJournal(64)
	vnis := make([]state.VXLANVNI, 100)
	for i := range vnis {
		vnis[i] = state.VXLANVNI{VNI: uint64(30000 + i), Type: "l2"}
	}
	eosEv := state.Event{
		Kind: state.VXLANUpdate, Device: "eos-eos", At: t0,
		VXLAN: &state.VXLANState{
			Device:      "eos-eos",
			RemoteVTEPs: []string{"198.51.100.11"},
			Tunnels:     []state.VXLANTunnel{{Interface: "Vxlan1", OperState: "UP", VNIs: vnis}},
		},
	}
	eosJournal.Publish(eosEv)
	if allocs := testing.AllocsPerRun(50, func() {
		eosJournal.Publish(eosEv)
	}); allocs != 0 {
		t.Fatalf("EOS Journal.Publish (100 empty-operState VNIs) allocs = %.1f, want 0", allocs)
	}
}

func TestProm_vxlan_boundedCardinalityAndPedantic(t *testing.T) {
	st, _ := vxlanFixtureStore(t)
	reg := prometheus.NewPedanticRegistry()
	c := NewCollector(st, nil)
	if err := reg.Register(c); err != nil {
		t.Fatalf("PedanticRegistry.Register: %v", err)
	}

	want := `
		# HELP network_vxlan_interface_up Whether the VXLAN tunnel interface (VTI) is operationally UP (1) or not (0).
		# TYPE network_vxlan_interface_up gauge
		network_vxlan_interface_up{device="eos1",interface="Vxlan1"} 1
		network_vxlan_interface_up{device="eos2",interface="Vxlan1"} 0
		# HELP network_vxlan_remote_vteps Number of distinct remote VTEPs learned by the VXLAN data plane.
		# TYPE network_vxlan_remote_vteps gauge
		network_vxlan_remote_vteps{device="eos1"} 3
		network_vxlan_remote_vteps{device="eos2"} 1
		# HELP network_vxlan_vni_count Number of active VXLAN VNIs by type (l2 or l3).
		# TYPE network_vxlan_vni_count gauge
		network_vxlan_vni_count{device="eos1",type="l2"} 2
		network_vxlan_vni_count{device="eos1",type="l3"} 2
		network_vxlan_vni_count{device="eos2",type="l2"} 1
		network_vxlan_vni_count{device="eos2",type="l3"} 0
	`
	if err := testutil.GatherAndCompare(reg, strings.NewReader(want),
		"network_vxlan_interface_up",
		"network_vxlan_vni_count",
		"network_vxlan_remote_vteps",
	); err != nil {
		t.Fatal(err)
	}

	// Verify bounded cardinality: zero VTEP IP or VNI labels; only device, interface, type allowed.
	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("PedanticRegistry.Gather: %v", err)
	}
	for _, mf := range mfs {
		if !strings.HasPrefix(mf.GetName(), "network_vxlan_") {
			continue
		}
		for _, m := range mf.GetMetric() {
			for _, lp := range m.GetLabel() {
				switch lp.GetName() {
				case "device", "interface", "type":
				default:
					t.Fatalf("unbounded/unexpected label %q on %s", lp.GetName(), mf.GetName())
				}
				if strings.HasPrefix(lp.GetValue(), "198.51.100.") {
					t.Fatalf("remote VTEP IP leaked into label %q on %s", lp.GetValue(), mf.GetName())
				}
			}
		}
	}
}

func TestProm_vxlan_multiTunnelDeduplicatesVNICount(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.1:6030",
		Domains: []semantic.Domain{semantic.DomainVXLAN},
	})
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "vlan:403", Extra: &semantic.Scope{Key: "403"}, Field: semantic.VXLANVNIVlan, Uint: 30403, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan1", NeighborKey: "vlan:3001", Extra: &semantic.Scope{Key: "3001"}, Field: semantic.VXLANVNIVlan, Uint: 360001, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan2", Field: semantic.VXLANOperState, Str: "DOWN", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan2", NeighborKey: "vrf:VRF_TENANT_1", Extra: &semantic.Scope{NetworkInstance: "VRF_TENANT_1"}, Field: semantic.VXLANVNIVrf, Uint: 360001, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "eos1", Interface: "Vxlan2", NeighborKey: "vlan:503", Extra: &semantic.Scope{Key: "503"}, Field: semantic.VXLANVNIVlan, Uint: 30503, RecvTS: t0},
	})
	st.SetStream("eos1", semantic.DomainVXLAN, gnmi.StreamSynced, nil, t0.Add(time.Second))

	reg := prometheus.NewPedanticRegistry()
	reg.MustRegister(NewCollector(st, nil))
	want := `
		# HELP network_vxlan_interface_up Whether the VXLAN tunnel interface (VTI) is operationally UP (1) or not (0).
		# TYPE network_vxlan_interface_up gauge
		network_vxlan_interface_up{device="eos1",interface="Vxlan1"} 1
		network_vxlan_interface_up{device="eos1",interface="Vxlan2"} 0
		# HELP network_vxlan_remote_vteps Number of distinct remote VTEPs learned by the VXLAN data plane.
		# TYPE network_vxlan_remote_vteps gauge
		network_vxlan_remote_vteps{device="eos1"} 0
		# HELP network_vxlan_vni_count Number of active VXLAN VNIs by type (l2 or l3).
		# TYPE network_vxlan_vni_count gauge
		network_vxlan_vni_count{device="eos1",type="l2"} 2
		network_vxlan_vni_count{device="eos1",type="l3"} 1
	`
	if err := testutil.GatherAndCompare(reg, strings.NewReader(want),
		"network_vxlan_interface_up",
		"network_vxlan_vni_count",
		"network_vxlan_remote_vteps",
	); err != nil {
		t.Fatal(err)
	}
}
