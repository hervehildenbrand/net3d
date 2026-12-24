package api

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func forwardingFixtureStore() (*state.Store, *Journal) {
	j := NewJournal(64)
	st := state.New(state.Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, j)

	st.AddDevice(state.Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.1:57400",
		Domains: []semantic.Domain{semantic.DomainForwarding},
	})
	st.AddDevice(state.Device{
		Name: "mx1", Platform: "juniper-junos", Address: "192.0.2.2:32767",
		Domains: []semantic.Domain{semantic.DomainForwarding},
	})
	st.AddDevice(state.Device{
		Name: "disabled1", Platform: "arista-eos", Address: "192.0.2.3:6030",
		Domains: []semantic.Domain{semantic.DomainInterface},
	})

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdNIType, Str: "DEFAULT_INSTANCE", RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdAFTStateSynced, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 1000, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdIPv6UnicastEntries, Uint: 250, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdMPLSEntries, Uint: 40, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdMACEntries, Uint: 12, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdNextHopEntries, Uint: 30, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdNextHopGroupEntries, Uint: 10, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdFIBAnomalies, Uint: 0, RecvTS: t0},
		// mx1 reports VRF metadata only (no route counts, no sync flag -> nil suppression).
		{Domain: semantic.DomainForwarding, Device: "mx1", Interface: "DEFAULT", Field: semantic.FwdNIType, Str: "DEFAULT_INSTANCE", RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "mx1", Interface: "DEFAULT", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t0},
	})
	return st, j
}

func TestREST_forwarding_endpointsAndNotFound(t *testing.T) {
	st, j := forwardingFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)

	code, body := get(t, h, "/api/v1/forwarding")
	if code != 200 {
		t.Fatalf("/api/v1/forwarding: code=%d body=%s", code, body)
	}
	var all []DeviceForwardingDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 2 || all[0].Device != "mx1" || all[1].Device != "xr1" {
		t.Fatalf("all=%+v err=%v", all, err)
	}

	code, body = get(t, h, "/api/v1/devices/xr1/forwarding")
	if code != 200 {
		t.Fatalf("/api/v1/devices/xr1/forwarding: code=%d body=%s", code, body)
	}
	var dto DeviceForwardingDTO
	if err := json.Unmarshal([]byte(body), &dto); err != nil {
		t.Fatal(err)
	}
	if dto.VRFCount != 1 || dto.TotalIPv4Entries == nil || *dto.TotalIPv4Entries != 1000 ||
		dto.AllSynced == nil || !*dto.AllSynced {
		t.Fatalf("xr1 forwarding DTO = %+v", dto)
	}

	// mx1 keeps missing counts explicit null.
	code, body = get(t, h, "/api/v1/devices/mx1/forwarding")
	if code != 200 || !strings.Contains(body, `"total_ipv4_entries":null`) || !strings.Contains(body, `"all_synced":null`) {
		t.Fatalf("mx1 forwarding must keep null counts: code=%d body=%s", code, body)
	}

	if code, _ = get(t, h, "/api/v1/devices/disabled1/forwarding"); code != 404 {
		t.Errorf("disabled device /forwarding: code=%d, want 404", code)
	}
	if code, _ = get(t, h, "/api/v1/devices/nope/forwarding"); code != 404 {
		t.Errorf("unknown device /forwarding: code=%d, want 404", code)
	}
}

func TestWS_forwarding_snapshotAndUpdates(t *testing.T) {
	_, st, srv := newHubServer(t)
	st.AddDevice(state.Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.10:57400",
		Domains: []semantic.Domain{semantic.DomainForwarding},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 500, RecvTS: t0},
	})

	ws := dial(t, srv)
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"xr1"}, "metrics": []string{"forwarding.*"}, "snapshot": true}})
	if ack := ws.read(); ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 2 {
		t.Fatalf("expected subscribed with 2 metrics, got %+v", ack)
	}
	snap := ws.readUntil(func(m msg) bool { return m["type"] == "forwarding_update" && m["snapshot"] == true })
	if snap["device"] != "xr1" || snap["telemetry_state"] != "LIVE" || snap["forwarding"] == nil {
		t.Fatalf("unexpected forwarding snapshot: %+v", snap)
	}

	t1 := t0.Add(60 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "VRF_A", Field: semantic.FwdIPv4UnicastEntries, Uint: 100, RecvTS: t1},
	})
	live := ws.readUntil(func(m msg) bool { return m["type"] == "forwarding_update" && m["snapshot"] == nil })
	fwdObj := live["forwarding"].(map[string]any)
	if fwdObj["vrf_count"] != float64(2) || fwdObj["total_ipv4_entries"] != float64(600) {
		t.Fatalf("unexpected live forwarding update: %+v", fwdObj)
	}

	sub := &subscription{domains: map[semantic.Domain]bool{semantic.DomainForwarding: true}}
	fSnap, _ := st.Forwarding("xr1")
	for _, isSnap := range []bool{false, true} {
		q := queued{ev: state.Event{Kind: state.ForwardingUpdate, Device: "xr1", At: t1, Forwarding: &fSnap}, snapshot: isSnap}
		if got, want := len(encodeEvent(q, sub)), eventMapCap(q, sub); got != want {
			t.Errorf("snapshot=%v: len(encodeEvent)=%d != eventMapCap=%d", isSnap, got, want)
		}
	}
}

