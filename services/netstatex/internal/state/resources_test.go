package state

import (
	"fmt"
	"math"
	"sync"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func newResourcesStore() (*Store, *sink) {
	sk := &sink{}
	st := New(Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, sk)
	st.AddDevice(Device{
		Name:     "r1",
		Platform: "arista-eos",
		Address:  "192.0.2.1:6030",
		Domains:  []semantic.Domain{semantic.DomainResources},
	})
	return st, sk
}

func resCPUObs(dev, index string, f semantic.Field, val float64, sec float64) semantic.Observation {
	return semantic.Observation{
		Domain:      semantic.DomainResources,
		Device:      dev,
		NeighborKey: index,
		Field:       f,
		Float:       val,
		RecvTS:      at(sec),
	}
}

func resCompObs(dev, comp string, f semantic.Field, val float64, sec float64) semantic.Observation {
	return semantic.Observation{
		Domain:    semantic.DomainResources,
		Device:    dev,
		Interface: comp,
		Field:     f,
		Float:     val,
		RecvTS:    at(sec),
	}
}

func resMemObs(dev string, f semantic.Field, val uint64, sec float64) semantic.Observation {
	return semantic.Observation{
		Domain: semantic.DomainResources,
		Device: dev,
		Field:  f,
		Uint:   val,
		RecvTS: at(sec),
	}
}

func resNodeMemObs(dev, node string, f semantic.Field, val uint64, sec float64) semantic.Observation {
	return semantic.Observation{
		Domain:    semantic.DomainResources,
		Device:    dev,
		Interface: node,
		Field:     f,
		Uint:      val,
		RecvTS:    at(sec),
	}
}

func TestResources_cpuAggregation_allVsCoreMean(t *testing.T) {
	st, sk := newResourcesStore()
	st.AddDevice(Device{
		Name:     "evo1",
		Platform: "juniper-junos-evo",
		Address:  "192.0.2.2:32767",
		Domains:  []semantic.Domain{semantic.DomainResources},
	})

	// 1. EOS / IOS-XR: index="ALL" overrides numbered cores; ALL TotalInstant wins over TotalAvg.
	st.Apply([]semantic.Observation{
		resCPUObs("r1", "10", semantic.CPUTotalInstant, 40.0, 1),
		resCPUObs("r1", "2", semantic.CPUTotalInstant, 20.0, 1),
		resCPUObs("r1", "0", semantic.CPUTotalInstant, 10.0, 1),
		resCPUObs("r1", "ALL", semantic.CPUTotalInstant, 27.5, 1),
		resCPUObs("r1", "ALL", semantic.CPUTotalAvg, 25.0, 1),
		resCPUObs("r1", "ALL", semantic.CPUUserInstant, 12.0, 1),
		resCPUObs("r1", "ALL", semantic.CPUKernelInstant, 8.0, 1),
		resCPUObs("r1", "ALL", semantic.CPUIdleInstant, 72.5, 1),
		resCPUObs("r1", "ALL", semantic.CPUWaitInstant, 1.0, 1),
		resCPUObs("r1", "ALL", semantic.CPUNiceInstant, 0.5, 1),
		resCPUObs("r1", "ALL", semantic.CPUSoftIRQInstant, 0.25, 1),
		resCPUObs("r1", "ALL", semantic.CPUHardIRQInstant, 0.125, 1),
	})

	r1, ok := st.Resources("r1")
	if !ok || !r1.HasData() {
		t.Fatalf("Resources(r1) = (%+v, %v), want data", r1, ok)
	}
	if r1.CPUTotalPct == nil || *r1.CPUTotalPct != 27.5 {
		t.Fatalf("r1.CPUTotalPct = %v, want 27.5 (from ALL TotalInstant)", r1.CPUTotalPct)
	}
	// Core sort order: ALL first, then numeric 0, 2, 10.
	wantOrder := []string{"ALL", "0", "2", "10"}
	if len(r1.CPUCores) != len(wantOrder) {
		t.Fatalf("len(CPUCores) = %d, want %d", len(r1.CPUCores), len(wantOrder))
	}
	for i, w := range wantOrder {
		if r1.CPUCores[i].Index != w {
			t.Fatalf("CPUCores[%d].Index = %q, want %q", i, r1.CPUCores[i].Index, w)
		}
	}
	if sk.count(ResourcesUpdate) != 1 {
		t.Fatalf("ResourcesUpdate count = %d, want 1", sk.count(ResourcesUpdate))
	}

	// Deleting ALL TotalInstant falls back to ALL TotalAvg (25.0).
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainResources, Device: "r1", NeighborKey: "ALL", Field: semantic.CPUTotalInstant, Delete: true, RecvTS: at(2)},
	})
	r1, _ = st.Resources("r1")
	if r1.CPUTotalPct == nil || *r1.CPUTotalPct != 25.0 {
		t.Fatalf("after deleting ALL TotalInstant, CPUTotalPct = %v, want 25.0 (ALL TotalAvg fallback)", r1.CPUTotalPct)
	}

	// 2. Junos MX / EVO / ACX: numbered cores only -> arithmetic mean across cores with TotalInstant or TotalAvg.
	// Also test clamping out-of-range vendor quirks (EVO idle/max=110, negative=-4.5, +Inf=100, NaN ignored).
	st.Apply([]semantic.Observation{
		resCPUObs("evo1", "0", semantic.CPUTotalInstant, 15.0, 1),
		resCPUObs("evo1", "1", semantic.CPUTotalInstant, 25.0, 1),
		resCPUObs("evo1", "2", semantic.CPUTotalAvg, 50.0, 1),      // no TotalInstant -> falls back to TotalAvg
		resCPUObs("evo1", "3", semantic.CPUIdleMax, 110.0, 1),      // idle only, >100 clamped to 100, excluded from Total mean
		resCPUObs("evo1", "4", semantic.CPUTotalInstant, -4.5, 1),  // clamped to 0.0
		resCPUObs("evo1", "5", semantic.CPUTotalInstant, 150.0, 1), // clamped to 100.0
		resCPUObs("evo1", "6", semantic.CPUUserInstant, 10.0, 1),
		resCPUObs("evo1", "6", semantic.CPUUserMin, math.NaN(), 1),
		resCPUObs("evo1", "mgmt", semantic.CPUUserInstant, 5.0, 1), // non-numeric core sorts after numbers
		resCompObs("evo1", "RE0:CPU0", semantic.CompCPUInstant, 120.0, 1),
		resCompObs("evo1", "FPC0:CPU0", semantic.CompCPUAvg, 18.0, 1),
		resCompObs("evo1", "FPC0:CPU0", semantic.CompCPUMin, -1.0, 1),
		resCompObs("evo1", "FPC0:CPU0", semantic.CompCPUMax, 105.0, 1),
	})

	evo1, ok := st.Resources("evo1")
	if !ok {
		t.Fatal("Resources(evo1) missing")
	}
	// Mean over cores 0 (15), 1 (25), 2 (50), 4 (0), 5 (100) => 190 / 5 = 38.0
	if evo1.CPUTotalPct == nil || math.Abs(*evo1.CPUTotalPct-38.0) > 1e-9 {
		t.Fatalf("evo1.CPUTotalPct = %v, want 38.0", evo1.CPUTotalPct)
	}
	wantEvoOrder := []string{"0", "1", "2", "3", "4", "5", "6", "mgmt"}
	if len(evo1.CPUCores) != len(wantEvoOrder) {
		t.Fatalf("len(evo1.CPUCores) = %d, want %d", len(evo1.CPUCores), len(wantEvoOrder))
	}
	for i, w := range wantEvoOrder {
		if evo1.CPUCores[i].Index != w {
			t.Fatalf("evo1.CPUCores[%d].Index = %q, want %q", i, evo1.CPUCores[i].Index, w)
		}
	}
	if evo1.CPUCores[3].IdleMax == nil || *evo1.CPUCores[3].IdleMax != 100.0 {
		t.Fatalf("core 3 IdleMax = %v, want 100.0 (clamped from 110)", evo1.CPUCores[3].IdleMax)
	}
	if evo1.CPUCores[4].TotalInstant == nil || *evo1.CPUCores[4].TotalInstant != 0.0 {
		t.Fatalf("core 4 TotalInstant = %v, want 0.0 (clamped from -4.5)", evo1.CPUCores[4].TotalInstant)
	}
	if evo1.CPUCores[5].TotalInstant == nil || *evo1.CPUCores[5].TotalInstant != 100.0 {
		t.Fatalf("core 5 TotalInstant = %v, want 100.0 (clamped from 150)", evo1.CPUCores[5].TotalInstant)
	}
	if evo1.CPUCores[6].UserMin != nil {
		t.Fatalf("core 6 UserMin = %v, want nil for NaN input", evo1.CPUCores[6].UserMin)
	}

	// Component CPUs sorted by Name and clamped to [0, 100].
	if len(evo1.ComponentCPUs) != 2 || evo1.ComponentCPUs[0].Name != "FPC0:CPU0" || evo1.ComponentCPUs[1].Name != "RE0:CPU0" {
		t.Fatalf("ComponentCPUs = %+v, want [FPC0:CPU0, RE0:CPU0]", evo1.ComponentCPUs)
	}
	if evo1.ComponentCPUs[0].MinPct == nil || *evo1.ComponentCPUs[0].MinPct != 0.0 ||
		evo1.ComponentCPUs[0].MaxPct == nil || *evo1.ComponentCPUs[0].MaxPct != 100.0 ||
		evo1.ComponentCPUs[1].InstantPct == nil || *evo1.ComponentCPUs[1].InstantPct != 100.0 {
		t.Fatalf("clamped ComponentCPUs = %+v", evo1.ComponentCPUs)
	}
}

