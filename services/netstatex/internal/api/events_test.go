package api

import (
	"fmt"
	"math"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func leaf01() state.Device {
	return state.Device{Name: "leaf01", Platform: "arista-eos", Address: "192.0.2.1:6030", Capacity: func(string) (uint64, bool) { return 0, false }, PerInterfaceStaleness: true,
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainOptics, semantic.DomainISIS}}
}

func journalStore(capacity int) (*Journal, *state.Store) {
	j := NewJournal(capacity)
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, j)
	st.AddDevice(leaf01())
	return j, st
}

func ifObs(iface string, f semantic.Field, u uint64, s string, sec int) semantic.Observation {
	ts := t0.Add(time.Duration(sec) * time.Second)
	return semantic.Observation{Domain: semantic.DomainInterface, Device: "leaf01", Interface: iface, Field: f, Uint: u, Str: s, DeviceTS: ts, RecvTS: ts}
}

func kinds(p Page) []string {
	out := make([]string, 0, len(p.Events))
	for _, e := range p.Events {
		out = append(out, e.Type+":"+e.Change+":"+e.Field+":"+e.From+">"+e.To)
	}
	return out
}

func TestJournal_recordsTransitionsNotSamples(t *testing.T) {
	j, st := journalStore(100)
	st.Apply([]semantic.Observation{ifObs("Ethernet1", semantic.RxOctets, 100, "", 0)})   // domain UNKNOWN→LIVE, interface appears
	st.Apply([]semantic.Observation{ifObs("Ethernet1", semantic.RxOctets, 200, "", 1)})   // a sample: nothing
	st.Apply([]semantic.Observation{ifObs("Ethernet1", semantic.OperStatus, 0, "UP", 2)}) // learned, not changed
	st.Apply([]semantic.Observation{ifObs("Ethernet1", semantic.OperStatus, 0, "DOWN", 3)})
	st.Tick(t0.Add(10 * time.Second)) // interface domain stale: device transition + interface telemetry transition
	want := []string{
		"device:changed:telemetry_state:UNKNOWN>LIVE",
		"interface:appeared:oper_state:>",
		"interface:changed:oper_state:UP>DOWN",
		"device:changed:telemetry_state:LIVE>STALE",
		"interface:changed:telemetry_state:LIVE>STALE",
	}
	got := kinds(j.Since(0, "", 100))
	if len(got) != len(want) {
		t.Fatalf("entries:\n got %v\nwant %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("entry %d: got %s want %s (all: %v)", i, got[i], want[i], got)
		}
	}
	p := j.Since(0, "", 100)
	if p.Events[0].Seq != 1 || p.Events[4].Seq != 5 || p.Oldest != 1 || p.Newest != 5 || p.Gap {
		t.Fatalf("page = %+v", p)
	}
	if e := p.Events[1]; e.Device != "leaf01" || e.Interface != "Ethernet1" || !e.Timestamp.Equal(t0) {
		t.Fatalf("interface entry = %+v", e)
	}
	if e := p.Events[0]; e.Domain != "interface" {
		t.Fatalf("device entry = %+v", e)
	}
}

func TestJournal_lldpAndRemoval(t *testing.T) {
	j, st := journalStore(100)
	l := func(f semantic.Field, s string, sec int) semantic.Observation {
		ts := t0.Add(time.Duration(sec) * time.Second)
		return semantic.Observation{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "3", Field: f, Str: s, DeviceTS: ts, RecvTS: ts}
	}
	st.Apply([]semantic.Observation{l(semantic.LLDPChassisID, "aa", 0), l(semantic.LLDPPortID, "Ethernet9", 0)})
	st.Apply([]semantic.Observation{l(semantic.LLDPSystemName, "spine", 1)})
	st.Apply([]semantic.Observation{l(semantic.LLDPSystemName, "spine", 2)}) // refresh without change: nothing
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "3", Delete: true, RecvTS: t0.Add(3 * time.Second)}})
	st.Apply([]semantic.Observation{ifObs("Ethernet2", semantic.RxOctets, 1, "", 4)})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet2", Delete: true, RecvTS: t0.Add(5 * time.Second)}})
	st.RemoveDevice("leaf01", t0.Add(6*time.Second))
	got := kinds(j.Since(0, "", 100))
	want := []string{
		"device:changed:telemetry_state:UNKNOWN>LIVE", // lldp domain
		"lldp:appeared::>", "lldp:changed::>", "lldp:disappeared::>",
		"device:changed:telemetry_state:UNKNOWN>LIVE", // interface domain
		"interface:appeared:oper_state:>", "interface:removed::>",
		"device:removed::>",
	}
	if len(got) != len(want) {
		t.Fatalf("entries:\n got %v\nwant %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("entry %d: got %s want %s", i, got[i], want[i])
		}
	}
	if e := j.Since(0, "", 100).Events[1]; e.NeighborID != "aa|Ethernet9" || e.Interface != "Ethernet1" {
		t.Fatalf("lldp entry = %+v", e)
	}
}

