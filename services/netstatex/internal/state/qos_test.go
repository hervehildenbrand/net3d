package state

import (
	"fmt"
	"math"
	"sync"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func newQoSTestStore(sink Sink, devs ...Device) *Store {
	st := New(Options{
		StaleAfter:        5 * time.Second,
		InterfaceInterval: time.Second,
		LLDPInterval:      30 * time.Second,
	}, sink)
	for _, d := range devs {
		if d.Domains == nil {
			d.Domains = []semantic.Domain{semantic.DomainQoS}
		}
		st.AddDevice(d)
	}
	return st
}

func qosObs(dev, iface, key string, f semantic.Field, v uint64, devTS, recvTS time.Time) semantic.Observation {
	return semantic.Observation{
		Domain:      semantic.DomainQoS,
		Device:      dev,
		Interface:   iface,
		NeighborKey: key,
		Field:       f,
		Uint:        v,
		DeviceTS:    devTS,
		RecvTS:      recvTS,
	}
}

func TestQoSStore_queueDropRates_andRollup(t *testing.T) {
	var events []Event
	st := newQoSTestStore(SinkFunc(func(e Event) { events = append(events, e) }), Device{Name: "r1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(30 * time.Second)

	st.SetStream("r1", semantic.DomainQoS, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		qosObs("r1", "Ethernet2", "0", semantic.QoSQueueTransmitPkts, 1000, t0, t0),
		qosObs("r1", "Ethernet2", "0", semantic.QoSQueueDroppedPkts, 10, t0, t0),
		qosObs("r1", "Ethernet2", "0", semantic.QoSQueueDroppedOctets, 1000, t0, t0),
		qosObs("r1", "Ethernet1", "1", semantic.QoSQueueDroppedPkts, 0, t0, t0),
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 100, t0, t0),
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedOctets, 10000, t0, t0),
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueWREDDroppedPkts, 20, t0, t0),
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueECNMarkedPkts, 50, t0, t0),
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueMaxLenBytes, 4096, t0, t0),
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueAvgLenBytes, 512, t0, t0),
	})
	st.SetStream("r1", semantic.DomainQoS, gnmi.StreamSynced, nil, t0.Add(time.Second))

	// First sample initializes baselines: rates must still be nil.
	snap0, ok := st.QoS("r1")
	if !ok {
		t.Fatal("QoS(r1) = false, want true")
	}
	if len(snap0.Queues) != 3 {
		t.Fatalf("len(Queues) = %d, want 3", len(snap0.Queues))
	}
	if snap0.TotalDroppedPps != nil {
		t.Fatalf("first sample TotalDroppedPps = %v, want nil", *snap0.TotalDroppedPps)
	}

	// Second sample 30s later.
	st.Apply([]semantic.Observation{
		qosObs("r1", "Ethernet2", "0", semantic.QoSQueueTransmitPkts, 4000, t1, t1),
		qosObs("r1", "Ethernet2", "0", semantic.QoSQueueDroppedPkts, 40, t1, t1),      // +30 pkts / 30s = 1 pps
		qosObs("r1", "Ethernet2", "0", semantic.QoSQueueDroppedOctets, 4000, t1, t1),  // +3000 B * 8 / 30s = 800 bps
		qosObs("r1", "Ethernet1", "1", semantic.QoSQueueDroppedPkts, 0, t1, t1),       // 0 pps
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 400, t1, t1),     // +300 pkts / 30s = 10 pps
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedOctets, 40000, t1, t1), // +30000 B * 8 / 30s = 8000 bps
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueWREDDroppedPkts, 80, t1, t1),  // +60 / 30s = 2 pps
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueECNMarkedPkts, 200, t1, t1),   // +150 / 30s = 5 pps
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueMaxLenBytes, 8192, t1, t1),
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueAvgLenBytes, 1024, t1, t1),
	})

	snap, ok := st.QoS("r1")
	if !ok {
		t.Fatal("QoS(r1) = false, want true")
	}
	if snap.TelemetryState != Live {
		t.Fatalf("TelemetryState = %s, want LIVE", snap.TelemetryState)
	}
	// Deterministic sort by (Interface, Queue): Ethernet1/0, Ethernet1/1, Ethernet2/0.
	if len(snap.Queues) != 3 ||
		snap.Queues[0].Interface != "Ethernet1" || snap.Queues[0].Queue != "0" ||
		snap.Queues[1].Interface != "Ethernet1" || snap.Queues[1].Queue != "1" ||
		snap.Queues[2].Interface != "Ethernet2" || snap.Queues[2].Queue != "0" {
		t.Fatalf("unexpected queue order: %+v", snap.Queues)
	}
	q0 := snap.Queues[0]
	if q0.DroppedPps == nil || math.Abs(*q0.DroppedPps-10.0) > 1e-6 {
		t.Errorf("Ethernet1/0 DroppedPps = %v, want 10", q0.DroppedPps)
	}
	if q0.DroppedBps == nil || math.Abs(*q0.DroppedBps-8000.0) > 1e-6 {
		t.Errorf("Ethernet1/0 DroppedBps = %v, want 8000", q0.DroppedBps)
	}
	if q0.WREDDroppedPps == nil || math.Abs(*q0.WREDDroppedPps-2.0) > 1e-6 {
		t.Errorf("Ethernet1/0 WREDDroppedPps = %v, want 2", q0.WREDDroppedPps)
	}
	if q0.ECNMarkedPps == nil || math.Abs(*q0.ECNMarkedPps-5.0) > 1e-6 {
		t.Errorf("Ethernet1/0 ECNMarkedPps = %v, want 5", q0.ECNMarkedPps)
	}
	if q0.MaxLenBytes == nil || *q0.MaxLenBytes != 8192 || q0.AvgLenBytes == nil || *q0.AvgLenBytes != 1024 {
		t.Errorf("Ethernet1/0 lengths = (%v, %v), want (8192, 1024)", q0.MaxLenBytes, q0.AvgLenBytes)
	}
	if snap.TotalDroppedPkts == nil || *snap.TotalDroppedPkts != 440 {
		t.Errorf("TotalDroppedPkts = %v, want 440", snap.TotalDroppedPkts)
	}
	if snap.TotalDroppedPps == nil || math.Abs(*snap.TotalDroppedPps-11.0) > 1e-6 {
		t.Errorf("TotalDroppedPps = %v, want 11", snap.TotalDroppedPps)
	}
	if snap.QueuesWithDrops != 2 || snap.InterfacesWithDrops != 2 {
		t.Errorf("QueuesWithDrops=%d InterfacesWithDrops=%d, want 2/2", snap.QueuesWithDrops, snap.InterfacesWithDrops)
	}

	// InterfaceQoS returns only the requested interface's queues.
	qs, pfc, ok := st.InterfaceQoS("r1", "Ethernet1")
	if !ok || len(qs) != 2 || len(pfc) != 0 {
		t.Fatalf("InterfaceQoS(r1, Ethernet1) = (%d queues, %d pfc, %v), want (2, 0, true)", len(qs), len(pfc), ok)
	}
	if _, _, ok := st.InterfaceQoS("r1", "Ethernet99"); ok {
		t.Fatal("InterfaceQoS for unknown interface returned true, want false")
	}

	// AllQoS returns r1.
	all := st.AllQoS()
	if len(all) != 1 || all[0].Device != "r1" {
		t.Fatalf("AllQoS() = %+v, want [r1]", all)
	}

	// Sink received QoSUpdate events.
	var qosEvs int
	for _, ev := range events {
		if ev.Kind == QoSUpdate && ev.QoS != nil {
			qosEvs++
		}
	}
	if qosEvs < 2 {
		t.Fatalf("QoSUpdate events = %d, want >= 2", qosEvs)
	}
}