func TestResources_memoryRollup_ocAndIOSXRNative(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	for _, d := range []struct {
		name, plat string
	}{
		{"oc_full", "arista-eos"},
		{"oc_free_only", "arista-eos"},
		{"eos428", "arista-eos"},
		{"xr1", "cisco-iosxr"},
		{"xr_norp", "cisco-iosxr"},
	} {
		st.AddDevice(Device{Name: d.name, Platform: d.plat, Domains: []semantic.Domain{semantic.DomainResources}})
	}

	// 1. OC full (physical + reserved + used + free) -> uses explicit used.
	st.Apply([]semantic.Observation{
		resMemObs("oc_full", semantic.MemPhysical, 1000, 1),
		resMemObs("oc_full", semantic.MemReserved, 100, 1),
		resMemObs("oc_full", semantic.MemUsed, 350, 1),
		resMemObs("oc_full", semantic.MemFree, 600, 1),
	})
	mFull, _ := st.Resources("oc_full")
	if *mFull.Memory.TotalBytes != 1000 || *mFull.Memory.ReservedBytes != 100 ||
		*mFull.Memory.UsedBytes != 350 || *mFull.Memory.FreeBytes != 600 ||
		mFull.Memory.UtilizationPct == nil || math.Abs(*mFull.Memory.UtilizationPct-35.0) > 1e-9 {
		t.Fatalf("oc_full memory = %+v", mFull.Memory)
	}

	// 2. OC fallback: used is nil -> derived as physical - free.
	st.Apply([]semantic.Observation{
		resMemObs("oc_free_only", semantic.MemPhysical, 4000, 1),
		resMemObs("oc_free_only", semantic.MemFree, 1000, 1),
	})
	mFree, _ := st.Resources("oc_free_only")
	if mFree.Memory.UsedBytes == nil || *mFree.Memory.UsedBytes != 3000 ||
		mFree.Memory.UtilizationPct == nil || math.Abs(*mFree.Memory.UtilizationPct-75.0) > 1e-9 {
		t.Fatalf("oc_free_only memory = %+v", mFree.Memory)
	}

	// 3. CRITICAL EOS 4.28 (oob501): ONLY physical + reserved exist -> Used, Free, UtilizationPct MUST be nil!
	st.Apply([]semantic.Observation{
		resMemObs("eos428", semantic.MemPhysical, 4294967296, 1),
		resMemObs("eos428", semantic.MemReserved, 536870912, 1),
	})
	m428, _ := st.Resources("eos428")
	if m428.Memory.TotalBytes == nil || *m428.Memory.TotalBytes != 4294967296 ||
		m428.Memory.ReservedBytes == nil || *m428.Memory.ReservedBytes != 536870912 ||
		m428.Memory.UsedBytes != nil || m428.Memory.FreeBytes != nil || m428.Memory.UtilizationPct != nil {
		t.Fatalf("eos428 must leave Used/Free/UtilizationPct nil: %+v", m428.Memory)
	}

	// 4. IOS-XR native multi-node: prefer RP node with non-zero ram-memory (skipping 0/0/CPU0 and standby RP with 0).
	st.Apply([]semantic.Observation{
		resNodeMemObs("xr1", "0/0/CPU0", semantic.NodeMemTotal, 8000, 1),
		resNodeMemObs("xr1", "0/0/CPU0", semantic.NodeMemFree, 4000, 1),
		resNodeMemObs("xr1", "0/RP0/CPU0", semantic.NodeMemTotal, 0, 1),
		resNodeMemObs("xr1", "0/RP0/CPU0", semantic.NodeMemFree, 0, 1),
		resNodeMemObs("xr1", "0/RP1/CPU0", semantic.NodeMemTotal, 16000, 1),
		resNodeMemObs("xr1", "0/RP1/CPU0", semantic.NodeMemFree, 4000, 1),
		resNodeMemObs("xr1", "0/RP1/CPU0", semantic.NodeMemFreeApp, 3500, 1),
		resNodeMemObs("xr1", "0/RP1/CPU0", semantic.NodeMemReserved, 1000, 1),
	})
	xr1, _ := st.Resources("xr1")
	if xr1.Memory.TotalBytes == nil || *xr1.Memory.TotalBytes != 16000 ||
		xr1.Memory.FreeBytes == nil || *xr1.Memory.FreeBytes != 4000 ||
		xr1.Memory.ReservedBytes == nil || *xr1.Memory.ReservedBytes != 1000 ||
		xr1.Memory.UsedBytes == nil || *xr1.Memory.UsedBytes != 12000 ||
		xr1.Memory.UtilizationPct == nil || math.Abs(*xr1.Memory.UtilizationPct-75.0) > 1e-9 {
		t.Fatalf("xr1 primary RP memory = %+v", xr1.Memory)
	}
	if len(xr1.NodeMemory) != 3 {
		t.Fatalf("len(xr1.NodeMemory) = %d, want 3", len(xr1.NodeMemory))
	}

	// 5. IOS-XR native without RP node: pick first sorted node with non-zero ram-memory.
	st.Apply([]semantic.Observation{
		resNodeMemObs("xr_norp", "0/0/CPU0", semantic.NodeMemTotal, 0, 1),
		resNodeMemObs("xr_norp", "0/1/CPU0", semantic.NodeMemTotal, 10000, 1),
		resNodeMemObs("xr_norp", "0/1/CPU0", semantic.NodeMemFree, 2500, 1),
		resNodeMemObs("xr_norp", "0/2/CPU0", semantic.NodeMemTotal, 20000, 1),
		resNodeMemObs("xr_norp", "0/2/CPU0", semantic.NodeMemFree, 10000, 1),
	})
	xrNoRP, _ := st.Resources("xr_norp")
	if xrNoRP.Memory.TotalBytes == nil || *xrNoRP.Memory.TotalBytes != 10000 ||
		xrNoRP.Memory.UsedBytes == nil || *xrNoRP.Memory.UsedBytes != 7500 {
		t.Fatalf("xr_norp memory = %+v", xrNoRP.Memory)
	}
}

