package state

import (
	"fmt"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func TestOptics_localPortIndex_matchesSingleOpticAcrossEdgeCasesAndScalesLinearly(t *testing.T) {
	var resolveCalls atomic.Int64
	portMap := map[string]string{
		"FPC0:PIC0:PORT0:Xcvr0": "0/0/0",    // PFE host port disambiguation (et-0/0/0 vs pfh-0/0/0)
		"FPC0:PIC0:PORT1:Xcvr0": "0/0/1",    // normal match with subinterface & digit-prefix distractor
		"FPC0:PIC0:PORT2:Xcvr0": "0/0/2",    // ambiguous two ethernetCsmacd interfaces (et-0/0/2, xe-0/0/2)
		"FPC0:PIC0:PORT3:Xcvr0": "0/0/3",    // two present optics claiming same port
		"FPC0:PIC0:PORT3":       "0/0/3",    // second present optic on 0/0/3
		"FPC0:PIC0:PORT4:Xcvr0": "0/0/4",    // present optic + hidden optic on same port -> resolves!
		"FPC0:PIC0:PORT4":       "0/0/4",    // hidden (!Present) optic on 0/0/4
		"FPC0:PIC0:PORT5:Xcvr0": "0/0/5",    // unowned port (no interface)
		"FPC0:PIC1:PORT6:Xcvr0": "0/1/6",    // breakout port (xe-0/1/6:0..3) -> unresolved
		"FPC0:PIC0:PORT7:Xcvr0": "slot-a/7", // port containing delimiter -> fallback path
		"RAW-UNMAPPED":          "",         // TransceiverPort returns false
	}
	for i := 10; i < 40; i++ {
		portMap[fmt.Sprintf("FPC0:PIC0:PORT%d:Xcvr0", i)] = fmt.Sprintf("0/0/%d", i)
	}

	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
	st.AddDevice(Device{
		Name:     "ptx01",
		Platform: "juniper-junos",
		Domains:  []semantic.Domain{semantic.DomainInterface, semantic.DomainOptics},
		TransceiverPort: func(c string) (string, bool) {
			resolveCalls.Add(1)
			p, ok := portMap[c]
			return p, ok && p != ""
		},
	})

	var ifObs []semantic.Observation
	addIface := func(name, ifType string) {
		ifObs = append(ifObs,
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainInterface, Interface: name, Field: semantic.IfType, Str: ifType, RecvTS: at(1)},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainInterface, Interface: name, Field: semantic.OperStatus, Str: "UP", RecvTS: at(1)},
		)
	}
	addIface("et-0/0/0", "ethernetCsmacd")
	addIface("pfh-0/0/0", "other")
	addIface("et-0/0/1", "ethernetCsmacd")
	addIface("et-0/0/1.0", "l2vlan")
	addIface("et-10/0/1", "ethernetCsmacd")
	addIface("et-0/0/2", "ethernetCsmacd")
	addIface("xe-0/0/2", "ethernetCsmacd")
	addIface("et-0/0/3", "ethernetCsmacd")
	addIface("et-0/0/4", "ethernetCsmacd")
	for lane := range 4 {
		addIface(fmt.Sprintf("xe-0/1/6:%d", lane), "ethernetCsmacd")
	}
	addIface("et-slot-a/7", "ethernetCsmacd")
	for i := 10; i < 40; i++ {
		addIface(fmt.Sprintf("et-0/0/%d", i), "ethernetCsmacd")
	}
	st.Apply(ifObs)

	var opObs []semantic.Observation
	addPresent := func(comp string, power float64) {
		opObs = append(opObs,
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(2)},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticRxPower, Float: power, RecvTS: at(2), Extra: &semantic.Scope{Channel: 0}},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticRxPower, Float: power - 0.5, RecvTS: at(2), Extra: &semantic.Scope{Channel: 1}},
		)
	}
	for _, comp := range []string{
		"FPC0:PIC0:PORT0:Xcvr0",
		"FPC0:PIC0:PORT1:Xcvr0",
		"FPC0:PIC0:PORT2:Xcvr0",
		"FPC0:PIC0:PORT3:Xcvr0",
		"FPC0:PIC0:PORT3",
		"FPC0:PIC0:PORT4:Xcvr0",
		"FPC0:PIC0:PORT5:Xcvr0",
		"FPC0:PIC1:PORT6:Xcvr0",
		"FPC0:PIC0:PORT7:Xcvr0",
		"RAW-UNMAPPED",
	} {
		addPresent(comp, -2.0)
	}
	// Hidden optic claiming 0/0/4 must NOT make PORT4:Xcvr0 ambiguous.
	opObs = append(opObs,
		semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT4", Field: semantic.OpticFormFactor, Str: "QSFP28", RecvTS: at(2)},
	)
	for i := 10; i < 40; i++ {
		addPresent(fmt.Sprintf("FPC0:PIC0:PORT%d:Xcvr0", i), -3.0)
	}
	// Native DOM overlay on et-0/0/1 (tests overlay branch alongside no-overlay optics).
	opObs = append(opObs,
		semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticRxLowAlarmThreshold, Float: -14.0, RecvTS: at(2), Extra: &semantic.Scope{Channel: -1, ByInterface: true}},
		semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticRxLOS, Bool: true, RecvTS: at(2), Extra: &semantic.Scope{Channel: 0, ByInterface: true}},
	)
	st.Apply(opObs)

	resolveCalls.Store(0)
	got, ok := st.Optics("ptx01")
	calls := resolveCalls.Load()
	if !ok || len(got) != 40 {
		t.Fatalf("Optics(ptx01) = (%d, %v); want (40, true)", len(got), ok)
	}

	// Verify exact equivalence against per-component single-optic oracle (opticInterface + snapshotOptic).
	dev := st.getDevice("ptx01")
	dev.mu.RLock()
	os := domainStoreOf[*opticsStore](dev, semantic.DomainOptics)
	byComp := make(map[string]Optic, len(got))
	for _, op := range got {
		byComp[op.Component] = op
	}
	for comp, ent := range os.optics {
		if !ent.Present {
			continue
		}
		want := os.snapshotOptic(dev, ent)
		actual, found := byComp[comp]
		if !found {
			dev.mu.RUnlock()
			t.Fatalf("missing present optic %s in Optics()", comp)
		}
		if !reflect.DeepEqual(actual, want) {
			dev.mu.RUnlock()
			t.Fatalf("optic %s mismatch:\ngot:  %+v\nwant: %+v", comp, actual, want)
		}
	}
	dev.mu.RUnlock()

	// Spot-check key edge-case resolutions.
	wantIface := map[string]string{
		"FPC0:PIC0:PORT0:Xcvr0": "et-0/0/0",
		"FPC0:PIC0:PORT1:Xcvr0": "et-0/0/1",
		"FPC0:PIC0:PORT2:Xcvr0": "FPC0:PIC0:PORT2:Xcvr0",
		"FPC0:PIC0:PORT3:Xcvr0": "FPC0:PIC0:PORT3:Xcvr0",
		"FPC0:PIC0:PORT3":       "FPC0:PIC0:PORT3",
		"FPC0:PIC0:PORT4:Xcvr0": "et-0/0/4",
		"FPC0:PIC0:PORT5:Xcvr0": "FPC0:PIC0:PORT5:Xcvr0",
		"FPC0:PIC1:PORT6:Xcvr0": "FPC0:PIC1:PORT6:Xcvr0",
		"FPC0:PIC0:PORT7:Xcvr0": "et-slot-a/7",
		"RAW-UNMAPPED":          "RAW-UNMAPPED",
	}
	for comp, iface := range wantIface {
		if byComp[comp].Interface != iface {
			t.Errorf("%s resolved to %q; want %q", comp, byComp[comp].Interface, iface)
		}
	}

	// Regression guard: local per-read index must resolve in O(optics) TransceiverPort calls,
	// not O(optics^2). Allow 1 fallback call for delimiter-containing PORT7.
	if maxCalls := int64(len(got) + 2); calls > maxCalls {
		t.Fatalf("Optics() invoked TransceiverPort %d times for %d optics; want <= %d (O(N))", calls, len(got), maxCalls)
	}
}