func TestQoSStore_counterMaxGapAndReset(t *testing.T) {
	st := newQoSTestStore(nil, Device{
		Name:          "xr1",
		Platform:      "cisco-iosxr",
		CounterMaxGap: 120 * time.Second,
	})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(45 * time.Second)
	t2 := t1.Add(30 * time.Second)
	t3 := t2.Add(45 * time.Second)

	// Sample 1 at t0, sample 2 at t1 (+45s, within 120s CounterMaxGap): 90 drops / 45s = 2 pps.
	st.Apply([]semantic.Observation{qosObs("xr1", "TenGigE0/0/0/1", "VOICE", semantic.QoSQueueDroppedPkts, 100, t0, t0)})
	st.Apply([]semantic.Observation{qosObs("xr1", "TenGigE0/0/0/1", "VOICE", semantic.QoSQueueDroppedPkts, 190, t1, t1)})
	snap, _ := st.QoS("xr1")
	if snap.Queues[0].DroppedPps == nil || math.Abs(*snap.Queues[0].DroppedPps-2.0) > 1e-6 {
		t.Fatalf("45s refresh DroppedPps = %v, want 2.0", snap.Queues[0].DroppedPps)
	}

	// Cached duplicate with frozen DeviceTS t1 at recv t2: folded, previous rate (2.0) must stand (no false 0).
	st.Apply([]semantic.Observation{qosObs("xr1", "TenGigE0/0/0/1", "VOICE", semantic.QoSQueueDroppedPkts, 190, t1, t2)})
	snap, _ = st.QoS("xr1")
	if snap.Queues[0].DroppedPps == nil || math.Abs(*snap.Queues[0].DroppedPps-2.0) > 1e-6 {
		t.Fatalf("cached duplicate DroppedPps = %v, want preserved 2.0", snap.Queues[0].DroppedPps)
	}

	// Counter decrease/reset at t3: yields nil rate and sets new baseline.
	st.Apply([]semantic.Observation{qosObs("xr1", "TenGigE0/0/0/1", "VOICE", semantic.QoSQueueDroppedPkts, 10, t3, t3)})
	snap, _ = st.QoS("xr1")
	if snap.Queues[0].DroppedPps != nil {
		t.Fatalf("after counter reset DroppedPps = %v, want nil", *snap.Queues[0].DroppedPps)
	}
	if snap.Queues[0].DroppedPkts == nil || *snap.Queues[0].DroppedPkts != 10 {
		t.Fatalf("after counter reset DroppedPkts = %v, want 10", snap.Queues[0].DroppedPkts)
	}
}

