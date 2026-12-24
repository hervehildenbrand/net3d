package api

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func TestREST_Stats_returnsRuntimeTelemetryAndRollups(t *testing.T) {
	st := fixtureStore()
	stub := stats{EngineStats{
		Updates:          5000000000,
		DecodeErrors:     215,
		Unmapped:         4200000000,
		Prefiltered:      250000000,
		WebSocketClients: 3,
		ReconnectsByDevice: map[string]uint64{
			"oob626":     756,
			"healthy-01": 0, // zero-reconnect devices must be omitted from JSON
			"rtr-02":     144,
		},
	}}

	h := NewREST(st, "1.2.3", nil, nil, WithStats(stub))

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/stats", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/stats status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("Content-Type = %q, want application/json", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}

	var got StatsDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal StatsDTO: %v\nbody=%s", err, rec.Body.String())
	}

	if got.Version != "1.2.3" {
		t.Errorf("version = %q, want 1.2.3", got.Version)
	}
	if got.CollectedAt.IsZero() {
		t.Error("collected_at is zero")
	}

	// Verify runtime fields are populated.
	if got.Runtime.HeapAllocBytes == 0 || got.Runtime.HeapInuseBytes == 0 || got.Runtime.HeapSysBytes == 0 {
		t.Errorf("runtime heap bytes unexpectedly zero: %+v", got.Runtime)
	}
	if got.Runtime.Goroutines <= 0 || got.Runtime.Threads <= 0 {
		t.Errorf("runtime goroutines/threads invalid: %+v", got.Runtime)
	}
	if got.Runtime.GCCount > 0 && got.Runtime.GCAvgPauseMs == nil {
		t.Errorf("gc_count=%d but gc_avg_pause_ms is nil", got.Runtime.GCCount)
	}

	// Verify process fields match what ProcessCollector exports on this OS.
	procWant := readProcessStats()
	if (got.Process.StartTimeSeconds == nil) != (procWant.StartTimeSeconds == nil) ||
		(got.Process.OpenFDs == nil) != (procWant.OpenFDs == nil) ||
		(got.Process.MaxFDs == nil) != (procWant.MaxFDs == nil) ||
		(got.Process.RSSBytes == nil) != (procWant.RSSBytes == nil) ||
		(got.Process.VirtualBytes == nil) != (procWant.VirtualBytes == nil) ||
		(got.Process.CPUSecondsTotal == nil) != (procWant.CPUSecondsTotal == nil) {
		t.Errorf("process field presence mismatch: got=%+v want=%+v", got.Process, procWant)
	}

	// Verify telemetry counters and zero-reconnect omission.
	if got.Telemetry.UpdatesTotal != 5000000000 {
		t.Errorf("updates_total = %d, want 5000000000", got.Telemetry.UpdatesTotal)
	}
	if got.Telemetry.DecodeErrorsTotal != 215 {
		t.Errorf("decode_errors_total = %d, want 215", got.Telemetry.DecodeErrorsTotal)
	}
	if got.Telemetry.UnmappedTotal != 4200000000 {
		t.Errorf("unmapped_total = %d, want 4200000000", got.Telemetry.UnmappedTotal)
	}
	if got.Telemetry.PrefilteredTotal != 250000000 {
		t.Errorf("prefiltered_total = %d, want 250000000", got.Telemetry.PrefilteredTotal)
	}
	if got.Telemetry.WebSocketClients != 3 {
		t.Errorf("websocket_clients = %d, want 3", got.Telemetry.WebSocketClients)
	}
	if got.Telemetry.ReconnectsTotal != 900 {
		t.Errorf("reconnects_total = %d, want 900", got.Telemetry.ReconnectsTotal)
	}
	wantReconnects := map[string]uint64{"oob626": 756, "rtr-02": 144}
	if !reflect.DeepEqual(got.Telemetry.ReconnectsByDevice, wantReconnects) {
		t.Errorf("reconnects_by_device = %v, want %v", got.Telemetry.ReconnectsByDevice, wantReconnects)
	}

	// Verify devices and rollups.
	hWant := st.Health()
	if got.Devices.Total != hWant.Total || got.Devices.Live != hWant.Live || got.Devices.Stale != hWant.Stale || got.Devices.Unknown != hWant.Unknown {
		t.Errorf("devices = %+v, want %+v", got.Devices, hWant)
	}
	if got.TotalEntities == 0 || got.EntityCounts[semantic.DomainInterface] != 2 {
		t.Errorf("entity counts unexpected: total=%d counts=%v", got.TotalEntities, got.EntityCounts)
	}
	if _, ok := got.ByDevice["lab-arista"]; !ok {
		t.Errorf("missing lab-arista in by_device: %+v", got.ByDevice)
	}

	// Verify read-only method enforcement.
	postRec := httptest.NewRecorder()
	h.ServeHTTP(postRec, httptest.NewRequest(http.MethodPost, "/api/v1/stats", nil))
	if postRec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST /api/v1/stats status = %d, want 405", postRec.Code)
	}

	// Verify nil option and WithStats(nil) do not panic.
	hNilOpt := NewREST(st, "1.2.3", nil, nil, nil, WithStats(nil))
	code, _ := get(t, hNilOpt, "/api/v1/stats")
	if code != http.StatusOK {
		t.Errorf("nil option GET /api/v1/stats status = %d, want 200", code)
	}
}