func TestResources_reconcileAndDisabledNil(t *testing.T) {
	st, sk := newResourcesStore()
	st.AddDevice(Device{
		Name:     "no_res",
		Platform: "arista-eos",
		Domains:  []semantic.Domain{semantic.DomainInterface},
	})
	st.AddDevice(Device{
		Name:     "xr1",
		Platform: "cisco-iosxr",
		Domains:  []semantic.Domain{semantic.DomainResources},
	})

	// Disabled domain keeps dev.stores[DomainResources] == nil.
	noResDev := st.getDevice("no_res")
	noResDev.mu.RLock()
	if noResDev.stores[semantic.DomainResources] != nil {
		t.Fatalf("disabled DomainResources allocated non-nil store: %T", noResDev.stores[semantic.DomainResources])
	}
	noResDev.mu.RUnlock()

	if _, ok := st.Resources("unknown"); ok {
		t.Fatal("Resources(unknown) = true, want false")
	}
	if rDisabled, ok := st.Resources("no_res"); !ok || rDisabled.HasData() {
		t.Fatalf("Resources(no_res) = (%+v, %v), want empty/true", rDisabled, ok)
	}

	st.SetStream("r1", semantic.DomainResources, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		resCPUObs("r1", "0", semantic.CPUTotalInstant, 10, 1),
		resCPUObs("r1", "1", semantic.CPUTotalInstant, 20, 1),
		resCompObs("r1", "CPU0", semantic.CompCPUInstant, 15, 1),
		resCompObs("r1", "CPU1", semantic.CompCPUInstant, 25, 1),
		resMemObs("r1", semantic.MemPhysical, 1000, 1),
		resMemObs("r1", semantic.MemUsed, 400, 1),
	})
	st.SetStream("r1", semantic.DomainResources, gnmi.StreamSynced, nil, at(2))

	// Deep-copy safety on Store.Resources and Store.AllResources.
	snap, ok := st.Resources("r1")
	if !ok {
		t.Fatal("Resources(r1) missing")
	}
	*snap.CPUTotalPct = 99
	*snap.CPUCores[0].TotalInstant = 99
	*snap.ComponentCPUs[0].InstantPct = 99
	*snap.Memory.TotalBytes = 999999
	all := st.AllResources()
	if len(all) != 1 || *all[0].CPUTotalPct != 15 || *all[0].CPUCores[0].TotalInstant != 10 ||
		*all[0].ComponentCPUs[0].InstantPct != 15 || *all[0].Memory.TotalBytes != 1000 {
		t.Fatalf("mutating snapshot corrupted store: %+v", all)
	}

	// Reconnect and re-send only core "0" and component "CPU0" -> "1", "CPU1", and stale ocMem purged.
	st.SetStream("r1", semantic.DomainResources, gnmi.StreamDisconnected, nil, at(5))
	if rStale, _ := st.Resources("r1"); rStale.TelemetryState != Stale {
		t.Fatalf("after disconnect TelemetryState = %s, want STALE", rStale.TelemetryState)
	}
	st.SetStream("r1", semantic.DomainResources, gnmi.StreamConnected, nil, at(10))
	st.Apply([]semantic.Observation{
		resCPUObs("r1", "0", semantic.CPUTotalInstant, 12, 11),
		resCompObs("r1", "CPU0", semantic.CompCPUInstant, 18, 11),
	})
	sk.reset()
	st.SetStream("r1", semantic.DomainResources, gnmi.StreamSynced, nil, at(12))
	if sk.count(ResourcesUpdate) != 1 {
		t.Fatalf("ResourcesUpdate after reconcile = %d, want 1 (%+v)", sk.count(ResourcesUpdate), sk.events)
	}
	rAfter, _ := st.Resources("r1")
	if rAfter.TelemetryState != Live || len(rAfter.CPUCores) != 1 || rAfter.CPUCores[0].Index != "0" ||
		len(rAfter.ComponentCPUs) != 1 || rAfter.ComponentCPUs[0].Name != "CPU0" ||
		rAfter.Memory.HasData() {
		t.Fatalf("after Reconcile = %+v", rAfter)
	}

	// IOS-XR node reconcile + entity deletes.
	st.SetStream("xr1", semantic.DomainResources, gnmi.StreamConnected, nil, at(10))
	st.Apply([]semantic.Observation{
		resNodeMemObs("xr1", "0/0/CPU0", semantic.NodeMemTotal, 1000, 11),
		resNodeMemObs("xr1", "0/RP0/CPU0", semantic.NodeMemTotal, 2000, 11),
	})
	st.SetStream("xr1", semantic.DomainResources, gnmi.StreamSynced, nil, at(12))
	st.SetStream("xr1", semantic.DomainResources, gnmi.StreamDisconnected, nil, at(15))
	st.SetStream("xr1", semantic.DomainResources, gnmi.StreamConnected, nil, at(20))
	st.Apply([]semantic.Observation{
		resNodeMemObs("xr1", "0/RP0/CPU0", semantic.NodeMemTotal, 2000, 21),
	})
	st.SetStream("xr1", semantic.DomainResources, gnmi.StreamSynced, nil, at(22))
	xrSnap, _ := st.Resources("xr1")
	if len(xrSnap.NodeMemory) != 1 || xrSnap.NodeMemory[0].Node != "0/RP0/CPU0" {
		t.Fatalf("xr1 after node reconcile = %+v", xrSnap.NodeMemory)
	}

	// Entity deletes for core, component, node, and system memory.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainResources, Device: "r1", NeighborKey: "0", Delete: true, RecvTS: at(30)},
		{Domain: semantic.DomainResources, Device: "r1", Interface: "CPU0", Delete: true, RecvTS: at(30)},
		{Domain: semantic.DomainResources, Device: "xr1", Interface: "0/RP0/CPU0", Delete: true, RecvTS: at(30)},
	})
	if r1Empty, _ := st.Resources("r1"); r1Empty.HasData() {
		t.Fatalf("r1 after entity deletes still has data: %+v", r1Empty)
	}
	if xrEmpty, _ := st.Resources("xr1"); xrEmpty.HasData() {
		t.Fatalf("xr1 after entity delete still has data: %+v", xrEmpty)
	}
}