func TestQoSStore_staleAndDisconnectNullsRates(t *testing.T) {
	var events []Event
	st := newQoSTestStore(SinkFunc(func(e Event) { events = append(events, e) }), Device{Name: "r1", Platform: "arista-eos", PerInterfaceStaleness: true})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(30 * time.Second)

	st.SetStream("r1", semantic.DomainQoS, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 100, t0, t0),
		qosObs("r1", "Ethernet1", "3", semantic.QoSPFCRxPausePkts, 50, t0, t0),
	})
	st.Apply([]semantic.Observation{
		qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 400, t1, t1),
		qosObs("r1", "Ethernet1", "3", semantic.QoSPFCRxPausePkts, 110, t1, t1),
	})

	snap, _ := st.QoS("r1")
	if snap.Queues[0].DroppedPps == nil || snap.PFC[0].RxPausePps == nil {
		t.Fatalf("expected non-nil rates before staleness: q=%+v pfc=%+v", snap.Queues[0], snap.PFC[0])
	}

	// Transition to STALE via Tick past 3*30s=90s silence.
	st.Tick(t1.Add(95 * time.Second))
	snap, _ = st.QoS("r1")
	if snap.TelemetryState != Stale {
		t.Fatalf("TelemetryState after Tick = %s, want STALE", snap.TelemetryState)
	}
	if snap.Queues[0].DroppedPps != nil || snap.PFC[0].RxPausePps != nil || snap.TotalDroppedPps != nil {
		t.Fatalf("rates must be nil when STALE: q=%v pfc=%v total=%v", snap.Queues[0].DroppedPps, snap.PFC[0].RxPausePps, snap.TotalDroppedPps)
	}
	// Cumulative totals retained.
	if snap.Queues[0].DroppedPkts == nil || *snap.Queues[0].DroppedPkts != 400 ||
		snap.PFC[0].RxPausePkts == nil || *snap.PFC[0].RxPausePkts != 110 {
		t.Fatalf("cumulative counters must be retained when STALE: q=%+v pfc=%+v", snap.Queues[0], snap.PFC[0])
	}

	// Revive with 2 fresh samples, then disconnect.
	t2 := t1.Add(120 * time.Second)
	t3 := t2.Add(30 * time.Second)
	st.Apply([]semantic.Observation{qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 450, t2, t2)})
	st.Apply([]semantic.Observation{qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 510, t3, t3)})
	snap, _ = st.QoS("r1")
	if snap.Queues[0].DroppedPps == nil || math.Abs(*snap.Queues[0].DroppedPps-2.0) > 1e-6 {
		t.Fatalf("revived DroppedPps = %v, want 2.0", snap.Queues[0].DroppedPps)
	}

	st.SetStream("r1", semantic.DomainQoS, gnmi.StreamDisconnected, nil, t3.Add(5*time.Second))
	snap, _ = st.QoS("r1")
	if snap.TelemetryState != Stale || snap.Queues[0].DroppedPps != nil {
		t.Fatalf("after disconnect: state=%s pps=%v, want STALE/nil", snap.TelemetryState, snap.Queues[0].DroppedPps)
	}
	if snap.Queues[0].DroppedPkts == nil || *snap.Queues[0].DroppedPkts != 510 {
		t.Fatalf("after disconnect DroppedPkts = %v, want 510", snap.Queues[0].DroppedPkts)
	}
	_ = events
}

func TestQoSStore_emptySyncedAndZeroSuppressedStayLiveOnTick(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "xr-empty", Platform: "cisco-iosxr", PerInterfaceStaleness: true, Domains: []semantic.Domain{semantic.DomainQoS}})
	st.AddDevice(Device{Name: "evo-quiet", Platform: "juniper-junos-evo", PerInterfaceStaleness: false, Domains: []semantic.Domain{semantic.DomainQoS}})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

	// IOS-XR with no egress QoS policy-maps: connected + synced with zero observations.
	st.SetStream("xr-empty", semantic.DomainQoS, gnmi.StreamConnected, nil, t0)
	st.SetStream("xr-empty", semantic.DomainQoS, gnmi.StreamSynced, nil, t0.Add(time.Second))

	// Junos EVO with initial sync sample then silence due to zero suppression.
	st.SetStream("evo-quiet", semantic.DomainQoS, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{qosObs("evo-quiet", "et-0/0/0", "0", semantic.QoSQueueDroppedPkts, 0, t0, t0)})
	st.SetStream("evo-quiet", semantic.DomainQoS, gnmi.StreamSynced, nil, t0.Add(time.Second))

	st.Tick(t0.Add(5 * time.Minute))

	xrSnap, ok := st.QoS("xr-empty")
	if !ok || xrSnap.TelemetryState != Live {
		t.Fatalf("xr-empty after Tick: ok=%v state=%s, want LIVE", ok, xrSnap.TelemetryState)
	}
	evoSnap, ok := st.QoS("evo-quiet")
	if !ok || evoSnap.TelemetryState != Live {
		t.Fatalf("evo-quiet after Tick: ok=%v state=%s, want LIVE", ok, evoSnap.TelemetryState)
	}
}

