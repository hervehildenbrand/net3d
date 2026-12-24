package api

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func ntpFixtureStore() (*state.Store, *Journal) {
	j := NewJournal(64)
	st := state.New(state.Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, j)

	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.1:6030",
		Domains: []semantic.Domain{semantic.DomainNTP},
	})
	st.AddDevice(state.Device{
		Name: "mx1", Platform: "juniper-junos", Address: "192.0.2.2:32767",
		Domains: []semantic.Domain{semantic.DomainNTP},
	})
	st.AddDevice(state.Device{
		Name: "ptx1", Platform: "juniper-junos-evo", Address: "192.0.2.3:32767",
		Domains: []semantic.Domain{semantic.DomainNTP},
	})
	st.AddDevice(state.Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.4:57400",
		Domains: []semantic.Domain{semantic.DomainNTP},
	})
	st.AddDevice(state.Device{
		Name: "empty1", Platform: "arista-eos", Address: "192.0.2.5:6030",
		Domains: []semantic.Domain{semantic.DomainInterface},
	})

	st.Apply([]semantic.Observation{
		// eos1: system-peer + servers without stratum
		{Domain: semantic.DomainNTP, Device: "eos1", Field: semantic.NTPEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "eos1", Field: semantic.NTPAuthEnabled, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "eos1", Field: semantic.NTPAuthMismatch, Uint: 0, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "eos1", Field: semantic.NTPSystemPeer, Str: "10.2.0.17", RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "eos1", NeighborKey: "10.2.0.17", Field: semantic.NTPServerAddress, Str: "10.2.0.17", RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "eos1", NeighborKey: "10.2.0.18", Field: semantic.NTPServerAddress, Str: "10.2.0.18", RecvTS: t0},

		// mx1: config-state only -> synchronized=nil, reachable=nil
		{Domain: semantic.DomainNTP, Device: "mx1", Field: semantic.NTPEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "mx1", NeighborKey: "10.2.0.17", Field: semantic.NTPServerAddress, Str: "10.2.0.17", RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "mx1", NeighborKey: "10.2.0.17", Field: semantic.NTPPrefer, Bool: true, RecvTS: t0},

		// ptx1 (Junos EVO): server stratum + offset
		{Domain: semantic.DomainNTP, Device: "ptx1", Field: semantic.NTPEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "ptx1", NeighborKey: "10.2.0.17", Field: semantic.NTPStratum, Uint: 1, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "ptx1", NeighborKey: "10.2.0.17", Field: semantic.NTPOffset, Float: -0.000154, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "ptx1", NeighborKey: "10.2.0.17", Field: semantic.NTPPrefer, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "ptx1", NeighborKey: "10.2.0.19", Field: semantic.NTPStratum, Uint: 16, RecvTS: t0},

		// xr1 (IOS-XR native): 0/0/CPU0 disabled + 0/RP0/CPU0 synced
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/0/CPU0"}, Field: semantic.NTPEnabled, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/0/CPU0"}, Field: semantic.NTPSynced, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, Field: semantic.NTPEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, Field: semantic.NTPSynced, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, Field: semantic.NTPSysStratum, Uint: 15, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, Field: semantic.NTPSysOffset, Float: 0.000015, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, NeighborKey: "10.2.0.17", Field: semantic.NTPStratum, Uint: 1, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, NeighborKey: "10.2.0.17", Field: semantic.NTPOffset, Float: 0.000015, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, NeighborKey: "10.2.0.17", Field: semantic.NTPIsSysPeer, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, NeighborKey: "10.2.0.17", Field: semantic.NTPReachability, Uint: 255, RecvTS: t0},
	})
	return st, j
}