func TestOptics_portSuffixAndUnmappedPortIndexEdgeCases(t *testing.T) {
	for _, tc := range []struct {
		in     string
		want   string
		wantOK bool
	}{
		{"et-0/0/1", "0/0/1", true},
		{"TenGigE0/0/0/3", "0/0/0/3", true},
		{"lo", "", false},
		{"12345", "", false},
		{"", "", false},
	} {
		got, ok := portSuffix(tc.in)
		if got != tc.want || ok != tc.wantOK {
			t.Errorf("portSuffix(%q) = (%q, %v); want (%q, %v)", tc.in, got, ok, tc.want, tc.wantOK)
		}
	}
	// Device with TransceiverPort that maps no present optics returns all optics under component names.
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{
		Name:            "dev",
		Platform:        "juniper-junos",
		Domains:         []semantic.Domain{semantic.DomainInterface, semantic.DomainOptics},
		TransceiverPort: func(string) (string, bool) { return "", false },
	})
	st.Apply([]semantic.Observation{
		{Device: "dev", Domain: semantic.DomainOptics, Interface: "Xcvr0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(1)},
	})
	ops, ok := st.Optics("dev")
	if !ok || len(ops) != 1 || ops[0].Interface != "Xcvr0" {
		t.Fatalf("Optics(dev) = (%+v, %v); want [Xcvr0]", ops, ok)
	}
}