func TestREST_Stats_nilStatsSource_returnsZeroTelemetry(t *testing.T) {
	st := fixtureStore()
	h := NewREST(st, "1.2.3", nil, nil)

	code, body := get(t, h, "/api/v1/stats")
	if code != http.StatusOK {
		t.Fatalf("GET /api/v1/stats status = %d, body = %s", code, body)
	}

	var got StatsDTO
	if err := json.Unmarshal([]byte(body), &got); err != nil {
		t.Fatalf("unmarshal StatsDTO: %v", err)
	}

	if got.Telemetry.UpdatesTotal != 0 || got.Telemetry.DecodeErrorsTotal != 0 ||
		got.Telemetry.UnmappedTotal != 0 || got.Telemetry.PrefilteredTotal != 0 ||
		got.Telemetry.WebSocketClients != 0 || got.Telemetry.ReconnectsTotal != 0 {
		t.Errorf("telemetry counters = %+v, want all zero", got.Telemetry)
	}
	if got.Telemetry.ReconnectsByDevice == nil || len(got.Telemetry.ReconnectsByDevice) != 0 {
		t.Errorf("reconnects_by_device = %#v, want empty non-nil map", got.Telemetry.ReconnectsByDevice)
	}
	// Raw JSON must encode empty map as {}, not null.
	var raw map[string]any
	if err := json.Unmarshal([]byte(body), &raw); err != nil {
		t.Fatalf("unmarshal raw JSON: %v", err)
	}
	telRaw, _ := raw["telemetry"].(map[string]any)
	if m, ok := telRaw["reconnects_by_device"].(map[string]any); !ok || len(m) != 0 {
		t.Errorf("raw telemetry.reconnects_by_device = %#v, want {}", telRaw["reconnects_by_device"])
	}
	if got.Runtime.HeapAllocBytes == 0 || got.ByDevice["lab-arista"].IfTotal != 2 {
		t.Errorf("expected runtime and store rollups populated, got runtime=%+v by_device=%+v", got.Runtime, got.ByDevice)
	}
}

func TestREST_Stats_requiresBearerAuth(t *testing.T) {
	h := RequireBearer("s3cret", nil, NewREST(fixtureStore(), "1.2.3", nil, nil, WithStats(stats{})))

	unauth := httptest.NewRecorder()
	h.ServeHTTP(unauth, httptest.NewRequest(http.MethodGet, "/api/v1/stats", nil))
	if unauth.Code != http.StatusUnauthorized || !strings.Contains(unauth.Body.String(), `"UNAUTHORIZED"`) {
		t.Fatalf("unauthenticated GET /api/v1/stats = %d %s, want 401 UNAUTHORIZED", unauth.Code, unauth.Body.String())
	}
	if unauth.Header().Get("WWW-Authenticate") != "Bearer" {
		t.Errorf("WWW-Authenticate = %q, want Bearer", unauth.Header().Get("WWW-Authenticate"))
	}

	wrong := httptest.NewRecorder()
	reqWrong := httptest.NewRequest(http.MethodGet, "/api/v1/stats", nil)
	reqWrong.Header.Set("Authorization", "Bearer wrong")
	h.ServeHTTP(wrong, reqWrong)
	if wrong.Code != http.StatusUnauthorized {
		t.Fatalf("wrong token GET /api/v1/stats = %d, want 401", wrong.Code)
	}

	okRec := httptest.NewRecorder()
	reqOK := httptest.NewRequest(http.MethodGet, "/api/v1/stats", nil)
	reqOK.Header.Set("Authorization", "Bearer s3cret")
	h.ServeHTTP(okRec, reqOK)
	if okRec.Code != http.StatusOK {
		t.Fatalf("valid token GET /api/v1/stats = %d %s, want 200", okRec.Code, okRec.Body.String())
	}
}

