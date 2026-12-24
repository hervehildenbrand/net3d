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

func resourcesFixtureStore() *state.Store {
	st := state.New(state.Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, nil)
	st.AddDevice(state.Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.3:57400",
		Domains: []semantic.Domain{semantic.DomainResources},
	})
	st.AddDevice(state.Device{
		Name: "ptx1", Platform: "juniper-junos-evo", Address: "192.0.2.2:32767",
		Domains: []semantic.Domain{semantic.DomainResources, semantic.DomainHardware},
	})
	st.AddDevice(state.Device{
		Name: "acx1", Platform: "juniper-junos-acx", Address: "192.0.2.5:32767",
		Domains: []semantic.Domain{semantic.DomainResources},
	})
	st.AddDevice(state.Device{
		Name: "eos428", Platform: "arista-eos", Address: "192.0.2.1:6030",
		Domains: []semantic.Domain{semantic.DomainResources},
	})
	st.AddDevice(state.Device{
		Name: "empty1", Platform: "arista-eos", Address: "192.0.2.4:6030",
		Domains: []semantic.Domain{semantic.DomainInterface},
	})

	st.Apply([]semantic.Observation{
		// eos428: CPU ALL + partial memory (physical + reserved only).
		{Domain: semantic.DomainResources, Device: "eos428", NeighborKey: "ALL", Field: semantic.CPUTotalInstant, Float: 12.0, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "eos428", Interface: "CPU0", Field: semantic.CompCPUInstant, Float: 14.0, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "eos428", Field: semantic.MemPhysical, Uint: 4294967296, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "eos428", Field: semantic.MemReserved, Uint: 536870912, RecvTS: t0},

		// ptx1: numbered cores + component CPU avg fallback + component with min only (omitted in prom) + RE0 controller-card memory (overrides inflated OC memory).
		{Domain: semantic.DomainResources, Device: "ptx1", NeighborKey: "0", Field: semantic.CPUTotalInstant, Float: 20.0, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "ptx1", NeighborKey: "1", Field: semantic.CPUTotalInstant, Float: 40.0, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "ptx1", Interface: "RE0:CPU0", Field: semantic.CompCPUAvg, Float: 22.0, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "ptx1", Interface: "FPC0:CPU0", Field: semantic.CompCPUMin, Float: 5.0, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "ptx1", Field: semantic.MemPhysical, Uint: 960, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "ptx1", Field: semantic.MemReserved, Uint: 100, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "ptx1", Field: semantic.MemUsed, Uint: 500, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "ptx1", Field: semantic.MemFree, Uint: 460, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompRedundantRole, Str: "PRIMARY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompMemoryAvailable, Uint: 1000, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompMemoryUtilized, Uint: 250, RecvTS: t0},

		// acx1: Junos ACX5448 suppresses bogus FreeBSD OC used/free/utilization_pct (total + reserved only).
		{Domain: semantic.DomainResources, Device: "acx1", NeighborKey: "0", Field: semantic.CPUTotalInstant, Float: 6.0, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "acx1", Field: semantic.MemPhysical, Uint: 17121386496, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "acx1", Field: semantic.MemReserved, Uint: 455282688, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "acx1", Field: semantic.MemUsed, Uint: 682610688, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "acx1", Field: semantic.MemFree, Uint: 13331742720, RecvTS: t0},

		// xr1: ALL + IOS-XR native multi-node memory (prefers 0/RP0/CPU0).
		{Domain: semantic.DomainResources, Device: "xr1", NeighborKey: "ALL", Field: semantic.CPUTotalInstant, Float: 18.0, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "xr1", Interface: "0/RP0", Field: semantic.CompCPUInstant, Float: 19.0, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "xr1", Interface: "0/0/CPU0", Field: semantic.NodeMemTotal, Uint: 2000, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "xr1", Interface: "0/0/CPU0", Field: semantic.NodeMemFree, Uint: 1000, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "xr1", Interface: "0/RP0/CPU0", Field: semantic.NodeMemTotal, Uint: 8000, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "xr1", Interface: "0/RP0/CPU0", Field: semantic.NodeMemFree, Uint: 6000, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "xr1", Interface: "0/RP0/CPU0", Field: semantic.NodeMemReserved, Uint: 500, RecvTS: t0},
	})
	return st
}