// Two LLDP agents sharing one identity flip a neighbour's attributes for as long
// as both run: the journal says so once when it starts and once when it ends.
func TestJournal_lldpUnstable_oneEntryInOneEntryOut(t *testing.T) {
	j, st := journalStore(100)
	l := func(f semantic.Field, s string, sec int) semantic.Observation {
		ts := t0.Add(time.Duration(sec) * time.Second)
		return semantic.Observation{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "3", Field: f, Str: s, DeviceTS: ts, RecvTS: ts}
	}
	name := func(v string, sec int) { st.Apply([]semantic.Observation{l(semantic.LLDPSystemName, v, sec)}) }
	st.Apply([]semantic.Observation{l(semantic.LLDPChassisID, "aa", 0), l(semantic.LLDPPortID, "aa", 0)})
	name("nic-firmware", 1)
	name("host", 5)
	name("nic-firmware", 30) // back to what it just left
	for sec := 35; sec < 300; sec += 30 {
		name("host", sec)
		name("nic-firmware", sec+25)
	}
	st.Tick(t0.Add(601 * time.Second)) // five quiet minutes after the last flip at 300 s
	got := kinds(j.Since(0, "", 100))
	want := []string{
		"device:changed:telemetry_state:UNKNOWN>LIVE",
		"lldp:appeared::>", "lldp:changed::>", "lldp:changed::>",
		"lldp:changed:unstable:false>true",
		"lldp:changed:unstable:true>false",
	}
	if len(got) != len(want) {
		t.Fatalf("entries:\n got %v\nwant %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("entry %d: got %s want %s", i, got[i], want[i])
		}
	}
}

func TestJournal_optics_appearAndRemoveOnly(t *testing.T) {
	j, st := journalStore(100)
	o := func(f semantic.Field, s string, sec int) semantic.Observation {
		ts := t0.Add(time.Duration(sec) * time.Second)
		return semantic.Observation{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "Ethernet1", Field: f, Str: s, DeviceTS: ts, RecvTS: ts}
	}
	st.Apply([]semantic.Observation{o(semantic.OpticPresent, "PRESENT", 0)})
	st.Apply([]semantic.Observation{o(semantic.OpticVendor, "Arista", 1)}) // an attribute or a sample: nothing
	st.Apply([]semantic.Observation{o(semantic.OpticPresent, "NOT_PRESENT", 2)})
	st.Apply([]semantic.Observation{o(semantic.OpticPresent, "PRESENT", 3)})
	got := kinds(j.Since(0, "", 100))
	want := []string{
		"device:changed:telemetry_state:UNKNOWN>LIVE", // optics domain
		"optic:appeared::>", "optic:removed::>", "optic:appeared::>",
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("entries:\n got %v\nwant %v", got, want)
	}
	if e := j.Since(0, "", 100).Events[1]; e.Interface != "Ethernet1" || e.Device != "leaf01" || e.Domain != "" {
		t.Fatalf("optic entry = %+v", e)
	}
	if e := j.Since(0, "", 100).Events[0]; e.Domain != "optics" {
		t.Fatalf("device entry = %+v", e)
	}
}