// TestREST_Stats_matchesPrometheusCollectorRollups
// populates a multi-device store (UP/DOWN/STALE interfaces, rates, errors,
// discards, FCS rates, healthy+degraded LAGs, multi-lane optics with DOM
// overlays/alarms/warnings/LOS/TxFault/FEC, optic without temperature, and a
// BGP-only device), runs BOTH GET /api/v1/stats and NewCollector Prometheus
// gather, aggregates Prometheus families using the exact rules from net3d's
// netstatex-metrics.ts, and asserts 1:1 equality on every by_device, device,
// and telemetry field.
func TestREST_Stats_matchesPrometheusCollectorRollups(t *testing.T) {
	base := time.Date(2026, 12, 9, 14, 0, 0, 0, time.UTC)
	tPrev0 := base.Add(-10 * time.Second)
	tPrev1 := base.Add(-9 * time.Second)
	t0 := base
	t1 := base.Add(time.Second)

	portMap := map[string]string{
		"FPC0:PIC0:PORT1:Xcvr0": "0/0/1",
		"FPC0:PIC0:PORT2:Xcvr0": "0/0/2",
		"FPC0:PIC0:PORT3:Xcvr0": "0/0/3",
	}
	capFn := func(speed string) (uint64, bool) {
		switch speed {
		case "SPEED_10GB":
			return 10_000_000_000, true
		case "SPEED_100GB":
			return 100_000_000_000, true
		case "SPEED_400GB":
			return 400_000_000_000, true
		default:
			return 0, false
		}
	}

	st := state.New(state.Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, nil)
	st.AddDevice(state.Device{
		Name:                  "junos-01",
		Platform:              "juniper-junos",
		PerInterfaceStaleness: true,
		Domains:               []semantic.Domain{semantic.DomainInterface, semantic.DomainOptics},
		Capacity:              capFn,
		TransceiverPort: func(comp string) (string, bool) {
			p, ok := portMap[comp]
			return p, ok
		},
	})
	st.AddDevice(state.Device{
		Name:                  "eos-01",
		Platform:              "arista-eos",
		PerInterfaceStaleness: true,
		Domains:               []semantic.Domain{semantic.DomainInterface, semantic.DomainOptics},
		Capacity:              capFn,
	})
	st.AddDevice(state.Device{
		Name:    "bgp-only-01",
		Domains: []semantic.Domain{semantic.DomainBGP},
	})

	// junos-01: stale interface et-0/0/3 (sampled earlier) + live UP et-0/0/1 (ae0) + live DOWN et-0/0/2 (ae1)
	st.SetStream("junos-01", semantic.DomainInterface, gnmi.StreamConnected, nil, tPrev0)
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.OperStatus, Str: "UP", DeviceTS: tPrev0, RecvTS: tPrev0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.IfType, Str: "ethernetCsmacd", DeviceTS: tPrev0, RecvTS: tPrev0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.PortSpeed, Str: "SPEED_400GB", DeviceTS: tPrev0, RecvTS: tPrev0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.RxOctets, Uint: 100, DeviceTS: tPrev0, RecvTS: tPrev0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.RxErrors, Uint: 5, DeviceTS: tPrev0, RecvTS: tPrev0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.TxDiscards, Uint: 6, DeviceTS: tPrev0, RecvTS: tPrev0},
	})
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.RxOctets, Uint: 200, DeviceTS: tPrev1, RecvTS: tPrev1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.RxErrors, Uint: 5, DeviceTS: tPrev1, RecvTS: tPrev1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.TxDiscards, Uint: 6, DeviceTS: tPrev1, RecvTS: tPrev1},
	})
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae0", Field: semantic.LagType, Str: "LACP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae0", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae0", Field: semantic.AdminStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae0", Field: semantic.LagSpeed, Uint: 100_000, DeviceTS: t0, RecvTS: t0},

		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae1", Field: semantic.LagType, Str: "LACP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae1", Field: semantic.OperStatus, Str: "DOWN", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae1", Field: semantic.AdminStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae1", Field: semantic.LagSpeed, Uint: 100_000, DeviceTS: t0, RecvTS: t0},

		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.IfType, Str: "ethernetCsmacd", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.PortSpeed, Str: "SPEED_100GB", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.AggregateID, Str: "ae0", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxOctets, Uint: 500, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxPkts, Uint: 10, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxPkts, Uint: 5, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxFCSErrors, Uint: 0, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxErrors, Uint: 10, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxErrors, Uint: 4, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxDiscards, Uint: 20, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxDiscards, Uint: 8, DeviceTS: t0, RecvTS: t0},

		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.OperStatus, Str: "DOWN", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.IfType, Str: "ethernetCsmacd", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.PortSpeed, Str: "SPEED_100GB", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.AggregateID, Str: "ae1", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxOctets, Uint: 100, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxOctets, Uint: 50, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxPkts, Uint: 2, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxPkts, Uint: 1, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxFCSErrors, Uint: 0, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxErrors, Uint: 1, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxErrors, Uint: 2, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxDiscards, Uint: 3, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxDiscards, Uint: 4, DeviceTS: t0, RecvTS: t0},
	})
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxOctets, Uint: 2000, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxOctets, Uint: 1000, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxPkts, Uint: 30, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxPkts, Uint: 15, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxFCSErrors, Uint: 3, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxErrors, Uint: 12, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxErrors, Uint: 5, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxDiscards, Uint: 22, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxDiscards, Uint: 9, DeviceTS: t1, RecvTS: t1},

		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxOctets, Uint: 200, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxOctets, Uint: 150, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxPkts, Uint: 6, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxPkts, Uint: 3, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxFCSErrors, Uint: 0, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxErrors, Uint: 1, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxErrors, Uint: 2, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxDiscards, Uint: 3, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxDiscards, Uint: 4, DeviceTS: t1, RecvTS: t1},
	})
	st.Tick(t1)

	st.SetStream("junos-01", semantic.DomainOptics, gnmi.StreamConnected, nil, t1)
	st.Apply([]semantic.Observation{
		// Optic 1 component + Junos opticDOM overlay on et-0/0/1 (3 lanes, mixed alarms/warnings/LOS/TxFault/FEC)
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticTemperatureC, Float: 35.0, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFECUncorrectableBlocks, Uint: 7, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxLOS, Bool: false, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxLowAlarm, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticTxHighWarn, Bool: false, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticTxFault, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 1}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticTemperatureC, Float: 42.5, RecvTS: t1, Extra: &semantic.Scope{Channel: -1, ByInterface: true}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticRxLOS, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0, ByInterface: true}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticTxHighWarn, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0, ByInterface: true}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticRxLOS, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 1, ByInterface: true}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticRxHighAlarm, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 1, ByInterface: true}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticRxLowWarn, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 1, ByInterface: true}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticTxLowAlarm, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 2, ByInterface: true}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticTxLowWarn, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 2, ByInterface: true}},

		// Optic 2
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT2:Xcvr0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT2:Xcvr0", Field: semantic.OpticTemperatureC, Float: 39.0, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT2:Xcvr0", Field: semantic.OpticFECUncorrectableBlocks, Uint: 0, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT2:Xcvr0", Field: semantic.OpticRxHighWarn, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},

		// Optic 3 hidden (Present=false)
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT3:Xcvr0", Field: semantic.OpticFormFactor, Str: "QSFP-DD", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT3:Xcvr0", Field: semantic.OpticTemperatureC, Float: 99.0, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT3:Xcvr0", Field: semantic.OpticFECUncorrectableBlocks, Uint: 99, RecvTS: t1},
	})

	// eos-01: interfaces with/without counters, plus optic without temperature
	st.SetStream("eos-01", semantic.DomainInterface, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Device: "eos-01", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Device: "eos-01", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.PortSpeed, Str: "SPEED_10GB", DeviceTS: t0, RecvTS: t0},
		{Device: "eos-01", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: t0, RecvTS: t0},
		{Device: "eos-01", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 2000, DeviceTS: t0, RecvTS: t0},
		{Device: "eos-01", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.RxErrors, Uint: 0, DeviceTS: t0, RecvTS: t0},
		{Device: "eos-01", Domain: semantic.DomainInterface, Interface: "Ethernet2", Field: semantic.OperStatus, Str: "DOWN", DeviceTS: t0, RecvTS: t0},
	})
	st.Apply([]semantic.Observation{
		{Device: "eos-01", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 3000, DeviceTS: t1, RecvTS: t1},
		{Device: "eos-01", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 6000, DeviceTS: t1, RecvTS: t1},
	})
	st.SetStream("eos-01", semantic.DomainOptics, gnmi.StreamConnected, nil, t1)
	st.Apply([]semantic.Observation{
		{Device: "eos-01", Domain: semantic.DomainOptics, Interface: "Ethernet1", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: t1},
		{Device: "eos-01", Domain: semantic.DomainOptics, Interface: "Ethernet1", Field: semantic.OpticRxLowWarn, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},
	})

	// bgp-only-01: stale/disconnected BGP only, no interfaces/optics -> absent from by_device
	st.Apply([]semantic.Observation{
		{Device: "bgp-only-01", Domain: semantic.DomainBGP, NeighborKey: "10.0.0.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t1, Extra: &semantic.Scope{NetworkInstance: "default"}},
	})
	st.SetStream("bgp-only-01", semantic.DomainBGP, gnmi.StreamDisconnected, nil, t1)

	stub := stats{EngineStats{
		Updates:          12345,
		DecodeErrors:     6,
		Unmapped:         789,
		Prefiltered:      321,
		WebSocketClients: 2,
		ReconnectsByDevice: map[string]uint64{
			"junos-01": 4,
			"eos-01":   0,
		},
	}}

	// 1. Gather REST GET /api/v1/stats
	h := NewREST(st, "1.2.3", nil, nil, WithStats(stub))
	code, body := get(t, h, "/api/v1/stats")
	if code != http.StatusOK {
		t.Fatalf("GET /api/v1/stats status = %d: %s", code, body)
	}
	var restStats StatsDTO
	if err := json.Unmarshal([]byte(body), &restStats); err != nil {
		t.Fatalf("unmarshal StatsDTO: %v", err)
	}

	// 2. Gather Prometheus NewCollector and aggregate identically to netstatex-metrics.ts
	reg := prometheus.NewRegistry()
	reg.MustRegister(NewCollector(st, stub))
	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("prometheus Gather: %v", err)
	}
	prom := aggregatePromFamiliesLikeNet3d(mfs)

	if len(restStats.ByDevice) != 2 {
		t.Fatalf("len(by_device) = %d, want 2 (junos-01, eos-01)", len(restStats.ByDevice))
	}
	if !reflect.DeepEqual(restStats.ByDevice, prom.byDevice) {
		t.Fatalf("by_device parity mismatch:\nREST: %+v\nPROM: %+v", restStats.ByDevice, prom.byDevice)
	}
	if _, ok := restStats.ByDevice["bgp-only-01"]; ok {
		t.Errorf("bgp-only-01 unexpectedly present in by_device")
	}
	if restStats.Devices.Total != prom.devicesTotal || restStats.Devices.Live != prom.devicesConnected || restStats.Devices.Stale != prom.devicesStale {
		t.Errorf("devices parity mismatch: REST=%+v PROM=(total=%d live=%d stale=%d)", restStats.Devices, prom.devicesTotal, prom.devicesConnected, prom.devicesStale)
	}
	if restStats.Telemetry.UpdatesTotal != prom.updatesTotal ||
		restStats.Telemetry.DecodeErrorsTotal != prom.decodeErrorsTotal ||
		restStats.Telemetry.UnmappedTotal != prom.unmappedTotal ||
		restStats.Telemetry.PrefilteredTotal != prom.prefilteredTotal ||
		restStats.Telemetry.WebSocketClients != prom.wsClients ||
		restStats.Telemetry.ReconnectsTotal != prom.reconnectsTotal ||
		!reflect.DeepEqual(restStats.Telemetry.ReconnectsByDevice, prom.reconnectsByDevice) {
		t.Errorf("telemetry parity mismatch:\nREST=%+v\nPROM=%+v", restStats.Telemetry, prom)
	}
}