func TestResourcesREST_allAndPerDevice(t *testing.T) {
	st := resourcesFixtureStore()
	h := NewREST(st, "1.2.3", nil, nil)

	code, body := get(t, h, "/api/v1/resources")
	if code != 200 {
		t.Fatalf("/api/v1/resources: code=%d body=%s", code, body)
	}
	var all []DeviceResourcesDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 4 {
		t.Fatalf("all=%+v err=%v", all, err)
	}
	if all[0].Device != "acx1" || all[1].Device != "eos428" || all[2].Device != "ptx1" || all[3].Device != "xr1" {
		t.Fatalf("unexpected device sort order: %+v", all)
	}

	// Verify ACX5448 suppresses bogus FreeBSD OC memory usage with explicit nulls.
	code, body = get(t, h, "/api/v1/devices/acx1/resources")
	if code != 200 {
		t.Fatalf("/api/v1/devices/acx1/resources: code=%d body=%s", code, body)
	}
	var acxDTO DeviceResourcesDTO
	if err := json.Unmarshal([]byte(body), &acxDTO); err != nil {
		t.Fatal(err)
	}
	if acxDTO.Memory.TotalBytes == nil || *acxDTO.Memory.TotalBytes != 17121386496 ||
		acxDTO.Memory.ReservedBytes == nil || *acxDTO.Memory.ReservedBytes != 455282688 ||
		acxDTO.Memory.UsedBytes != nil || acxDTO.Memory.FreeBytes != nil || acxDTO.Memory.UtilizationPct != nil {
		t.Fatalf("acx1 DTO = %+v", acxDTO)
	}
	if !strings.Contains(body, `"used_bytes":null`) || !strings.Contains(body, `"free_bytes":null`) || !strings.Contains(body, `"utilization_pct":null`) {
		t.Fatalf("acx1 JSON missing explicit null memory fields: %s", body)
	}

	// Verify EOS 4.28 partial memory preserves null used/free/utilization_pct.
	code, body = get(t, h, "/api/v1/devices/eos428/resources")
	if code != 200 {
		t.Fatalf("/api/v1/devices/eos428/resources: code=%d body=%s", code, body)
	}
	var eosDTO DeviceResourcesDTO
	if err := json.Unmarshal([]byte(body), &eosDTO); err != nil {
		t.Fatal(err)
	}
	if eosDTO.CPUTotalPct == nil || *eosDTO.CPUTotalPct != 12.0 ||
		eosDTO.Memory.TotalBytes == nil || *eosDTO.Memory.TotalBytes != 4294967296 ||
		eosDTO.Memory.ReservedBytes == nil || *eosDTO.Memory.ReservedBytes != 536870912 ||
		eosDTO.Memory.UsedBytes != nil || eosDTO.Memory.FreeBytes != nil || eosDTO.Memory.UtilizationPct != nil {
		t.Fatalf("eos428 DTO = %+v", eosDTO)
	}
	if !strings.Contains(body, `"used_bytes":null`) || !strings.Contains(body, `"free_bytes":null`) || !strings.Contains(body, `"utilization_pct":null`) {
		t.Fatalf("eos428 JSON missing explicit null memory fields: %s", body)
	}

	// Verify ptx1 core mean + OC memory.
	code, body = get(t, h, "/api/v1/devices/ptx1/resources")
	if code != 200 {
		t.Fatalf("/api/v1/devices/ptx1/resources: code=%d body=%s", code, body)
	}
	var ptxDTO DeviceResourcesDTO
	if err := json.Unmarshal([]byte(body), &ptxDTO); err != nil {
		t.Fatal(err)
	}
	if ptxDTO.CPUTotalPct == nil || math.Abs(*ptxDTO.CPUTotalPct-30.0) > 1e-9 ||
		ptxDTO.Memory.UtilizationPct == nil || math.Abs(*ptxDTO.Memory.UtilizationPct-25.0) > 1e-9 ||
		len(ptxDTO.CPUCores) != 2 || len(ptxDTO.ComponentCPUs) != 2 {
		t.Fatalf("ptx1 DTO = %+v", ptxDTO)
	}

	// Verify xr1 IOS-XR primary RP memory + node_memory.
	code, body = get(t, h, "/api/v1/devices/xr1/resources")
	if code != 200 {
		t.Fatalf("/api/v1/devices/xr1/resources: code=%d body=%s", code, body)
	}
	var xrDTO DeviceResourcesDTO
	if err := json.Unmarshal([]byte(body), &xrDTO); err != nil {
		t.Fatal(err)
	}
	if xrDTO.Memory.TotalBytes == nil || *xrDTO.Memory.TotalBytes != 8000 ||
		xrDTO.Memory.UsedBytes == nil || *xrDTO.Memory.UsedBytes != 2000 ||
		xrDTO.Memory.UtilizationPct == nil || math.Abs(*xrDTO.Memory.UtilizationPct-25.0) > 1e-9 ||
		len(xrDTO.NodeMemory) != 2 {
		t.Fatalf("xr1 DTO = %+v", xrDTO)
	}

	// Disabled domain on existing device returns 200 empty DTO; unknown device returns 404 DEVICE_NOT_FOUND.
	code, body = get(t, h, "/api/v1/devices/empty1/resources")
	if code != 200 || !strings.Contains(body, `"device":"empty1"`) {
		t.Fatalf("empty1: code=%d body=%s", code, body)
	}
	code, body = get(t, h, "/api/v1/devices/nope/resources")
	if code != 404 || !strings.Contains(body, `"code":"DEVICE_NOT_FOUND"`) {
		t.Fatalf("unknown device: code=%d body=%s", code, body)
	}
}