func TestJournal_isisAppearChangeDisappear(t *testing.T) {
	j, st := journalStore(100)
	adj := func(s string, sec int) semantic.Observation {
		ts := t0.Add(time.Duration(sec) * time.Second)
		return semantic.Observation{Domain: semantic.DomainISIS, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "0000.0000.0001", Extra: &semantic.Scope{Level: 2}, Field: semantic.ISISAdjState, Str: s, DeviceTS: ts, RecvTS: ts}
	}
	st.Apply([]semantic.Observation{adj("UP", 0)})
	// A plain leaf update (no adjacency-state change) must not journal: the
	// entries below pin that it is skipped.
	st.Apply([]semantic.Observation{{Domain: semantic.DomainISIS, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "0000.0000.0001", Extra: &semantic.Scope{Level: 2},
		Field: semantic.ISISAdjType, Str: "POINT_TO_POINT", DeviceTS: t0.Add(500 * time.Millisecond), RecvTS: t0.Add(500 * time.Millisecond)}})
	st.Apply([]semantic.Observation{adj("INIT", 1)})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainISIS, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "0000.0000.0001", Extra: &semantic.Scope{Level: 2}, Delete: true, RecvTS: t0.Add(2 * time.Second)}})
	got := kinds(j.Since(0, "", 100))
	want := []string{
		"device:changed:telemetry_state:UNKNOWN>LIVE",
		"isis:appeared:adjacency_state:>UP",
		"isis:changed:adjacency_state:>INIT",
		"isis:disappeared:adjacency_state:>REMOVED",
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("entries:\n got %v\nwant %v", got, want)
	}
	if e := j.Since(0, "", 100).Events[2]; e.Field != "adjacency_state" || e.To != "INIT" || e.From != "" {
		t.Fatalf("changed entry = %+v", e)
	}
}

func TestJournal_removedDeviceIsForgotten(t *testing.T) {
	j, st := journalStore(100)
	st.Apply([]semantic.Observation{ifObs("Ethernet1", semantic.OperStatus, 0, "UP", 0)})
	st.RemoveDevice("leaf01", t0.Add(time.Second))
	st.AddDevice(leaf01())
	st.Apply([]semantic.Observation{ifObs("Ethernet1", semantic.OperStatus, 0, "DOWN", 2)})
	got := kinds(j.Since(0, "", 100))
	// After a removal the device and its interfaces start from nothing: the
	// re-added interface appears again rather than changing from UP.
	want := []string{
		"device:changed:telemetry_state:UNKNOWN>LIVE",
		"interface:appeared:oper_state:>UP",
		"device:removed::>",
		"device:changed:telemetry_state:UNKNOWN>LIVE",
		"interface:appeared:oper_state:>DOWN",
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("entries:\n got %v\nwant %v", got, want)
	}
	if len(j.devs) != 1 || len(j.devs["leaf01"].last) != 1 {
		t.Fatalf("records after re-add: devs=%d", len(j.devs))
	}
}

func TestJournal_ringEvictsOldest_andReportsGap(t *testing.T) {
	j := NewJournal(3)
	for i := 1; i <= 5; i++ {
		j.Publish(state.Event{Kind: state.LLDPUpdate, Device: "d", At: t0, Change: "appeared", Neighbor: &state.LLDPNeighbor{LocalInterface: "e", NeighborID: "n"}})
	}
	p := j.Since(0, "", 100)
	if len(p.Events) != 3 || p.Events[0].Seq != 3 || p.Events[2].Seq != 5 || p.Oldest != 3 || p.Newest != 5 || p.Gap {
		t.Fatalf("full ring = %+v", p)
	}
	if p := j.Since(1, "", 100); !p.Gap || len(p.Events) != 3 {
		t.Fatalf("since 1 must report a gap: %+v", p)
	}
	if p := j.Since(2, "", 100); p.Gap || len(p.Events) != 3 {
		t.Fatalf("since 2 is exactly the oldest: %+v", p)
	}
	if p := j.Since(5, "", 100); p.Gap || len(p.Events) != 0 || p.Newest != 5 {
		t.Fatalf("caught up: %+v", p)
	}
	if p := j.Since(3, "", 1); len(p.Events) != 1 || p.Events[0].Seq != 4 {
		t.Fatalf("limit: %+v", p)
	}
	j.Publish(state.Event{Kind: state.LLDPUpdate, Device: "other", At: t0, Change: "appeared", Neighbor: &state.LLDPNeighbor{}})
	if p := j.Since(0, "other", 100); len(p.Events) != 1 || p.Events[0].Device != "other" {
		t.Fatalf("device filter: %+v", p)
	}
	if p := NewJournal(3).Since(0, "", 10); len(p.Events) != 0 || p.Oldest != 0 || p.Newest != 0 || p.Gap {
		t.Fatalf("empty: %+v", p)
	}
}

