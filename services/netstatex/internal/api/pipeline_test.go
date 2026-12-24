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

func pipelineFixtureStore() (*state.Store, *Journal) {
	j := NewJournal(64)
	st := state.New(state.Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, j)

	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.1:6030",
		Domains: []semantic.Domain{semantic.DomainPipeline},
	})
	st.AddDevice(state.Device{
		Name: "acx1", Platform: "juniper-junos-acx", Address: "192.0.2.2:32767",
		Domains: []semantic.Domain{semantic.DomainInterface},
	})

	t1 := t0.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainPipeline, Device: "eos1", Interface: "SwitchChip0", NeighborKey: "no_route", Field: semantic.PipelineDropCounter, Uint: 100, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainPipeline, Device: "eos1", Interface: "SwitchChip0", NeighborKey: "parity_error", Field: semantic.PipelineErrorCounter, Uint: 0, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainPipeline, Device: "eos1", Interface: "SwitchChip0", NeighborKey: "ipv4_lpm", Field: semantic.PipelineResourceUsed, Uint: 5000, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainPipeline, Device: "eos1", Interface: "SwitchChip0", NeighborKey: "ipv4_lpm", Field: semantic.PipelineResourceMax, Uint: 10000, DeviceTS: t0, RecvTS: t0},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainPipeline, Device: "eos1", Interface: "SwitchChip0", NeighborKey: "no_route", Field: semantic.PipelineDropCounter, Uint: 250, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainPipeline, Device: "eos1", Interface: "SwitchChip0", NeighborKey: "parity_error", Field: semantic.PipelineErrorCounter, Uint: 3, DeviceTS: t1, RecvTS: t1},
	})
	return st, j
}

func TestREST_pipeline_endpointsAndNotFound(t *testing.T) {
	st, j := pipelineFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)

	code, body := get(t, h, "/api/v1/pipeline")
	if code != 200 {
		t.Fatalf("/api/v1/pipeline: code=%d body=%s", code, body)
	}
	var all []DevicePipelineDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 1 || all[0].Device != "eos1" {
		t.Fatalf("all=%+v err=%v", all, err)
	}

	code, body = get(t, h, "/api/v1/devices/eos1/pipeline")
	if code != 200 {
		t.Fatalf("/api/v1/devices/eos1/pipeline: code=%d body=%s", code, body)
	}
	var dto DevicePipelineDTO
	if err := json.Unmarshal([]byte(body), &dto); err != nil {
		t.Fatal(err)
	}
	if dto.TotalDropRate == nil || *dto.TotalDropRate != 5.0 ||
		dto.TotalErrorRate == nil || *dto.TotalErrorRate != 0.1 ||
		dto.MaxResourceUtilizationPct == nil || *dto.MaxResourceUtilizationPct != 50.0 ||
		len(dto.Components) != 1 {
		t.Fatalf("eos1 pipeline DTO = %+v", dto)
	}

	if code, _ = get(t, h, "/api/v1/devices/acx1/pipeline"); code != 404 {
		t.Errorf("disabled device /pipeline: code=%d, want 404", code)
	}
	if code, _ = get(t, h, "/api/v1/devices/nope/pipeline"); code != 404 {
		t.Errorf("unknown device /pipeline: code=%d, want 404", code)
	}
}

func TestWS_pipeline_snapshotAndUpdates(t *testing.T) {
	_, st, srv := newHubServer(t)
	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainPipeline},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainPipeline, Device: "eos1", Interface: "SwitchChip0", NeighborKey: "no_route", Field: semantic.PipelineDropCounter, Uint: 10, DeviceTS: t0, RecvTS: t0},
	})

	ws := dial(t, srv)
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"eos1"}, "metrics": []string{"pipeline.*"}, "snapshot": true}})
	if ack := ws.read(); ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 2 {
		t.Fatalf("expected subscribed with 2 metrics, got %+v", ack)
	}
	snap := ws.readUntil(func(m msg) bool { return m["type"] == "pipeline_update" && m["snapshot"] == true })
	if snap["device"] != "eos1" || snap["telemetry_state"] != "LIVE" || snap["pipeline"] == nil {
		t.Fatalf("unexpected pipeline snapshot: %+v", snap)
	}

	t1 := t0.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainPipeline, Device: "eos1", Interface: "SwitchChip0", NeighborKey: "no_route", Field: semantic.PipelineDropCounter, Uint: 40, DeviceTS: t1, RecvTS: t1},
	})
	live := ws.readUntil(func(m msg) bool { return m["type"] == "pipeline_update" && m["snapshot"] == nil })
	plObj := live["pipeline"].(map[string]any)
	if plObj["total_drop_rate"] != float64(1) {
		t.Fatalf("unexpected live pipeline update: %+v", plObj)
	}

	sub := &subscription{domains: map[semantic.Domain]bool{semantic.DomainPipeline: true}}
	pSnap, _ := st.Pipeline("eos1")
	for _, isSnap := range []bool{false, true} {
		q := queued{ev: state.Event{Kind: state.PipelineUpdate, Device: "eos1", At: t1, Pipeline: &pSnap}, snapshot: isSnap}
		if got, want := len(encodeEvent(q, sub)), eventMapCap(q, sub); got != want {
			t.Errorf("snapshot=%v: len(encodeEvent)=%d != eventMapCap=%d", isSnap, got, want)
		}
	}
}