func TestQoSStore_pfcAndWatchdog(t *testing.T) {
	st := newQoSTestStore(nil, Device{Name: "ptx1", Platform: "juniper-junos-evo"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(30 * time.Second)

	st.Apply([]semantic.Observation{
		qosObs("ptx1", "et-0/0/0", "4", semantic.QoSPFCRxPausePkts, 100, t0, t0),
		qosObs("ptx1", "et-0/0/0", "4", semantic.QoSPFCTxPausePkts, 200, t0, t0),
		qosObs("ptx1", "et-0/0/0", "4", semantic.QoSPFCWatchdogDetected, 0, t0, t0),
		qosObs("ptx1", "et-0/0/0", "3", semantic.QoSPFCRxPausePkts, 0, t0, t0),
	})
	st.Apply([]semantic.Observation{
		qosObs("ptx1", "et-0/0/0", "4", semantic.QoSPFCRxPausePkts, 400, t1, t1),
		qosObs("ptx1", "et-0/0/0", "4", semantic.QoSPFCTxPausePkts, 800, t1, t1),
		qosObs("ptx1", "et-0/0/0", "4", semantic.QoSPFCWatchdogDetected, 2, t1, t1),
		qosObs("ptx1", "et-0/0/0", "4", semantic.QoSPFCWatchdogRestored, 1, t1, t1),
	})

	snap, ok := st.QoS("ptx1")
	if !ok || len(snap.PFC) != 2 {
		t.Fatalf("QoS PFC = (%+v, %v), want 2 entries", snap.PFC, ok)
	}
	if snap.PFC[0].Priority != "3" || snap.PFC[1].Priority != "4" {
		t.Fatalf("PFC sort order = [%s, %s], want [3, 4]", snap.PFC[0].Priority, snap.PFC[1].Priority)
	}
	p4 := snap.PFC[1]
	if p4.RxPausePps == nil || math.Abs(*p4.RxPausePps-10.0) > 1e-6 ||
		p4.TxPausePps == nil || math.Abs(*p4.TxPausePps-20.0) > 1e-6 {
		t.Fatalf("priority 4 pause rates = (%v, %v), want (10, 20)", p4.RxPausePps, p4.TxPausePps)
	}
	if p4.WatchdogDetected == nil || *p4.WatchdogDetected != 2 ||
		p4.WatchdogRestored == nil || *p4.WatchdogRestored != 1 {
		t.Fatalf("priority 4 watchdog = (%v, %v), want (2, 1)", p4.WatchdogDetected, p4.WatchdogRestored)
	}
}

func TestQoSStore_disabledDomainStaysNil(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{
		Name:    "acx1",
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainSystem},
	})
	dev := st.getDevice("acx1")
	if dev.stores[semantic.DomainQoS] != nil {
		t.Fatal("disabled DomainQoS allocated a store; want nil")
	}
	if _, ok := st.QoS("acx1"); ok {
		t.Fatal("Store.QoS(acx1) = true when DomainQoS disabled; want false")
	}
	if _, _, ok := st.InterfaceQoS("acx1", "et-0/0/0"); ok {
		t.Fatal("Store.InterfaceQoS(acx1, ...) = true when DomainQoS disabled; want false")
	}
	if len(st.AllQoS()) != 0 {
		t.Fatal("Store.AllQoS() non-empty when DomainQoS disabled")
	}
}

func TestQoSStore_concurrentReadsAndWrites(t *testing.T) {
	st := newQoSTestStore(nil, Device{Name: "r1", Platform: "arista-eos"})
	base := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			ts := base.Add(time.Duration(i*30) * time.Second)
			st.Apply([]semantic.Observation{
				qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, uint64(i*10), ts, ts),
				qosObs("r1", "Ethernet1", "3", semantic.QoSPFCRxPausePkts, uint64(i*5), ts, ts),
			})
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 60; i++ {
			if snap, ok := st.QoS("r1"); ok && len(snap.Queues) > 0 && snap.Queues[0].DroppedPkts != nil {
				// Mutate returned copy to verify deep-copy isolation.
				*snap.Queues[0].DroppedPkts = 999999
			}
			_ = st.AllQoS()
		}
	}()
	wg.Wait()

	snap, ok := st.QoS("r1")
	if !ok || len(snap.Queues) != 1 || snap.Queues[0].DroppedPkts == nil || *snap.Queues[0].DroppedPkts != 590 {
		t.Fatalf("final snapshot corrupted by reader mutation: %+v", snap)
	}
}