func TestNTPREST_allAndPerDevice(t *testing.T) {
	st, j := ntpFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)

	code, body := get(t, h, "/api/v1/ntp")
	if code != 200 {
		t.Fatalf("/api/v1/ntp: code=%d body=%s", code, body)
	}
	var all []DeviceNTPDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 4 {
		t.Fatalf("all=%+v err=%v", all, err)
	}
	if all[0].Device != "eos1" || all[1].Device != "mx1" || all[2].Device != "ptx1" || all[3].Device != "xr1" {
		t.Fatalf("unexpected device sort order: %+v", all)
	}

	// eos1: synchronized=true, system_peer="10.2.0.17", stratum=null
	code, body = get(t, h, "/api/v1/devices/eos1/ntp")
	if code != 200 {
		t.Fatalf("/api/v1/devices/eos1/ntp: code=%d body=%s", code, body)
	}
	var eosDTO DeviceNTPDTO
	if err := json.Unmarshal([]byte(body), &eosDTO); err != nil {
		t.Fatal(err)
	}
	if eosDTO.Synchronized == nil || !*eosDTO.Synchronized ||
		eosDTO.SystemPeer == nil || *eosDTO.SystemPeer != "10.2.0.17" ||
		eosDTO.Stratum != nil || len(eosDTO.Servers) != 2 {
		t.Fatalf("eos1 DTO = %+v", eosDTO)
	}
	if !strings.Contains(body, `"stratum":null`) || !strings.Contains(body, `"offset_seconds":null`) {
		t.Fatalf("eos1 JSON missing explicit nulls: %s", body)
	}

	// mx1: config-only -> explicit "synchronized":null and server "reachable":null
	code, body = get(t, h, "/api/v1/devices/mx1/ntp")
	if code != 200 {
		t.Fatalf("/api/v1/devices/mx1/ntp: code=%d body=%s", code, body)
	}
	if !strings.Contains(body, `"synchronized":null`) || !strings.Contains(body, `"reachable":null`) {
		t.Fatalf("mx1 JSON must serialize synchronized:null and reachable:null: %s", body)
	}

	// ptx1: derived stratum=1 and offset_seconds=-0.000154
	code, body = get(t, h, "/api/v1/devices/ptx1/ntp")
	if code != 200 {
		t.Fatalf("/api/v1/devices/ptx1/ntp: code=%d body=%s", code, body)
	}
	var ptxDTO DeviceNTPDTO
	if err := json.Unmarshal([]byte(body), &ptxDTO); err != nil {
		t.Fatal(err)
	}
	if ptxDTO.Synchronized == nil || !*ptxDTO.Synchronized ||
		ptxDTO.Stratum == nil || *ptxDTO.Stratum != 1 ||
		ptxDTO.OffsetSeconds == nil || math.Abs(*ptxDTO.OffsetSeconds-(-0.000154)) > 1e-12 {
		t.Fatalf("ptx1 DTO = %+v", ptxDTO)
	}

	// xr1: active_node=0/RP0/CPU0
	code, body = get(t, h, "/api/v1/devices/xr1/ntp")
	if code != 200 {
		t.Fatalf("/api/v1/devices/xr1/ntp: code=%d body=%s", code, body)
	}
	var xrDTO DeviceNTPDTO
	if err := json.Unmarshal([]byte(body), &xrDTO); err != nil {
		t.Fatal(err)
	}
	if xrDTO.ActiveNode == nil || *xrDTO.ActiveNode != "0/RP0/CPU0" ||
		xrDTO.Stratum == nil || *xrDTO.Stratum != 15 ||
		xrDTO.SystemPeer == nil || *xrDTO.SystemPeer != "10.2.0.17" {
		t.Fatalf("xr1 DTO = %+v", xrDTO)
	}

	// Disabled domain device -> 200 empty DTO; unknown device -> 404 DEVICE_NOT_FOUND.
	code, body = get(t, h, "/api/v1/devices/empty1/ntp")
	if code != 200 || !strings.Contains(body, `"device":"empty1"`) {
		t.Fatalf("empty1: code=%d body=%s", code, body)
	}
	code, body = get(t, h, "/api/v1/devices/nope/ntp")
	if code != 404 || !strings.Contains(body, `"code":"DEVICE_NOT_FOUND"`) {
		t.Fatalf("unknown device: code=%d body=%s", code, body)
	}
}

func TestNTPWS_snapshotAndLiveUpdate(t *testing.T) {
	_, st, srv := newHubServer(t)
	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainNTP},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "eos1", Field: semantic.NTPEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "eos1", Field: semantic.NTPSystemPeer, Str: "10.2.0.17", RecvTS: t0},
	})

	ws := dial(t, srv)
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"eos1"}, "metrics": []string{"ntp.*"}, "snapshot": true}})
	if ack := ws.read(); ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 1 {
		t.Fatalf("expected subscribed with 1 metric, got %+v", ack)
	}
	snap := ws.readUntil(func(m msg) bool { return m["type"] == "ntp_update" && m["snapshot"] == true })
	if snap["device"] != "eos1" || snap["telemetry_state"] != "LIVE" || snap["ntp"] == nil {
		t.Fatalf("unexpected ntp snapshot: %+v", snap)
	}
	ntpObj := snap["ntp"].(map[string]any)
	if ntpObj["synchronized"] != true || ntpObj["system_peer"] != "10.2.0.17" {
		t.Fatalf("snapshot ntp = %+v", ntpObj)
	}

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "eos1", Field: semantic.NTPSystemPeer, Str: "10.2.0.18", RecvTS: t0.Add(time.Second)},
	})
	live := ws.readUntil(func(m msg) bool { return m["type"] == "ntp_update" && m["snapshot"] == nil })
	liveNTP := live["ntp"].(map[string]any)
	if liveNTP["system_peer"] != "10.2.0.18" {
		t.Fatalf("unexpected live ntp update: %+v", live)
	}
}