type net3dPromAggregate struct {
	devicesTotal       int
	devicesConnected   int
	devicesStale       int
	updatesTotal       uint64
	decodeErrorsTotal  uint64
	unmappedTotal      uint64
	prefilteredTotal   uint64
	wsClients          int
	reconnectsTotal    uint64
	reconnectsByDevice map[string]uint64
	byDevice           map[string]DeviceRollupDTO
}

// aggregatePromFamiliesLikeNet3d mirrors net3d's parsePromMetricsStream
// aggregation rules (packages/server/src/netstatex-metrics.ts:308-429).
func aggregatePromFamiliesLikeNet3d[
	MF interface {
		GetName() string
		GetMetric() []M
	},
	M interface {
		GetLabel() []L
		GetGauge() G
		GetCounter() C
		GetUntyped() U
	},
	L interface {
		GetName() string
		GetValue() string
	},
	G interface {
		comparable
		GetValue() float64
	},
	C interface {
		comparable
		GetValue() float64
	},
	U interface {
		comparable
		GetValue() float64
	},
](mfs []MF) net3dPromAggregate {
	out := net3dPromAggregate{
		reconnectsByDevice: map[string]uint64{},
		byDevice:           map[string]DeviceRollupDTO{},
	}
	ensureDev := func(dev string) DeviceRollupDTO {
		return out.byDevice[dev]
	}
	labelVal := func(ls []L, name string) string {
		for _, lp := range ls {
			if lp.GetName() == name {
				return lp.GetValue()
			}
		}
		return ""
	}
	scalar := func(m M) (float64, bool) {
		var zeroG G
		if g := m.GetGauge(); g != zeroG {
			return g.GetValue(), true
		}
		var zeroC C
		if c := m.GetCounter(); c != zeroC {
			return c.GetValue(), true
		}
		var zeroU U
		if u := m.GetUntyped(); u != zeroU {
			return u.GetValue(), true
		}
		return 0, false
	}

	for _, mf := range mfs {
		name := mf.GetName()
		for _, m := range mf.GetMetric() {
			val, ok := scalar(m)
			if !ok || math.IsNaN(val) || math.IsInf(val, 0) {
				continue
			}
			switch name {
			case "netstatex_devices_total":
				out.devicesTotal = int(val)
				continue
			case "netstatex_devices_connected":
				out.devicesConnected = int(val)
				continue
			case "netstatex_stale_devices":
				out.devicesStale = int(val)
				continue
			case "netstatex_telemetry_updates_total":
				out.updatesTotal += uint64(val)
				continue
			case "netstatex_telemetry_decode_errors_total":
				out.decodeErrorsTotal += uint64(val)
				continue
			case "netstatex_telemetry_unmapped_total":
				out.unmappedTotal += uint64(val)
				continue
			case "netstatex_telemetry_prefiltered_total":
				out.prefilteredTotal += uint64(val)
				continue
			case "netstatex_websocket_clients":
				out.wsClients = int(val)
				continue
			case "netstatex_gnmi_reconnects_total":
				out.reconnectsTotal += uint64(val)
				if dev := labelVal(m.GetLabel(), "device"); dev != "" && val > 0 {
					out.reconnectsByDevice[dev] += uint64(val)
				}
				continue
			}

			if !strings.HasPrefix(name, "network_interface_") && !strings.HasPrefix(name, "network_optic_") {
				continue
			}
			dev := labelVal(m.GetLabel(), "device")
			if dev == "" {
				continue
			}
			switch name {
			case "network_interface_oper_state":
				rec := ensureDev(dev)
				rec.IfTotal++
				if val == 1 {
					rec.IfOperUp++
				}
				out.byDevice[dev] = rec
			case "network_interface_telemetry_live":
				rec := ensureDev(dev)
				if val == 0 {
					rec.IfStale++
				}
				out.byDevice[dev] = rec
			case "network_interface_rx_bits_per_second":
				if val > 0 {
					rec := ensureDev(dev)
					rec.RxBps += val
					out.byDevice[dev] = rec
				}
			case "network_interface_tx_bits_per_second":
				if val > 0 {
					rec := ensureDev(dev)
					rec.TxBps += val
					out.byDevice[dev] = rec
				}
			case "network_interface_capacity_bits_per_second":
				if val > 0 {
					rec := ensureDev(dev)
					rec.CapacityBps += uint64(val)
					out.byDevice[dev] = rec
				}
			case "network_interface_rx_packets_per_second":
				if val > 0 {
					rec := ensureDev(dev)
					rec.RxPps += val
					out.byDevice[dev] = rec
				}
			case "network_interface_tx_packets_per_second":
				if val > 0 {
					rec := ensureDev(dev)
					rec.TxPps += val
					out.byDevice[dev] = rec
				}
			case "network_interface_lag_degraded":
				rec := ensureDev(dev)
				rec.LagTotal++
				if val >= 1 {
					rec.LagDegraded++
				}
				out.byDevice[dev] = rec
			case "network_interface_rx_fcs_errors_per_second":
				if val > 0 {
					rec := ensureDev(dev)
					rec.FCSActivePorts++
					out.byDevice[dev] = rec
				}
			case "network_interface_rx_errors_total", "network_interface_tx_errors_total":
				if val >= 0 {
					rec := ensureDev(dev)
					rec.ErrorSum += uint64(val)
					out.byDevice[dev] = rec
				}
			case "network_interface_rx_discards_total", "network_interface_tx_discards_total":
				if val >= 0 {
					rec := ensureDev(dev)
					rec.DiscardSum += uint64(val)
					out.byDevice[dev] = rec
				}
			case "network_optic_present":
				if val >= 1 {
					rec := ensureDev(dev)
					rec.OpticsPresent++
					out.byDevice[dev] = rec
				}
			case "network_optic_rx_los":
				if val >= 1 {
					rec := ensureDev(dev)
					rec.OpticsRxLOS++
					out.byDevice[dev] = rec
				}
			case "network_optic_tx_fault":
				if val >= 1 {
					rec := ensureDev(dev)
					rec.OpticsTxFault++
					out.byDevice[dev] = rec
				}
			case "network_optic_temperature_celsius":
				rec := ensureDev(dev)
				if rec.OpticsMaxTempC == nil {
					v := val
					rec.OpticsMaxTempC = &v
				} else if val > *rec.OpticsMaxTempC {
					*rec.OpticsMaxTempC = val
				}
				out.byDevice[dev] = rec
			case "network_optic_fec_uncorrectable_blocks_total":
				if val > 0 {
					rec := ensureDev(dev)
					rec.OpticsFECUncorrectablePorts++
					out.byDevice[dev] = rec
				}
			case "network_optic_rx_low_alarm", "network_optic_rx_high_alarm", "network_optic_tx_low_alarm", "network_optic_tx_high_alarm":
				if val >= 1 {
					rec := ensureDev(dev)
					rec.OpticsDOMAlarms++
					out.byDevice[dev] = rec
				}
			case "network_optic_rx_low_warn", "network_optic_rx_high_warn", "network_optic_tx_low_warn", "network_optic_tx_high_warn":
				if val >= 1 {
					rec := ensureDev(dev)
					rec.OpticsDOMWarnings++
					out.byDevice[dev] = rec
				}
			}
		}
	}
	return out
}

