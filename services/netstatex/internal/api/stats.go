package api

import (
	"math"
	"net/http"
	"runtime"
	"runtime/debug"
	"runtime/metrics"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

// StatsDTO is the lightweight v1 collector diagnostics, telemetry, and
// per-device rollup payload returned by GET /api/v1/stats.
type StatsDTO struct {
	Version       string                     `json:"version"`
	CollectedAt   time.Time                  `json:"collected_at"`
	Process       ProcessStatsDTO            `json:"process"`
	Runtime       RuntimeStatsDTO            `json:"runtime"`
	Telemetry     TelemetryStatsDTO          `json:"telemetry"`
	Devices       DeviceCountsDTO            `json:"devices"`
	EntityCounts  map[semantic.Domain]int    `json:"entity_counts"`
	TotalEntities int                        `json:"total_entities"`
	ByDevice      map[string]DeviceRollupDTO `json:"by_device"`
}

// ProcessStatsDTO carries OS-level process metrics from Prometheus ProcessCollector.
// Fields are nullable on platforms or environments without procfs/memory support.
type ProcessStatsDTO struct {
	StartTimeSeconds *float64 `json:"start_time_seconds"`
	RSSBytes         *uint64  `json:"rss_bytes"`
	VirtualBytes     *uint64  `json:"virtual_bytes"`
	CPUSecondsTotal  *float64 `json:"cpu_seconds_total"`
	OpenFDs          *uint64  `json:"open_fds"`
	MaxFDs           *uint64  `json:"max_fds"`
}

// RuntimeStatsDTO carries Go runtime heap, allocation, goroutine, OS thread, and GC metrics.
type RuntimeStatsDTO struct {
	HeapAllocBytes  uint64   `json:"heap_alloc_bytes"`
	HeapInuseBytes  uint64   `json:"heap_inuse_bytes"`
	HeapSysBytes    uint64   `json:"heap_sys_bytes"`
	HeapLiveBytes   uint64   `json:"heap_live_bytes"`
	TotalAllocBytes uint64   `json:"total_alloc_bytes"`
	Goroutines      int      `json:"goroutines"`
	Threads         int      `json:"threads"`
	GCCount         uint64   `json:"gc_count"`
	GCAvgPauseMs    *float64 `json:"gc_avg_pause_ms"`
}

// StreamStatsDTO carries per-domain ingest counters in TelemetryStatsDTO.
type StreamStatsDTO struct {
	UpdatesTotal      uint64 `json:"updates_total"`
	UnmappedTotal     uint64 `json:"unmapped_total"`
	PrefilteredTotal  uint64 `json:"prefiltered_total"`
	DecodeErrorsTotal uint64 `json:"decode_errors_total"`
}

// TelemetryStatsDTO carries NetStateX ingest and client counters.
type TelemetryStatsDTO struct {
	UpdatesTotal       uint64                    `json:"updates_total"`
	DecodeErrorsTotal  uint64                    `json:"decode_errors_total"`
	UnmappedTotal      uint64                    `json:"unmapped_total"`
	PrefilteredTotal   uint64                    `json:"prefiltered_total"`
	WebSocketClients   int                       `json:"websocket_clients"`
	ReconnectsTotal    uint64                    `json:"reconnects_total"`
	ReconnectsByDevice map[string]uint64         `json:"reconnects_by_device"`
	ByStream           map[string]StreamStatsDTO `json:"by_stream,omitempty"`
}

// DeviceCountsDTO summarizes monitored device telemetry states.
type DeviceCountsDTO struct {
	Total   int `json:"total"`
	Live    int `json:"live"`
	Stale   int `json:"stale"`
	Unknown int `json:"unknown"`
}

// DeviceRollupDTO is the per-device interface, LAG, error/discard, and optics
// rollup matching the aggregation semantics of Prometheus /metrics.
type DeviceRollupDTO struct {
	IfTotal                     int      `json:"if_total"`
	IfOperUp                    int      `json:"if_oper_up"`
	IfStale                     int      `json:"if_stale"`
	RxBps                       float64  `json:"rx_bps"`
	TxBps                       float64  `json:"tx_bps"`
	CapacityBps                 uint64   `json:"capacity_bps"`
	RxPps                       float64  `json:"rx_pps"`
	TxPps                       float64  `json:"tx_pps"`
	LagTotal                    int      `json:"lag_total"`
	LagDegraded                 int      `json:"lag_degraded"`
	FCSActivePorts              int      `json:"fcs_active_ports"`
	ErrorSum                    uint64   `json:"error_sum"`
	DiscardSum                  uint64   `json:"discard_sum"`
	OpticsPresent               int      `json:"optics_present"`
	OpticsRxLOS                 int      `json:"optics_rx_los"`
	OpticsTxFault               int      `json:"optics_tx_fault"`
	OpticsDOMAlarms             int      `json:"optics_dom_alarms"`
	OpticsDOMWarnings           int      `json:"optics_dom_warnings"`
	OpticsMaxTempC              *float64 `json:"optics_max_temp_c"`
	OpticsFECUncorrectablePorts int      `json:"optics_fec_uncorrectable_ports"`
}

// Dedicated registry holding only ProcessCollector so /api/v1/stats reads OS
// process metrics without triggering Prometheus network metric collection.
var processRegistry = func() *prometheus.Registry {
	reg := prometheus.NewRegistry()
	_ = reg.Register(collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	return reg
}()

func (r *rest) stats(w http.ResponseWriter, _ *http.Request) {
	h := r.store.Health()
	rollup := r.store.StatsRollup()

	byDevice := make(map[string]DeviceRollupDTO, len(rollup.ByDevice))
	for dev, dr := range rollup.ByDevice {
		byDevice[dev] = deviceRollupDTO(dr)
	}
	entityCounts := rollup.EntityCounts
	if entityCounts == nil {
		entityCounts = map[semantic.Domain]int{}
	}

	writeJSON(w, http.StatusOK, StatsDTO{
		Version:     r.version,
		CollectedAt: time.Now().UTC(),
		Process:     readProcessStats(),
		Runtime:     readRuntimeStats(),
		Telemetry:   readTelemetryStats(r.statsSource),
		Devices: DeviceCountsDTO{
			Total:   h.Total,
			Live:    h.Live,
			Stale:   h.Stale,
			Unknown: h.Unknown,
		},
		EntityCounts:  entityCounts,
		TotalEntities: rollup.TotalEntities,
		ByDevice:      byDevice,
	})
}

func deviceRollupDTO(r state.DeviceStatsRollup) DeviceRollupDTO {
	return DeviceRollupDTO{
		IfTotal:                     r.IfTotal,
		IfOperUp:                    r.IfOperUp,
		IfStale:                     r.IfStale,
		RxBps:                       r.RxBps,
		TxBps:                       r.TxBps,
		CapacityBps:                 r.CapacityBps,
		RxPps:                       r.RxPps,
		TxPps:                       r.TxPps,
		LagTotal:                    r.LagTotal,
		LagDegraded:                 r.LagDegraded,
		FCSActivePorts:              r.FCSActivePorts,
		ErrorSum:                    r.ErrorSum,
		DiscardSum:                  r.DiscardSum,
		OpticsPresent:               r.OpticsPresent,
		OpticsRxLOS:                 r.OpticsRxLOS,
		OpticsTxFault:               r.OpticsTxFault,
		OpticsDOMAlarms:             r.OpticsDOMAlarms,
		OpticsDOMWarnings:           r.OpticsDOMWarnings,
		OpticsMaxTempC:              r.OpticsMaxTempC,
		OpticsFECUncorrectablePorts: r.OpticsFECUncorrectable,
	}
}

func readTelemetryStats(src StatsSource) TelemetryStatsDTO {
	out := TelemetryStatsDTO{
		ReconnectsByDevice: map[string]uint64{},
	}
	if src == nil {
		return out
	}
	s := src.EngineStats()
	out.UpdatesTotal = s.Updates
	out.DecodeErrorsTotal = s.DecodeErrors
	out.UnmappedTotal = s.Unmapped
	out.PrefilteredTotal = s.Prefiltered
	out.WebSocketClients = s.WebSocketClients
	var sum uint64
	for dev, n := range s.ReconnectsByDevice {
		if n > 0 {
			out.ReconnectsByDevice[dev] = n
			sum += n
		}
	}
	if s.Reconnects > sum {
		out.ReconnectsTotal = s.Reconnects
	} else {
		out.ReconnectsTotal = sum
	}
	if len(s.ByStream) > 0 {
		out.ByStream = make(map[string]StreamStatsDTO, len(s.ByStream))
		for name, ss := range s.ByStream {
			out.ByStream[name] = StreamStatsDTO{
				UpdatesTotal:      ss.Updates,
				UnmappedTotal:     ss.Unmapped,
				PrefilteredTotal:  ss.Prefiltered,
				DecodeErrorsTotal: ss.DecodeErrors,
			}
		}
	}
	return out
}

func readRuntimeStats() RuntimeStatsDTO {
	samples := []metrics.Sample{
		{Name: "/memory/classes/heap/objects:bytes"},
		{Name: "/memory/classes/heap/unused:bytes"},
		{Name: "/memory/classes/heap/free:bytes"},
		{Name: "/memory/classes/heap/released:bytes"},
		{Name: "/gc/heap/live:bytes"},
		{Name: "/gc/heap/allocs:bytes"},
	}
	metrics.Read(samples)
	var heapObjects, heapUnused, heapFree, heapReleased, heapLive, totalAlloc uint64
	if samples[0].Value.Kind() == metrics.KindUint64 {
		heapObjects = samples[0].Value.Uint64()
	}
	if samples[1].Value.Kind() == metrics.KindUint64 {
		heapUnused = samples[1].Value.Uint64()
	}
	if samples[2].Value.Kind() == metrics.KindUint64 {
		heapFree = samples[2].Value.Uint64()
	}
	if samples[3].Value.Kind() == metrics.KindUint64 {
		heapReleased = samples[3].Value.Uint64()
	}
	if samples[4].Value.Kind() == metrics.KindUint64 {
		heapLive = samples[4].Value.Uint64()
	}
	if samples[5].Value.Kind() == metrics.KindUint64 {
		totalAlloc = samples[5].Value.Uint64()
	}
	heapInuse := heapObjects + heapUnused
	heapSys := heapInuse + heapFree + heapReleased

	threads, _ := runtime.ThreadCreateProfile(nil)
	var gc debug.GCStats
	debug.ReadGCStats(&gc)

	var gcCount uint64
	if gc.NumGC > 0 {
		gcCount = uint64(gc.NumGC)
	}
	return RuntimeStatsDTO{
		HeapAllocBytes:  heapObjects,
		HeapInuseBytes:  heapInuse,
		HeapSysBytes:    heapSys,
		HeapLiveBytes:   heapLive,
		TotalAllocBytes: totalAlloc,
		Goroutines:      runtime.NumGoroutine(),
		Threads:         threads,
		GCCount:         gcCount,
		GCAvgPauseMs:    gcAvgPauseMs(gc.NumGC, gc.PauseTotal),
	}
}

func gcAvgPauseMs(numGC int64, pauseTotal time.Duration) *float64 {
	if numGC <= 0 {
		return nil
	}
	avg := (pauseTotal.Seconds() / float64(numGC)) * 1000
	if math.IsNaN(avg) || math.IsInf(avg, 0) {
		return nil
	}
	return &avg
}

func readProcessStats() ProcessStatsDTO {
	return readProcessStatsFrom(processRegistry)
}

func readProcessStatsFrom(g prometheus.Gatherer) ProcessStatsDTO {
	mfs, _ := g.Gather()
	return processStatsFromFamilies(mfs)
}

// Generic over MetricFamily so stats.go reads Gather() results without adding
// prometheus/client_model as a direct dependency in go.mod.
func processStatsFromFamilies[
	MF interface {
		GetName() string
		GetMetric() []M
	},
	M interface {
		GetGauge() G
		GetCounter() C
		GetUntyped() U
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
](mfs []MF) ProcessStatsDTO {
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

	var out ProcessStatsDTO
	for _, mf := range mfs {
		ms := mf.GetMetric()
		if len(ms) == 0 {
			continue
		}
		val, ok := scalar(ms[0])
		if !ok {
			continue
		}
		switch mf.GetName() {
		case "process_start_time_seconds":
			out.StartTimeSeconds = finiteFloatPtr(val)
		case "process_resident_memory_bytes":
			out.RSSBytes = finiteUintPtr(val)
		case "process_virtual_memory_bytes":
			out.VirtualBytes = finiteUintPtr(val)
		case "process_cpu_seconds_total":
			out.CPUSecondsTotal = finiteFloatPtr(val)
		case "process_open_fds":
			out.OpenFDs = finiteUintPtr(val)
		case "process_max_fds":
			out.MaxFDs = finiteUintPtr(val)
		}
	}
	return out
}

func finiteFloatPtr(v float64) *float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	return &v
}

func finiteUintPtr(v float64) *uint64 {
	if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
		return nil
	}
	if v >= 0x1p64 {
		u := uint64(math.MaxUint64)
		return &u
	}
	u := uint64(v)
	return &u
}