func TestJournal_forwarding_vrfAndSyncTransitions(t *testing.T) {
	st, j := forwardingFixtureStore()
	t1 := t0.Add(60 * time.Second)
	t2 := t1.Add(60 * time.Second)
	t3 := t2.Add(60 * time.Second)

	// Transition: add VRF_NEW, flip DEFAULT enabled->false, aft_state_synced->false, fib_anomalies 0->3.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "VRF_NEW", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t1},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdNIEnabled, Bool: false, RecvTS: t1},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdAFTStateSynced, Bool: false, RecvTS: t1},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdFIBAnomalies, Uint: 3, RecvTS: t1},
	})
	// Steady-state anomaly increment (3 -> 4) must not spam; clearing (4 -> 0) and removing VRF_NEW must emit.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdFIBAnomalies, Uint: 4, RecvTS: t2},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "DEFAULT", Field: semantic.FwdFIBAnomalies, Uint: 0, RecvTS: t3},
		{Domain: semantic.DomainForwarding, Device: "xr1", Interface: "VRF_NEW", Field: semantic.FwdNIEntity, Delete: true, RecvTS: t3},
	})

	page := j.Since(0, "xr1", 100)
	var appearedNew, removedNew, enabledFlip, syncFlip, anomOnset, anomClear int
	for _, e := range page.Events {
		if e.Type != "forwarding" {
			continue
		}
		switch {
		case e.Interface == "VRF_NEW" && e.Change == "appeared":
			appearedNew++
		case e.Interface == "VRF_NEW" && e.Change == "removed":
			removedNew++
		case e.Interface == "DEFAULT" && e.Field == "enabled" && e.From == "true" && e.To == "false":
			enabledFlip++
		case e.Interface == "DEFAULT" && e.Field == "aft_state_synced" && e.From == "true" && e.To == "false":
			syncFlip++
		case e.Field == "fib_anomalies" && e.From == "0" && e.To == "3":
			anomOnset++
		case e.Field == "fib_anomalies" && e.To == "0":
			anomClear++
		}
	}
	if appearedNew != 1 || removedNew != 1 || enabledFlip != 1 || syncFlip != 1 || anomOnset != 1 || anomClear != 1 {
		t.Fatalf("forwarding journal counts = appeared:%d removed:%d enabled:%d sync:%d anomOnset:%d anomClear:%d (events=%+v)",
			appearedNew, removedNew, enabledFlip, syncFlip, anomOnset, anomClear, page.Events)
	}
}

func TestProm_forwarding_seriesAndNilSuppression(t *testing.T) {
	st, _ := forwardingFixtureStore()
	reg := prometheus.NewRegistry()
	reg.MustRegister(NewCollector(st, nil))

	want := `
		# HELP network_forwarding_aft_synced Whether a network-instance AFT state is synchronized (1) or not (0).
		# TYPE network_forwarding_aft_synced gauge
		network_forwarding_aft_synced{device="xr1",network_instance="DEFAULT"} 1
		# HELP network_forwarding_fib_anomalies Active FIB/CEF anomaly count (drops, unresolved, incomplete next-hops) on a device.
		# TYPE network_forwarding_fib_anomalies gauge
		network_forwarding_fib_anomalies{device="xr1"} 0
		# HELP network_forwarding_nexthop_groups Number of forwarding next-hop groups per network-instance.
		# TYPE network_forwarding_nexthop_groups gauge
		network_forwarding_nexthop_groups{device="xr1",network_instance="DEFAULT"} 10
		# HELP network_forwarding_nexthops Number of forwarding next-hop entries per network-instance.
		# TYPE network_forwarding_nexthops gauge
		network_forwarding_nexthops{device="xr1",network_instance="DEFAULT"} 30
		# HELP network_forwarding_routes Number of forwarding table entries per network-instance and address family.
		# TYPE network_forwarding_routes gauge
		network_forwarding_routes{afi="ipv4_unicast",device="xr1",network_instance="DEFAULT"} 1000
		network_forwarding_routes{afi="ipv6_unicast",device="xr1",network_instance="DEFAULT"} 250
		network_forwarding_routes{afi="mac",device="xr1",network_instance="DEFAULT"} 12
		network_forwarding_routes{afi="mpls",device="xr1",network_instance="DEFAULT"} 40
		# HELP network_forwarding_vrf_count Number of active VRFs/network-instances reported on a device.
		# TYPE network_forwarding_vrf_count gauge
		network_forwarding_vrf_count{device="mx1"} 1
		network_forwarding_vrf_count{device="xr1"} 1
	`
	if err := testutil.GatherAndCompare(reg, strings.NewReader(want),
		"network_forwarding_vrf_count",
		"network_forwarding_aft_synced",
		"network_forwarding_routes",
		"network_forwarding_nexthops",
		"network_forwarding_nexthop_groups",
		"network_forwarding_fib_anomalies",
	); err != nil {
		t.Fatal(err)
	}
}