func TestNTPWS_eventMapCapExact(t *testing.T) {
	synced := true
	stratum := uint64(1)
	off := -0.000154
	ntp := state.DeviceNTP{
		Device:         "eos1",
		Synchronized:   &synced,
		SystemPeer:     "10.2.0.17",
		Stratum:        &stratum,
		OffsetSeconds:  &off,
		Servers:        []state.NTPServerState{{Address: "10.2.0.17", Reachable: &synced, LastUpdate: t0}},
		TelemetryState: state.Live,
		LastUpdate:     t0,
	}
	sub := &subscription{}
	for _, snap := range []bool{false, true} {
		q := queued{
			ev: state.Event{
				Kind:   state.NTPUpdate,
				Device: "eos1",
				At:     t0,
				NTP:    &ntp,
			},
			snapshot: snap,
		}
		wantCap := eventMapCap(q, sub)
		m := encodeEvent(q, sub)
		if len(m) != wantCap {
			t.Fatalf("snap=%v: len(encodeEvent)=%d != eventMapCap=%d", snap, len(m), wantCap)
		}
	}
}

func TestNTPJournal_transitionsAndNoJitterSpam(t *testing.T) {
	st, j := ntpFixtureStore()

	// Initial learn must produce zero type="ntp" journal entries.
	p0 := j.Since(0, "", 100)
	for _, e := range p0.Events {
		if e.Type == "ntp" {
			t.Fatalf("initial learn produced unexpected ntp journal entry: %+v", e)
		}
	}
	seq := p0.Newest

	// 60s offset/delay/dispersion jitter with unchanged synchronized/system_peer must produce 0 journal entries.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "ptx1", NeighborKey: "10.2.0.17", Field: semantic.NTPOffset, Float: -0.000210, RecvTS: t0.Add(60 * time.Second)},
		{Domain: semantic.DomainNTP, Device: "ptx1", NeighborKey: "10.2.0.17", Field: semantic.NTPRootDelay, Float: 0.004, RecvTS: t0.Add(60 * time.Second)},
		{Domain: semantic.DomainNTP, Device: "ptx1", NeighborKey: "10.2.0.17", Field: semantic.NTPRootDispersion, Float: 0.012, RecvTS: t0.Add(60 * time.Second)},
		{Domain: semantic.DomainNTP, Device: "xr1", Extra: &semantic.Scope{Key: "0/RP0/CPU0"}, Field: semantic.NTPSysOffset, Float: 0.000025, RecvTS: t0.Add(60 * time.Second)},
	})
	if got := j.Since(seq, "", 100).Events; len(got) != 0 {
		t.Fatalf("60s offset/delay/dispersion jitter spammed journal: %+v", got)
	}

	// system_peer flip on eos1 -> type="ntp", domain="ntp", field="system_peer"
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "eos1", Field: semantic.NTPSystemPeer, Str: "10.2.0.18", RecvTS: t0.Add(120 * time.Second)},
	})
	p1 := j.Since(seq, "eos1", 100)
	if len(p1.Events) != 1 {
		t.Fatalf("expected 1 system_peer transition, got %+v", p1.Events)
	}
	e := p1.Events[0]
	if e.Type != "ntp" || e.Domain != "ntp" || e.Change != "changed" || e.Field != "system_peer" || e.From != "10.2.0.17" || e.To != "10.2.0.18" {
		t.Fatalf("unexpected system_peer journal entry: %+v", e)
	}
	seq = p1.Newest

	// synchronized flip on eos1 (empty system-peer -> false) -> field="synchronized"
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "eos1", Field: semantic.NTPSystemPeer, Str: "", RecvTS: t0.Add(180 * time.Second)},
	})
	p2 := j.Since(seq, "eos1", 100)
	if len(p2.Events) != 1 {
		t.Fatalf("expected 1 synchronized transition, got %+v", p2.Events)
	}
	e2 := p2.Events[0]
	if e2.Type != "ntp" || e2.Domain != "ntp" || e2.Change != "changed" || e2.Field != "synchronized" || e2.From != "true" || e2.To != "false" {
		t.Fatalf("unexpected synchronized journal entry: %+v", e2)
	}
	seq = p2.Newest

	// Nil event and full entity delete reset journal tracking so re-learn emits 0 entries.
	j.Publish(state.Event{Kind: state.NTPUpdate, Device: "eos1", At: t0.Add(185 * time.Second)})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "eos1", Delete: true, RecvTS: t0.Add(190 * time.Second)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "eos1", Field: semantic.NTPSystemPeer, Str: "10.2.0.17", RecvTS: t0.Add(200 * time.Second)},
	})
	if got := j.Since(seq, "eos1", 100).Events; len(got) != 0 {
		t.Fatalf("re-learn after full NTP delete emitted unexpected entries: %+v", got)
	}
}