func TestResources_concurrentApplyTickStreamAddRemove_raceFree(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, SinkFunc(func(Event) {}))
	const nDevs = 8
	for d := range nDevs {
		name := fmt.Sprintf("rdev%02d", d)
		st.AddDevice(Device{Name: name, Platform: "juniper-junos-evo", Domains: []semantic.Domain{semantic.DomainResources}})
	}

	var wg sync.WaitGroup
	for d := range nDevs {
		name := fmt.Sprintf("rdev%02d", d)
		wg.Go(func() {
			for i := range 60 {
				ts := t0.Add(time.Duration(i+1) * time.Second)
				st.Apply([]semantic.Observation{
					{Domain: semantic.DomainResources, Device: name, NeighborKey: "0", Field: semantic.CPUTotalInstant, Float: float64(i % 100), RecvTS: ts},
					{Domain: semantic.DomainResources, Device: name, Interface: "RE0:CPU0", Field: semantic.CompCPUInstant, Float: float64((i * 2) % 100), RecvTS: ts},
					{Domain: semantic.DomainResources, Device: name, Field: semantic.MemPhysical, Uint: 8_000_000_000, RecvTS: ts},
					{Domain: semantic.DomainResources, Device: name, Field: semantic.MemUsed, Uint: uint64(1_000_000_000 + i*1024), RecvTS: ts},
				})
				if i%15 == 0 {
					st.SetStream(name, semantic.DomainResources, gnmi.StreamConnected, nil, ts)
					st.SetStream(name, semantic.DomainResources, gnmi.StreamSynced, nil, ts)
				}
			}
		})
	}
	wg.Go(func() {
		for i := range 40 {
			st.Tick(t0.Add(time.Duration(i) * time.Second))
			_ = st.AllResources()
			for d := range nDevs {
				_, _ = st.Resources(fmt.Sprintf("rdev%02d", d))
			}
		}
	})
	wg.Go(func() {
		for i := range 20 {
			dyn := fmt.Sprintf("dyn-%d", i)
			st.AddDevice(Device{Name: dyn, Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainResources}})
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainResources, Device: dyn, Interface: "0/RP0/CPU0", Field: semantic.NodeMemTotal, Uint: 1000, RecvTS: t0},
				{Domain: semantic.DomainResources, Device: dyn, Interface: "0/RP0/CPU0", Field: semantic.NodeMemFree, Uint: 400, RecvTS: t0},
			})
			_, _ = st.Resources(dyn)
			st.RemoveDevice(dyn, t0.Add(time.Second))
		}
	})
	wg.Wait()
}

