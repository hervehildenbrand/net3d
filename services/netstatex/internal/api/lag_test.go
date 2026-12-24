package api

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func lagFixtureStore() (*state.Store, *Journal) {
	j := NewJournal(64)
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, j)
	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainInterface},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Port-Channel11", Field: semantic.OperStatus, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Port-Channel11", Field: semantic.LagType, Str: "LACP", RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Port-Channel11", Field: semantic.LagSpeed, Uint: 50000, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Port-Channel11", Field: semantic.LagMinLinks, Uint: 2, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Field: semantic.OperStatus, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Field: semantic.AggregateID, Str: "Port-Channel11", RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPSyncState, Str: "IN_SYNC", RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPActivity, Str: "ACTIVE", RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPCollecting, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPDistributing, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet12", Field: semantic.OperStatus, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet12", Field: semantic.AggregateID, Str: "Port-Channel11", RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet12", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPSyncState, Str: "IN_SYNC", RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet12", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPCollecting, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet12", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPDistributing, Bool: true, RecvTS: t0},
	})
	return st, j
}

func TestInterfaceREST_includesLagAndLacpFields(t *testing.T) {
	st, j := lagFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)

	code, body := get(t, h, "/api/v1/devices/eos1/interfaces/Port-Channel11")
	if code != 200 {
		t.Fatalf("code=%d body=%s", code, body)
	}
	var pc InterfaceDTO
	if err := json.Unmarshal([]byte(body), &pc); err != nil {
		t.Fatal(err)
	}
	if pc.CapacityBps == nil || *pc.CapacityBps != 50_000_000_000 {
		t.Fatalf("capacity_bps = %v, want 50Gbps", pc.CapacityBps)
	}
	if pc.LAG == nil || *pc.LAG.Type != "LACP" || *pc.LAG.SpeedBps != 50_000_000_000 ||
		*pc.LAG.MinLinks != 2 || pc.LAG.ActiveMembers != 2 || pc.LAG.Degraded || len(pc.LAG.Members) != 2 {
		t.Fatalf("LAG DTO = %+v", pc.LAG)
	}

	code, body = get(t, h, "/api/v1/devices/eos1/interfaces/Ethernet11")
	if code != 200 {
		t.Fatalf("code=%d body=%s", code, body)
	}
	var m InterfaceDTO
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		t.Fatal(err)
	}
	if m.AggregateID == nil || *m.AggregateID != "Port-Channel11" {
		t.Fatalf("aggregate_id = %v", m.AggregateID)
	}
	if m.LACP == nil || *m.LACP.Bundle != "Port-Channel11" || *m.LACP.SyncState != "IN_SYNC" ||
		*m.LACP.Activity != "ACTIVE" || !*m.LACP.Collecting || !*m.LACP.Distributing {
		t.Fatalf("LACP DTO = %+v", m.LACP)
	}
}

func TestCollector_lagMetricsAndJournalDegradedTransitions(t *testing.T) {
	st, j := lagFixtureStore()
	c := NewCollector(st, stats{})
	wantHealthy := `
# HELP network_interface_lag_active_members Number of healthy active members in a LAG bundle.
# TYPE network_interface_lag_active_members gauge
network_interface_lag_active_members{device="eos1",interface="Port-Channel11"} 2
# HELP network_interface_lag_degraded Whether the LAG bundle is degraded (1) or healthy (0).
# TYPE network_interface_lag_degraded gauge
network_interface_lag_degraded{device="eos1",interface="Port-Channel11"} 0
# HELP network_interface_lag_member_count Configured member count of a LAG bundle.
# TYPE network_interface_lag_member_count gauge
network_interface_lag_member_count{device="eos1",interface="Port-Channel11"} 2
# HELP network_interface_lag_min_links Configured minimum active links for a LAG bundle.
# TYPE network_interface_lag_min_links gauge
network_interface_lag_min_links{device="eos1",interface="Port-Channel11"} 2
`
	names := []string{
		"network_interface_lag_member_count",
		"network_interface_lag_active_members",
		"network_interface_lag_min_links",
		"network_interface_lag_degraded",
	}
	if err := testutil.CollectAndCompare(c, strings.NewReader(wantHealthy), names...); err != nil {
		t.Fatal(err)
	}

	seqBefore := j.Since(0, "eos1", 100).Newest
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet12", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPSyncState, Str: "OUT_SYNC", RecvTS: t0.Add(time.Second)},
	})
	page := j.Since(seqBefore, "eos1", 100)
	var sawDegraded bool
	for _, e := range page.Events {
		if e.Type == "interface" && e.Interface == "Port-Channel11" && e.Field == "lag_degraded" && e.From == "false" && e.To == "true" {
			sawDegraded = true
		}
	}
	if !sawDegraded {
		t.Fatalf("missing lag_degraded transition in %+v", page.Events)
	}
}

func TestInterfaceREST_enrichedLacpFieldsAndBackwardCompatOmitEmpty(t *testing.T) {
	st, j := lagFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)
	_, baseBody := get(t, h, "/api/v1/devices/eos1/interfaces/Ethernet11")
	for _, omitted := range []string{"lacp_errors", "actor_sync_transitions", "selected", "timeout"} {
		if strings.Contains(baseBody, omitted) {
			t.Errorf("baseline LACP JSON unexpectedly contains %s: %s", omitted, baseBody)
		}
	}

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPErrors, Uint: 0, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPRxErrors, Uint: 1, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPTxErrors, Uint: 2, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPActorSyncTransitions, Uint: 37, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPPartnerSyncTransitions, Uint: 32, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPSelected, Bool: true, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet11", Extra: &semantic.Scope{Key: "Port-Channel11"}, Field: semantic.LACPTimeout, Str: "LONG", RecvTS: t0.Add(time.Second)},
	})
	_, body := get(t, h, "/api/v1/devices/eos1/interfaces/Ethernet11")
	var m InterfaceDTO
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		t.Fatal(err)
	}
	if m.LACP == nil || m.LACP.LACPErrors == nil || *m.LACP.LACPErrors != 0 ||
		m.LACP.LACPRxErrors == nil || *m.LACP.LACPRxErrors != 1 ||
		m.LACP.LACPTxErrors == nil || *m.LACP.LACPTxErrors != 2 ||
		m.LACP.ActorSyncTransitions == nil || *m.LACP.ActorSyncTransitions != 37 ||
		m.LACP.PartnerSyncTransitions == nil || *m.LACP.PartnerSyncTransitions != 32 ||
		m.LACP.Selected == nil || !*m.LACP.Selected ||
		m.LACP.Timeout == nil || *m.LACP.Timeout != "LONG" {
		t.Fatalf("enriched LACP DTO = %+v", m.LACP)
	}
}