type stubProcessMetricsCollector struct {
	metrics []prometheus.Metric
}

func (c stubProcessMetricsCollector) Describe(chan<- *prometheus.Desc) {}
func (c stubProcessMetricsCollector) Collect(ch chan<- prometheus.Metric) {
	for _, m := range c.metrics {
		ch <- m
	}
}

func TestReadProcessStatsFrom_handlesFullEmptyAndEdgeValues(t *testing.T) {
	// Empty registry -> all pointers nil (non-Linux / no procfs simulation).
	empty := readProcessStatsFrom(prometheus.NewRegistry())
	if empty.StartTimeSeconds != nil || empty.RSSBytes != nil || empty.VirtualBytes != nil ||
		empty.CPUSecondsTotal != nil || empty.OpenFDs != nil || empty.MaxFDs != nil {
		t.Errorf("empty registry produced non-nil process stats: %+v", empty)
	}

	// Gather error with nil families -> zero ProcessStatsDTO (e.g. procfs unavailable).
	gatherType := reflect.TypeFor[prometheus.GathererFunc]()
	errGatherer := reflect.MakeFunc(gatherType, func([]reflect.Value) []reflect.Value {
		return []reflect.Value{
			reflect.Zero(gatherType.Out(0)),
			reflect.ValueOf(errors.New("procfs unavailable")),
		}
	}).Interface().(prometheus.GathererFunc)
	if gatherErr := readProcessStatsFrom(errGatherer); gatherErr != (ProcessStatsDTO{}) {
		t.Errorf("gather error produced non-zero process stats: %+v", gatherErr)
	}

	// Full 6-metric Linux-like registry.
	reg := prometheus.NewRegistry()
	desc := func(name string) *prometheus.Desc {
		return prometheus.NewDesc(name, "test", nil, nil)
	}
	reg.MustRegister(stubProcessMetricsCollector{metrics: []prometheus.Metric{
		prometheus.MustNewConstMetric(desc("process_start_time_seconds"), prometheus.GaugeValue, 1796751476.5),
		prometheus.MustNewConstMetric(desc("process_resident_memory_bytes"), prometheus.GaugeValue, 1500000000),
		prometheus.MustNewConstMetric(desc("process_virtual_memory_bytes"), prometheus.GaugeValue, 5453864960),
		prometheus.MustNewConstMetric(desc("process_cpu_seconds_total"), prometheus.CounterValue, 184887.91),
		prometheus.MustNewConstMetric(desc("process_open_fds"), prometheus.GaugeValue, 495),
		prometheus.MustNewConstMetric(desc("process_max_fds"), prometheus.GaugeValue, 1048576),
		prometheus.MustNewConstMetric(desc("process_network_receive_bytes_total"), prometheus.CounterValue, 999),
	}})
	full := readProcessStatsFrom(reg)
	if full.StartTimeSeconds == nil || *full.StartTimeSeconds != 1796751476.5 {
		t.Errorf("StartTimeSeconds = %v, want 1796751476.5", full.StartTimeSeconds)
	}
	if full.RSSBytes == nil || *full.RSSBytes != 1500000000 {
		t.Errorf("RSSBytes = %v, want 1500000000", full.RSSBytes)
	}
	if full.VirtualBytes == nil || *full.VirtualBytes != 5453864960 {
		t.Errorf("VirtualBytes = %v, want 5453864960", full.VirtualBytes)
	}
	if full.CPUSecondsTotal == nil || *full.CPUSecondsTotal != 184887.91 {
		t.Errorf("CPUSecondsTotal = %v, want 184887.91", full.CPUSecondsTotal)
	}
	if full.OpenFDs == nil || *full.OpenFDs != 495 {
		t.Errorf("OpenFDs = %v, want 495", full.OpenFDs)
	}
	if full.MaxFDs == nil || *full.MaxFDs != 1048576 {
		t.Errorf("MaxFDs = %v, want 1048576", full.MaxFDs)
	}

	// Edge values: NaN/negative/overflow/summary (non-scalar) safely yield nil/clamped.
	edgeReg := prometheus.NewRegistry()
	edgeReg.MustRegister(stubProcessMetricsCollector{metrics: []prometheus.Metric{
		prometheus.MustNewConstMetric(desc("process_start_time_seconds"), prometheus.GaugeValue, math.NaN()),
		prometheus.MustNewConstMetric(desc("process_resident_memory_bytes"), prometheus.GaugeValue, -1),
		prometheus.MustNewConstMetric(desc("process_max_fds"), prometheus.GaugeValue, math.Exp2(64)),
		prometheus.MustNewConstSummary(desc("process_open_fds"), 1, 2, nil),
	}})
	edge := readProcessStatsFrom(edgeReg)
	if edge.StartTimeSeconds != nil || edge.RSSBytes != nil || edge.OpenFDs != nil {
		t.Errorf("expected nil for NaN/negative/summary metrics, got %+v", edge)
	}
	if edge.MaxFDs == nil || *edge.MaxFDs != math.MaxUint64 {
		t.Errorf("MaxFDs overflow = %v, want math.MaxUint64", edge.MaxFDs)
	}

	// Ensure default collector registration matches collectors.NewProcessCollector without panic.
	_ = collectors.NewProcessCollector(collectors.ProcessCollectorOpts{})
}