func TestResources_edgeCasesLeafDeletesAndRemovedDevice(t *testing.T) {
	st, sk := newResourcesStore()

	// Empty keys, unknown fields, deletes on absent entities, and initial NaN do not materialize entries.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainResources, Device: "r1", NeighborKey: "", Field: semantic.CPUTotalInstant, Float: 10, RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", Interface: "", Field: semantic.CompCPUInstant, Float: 10, RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", Interface: "", Field: semantic.NodeMemTotal, Uint: 10, RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", Field: semantic.SysHostname, Str: "r1", RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", NeighborKey: "ghost", Field: semantic.CPUTotalInstant, Delete: true, RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", Interface: "ghost", Field: semantic.CompCPUInstant, Delete: true, RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", Interface: "ghost", Field: semantic.NodeMemTotal, Delete: true, RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", Field: semantic.MemPhysical, Delete: true, RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", NeighborKey: "ghost", Delete: true, RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", Interface: "ghost", Delete: true, RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", Delete: true, RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", NeighborKey: "nan", Field: semantic.CPUTotalInstant, Float: math.NaN(), RecvTS: at(1)},
		{Domain: semantic.DomainResources, Device: "r1", Interface: "nan_comp", Field: semantic.CompCPUInstant, Float: math.NaN(), RecvTS: at(1)},
	})
	if r, _ := st.Resources("r1"); r.HasData() || sk.count(ResourcesUpdate) != 0 {
		t.Fatalf("unexpected data/events on no-op batch: res=%+v events=%+v", r, sk.events)
	}

	// Numeric vs non-numeric core sorting ("00" vs "0", non-numeric "b" vs "a") and zero-physical/free>physical guards.
	st.Apply([]semantic.Observation{
		resCPUObs("r1", "b", semantic.CPUIdleInstant, 50, 2),
		resCPUObs("r1", "a", semantic.CPUIdleInstant, 50, 2),
		resCPUObs("r1", "00", semantic.CPUIdleInstant, 50, 2),
		resCPUObs("r1", "0", semantic.CPUIdleInstant, 50, 2),
		resMemObs("r1", semantic.MemPhysical, 0, 2),
		resMemObs("r1", semantic.MemFree, 100, 2),
	})
	r, _ := st.Resources("r1")
	if r.CPUTotalPct != nil || len(r.CPUCores) != 4 ||
		r.CPUCores[0].Index != "0" || r.CPUCores[1].Index != "00" ||
		r.CPUCores[2].Index != "a" || r.CPUCores[3].Index != "b" {
		t.Fatalf("core sorting / nil CPUTotalPct = %+v", r)
	}
	if r.Memory.UsedBytes != nil || r.Memory.UtilizationPct != nil {
		t.Fatalf("zero physical / free>physical must leave UsedBytes/UtilizationPct nil: %+v", r.Memory)
	}

	// Deleting last leaves prunes OC memory, CPU core, component CPU, and node memory.
	st.Apply([]semantic.Observation{
		resCompObs("r1", "CPU0", semantic.CompCPUInstant, 10, 3),
		resNodeMemObs("r1", "0/RP0/CPU0", semantic.NodeMemFree, 500, 3),
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainResources, Device: "r1", NeighborKey: "0", Field: semantic.CPUIdleInstant, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainResources, Device: "r1", Interface: "CPU0", Field: semantic.CompCPUInstant, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainResources, Device: "r1", Interface: "0/RP0/CPU0", Field: semantic.NodeMemFree, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainResources, Device: "r1", Field: semantic.MemPhysical, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainResources, Device: "r1", Field: semantic.MemFree, Delete: true, RecvTS: at(4)},
	})
	r, _ = st.Resources("r1")
	if len(r.CPUCores) != 3 || len(r.ComponentCPUs) != 0 || len(r.NodeMemory) != 0 || r.Memory.HasData() {
		t.Fatalf("leaf deletes did not prune cleanly: %+v", r)
	}

	// System memory entity delete clears OC memory.
	st.Apply([]semantic.Observation{resMemObs("r1", semantic.MemPhysical, 100, 5)})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainResources, Device: "r1", Delete: true, RecvTS: at(6)}})
	if r, _ = st.Resources("r1"); r.Memory.HasData() {
		t.Fatalf("system memory entity delete left memory: %+v", r.Memory)
	}

	// Zero-RAM IOS-XR nodes prefer RP node when no node has non-zero ram-memory.
	st.AddDevice(Device{Name: "xr_zero", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainResources}})
	st.Apply([]semantic.Observation{
		resNodeMemObs("xr_zero", "0/0/CPU0", semantic.NodeMemFree, 100, 1),
		resNodeMemObs("xr_zero", "0/RP0/CPU0", semantic.NodeMemFree, 200, 1),
	})
	if xrz, _ := st.Resources("xr_zero"); xrz.Memory.FreeBytes == nil || *xrz.Memory.FreeBytes != 200 {
		t.Fatalf("xr_zero primary RP fallback = %+v", xrz.Memory)
	}

	// Zero-RAM IOS-XR nodes with no RP fall back to first sorted node.
	st.AddDevice(Device{Name: "xr_zero_norp", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainResources}})
	st.Apply([]semantic.Observation{
		resNodeMemObs("xr_zero_norp", "0/0/CPU0", semantic.NodeMemFree, 111, 1),
		resNodeMemObs("xr_zero_norp", "0/1/CPU0", semantic.NodeMemFree, 222, 1),
	})
	if xrzn, _ := st.Resources("xr_zero_norp"); xrzn.Memory.FreeBytes == nil || *xrzn.Memory.FreeBytes != 111 {
		t.Fatalf("xr_zero_norp fallback = %+v", xrzn.Memory)
	}

	// Removed device marked removed returns false on Resources.
	dev := st.getDevice("r1")
	dev.mu.Lock()
	dev.removed = true
	dev.mu.Unlock()
	if _, ok := st.Resources("r1"); ok {
		t.Fatal("Resources on removed device returned true, want false")
	}
}

