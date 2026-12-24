package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func seedOSPFStore() (*state.Store, *Journal) {
	j := NewJournal(64)
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, j)
	st.AddDevice(state.Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.1:9339",
		Domains: []semantic.Domain{semantic.DomainOSPF},
	})
	t0 := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "10"}, Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: t0},
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "10"}, Field: semantic.OSPFStateChanges, Uint: 6, RecvTS: t0},
	})
	return st, j
}

func TestREST_ospfAdjacencies_deviceAndFleet(t *testing.T) {
	st, j := seedOSPFStore()
	h := NewREST(st, "test", nil, j)

	for _, path := range []string{"/api/v1/ospf/adjacencies", "/api/v1/devices/xr1/ospf/adjacencies"} {
		code, body := get(t, h, path)
		if code != http.StatusOK {
			t.Fatalf("%s: status = %d, body = %s", path, code, body)
		}
		var rows []OSPFAdjacencyDTO
		if err := json.Unmarshal([]byte(body), &rows); err != nil {
			t.Fatalf("%s: unmarshal: %v", path, err)
		}
		if len(rows) != 1 {
			t.Fatalf("%s: len = %d, want 1", path, len(rows))
		}
		r := rows[0]
		if r.Device != "xr1" || r.Interface != "TenGigE0/0/0/3" || r.Area != "10" || r.NeighborRouterID != "192.0.2.5" || r.State != "FULL" || r.TelemetryState != "LIVE" {
			t.Fatalf("%s: unexpected dto: %+v", path, r)
		}
		if r.StateChanges == nil || *r.StateChanges != 6 {
			t.Fatalf("%s: state_changes = %v, want 6", path, r.StateChanges)
		}
	}

	code, _ := get(t, h, "/api/v1/devices/nope/ospf/adjacencies")
	if code != http.StatusNotFound {
		t.Fatalf("unknown device status = %d, want 404", code)
	}
}

func TestCollector_ospfMetricsAndRemovedOmitted(t *testing.T) {
	st, _ := seedOSPFStore()
	reg := prometheus.NewRegistry()
	reg.MustRegister(NewCollector(st, nil))

	out, err := testutil.GatherAndCount(reg, "network_ospf_adjacency_up")
	if err != nil || out != 1 {
		t.Fatalf("network_ospf_adjacency_up count = %d, err = %v", out, err)
	}
	want := `
# HELP network_ospf_adjacency_up Whether the OSPF adjacency is FULL or TWO_WAY (1) or not (0).
# TYPE network_ospf_adjacency_up gauge
network_ospf_adjacency_up{area="10",device="xr1",interface="TenGigE0/0/0/3",neighbor_router_id="192.0.2.5"} 1
`
	if err := testutil.GatherAndCompare(reg, strings.NewReader(want), "network_ospf_adjacency_up"); err != nil {
		t.Fatalf("prom mismatch: %v", err)
	}

	// Removing adjacency omits it from Prometheus.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "10"}, Delete: true, RecvTS: time.Date(2026, 12, 1, 12, 0, 1, 0, time.UTC)},
	})
	out, err = testutil.GatherAndCount(reg, "network_ospf_adjacency_up")
	if err != nil || out != 0 {
		t.Fatalf("after remove: count = %d, err = %v, want 0", out, err)
	}
}

func TestJournal_ospf_recordsAppearedChangedDisappeared(t *testing.T) {
	st, j := seedOSPFStore()
	t0 := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "10"}, Field: semantic.OSPFAdjState, Str: "DOWN", RecvTS: t0.Add(time.Second)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "10"}, Delete: true, RecvTS: t0.Add(2 * time.Second)},
	})
	page := j.Since(0, "xr1", 20)
	var changes []string
	for _, e := range page.Events {
		if e.Type == "ospf" {
			changes = append(changes, e.Change+":"+e.To)
		}
	}
	want := "appeared:FULL,changed:DOWN,disappeared:REMOVED"
	if got := strings.Join(changes, ","); got != want {
		t.Fatalf("ospf journal = %q, want %q", got, want)
	}
}

func TestREST_ospfEnrichedDTOFieldsAndBackwardCompatOmitEmpty(t *testing.T) {
	st, j := seedOSPFStore()
	h := NewREST(st, "test", nil, j)
	_, baseBody := get(t, h, "/api/v1/ospf/adjacencies")
	for _, omitted := range []string{"designated_router", "backup_designated_router", "retransmission_queue_length"} {
		if strings.Contains(baseBody, omitted) {
			t.Errorf("baseline OSPF JSON unexpectedly contains %s: %s", omitted, baseBody)
		}
	}

	t1 := time.Date(2026, 12, 6, 12, 0, 1, 0, time.UTC)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "10"}, Field: semantic.OSPFDesignatedRouter, Str: "192.0.2.1", RecvTS: t1},
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "10"}, Field: semantic.OSPFBackupDesignatedRouter, Str: "192.0.2.2", RecvTS: t1},
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "10"}, Field: semantic.OSPFRetransmissionQueueLength, Uint: 444, RecvTS: t1},
	})
	_, body := get(t, h, "/api/v1/ospf/adjacencies")
	var rows []OSPFAdjacencyDTO
	if err := json.Unmarshal([]byte(body), &rows); err != nil || len(rows) != 1 {
		t.Fatalf("decode=%v len=%d", err, len(rows))
	}
	r := rows[0]
	if r.DesignatedRouter == nil || *r.DesignatedRouter != "192.0.2.1" ||
		r.BackupDesignatedRouter == nil || *r.BackupDesignatedRouter != "192.0.2.2" ||
		r.RetransmissionQueueLength == nil || *r.RetransmissionQueueLength != 444 {
		t.Fatalf("enriched OSPF DTO = %+v", r)
	}
}