func TestQoSStore_epochZeroTimestampCollectorMaxGapReconnectAndLeafDelete(t *testing.T) {
	st := newQoSTestStore(nil, Device{
		Name:                  "r1",
		Platform:              "arista-eos",
		PerInterfaceStaleness: true,
		CounterMaxGap:         120 * time.Second,
	})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(30 * time.Second)
	epochZero := time.Unix(0, 0)

	// DeviceTS == time.Unix(0, 0) (missing gNMI timestamp 0) must fall back to RecvTS.
	st.SetStream("r1", semantic.DomainQoS, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 100, epochZero, t0)})
	st.Apply([]semantic.Observation{qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 190, epochZero, t1)})
	snap, _ := st.QoS("r1")
	if snap.Queues[0].DroppedPps == nil || math.Abs(*snap.Queues[0].DroppedPps-3.0) > 1e-6 {
		t.Fatalf("epoch-zero DeviceTS fallback DroppedPps = %v, want 3.0", snap.Queues[0].DroppedPps)
	}

	// Held baseline across a collector-time gap > maxGap (120s) must drop baseline (nil rate)
	// even when DeviceTS advances by only 30s.
	t2 := t1.Add(150 * time.Second)
	st.Apply([]semantic.Observation{qosObs("r1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 250, t1.Add(30*time.Second), t2)})
	snap, _ = st.QoS("r1")
	if snap.Queues[0].DroppedPps != nil {
		t.Fatalf("collector-time gap > maxGap DroppedPps = %v, want nil", *snap.Queues[0].DroppedPps)
	}

	// Post-outage reconnect: disconnect at t2+5s, reconnect+sync at t2+5m (lastRecv still t2),
	// Tick 10s after reconnect must stay LIVE (measured from max(lastRecv, connectedAt)).
	st.SetStream("r1", semantic.DomainQoS, gnmi.StreamDisconnected, nil, t2.Add(5*time.Second))
	reconn := t2.Add(5 * time.Minute)
	st.SetStream("r1", semantic.DomainQoS, gnmi.StreamConnected, nil, reconn)
	st.SetStream("r1", semantic.DomainQoS, gnmi.StreamSynced, nil, reconn.Add(time.Second))
	st.Tick(reconn.Add(10 * time.Second))
	snap, _ = st.QoS("r1")
	if snap.TelemetryState != Live {
		t.Fatalf("post-outage reconnect after 10s Tick: state=%s, want LIVE", snap.TelemetryState)
	}

	// Leaf delete of the last leaf on a queue/PFC must prune the empty record.
	st.Apply([]semantic.Observation{
		qosObs("r1", "Ethernet2", "0", semantic.QoSQueueDroppedPkts, 5, reconn, reconn),
		qosObs("r1", "Ethernet2", "3", semantic.QoSPFCRxPausePkts, 9, reconn, reconn),
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainQoS, Device: "r1", Interface: "Ethernet2", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Delete: true, RecvTS: reconn.Add(time.Second)},
		{Domain: semantic.DomainQoS, Device: "r1", Interface: "Ethernet2", NeighborKey: "3", Field: semantic.QoSPFCRxPausePkts, Delete: true, RecvTS: reconn.Add(time.Second)},
	})
	if _, _, ok := st.InterfaceQoS("r1", "Ethernet2"); ok {
		t.Fatal("InterfaceQoS(r1, Ethernet2) still present after last-leaf deletes; want pruned")
	}
}

type domainFilteredSink struct {
	wantsFull bool
	events    []Event
}

func (s *domainFilteredSink) Publish(ev Event) { s.events = append(s.events, ev) }
func (s *domainFilteredSink) WantsFullSnapshot(semantic.Domain) bool {
	return s.wantsFull
}

func TestQoSStore_domainSnapshotSink_skipsSnapshotsOnQueueTicksAndCoalescesInitialSync(t *testing.T) {
	sink := &domainFilteredSink{wantsFull: false}
	st := newQoSTestStore(sink, Device{Name: "eos1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)

	st.SetStream("eos1", semantic.DomainQoS, gnmi.StreamConnected, nil, t0)
	// Simulate 896 separate single-queue notifications (112 ports x 8 queues)
	// plus one PFC watchdog baseline and one idle PFC priority.
	for i := 0; i < 112; i++ {
		iface := fmt.Sprintf("Ethernet%d/1", i+1)
		for q := 0; q < 8; q++ {
			var drops uint64
			if i < 2 && q == 0 {
				drops = uint64(i + 1)
			}
			st.Apply([]semantic.Observation{
				qosObs("eos1", iface, fmt.Sprintf("%d", q), semantic.QoSQueueDroppedPkts, drops, t0, t0),
			})
		}
	}
	st.Apply([]semantic.Observation{
		qosObs("eos1", "Ethernet1/1", "3", semantic.QoSPFCWatchdogDetected, 0, t0, t0),
		qosObs("eos1", "Ethernet2/1", "4", semantic.QoSPFCRxPausePkts, 0, t0, t0),
	})
	// Still pre-sync: 0 QoSUpdate events emitted so far.
	countQoS := func() int {
		var n int
		for _, ev := range sink.events {
			if ev.Kind == QoSUpdate {
				n++
			}
		}
		return n
	}
	if got := countQoS(); got != 0 {
		t.Fatalf("pre-sync QoSUpdate events = %d, want 0", got)
	}
	// StreamSynced flushes a single coalesced snapshot for the PFC watchdog baseline.
	st.SetStream("eos1", semantic.DomainQoS, gnmi.StreamSynced, nil, t0.Add(time.Second))
	if got := countQoS(); got != 1 {
		t.Fatalf("post-sync QoSUpdate events = %d, want 1", got)
	}

	// Full 896-queue post-sync sweep with no PFC watchdog change must emit 0 QoSUpdate events.
	t1 := t0.Add(30 * time.Second)
	for i := 0; i < 112; i++ {
		iface := fmt.Sprintf("Ethernet%d/1", i+1)
		for q := 0; q < 8; q++ {
			var drops uint64
			if i < 2 && q == 0 {
				drops = uint64(i + 10)
			}
			st.Apply([]semantic.Observation{
				qosObs("eos1", iface, fmt.Sprintf("%d", q), semantic.QoSQueueDroppedPkts, drops, t1, t1),
			})
		}
	}
	if got := countQoS(); got != 1 {
		t.Fatalf("after 896-queue post-sync sweep, QoSUpdate events = %d, want still 1", got)
	}

	// PFC watchdog transition emits immediately even with wantsFull=false.
	st.Apply([]semantic.Observation{
		qosObs("eos1", "Ethernet1/1", "3", semantic.QoSPFCWatchdogDetected, 1, t1, t1),
	})
	if got := countQoS(); got != 2 {
		t.Fatalf("after PFC watchdog change, QoSUpdate events = %d, want 2", got)
	}

	// Filtered vs full snapshot invariants.
	filtered := st.AllQoSFiltered(true)
	if len(filtered) != 1 || filtered[0].QueuesTotal != 896 || filtered[0].QueuesWithDrops != 2 ||
		len(filtered[0].Queues) != 2 || len(filtered[0].PFC) != 1 {
		t.Fatalf("AllQoSFiltered(true) = %+v, want QueuesTotal=896 QueuesWithDrops=2 len(Queues)=2 len(PFC)=1", filtered)
	}
	full := st.AllQoSFiltered(false)
	if len(full) != 1 || full[0].QueuesTotal != 896 || len(full[0].Queues) != 896 || len(full[0].PFC) != 2 {
		t.Fatalf("AllQoSFiltered(false) = total:%d queues:%d pfc:%d, want 896/896/2",
			full[0].QueuesTotal, len(full[0].Queues), len(full[0].PFC))
	}

	// With wantsFull=true (WS subscriber), initial sync still coalesces into 1 event
	// and post-sync queue updates emit immediately.
	wsSink := &domainFilteredSink{wantsFull: true}
	stWS := newQoSTestStore(wsSink, Device{Name: "eos2", Platform: "arista-eos"})
	stWS.SetStream("eos2", semantic.DomainQoS, gnmi.StreamConnected, nil, t0)
	for q := 0; q < 16; q++ {
		stWS.Apply([]semantic.Observation{
			qosObs("eos2", "Ethernet1", fmt.Sprintf("%d", q), semantic.QoSQueueDroppedPkts, 0, t0, t0),
		})
	}
	var preSync int
	for _, ev := range wsSink.events {
		if ev.Kind == QoSUpdate {
			preSync++
		}
	}
	if preSync != 0 {
		t.Fatalf("wsSink pre-sync QoSUpdate events = %d, want 0", preSync)
	}
	stWS.SetStream("eos2", semantic.DomainQoS, gnmi.StreamSynced, nil, t0.Add(time.Second))
	stWS.Apply([]semantic.Observation{
		qosObs("eos2", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 5, t1, t1),
	})
	var wsEvs int
	for _, ev := range wsSink.events {
		if ev.Kind == QoSUpdate {
			wsEvs++
		}
	}
	if wsEvs != 2 {
		t.Fatalf("wsSink QoSUpdate events = %d, want 2 (1 coalesced sync + 1 live update)", wsEvs)
	}
}

func TestQoSStore_iosxrMultiEntryWRED_computesWREDDroppedPpsWithoutClockStep(t *testing.T) {
	st := newQoSTestStore(nil, Device{Name: "xr1", Platform: "cisco-iosxr"})
	pfx := gnmitest.Path(
		"qos", "interface-table", "interface[interface-name=TenGigE0/0/0/1]",
		"output", "service-policy-names", "service-policy-instance[service-policy-name=EGRESS]",
		"statistics",
	)
	pfx.Origin = "Cisco-IOS-XR-qos-ma-oper"

	t0 := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)
	send := func(at time.Time, w1, w2 uint64) {
		resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
			Timestamp: at.UnixNano(),
			Prefix:    pfx,
			Update: []*gnmipb.Update{
				{Path: gnmitest.Path("class-stats", "class-name"), Val: gnmitest.Str("VOICE")},
				{Path: gnmitest.Path("class-stats", "wred-stats-array", "random-drop-packets"), Val: gnmitest.Uint(w1)},
				{Path: gnmitest.Path("class-stats", "wred-stats-array", "random-drop-packets"), Val: gnmitest.Uint(w2)},
			},
		}}}
		r := semantic.Normalize("xr1", resp, at)
		st.Apply(r.Observations)
	}
	send(t0, 2, 5)                        // total = 7
	send(t0.Add(30*time.Second), 100, 87) // total = 187 -> delta 180 over 30s = 6.0 pps
	q, _ := st.QoS("xr1")
	if len(q.Queues) != 1 || q.Queues[0].WREDDroppedPkts == nil || *q.Queues[0].WREDDroppedPkts != 187 ||
		q.Queues[0].WREDDroppedPps == nil || math.Abs(*q.Queues[0].WREDDroppedPps-6.0) > 1e-6 {
		t.Fatalf("XR multi-entry WRED = %+v, want pkts=187 pps=6.0", q.Queues)
	}
}