func TestJournal_sinceBeyondNewest_isARestartGap(t *testing.T) {
	// Sequences restart at 1 with the process: a poller holding a sequence
	// this journal never wrote saw a previous process, and must resynchronise.
	j := NewJournal(3)
	if p := j.Since(7, "", 10); !p.Gap || len(p.Events) != 0 {
		t.Errorf("since on an empty journal: %+v", p)
	}
	for range 2 {
		j.Publish(state.Event{Kind: state.LLDPUpdate, Device: "d", At: t0, Change: "appeared", Neighbor: &state.LLDPNeighbor{}})
	}
	if p := j.Since(5000, "", 10); !p.Gap || len(p.Events) != 0 || p.Oldest != 1 || p.Newest != 2 {
		t.Errorf("since beyond newest: %+v", p)
	}
	if p := j.Since(math.MaxUint64, "", 10); !p.Gap || len(p.Events) != 0 {
		t.Errorf("since max uint64: %+v", p)
	}
	if p := j.Since(2, "", 10); p.Gap || len(p.Events) != 0 {
		t.Errorf("since newest is caught up: %+v", p)
	}
}

func TestJournal_opticKeepsItsIdentityWhenItsNameResolves(t *testing.T) {
	j := NewJournal(100)
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, j)
	d := leaf01()
	d.TransceiverPort = func(c string) (string, bool) { return "0/0/1", c == "FPC0:PIC0:PORT1:Xcvr0" }
	st.AddDevice(d)
	o := func(f semantic.Field, s string, sec int) semantic.Observation {
		ts := t0.Add(time.Duration(sec) * time.Second)
		return semantic.Observation{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: f, Str: s, DeviceTS: ts, RecvTS: ts}
	}
	st.Apply([]semantic.Observation{o(semantic.OpticPresent, "PRESENT", 0)}) // no interface yet: reported under the component name
	st.Apply([]semantic.Observation{ifObs("et-0/0/1", semantic.OperStatus, 0, "UP", 1)})
	st.Apply([]semantic.Observation{o(semantic.OpticVendor, "Juniper", 2)}) // now reported as et-0/0/1
	st.Apply([]semantic.Observation{o(semantic.OpticPresent, "NOT_PRESENT", 3)})
	var optics []string
	for _, e := range j.Since(0, "", 100).Events {
		if e.Type == "optic" {
			optics = append(optics, e.Change+" "+e.Interface)
		}
	}
	want := []string{"appeared FPC0:PIC0:PORT1:Xcvr0", "removed et-0/0/1"}
	if fmt.Sprint(optics) != fmt.Sprint(want) {
		t.Fatalf("optic entries:\n got %v\nwant %v", optics, want)
	}
	if len(j.devs["leaf01"].optics) != 0 {
		t.Fatalf("records left after removal: %v", j.devs["leaf01"].optics)
	}
}

func TestJournal_steadyStateInterfaceSample_zeroAllocs(t *testing.T) {
	j := NewJournal(100)
	ev := state.Event{
		Kind:   state.InterfaceUpdate,
		Device: "leaf01",
		At:     t0,
		Interface: &state.InterfaceState{
			Device:         "leaf01",
			Name:           "Ethernet1",
			OperState:      "UP",
			AdminState:     "UP",
			TelemetryState: state.Live,
		},
	}
	j.Publish(ev) // initial appeared transition
	allocs := testing.AllocsPerRun(200, func() {
		j.Publish(ev)
	})
	if allocs != 0 {
		t.Fatalf("steady-state Journal.Publish allocs = %.1f, want 0", allocs)
	}
}

func TestJournal_concurrentPublishAcrossDevicesAndSince_raceFree(t *testing.T) {
	j := NewJournal(64)
	done := make(chan struct{})
	for d := range 8 {
		dev := fmt.Sprintf("dev%d", d)
		go func() {
			defer func() { done <- struct{}{} }()
			for i := range 200 {
				oper := "UP"
				if i%40 == 0 {
					oper = "DOWN"
				}
				j.Publish(state.Event{
					Kind:   state.InterfaceUpdate,
					Device: dev,
					At:     t0.Add(time.Duration(i) * time.Second),
					Interface: &state.InterfaceState{
						Device:         dev,
						Name:           "Ethernet1",
						OperState:      oper,
						AdminState:     "UP",
						TelemetryState: state.Live,
					},
				})
				if i == 199 && d == 7 {
					j.Publish(state.Event{Kind: state.DeviceUpdate, Device: dev, At: t0.Add(time.Hour), Removed: true})
				}
			}
		}()
	}
	for range 50 {
		_ = j.Since(0, "", 20)
		_ = j.Tail("", 10)
	}
	for range 8 {
		<-done
	}
}