func TestResources_iosxrNodeMemoryAndComponentCPUDeleteIsolation(t *testing.T) {
	st, _ := newResourcesStore()
	st.AddDevice(Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.10:57400",
		Domains: []semantic.Domain{semantic.DomainResources},
	})
	st.Apply([]semantic.Observation{
		resCompObs("xr1", "0/RP0/CPU0", semantic.CompCPUInstant, 22.5, 1),
		resNodeMemObs("xr1", "0/RP0/CPU0", semantic.NodeMemTotal, 16_000_000_000, 1),
		resNodeMemObs("xr1", "0/RP0/CPU0", semantic.NodeMemFree, 8_000_000_000, 1),
	})

	// Deleting component CPU "0/RP0/CPU0" via gNMI normalization MUST preserve node memory "0/RP0/CPU0".
	compDel := semantic.Normalize("xr1", gnmitest.Delete(2, gnmitest.Path("components", "component[name=0/RP0/CPU0]", "cpu")), at(2))
	st.Apply(compDel.Observations)
	res, ok := st.Resources("xr1")
	if !ok {
		t.Fatal("Resources(xr1) missing")
	}
	if len(res.ComponentCPUs) != 0 {
		t.Fatalf("ComponentCPUs after component cpu delete = %+v, want empty", res.ComponentCPUs)
	}
	if len(res.NodeMemory) != 1 || res.NodeMemory[0].Node != "0/RP0/CPU0" || res.NodeMemory[0].TotalBytes == nil || *res.NodeMemory[0].TotalBytes != 16_000_000_000 {
		t.Fatalf("NodeMemory was cross-wiped by component CPU delete: %+v", res.NodeMemory)
	}

	// Re-add component CPU "0/RP0/CPU0", then delete node memory "0/RP0/CPU0" -> MUST preserve component CPU.
	st.Apply([]semantic.Observation{
		resCompObs("xr1", "0/RP0/CPU0", semantic.CompCPUInstant, 30.0, 3),
	})
	nodeDel := semantic.Normalize("xr1", gnmitest.Delete(4, gnmitest.Path("memory-summary", "nodes", "node[node-name=0/RP0/CPU0]", "summary")), at(4))
	st.Apply(nodeDel.Observations)
	res, _ = st.Resources("xr1")
	if len(res.NodeMemory) != 0 {
		t.Fatalf("NodeMemory after node-summary delete = %+v, want empty", res.NodeMemory)
	}
	if len(res.ComponentCPUs) != 1 || res.ComponentCPUs[0].Name != "0/RP0/CPU0" || res.ComponentCPUs[0].InstantPct == nil || *res.ComponentCPUs[0].InstantPct != 30.0 {
		t.Fatalf("ComponentCPUs was cross-wiped by node memory delete: %+v", res.ComponentCPUs)
	}
}

func TestResources_nilSinkReconcileNegativeZeroAndRSPNode(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "r1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainResources}})
	st.AddDevice(Device{Name: "xr_rsp", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainResources}})

	// -0.0 must normalize to +0.0 (Signbit == false).
	st.Apply([]semantic.Observation{
		resCPUObs("r1", "0", semantic.CPUTotalInstant, math.Copysign(0, -1), 1),
	})
	r1, _ := st.Resources("r1")
	if r1.CPUTotalPct == nil || math.Signbit(*r1.CPUTotalPct) || math.Signbit(*r1.CPUCores[0].TotalInstant) {
		t.Fatalf("-0.0 was not normalized to +0.0: total=%v core=%v", r1.CPUTotalPct, r1.CPUCores[0].TotalInstant)
	}

	// nil / !hasSink Reconcile prunes stale state and returns nil without building snapshot.
	dev := st.getDevice("r1")
	dev.mu.Lock()
	rs := dev.stores[semantic.DomainResources].(*resourcesStore)
	evs := rs.Reconcile(dev, at(5), at(6), &applyCtx{hasSink: false})
	dev.mu.Unlock()
	if len(evs) != 0 {
		t.Fatalf("Reconcile with !hasSink returned %d events, want 0", len(evs))
	}
	if r1After, _ := st.Resources("r1"); r1After.HasData() {
		t.Fatalf("nil-sink Reconcile did not prune stale core: %+v", r1After)
	}

	// RSP nodes are preferred over linecards in selectPrimaryNodeMemory (both non-zero RAM and zero-RAM fallback).
	st.Apply([]semantic.Observation{
		resNodeMemObs("xr_rsp", "0/0/CPU0", semantic.NodeMemTotal, 8000, 1),
		resNodeMemObs("xr_rsp", "0/RSP0/CPU0", semantic.NodeMemTotal, 16000, 1),
	})
	xr, _ := st.Resources("xr_rsp")
	if xr.Memory.TotalBytes == nil || *xr.Memory.TotalBytes != 16000 {
		t.Fatalf("xr_rsp primary memory = %+v, want 16000 from 0/RSP0/CPU0", xr.Memory)
	}

	st.AddDevice(Device{Name: "xr_rsp_zero", Platform: "cisco-iosxr", Domains: []semantic.Domain{semantic.DomainResources}})
	st.Apply([]semantic.Observation{
		resNodeMemObs("xr_rsp_zero", "0/0/CPU0", semantic.NodeMemFree, 100, 1),
		resNodeMemObs("xr_rsp_zero", "0/RSP0/CPU0", semantic.NodeMemFree, 200, 1),
	})
	xrz, _ := st.Resources("xr_rsp_zero")
	if xrz.Memory.FreeBytes == nil || *xrz.Memory.FreeBytes != 200 {
		t.Fatalf("xr_rsp_zero primary memory = %+v, want 200 from 0/RSP0/CPU0", xrz.Memory)
	}
}