func TestGCAvgPauseMs_handlesZeroAndPositiveGC(t *testing.T) {
	if got := gcAvgPauseMs(0, 0); got != nil {
		t.Errorf("gcAvgPauseMs(0, 0) = %v, want nil", *got)
	}
	got := gcAvgPauseMs(4, 2*time.Millisecond)
	if got == nil || *got != 0.5 {
		t.Errorf("gcAvgPauseMs(4, 2ms) = %v, want 0.5", got)
	}
}

func TestREST_Stats_reconnectsTotalMonotonicAcrossDeviceRemoval(t *testing.T) {
	st := fixtureStore()
	// Simulate a device that accumulated 8 reconnects before being removed on SIGHUP:
	// Engine.Reconnects stays 12 while remaining active devices only sum to 4.
	stub := stats{EngineStats{
		Reconnects: 12,
		ReconnectsByDevice: map[string]uint64{
			"lab-arista": 4,
			"leaf02":     0,
		},
	}}
	h := NewREST(st, "1.2.3", nil, nil, WithStats(stub))
	code, body := get(t, h, "/api/v1/stats")
	if code != http.StatusOK {
		t.Fatalf("status = %d body = %s", code, body)
	}
	var got StatsDTO
	if err := json.Unmarshal([]byte(body), &got); err != nil {
		t.Fatal(err)
	}
	if got.Telemetry.ReconnectsTotal != 12 {
		t.Fatalf("reconnects_total = %d, want 12 (monotonic across removed device)", got.Telemetry.ReconnectsTotal)
	}
	if !reflect.DeepEqual(got.Telemetry.ReconnectsByDevice, map[string]uint64{"lab-arista": 4}) {
		t.Fatalf("reconnects_by_device = %v, want {lab-arista:4}", got.Telemetry.ReconnectsByDevice)
	}
	if got.Runtime.HeapAllocBytes == 0 || got.Runtime.HeapInuseBytes < got.Runtime.HeapAllocBytes ||
		got.Runtime.HeapSysBytes < got.Runtime.HeapInuseBytes {
		t.Fatalf("runtime heap ordering invalid: %+v", got.Runtime)
	}
}

