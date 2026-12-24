package state

import (
	"math"
	"sync"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func newPipelineTestStore(sink Sink, devs ...Device) *Store {
	st := New(Options{
		StaleAfter:        5 * time.Second,
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
	}, sink)
	for _, d := range devs {
		if d.Domains == nil {
			d.Domains = []semantic.Domain{semantic.DomainPipeline}
		}
		st.AddDevice(d)
	}
	return st
}

func pipeUintObs(dev, comp, key string, f semantic.Field, v uint64, devTS, recvTS time.Time) semantic.Observation {
	return semantic.Observation{
		Domain:      semantic.DomainPipeline,
		Device:      dev,
		Interface:   comp,
		NeighborKey: key,
		Field:       f,
		Uint:        v,
		DeviceTS:    devTS,
		RecvTS:      recvTS,
	}
}

func TestPipelineStore_dropErrorRatesAndResourceUtil(t *testing.T) {
	var events []Event
	st := newPipelineTestStore(SinkFunc(func(e Event) { events = append(events, e) }), Device{Name: "r1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(30 * time.Second)

	st.SetStream("r1", semantic.DomainPipeline, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		pipeUintObs("r1", "IC1", "no_route", semantic.PipelineDropCounter, 100, t0, t0),
		pipeUintObs("r1", "IC0", "acl_drop", semantic.PipelineDropCounter, 50, t0, t0),
		pipeUintObs("r1", "IC0", "parity_error", semantic.PipelineErrorCounter, 0, t0, t0),
		pipeUintObs("r1", "IC0", "cp_dropped_pkts", semantic.PipelineControlPlaneCounter, 10, t0, t0),
		pipeUintObs("r1", "IC0", "fabric_drop", semantic.PipelineFabricCounter, 0, t0, t0),
		pipeUintObs("r1", "IC0", "ipv4_lpm", semantic.PipelineResourceUsed, 7500, t0, t0),
		pipeUintObs("r1", "IC0", "ipv4_lpm", semantic.PipelineResourceMax, 10000, t0, t0),
		pipeUintObs("r1", "IC0", "zero_max", semantic.PipelineResourceUsed, 10, t0, t0),
		pipeUintObs("r1", "IC0", "zero_max", semantic.PipelineResourceMax, 0, t0, t0),
	})
	st.SetStream("r1", semantic.DomainPipeline, gnmi.StreamSynced, nil, t0.Add(time.Second))
	st.Apply([]semantic.Observation{
		pipeUintObs("r1", "IC1", "no_route", semantic.PipelineDropCounter, 400, t1, t1),     // +300/30s = 10/s
		pipeUintObs("r1", "IC0", "acl_drop", semantic.PipelineDropCounter, 200, t1, t1),     // +150/30s = 5/s
		pipeUintObs("r1", "IC0", "parity_error", semantic.PipelineErrorCounter, 30, t1, t1), // +30/30s = 1/s
		pipeUintObs("r1", "IC0", "cp_dropped_pkts", semantic.PipelineControlPlaneCounter, 70, t1, t1),
		pipeUintObs("r1", "IC0", "fabric_drop", semantic.PipelineFabricCounter, 60, t1, t1),
		pipeUintObs("r1", "IC1", "tcam_acl", semantic.PipelineResourceUsed, 850, t1, t1),
		pipeUintObs("r1", "IC1", "tcam_acl", semantic.PipelineResourceMax, 1000, t1, t1),
	})

	snap, ok := st.Pipeline("r1")
	if !ok {
		t.Fatal("Pipeline(r1) = false, want true")
	}
	if snap.TelemetryState != Live {
		t.Fatalf("TelemetryState = %s, want LIVE", snap.TelemetryState)
	}
	if len(snap.Components) != 2 || snap.Components[0].Component != "IC0" || snap.Components[1].Component != "IC1" {
		t.Fatalf("unexpected component sort order: %+v", snap.Components)
	}
	if snap.TotalDropRate == nil || math.Abs(*snap.TotalDropRate-15.0) > 1e-6 {
		t.Errorf("TotalDropRate = %v, want 15.0", snap.TotalDropRate)
	}
	if snap.TotalErrorRate == nil || math.Abs(*snap.TotalErrorRate-1.0) > 1e-6 {
		t.Errorf("TotalErrorRate = %v, want 1.0", snap.TotalErrorRate)
	}
	if snap.MaxResourceUtilizationPct == nil || math.Abs(*snap.MaxResourceUtilizationPct-85.0) > 1e-6 {
		t.Errorf("MaxResourceUtilizationPct = %v, want 85.0", snap.MaxResourceUtilizationPct)
	}
	// Verify IC0 resources: ipv4_lpm = 75%, zero_max has nil UtilizationPct (guarded against div-by-zero).
	ic0 := snap.Components[0]
	if len(ic0.Resources) != 2 || ic0.Resources[0].Resource != "ipv4_lpm" || ic0.Resources[1].Resource != "zero_max" {
		t.Fatalf("IC0 resources = %+v", ic0.Resources)
	}
	if ic0.Resources[0].UtilizationPct == nil || math.Abs(*ic0.Resources[0].UtilizationPct-75.0) > 1e-6 {
		t.Errorf("ipv4_lpm UtilizationPct = %v, want 75.0", ic0.Resources[0].UtilizationPct)
	}
	if ic0.Resources[1].UtilizationPct != nil {
		t.Errorf("zero_max UtilizationPct = %v, want nil", *ic0.Resources[1].UtilizationPct)
	}

	all := st.AllPipeline()
	if len(all) != 1 || all[0].Device != "r1" {
		t.Fatalf("AllPipeline() = %+v, want [r1]", all)
	}
	var pipeEvs int
	for _, ev := range events {
		if ev.Kind == PipelineUpdate && ev.Pipeline != nil {
			pipeEvs++
		}
	}
	if pipeEvs < 2 {
		t.Fatalf("PipelineUpdate events = %d, want >= 2", pipeEvs)
	}
}

func TestPipelineStore_counterResetAndStaleNullsRates(t *testing.T) {
	st := newPipelineTestStore(nil, Device{Name: "r1", Platform: "juniper-junos"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(30 * time.Second)
	t2 := t1.Add(30 * time.Second)

	st.SetStream("r1", semantic.DomainPipeline, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{pipeUintObs("r1", "FPC0:NPU0", "no_route", semantic.PipelineDropCounter, 100, t0, t0)})
	st.Apply([]semantic.Observation{pipeUintObs("r1", "FPC0:NPU0", "no_route", semantic.PipelineDropCounter, 250, t1, t1)})
	snap, _ := st.Pipeline("r1")
	if snap.TotalDropRate == nil || math.Abs(*snap.TotalDropRate-5.0) > 1e-6 {
		t.Fatalf("TotalDropRate = %v, want 5.0", snap.TotalDropRate)
	}

	// Counter reset -> nil rate, new baseline.
	st.Apply([]semantic.Observation{pipeUintObs("r1", "FPC0:NPU0", "no_route", semantic.PipelineDropCounter, 10, t2, t2)})
	snap, _ = st.Pipeline("r1")
	if snap.TotalDropRate != nil || snap.Components[0].Drops[0].RatePerSec != nil {
		t.Fatalf("after reset rate must be nil: %+v", snap)
	}
	if snap.Components[0].Drops[0].Count == nil || *snap.Components[0].Drops[0].Count != 10 {
		t.Fatalf("after reset Count = %v, want 10", snap.Components[0].Drops[0].Count)
	}

	// Build a rate again, then disconnect -> STALE nulls rate while retaining cumulative count.
	t3 := t2.Add(30 * time.Second)
	st.Apply([]semantic.Observation{pipeUintObs("r1", "FPC0:NPU0", "no_route", semantic.PipelineDropCounter, 70, t3, t3)})
	snap, _ = st.Pipeline("r1")
	if snap.TotalDropRate == nil || math.Abs(*snap.TotalDropRate-2.0) > 1e-6 {
		t.Fatalf("TotalDropRate = %v, want 2.0", snap.TotalDropRate)
	}

	st.SetStream("r1", semantic.DomainPipeline, gnmi.StreamDisconnected, nil, t3.Add(5*time.Second))
	snap, _ = st.Pipeline("r1")
	if snap.TelemetryState != Stale || snap.TotalDropRate != nil || snap.Components[0].Drops[0].RatePerSec != nil {
		t.Fatalf("after disconnect must be STALE with nil rates: %+v", snap)
	}
	if snap.Components[0].Drops[0].Count == nil || *snap.Components[0].Drops[0].Count != 70 {
		t.Fatalf("after disconnect cumulative count lost: %+v", snap.Components[0].Drops[0])
	}
}

func TestPipelineStore_emptySyncedAndZeroSuppressedStayLiveOnTick(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "eos428", Platform: "arista-eos", PerInterfaceStaleness: true, Domains: []semantic.Domain{semantic.DomainPipeline}})
	st.AddDevice(Device{Name: "mx-quiet", Platform: "juniper-junos", PerInterfaceStaleness: false, Domains: []semantic.Domain{semantic.DomainPipeline}})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

	// EOS 4.28 with empty /integrated-circuit container: connected + synced with zero observations.
	st.SetStream("eos428", semantic.DomainPipeline, gnmi.StreamConnected, nil, t0)
	st.SetStream("eos428", semantic.DomainPipeline, gnmi.StreamSynced, nil, t0.Add(time.Second))

	// Junos MX with initial sample then zero-suppressed silence.
	st.SetStream("mx-quiet", semantic.DomainPipeline, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{pipeUintObs("mx-quiet", "FPC0:NPU0", "no_route", semantic.PipelineDropCounter, 0, t0, t0)})
	st.SetStream("mx-quiet", semantic.DomainPipeline, gnmi.StreamSynced, nil, t0.Add(time.Second))

	st.Tick(t0.Add(5 * time.Minute))

	eosSnap, ok := st.Pipeline("eos428")
	if !ok || eosSnap.TelemetryState != Live {
		t.Fatalf("eos428 after Tick: ok=%v state=%s, want LIVE", ok, eosSnap.TelemetryState)
	}
	mxSnap, ok := st.Pipeline("mx-quiet")
	if !ok || mxSnap.TelemetryState != Live {
		t.Fatalf("mx-quiet after Tick: ok=%v state=%s, want LIVE", ok, mxSnap.TelemetryState)
	}
}

func TestPipelineStore_disabledDomainStaysNil(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "acx1", Domains: []semantic.Domain{semantic.DomainInterface}})
	dev := st.getDevice("acx1")
	if dev.stores[semantic.DomainPipeline] != nil {
		t.Fatal("disabled DomainPipeline allocated a store; want nil")
	}
	if _, ok := st.Pipeline("acx1"); ok {
		t.Fatal("Store.Pipeline(acx1) = true when disabled; want false")
	}
	if len(st.AllPipeline()) != 0 {
		t.Fatal("Store.AllPipeline() non-empty when disabled")
	}
}