func TestOptics_localPortIndex_concurrentReadsAndWritesRaceSafe(t *testing.T) {
	st, _ := newJunosStore()
	for i := range 20 {
		sampleBoth(st, fmt.Sprintf("et-0/0/%d", i), 1, 1, 0)
	}
	st.Apply([]semantic.Observation{
		optic("FPC0:PIC0:PORT0:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 1),
		optic("FPC0:PIC0:PORT1:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 1),
		optic("FPC0:PIC0:PORT2:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 1),
	})

	var wg sync.WaitGroup
	for g := range 4 {
		wg.Go(func() {
			for iter := range 100 {
				if g%2 == 0 {
					st.Apply([]semantic.Observation{
						optic("FPC0:PIC0:PORT1:Xcvr0", semantic.OpticRxPower, 0, "", -2.0-float64(iter%5)*0.1, false, float64(2+iter)),
						{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.OpticRxLOS, Bool: iter%2 == 0, RecvTS: at(float64(2 + iter)), Extra: &semantic.Scope{Channel: 0, ByInterface: true}},
					})
				} else {
					ops, ok := st.Optics("leaf01")
					if !ok || len(ops) < 3 {
						t.Errorf("Optics() = (%d, %v)", len(ops), ok)
						return
					}
					_ = st.AllOptics()
				}
			}
		})
	}
	wg.Wait()
}

func TestOptics_domTemperatureVoltageFECAndCDRLOL(t *testing.T) {
	st, sk := newJunosStore()
	sampleBoth(st, "et-0/0/1", 1, 1, 0)
	sk.reset()

	// Empty/absent cage with zero temp/voltage and NOT_PRESENT stays hidden.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT0:Xcvr0", Field: semantic.OpticPresent, Str: "NOT_PRESENT", RecvTS: at(1)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT0:Xcvr0", Field: semantic.OpticTemperatureC, Float: 0, RecvTS: at(1)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT0:Xcvr0", Field: semantic.OpticSupplyVoltage, Float: 0, RecvTS: at(1)},
	})
	if ops, _ := st.Optics("leaf01"); len(ops) != 0 {
		t.Fatalf("empty cage leaked into Optics(): %+v", ops)
	}
	if sk.count(OpticUpdate) != 0 {
		t.Fatalf("empty cage emitted OpticUpdate: %+v", sk.events)
	}

	// Junos native overlay arrives before PRESENT (module_temp + per-lane FEC).
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.OpticTemperatureC, Float: 31.1, RecvTS: at(1), Extra: &semantic.Scope{ByInterface: true, Channel: -1}},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.OpticLaneFECCorrectedBits, Uint: 500, RecvTS: at(1), Extra: &semantic.Scope{ByInterface: true, Channel: 0}},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.OpticLaneFECUncorrectableBlocks, Uint: 0, RecvTS: at(1), Extra: &semantic.Scope{ByInterface: true, Channel: 0}},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.OpticLaneFECCorrectedBits, Uint: 734, RecvTS: at(1), Extra: &semantic.Scope{ByInterface: true, Channel: 1}},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.OpticLaneFECUncorrectableBlocks, Uint: 2, RecvTS: at(1), Extra: &semantic.Scope{ByInterface: true, Channel: 1}},
	})

	// OC transceiver leaves + RxCDRLOL arrive on component FPC0:PIC0:PORT1:Xcvr0.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(2)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticSupplyVoltage, Float: 3.26, RecvTS: at(2)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFECMode, Str: "FEC_ENABLED", RecvTS: at(2)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFECStatus, Str: "FEC_STATUS_LOCKED", RecvTS: at(2)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFECCorrectedBits, Uint: 1234, RecvTS: at(2)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFECUncorrectableBlocks, Uint: 2, RecvTS: at(2)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFaultCondition, Bool: false, RecvTS: at(2)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxLowAlarmThreshold, Float: -14.0, RecvTS: at(2)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxCDRLOL, Bool: false, RecvTS: at(2), Extra: &semantic.Scope{Channel: 0}},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxCDRLOL, Bool: true, RecvTS: at(2), Extra: &semantic.Scope{Channel: 1}},
	})

	o, ok := st.Optic("leaf01", "et-0/0/1")
	if !ok {
		t.Fatal("et-0/0/1 optic missing")
	}
	if o.TemperatureC == nil || *o.TemperatureC != 31.1 {
		t.Errorf("TemperatureC = %v, want 31.1", o.TemperatureC)
	}
	if o.SupplyVoltageV == nil || *o.SupplyVoltageV != 3.26 {
		t.Errorf("SupplyVoltageV = %v, want 3.26", o.SupplyVoltageV)
	}
	if o.FECMode != "FEC_ENABLED" || o.FECStatus != "FEC_STATUS_LOCKED" {
		t.Errorf("FEC mode/status = %q/%q", o.FECMode, o.FECStatus)
	}
	if o.FECCorrectedBits == nil || *o.FECCorrectedBits != 1234 || o.FECUncorrectableBlocks == nil || *o.FECUncorrectableBlocks != 2 {
		t.Errorf("FEC counts = %v/%v, want 1234/2", o.FECCorrectedBits, o.FECUncorrectableBlocks)
	}
	if o.FaultCondition == nil || *o.FaultCondition {
		t.Errorf("FaultCondition = %v, want false", o.FaultCondition)
	}
	if len(o.Channels) != 2 {
		t.Fatalf("len(Channels) = %d, want 2", len(o.Channels))
	}
	c0, c1 := o.Channels[0], o.Channels[1]
	if c0.RxCDRLOL == nil || *c0.RxCDRLOL || c0.FECCorrectedBits == nil || *c0.FECCorrectedBits != 500 || c0.FECUncorrectableBlocks == nil || *c0.FECUncorrectableBlocks != 0 {
		t.Errorf("channel 0 = %+v", c0)
	}
	if c1.RxCDRLOL == nil || !*c1.RxCDRLOL || c1.FECCorrectedBits == nil || *c1.FECCorrectedBits != 734 || c1.FECUncorrectableBlocks == nil || *c1.FECUncorrectableBlocks != 2 {
		t.Errorf("channel 1 = %+v", c1)
	}

	// Deep-copy check: mutating snapshot pointers must not affect store state.
	*o.TemperatureC = 999
	*o.SupplyVoltageV = 999
	*o.FECCorrectedBits = 999
	*o.FECUncorrectableBlocks = 999
	*o.FaultCondition = true
	*o.Thresholds.RxLowAlarmDBm = 999
	*o.Channels[0].RxCDRLOL = true
	*o.Channels[0].FECCorrectedBits = 999
	fresh, _ := st.Optic("leaf01", "et-0/0/1")
	if *fresh.TemperatureC != 31.1 || *fresh.SupplyVoltageV != 3.26 || *fresh.FECCorrectedBits != 1234 ||
		*fresh.FECUncorrectableBlocks != 2 || *fresh.FaultCondition || *fresh.Thresholds.RxLowAlarmDBm != -14.0 ||
		*fresh.Channels[0].RxCDRLOL || *fresh.Channels[0].FECCorrectedBits != 500 {
		t.Fatalf("snapshot mutation leaked into store: %+v", fresh)
	}

	// Live DOM temperature overlay update emits OpticUpdate and refreshes snapshot.
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.OpticTemperatureC, Float: 33.5, RecvTS: at(3), Extra: &semantic.Scope{ByInterface: true, Channel: -1}},
	})
	if sk.count(OpticUpdate) != 1 || *sk.events[len(sk.events)-1].Optic.TemperatureC != 33.5 {
		t.Fatalf("live temp overlay events = %+v", sk.events)
	}

	// Leaf deletes clear the fields cleanly.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.OpticTemperatureC, Delete: true, RecvTS: at(4), Extra: &semantic.Scope{ByInterface: true, Channel: -1}},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.OpticLaneFECCorrectedBits, Delete: true, RecvTS: at(4), Extra: &semantic.Scope{ByInterface: true, Channel: 0}},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.OpticLaneFECUncorrectableBlocks, Delete: true, RecvTS: at(4), Extra: &semantic.Scope{ByInterface: true, Channel: 1}},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticSupplyVoltage, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFECMode, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFECStatus, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFECCorrectedBits, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFECUncorrectableBlocks, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFaultCondition, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxCDRLOL, Delete: true, RecvTS: at(4), Extra: &semantic.Scope{Channel: 1}},
	})
	afterDel, _ := st.Optic("leaf01", "et-0/0/1")
	if afterDel.TemperatureC != nil || afterDel.SupplyVoltageV != nil || afterDel.FECMode != "" || afterDel.FECStatus != "" ||
		afterDel.FECCorrectedBits != nil || afterDel.FECUncorrectableBlocks != nil || afterDel.FaultCondition != nil ||
		afterDel.Channels[0].FECCorrectedBits != nil || afterDel.Channels[1].FECUncorrectableBlocks != nil || afterDel.Channels[1].RxCDRLOL != nil {
		t.Fatalf("after deletes = %+v", afterDel)
	}
}