func TestJournal_pipeline_errorOnsetOnly(t *testing.T) {
	st, j := pipelineFixtureStore()
	page := j.Since(0, "eos1", 100)
	var pipeEntries []Entry
	for _, e := range page.Events {
		if e.Type == "pipeline" {
			pipeEntries = append(pipeEntries, e)
		}
	}
	if len(pipeEntries) != 1 {
		t.Fatalf("pipeline journal entries = %+v, want exactly 1 error onset", pipeEntries)
	}
	e := pipeEntries[0]
	if e.Interface != "SwitchChip0" || e.NeighborID != "parity_error" || e.Field != "error_count" || e.From != "0" || e.To != "3" {
		t.Fatalf("unexpected pipeline journal entry: %+v", e)
	}

	// Further error increment (3 -> 5) and routine drop increment must NOT spam journal.
	t2 := t0.Add(60 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainPipeline, Device: "eos1", Interface: "SwitchChip0", NeighborKey: "parity_error", Field: semantic.PipelineErrorCounter, Uint: 5, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainPipeline, Device: "eos1", Interface: "SwitchChip0", NeighborKey: "no_route", Field: semantic.PipelineDropCounter, Uint: 999, DeviceTS: t2, RecvTS: t2},
	})
	page2 := j.Since(page.Newest, "eos1", 100)
	for _, ev := range page2.Events {
		if ev.Type == "pipeline" {
			t.Fatalf("non-onset pipeline update emitted journal entry: %+v", ev)
		}
	}
}

func TestProm_pipeline_seriesAndRatioScaling(t *testing.T) {
	st, _ := pipelineFixtureStore()
	// Add a resource with only Used (Max nil -> ratio nil suppressed).
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainPipeline, Device: "eos1", Interface: "SwitchChip0", NeighborKey: "tcam_acl", Field: semantic.PipelineResourceUsed, Uint: 12, DeviceTS: t0, RecvTS: t0},
	})

	reg := prometheus.NewRegistry()
	reg.MustRegister(NewCollector(st, nil))

	want := `
		# HELP network_pipeline_drops_per_second Current ASIC/NPU pipeline drop rate per reason.
		# TYPE network_pipeline_drops_per_second gauge
		network_pipeline_drops_per_second{component="SwitchChip0",device="eos1",reason="no_route"} 5
		# HELP network_pipeline_drops_total Cumulative ASIC/NPU pipeline drops per reason.
		# TYPE network_pipeline_drops_total counter
		network_pipeline_drops_total{component="SwitchChip0",device="eos1",reason="no_route"} 250
		# HELP network_pipeline_errors_per_second Current ASIC/NPU hardware error rate per reason.
		# TYPE network_pipeline_errors_per_second gauge
		network_pipeline_errors_per_second{component="SwitchChip0",device="eos1",reason="parity_error"} 0.1
		# HELP network_pipeline_errors_total Cumulative ASIC/NPU hardware errors per reason.
		# TYPE network_pipeline_errors_total counter
		network_pipeline_errors_total{component="SwitchChip0",device="eos1",reason="parity_error"} 3
		# HELP network_pipeline_resource_max Maximum capacity of an ASIC/NPU hardware table or memory pool.
		# TYPE network_pipeline_resource_max gauge
		network_pipeline_resource_max{component="SwitchChip0",device="eos1",resource="ipv4_lpm"} 10000
		# HELP network_pipeline_resource_used Current entries or bytes used in an ASIC/NPU hardware table or memory pool.
		# TYPE network_pipeline_resource_used gauge
		network_pipeline_resource_used{component="SwitchChip0",device="eos1",resource="ipv4_lpm"} 5000
		network_pipeline_resource_used{component="SwitchChip0",device="eos1",resource="tcam_acl"} 12
		# HELP network_pipeline_resource_utilization_ratio ASIC/NPU hardware table or memory pool utilization as a fraction (0..1).
		# TYPE network_pipeline_resource_utilization_ratio gauge
		network_pipeline_resource_utilization_ratio{component="SwitchChip0",device="eos1",resource="ipv4_lpm"} 0.5
	`
	if err := testutil.GatherAndCompare(reg, strings.NewReader(want),
		"network_pipeline_drops_total",
		"network_pipeline_drops_per_second",
		"network_pipeline_errors_total",
		"network_pipeline_errors_per_second",
		"network_pipeline_resource_used",
		"network_pipeline_resource_max",
		"network_pipeline_resource_utilization_ratio",
	); err != nil {
		t.Fatal(err)
	}
}