func TestJournal_lastConfigChangeAndNoClockSkewSpam(t *testing.T) {
	st, j := factsFixtureStore()

	// Initial last_config_change + current-datetime: learned, so 0 new journal entries.
	cfg1 := time.Date(2026, 11, 1, 13, 0, 0, 0, time.UTC)
	seqBefore := j.Since(0, "eos1", 100).Newest
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysLastConfigTimestamp, Uint: uint64(cfg1.UnixNano()), RecvTS: t0.Add(time.Minute)},
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysCurrentDatetime, Str: "2026-09-02T00:01:02Z", RecvTS: t0.Add(time.Minute)},
	})
	if got := j.Since(seqBefore, "eos1", 100).Events; len(got) != 0 {
		t.Fatalf("initial last_config_change + current-datetime produced unexpected journal entries: %+v", got)
	}

	// Repeated 60s current-datetime ticks with changing clock skew must never spam the journal.
	for i := 2; i <= 6; i++ {
		ts := t0.Add(time.Duration(i) * time.Minute)
		devTS := ts.Add(time.Duration(i*500) * time.Millisecond)
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysCurrentDatetime, Str: devTS.Format(time.RFC3339Nano), RecvTS: ts},
		})
	}
	if got := j.Since(seqBefore, "eos1", 100).Events; len(got) != 0 {
		t.Fatalf("clock skew ticks spammed journal: %+v", got)
	}

	// Actual configuration change emits one last_config_change transition.
	cfg2 := time.Date(2026, 11, 1, 14, 5, 0, 0, time.UTC)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysLastConfigTimestamp, Uint: uint64(cfg2.UnixNano()), RecvTS: t0.Add(7 * time.Minute)},
	})
	evPage := j.Since(seqBefore, "eos1", 100)
	if len(evPage.Events) != 1 {
		t.Fatalf("events after config change = %+v, want 1 entry", evPage.Events)
	}
	e := evPage.Events[0]
	if e.Type != "device" || e.Domain != "system" || e.Change != "changed" || e.Field != "last_config_change" ||
		e.From != cfg1.Format(time.RFC3339) || e.To != cfg2.Format(time.RFC3339) {
		t.Fatalf("unexpected journal entry: %+v", e)
	}

	// Updating software_version alongside a clock skew tick only journals software_version.
	seqAfterCfg := evPage.Newest
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysSoftwareVersion, Str: "4.35.1F", RecvTS: t0.Add(8 * time.Minute)},
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysCurrentDatetime, Str: "2026-09-02T00:08:05Z", RecvTS: t0.Add(8 * time.Minute)},
	})
	evPage2 := j.Since(seqAfterCfg, "eos1", 100)
	if len(evPage2.Events) != 1 || evPage2.Events[0].Field != "software_version" {
		t.Fatalf("expected only software_version entry, got %+v", evPage2.Events)
	}
}