func TestOptics_strayLeafDeleteDoesNotCreateGhostEntityOrChannel(t *testing.T) {
	st, sk := newJunosStore()
	sampleBoth(st, "et-0/0/1", 1, 1, 0)
	sk.reset()

	// 1. Stray leaf delete for an unknown component must NOT materialize an empty opticEntity.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT9:Xcvr0", Field: semantic.OpticRxPower, Delete: true, RecvTS: at(1), Extra: &semantic.Scope{Channel: 0}},
	})
	dev := st.getDevice("leaf01")
	dev.mu.RLock()
	os := dev.stores[semantic.DomainOptics].(*opticsStore)
	_, hasGhostOp := os.optics["FPC0:PIC0:PORT9:Xcvr0"]
	dev.mu.RUnlock()
	if hasGhostOp || sk.count(OpticUpdate) != 0 {
		t.Fatalf("stray delete materialized ghost opticEntity (%v) or emitted events (%+v)", hasGhostOp, sk.events)
	}

	// 2. Stray channel leaf delete on an existing PRESENT component must NOT create a ghost OpticChannel.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(2)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxPower, Float: -2.0, RecvTS: at(2), Extra: &semantic.Scope{Channel: 0}},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxPower, Delete: true, RecvTS: at(3), Extra: &semantic.Scope{Channel: 3}},
	})
	o, ok := st.Optic("leaf01", "et-0/0/1")
	if !ok {
		t.Fatal("et-0/0/1 optic missing")
	}
	if len(o.Channels) != 1 || o.Channels[0].Index != 0 {
		t.Fatalf("stray channel delete created ghost channel: %+v", o.Channels)
	}
}