func TestResourcesWS_snapshotAndLiveUpdate(t *testing.T) {
	_, st, srv := newHubServer(t)
	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainResources},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainResources, Device: "eos1", NeighborKey: "ALL", Field: semantic.CPUTotalInstant, Float: 22.5, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "eos1", Field: semantic.MemPhysical, Uint: 1000, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "eos1", Field: semantic.MemUsed, Uint: 400, RecvTS: t0},
	})

	ws := dial(t, srv)
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"eos1"}, "metrics": []string{"resources.*"}, "snapshot": true}})
	if ack := ws.read(); ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 2 {
		t.Fatalf("expected subscribed with 2 metrics, got %+v", ack)
	}
	snap := ws.readUntil(func(m msg) bool { return m["type"] == "resources_update" && m["snapshot"] == true })
	if snap["device"] != "eos1" || snap["telemetry_state"] != "LIVE" || snap["resources"] == nil {
		t.Fatalf("unexpected resources snapshot: %+v", snap)
	}
	resObj := snap["resources"].(map[string]any)
	if resObj["cpu_total_pct"] != 22.5 {
		t.Fatalf("snapshot cpu_total_pct = %v, want 22.5", resObj["cpu_total_pct"])
	}

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainResources, Device: "eos1", NeighborKey: "ALL", Field: semantic.CPUTotalInstant, Float: 47.0, RecvTS: t0.Add(time.Second)},
	})
	live := ws.readUntil(func(m msg) bool { return m["type"] == "resources_update" && m["snapshot"] == nil })
	liveRes := live["resources"].(map[string]any)
	if liveRes["cpu_total_pct"] != 47.0 {
		t.Fatalf("unexpected live resources update: %+v", live)
	}
}

func TestResourcesWS_eventMapCapExact(t *testing.T) {
	pct := 33.5
	total := uint64(1000)
	res := state.DeviceResources{
		Device:         "eos1",
		CPUTotalPct:    &pct,
		CPUCores:       []state.CPUCoreState{{Index: "ALL", TotalInstant: &pct, LastUpdate: t0}},
		ComponentCPUs:  []state.ComponentCPUState{{Name: "CPU0", InstantPct: &pct, LastUpdate: t0}},
		Memory:         state.MemoryState{TotalBytes: &total},
		TelemetryState: state.Live,
		LastUpdate:     t0,
	}
	sub := &subscription{}
	for _, snap := range []bool{false, true} {
		q := queued{
			ev: state.Event{
				Kind:      state.ResourcesUpdate,
				Device:    "eos1",
				At:        t0,
				Resources: &res,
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

func TestResourcesPrometheus_metricsAndEOS428NilOmission(t *testing.T) {
	st := resourcesFixtureStore()
	c := NewCollector(st, stats{})

	reg := prometheus.NewPedanticRegistry()
	if err := reg.Register(c); err != nil {
		t.Fatalf("PedanticRegistry.Register: %v", err)
	}
	if _, err := reg.Gather(); err != nil {
		t.Fatalf("PedanticRegistry.Gather: %v", err)
	}

	want := `
# HELP network_component_cpu_utilization_ratio Hardware component CPU utilization as a fraction (0..1).
# TYPE network_component_cpu_utilization_ratio gauge
network_component_cpu_utilization_ratio{component="CPU0",device="eos428"} 0.14
network_component_cpu_utilization_ratio{component="RE0:CPU0",device="ptx1"} 0.22
network_component_cpu_utilization_ratio{component="0/RP0",device="xr1"} 0.19
# HELP network_device_cpu_utilization_ratio Device aggregate CPU utilization as a fraction (0..1).
# TYPE network_device_cpu_utilization_ratio gauge
network_device_cpu_utilization_ratio{device="acx1"} 0.06
network_device_cpu_utilization_ratio{device="eos428"} 0.12
network_device_cpu_utilization_ratio{device="ptx1"} 0.3
network_device_cpu_utilization_ratio{device="xr1"} 0.18
# HELP network_device_memory_free_bytes Free device memory in bytes.
# TYPE network_device_memory_free_bytes gauge
network_device_memory_free_bytes{device="ptx1"} 750
network_device_memory_free_bytes{device="xr1"} 6000
# HELP network_device_memory_total_bytes Total device physical memory in bytes.
# TYPE network_device_memory_total_bytes gauge
network_device_memory_total_bytes{device="acx1"} 1.7121386496e+10
network_device_memory_total_bytes{device="eos428"} 4.294967296e+09
network_device_memory_total_bytes{device="ptx1"} 1000
network_device_memory_total_bytes{device="xr1"} 8000
# HELP network_device_memory_used_bytes Used device memory in bytes.
# TYPE network_device_memory_used_bytes gauge
network_device_memory_used_bytes{device="ptx1"} 250
network_device_memory_used_bytes{device="xr1"} 2000
# HELP network_device_memory_utilization_ratio Device memory utilization as a fraction (0..1).
# TYPE network_device_memory_utilization_ratio gauge
network_device_memory_utilization_ratio{device="ptx1"} 0.25
network_device_memory_utilization_ratio{device="xr1"} 0.25
`
	names := []string{
		"network_device_cpu_utilization_ratio",
		"network_component_cpu_utilization_ratio",
		"network_device_memory_total_bytes",
		"network_device_memory_used_bytes",
		"network_device_memory_free_bytes",
		"network_device_memory_utilization_ratio",
	}
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), names...); err != nil {
		t.Fatal(err)
	}
}