func TestStats_IncludesAllocLiveHeapAndByStream(t *testing.T) {
	st := fixtureStore()
	stub := stats{EngineStats{
		Updates:      15,
		Unmapped:     5,
		Prefiltered:  3,
		DecodeErrors: 1,
		ByStream: map[string]StreamStats{
			"interface": {Updates: 10, Unmapped: 4, Prefiltered: 3, DecodeErrors: 1},
			"bgp":       {Updates: 5, Unmapped: 1, Prefiltered: 0, DecodeErrors: 0},
		},
	}}

	h := NewREST(st, "1.2.3", nil, nil, WithStats(stub))
	code, body := get(t, h, "/api/v1/stats")
	if code != http.StatusOK {
		t.Fatalf("GET /api/v1/stats status = %d, body = %s", code, body)
	}

	var got StatsDTO
	if err := json.Unmarshal([]byte(body), &got); err != nil {
		t.Fatalf("unmarshal StatsDTO: %v\nbody=%s", err, body)
	}
	if got.Runtime.TotalAllocBytes == 0 {
		t.Fatalf("runtime.total_alloc_bytes = 0, want > 0")
	}

	// Confirm raw JSON includes heap_live_bytes and total_alloc_bytes even when heap_live_bytes may be 0 before GC.
	var raw map[string]any
	if err := json.Unmarshal([]byte(body), &raw); err != nil {
		t.Fatalf("unmarshal raw JSON: %v", err)
	}
	rtRaw, _ := raw["runtime"].(map[string]any)
	if _, ok := rtRaw["heap_live_bytes"]; !ok {
		t.Fatalf("runtime.heap_live_bytes missing from JSON: %v", rtRaw)
	}
	if _, ok := rtRaw["total_alloc_bytes"]; !ok {
		t.Fatalf("runtime.total_alloc_bytes missing from JSON: %v", rtRaw)
	}

	wantIface := StreamStatsDTO{UpdatesTotal: 10, UnmappedTotal: 4, PrefilteredTotal: 3, DecodeErrorsTotal: 1}
	if got.Telemetry.ByStream["interface"] != wantIface {
		t.Fatalf("by_stream[interface] = %+v, want %+v", got.Telemetry.ByStream["interface"], wantIface)
	}
	wantBGP := StreamStatsDTO{UpdatesTotal: 5, UnmappedTotal: 1, PrefilteredTotal: 0, DecodeErrorsTotal: 0}
	if got.Telemetry.ByStream["bgp"] != wantBGP {
		t.Fatalf("by_stream[bgp] = %+v, want %+v", got.Telemetry.ByStream["bgp"], wantBGP)
	}

	// Nil/empty ByStream omits by_stream key for backward compatibility.
	hEmpty := NewREST(st, "1.2.3", nil, nil)
	codeEmpty, bodyEmpty := get(t, hEmpty, "/api/v1/stats")
	if codeEmpty != http.StatusOK {
		t.Fatalf("empty stats status = %d", codeEmpty)
	}
	var rawEmpty map[string]any
	if err := json.Unmarshal([]byte(bodyEmpty), &rawEmpty); err != nil {
		t.Fatalf("unmarshal rawEmpty: %v", err)
	}
	telEmpty, _ := rawEmpty["telemetry"].(map[string]any)
	if _, exists := telEmpty["by_stream"]; exists {
		t.Fatalf("expected telemetry.by_stream omitted when empty, got %v", telEmpty["by_stream"])
	}
}