func TestQoSStore_postSyncBurstCoalescesPerTick(t *testing.T) {
	wsSink := &domainFilteredSink{wantsFull: true}
	st := newQoSTestStore(wsSink, Device{Name: "eos1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	st.SetStream("eos1", semantic.DomainQoS, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 0, t0, t0)})
	st.SetStream("eos1", semantic.DomainQoS, gnmi.StreamSynced, nil, t0.Add(time.Second))

	countQoS := func() int {
		n := 0
		for _, ev := range wsSink.events {
			if ev.Kind == QoSUpdate {
				n++
			}
		}
		return n
	}
	base := countQoS()

	// Post-sync burst of 100 separate single-queue notifications at t1 must coalesce
	// instead of emitting 100 full-device snapshots under dev.mu.Lock().
	t1 := t0.Add(30 * time.Second)
	for i := range 100 {
		st.Apply([]semantic.Observation{
			qosObs("eos1", fmt.Sprintf("Ethernet%d", i+1), "0", semantic.QoSQueueDroppedPkts, uint64(i+1), t1, t1),
		})
	}
	if got := countQoS() - base; got > 1 {
		t.Fatalf("100-queue post-sync burst emitted %d snapshots before Tick, want <= 1", got)
	}
	// Tick flushes the single coalesced snapshot containing all 100 queues.
	st.Tick(t1.Add(time.Second))
	if got := countQoS() - base; got < 1 || got > 2 {
		t.Fatalf("after Tick, post-sync burst emitted %d snapshots, want 1 or 2", got)
	}
	last := wsSink.events[len(wsSink.events)-1]
	if last.Kind != QoSUpdate || last.QoS == nil || last.QoS.QueuesTotal != 100 {
		t.Fatalf("last flushed QoS snapshot = %+v, want QueuesTotal=100", last)
	}
}

func TestQoSStore_postSyncLastEntityDeleteWithinCoalesceWindowFlushesOnTick(t *testing.T) {
	wsSink := &domainFilteredSink{wantsFull: true}
	st := newQoSTestStore(wsSink, Device{Name: "eos1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)
	st.SetStream("eos1", semantic.DomainQoS, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueTransmitPkts, 100, t0, t0),
	})
	st.SetStream("eos1", semantic.DomainQoS, gnmi.StreamSynced, nil, t0.Add(time.Second))

	// Post-sync update sets qs.lastEmit at t0+2s.
	st.Apply([]semantic.Observation{
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueTransmitPkts, 200, t0.Add(2*time.Second), t0.Add(2*time.Second)),
	})
	before := len(wsSink.events)

	// Delete the last remaining queue within 1s of lastEmit (t0+2.5s): coalesced to pendingEvent.
	st.Apply([]semantic.Observation{{
		Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0",
		Field: semantic.QoSQueueEntity, Delete: true, RecvTS: t0.Add(2500 * time.Millisecond),
	}})

	// Tick at t0+3s must flush the empty QoSUpdate so WS subscribers drop the deleted queue.
	st.Tick(t0.Add(3 * time.Second))
	if len(wsSink.events) <= before {
		t.Fatalf("Tick dropped empty coalesced QoS snapshot after last queue delete (events=%d, before=%d)", len(wsSink.events), before)
	}
	last := wsSink.events[len(wsSink.events)-1]
	if last.Kind != QoSUpdate || last.QoS == nil || last.QoS.QueuesTotal != 0 {
		t.Fatalf("last QoS event = %+v, want empty QueuesTotal=0 snapshot", last)
	}
}

func BenchmarkQoSStore_apply896Queues_journalSink(b *testing.B) {
	sink := &domainFilteredSink{wantsFull: false}
	st := newQoSTestStore(sink, Device{Name: "eos1", Platform: "arista-eos"})
	t0 := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	st.SetStream("eos1", semantic.DomainQoS, gnmi.StreamConnected, nil, t0)

	batches := make([][]semantic.Observation, 0, 896)
	for i := 0; i < 112; i++ {
		iface := fmt.Sprintf("Ethernet%d/1", i+1)
		for q := 0; q < 8; q++ {
			qStr := fmt.Sprintf("%d", q)
			batches = append(batches, []semantic.Observation{
				qosObs("eos1", iface, qStr, semantic.QoSQueueTransmitPkts, 1000, t0, t0),
				qosObs("eos1", iface, qStr, semantic.QoSQueueDroppedPkts, 0, t0, t0),
				qosObs("eos1", iface, qStr, semantic.QoSQueueDroppedOctets, 0, t0, t0),
			})
		}
	}
	for _, batch := range batches {
		st.Apply(batch)
	}
	st.SetStream("eos1", semantic.DomainQoS, gnmi.StreamSynced, nil, t0.Add(time.Second))

	b.ReportAllocs()
	b.ResetTimer()
	for iter := 0; iter < b.N; iter++ {
		ts := t0.Add(time.Duration(iter+1) * 30 * time.Second)
		for _, batch := range batches {
			batch[0].Uint++
			batch[0].DeviceTS, batch[0].RecvTS = ts, ts
			batch[1].DeviceTS, batch[1].RecvTS = ts, ts
			batch[2].DeviceTS, batch[2].RecvTS = ts, ts
			st.Apply(batch)
		}
	}
}

func TestQoSStore_LazyDropRatesAndDropsOnlyMode(t *testing.T) {
	t0 := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(30 * time.Second)
	t2 := t1.Add(30 * time.Second)

	// Default mode (DropsOnlyStore=false): idle queues stay stored with rates == nil
	// and still snapshot all scalar fields identically.
	st := newQoSTestStore(nil, Device{Name: "eos1", Platform: "arista-eos"})
	st.Apply([]semantic.Observation{
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueTransmitPkts, 1000, t0, t0),
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 0, t0, t0),
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueDroppedOctets, 0, t0, t0),
	})
	st.Apply([]semantic.Observation{
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueTransmitPkts, 2000, t1, t1),
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 0, t1, t1),
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueDroppedOctets, 0, t1, t1),
	})
	dev := st.getDevice("eos1")
	qs := domainStoreOf[*qosStore](dev, semantic.DomainQoS)
	idleKey := qosKey{iface: "Ethernet1", key: "0"}
	if rec := qs.queues[idleKey]; rec == nil || rec.rates != nil {
		t.Fatalf("idle queue record = %+v, want non-nil record with rates == nil", rec)
	}
	snap, ok := st.QoS("eos1")
	if !ok || len(snap.Queues) != 1 ||
		snap.Queues[0].TransmitPkts == nil || *snap.Queues[0].TransmitPkts != 2000 ||
		snap.Queues[0].DroppedPkts == nil || *snap.Queues[0].DroppedPkts != 0 ||
		snap.Queues[0].DroppedOctets == nil || *snap.Queues[0].DroppedOctets != 0 ||
		snap.Queues[0].DroppedPps != nil || snap.Queues[0].DroppedBps != nil {
		t.Fatalf("idle queue snapshot = %+v, ok=%v", snap, ok)
	}

	// Non-zero drop allocates lazy rates and computes exact DroppedPps/DroppedBps on next sample.
	st.Apply([]semantic.Observation{
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 10, t1, t1),
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueDroppedOctets, 1000, t1, t1),
	})
	if rec := qs.queues[idleKey]; rec == nil || rec.rates == nil {
		t.Fatalf("drop queue record = %+v, want non-nil rates after droppedPkts > 0", rec)
	}
	st.Apply([]semantic.Observation{
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 40, t2, t2),
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueDroppedOctets, 4000, t2, t2),
	})
	snap, _ = st.QoS("eos1")
	if snap.Queues[0].DroppedPps == nil || math.Abs(*snap.Queues[0].DroppedPps-1.0) > 1e-6 ||
		snap.Queues[0].DroppedBps == nil || math.Abs(*snap.Queues[0].DroppedBps-800.0) > 1e-6 {
		t.Fatalf("drop queue rates = (%v, %v), want (1.0, 800.0)", snap.Queues[0].DroppedPps, snap.Queues[0].DroppedBps)
	}

	// Delete last drop counter clears rates cleanly without leaking stale trackers.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Delete: true, RecvTS: t2.Add(time.Second)},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedOctets, Delete: true, RecvTS: t2.Add(time.Second)},
	})
	if rec := qs.queues[idleKey]; rec == nil || rec.rates != nil {
		t.Fatalf("after deleting drop counters, rec = %+v, want rates == nil", rec)
	}

	// DropsOnlyStore=true skips zero-drop queues while retaining drop queues identically.
	stDrop := newQoSTestStore(nil, Device{Name: "eos2", Platform: "arista-eos", DropsOnlyStore: true})
	stDrop.Apply([]semantic.Observation{
		qosObs("eos2", "Ethernet1", "0", semantic.QoSQueueTransmitPkts, 500, t0, t0),
		qosObs("eos2", "Ethernet1", "0", semantic.QoSQueueDroppedPkts, 0, t0, t0),
		qosObs("eos2", "Ethernet1", "1", semantic.QoSQueueTransmitPkts, 700, t0, t0),
		qosObs("eos2", "Ethernet1", "1", semantic.QoSQueueDroppedPkts, 10, t0, t0),
		qosObs("eos2", "Ethernet1", "1", semantic.QoSQueueDroppedOctets, 1000, t0, t0),
	})
	stDrop.Apply([]semantic.Observation{
		qosObs("eos2", "Ethernet1", "1", semantic.QoSQueueTransmitPkts, 900, t1, t1),
		qosObs("eos2", "Ethernet1", "1", semantic.QoSQueueDroppedPkts, 40, t1, t1),
		qosObs("eos2", "Ethernet1", "1", semantic.QoSQueueDroppedOctets, 4000, t1, t1),
	})
	dropSnap, ok := stDrop.QoS("eos2")
	if !ok || len(dropSnap.Queues) != 1 || dropSnap.QueuesTotal != 1 {
		t.Fatalf("DropsOnlyStore snapshot = %+v, want exactly 1 retained drop queue", dropSnap)
	}
	dq := dropSnap.Queues[0]
	if dq.Interface != "Ethernet1" || dq.Queue != "1" ||
		dq.TransmitPkts == nil || *dq.TransmitPkts != 900 ||
		dq.DroppedPkts == nil || *dq.DroppedPkts != 40 ||
		dq.DroppedPps == nil || math.Abs(*dq.DroppedPps-1.0) > 1e-6 ||
		dq.DroppedBps == nil || math.Abs(*dq.DroppedBps-800.0) > 1e-6 {
		t.Fatalf("DropsOnlyStore retained queue = %+v", dq)
	}
}