func TestOpticsStore_domainSnapshotSink_skipsRoutinePowerAndCoalescesSync(t *testing.T) {
	noWS := &domainFilteredSink{wantsFull: false}
	st := New(Options{StaleAfter: 5 * time.Second}, noWS)
	st.AddDevice(Device{Name: "ptx1", Platform: "juniper-junos-evo", Domains: []semantic.Domain{semantic.DomainOptics}})
	st.SetStream("ptx1", semantic.DomainOptics, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "FPC0:PIC0:PORT0:Xcvr0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(1)}})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "FPC0:PIC0:PORT0:Xcvr0", Field: semantic.OpticRxPower, Float: -1.5, Extra: &semantic.Scope{Channel: 0}, RecvTS: at(1)}})
	countOptics := func() int {
		n := 0
		for _, ev := range noWS.events {
			if ev.Kind == OpticUpdate {
				n++
			}
		}
		return n
	}
	if got := countOptics(); got != 0 {
		t.Fatalf("pre-sync OpticUpdate = %d, want 0 (coalesced to sync)", got)
	}
	st.SetStream("ptx1", semantic.DomainOptics, gnmi.StreamSynced, nil, at(2))
	if got := countOptics(); got != 1 {
		t.Fatalf("post-sync OpticUpdate = %d, want 1", got)
	}
	// Post-sync routine optical power updates must NOT emit OpticUpdate when wantsFull=false.
	st.Apply([]semantic.Observation{{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "FPC0:PIC0:PORT0:Xcvr0", Field: semantic.OpticRxPower, Float: -1.8, Extra: &semantic.Scope{Channel: 0}, RecvTS: at(3)}})
	if got := countOptics(); got != 1 {
		t.Fatalf("routine power sample emitted OpticUpdate when wantsFull=false: got %d, want 1", got)
	}
	// Newly present transceiver post-sync MUST emit OpticUpdate for journal appearance tracking.
	st.Apply([]semantic.Observation{{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(4)}})
	if got := countOptics(); got != 2 {
		t.Fatalf("newly present optic did not emit OpticUpdate: got %d, want 2", got)
	}
}

func TestOpticsStore_lazyPortIndex_domAndOpticScaleO1AndPreserveDuplicateDisambiguation(t *testing.T) {
	var resolveCalls atomic.Int64
	tp := func(comp string) (string, bool) {
		resolveCalls.Add(1)
		var fpc, pic, port int
		if _, err := fmt.Sscanf(comp, "FPC%d:PIC%d:PORT%d:Xcvr", &fpc, &pic, &port); err == nil {
			return fmt.Sprintf("%d/%d/%d", fpc, pic, port), true
		}
		return "", false
	}
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{
		Name: "ptx1", Platform: "juniper-junos-evo", TransceiverPort: tp,
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainOptics},
	})
	for i := range 32 {
		iface := fmt.Sprintf("et-0/0/%d", i)
		comp := fmt.Sprintf("FPC0:PIC0:PORT%d:Xcvr0", i)
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "ptx1", Interface: iface, Field: semantic.IfType, Str: "ethernetCsmacd", RecvTS: at(1)},
			{Domain: semantic.DomainOptics, Device: "ptx1", Interface: comp, Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(1)},
		})
	}
	// Warm the lazy index with one DOM leaf.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/5", Field: semantic.OpticTemperatureC, Float: 35.0, Extra: &semantic.Scope{ByInterface: true, Channel: -1}, RecvTS: at(2)},
	})
	resolveCalls.Store(0)
	// Subsequent DOM updates and Store.Optic lookups must resolve in O(1) with 0 TransceiverPort calls.
	for i := range 32 {
		iface := fmt.Sprintf("et-0/0/%d", i)
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainOptics, Device: "ptx1", Interface: iface, Field: semantic.OpticTemperatureC, Float: 36.0, Extra: &semantic.Scope{ByInterface: true, Channel: -1}, RecvTS: at(3)},
		})
		if o, ok := st.Optic("ptx1", iface); !ok || o.TemperatureC == nil || *o.TemperatureC != 36.0 {
			t.Fatalf("Optic(%s) = (%+v, %v), want temp=36.0", iface, o, ok)
		}
	}
	if calls := resolveCalls.Load(); calls != 0 {
		t.Fatalf("TransceiverPort called %d times across 32 cached DOM+Optic lookups, want 0", calls)
	}
	// Adding a second present component claiming the same port 0/0/5 must disambiguate both (neither claims et-0/0/5).
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "FPC0:PIC0:PORT5:Xcvr1", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(4)},
	})
	if _, ok := st.Optic("ptx1", "et-0/0/5"); ok {
		t.Fatalf("duplicate present components on port 0/0/5 must not resolve et-0/0/5")
	}
}