func TestJournal_hardwareModuleHAAndMismatchTransitions(t *testing.T) {
	j := NewJournal(64)
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, j)
	st.AddDevice(state.Device{
		Name: "ptx1", Platform: "juniper-junos-evo", Address: "192.0.2.30:50051",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})

	// Initial HA state: learned, so 0 hardware journal entries.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompSwitchoverReady, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompRedundantRole, Str: "PRIMARY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompEquipMismatch, Bool: false, RecvTS: t0},
	})
	seq := j.Since(0, "ptx1", 100).Newest

	// Steady-state sample refresh (including memory utilized drift) must not spam the journal.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompSwitchoverReady, Bool: false, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompRedundantRole, Str: "PRIMARY", RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompEquipMismatch, Bool: false, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompMemoryUtilized, Uint: 123456, RecvTS: t0.Add(time.Second)},
	})
	if got := j.Since(seq, "ptx1", 100).Events; len(got) != 0 {
		t.Fatalf("steady-state module refresh spammed journal: %+v", got)
	}

	// Transitions on switchover_ready, redundant_role, and equipment_mismatch MUST log hardware entries.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompSwitchoverReady, Bool: true, RecvTS: t0.Add(2 * time.Second)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompRedundantRole, Str: "SECONDARY", RecvTS: t0.Add(2 * time.Second)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompEquipMismatch, Bool: true, RecvTS: t0.Add(2 * time.Second)},
	})
	p := j.Since(seq, "ptx1", 100)
	byField := map[string]Entry{}
	for _, e := range p.Events {
		if e.Type == "hardware" && e.Domain == "hardware" && e.Interface == "RE0" && e.Change == "changed" {
			byField[e.Field] = e
		}
	}
	if e, ok := byField["switchover_ready"]; !ok || e.From != "false" || e.To != "true" {
		t.Errorf("switchover_ready entry = (%+v, %v), want false->true", e, ok)
	}
	if e, ok := byField["redundant_role"]; !ok || e.From != "PRIMARY" || e.To != "SECONDARY" {
		t.Errorf("redundant_role entry = (%+v, %v), want PRIMARY->SECONDARY", e, ok)
	}
	if e, ok := byField["equipment_mismatch"]; !ok || e.From != "false" || e.To != "true" {
		t.Errorf("equipment_mismatch entry = (%+v, %v), want false->true", e, ok)
	}
	if len(byField) != 3 {
		t.Fatalf("expected 3 module HA transitions, got %d in %+v", len(byField), p.Events)
	}

	// Reconcile pruning: if RE1 disappears from hardware snapshot, d.hwModules prunes RE1 so re-appearance learns cleanly.
	j.Publish(state.Event{
		Kind: state.HardwareUpdate, Device: "ptx1", At: t0.Add(3 * time.Second),
		Hardware: &state.DeviceHardware{
			Device: "ptx1",
			Modules: []state.HardwareModuleState{
				{Name: "RE0", RedundantRole: "SECONDARY"},
				{Name: "RE1", RedundantRole: "PRIMARY"},
			},
		},
	})
	seqBeforePrune := j.Since(0, "ptx1", 100).Newest
	j.Publish(state.Event{
		Kind: state.HardwareUpdate, Device: "ptx1", At: t0.Add(4 * time.Second),
		Hardware: &state.DeviceHardware{
			Device:  "ptx1",
			Modules: []state.HardwareModuleState{{Name: "RE0", RedundantRole: "SECONDARY"}},
		},
	})
	j.Publish(state.Event{
		Kind: state.HardwareUpdate, Device: "ptx1", At: t0.Add(5 * time.Second),
		Hardware: &state.DeviceHardware{
			Device: "ptx1",
			Modules: []state.HardwareModuleState{
				{Name: "RE0", RedundantRole: "SECONDARY"},
				{Name: "RE1", RedundantRole: "BACKUP"},
			},
		},
	})
	if got := j.Since(seqBeforePrune, "ptx1", 100).Events; len(got) != 0 {
		t.Fatalf("expected RE1 re-appearance after pruning to be learned without transition, got %+v", got)
	}
}

func TestJournal_since_directJumpAndMaxUint64OverflowGuard(t *testing.T) {
	j := NewJournal(1000)
	for i := range 2500 {
		j.add(Entry{Timestamp: t0.Add(time.Duration(i) * time.Millisecond), Type: "interface", Device: "r1", Change: "changed"})
	}
	pMax := j.Since(math.MaxUint64, "", 10)
	if !pMax.Gap || len(pMax.Events) != 0 || pMax.Oldest != 1501 || pMax.Newest != 2500 {
		t.Fatalf("Since(MaxUint64) = %+v, want Gap=true Events=[] Oldest=1501 Newest=2500", pMax)
	}
	pCur := j.Since(2500, "", 10)
	if pCur.Gap || len(pCur.Events) != 0 {
		t.Fatalf("Since(2500) = %+v, want Gap=false Events=[]", pCur)
	}
	pTail := j.Since(2495, "", 10)
	if pTail.Gap || len(pTail.Events) != 5 || pTail.Events[0].Seq != 2496 || pTail.Events[4].Seq != 2500 {
		t.Fatalf("Since(2495) = %+v, want seqs 2496..2500", pTail)
	}
	pOld := j.Since(1500, "", 3)
	if pOld.Gap || len(pOld.Events) != 3 || pOld.Events[0].Seq != 1501 || pOld.Events[2].Seq != 1503 {
		t.Fatalf("Since(1500) = %+v, want seqs 1501..1503 without gap", pOld)
	}
	pGap := j.Since(1499, "", 3)
	if !pGap.Gap || len(pGap.Events) != 3 || pGap.Events[0].Seq != 1501 {
		t.Fatalf("Since(1499) = %+v, want Gap=true starting at 1501", pGap)
	}
}