func TestREST_ospfAdjacencies_multiVRF_andPromCompatibility(t *testing.T) {
	j := NewJournal(64)
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, j)
	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainOSPF},
	})
	t0 := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "eos1", Interface: "Ethernet49/1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{NetworkInstance: "default", Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: t0},
		{Domain: semantic.DomainOSPF, Device: "eos1", Interface: "Ethernet49/1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{NetworkInstance: "VRF_A", Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: t0},
	})

	h := NewREST(st, "test", nil, j)
	code, body := get(t, h, "/api/v1/devices/eos1/ospf/adjacencies")
	if code != http.StatusOK {
		t.Fatalf("status = %d body = %s", code, body)
	}
	var rows []OSPFAdjacencyDTO
	if err := json.Unmarshal([]byte(body), &rows); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("rows = %d (%s), want 2", len(rows), body)
	}
	if rows[0].NetworkInstance != "" || rows[1].NetworkInstance != "VRF_A" {
		t.Fatalf("network_instances = [%q, %q], want [\"\", \"VRF_A\"]", rows[0].NetworkInstance, rows[1].NetworkInstance)
	}
	// Default VRF entry must omit network_instance key in wire JSON.
	var rawRows []map[string]any
	if err := json.Unmarshal([]byte(body), &rawRows); err != nil {
		t.Fatalf("unmarshal raw: %v", err)
	}
	if _, has := rawRows[0]["network_instance"]; has {
		t.Errorf("default VRF JSON unexpectedly includes network_instance: %s", body)
	}
	if rawRows[1]["network_instance"] != "VRF_A" {
		t.Errorf("VRF_A JSON network_instance = %v, want VRF_A", rawRows[1]["network_instance"])
	}

	// Prometheus Gather must succeed cleanly without duplicate-metric errors or label changes.
	reg := prometheus.NewRegistry()
	reg.MustRegister(NewCollector(st, nil))
	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("Prometheus Gather failed on multi-VRF OSPF: %v", err)
	}
	var found bool
	for _, mf := range mfs {
		if mf.GetName() == "network_ospf_adjacency_up" {
			found = true
			if len(mf.GetMetric()) != 1 {
				t.Errorf("expected deduplicated single series for colliding prom labels, got %d", len(mf.GetMetric()))
			}
		}
	}
	if !found {
		t.Fatal("network_ospf_adjacency_up missing from Gather")
	}

	// Verify explicit collision values: FULL+FULL->1, FULL+DOWN->0, and DOWN+FULL->0.
	wantFull := `
# HELP network_ospf_adjacency_up Whether the OSPF adjacency is FULL or TWO_WAY (1) or not (0).
# TYPE network_ospf_adjacency_up gauge
network_ospf_adjacency_up{area="0.0.0.0",device="eos1",interface="Ethernet49/1",neighbor_router_id="198.51.100.11"} 1
`
	if err := testutil.GatherAndCompare(reg, strings.NewReader(wantFull), "network_ospf_adjacency_up"); err != nil {
		t.Fatalf("FULL+FULL collision prom mismatch: %v", err)
	}

	// Order 1: default=FULL, VRF_A=DOWN -> 0.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "eos1", Interface: "Ethernet49/1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{NetworkInstance: "VRF_A", Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "DOWN", RecvTS: t0.Add(time.Second)},
	})
	wantZero := `
# HELP network_ospf_adjacency_up Whether the OSPF adjacency is FULL or TWO_WAY (1) or not (0).
# TYPE network_ospf_adjacency_up gauge
network_ospf_adjacency_up{area="0.0.0.0",device="eos1",interface="Ethernet49/1",neighbor_router_id="198.51.100.11"} 0
`
	if err := testutil.GatherAndCompare(reg, strings.NewReader(wantZero), "network_ospf_adjacency_up"); err != nil {
		t.Fatalf("FULL+DOWN collision prom mismatch: %v", err)
	}

	// Order 2: default=DOWN, VRF_A=FULL -> 0.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "eos1", Interface: "Ethernet49/1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{NetworkInstance: "default", Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "DOWN", RecvTS: t0.Add(2 * time.Second)},
		{Domain: semantic.DomainOSPF, Device: "eos1", Interface: "Ethernet49/1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{NetworkInstance: "VRF_A", Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: t0.Add(2 * time.Second)},
	})
	if err := testutil.GatherAndCompare(reg, strings.NewReader(wantZero), "network_ospf_adjacency_up"); err != nil {
		t.Fatalf("DOWN+FULL collision prom mismatch: %v", err)
	}
}