func TestOpticsStore_LitThenDarkFiber_ClearsStalePower(t *testing.T) {
	st, _ := newJunosStore()
	sampleBoth(st, "et-0/0/1", 1, 1, 0)

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(1)},
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxPower, Float: -4.2, Extra: &semantic.Scope{Channel: 1}, RecvTS: at(1)},
	})
	lit, ok := st.Optic("leaf01", "et-0/0/1")
	if !ok || len(lit.Channels) != 1 || lit.Channels[0].RxPowerDBm == nil || *lit.Channels[0].RxPowerDBm != -4.2 {
		t.Fatalf("before dark fiber: (%+v, ok=%v), want RxPowerDBm=-4.2", lit, ok)
	}

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxPower, Delete: true, Extra: &semantic.Scope{Channel: 1}, RecvTS: at(2)},
	})
	dark, ok := st.Optic("leaf01", "et-0/0/1")
	if !ok || len(dark.Channels) != 1 || dark.Channels[0].RxPowerDBm != nil {
		t.Fatalf("after dark fiber: (%+v, ok=%v), want RxPowerDBm=nil (no stale -4.2)", dark, ok)
	}
}

func TestOpticsStore_SetChannelLeaf_SingleAlloc(t *testing.T) {
	ch := &OpticChannel{Index: 0}
	rxObs := semantic.Observation{Field: semantic.OpticRxPower, Float: -3.5}
	txObs := semantic.Observation{Field: semantic.OpticTxPower, Float: -1.2}
	biasObs := semantic.Observation{Field: semantic.OpticBias, Float: 42.0}
	losObs := semantic.Observation{Field: semantic.OpticRxLOS, Bool: false}
	fecObs := semantic.Observation{Field: semantic.OpticLaneFECCorrectedBits, Uint: 100}

	// Prime pointers (nil -> value allocates once per field).
	setOpticChannelLeaf(ch, rxObs)
	setOpticChannelLeaf(ch, txObs)
	setOpticChannelLeaf(ch, biasObs)
	setOpticChannelLeaf(ch, losObs)
	setOpticChannelLeaf(ch, fecObs)

	origRx, origTx, origBias := ch.RxPowerDBm, ch.TxPowerDBm, ch.BiasMA
	origLOS, origFEC := ch.RxLOS, ch.FECCorrectedBits

	allocs := testing.AllocsPerRun(200, func() {
		rxObs.Float -= 0.01
		txObs.Float -= 0.01
		biasObs.Float += 0.1
		losObs.Bool = !losObs.Bool
		fecObs.Uint++
		setOpticChannelLeaf(ch, rxObs)
		setOpticChannelLeaf(ch, txObs)
		setOpticChannelLeaf(ch, biasObs)
		setOpticChannelLeaf(ch, losObs)
		setOpticChannelLeaf(ch, fecObs)
	})
	if allocs != 0 {
		t.Fatalf("steady-state setOpticChannelLeaf allocs = %.1f, want 0", allocs)
	}
	if ch.RxPowerDBm != origRx || ch.TxPowerDBm != origTx || ch.BiasMA != origBias ||
		ch.RxLOS != origLOS || ch.FECCorrectedBits != origFEC {
		t.Fatal("steady-state setOpticChannelLeaf reallocated pointers instead of mutating in place")
	}

	// Dark-fiber Delete: true still clears to nil and subsequent nil -> value allocates a fresh pointer.
	setOpticChannelLeaf(ch, semantic.Observation{Field: semantic.OpticRxPower, Delete: true})
	setOpticChannelLeaf(ch, semantic.Observation{Field: semantic.OpticTxPower, Delete: true})
	setOpticChannelLeaf(ch, semantic.Observation{Field: semantic.OpticBias, Delete: true})
	if ch.RxPowerDBm != nil || ch.TxPowerDBm != nil || ch.BiasMA != nil {
		t.Fatalf("dark-fiber Delete did not clear optical power/bias fields: %+v", ch)
	}
	setOpticChannelLeaf(ch, semantic.Observation{Field: semantic.OpticRxPower, Float: -4.0})
	if ch.RxPowerDBm == nil || *ch.RxPowerDBm != -4.0 {
		t.Fatalf("re-lit RxPowerDBm = %v, want -4.0", ch.RxPowerDBm)
	}
}