func TestPipelineStore_concurrentAccess(t *testing.T) {
	st := newPipelineTestStore(nil, Device{Name: "r1", Platform: "arista-eos"})
	base := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			ts := base.Add(time.Duration(i*30) * time.Second)
			st.Apply([]semantic.Observation{
				pipeUintObs("r1", "IC0", "no_route", semantic.PipelineDropCounter, uint64(i*10), ts, ts),
				pipeUintObs("r1", "IC0", "ipv4_lpm", semantic.PipelineResourceUsed, uint64(100+i), ts, ts),
				pipeUintObs("r1", "IC0", "ipv4_lpm", semantic.PipelineResourceMax, 1000, ts, ts),
			})
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			if snap, ok := st.Pipeline("r1"); ok && len(snap.Components) > 0 && len(snap.Components[0].Drops) > 0 && snap.Components[0].Drops[0].Count != nil {
				*snap.Components[0].Drops[0].Count = 888888
			}
			_ = st.AllPipeline()
		}
	}()
	wg.Wait()

	snap, ok := st.Pipeline("r1")
	if !ok || len(snap.Components) != 1 || *snap.Components[0].Drops[0].Count != 590 {
		t.Fatalf("final snapshot corrupted: %+v", snap)
	}
}

func TestPipelineStore_totalDropRateNoDoubleCountAndReconnectTickSafety(t *testing.T) {
	st := newPipelineTestStore(nil, Device{Name: "r1", Platform: "arista-eos", PerInterfaceStaleness: true})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(30 * time.Second)

	st.SetStream("r1", semantic.DomainPipeline, gnmi.StreamConnected, nil, t0)
	// IC0 has both detail ("no_route") and aggregate ("lookup_aggregate") -> TotalDropRate must NOT double-count.
	// IC1 has ONLY aggregate ("lookup_aggregate") -> keep aggregate when no detail exists on that component.
	st.Apply([]semantic.Observation{
		pipeUintObs("r1", "IC0", "no_route", semantic.PipelineDropCounter, 100, t0, t0),
		pipeUintObs("r1", "IC0", "lookup_aggregate", semantic.PipelineDropCounter, 100, t0, t0),
		pipeUintObs("r1", "IC1", "lookup_aggregate", semantic.PipelineDropCounter, 50, t0, t0),
	})
	st.Apply([]semantic.Observation{
		pipeUintObs("r1", "IC0", "no_route", semantic.PipelineDropCounter, 250, t1, t1),         // +150/30s = 5/s
		pipeUintObs("r1", "IC0", "lookup_aggregate", semantic.PipelineDropCounter, 250, t1, t1), // aggregate of IC0
		pipeUintObs("r1", "IC1", "lookup_aggregate", semantic.PipelineDropCounter, 110, t1, t1), // +60/30s = 2/s
	})

	snap, ok := st.Pipeline("r1")
	if !ok || snap.TotalDropRate == nil || math.Abs(*snap.TotalDropRate-7.0) > 1e-6 {
		t.Fatalf("TotalDropRate = %v, want 7.0 (5 detail on IC0 + 2 aggregate-only on IC1)", snap.TotalDropRate)
	}

	// Post-outage reconnect: disconnect then reconnect 5m later; Tick 10s later must stay LIVE.
	st.SetStream("r1", semantic.DomainPipeline, gnmi.StreamDisconnected, nil, t1.Add(5*time.Second))
	reconn := t1.Add(5 * time.Minute)
	st.SetStream("r1", semantic.DomainPipeline, gnmi.StreamConnected, nil, reconn)
	st.SetStream("r1", semantic.DomainPipeline, gnmi.StreamSynced, nil, reconn.Add(time.Second))
	st.Tick(reconn.Add(10 * time.Second))
	snap, _ = st.Pipeline("r1")
	if snap.TelemetryState != Live {
		t.Fatalf("post-outage reconnect after 10s Tick: state=%s, want LIVE", snap.TelemetryState)
	}
}