func TestStore_DomainMaxEntities_CapsInsertionSafely(t *testing.T) {
	t0 := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	st := newQoSTestStore(nil, Device{
		Name:        "eos1",
		Platform:    "arista-eos",
		MaxEntities: map[semantic.Domain]int{semantic.DomainQoS: 2},
	})
	for i := range 5 {
		st.Apply([]semantic.Observation{
			qosObs("eos1", "Ethernet1", fmt.Sprintf("%d", i), semantic.QoSQueueTransmitPkts, uint64(100+i), t0, t0),
		})
	}
	dev := st.getDevice("eos1")
	qs := domainStoreOf[*qosStore](dev, semantic.DomainQoS)
	if len(qs.queues) != 2 {
		t.Fatalf("len(qs.queues) = %d, want capped at 2", len(qs.queues))
	}
	// Updates to existing capped keys must still succeed.
	t1 := t0.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		qosObs("eos1", "Ethernet1", "0", semantic.QoSQueueTransmitPkts, 999, t1, t1),
		qosObs("eos1", "Ethernet1", "1", semantic.QoSQueueDroppedPkts, 7, t1, t1),
	})
	snap, ok := st.QoS("eos1")
	if !ok || len(snap.Queues) != 2 {
		t.Fatalf("after updates, snapshot = %+v, want 2 queues", snap)
	}
	if snap.Queues[0].TransmitPkts == nil || *snap.Queues[0].TransmitPkts != 999 ||
		snap.Queues[1].DroppedPkts == nil || *snap.Queues[1].DroppedPkts != 7 {
		t.Fatalf("existing queue updates rejected under cap: %+v", snap.Queues)
	}
}