func TestNTPPrometheus_metricsAndNilOmission(t *testing.T) {
	st, _ := ntpFixtureStore()
	st.AddDevice(state.Device{
		Name: "unsync1", Platform: "arista-eos", Address: "192.0.2.6:6030",
		Domains: []semantic.Domain{semantic.DomainNTP},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainNTP, Device: "unsync1", Field: semantic.NTPEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "unsync1", Field: semantic.NTPSystemPeer, Str: "", RecvTS: t0},
	})
	c := NewCollector(st, stats{})

	reg := prometheus.NewPedanticRegistry()
	if err := reg.Register(c); err != nil {
		t.Fatalf("PedanticRegistry.Register: %v", err)
	}
	if _, err := reg.Gather(); err != nil {
		t.Fatalf("PedanticRegistry.Gather: %v", err)
	}

	want := `
# HELP network_ntp_offset_seconds Clock offset between the device and its active NTP peer in seconds.
# TYPE network_ntp_offset_seconds gauge
network_ntp_offset_seconds{device="ptx1"} -0.000154
network_ntp_offset_seconds{device="xr1"} 1.5e-05
# HELP network_ntp_server_offset_seconds Clock offset to a specific NTP server in seconds.
# TYPE network_ntp_server_offset_seconds gauge
network_ntp_server_offset_seconds{device="ptx1",server="10.2.0.17"} -0.000154
network_ntp_server_offset_seconds{device="xr1",server="10.2.0.17"} 1.5e-05
# HELP network_ntp_server_reachable Whether the NTP server is reachable (1) or unreachable (0).
# TYPE network_ntp_server_reachable gauge
network_ntp_server_reachable{device="eos1",server="10.2.0.17"} 1
network_ntp_server_reachable{device="ptx1",server="10.2.0.17"} 1
network_ntp_server_reachable{device="ptx1",server="10.2.0.19"} 0
network_ntp_server_reachable{device="xr1",server="10.2.0.17"} 1
# HELP network_ntp_server_stratum NTP server stratum level.
# TYPE network_ntp_server_stratum gauge
network_ntp_server_stratum{device="ptx1",server="10.2.0.17"} 1
network_ntp_server_stratum{device="ptx1",server="10.2.0.19"} 16
network_ntp_server_stratum{device="xr1",server="10.2.0.17"} 1
# HELP network_ntp_stratum Device NTP stratum level.
# TYPE network_ntp_stratum gauge
network_ntp_stratum{device="ptx1"} 1
network_ntp_stratum{device="xr1"} 15
# HELP network_ntp_synchronized Whether the device clock is synchronized via NTP (1) or not (0).
# TYPE network_ntp_synchronized gauge
network_ntp_synchronized{device="eos1"} 1
network_ntp_synchronized{device="ptx1"} 1
network_ntp_synchronized{device="unsync1"} 0
network_ntp_synchronized{device="xr1"} 1
`
	names := []string{
		"network_ntp_synchronized",
		"network_ntp_stratum",
		"network_ntp_offset_seconds",
		"network_ntp_server_stratum",
		"network_ntp_server_offset_seconds",
		"network_ntp_server_reachable",
	}
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), names...); err != nil {
		t.Fatal(err)
	}
}