func TestResources_junosMemory_prefersControllerCardAndSuppressesBogusOC(t *testing.T) {
	st, sk := newResourcesStore()
	both := []semantic.Domain{semantic.DomainResources, semantic.DomainHardware}
	st.AddDevice(Device{Name: "mx1", Platform: "juniper-junos", Domains: both})
	st.AddDevice(Device{Name: "ptx1", Platform: "juniper-junos-evo", Domains: both})
	st.AddDevice(Device{Name: "acx1", Platform: "juniper-junos-acx", Domains: []semantic.Domain{semantic.DomainResources}})
	st.AddDevice(Device{Name: "mx_nohw", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainResources}})

	// 1. Before DomainHardware arrives on MX204/PTX EVO (and always on ACX5448 / hw-disabled MX),
	//    /system/memory/state must keep physical + reserved and leave used/free/utilization nil.
	st.Apply([]semantic.Observation{
		resMemObs("mx1", semantic.MemPhysical, 17_121_312_768, 1),
		resMemObs("mx1", semantic.MemReserved, 455_286_784, 1),
		resMemObs("mx1", semantic.MemUsed, 750_444_544, 1),
		resMemObs("mx1", semantic.MemFree, 8_566_444_032, 1),

		resMemObs("ptx1", semantic.MemPhysical, 65_819_136_000, 1),
		resMemObs("ptx1", semantic.MemReserved, 361_566_208, 1),
		resMemObs("ptx1", semantic.MemUsed, 33_124_339_712, 1),
		resMemObs("ptx1", semantic.MemFree, 32_333_230_080, 1),

		resMemObs("acx1", semantic.MemPhysical, 17_121_386_496, 1),
		resMemObs("acx1", semantic.MemReserved, 455_282_688, 1),
		resMemObs("acx1", semantic.MemUsed, 682_610_688, 1),
		resMemObs("acx1", semantic.MemFree, 13_331_742_720, 1),

		resMemObs("mx_nohw", semantic.MemPhysical, 17_121_312_768, 1),
		resMemObs("mx_nohw", semantic.MemUsed, 750_444_544, 1),
	})
	for _, tc := range []struct {
		dev  string
		tot  uint64
		resv *uint64
	}{
		{"mx1", 17_121_312_768, uintPtr(455_286_784)},
		{"ptx1", 65_819_136_000, uintPtr(361_566_208)},
		{"acx1", 17_121_386_496, uintPtr(455_282_688)},
		{"mx_nohw", 17_121_312_768, nil},
	} {
		r, ok := st.Resources(tc.dev)
		if !ok {
			t.Fatalf("Resources(%s) missing", tc.dev)
		}
		if r.Memory.TotalBytes == nil || *r.Memory.TotalBytes != tc.tot {
			t.Fatalf("%s TotalBytes = %v, want %d", tc.dev, r.Memory.TotalBytes, tc.tot)
		}
		if tc.resv != nil && (r.Memory.ReservedBytes == nil || *r.Memory.ReservedBytes != *tc.resv) {
			t.Fatalf("%s ReservedBytes = %v, want %d", tc.dev, r.Memory.ReservedBytes, *tc.resv)
		}
		if r.Memory.UsedBytes != nil || r.Memory.FreeBytes != nil || r.Memory.UtilizationPct != nil {
			t.Fatalf("%s must suppress bogus OC memory usage: %+v", tc.dev, r.Memory)
		}
	}

	// 2. MX204 DomainHardware delivers FPC0 (LINECARD) and Routing Engine0 (CONTROLLER_CARD):
	//    must pick Routing Engine0, ignore FPC0, and emit a live ResourcesUpdate on RE memory change.
	beforeEvents := sk.count(ResourcesUpdate)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "FPC0", Field: semantic.CompType, Str: "LINECARD", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "FPC0", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "FPC0", Field: semantic.CompMemoryAvailable, Uint: 3_321_888_768, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "FPC0", Field: semantic.CompMemoryUtilized, Uint: 630_194_176, RecvTS: at(2)},
	})
	if sk.count(ResourcesUpdate) != beforeEvents {
		t.Fatalf("non-CONTROLLER_CARD hardware update emitted unexpected ResourcesUpdate")
	}

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: at(3)},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(3)},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompMemoryAvailable, Uint: 17_179_869_184, RecvTS: at(3)},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompMemoryUtilized, Uint: 3_435_973_836, RecvTS: at(3)},
	})
	if sk.count(ResourcesUpdate) != beforeEvents+1 {
		t.Fatalf("CONTROLLER_CARD memory update did not emit ResourcesUpdate (got %d, want %d)", sk.count(ResourcesUpdate), beforeEvents+1)
	}
	mx1, _ := st.Resources("mx1")
	if mx1.Memory.TotalBytes == nil || *mx1.Memory.TotalBytes != 17_179_869_184 ||
		mx1.Memory.UsedBytes == nil || *mx1.Memory.UsedBytes != 3_435_973_836 ||
		mx1.Memory.FreeBytes == nil || *mx1.Memory.FreeBytes != 17_179_869_184-3_435_973_836 ||
		mx1.Memory.ReservedBytes != nil ||
		mx1.Memory.UtilizationPct == nil || math.Abs(*mx1.Memory.UtilizationPct-20.0) > 1e-6 {
		t.Fatalf("mx1 RE memory = %+v, want 20%% of 16GiB", mx1.Memory)
	}
	if !mx1.LastUpdate.Equal(at(3)) {
		t.Fatalf("mx1.LastUpdate = %v, want %v", mx1.LastUpdate, at(3))
	}

	// 3. PTX EVO dual-RE: RE0 is SECONDARY/ACTIVE, RE1 is PRIMARY/ACTIVE -> must pick PRIMARY RE1.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompRedundantRole, Str: "SECONDARY", RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompMemoryAvailable, Uint: 68_719_476_736, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompMemoryUtilized, Uint: 6_871_947_674, RecvTS: at(4)},

		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE1", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE1", Field: semantic.CompRedundantRole, Str: "PRIMARY", RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE1", Field: semantic.CompMemoryAvailable, Uint: 68_719_476_736, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE1", Field: semantic.CompMemoryUtilized, Uint: 12_369_505_812, RecvTS: at(4)},
	})
	ptx1, _ := st.Resources("ptx1")
	if ptx1.Memory.TotalBytes == nil || *ptx1.Memory.TotalBytes != 68_719_476_736 ||
		ptx1.Memory.UsedBytes == nil || *ptx1.Memory.UsedBytes != 12_369_505_812 ||
		ptx1.Memory.UtilizationPct == nil || math.Abs(*ptx1.Memory.UtilizationPct-18.0) > 1e-6 {
		t.Fatalf("ptx1 PRIMARY RE1 memory = %+v, want 18%% of 64GiB", ptx1.Memory)
	}

	// 3b. Dual-RE without redundant_role (MX204 style): ACTIVE beats INACTIVE regardless of name.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompOperStatus, Str: "INACTIVE", RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine1", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine1", Field: semantic.CompMemoryAvailable, Uint: 17_179_869_184, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine1", Field: semantic.CompMemoryUtilized, Uint: 5_153_960_755, RecvTS: at(4)},
	})
	mxFailover, _ := st.Resources("mx1")
	if mxFailover.Memory.UsedBytes == nil || *mxFailover.Memory.UsedBytes != 5_153_960_755 ||
		mxFailover.Memory.UtilizationPct == nil || math.Abs(*mxFailover.Memory.UtilizationPct-30.0) > 1e-6 {
		t.Fatalf("mx1 ACTIVE Routing Engine1 memory = %+v, want 30%%", mxFailover.Memory)
	}

	// 4. Overflow guard: utilized > available leaves FreeBytes nil and clamps UtilizationPct to 100.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine1", Field: semantic.CompMemoryUtilized, Uint: 20_000_000_000, RecvTS: at(5)},
	})
	mxOver, _ := st.Resources("mx1")
	if mxOver.Memory.FreeBytes != nil || mxOver.Memory.UtilizationPct == nil || *mxOver.Memory.UtilizationPct != 100.0 {
		t.Fatalf("mx1 overflow memory = %+v, want nil FreeBytes and 100%%", mxOver.Memory)
	}

	// 5. Reconcile pruning stale hardware RE falls back to null-usage OC memory and emits ResourcesUpdate.
	beforeReconcile := sk.count(ResourcesUpdate)
	st.SetStream("mx1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(10))
	st.SetStream("mx1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(11))
	mxAfterPrune, _ := st.Resources("mx1")
	if mxAfterPrune.Memory.UsedBytes != nil || mxAfterPrune.Memory.FreeBytes != nil || mxAfterPrune.Memory.UtilizationPct != nil ||
		mxAfterPrune.Memory.TotalBytes == nil || *mxAfterPrune.Memory.TotalBytes != 17_121_312_768 {
		t.Fatalf("mx1 after hardware RE prune = %+v, want OC total only with nil usage", mxAfterPrune.Memory)
	}
	if sk.count(ResourcesUpdate) != beforeReconcile+1 {
		t.Fatalf("hardware RE prune did not emit ResourcesUpdate (got %d, want %d)", sk.count(ResourcesUpdate), beforeReconcile+1)
	}
}

func TestResourcesStore_domainSnapshotSink_skipsWhenNotWantedAndCoalescesSync(t *testing.T) {
	noWS := &domainFilteredSink{wantsFull: false}
	st := New(Options{StaleAfter: 5 * time.Second}, noWS)
	st.AddDevice(Device{Name: "r1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainResources}})
	st.SetStream("r1", semantic.DomainResources, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainResources, Device: "r1", NeighborKey: "0", Field: semantic.CPUTotalInstant, Float: 15, RecvTS: at(1)},
	})
	st.SetStream("r1", semantic.DomainResources, gnmi.StreamSynced, nil, at(2))
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainResources, Device: "r1", NeighborKey: "0", Field: semantic.CPUTotalInstant, Float: 25, RecvTS: at(3)},
	})
	for _, ev := range noWS.events {
		if ev.Kind == ResourcesUpdate {
			t.Fatalf("unexpected ResourcesUpdate when WantsFullSnapshot=false: %+v", ev)
		}
	}

	ws := &domainFilteredSink{wantsFull: true}
	stWS := New(Options{StaleAfter: 5 * time.Second}, ws)
	stWS.AddDevice(Device{Name: "r1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainResources}})
	stWS.SetStream("r1", semantic.DomainResources, gnmi.StreamConnected, nil, at(0))
	for i := range 10 {
		stWS.Apply([]semantic.Observation{
			{Domain: semantic.DomainResources, Device: "r1", NeighborKey: fmt.Sprintf("%d", i), Field: semantic.CPUTotalInstant, Float: float64(i), RecvTS: at(1)},
		})
	}
	var preSync int
	for _, ev := range ws.events {
		if ev.Kind == ResourcesUpdate {
			preSync++
		}
	}
	if preSync != 0 {
		t.Fatalf("pre-sync ResourcesUpdate count = %d, want 0 (coalesced to sync)", preSync)
	}
	stWS.SetStream("r1", semantic.DomainResources, gnmi.StreamSynced, nil, at(2))
	var postSync int
	for _, ev := range ws.events {
		if ev.Kind == ResourcesUpdate {
			postSync++
		}
	}
	if postSync != 1 {
		t.Fatalf("post-sync ResourcesUpdate count = %d, want 1", postSync)
	}
}