func TestOpticsStore_ThresholdsAndVoltage_NonFiniteDeleteClearsStaleValues(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
	st.AddDevice(Device{Name: "leaf01", Domains: []semantic.Domain{semantic.DomainOptics}})
	obs := func(f semantic.Field, v float64, del bool, ts float64) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "Ethernet1", Field: f, Float: v, Delete: del, RecvTS: at(ts)}
	}
	present := obs(semantic.OpticPresent, 0, false, 1)
	present.Str = "PRESENT"
	st.Apply([]semantic.Observation{
		present,
		obs(semantic.OpticSupplyVoltage, 3.3, false, 1),
		obs(semantic.OpticTemperatureC, 40.0, false, 1),
		obs(semantic.OpticRxLowAlarmThreshold, -12.0, false, 1),
	})
	op, ok := st.Optic("leaf01", "Ethernet1")
	if !ok || op.SupplyVoltageV == nil || op.TemperatureC == nil || op.Thresholds == nil {
		t.Fatalf("setup: (%+v, ok=%v), want voltage, temperature and thresholds set", op, ok)
	}

	st.Apply([]semantic.Observation{
		obs(semantic.OpticSupplyVoltage, 0, true, 2),
		obs(semantic.OpticTemperatureC, 0, true, 2),
		obs(semantic.OpticRxLowAlarmThreshold, 0, true, 2),
	})
	op, ok = st.Optic("leaf01", "Ethernet1")
	if !ok || op.SupplyVoltageV != nil || op.TemperatureC != nil || op.Thresholds != nil {
		t.Fatalf("after delete: (%+v, ok=%v), want all three cleared", op, ok)
	}
}