func TestPipelineStore_domainSnapshotSink_onlyEmitsOnErrorChanges(t *testing.T) {
	sink := &domainFilteredSink{wantsFull: false}
	st := newPipelineTestStore(sink, Device{Name: "r1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(30 * time.Second)
	t2 := t1.Add(30 * time.Second)

	countPipe := func() int {
		var n int
		for _, ev := range sink.events {
			if ev.Kind == PipelineUpdate {
				n++
			}
		}
		return n
	}

	st.SetStream("r1", semantic.DomainPipeline, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		pipeUintObs("r1", "IC0", "no_route", semantic.PipelineDropCounter, 10, t0, t0),
		pipeUintObs("r1", "IC0", "parity_error", semantic.PipelineErrorCounter, 0, t0, t0),
	})
	if got := countPipe(); got != 0 {
		t.Fatalf("pre-sync PipelineUpdate events = %d, want 0", got)
	}
	st.SetStream("r1", semantic.DomainPipeline, gnmi.StreamSynced, nil, t0.Add(time.Second))
	if got := countPipe(); got != 1 {
		t.Fatalf("post-sync PipelineUpdate events = %d, want 1", got)
	}

	// Drop/resource updates and unchanged error refresh must emit 0 events.
	st.Apply([]semantic.Observation{
		pipeUintObs("r1", "IC0", "no_route", semantic.PipelineDropCounter, 250, t1, t1),
		pipeUintObs("r1", "IC0", "ipv4_lpm", semantic.PipelineResourceUsed, 500, t1, t1),
		pipeUintObs("r1", "IC0", "parity_error", semantic.PipelineErrorCounter, 0, t1, t1),
	})
	if got := countPipe(); got != 1 {
		t.Fatalf("after non-error updates PipelineUpdate events = %d, want still 1", got)
	}

	// Incrementing hardware error emits immediately.
	st.Apply([]semantic.Observation{
		pipeUintObs("r1", "IC0", "parity_error", semantic.PipelineErrorCounter, 3, t2, t2),
	})
	if got := countPipe(); got != 2 {
		t.Fatalf("after error increment PipelineUpdate events = %d, want 2", got)
	}
}
