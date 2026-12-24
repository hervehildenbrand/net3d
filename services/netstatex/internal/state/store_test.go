package state

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
	"unsafe"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/rate"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

var t0 = time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)

func at(sec float64) time.Time { return t0.Add(time.Duration(sec * float64(time.Second))) }

type sink struct{ events []Event }

func (s *sink) Publish(e Event) { s.events = append(s.events, e) }

func (s *sink) count(kind EventKind) int {
	n := 0
	for _, e := range s.events {
		if e.Kind == kind {
			n++
		}
	}
	return n
}

func (s *sink) reset() { s.events = nil }

func gigCapacity(speed string) (uint64, bool) {
	if speed == "SPEED_1GB" {
		return 1_000_000_000, true
	}
	return 0, false
}

func newStore(perIface, aging bool) (*Store, *sink) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{Name: "leaf01", Platform: "arista-eos", Address: "192.0.2.1:6030", Capacity: gigCapacity, PerInterfaceStaleness: perIface, LLDPAging: aging})
	return st, sk
}

func counter(iface string, f semantic.Field, v uint64, sec float64) semantic.Observation {
	return semantic.Observation{Domain: semantic.DomainInterface, Device: "leaf01", Interface: iface, Field: f, Uint: v, DeviceTS: at(sec), RecvTS: at(sec + 0.01)}
}

func str(iface string, f semantic.Field, v string, sec float64) semantic.Observation {
	return semantic.Observation{Domain: semantic.DomainInterface, Device: "leaf01", Interface: iface, Field: f, Str: v, DeviceTS: at(sec), RecvTS: at(sec + 0.01)}
}

func lldp(iface, ocID string, f semantic.Field, v string, sec float64) semantic.Observation {
	return semantic.Observation{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: iface, NeighborKey: ocID, Field: f, Str: v, DeviceTS: at(sec), RecvTS: at(sec)}
}

func sampleBoth(st *Store, iface string, rx, tx uint64, sec float64) {
	st.Apply([]semantic.Observation{counter(iface, semantic.RxOctets, rx, sec), counter(iface, semantic.TxOctets, tx, sec)})
}

func iface(t *testing.T, st *Store, name string) InterfaceState {
	t.Helper()
	i, ok := st.Interface("leaf01", name)
	if !ok {
		t.Fatalf("interface %s missing", name)
	}
	return i
}

func f64(p *float64) float64 {
	if p == nil {
		return -1
	}
	return *p
}

// --- rates and utilization -------------------------------------------------

func TestApply_firstSampleInitializing_secondSampleRatesOK(t *testing.T) {
	st, sk := newStore(true, false)
	sampleBoth(st, "Ethernet1", 1000, 500, 0)
	i := iface(t, st, "Ethernet1")
	if i.RxBps != nil || i.RateState != RateInitializing || i.TelemetryState != Live || *i.RxOctets != 1000 {
		t.Fatalf("after first sample: %+v", i)
	}
	sampleBoth(st, "Ethernet1", 2000, 750, 1)
	i = iface(t, st, "Ethernet1")
	if f64(i.RxBps) != 8000 || f64(i.TxBps) != 2000 || i.RateState != RateOK || !i.LastUpdate.Equal(at(1.01)) || !i.DeviceTS.Equal(at(1)) {
		t.Fatalf("after second sample: rx=%v tx=%v state=%s last=%v", f64(i.RxBps), f64(i.TxBps), i.RateState, i.LastUpdate)
	}
	if sk.count(InterfaceUpdate) != 2 || sk.count(DeviceUpdate) != 1 {
		t.Fatalf("events: %d interface_update, %d device_update", sk.count(InterfaceUpdate), sk.count(DeviceUpdate))
	}
}

func TestApply_oneEventPerInterfacePerApply(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply([]semantic.Observation{
		counter("Ethernet1", semantic.RxOctets, 1, 0), counter("Ethernet1", semantic.TxOctets, 1, 0), counter("Ethernet1", semantic.RxPkts, 1, 0),
		counter("Ethernet2", semantic.RxOctets, 1, 0),
	})
	if sk.count(InterfaceUpdate) != 2 {
		t.Fatalf("interface_update events = %d, want 2", sk.count(InterfaceUpdate))
	}
}

func TestApply_utilizationNullWithoutCapacity_thenPercent(t *testing.T) {
	st, _ := newStore(true, false)
	sampleBoth(st, "Ethernet1", 0, 0, 0)
	sampleBoth(st, "Ethernet1", 12_500_000, 0, 1) // 100 Mbit in one second
	if i := iface(t, st, "Ethernet1"); i.RxUtilization != nil || i.CapacityBps != nil {
		t.Fatalf("utilization must be null without capacity: %+v", i)
	}
	st.Apply([]semantic.Observation{str("Ethernet1", semantic.PortSpeed, "SPEED_1GB", 1)})
	i := iface(t, st, "Ethernet1")
	if *i.CapacityBps != 1_000_000_000 || f64(i.RxUtilization) != 10 || f64(i.TxUtilization) != 0 {
		t.Fatalf("utilization: %+v", i)
	}
	st.Apply([]semantic.Observation{str("Ethernet1", semantic.PortSpeed, "SPEED_UNKNOWN", 2)})
	if i := iface(t, st, "Ethernet1"); i.CapacityBps != nil || i.RxUtilization != nil {
		t.Fatalf("unknown speed must clear capacity: %+v", i)
	}
}

func TestApply_allDerivedRates(t *testing.T) {
	st, _ := newStore(true, false)
	fields := []semantic.Field{semantic.RxOctets, semantic.TxOctets, semantic.RxPkts, semantic.TxPkts, semantic.RxErrors, semantic.TxErrors, semantic.RxDiscards, semantic.TxDiscards}
	var obs []semantic.Observation
	for _, f := range fields {
		obs = append(obs, counter("Ethernet1", f, 100, 0))
	}
	st.Apply(obs)
	obs = obs[:0]
	for _, f := range fields {
		obs = append(obs, counter("Ethernet1", f, 200, 2))
	}
	st.Apply(obs)
	i := iface(t, st, "Ethernet1")
	if f64(i.RxBps) != 400 || f64(i.TxBps) != 400 || f64(i.RxPps) != 50 || f64(i.TxPps) != 50 ||
		f64(i.RxErrorsRate) != 50 || f64(i.TxErrorsRate) != 50 || f64(i.RxDiscardsRate) != 50 || f64(i.TxDiscardsRate) != 50 {
		t.Fatalf("rates: %+v", i)
	}
}

func TestApply_statusesVerbatim(t *testing.T) {
	st, _ := newStore(true, false)
	st.Apply([]semantic.Observation{str("Ethernet1", semantic.OperStatus, "NOT_PRESENT", 0), str("Ethernet1", semantic.AdminStatus, "UP", 0)})
	if i := iface(t, st, "Ethernet1"); i.OperState != "NOT_PRESENT" || i.AdminState != "UP" {
		t.Fatalf("%+v", i)
	}
}

func TestApply_counterReset_noSpike(t *testing.T) {
	st, _ := newStore(true, false)
	sampleBoth(st, "Ethernet1", 1_000_000, 0, 0)
	sampleBoth(st, "Ethernet1", 1_001_000, 0, 1)
	sampleBoth(st, "Ethernet1", 100, 0, 2)
	if i := iface(t, st, "Ethernet1"); i.RxBps != nil || i.RateState != RateInitializing {
		t.Fatalf("after reset: rx=%v state=%s", f64(i.RxBps), i.RateState)
	}
}

// --- staleness ---------------------------------------------------------------

func TestTick_interfaceDomainStale_nullsRatesKeepsCountersOneDeviceEvent(t *testing.T) {
	st, sk := newStore(true, false)
	sampleBoth(st, "Ethernet1", 1000, 0, 0)
	sampleBoth(st, "Ethernet1", 2000, 0, 1)
	sk.reset()
	st.Tick(at(4)) // 3 s without data: still live
	if i := iface(t, st, "Ethernet1"); i.TelemetryState != Live {
		t.Fatalf("went stale too early: %s", i.TelemetryState)
	}
	st.Tick(at(6.5)) // 5.49 s since last receive at 1.01 → stale
	i := iface(t, st, "Ethernet1")
	if i.TelemetryState != Stale || i.RxBps != nil || i.RateState != RateStale || *i.RxOctets != 2000 || !i.LastUpdate.Equal(at(1.01)) {
		t.Fatalf("stale interface: %+v", i)
	}
	d, _ := st.Device("leaf01")
	if d.Domains[semantic.DomainInterface].TelemetryState != Stale {
		t.Fatalf("device domain: %+v", d.Domains)
	}
	if sk.count(DeviceUpdate) != 1 || sk.count(InterfaceUpdate) != 1 {
		t.Fatalf("events on stale: %d device_update, %d interface_update", sk.count(DeviceUpdate), sk.count(InterfaceUpdate))
	}
	// Recovery: first sample is a fresh baseline, no rate across the gap.
	sampleBoth(st, "Ethernet1", 9000, 0, 10)
	i = iface(t, st, "Ethernet1")
	if i.TelemetryState != Live || i.RxBps != nil || i.RateState != RateInitializing {
		t.Fatalf("after recovery: %+v", i)
	}
	sampleBoth(st, "Ethernet1", 10000, 0, 11)
	if i := iface(t, st, "Ethernet1"); f64(i.RxBps) != 8000 || i.RateState != RateOK {
		t.Fatalf("second sample after recovery: %+v", i)
	}
}

func TestSetStream_disconnectedIsImmediatelyStale_reconnectNeedsData(t *testing.T) {
	st, sk := newStore(true, false)
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(0))
	sampleBoth(st, "Ethernet1", 1000, 0, 0)
	sampleBoth(st, "Ethernet1", 2000, 0, 1)
	sk.reset()
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamDisconnected, errString("EOF"), at(1.5))
	i := iface(t, st, "Ethernet1")
	if i.TelemetryState != Stale || i.RxBps != nil {
		t.Fatalf("%+v", i)
	}
	d, _ := st.Device("leaf01")
	if d.Domains[semantic.DomainInterface].LastError != "EOF" || sk.count(DeviceUpdate) != 1 {
		t.Fatalf("device: %+v events=%d", d.Domains, sk.count(DeviceUpdate))
	}
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(3))
	if i := iface(t, st, "Ethernet1"); i.TelemetryState != Stale {
		t.Fatal("connected without data must stay stale")
	}
	sampleBoth(st, "Ethernet1", 5000, 0, 3.2)
	if i := iface(t, st, "Ethernet1"); i.TelemetryState != Live || i.RateState != RateInitializing {
		t.Fatalf("%+v", i)
	}
}

func TestLLDPDomain_liveOnSyncWithZeroNeighbors_staysLiveWithoutArrivals(t *testing.T) {
	st, _ := newStore(true, false)
	if d, _ := st.Device("leaf01"); d.Domains[semantic.DomainLLDP].TelemetryState != Unknown {
		t.Fatal("want UNKNOWN before sync")
	}
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamConnected, nil, at(0))
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamSynced, nil, at(0.1))
	st.Tick(at(3600))
	d, _ := st.Device("leaf01")
	if d.Domains[semantic.DomainLLDP].TelemetryState != Live {
		t.Fatalf("lldp must stay live without arrivals: %+v", d.Domains)
	}
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamDisconnected, errString("reset"), at(3601))
	d, _ = st.Device("leaf01")
	if d.Domains[semantic.DomainLLDP].TelemetryState != Stale {
		t.Fatal("lldp must go stale on disconnect")
	}
}

func TestTick_perInterfaceStaleWhileDeviceLive(t *testing.T) {
	st, sk := newStore(true, false)
	for s := 0.0; s <= 8; s++ {
		sampleBoth(st, "Ethernet1", uint64(1000*s), 0, s)
		if s < 2 {
			sampleBoth(st, "Ethernet2", uint64(1000*s), 0, s)
		}
		st.Tick(at(s + 0.5))
	}
	e1, e2 := iface(t, st, "Ethernet1"), iface(t, st, "Ethernet2")
	d, _ := st.Device("leaf01")
	if e1.TelemetryState != Live || e2.TelemetryState != Stale || e2.RxBps != nil || d.Domains[semantic.DomainInterface].TelemetryState != Live {
		t.Fatalf("e1=%s e2=%s device=%s", e1.TelemetryState, e2.TelemetryState, d.Domains[semantic.DomainInterface].TelemetryState)
	}
	if sk.count(DeviceUpdate) != 1 { // only the initial UNKNOWN→LIVE
		t.Fatalf("device_update events = %d", sk.count(DeviceUpdate))
	}
}

func TestTick_perInterfaceStalenessDisabledByAdapter(t *testing.T) {
	st, _ := newStore(false, false)
	for s := 0.0; s <= 8; s++ {
		sampleBoth(st, "Ethernet1", uint64(1000*s), 0, s)
		if s < 2 {
			sampleBoth(st, "Ethernet2", uint64(1000*s), 0, s)
		}
		st.Tick(at(s + 0.5))
	}
	if e2 := iface(t, st, "Ethernet2"); e2.TelemetryState != Live {
		t.Fatalf("e2 = %s, want LIVE when the platform suppresses idle samples", e2.TelemetryState)
	}
}

func TestTick_counterlessInterfaceNeverStale(t *testing.T) {
	st, _ := newStore(true, false)
	st.Apply([]semantic.Observation{str("Vlan100", semantic.IfType, "l3ipvlan", 0)})
	for s := 0.0; s <= 8; s++ {
		sampleBoth(st, "Ethernet1", uint64(1000*s), 0, s)
		st.Tick(at(s + 0.5))
	}
	if v := iface(t, st, "Vlan100"); v.TelemetryState != Live || v.RateState != RateInitializing {
		t.Fatalf("Vlan100 = %s/%s, want LIVE/INITIALIZING: an interface the device never samples cannot stop reporting", v.TelemetryState, v.RateState)
	}
}

// On a platform that exports no port counters (ACX5448) a port that never
// carried one is UNSUPPORTED, not INITIALIZING; a routing-engine interface
// whose counters do arrive gets rates as anywhere else; staleness still wins.
func TestFinishInterface_noPortCounters_portIsUnsupported(t *testing.T) {
	st, _ := newStore(false, false)
	st.AddDevice(Device{Name: "acx1", Platform: "juniper-junos-acx", Address: "192.0.2.9:32767", Capacity: gigCapacity, NoPortCounters: true})
	on := func(o semantic.Observation) semantic.Observation { o.Device = "acx1"; return o }
	st.Apply([]semantic.Observation{on(str("xe-0/0/1", semantic.OperStatus, "UP", 0)), on(counter("em0", semantic.RxOctets, 1000, 0)), on(counter("em0", semantic.TxOctets, 500, 0))})
	x, _ := st.Interface("acx1", "xe-0/0/1")
	em, _ := st.Interface("acx1", "em0")
	if x.RateState != RateUnsupported || em.RateState != RateInitializing {
		t.Fatalf("xe-0/0/1=%s em0=%s, want UNSUPPORTED and INITIALIZING", x.RateState, em.RateState)
	}
	st.Apply([]semantic.Observation{on(counter("em0", semantic.RxOctets, 3000, 2)), on(counter("em0", semantic.TxOctets, 1500, 2))})
	if em, _ = st.Interface("acx1", "em0"); em.RateState != RateOK {
		t.Fatalf("em0 = %s, want OK", em.RateState)
	}
	st.Tick(at(9)) // nothing for 7 s: the interface domain goes stale
	if x, _ = st.Interface("acx1", "xe-0/0/1"); x.RateState != RateStale {
		t.Fatalf("xe-0/0/1 = %s, want STALE while the domain is stale", x.RateState)
	}
	st.Apply([]semantic.Observation{on(str("xe-0/0/1", semantic.OperStatus, "UP", 10))})
	if x, _ = st.Interface("acx1", "xe-0/0/1"); x.RateState != RateUnsupported {
		t.Fatalf("xe-0/0/1 = %s after recovery, want UNSUPPORTED", x.RateState)
	}
}

// A heartbeat stall makes the whole interface domain stale (as an ACX5448
// does right after a BFD flap). When the stream delivers again, an interface the
// device never samples (every ACX5448 port) has no arrival of its own to come
// back with, so it follows the domain; one with counters waits for its own.
func TestApply_counterlessInterfaceFollowsTheDomainBackToLive(t *testing.T) {
	st, sk := newStore(false, false)
	st.AddDevice(Device{Name: "acx1", Platform: "juniper-junos-acx", Address: "192.0.2.9:32767", Capacity: gigCapacity, NoPortCounters: true})
	on := func(o semantic.Observation) semantic.Observation { o.Device = "acx1"; return o }
	st.SetStream("acx1", semantic.DomainInterface, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{on(str("xe-0/0/1", semantic.OperStatus, "UP", 0)), on(counter("em0", semantic.RxOctets, 1000, 0)), on(counter("em1", semantic.RxOctets, 1000, 0))})
	st.SetStream("acx1", semantic.DomainInterface, gnmi.StreamSynced, nil, at(0.1))
	st.Tick(at(6)) // the heartbeat stalls past stale_after, the stream stays up
	if x, _ := st.Interface("acx1", "xe-0/0/1"); x.TelemetryState != Stale {
		t.Fatalf("xe-0/0/1 = %s, want STALE during the stall", x.TelemetryState)
	}
	sk.reset()
	st.Apply([]semantic.Observation{on(counter("em0", semantic.RxOctets, 2000, 7))})
	if x, _ := st.Interface("acx1", "xe-0/0/1"); x.TelemetryState != Live || x.RateState != RateUnsupported {
		t.Fatalf("xe-0/0/1 = %s/%s, want LIVE/UNSUPPORTED once the stream delivers again", x.TelemetryState, x.RateState)
	}
	if e1, _ := st.Interface("acx1", "em1"); e1.TelemetryState != Stale {
		t.Fatalf("em1 = %s: an interface with counters comes back with its own next sample", e1.TelemetryState)
	}
	published := false
	for _, e := range sk.events {
		if e.Kind == InterfaceUpdate && e.Interface != nil && e.Interface.Name == "xe-0/0/1" && e.Interface.TelemetryState == Live && e.At.Equal(at(7.01)) {
			published = true
		}
	}
	if !published {
		t.Fatalf("xe-0/0/1's return to LIVE was not published at the recovery time: %+v", sk.events)
	}
}

// After a disconnect the re-sync decides: a counterless interface the device
// does not re-send is removed by reconcile, and must not be announced LIVE by
// the first observation of the reconnect on its way out.
func TestApply_reconnectDoesNotReviveWhatTheResyncDrops(t *testing.T) {
	st, sk := newStore(false, false)
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{str("Vlan100", semantic.IfType, "l3ipvlan", 0), counter("Ethernet1", semantic.RxOctets, 1000, 0)})
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamSynced, nil, at(0.1))
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamDisconnected, nil, at(1))
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(2))
	sk.reset()
	st.Apply([]semantic.Observation{counter("Ethernet1", semantic.RxOctets, 2000, 2)}) // Vlan100 was deleted during the outage
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamSynced, nil, at(2.1))
	for _, e := range sk.events {
		if e.Kind == InterfaceUpdate && e.Interface != nil && e.Interface.Name == "Vlan100" && !e.Removed {
			t.Fatalf("Vlan100 announced %s before its removal: %+v", e.Interface.TelemetryState, e)
		}
	}
	if _, ok := st.Interface("leaf01", "Vlan100"); ok {
		t.Fatal("Vlan100 survived a re-sync that did not re-send it")
	}
}

func TestTick_deviceWithoutInterfaceDomain_noPanic(t *testing.T) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{Name: "isis01", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainISIS}})
	st.Tick(at(1)) // a device registered without the interface domain must not panic
}

// --- LLDP lifecycle ------------------------------------------------------------

func identity(sec float64) []semantic.Observation {
	return []semantic.Observation{
		lldp("Ethernet49", "3", semantic.LLDPChassisID, "00:11:22:33:44:55", sec),
		lldp("Ethernet49", "3", semantic.LLDPChassisIDType, "MAC_ADDRESS", sec),
		lldp("Ethernet49", "3", semantic.LLDPPortID, "Ethernet3", sec),
		lldp("Ethernet49", "3", semantic.LLDPPortIDType, "INTERFACE_NAME", sec),
		lldp("Ethernet49", "3", semantic.LLDPSystemName, "spine02", sec),
	}
}

func neighbors(t *testing.T, st *Store) []LLDPNeighbor {
	t.Helper()
	n, ok := st.Neighbors("leaf01")
	if !ok {
		t.Fatal("device missing")
	}
	return n
}

func TestLLDP_appearsOnlyWhenIdentityComplete(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply([]semantic.Observation{lldp("Ethernet49", "3", semantic.LLDPChassisID, "00:11:22:33:44:55", 0), lldp("Ethernet49", "3", semantic.LLDPSystemName, "spine02", 0)})
	if len(neighbors(t, st)) != 0 || sk.count(LLDPUpdate) != 0 {
		t.Fatal("neighbor materialized before port-id was known")
	}
	st.Apply([]semantic.Observation{lldp("Ethernet49", "3", semantic.LLDPPortID, "Ethernet3", 1)})
	n := neighbors(t, st)
	if len(n) != 1 || n[0].NeighborID != "00:11:22:33:44:55|Ethernet3" || n[0].NeighborState != Present || n[0].RemoteSystemName != "spine02" ||
		n[0].LocalInterface != "Ethernet49" || !n[0].FirstSeen.Equal(at(0)) || !n[0].LastSeen.Equal(at(1)) {
		t.Fatalf("neighbors = %+v", n)
	}
	if sk.count(LLDPUpdate) != 1 || sk.events[len(sk.events)-1].Change != "appeared" {
		t.Fatalf("events = %+v", sk.events)
	}
}

func TestLLDP_changedRefreshHeartbeatAndDeletes(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply(identity(0))
	sk.reset()
	// refresh with no change: last_seen moves, no event
	st.Apply(identity(30))
	if n := neighbors(t, st); !n[0].LastSeen.Equal(at(30)) || sk.count(LLDPUpdate) != 0 {
		t.Fatalf("refresh: %+v events=%d", n, sk.count(LLDPUpdate))
	}
	// heartbeat leaf: no event
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "3", Field: semantic.LLDPLastUpdate, Uint: 1788298851, RecvTS: at(60)}})
	if n := neighbors(t, st); !n[0].LastSeen.Equal(at(60)) || sk.count(LLDPUpdate) != 0 {
		t.Fatalf("heartbeat: %+v events=%d", n, sk.count(LLDPUpdate))
	}
	// system name changes → changed
	st.Apply([]semantic.Observation{lldp("Ethernet49", "3", semantic.LLDPSystemName, "spine02-new", 61)})
	if sk.count(LLDPUpdate) != 1 || sk.events[0].Change != "changed" || neighbors(t, st)[0].RemoteSystemName != "spine02-new" {
		t.Fatalf("changed: events=%+v", sk.events)
	}
	sk.reset()
	// management address leaf delete → field cleared, changed
	st.Apply([]semantic.Observation{lldp("Ethernet49", "3", semantic.LLDPMgmtAddr, "10.0.0.1", 62)})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "3", Field: semantic.LLDPMgmtAddr, Delete: true, RecvTS: at(63)}})
	if n := neighbors(t, st); len(n[0].ManagementAddresses) != 0 {
		t.Fatalf("mgmt address not cleared: %+v", n[0])
	}
	sk.reset()
	// entity delete → REMOVED + disappeared, retained
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "3", Delete: true, RecvTS: at(70)}})
	n := neighbors(t, st)
	if len(n) != 1 || n[0].NeighborState != Removed || sk.count(LLDPUpdate) != 1 || sk.events[0].Change != "disappeared" {
		t.Fatalf("delete: %+v events=%+v", n, sk.events)
	}
	// purge after retention
	st.Tick(at(70 + 601))
	if len(neighbors(t, st)) != 0 {
		t.Fatal("removed neighbor not purged after retention")
	}
}

func TestLLDP_relearnUnderNewOpenConfigID_isNotADisappearance(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply(identity(0))
	sk.reset()
	relearn := identity(5)
	for i := range relearn {
		relearn[i].NeighborKey = "7"
	}
	st.Apply(relearn)
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "3", Delete: true, RecvTS: at(6)}})
	n := neighbors(t, st)
	if len(n) != 1 || n[0].NeighborState != Present || sk.count(LLDPUpdate) != 0 {
		t.Fatalf("relearn: %+v events=%+v", n, sk.events)
	}
}

func TestLLDP_deleteAllNeighborsOfInterface_andTwoNeighborsOnOnePort(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply(identity(0))
	second := identity(0)
	for i := range second {
		second[i].NeighborKey = "4"
	}
	second[0].Str = "aa:bb:cc:dd:ee:ff"
	st.Apply(second)
	if len(neighbors(t, st)) != 2 {
		t.Fatalf("want two neighbors on Ethernet49")
	}
	sk.reset()
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", Delete: true, RecvTS: at(9)}})
	for _, n := range neighbors(t, st) {
		if n.NeighborState != Removed {
			t.Fatalf("%+v", n)
		}
	}
	if sk.count(LLDPUpdate) != 2 {
		t.Fatalf("events = %d", sk.count(LLDPUpdate))
	}
}

func TestLLDP_reappearAfterRemoved(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply(identity(0))
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "3", Delete: true, RecvTS: at(1)}})
	sk.reset()
	st.Apply(identity(2))
	n := neighbors(t, st)
	if len(n) != 1 || n[0].NeighborState != Present || sk.events[0].Change != "appeared" || !n[0].FirstSeen.Equal(at(2)) {
		t.Fatalf("%+v events=%+v", n, sk.events)
	}
}

func TestLLDP_agingOnlyInSampleModeAndOnlyWhileLive(t *testing.T) {
	st, sk := newStore(true, true) // aging on (SAMPLE mode platform)
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamConnected, nil, at(0))
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamSynced, nil, at(0))
	st.Apply(identity(0))
	sk.reset()
	st.Tick(at(70)) // 2.33 intervals: keep
	if neighbors(t, st)[0].NeighborState != Present {
		t.Fatal("aged too early")
	}
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamDisconnected, errString("x"), at(71))
	st.Tick(at(200)) // stale domain: never age
	if n := neighbors(t, st); n[0].NeighborState != Present || n[0].TelemetryState != Stale {
		t.Fatalf("aged while stale: %+v", n)
	}
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamConnected, nil, at(201))
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamSynced, nil, at(201))
	// reconciliation at sync removes the neighbor that was not re-announced
	if n := neighbors(t, st); n[0].NeighborState != Removed {
		t.Fatalf("reconciliation at sync did not remove ghost: %+v", n)
	}
	st.Apply(identity(202))
	st.Tick(at(202 + 76)) // > 2.5 × 30 s while live → aged
	if n := neighbors(t, st); n[0].NeighborState != Removed {
		t.Fatalf("not aged: %+v", n)
	}

	st2, _ := newStore(true, false) // ON_CHANGE platform: no aging
	st2.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamSynced, nil, at(0))
	st2.Apply(identity(0))
	st2.Tick(at(3600))
	if neighbors(t, st2)[0].NeighborState != Present {
		t.Fatal("ON_CHANGE neighbors must not age")
	}
}

func TestApply_localLLDPIdentity_publishesDeviceEvent(t *testing.T) {
	st, sk := newStore(true, false)
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamSynced, nil, at(0)) // the domain is live before we count
	sk.reset()
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf01", Field: semantic.LLDPLocalChassisID, Str: "aa:bb", RecvTS: at(0)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Field: semantic.LLDPLocalChassisIDType, Str: "MAC_ADDRESS", RecvTS: at(0)}})
	d, _ := st.Device("leaf01")
	if d.LLDP.ChassisID != "aa:bb" || d.LLDP.ChassisIDType != "MAC_ADDRESS" || sk.count(DeviceUpdate) != 2 {
		t.Fatalf("device = %+v events=%d, want 2 (one per changed leaf)", d, sk.count(DeviceUpdate))
	}
	// The same values again: no event.
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf01", Field: semantic.LLDPLocalChassisID, Str: "aa:bb", RecvTS: at(1)}})
	if sk.count(DeviceUpdate) != 2 {
		t.Fatalf("unchanged identity published %d device events, want the same 2", sk.count(DeviceUpdate))
	}
}

func TestReconciliation_interfaceAbsentAfterReconnect_isRemoved(t *testing.T) {
	st, sk := newStore(true, false)
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(0))
	sampleBoth(st, "Ethernet1", 1, 1, 0)
	sampleBoth(st, "Ethernet2", 1, 1, 0)
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamSynced, nil, at(0.5))
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamDisconnected, errString("x"), at(10))
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(20))
	sampleBoth(st, "Ethernet1", 5, 5, 20)
	sk.reset()
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamSynced, nil, at(20.5))
	ifs, _ := st.Interfaces("leaf01")
	if len(ifs) != 1 || ifs[0].Name != "Ethernet1" {
		t.Fatalf("interfaces after reconcile = %+v", ifs)
	}
	if sk.count(InterfaceUpdate) != 1 || !sk.events[0].Removed {
		t.Fatalf("events = %+v", sk.events)
	}
}

func TestApply_interfaceDelete_removesAndEmits(t *testing.T) {
	st, sk := newStore(true, false)
	sampleBoth(st, "Ethernet1", 1, 1, 0)
	sk.reset()
	st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Delete: true, RecvTS: at(1)}})
	if _, ok := st.Interface("leaf01", "Ethernet1"); ok || sk.count(InterfaceUpdate) != 1 || !sk.events[0].Removed {
		t.Fatalf("events = %+v", sk.events)
	}
}

// Normalize emits a notification's updates before its deletes, so an
// interface updated and deleted together must not come back as a snapshot
// after its removal.
func TestApply_interfaceUpdatedAndDeletedInSameBatch_emitsOnlyRemoval(t *testing.T) {
	st, sk := newStore(true, false)
	sampleBoth(st, "Ethernet1", 1, 1, 0)
	sk.reset()
	st.Apply([]semantic.Observation{
		str("Ethernet1", semantic.OperStatus, "DOWN", 1),
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Delete: true, RecvTS: at(1)},
	})
	if len(sk.events) != 1 || !sk.events[0].Removed {
		t.Fatalf("events = %+v", sk.events)
	}
}

func optic(name string, f semantic.Field, ch int, s string, fl float64, b bool, sec float64) semantic.Observation {
	return semantic.Observation{Domain: semantic.DomainOptics, Device: "leaf01", Interface: name, Field: f, Extra: &semantic.Scope{Channel: ch}, Str: s, Float: fl, Bool: b, DeviceTS: at(sec), RecvTS: at(sec)}
}

func TestApply_optics_presentChannelsRemovalAndHealth(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply([]semantic.Observation{
		optic("Ethernet53", semantic.OpticPresent, 0, "PRESENT", 0, false, 0),
		optic("Ethernet53", semantic.OpticFormFactor, 0, "QSFP28", 0, false, 0),
		optic("Ethernet53", semantic.OpticVendor, 0, "CISCO-PROLABS   ", 0, false, 0),
		optic("Ethernet53", semantic.OpticSerial, 0, "SN1 ", 0, false, 0),
		optic("Ethernet53", semantic.OpticRxPower, 1, "", -1.25, false, 0),
		optic("Ethernet53", semantic.OpticRxLOS, 1, "", 0, false, 0),
		optic("Ethernet53", semantic.OpticRxPower, 0, "", -30, false, 0),
		optic("Ethernet53", semantic.OpticRxLOS, 0, "", 0, true, 0),
	})
	o, ok := st.Optic("leaf01", "Ethernet53")
	if !ok || !o.Present || o.FormFactor != "QSFP28" || o.Vendor != "CISCO-PROLABS" || o.SerialNo != "SN1" || o.TelemetryState != Live || !o.LastUpdate.Equal(at(0)) {
		t.Fatalf("optic = %+v", o)
	}
	if len(o.Channels) != 2 || o.Channels[0].Index != 0 || *o.Channels[0].RxPowerDBm != -30 || !*o.Channels[0].RxLOS || *o.Channels[1].RxPowerDBm != -1.25 || *o.Channels[1].RxLOS || o.Channels[1].TxPowerDBm != nil {
		t.Fatalf("channels = %+v", o.Channels)
	}
	if sk.count(OpticUpdate) != 1 || sk.count(DeviceUpdate) != 1 {
		t.Fatalf("events: optic=%d device=%d", sk.count(OpticUpdate), sk.count(DeviceUpdate))
	}
	d, _ := st.Device("leaf01")
	if d.Domains[semantic.DomainOptics].TelemetryState != Live {
		t.Fatalf("optics domain = %+v", d.Domains[semantic.DomainOptics])
	}
	// A snapshot does not follow later channel updates.
	before := o
	st.Apply([]semantic.Observation{optic("Ethernet53", semantic.OpticRxPower, 1, "", -2, false, 1)})
	if *before.Channels[1].RxPowerDBm != -1.25 {
		t.Fatal("snapshot mutated")
	}
	// Pulling the module: NOT_PRESENT removes the entity and says so.
	sk.reset()
	st.Apply([]semantic.Observation{optic("Ethernet53", semantic.OpticPresent, 0, "NOT_PRESENT", 0, false, 2)})
	if _, ok := st.Optic("leaf01", "Ethernet53"); ok {
		t.Fatal("absent module still stored")
	}
	if len(sk.events) != 1 || sk.events[0].Kind != OpticUpdate || !sk.events[0].Removed || sk.events[0].Optic.Interface != "Ethernet53" {
		t.Fatalf("removal events = %+v", sk.events)
	}
	// An empty cage reporting NOT_PRESENT from the start never creates an entity.
	st.Apply([]semantic.Observation{optic("Ethernet3", semantic.OpticPresent, 0, "NOT_PRESENT", 0, false, 3), optic("Ethernet3", semantic.OpticFormFactor, 0, "SFP56", 0, false, 3)})
	if all, _ := st.Optics("leaf01"); len(all) != 0 {
		t.Fatalf("empty cage stored: %+v", all)
	}
	// The optics stream dropping marks the domain stale, and the optic with it.
	st.Apply([]semantic.Observation{optic("Ethernet53", semantic.OpticPresent, 0, "PRESENT", 0, false, 4)})
	st.SetStream("leaf01", semantic.DomainOptics, gnmi.StreamDisconnected, nil, at(5))
	if o, _ := st.Optic("leaf01", "Ethernet53"); o.TelemetryState != Stale {
		t.Fatalf("after drop: %+v", o)
	}
	// Reconnect and sync without Ethernet53: reconciliation removes it.
	st.SetStream("leaf01", semantic.DomainOptics, gnmi.StreamConnected, nil, at(6))
	st.SetStream("leaf01", semantic.DomainOptics, gnmi.StreamSynced, nil, at(7))
	if _, ok := st.Optic("leaf01", "Ethernet53"); ok {
		t.Fatal("ghost optic after reconnect")
	}
}

// A component pulled in the same batch it was (re)reported present must not
// be resurrected by the touched-entity snapshot loop.
func TestApply_optics_pulledInSameBatch_emitsOnlyRemoval(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply([]semantic.Observation{
		optic("Ethernet53", semantic.OpticPresent, 0, "PRESENT", 0, false, 0),
		optic("Ethernet53", semantic.OpticRxPower, 0, "", -30, false, 0),
		optic("Ethernet53", semantic.OpticPresent, 0, "NOT_PRESENT", 0, false, 0),
	})
	if sk.count(OpticUpdate) != 1 || !sk.events[len(sk.events)-1].Removed {
		t.Fatalf("events = %+v", sk.events)
	}
	if _, ok := st.Optic("leaf01", "Ethernet53"); ok {
		t.Fatal("pulled module still stored")
	}
}

// EOS lists a module's identity leaves in an earlier notification than
// `present`. The entity stays hidden (unlisted, no event) until a later
// `present` resolves it to PRESENT or NOT_PRESENT.
func TestApply_optics_presentArrivesInALaterNotification(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply([]semantic.Observation{
		optic("Ethernet53", semantic.OpticFormFactor, 0, "QSFP28", 0, false, 0),
		optic("Ethernet53", semantic.OpticVendor, 0, "V", 0, false, 0),
	})
	if _, ok := st.Optic("leaf01", "Ethernet53"); ok {
		t.Fatal("hidden optic listed before present")
	}
	if sk.count(OpticUpdate) != 0 {
		t.Fatalf("events before present = %+v", sk.events)
	}
	st.Apply([]semantic.Observation{optic("Ethernet53", semantic.OpticPresent, 0, "PRESENT", 0, false, 1)})
	o, ok := st.Optic("leaf01", "Ethernet53")
	if !ok || o.FormFactor != "QSFP28" || o.Vendor != "V" {
		t.Fatalf("optic = %+v", o)
	}
	if sk.count(OpticUpdate) != 1 {
		t.Fatalf("events after present = %+v", sk.events)
	}
	// An empty cage's identity leaf, in an earlier notification than
	// present=NOT_PRESENT, still creates and emits nothing.
	sk.reset()
	st.Apply([]semantic.Observation{optic("Ethernet3", semantic.OpticFormFactor, 0, "SFP56", 0, false, 2)})
	st.Apply([]semantic.Observation{optic("Ethernet3", semantic.OpticPresent, 0, "NOT_PRESENT", 0, false, 3)})
	if all, _ := st.Optics("leaf01"); len(all) != 1 {
		t.Fatalf("empty cage stored: %+v", all)
	}
	if sk.count(OpticUpdate) != 0 {
		t.Fatalf("empty cage events = %+v", sk.events)
	}
}

// A withdrawn `present` leaf (Delete: true on OpticPresent) means the same
// thing as NOT_PRESENT, not a re-assertion of Present.
func TestApply_optics_presentLeafDelete_removesVisibleOptic(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply([]semantic.Observation{optic("Ethernet53", semantic.OpticPresent, 0, "PRESENT", 0, false, 0)})
	sk.reset()
	del := optic("Ethernet53", semantic.OpticPresent, 0, "", 0, false, 1)
	del.Delete = true
	st.Apply([]semantic.Observation{del})
	if _, ok := st.Optic("leaf01", "Ethernet53"); ok {
		t.Fatal("optic still present after present-leaf delete")
	}
	if len(sk.events) != 1 || sk.events[0].Kind != OpticUpdate || !sk.events[0].Removed {
		t.Fatalf("events = %+v", sk.events)
	}
}

// An entity delete (Field == "", Delete: true) on a visible optic removes it
// the same way.
func TestApply_optics_entityDelete_removesVisibleOptic(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply([]semantic.Observation{optic("Ethernet53", semantic.OpticPresent, 0, "PRESENT", 0, false, 0)})
	sk.reset()
	st.Apply([]semantic.Observation{{Domain: semantic.DomainOptics, Device: "leaf01", Interface: "Ethernet53", Delete: true, RecvTS: at(1)}})
	if _, ok := st.Optic("leaf01", "Ethernet53"); ok {
		t.Fatal("optic still present after entity delete")
	}
	if len(sk.events) != 1 || sk.events[0].Kind != OpticUpdate || !sk.events[0].Removed {
		t.Fatalf("events = %+v", sk.events)
	}
}

// A hidden entity (identity leaves only, no present yet) receiving a
// present-leaf delete vanishes silently, like NOT_PRESENT does.
func TestApply_optics_presentLeafDelete_onHiddenEntity_vanishesSilently(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply([]semantic.Observation{optic("Ethernet53", semantic.OpticFormFactor, 0, "QSFP28", 0, false, 0)})
	sk.reset()
	del := optic("Ethernet53", semantic.OpticPresent, 0, "", 0, false, 1)
	del.Delete = true
	st.Apply([]semantic.Observation{del})
	if _, ok := st.Optic("leaf01", "Ethernet53"); ok {
		t.Fatal("hidden optic still present")
	}
	if len(sk.events) != 0 {
		t.Fatalf("events = %+v", sk.events)
	}
}

// --- reads ---------------------------------------------------------------------

func TestReads_sortedAndUnknownDevice(t *testing.T) {
	st, _ := newStore(true, false)
	sampleBoth(st, "Ethernet2", 1, 1, 0)
	sampleBoth(st, "Ethernet1", 1, 1, 0)
	ifs, ok := st.Interfaces("leaf01")
	if !ok || len(ifs) != 2 || ifs[0].Name != "Ethernet1" {
		t.Fatalf("%+v", ifs)
	}
	if _, ok := st.Interfaces("nope"); ok {
		t.Fatal("unknown device")
	}
	if _, ok := st.Interface("leaf01", "Ethernet9"); ok {
		t.Fatal("unknown interface")
	}
	devs := st.Devices()
	if len(devs) != 1 || devs[0].Name != "leaf01" || devs[0].Platform != "arista-eos" {
		t.Fatalf("%+v", devs)
	}
	if st.Apply([]semantic.Observation{counter("x", semantic.RxOctets, 1, 0)}); len(st.Devices()) != 1 {
		t.Fatal("observations for unknown devices must be ignored")
	}
	if all := st.AllNeighbors(); len(all) != 0 {
		t.Fatalf("%+v", all)
	}
	if _, ok := st.Optics("nope"); ok {
		t.Fatal("unknown device")
	}
}

func TestHealth_countsDevicesByWorstDomain(t *testing.T) {
	st, _ := newStore(true, false)
	st.AddDevice(Device{Name: "leaf02", Platform: "openconfig", Capacity: gigCapacity})
	sampleBoth(st, "Ethernet1", 1, 1, 0)
	h := st.Health()
	if h.Total != 2 || h.Live != 1 || h.Unknown != 1 || h.Stale != 0 {
		t.Fatalf("%+v", h)
	}
}

type errString string

func (e errString) Error() string { return string(e) }

func TestLLDP_identityTypesArrivingLater_areFilledInWithoutDuplicates(t *testing.T) {
	st, _ := newStore(true, false)
	st.Apply([]semantic.Observation{lldp("Ethernet49", "3", semantic.LLDPChassisID, "00:11:22:33:44:55", 0)})
	st.Apply([]semantic.Observation{lldp("Ethernet49", "3", semantic.LLDPPortID, "Ethernet3", 0)})
	st.Apply([]semantic.Observation{lldp("Ethernet49", "3", semantic.LLDPChassisIDType, "MAC_ADDRESS", 1)})
	st.Apply([]semantic.Observation{lldp("Ethernet49", "3", semantic.LLDPPortIDType, "INTERFACE_NAME", 1)})
	n := neighbors(t, st)
	if len(n) != 1 || n[0].ChassisIDType != "MAC_ADDRESS" || n[0].PortIDType != "INTERFACE_NAME" {
		t.Fatalf("types not filled in: %+v", n)
	}
	// Re-learn with the complete identity under a new id must map to the same neighbor.
	full := identity(5)
	for i := range full {
		full[i].NeighborKey = "9"
	}
	st.Apply(full)
	if n := neighbors(t, st); len(n) != 1 || n[0].NeighborState != Present {
		t.Fatalf("duplicate neighbor created: %+v", n)
	}
}

// IOS XR 25.2.2 serves physical interface counters from a cache that refreshes
// about every 45 s while SAMPLE keeps delivering every second. Two things must
// hold for such a device: the duplicates between
// refreshes must not read as zero traffic, and the refresh itself must not be
// discarded as a telemetry gap just because it spans more than stale_after.
func newCachedCounterStore() (*Store, *sink) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second,
		LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{Name: "leaf01", Platform: "cisco-iosxr", Address: "192.0.2.9:9339",
		Capacity: gigCapacity, PerInterfaceStaleness: true, CounterMaxGap: 120 * time.Second})
	return st, sk
}

func TestApply_cachedCounters_rateSurvivesDuplicatesAndTheSlowRefresh(t *testing.T) {
	st, _ := newCachedCounterStore()
	const mbps25 = 2_500_000 / 8 // octets per second

	// First cache reading at t=0, then 45 s of duplicates carrying the same timestamp.
	sampleBoth(st, "TenGigE0/0/0/3", 1_000_000, 0, 0)
	for s := 1.0; s < 46; s++ {
		st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "leaf01",
			Interface: "TenGigE0/0/0/3", Field: semantic.RxOctets, Uint: 1_000_000,
			DeviceTS: at(0), RecvTS: at(s)}})
	}
	if got := iface(t, st, "TenGigE0/0/0/3").RateState; got != RateInitializing {
		t.Fatalf("rate state before the first refresh = %v, want INITIALIZING", got)
	}

	// The cache refreshes: one real reading spanning 46 s of traffic.
	st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "leaf01",
		Interface: "TenGigE0/0/0/3", Field: semantic.RxOctets, Uint: 1_000_000 + 46*mbps25,
		DeviceTS: at(46), RecvTS: at(46)}})
	got := iface(t, st, "TenGigE0/0/0/3")
	if got.RxBps == nil {
		t.Fatal("no rate after the cache refresh: a 46 s span is a normal reading on this platform, not a gap")
	}
	if d := f64(got.RxBps) - 2_500_000; d < -1 || d > 1 {
		t.Fatalf("rx_bps = %v, want 2500000", f64(got.RxBps))
	}

	// More duplicates of the refreshed reading must leave that rate standing.
	for s := 47.0; s < 60; s++ {
		st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "leaf01",
			Interface: "TenGigE0/0/0/3", Field: semantic.RxOctets, Uint: 1_000_000 + 46*mbps25,
			DeviceTS: at(46), RecvTS: at(s)}})
	}
	if held := iface(t, st, "TenGigE0/0/0/3"); held.RxBps == nil || f64(held.RxBps) != f64(got.RxBps) {
		t.Fatalf("rate after duplicates = %v, want it held at %v", held.RxBps, f64(got.RxBps))
	}
}

func TestApply_interfaceMetadata_storedWithoutTrackers_andClearedByDelete(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply([]semantic.Observation{
		str("Ethernet1", semantic.Description, "uplink to spine01", 0),
		counter("Ethernet1", semantic.MTU, 9214, 0),
		str("Ethernet1", semantic.IfType, "ethernetCsmacd", 0),
		counter("Ethernet1", semantic.CarrierTransitions, 3, 0),
	})
	i := iface(t, st, "Ethernet1")
	if i.Description != "uplink to spine01" || i.MTU == nil || *i.MTU != 9214 || i.Type != "ethernetCsmacd" || i.CarrierTransitions == nil || *i.CarrierTransitions != 3 {
		t.Fatalf("metadata: %+v", i)
	}
	if i.RateState != RateInitializing || st.devices["leaf01"].ifaces.interfaces["Ethernet1"].counters != nil {
		t.Fatalf("metadata must not create rate trackers: %+v", i)
	}
	if sk.count(InterfaceUpdate) != 1 {
		t.Fatalf("one notification is one interface event, got %d", sk.count(InterfaceUpdate))
	}
	del := func(f semantic.Field) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: f, Delete: true, DeviceTS: at(1), RecvTS: at(1)}
	}
	st.Apply([]semantic.Observation{del(semantic.Description), del(semantic.MTU), del(semantic.IfType), del(semantic.CarrierTransitions)})
	if i := iface(t, st, "Ethernet1"); i.Description != "" || i.MTU != nil || i.Type != "" || i.CarrierTransitions != nil {
		t.Fatalf("after delete: %+v", i)
	}
}

// lab-mx204-01 names the module in et-0/0/1 FPC0:PIC0:PORT1:Xcvr0; the adapter's
// TransceiverPort hands the store the 0/0/1 that ties the two together.
func newJunosStore() (*Store, *sink) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	ports := map[string]string{"FPC0:PIC0:PORT0:Xcvr0": "0/0/0", "FPC0:PIC0:PORT1:Xcvr0": "0/0/1", "FPC0:PIC0:PORT2:Xcvr0": "0/0/2", "FPC0:PIC1:PORT6:Xcvr0": "0/1/6"}
	st.AddDevice(Device{Name: "leaf01", Platform: "juniper-junos", Address: "192.0.2.5:32767", Capacity: gigCapacity,
		TransceiverPort: func(c string) (string, bool) { p, ok := ports[c]; return p, ok }})
	return st, sk
}

func TestApply_optics_portNamedComponent_isReadUnderItsInterface(t *testing.T) {
	st, sk := newJunosStore()
	sampleBoth(st, "et-0/0/1", 1, 1, 0)
	sampleBoth(st, "et-0/0/1.0", 1, 1, 0) // a logical unit is never the owner
	sampleBoth(st, "et-10/0/1", 1, 1, 0)  // another FPC with the same tail is not a match
	st.Apply([]semantic.Observation{
		optic("FPC0:PIC0:PORT1:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 1),
		optic("FPC0:PIC0:PORT1:Xcvr0", semantic.OpticRxPower, 0, "", -1.2, false, 1),
	})
	o, ok := st.Optic("leaf01", "et-0/0/1")
	if !ok || o.Interface != "et-0/0/1" || !o.Present || *o.Channels[0].RxPowerDBm != -1.2 {
		t.Fatalf("optic under et-0/0/1 = %+v, %v", o, ok)
	}
	if all, _ := st.Optics("leaf01"); len(all) != 1 || all[0].Interface != "et-0/0/1" {
		t.Fatalf("optics = %+v", all)
	}
	if ev := sk.events[len(sk.events)-1]; ev.Kind != OpticUpdate || ev.Optic.Interface != "et-0/0/1" {
		t.Fatalf("event = %+v", ev)
	}
	// Pulling the module reports the removal under the same name.
	sk.reset()
	st.Apply([]semantic.Observation{optic("FPC0:PIC0:PORT1:Xcvr0", semantic.OpticPresent, 0, "NOT_PRESENT", 0, false, 2)})
	if len(sk.events) != 1 || !sk.events[0].Removed || sk.events[0].Optic.Interface != "et-0/0/1" {
		t.Fatalf("removal = %+v", sk.events)
	}
	if _, ok := st.Optic("leaf01", "et-0/0/1"); ok {
		t.Fatal("pulled module still readable")
	}
	// So does reconciliation after a reconnect that never re-reports it.
	st.Apply([]semantic.Observation{optic("FPC0:PIC0:PORT1:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 3)})
	st.SetStream("leaf01", semantic.DomainOptics, gnmi.StreamConnected, nil, at(4))
	sk.reset()
	st.SetStream("leaf01", semantic.DomainOptics, gnmi.StreamSynced, nil, at(5))
	if n := len(sk.events); n == 0 || !sk.events[n-1].Removed || sk.events[n-1].Optic.Interface != "et-0/0/1" {
		t.Fatalf("reconcile events = %+v", sk.events)
	}
}

func TestApply_optics_portNamedComponent_unknownOrSharedPortKeepsTheComponentName(t *testing.T) {
	st, _ := newJunosStore()
	// No interface owns 0/0/2 yet: the component name is all there is.
	st.Apply([]semantic.Observation{optic("FPC0:PIC0:PORT2:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 0)})
	if o, ok := st.Optic("leaf01", "FPC0:PIC0:PORT2:Xcvr0"); !ok || o.Interface != "FPC0:PIC0:PORT2:Xcvr0" {
		t.Fatalf("unowned optic = %+v, %v", o, ok)
	}
	if _, ok := st.Optic("leaf01", "et-0/0/2"); ok {
		t.Fatal("no interface et-0/0/2 is known, nothing to read there")
	}
	// The interface appears later: the same entity is now read under it, once.
	sampleBoth(st, "et-0/0/2", 1, 1, 1)
	if o, ok := st.Optic("leaf01", "et-0/0/2"); !ok || o.Interface != "et-0/0/2" {
		t.Fatalf("after the interface appeared: %+v, %v", o, ok)
	}
	if all, _ := st.Optics("leaf01"); len(all) != 1 {
		t.Fatalf("optics = %+v, want one entry, not one per name", all)
	}
	// A broken-out port: four interfaces share one module, none owns it.
	for _, ch := range []string{"xe-0/1/6:0", "xe-0/1/6:1", "xe-0/1/6:2", "xe-0/1/6:3"} {
		sampleBoth(st, ch, 1, 1, 2)
	}
	st.Apply([]semantic.Observation{optic("FPC0:PIC1:PORT6:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 2)})
	if o, ok := st.Optic("leaf01", "FPC0:PIC1:PORT6:Xcvr0"); !ok || o.Interface != "FPC0:PIC1:PORT6:Xcvr0" {
		t.Fatalf("breakout optic = %+v, %v", o, ok)
	}
	// Two full matches (two media types reported on one port) are ambiguous too.
	sampleBoth(st, "xe-0/0/2", 1, 1, 3)
	if o, _ := st.Optic("leaf01", "FPC0:PIC0:PORT2:Xcvr0"); o.Interface != "FPC0:PIC0:PORT2:Xcvr0" {
		t.Fatalf("ambiguous owner resolved anyway: %+v", o)
	}
}

// The Junos adapter reads a port out of FPC0:PIC0:PORT1 and FPC0:PIC0:PORT1:Xcvr0
// alike. The committed captures put transceiver state only on Xcvr0, but no
// release rules the other out: two present components on one port must not
// share an interface name, or /metrics fails on duplicate series.
func TestApply_optics_portNamedComponent_twoComponentsOnOnePortKeepTheirComponentNames(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	st.AddDevice(Device{Name: "leaf01", Platform: "juniper-junos", Address: "192.0.2.5:32767", Capacity: gigCapacity,
		TransceiverPort: func(c string) (string, bool) { return "0/0/1", c == "FPC0:PIC0:PORT1" || c == "FPC0:PIC0:PORT1:Xcvr0" }})
	sampleBoth(st, "et-0/0/1", 1, 1, 0)
	st.Apply([]semantic.Observation{optic("FPC0:PIC0:PORT1:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 1)})
	if o, ok := st.Optic("leaf01", "et-0/0/1"); !ok || o.Interface != "et-0/0/1" {
		t.Fatalf("single component = %+v, %v; want it under et-0/0/1", o, ok)
	}
	st.Apply([]semantic.Observation{optic("FPC0:PIC0:PORT1", semantic.OpticPresent, 0, "PRESENT", 0, false, 2)})
	all, _ := st.Optics("leaf01")
	var names []string
	for _, o := range all {
		names = append(names, o.Interface)
	}
	if fmt.Sprint(names) != "[FPC0:PIC0:PORT1 FPC0:PIC0:PORT1:Xcvr0]" {
		t.Fatalf("optics listed under %v, want each under its own component name", names)
	}
	if _, ok := st.Optic("leaf01", "et-0/0/1"); ok {
		t.Fatal("et-0/0/1 is ambiguous and must not pick one of the two")
	}
	// One goes away: the other is read under the interface again.
	st.Apply([]semantic.Observation{optic("FPC0:PIC0:PORT1", semantic.OpticPresent, 0, "NOT_PRESENT", 0, false, 3)})
	if o, ok := st.Optic("leaf01", "et-0/0/1"); !ok || o.Component != "FPC0:PIC0:PORT1:Xcvr0" {
		t.Fatalf("after the bare component left = %+v, %v", o, ok)
	}
}

// lab-ptx10k-1 (PTX10001-36MR) has a pseudo interface pfh-0/0/0, type other,
// next to et-0/0/0, so two names end in -0/0/0. The Ethernet one owns the module; two Ethernet
// claimants stay ambiguous.
func TestApply_optics_portNamedComponent_pseudoInterfaceWithTheSameTailDoesNotBlockTheEthernetPort(t *testing.T) {
	st, _ := newJunosStore()
	sampleBoth(st, "et-0/0/0", 1, 1, 0)
	sampleBoth(st, "pfh-0/0/0", 1, 1, 0)
	st.Apply([]semantic.Observation{optic("FPC0:PIC0:PORT0:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 1)})
	if o, _ := st.Optic("leaf01", "FPC0:PIC0:PORT0:Xcvr0"); o.Interface != "FPC0:PIC0:PORT0:Xcvr0" {
		t.Fatalf("types unknown yet, want the component name: %+v", o)
	}
	st.Apply([]semantic.Observation{str("et-0/0/0", semantic.IfType, "ethernetCsmacd", 2), str("pfh-0/0/0", semantic.IfType, "other", 2)})
	if o, ok := st.Optic("leaf01", "et-0/0/0"); !ok || o.Interface != "et-0/0/0" {
		t.Fatalf("optic under et-0/0/0 = %+v, %v", o, ok)
	}
	if all, _ := st.Optics("leaf01"); len(all) != 1 || all[0].Interface != "et-0/0/0" {
		t.Fatalf("optics = %+v", all)
	}
	st.Apply([]semantic.Observation{str("pfh-0/0/0", semantic.IfType, "ethernetCsmacd", 3)})
	if o, _ := st.Optic("leaf01", "FPC0:PIC0:PORT0:Xcvr0"); o.Interface != "FPC0:PIC0:PORT0:Xcvr0" {
		t.Fatalf("two Ethernet claimants resolved anyway: %+v", o)
	}
}

func TestApply_optics_openconfigThresholds_attachedAndEmptyCageHidden(t *testing.T) {
	st, _ := newStore(true, false)
	st.Apply([]semantic.Observation{
		optic("Ethernet49", semantic.OpticPresent, 0, "PRESENT", 0, false, 0),
		optic("Ethernet49", semantic.OpticRxPower, 0, "", -2.5, false, 0),
		optic("Ethernet49", semantic.OpticRxLowWarnThreshold, -1, "", -13.0, false, 0),
		optic("Ethernet49", semantic.OpticRxLowAlarmThreshold, -1, "", -16.0, false, 0),
		optic("Ethernet49", semantic.OpticTxLowWarnThreshold, -1, "", -6.0, false, 0),
		// Empty cage receiving thresholds without PRESENT must stay hidden.
		optic("Ethernet12", semantic.OpticRxLowWarnThreshold, -1, "", -13.0, false, 0),
	})
	all, _ := st.Optics("leaf01")
	if len(all) != 1 || all[0].Interface != "Ethernet49" {
		t.Fatalf("optics = %+v, want only Ethernet49", all)
	}
	if all[0].Thresholds == nil || *all[0].Thresholds.RxLowWarnDBm != -13.0 || *all[0].Thresholds.RxLowAlarmDBm != -16.0 || *all[0].Thresholds.TxLowWarnDBm != -6.0 {
		t.Fatalf("thresholds = %+v", all[0].Thresholds)
	}
	// Snapshot immutability: updating thresholds later must not mutate earlier snapshot.
	snap := all[0]
	st.Apply([]semantic.Observation{optic("Ethernet49", semantic.OpticRxLowWarnThreshold, -1, "", -20.0, false, 1)})
	if *snap.Thresholds.RxLowWarnDBm != -13.0 {
		t.Fatal("earlier snapshot thresholds mutated")
	}
}

func TestApply_optics_junosNativeOverlay_mergesWithoutDuplicatesAndClearsOnRemove(t *testing.T) {
	st, sk := newJunosStore()
	native := func(iface string, f semantic.Field, ch int, fl float64, b bool, sec float64) semantic.Observation {
		return semantic.Observation{
			Domain: semantic.DomainOptics, Device: "leaf01", Interface: iface,
			Extra: &semantic.Scope{ByInterface: true, Channel: ch}, Field: f, Float: fl, Bool: b, DeviceTS: at(sec), RecvTS: at(sec),
		}
	}
	// 1. Native DOM thresholds & flags arrive BEFORE OpenConfig transceiver & BEFORE interface exists.
	st.Apply([]semantic.Observation{
		native("et-0/0/2", semantic.OpticRxLowWarnThreshold, -1, -32.21, false, 0),
		native("et-0/0/2", semantic.OpticRxLowAlarmThreshold, -1, -33.01, false, 0),
		native("et-0/0/2", semantic.OpticRxLOS, 0, 0, false, 0),
		native("et-0/0/2", semantic.OpticRxLowWarn, 0, 0, false, 0),
	})
	if all, _ := st.Optics("leaf01"); len(all) != 0 {
		t.Fatalf("native overlay before PRESENT must not create visible optic: %+v", all)
	}
	// 2. Interface + OpenConfig transceiver arrive: must merge into ONE optic with both power and native DOM.
	sampleBoth(st, "et-0/0/2", 1, 1, 1)
	st.Apply([]semantic.Observation{
		optic("FPC0:PIC0:PORT2:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 1),
		optic("FPC0:PIC0:PORT2:Xcvr0", semantic.OpticFormFactor, 0, "QSFP28", 0, false, 1),
		optic("FPC0:PIC0:PORT2:Xcvr0", semantic.OpticRxPower, 0, "", -22.68, false, 1),
	})
	all, _ := st.Optics("leaf01")
	if len(all) != 1 || all[0].Interface != "et-0/0/2" {
		t.Fatalf("want exactly 1 merged optic for et-0/0/2, got %+v", all)
	}
	o := all[0]
	if o.Thresholds == nil || *o.Thresholds.RxLowWarnDBm != -32.21 || *o.Thresholds.RxLowAlarmDBm != -33.01 {
		t.Fatalf("merged thresholds = %+v", o.Thresholds)
	}
	if len(o.Channels) != 1 || *o.Channels[0].RxPowerDBm != -22.68 || o.Channels[0].RxLOS == nil || *o.Channels[0].RxLOS != false || o.Channels[0].RxLowWarn == nil || *o.Channels[0].RxLowWarn != false {
		t.Fatalf("merged channels = %+v", o.Channels)
	}
	// 3. Subsequent native alarm update emits OpticUpdate on the existing entity.
	sk.reset()
	st.Apply([]semantic.Observation{
		native("et-0/0/2", semantic.OpticRxLowAlarm, 0, 0, true, 2),
	})
	if sk.count(OpticUpdate) != 1 || !*sk.events[0].Optic.Channels[0].RxLowAlarm {
		t.Fatalf("expected OpticUpdate with RxLowAlarm=true, got %+v", sk.events)
	}
	// 4. Pulling the optic clears the native overlay so a replacement optic starts clean.
	st.Apply([]semantic.Observation{optic("FPC0:PIC0:PORT2:Xcvr0", semantic.OpticPresent, 0, "NOT_PRESENT", 0, false, 3)})
	st.Apply([]semantic.Observation{optic("FPC0:PIC0:PORT2:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 4)})
	o2, ok := st.Optic("leaf01", "et-0/0/2")
	if !ok || o2.Thresholds != nil {
		t.Fatalf("replacement optic inherited stale thresholds: %+v", o2)
	}
	// 5. Reconnect reconciliation drops stale native overlay not re-seen since connectedAt.
	st.Apply([]semantic.Observation{native("et-0/0/2", semantic.OpticRxLowWarnThreshold, -1, -16.0, false, 4)})
	st.SetStream("leaf01", semantic.DomainOptics, gnmi.StreamConnected, nil, at(5))
	st.Apply([]semantic.Observation{optic("FPC0:PIC0:PORT2:Xcvr0", semantic.OpticPresent, 0, "PRESENT", 0, false, 6)})
	st.SetStream("leaf01", semantic.DomainOptics, gnmi.StreamSynced, nil, at(7))
	if o3, _ := st.Optic("leaf01", "et-0/0/2"); o3.Thresholds != nil {
		t.Fatalf("stale native overlay survived reconnect reconcile: %+v", o3.Thresholds)
	}
}

// A single-lane module on Junos reports power at module level (Channel -1)
// and has no physical channel; a four-lane module sends zeros there and the
// real readings per lane. Module-level readings are lane 0 only while no real
// lane exists, whichever arrives first.
func TestApply_optics_moduleLevelPower_isLaneZeroOnlyWithoutRealLanes(t *testing.T) {
	st, _ := newJunosStore()
	sfp := "FPC0:PIC1:PORT6:Xcvr0"
	st.Apply([]semantic.Observation{
		optic(sfp, semantic.OpticPresent, 0, "PRESENT", 0, false, 1),
		optic(sfp, semantic.OpticRxPower, -1, "", -4.32, false, 1),
		optic(sfp, semantic.OpticTxPower, -1, "", -2.58, false, 1),
		optic(sfp, semantic.OpticBias, -1, "", 38.3, false, 1),
	})
	o, _ := st.Optic("leaf01", sfp)
	if len(o.Channels) != 1 || o.Channels[0].Index != 0 || *o.Channels[0].RxPowerDBm != -4.32 || *o.Channels[0].TxPowerDBm != -2.58 || *o.Channels[0].BiasMA != 38.3 {
		t.Fatalf("SFP+ channels = %+v, want lane 0 carrying the module-level readings", o.Channels)
	}
	st.Apply([]semantic.Observation{optic(sfp, semantic.OpticRxPower, -1, "", -4.5, false, 2)})
	if o, _ = st.Optic("leaf01", sfp); *o.Channels[0].RxPowerDBm != -4.5 {
		t.Fatalf("a later module-level reading must refresh lane 0: %+v", o.Channels)
	}

	lr4 := "FPC0:PIC0:PORT1:Xcvr0"
	st.Apply([]semantic.Observation{ // module-level zeros arrive first, as on lab-mx204-01
		optic(lr4, semantic.OpticPresent, 0, "PRESENT", 0, false, 1),
		optic(lr4, semantic.OpticRxPower, -1, "", 0, false, 1),
		optic(lr4, semantic.OpticTxPower, -1, "", 0, false, 1),
	})
	for i, rx := range []float64{-1.2, -0.86, -0.52, -1.23} {
		st.Apply([]semantic.Observation{optic(lr4, semantic.OpticRxPower, i, "", rx, false, 2)})
	}
	st.Apply([]semantic.Observation{optic(lr4, semantic.OpticRxPower, -1, "", 0, false, 3)}) // the next module-level zero
	o, _ = st.Optic("leaf01", lr4)
	if len(o.Channels) != 4 || *o.Channels[0].RxPowerDBm != -1.2 || *o.Channels[3].RxPowerDBm != -1.23 {
		t.Fatalf("LR4 channels = %+v, want four real lanes with lane 0 untouched by the module-level zero", o.Channels)
	}
	if o.Channels[0].TxPowerDBm != nil {
		t.Fatalf("lane 0 tx = %v, the module-level zero must not survive once a real lane exists", *o.Channels[0].TxPowerDBm)
	}
}

func TestRemoveDevice_dropsStateAndPublishesRemoved(t *testing.T) {
	st, sk := newStore(true, false)
	sampleBoth(st, "Ethernet1", 1000, 500, 0)
	sk.reset()
	st.RemoveDevice("leaf01", at(1))
	if _, ok := st.Device("leaf01"); ok {
		t.Fatal("device still readable")
	}
	if _, ok := st.Interfaces("leaf01"); ok {
		t.Fatal("interfaces still readable")
	}
	if len(sk.events) != 1 || sk.events[0].Kind != DeviceUpdate || !sk.events[0].Removed || sk.events[0].Device != "leaf01" || !sk.events[0].At.Equal(at(1)) {
		t.Fatalf("events = %+v", sk.events)
	}
	// Late arrivals from a session that is still winding down are dropped, not resurrected.
	sampleBoth(st, "Ethernet1", 2000, 1000, 2)
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamSynced, nil, at(2))
	if _, ok := st.Device("leaf01"); ok || len(sk.events) != 1 {
		t.Fatalf("removed device came back: events=%d", len(sk.events))
	}
	// Removing an unknown device is silent.
	st.RemoveDevice("nope", at(3))
	if len(sk.events) != 1 {
		t.Fatal("unknown device produced an event")
	}
}

// orderSink counts device events whose domain state went from LIVE back to
// UNKNOWN, a transition the store never makes: seeing one means the sink got
// events in a different order from the state changes behind them.
type orderSink struct {
	mu        sync.Mutex
	last      map[string]map[semantic.Domain]TelemetryState
	backwards int
}

func (s *orderSink) Publish(e Event) {
	if e.Kind != DeviceUpdate {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := map[semantic.Domain]TelemetryState{}
	for dom, h := range e.State.Domains {
		if s.last[e.Device][dom] == Live && h.TelemetryState == Unknown {
			s.backwards++
		}
		now[dom] = h.TelemetryState
	}
	s.last[e.Device] = now
}

func TestApply_concurrentDomainsOfOneDevice_publishInStateOrder(t *testing.T) {
	// Each gNMI stream applies on its own goroutine and every device event
	// carries all domains, so the first observations of a device's domains
	// racing each other are the case that must not reorder.
	sk := &orderSink{last: map[string]map[semantic.Domain]TelemetryState{}}
	st := New(Options{StaleAfter: 5 * time.Second}, sk)
	first := []semantic.Observation{
		{Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.OperStatus, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainLLDP, Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPSystemName, Str: "spine01", RecvTS: t0},
		{Domain: semantic.DomainOptics, Interface: "Ethernet1", Field: semantic.OpticPresent, Bool: true, RecvTS: t0},
	}
	start := make(chan struct{})
	var wg sync.WaitGroup
	for d := range 500 {
		name := fmt.Sprintf("dev%d", d)
		st.AddDevice(Device{Name: name})
		for _, o := range first {
			o.Device = name
			wg.Go(func() {
				<-start
				st.Apply([]semantic.Observation{o})
			})
		}
	}
	close(start)
	wg.Wait()
	if sk.backwards != 0 {
		t.Fatalf("%d device events went LIVE>UNKNOWN", sk.backwards)
	}
}

// --- domains and IS-IS adjacencies ---------------------------------------------

// newISISStore registers leaf01 with the domains its streams would name.
func newISISStore() (*Store, *sink) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{Name: "leaf01", Platform: "juniper-junos", Address: "192.0.2.5:32767", Capacity: gigCapacity,
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainISIS}})
	return st, sk
}

func isisLeaf(iface string, level int, sysid string, f semantic.Field, sec float64) semantic.Observation {
	return semantic.Observation{Domain: semantic.DomainISIS, Device: "leaf01", Interface: iface, NeighborKey: sysid, Extra: &semantic.Scope{Level: level}, Field: f, DeviceTS: at(sec), RecvTS: at(sec)}
}

func isisState(iface string, level int, sysid, state string, sec float64) semantic.Observation {
	o := isisLeaf(iface, level, sysid, semantic.ISISAdjState, sec)
	o.Str = state
	return o
}

// isisDelete removes the adjacencies its keys select: "" and 0 select all.
func isisDelete(iface string, level int, sysid string, sec float64) semantic.Observation {
	o := isisLeaf(iface, level, sysid, "", sec)
	o.Delete = true
	return o
}

const upNS = 1785365314000000000 // lab-mx204-01's up-timestamp, epoch ns

// adjLeaves is an adjacency's leaves other than its state, as Junos sends them
// (neighbor-ipv6-address always "").
func adjLeaves(iface string, level int, sysid string, sec float64) []semantic.Observation {
	v4 := isisLeaf(iface, level, sysid, semantic.ISISNeighborIPv4, sec)
	v4.Str = "192.0.2.15"
	areas := isisLeaf(iface, level, sysid, semantic.ISISAreaAddresses, sec)
	areas.Strs = []string{"49.0001"}
	up := isisLeaf(iface, level, sysid, semantic.ISISUpTimestamp, sec)
	up.Uint = upNS
	typ := isisLeaf(iface, level, sysid, semantic.ISISAdjType, sec)
	typ.Str = "LEVEL_2"
	return []semantic.Observation{v4, isisLeaf(iface, level, sysid, semantic.ISISNeighborIPv6, sec), areas, up, typ}
}

// adjacency is one whole adjacency in one notification, as Junos sends it.
func adjacency(iface string, level int, sysid, state string, sec float64) []semantic.Observation {
	return append(adjLeaves(iface, level, sysid, sec), isisState(iface, level, sysid, state, sec))
}

func adjacencies(t *testing.T, st *Store) []ISISAdjacency {
	t.Helper()
	a, ok := st.Adjacencies("leaf01")
	if !ok {
		t.Fatal("device missing")
	}
	return a
}

// adjStates renders adjacencies as iface/level/sysid=state, in read order.
func adjStates(as []ISISAdjacency) string {
	var out []string
	for _, a := range as {
		out = append(out, fmt.Sprintf("%s/%d/%s=%s", a.Interface, a.Level, a.SystemID, a.State))
	}
	return strings.Join(out, " ")
}

// isisChanges renders the published isis_update events as sysid/level:change,
// sorted: one Apply publishes the adjacencies a scoped delete selects in map order.
func isisChanges(sk *sink) string {
	var out []string
	for _, e := range sk.events {
		if e.Kind == ISISUpdate {
			out = append(out, fmt.Sprintf("%s/%d:%s", e.Adjacency.SystemID, e.Adjacency.Level, e.Change))
		}
	}
	sort.Strings(out)
	return strings.Join(out, " ")
}

func TestStore_registersDomainsFromDevice_andIgnoresUnregistered(t *testing.T) {
	st, sk := newISISStore()
	d, _ := st.Device("leaf01")
	_, hasIface := d.Domains[semantic.DomainInterface]
	_, hasISIS := d.Domains[semantic.DomainISIS]
	if len(d.Domains) != 2 || !hasIface || !hasISIS {
		t.Fatalf("domains = %v, want interface and isis", d.Domains)
	}
	// lldp is not registered: its observations and stream states are dropped.
	st.Apply(identity(0))
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamSynced, nil, at(1))
	if d, _ := st.Device("leaf01"); len(d.Domains) != 2 || len(neighbors(t, st)) != 0 || len(sk.events) != 0 {
		t.Fatalf("unregistered domain applied: domains=%v events=%+v", d.Domains, sk.events)
	}
	// A nil Domains keeps the three defaults.
	st2, _ := newStore(true, false)
	d2, _ := st2.Device("leaf01")
	if len(d2.Domains) != 3 {
		t.Fatalf("default domains = %v", d2.Domains)
	}
	for _, dom := range []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainOptics} {
		if _, ok := d2.Domains[dom]; !ok {
			t.Fatalf("default domains = %v, missing %s", d2.Domains, dom)
		}
	}
}

func TestISIS_hiddenUntilState_thenAppears(t *testing.T) {
	st, sk := newISISStore()
	st.Apply(adjLeaves("et-0/0/2.0", 2, "0000.0000.0001", 0))
	if a := adjacencies(t, st); len(a) != 0 || sk.count(ISISUpdate) != 0 {
		t.Fatalf("adjacency listed before its state: %+v events=%+v", a, sk.events)
	}
	st.Apply([]semantic.Observation{isisState("et-0/0/2.0", 2, "0000.0000.0001", "UP", 1)})
	a := adjacencies(t, st)
	if len(a) != 1 {
		t.Fatalf("adjacencies = %+v", a)
	}
	got := a[0]
	if got.Device != "leaf01" || got.Interface != "et-0/0/2.0" || got.Level != 2 || got.SystemID != "0000.0000.0001" ||
		got.State != "UP" || got.Type != "LEVEL_2" || got.NeighborIPv4 == nil || *got.NeighborIPv4 != "192.0.2.15" ||
		got.NeighborIPv6 != nil || got.NeighborHostname != nil || fmt.Sprint(got.AreaAddresses) != "[49.0001]" ||
		got.UpSince == nil || !got.UpSince.Equal(time.Unix(0, upNS)) || got.TelemetryState != Live || !got.LastUpdate.Equal(at(1)) {
		t.Fatalf("adjacency = %+v", got)
	}
	if isisChanges(sk) != "0000.0000.0001/2:appeared" {
		t.Fatalf("events = %s", isisChanges(sk))
	}
	if all := st.AllAdjacencies(); len(all) != 1 || all[0].SystemID != "0000.0000.0001" {
		t.Fatalf("all = %+v", all)
	}
	if _, ok := st.Adjacencies("nope"); ok {
		t.Fatal("unknown device")
	}
}

func TestISIS_changeDeleteAndScopedDeletes(t *testing.T) {
	st, sk := newISISStore()
	const n1, n2 = "0000.0000.0001", "0000.0000.0002"
	st.Apply(adjacency("et-0/0/2.0", 2, n1, "UP", 0))
	st.Apply(adjacency("et-0/0/2.0", 1, n1, "UP", 0))
	st.Apply(adjacency("et-0/0/3.0", 2, n2, "UP", 0))
	if s := adjStates(adjacencies(t, st)); s != "et-0/0/2.0/1/"+n1+"=UP et-0/0/2.0/2/"+n1+"=UP et-0/0/3.0/2/"+n2+"=UP" {
		t.Fatalf("sorted by interface, level, system-id: %s", s)
	}

	sk.reset()
	st.Apply([]semantic.Observation{isisState("et-0/0/3.0", 2, n2, "INIT", 1)})
	if c := isisChanges(sk); c != n2+"/2:changed" || sk.events[len(sk.events)-1].Adjacency.State != "INIT" {
		t.Fatalf("UP→INIT: %s", c)
	}
	// Another leaf is published with no change kind; a leaf delete nulls it.
	sk.reset()
	st.Apply([]semantic.Observation{func() semantic.Observation {
		o := isisLeaf("et-0/0/3.0", 2, n2, semantic.ISISNeighborIPv4, 1.5)
		o.Delete = true
		return o
	}()})
	if c := isisChanges(sk); c != n2+"/2:" || adjacencies(t, st)[2].NeighborIPv4 != nil {
		t.Fatalf("leaf delete: events=%s adjacency=%+v", c, adjacencies(t, st)[2])
	}

	sk.reset()
	st.Apply([]semantic.Observation{isisDelete("et-0/0/3.0", 2, n2, 2)})
	if c := isisChanges(sk); c != n2+"/2:disappeared" || sk.events[len(sk.events)-1].Adjacency.State != "REMOVED" {
		t.Fatalf("adjacency delete: %s", c)
	}
	st.Apply([]semantic.Observation{isisDelete("et-0/0/3.0", 2, n2, 2.5)})
	if c := isisChanges(sk); c != n2+"/2:disappeared" {
		t.Fatalf("a second delete re-announced the removal: %s", c)
	}

	sk.reset()
	st.Apply(adjacency("et-0/0/3.0", 2, n2, "UP", 3))
	if c := isisChanges(sk); c != n2+"/2:appeared" {
		t.Fatalf("reappearance: %s", c)
	}

	sk.reset()
	st.Apply([]semantic.Observation{isisDelete("et-0/0/2.0", 1, "", 4)})
	if s := adjStates(adjacencies(t, st)); isisChanges(sk) != n1+"/1:disappeared" ||
		s != "et-0/0/2.0/1/"+n1+"=REMOVED et-0/0/2.0/2/"+n1+"=UP et-0/0/3.0/2/"+n2+"=UP" {
		t.Fatalf("(interface, level) delete: events=%s adjacencies=%s", isisChanges(sk), s)
	}

	st.Apply(adjacency("et-0/0/2.0", 1, n1, "UP", 5))
	sk.reset()
	st.Apply([]semantic.Observation{isisDelete("et-0/0/2.0", 0, "", 6)})
	if s := adjStates(adjacencies(t, st)); isisChanges(sk) != n1+"/1:disappeared "+n1+"/2:disappeared" ||
		s != "et-0/0/2.0/1/"+n1+"=REMOVED et-0/0/2.0/2/"+n1+"=REMOVED et-0/0/3.0/2/"+n2+"=UP" {
		t.Fatalf("interface delete: events=%s adjacencies=%s", isisChanges(sk), s)
	}

	sk.reset()
	st.Apply([]semantic.Observation{isisDelete("", 0, "", 7)})
	if s := adjStates(adjacencies(t, st)); isisChanges(sk) != n2+"/2:disappeared" ||
		s != "et-0/0/2.0/1/"+n1+"=REMOVED et-0/0/2.0/2/"+n1+"=REMOVED et-0/0/3.0/2/"+n2+"=REMOVED" {
		t.Fatalf("device-wide delete: events=%s adjacencies=%s", isisChanges(sk), s)
	}
}

func TestISIS_reconcileAtSyncRemovesUnseen(t *testing.T) {
	st, sk := newISISStore()
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamConnected, nil, at(0))
	st.Apply(adjacency("et-0/0/2.0", 2, "0000.0000.0001", "UP", 0))
	st.Apply(adjacency("et-0/0/3.0", 2, "0000.0000.0002", "UP", 0))
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamSynced, nil, at(0.5))
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamDisconnected, errString("x"), at(10))
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamConnected, nil, at(20))
	st.Apply(adjacency("et-0/0/2.0", 2, "0000.0000.0001", "UP", 20))
	sk.reset()
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamSynced, nil, at(20.5))
	if s := adjStates(adjacencies(t, st)); s != "et-0/0/2.0/2/0000.0000.0001=UP et-0/0/3.0/2/0000.0000.0002=REMOVED" {
		t.Fatalf("adjacencies after reconcile = %s", s)
	}
	if c := isisChanges(sk); c != "0000.0000.0002/2:disappeared" || !sk.events[0].At.Equal(at(20.5)) {
		t.Fatalf("events = %+v", sk.events)
	}
}

func TestISIS_removedPurgedAfterRetention(t *testing.T) {
	st, _ := newISISStore()
	st.Apply(adjacency("et-0/0/2.0", 2, "0000.0000.0001", "UP", 0))
	st.Apply([]semantic.Observation{isisDelete("et-0/0/2.0", 2, "0000.0000.0001", 1)})
	st.Tick(at(1 + 600))
	if s := adjStates(adjacencies(t, st)); s != "et-0/0/2.0/2/0000.0000.0001=REMOVED" {
		t.Fatalf("purged within retention: %s", s)
	}
	st.Tick(at(1 + 601))
	if a := adjacencies(t, st); len(a) != 0 {
		t.Fatalf("not purged at +10m1s: %+v", a)
	}
}

func TestISIS_staleOnlyOnStreamDrop(t *testing.T) {
	st, _ := newISISStore()
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamConnected, nil, at(0))
	st.Apply(adjacency("et-0/0/2.0", 2, "0000.0000.0001", "UP", 0))
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamSynced, nil, at(0.5))
	st.Tick(at(3600)) // an hour of ON_CHANGE silence
	if a := adjacencies(t, st); a[0].TelemetryState != Live || a[0].State != "UP" {
		t.Fatalf("silence made it stale: %+v", a[0])
	}
	st.SetStream("leaf01", semantic.DomainISIS, gnmi.StreamDisconnected, errString("EOF"), at(3601))
	if a := adjacencies(t, st); a[0].TelemetryState != Stale || a[0].State != "UP" {
		t.Fatalf("after the stream dropped: %+v", a[0])
	}
}

// Normalize emits a notification's updates before its deletes: an adjacency
// that appears and is deleted in one notification is read back REMOVED, so its
// one event must say disappeared, not appeared.
func TestISIS_appearedAndDeletedInSameBatch_saysDisappeared(t *testing.T) {
	st, sk := newISISStore()
	st.Apply(append(adjacency("et-0/0/2.0", 2, "0000.0000.0001", "UP", 0), isisDelete("et-0/0/2.0", 2, "0000.0000.0001", 0)))
	if c := isisChanges(sk); c != "0000.0000.0001/2:disappeared" || sk.events[len(sk.events)-1].Adjacency.State != "REMOVED" {
		t.Fatalf("events = %s", c)
	}
}

func TestStore_applySingleCounter_minimalAllocs(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, SinkFunc(func(Event) {}))
	st.AddDevice(Device{Name: "leaf01", Platform: "arista-eos", PerInterfaceStaleness: true, Domains: []semantic.Domain{semantic.DomainInterface}})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.OperStatus, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: t0, RecvTS: t0},
	})
	var seq uint64 = 1
	allocs := testing.AllocsPerRun(200, func() {
		seq++
		ts := t0.Add(time.Duration(seq) * time.Second)
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 1000 + seq*100, DeviceTS: ts, RecvTS: ts},
		})
	})
	// Steady-state single-counter Apply must avoid map/slice heap churn.
	if allocs > 4 {
		t.Fatalf("steady-state single-counter Apply allocs = %.1f, want <= 4", allocs)
	}
}

func TestStore_perDeviceLocking_slowDevicePublishDoesNotBlockOtherDevices(t *testing.T) {
	devAInSink := make(chan struct{})
	releaseDevA := make(chan struct{})
	var devABlocked sync.Once

	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, SinkFunc(func(ev Event) {
		if ev.Device == "devA" {
			devABlocked.Do(func() {
				close(devAInSink)
				<-releaseDevA
			})
		}
	}))
	st.AddDevice(Device{Name: "devA", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainInterface}})
	st.AddDevice(Device{Name: "devB", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainInterface}})

	doneA := make(chan struct{})
	go func() {
		defer close(doneA)
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "devA", Interface: "Ethernet1", Field: semantic.OperStatus, Str: "UP", RecvTS: t0},
		})
	}()
	<-devAInSink

	// While devA is stuck inside Sink.Publish, devB must still Apply and be readable without blocking.
	doneB := make(chan struct{})
	go func() {
		defer close(doneB)
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "devB", Interface: "Ethernet1", Field: semantic.OperStatus, Str: "UP", RecvTS: t0},
		})
		if _, ok := st.Interface("devB", "Ethernet1"); !ok {
			t.Errorf("devB Ethernet1 missing after Apply")
		}
	}()

	select {
	case <-doneB:
	case <-time.After(500 * time.Millisecond):
		close(releaseDevA)
		<-doneA
		t.Fatal("devB Apply/Read blocked while devA was publishing")
	}
	close(releaseDevA)
	<-doneA
}

func TestStore_concurrentMultiDeviceApplyReadsTickRemove_raceFree(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, SinkFunc(func(Event) {}))
	allDoms := []semantic.Domain{
		semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainOptics,
		semantic.DomainISIS, semantic.DomainLSDB, semantic.DomainBGP,
		semantic.DomainSystem, semantic.DomainHardware, semantic.DomainBFD,
		semantic.DomainResources, semantic.DomainNTP,
	}
	const nDevs = 12
	for d := range nDevs {
		name := fmt.Sprintf("dev%02d", d)
		st.AddDevice(Device{Name: name, Platform: "arista-eos", PerInterfaceStaleness: true, Domains: allDoms})
		st.SetStream(name, semantic.DomainLSDB, gnmi.StreamConnected, nil, t0)
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainLSDB, Device: name, Extra: &semantic.Scope{Level: 2, LSP: fmt.Sprintf("0000.0000.%04d.00-00", d+1)}, Field: semantic.LSDBSequence, Uint: 1, RecvTS: t0},
			{Domain: semantic.DomainLSDB, Device: name, Extra: &semantic.Scope{Level: 2, LSP: fmt.Sprintf("0000.0000.%04d.00-00", d+1)}, Field: semantic.LSDBHostname, Strs: []string{name}, RecvTS: t0},
		})
		st.SetStream(name, semantic.DomainLSDB, gnmi.StreamSynced, nil, t0)
	}

	var wg sync.WaitGroup
	// Concurrent per-device writers across multiple domains.
	for d := range nDevs {
		name := fmt.Sprintf("dev%02d", d)
		wg.Go(func() {
			for i := range 80 {
				ts := t0.Add(time.Duration(i+1) * time.Second)
				st.Apply([]semantic.Observation{
					{Domain: semantic.DomainInterface, Device: name, Interface: "Ethernet1", Field: semantic.RxOctets, Uint: uint64(i * 100), DeviceTS: ts, RecvTS: ts},
					{Domain: semantic.DomainInterface, Device: name, Interface: "Ethernet1", Field: semantic.TxOctets, Uint: uint64(i * 100), DeviceTS: ts, RecvTS: ts},
				})
				if i%10 == 0 {
					st.Apply([]semantic.Observation{
						{Domain: semantic.DomainLLDP, Device: name, Interface: "", Field: semantic.LLDPLocalChassisID, Str: fmt.Sprintf("00:00:00:00:00:%02x", d), RecvTS: ts},
						{Domain: semantic.DomainLLDP, Device: name, Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPChassisID, Str: fmt.Sprintf("00:00:00:00:00:%02x", (d+1)%nDevs), RecvTS: ts},
						{Domain: semantic.DomainLLDP, Device: name, Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPPortID, Str: "Ethernet1", RecvTS: ts},
						{Domain: semantic.DomainLLDP, Device: name, Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPPortIDType, Str: "INTERFACE_NAME", RecvTS: ts},
					})
					st.Apply([]semantic.Observation{
						{Domain: semantic.DomainISIS, Device: name, Interface: "Ethernet1", NeighborKey: fmt.Sprintf("0000.0000.%04d", (d+1)%nDevs+1), Extra: &semantic.Scope{Level: 2}, Field: semantic.ISISAdjState, Str: "UP", RecvTS: ts},
					})
					st.Apply([]semantic.Observation{
						{Domain: semantic.DomainHardware, Device: name, Interface: "PSU1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: ts},
						{Domain: semantic.DomainHardware, Device: name, Interface: "PSU1", Field: semantic.PSUInputPower, Float: 120.5, RecvTS: ts},
					})
				}
			}
		})
	}
	// Concurrent readers, ticker, and dynamic device add/remove.
	wg.Go(func() {
		for i := range 30 {
			st.Tick(t0.Add(time.Duration(i*2) * time.Second))
			_ = st.Devices()
			_ = st.Health()
			_ = st.Links()
			_ = st.Topology()
			_ = st.AllNeighbors()
			_ = st.AllOptics()
			_ = st.AllAdjacencies()
			_ = st.AllHardware()
			_ = st.AllBGPNeighbors()
			_ = st.AllBGPPeerGroups()
			_ = st.AllBFDSessions()
			_ = st.AllResources()
			_ = st.AllNTP()
		}
	})
	wg.Go(func() {
		for i := range 20 {
			dyn := fmt.Sprintf("ephemeral-%d", i)
			st.AddDevice(Device{Name: dyn, Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainInterface}})
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainInterface, Device: dyn, Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 42, DeviceTS: t0, RecvTS: t0},
			})
			st.RemoveDevice(dyn, t0.Add(time.Second))
		}
	})
	wg.Wait()
}

func TestStore_opticInterface_iosxrResolvesOpticsPortToEthernetInterface(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	xrPort := func(comp string) (string, bool) {
		const prefix = "Optics"
		if len(comp) > len(prefix) && comp[:len(prefix)] == prefix {
			return comp[len(prefix):], true
		}
		return "", false
	}
	st.AddDevice(Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.1:9339",
		TransceiverPort: xrPort,
		Domains:         []semantic.Domain{semantic.DomainInterface, semantic.DomainOptics},
	})
	// Populate real IOS-XR interfaces including a subinterface (.3001) and a misleading digit prefix (10/0/0/3).
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "xr1", Interface: "TenGigE0/0/0/3", Field: semantic.IfType, Str: "ethernetCsmacd", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "xr1", Interface: "TenGigE0/0/0/5", Field: semantic.IfType, Str: "ethernetCsmacd", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "xr1", Interface: "TenGigE0/0/0/14", Field: semantic.IfType, Str: "ethernetCsmacd", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "xr1", Interface: "TenGigE0/0/0/14.3001", Field: semantic.IfType, Str: "l2vlan", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "xr1", Interface: "TenGigE10/0/0/3", Field: semantic.IfType, Str: "ethernetCsmacd", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "xr1", Interface: "TwentyFiveGigE0/0/0/31", Field: semantic.IfType, Str: "ethernetCsmacd", RecvTS: at(1)},
		{Domain: semantic.DomainInterface, Device: "xr1", Interface: "HundredGigE0/0/1/0", Field: semantic.IfType, Str: "ethernetCsmacd", RecvTS: at(1)},
	})

	// Replay real IOS-XR native optics fixture (Optics0/0/0/0 empty, Optics0/0/0/3 healthy, Optics0/0/0/5 rx-los).
	for _, resp := range loadFixture(t, "cisco-iosxr-25.2.2", "optics-native.json") {
		r := semantic.Normalize("xr1", resp, at(2))
		if r.DecodeErrors != 0 {
			t.Fatalf("decodeErrors = %d", r.DecodeErrors)
		}
		st.Apply(r.Observations)
	}

	optics, ok := st.Optics("xr1")
	if !ok || len(optics) != 2 {
		t.Fatalf("Optics = %d (%+v), want 2 present transceivers (empty Optics0/0/0/0 excluded)", len(optics), optics)
	}
	if optics[0].Interface != "TenGigE0/0/0/3" || optics[1].Interface != "TenGigE0/0/0/5" {
		t.Fatalf("resolved interfaces = [%s, %s], want [TenGigE0/0/0/3, TenGigE0/0/0/5]", optics[0].Interface, optics[1].Interface)
	}
	o3, ok := st.Optic("xr1", "TenGigE0/0/0/3")
	if !ok || !o3.Present || o3.Thresholds == nil || len(o3.Channels) != 1 || o3.Channels[0].RxPowerDBm == nil {
		t.Fatalf("Optic(TenGigE0/0/0/3) = %+v (ok=%v)", o3, ok)
	}
	o5, ok := st.Optic("xr1", "TenGigE0/0/0/5")
	if !ok || len(o5.Channels) != 1 || o5.Channels[0].RxLOS == nil || !*o5.Channels[0].RxLOS {
		t.Fatalf("Optic(TenGigE0/0/0/5) = %+v, want RxLOS=true", o5)
	}

	// Verify TwentyFiveGigE, HundredGigE, and base physical port next to subinterface (.3001).
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "xr1", Interface: "Optics0/0/0/14", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(3)},
		{Domain: semantic.DomainOptics, Device: "xr1", Interface: "Optics0/0/0/31", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(3)},
		{Domain: semantic.DomainOptics, Device: "xr1", Interface: "Optics0/0/1/0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(3)},
	})
	for _, wantIface := range []string{"TenGigE0/0/0/14", "TwentyFiveGigE0/0/0/31", "HundredGigE0/0/1/0"} {
		if _, ok := st.Optic("xr1", wantIface); !ok {
			t.Errorf("Optic(%q) not resolved", wantIface)
		}
	}
}

// --- sporadic counters on last-change-timestamp devices ---------

// frozen is a counter sample received at recv with the device's last-change time devTS.
func frozen(iface string, f semantic.Field, v uint64, devTS, recv float64) semantic.Observation {
	return semantic.Observation{Domain: semantic.DomainInterface, Device: "leaf01", Interface: iface, Field: f, Uint: v, DeviceTS: at(devTS), RecvTS: at(recv)}
}

func TestApply_sporadicErrorBurst_givesOneRateThenZero(t *testing.T) {
	st, _ := newStore(true, false)
	var got []float64
	feed := func(v uint64, devTS, recv float64) {
		st.Apply([]semantic.Observation{frozen("Ethernet1", semantic.RxErrors, v, devTS, recv)})
		st.Tick(at(recv + 0.5))
		got = append(got, f64(iface(t, st, "Ethernet1").RxErrorsRate))
	}
	for s := 0.0; s < 30; s++ {
		feed(5, 0, s)
	}
	feed(105, 30, 30)
	feed(105, 30, 31)
	feed(105, 30, 32)
	if got[0] != -1 {
		t.Fatalf("first sample rate = %v, want null", got[0])
	}
	for k, r := range got[1:30] {
		if r != 0 {
			t.Fatalf("repeat %d rate = %v, want 0", k+1, r)
		}
	}
	if r := got[30]; r <= 0 {
		t.Fatalf("burst rate = %v, want > 0 (series %v)", r, got)
	}
	if got[31] != 0 || got[32] != 0 {
		t.Fatalf("after burst = %v, want 0", got[31:])
	}
}

func TestApply_quietPortChangingAfterStaleAfter_keepsRateStateOK(t *testing.T) {
	st, _ := newStore(true, false)
	rxTS, rx := 0.0, uint64(0)
	for s := 0.0; s <= 95; s++ {
		if s > 0 && int(s)%30 == 0 { // one 64-byte frame every 30 s
			rxTS, rx = s, rx+64
		}
		st.Apply([]semantic.Observation{
			frozen("Ethernet1", semantic.RxOctets, rx, rxTS, s),
			frozen("Ethernet1", semantic.TxOctets, 0, 0, s),
		})
		st.Tick(at(s + 0.5))
		if i := iface(t, st, "Ethernet1"); s > 0 && i.RateState != RateOK {
			t.Fatalf("t=%v: rate_state = %s, want OK", s, i.RateState)
		}
	}
}

func TestApply_frozenRepeatsThenRealGap_noRateAcrossGap(t *testing.T) {
	st, _ := newStore(true, false)
	for s := 0.0; s < 3; s++ {
		st.Apply([]semantic.Observation{frozen("Ethernet1", semantic.RxErrors, 5, 0, s)})
		st.Tick(at(s + 0.5))
	}
	st.Tick(at(10)) // nothing received for longer than stale_after
	st.Apply([]semantic.Observation{frozen("Ethernet1", semantic.RxErrors, 105, 12, 12)})
	if i := iface(t, st, "Ethernet1"); i.RxErrorsRate != nil {
		t.Fatalf("rate across a gap: %v", f64(i.RxErrorsRate))
	}
}

func TestApply_frozenRepeatsThenReconnect_noRateAcrossReconnect(t *testing.T) {
	st, _ := newStore(true, false)
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(0))
	for s := 0.0; s < 3; s++ {
		st.Apply([]semantic.Observation{frozen("Ethernet1", semantic.RxErrors, 5, 0, s)})
	}
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamDisconnected, errString("EOF"), at(3))
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(4))
	st.Apply([]semantic.Observation{frozen("Ethernet1", semantic.RxErrors, 105, 30, 4)})
	if i := iface(t, st, "Ethernet1"); i.RxErrorsRate != nil {
		t.Fatalf("rate across a reconnect: %v", f64(i.RxErrorsRate))
	}
}

// No Tick runs during the gap (the ticker's blind window, or Apply alone): the
// counter's own arrival gap must still stop a rate.
func TestApply_frozenRepeatsThenRealGapWithoutTick_noRateAcrossGap(t *testing.T) {
	st, _ := newStore(true, false)
	for s := 0.0; s < 3; s++ {
		st.Apply([]semantic.Observation{frozen("Ethernet1", semantic.RxErrors, 5, 0, s)})
	}
	st.Apply([]semantic.Observation{frozen("Ethernet1", semantic.RxErrors, 105, 12, 12)})
	if i := iface(t, st, "Ethernet1"); i.RxErrorsRate != nil {
		t.Fatalf("rate across a gap: %v", f64(i.RxErrorsRate))
	}
}

// One counter falls silent while another on the same interface keeps the
// interface live: the silent counter's gap must still stop a rate.
func TestApply_singleCounterGapOnLiveInterface_noRateAcrossGap(t *testing.T) {
	st, _ := newStore(true, false)
	for s := 0.0; s <= 70; s++ {
		obs := []semantic.Observation{frozen("Ethernet1", semantic.RxOctets, uint64(s)*100, s, s)}
		if s < 3 {
			obs = append(obs, frozen("Ethernet1", semantic.RxErrors, 5, 0, s))
		}
		st.Apply(obs)
		st.Tick(at(s + 0.5))
	}
	st.Apply([]semantic.Observation{frozen("Ethernet1", semantic.RxErrors, 105, 70, 70.2)})
	if i := iface(t, st, "Ethernet1"); i.RxErrorsRate != nil {
		t.Fatalf("rate across a single-counter gap: %v", f64(i.RxErrorsRate))
	}
}

// --- two LLDP agents sharing one identity (NIC firmware + operating system) --

const nicMAC = "00:00:5e:00:53:90"

// agent delivers one LLDP agent's descriptive leaves the way the switch does: one notification each.
func agent(st *Store, sec float64, name, sysDesc, portDesc, mgmtType, mgmt string) {
	for _, o := range []semantic.Observation{
		lldp("Ethernet11", "7", semantic.LLDPSystemName, name, sec),
		lldp("Ethernet11", "7", semantic.LLDPSystemDesc, sysDesc, sec),
		lldp("Ethernet11", "7", semantic.LLDPPortDesc, portDesc, sec),
		lldp("Ethernet11", "7", semantic.LLDPMgmtAddrType, mgmtType, sec),
		lldp("Ethernet11", "7", semantic.LLDPMgmtAddr, mgmt, sec),
	} {
		st.Apply([]semantic.Observation{o})
	}
}

func osAgent(st *Store, sec float64) {
	agent(st, sec, "srv22183", "Red Hat Enterprise Linux 8.10", "eno12399np0", "AFIPv4", "10.2.255.168")
}

func nicAgent(st *Store, sec float64) {
	agent(st, sec, "Broadcom Adv. Dual 25Gb Ethernet", "fw_version:AFW_238", "NIC 1/10/25Gb 20", "AFAll802", nicMAC)
}

// sharedIdentity materializes the one neighbour both agents claim: chassis id == port id == the NIC's MAC.
func sharedIdentity(st *Store) {
	st.Apply([]semantic.Observation{lldp("Ethernet11", "7", semantic.LLDPChassisID, nicMAC, 0), lldp("Ethernet11", "7", semantic.LLDPPortID, nicMAC, 0)})
}

func eth11(t *testing.T, st *Store) LLDPNeighbor {
	t.Helper()
	for _, n := range neighbors(t, st) {
		if n.LocalInterface == "Ethernet11" {
			return n
		}
	}
	t.Fatal("no neighbour on Ethernet11")
	return LLDPNeighbor{}
}

func TestLLDP_twoAgentsOneIdentity_heldFlaggedAndQuiet(t *testing.T) {
	st, sk := newStore(true, false)
	sharedIdentity(st)
	nicAgent(st, 0)
	osAgent(st, 5)   // a first change is an ordinary change
	nicAgent(st, 30) // back to what it just left: two agents, not a rename
	st.Tick(at(31.5))
	n := eth11(t, st)
	if !n.Unstable {
		t.Fatalf("flapping neighbour not flagged: %+v", n)
	}
	if n.RemoteSystemName != "srv22183" || n.RemotePortDescription != "eno12399np0" || n.ManagementAddressType != "AFIPv4" ||
		len(n.ManagementAddresses) != 1 || n.ManagementAddresses[0] != "10.2.255.168" {
		t.Fatalf("held attributes are not the operating system's: %+v", n)
	}
	sk.reset()
	for c := 1.0; c <= 10; c++ { // five more minutes of the same
		osAgent(st, 30*c+5)
		st.Tick(at(30*c + 6.5))
		nicAgent(st, 30*c+30)
		st.Tick(at(30*c + 31.5))
	}
	if got := sk.count(LLDPUpdate); got != 0 {
		t.Fatalf("steady flapping published %d LLDP events, want 0", got)
	}
	if n := eth11(t, st); !n.Unstable || n.RemoteSystemName != "srv22183" || !n.LastSeen.Equal(at(330)) {
		t.Fatalf("after five minutes: %+v", n)
	}
}

func TestLLDP_twoAgentsOneIdentity_movesToTheAgentWithAnIPAddress(t *testing.T) {
	st, sk := newStore(true, false)
	sharedIdentity(st)
	osAgent(st, 0)
	nicAgent(st, 5) // applied: the firmware's values are on display
	sk.reset()
	osAgent(st, 30) // oscillation detected while the firmware is shown
	if n := eth11(t, st); !n.Unstable || n.RemoteSystemName != "Broadcom Adv. Dual 25Gb Ethernet" {
		t.Fatalf("mid-burst the display must stay whole, not half of each agent: %+v", n)
	}
	st.Tick(at(31.5)) // the burst has settled: the agent with an IP management address wins
	if n := eth11(t, st); !n.Unstable || n.RemoteSystemName != "srv22183" || n.RemoteSystemDescription != "Red Hat Enterprise Linux 8.10" ||
		n.ManagementAddresses[0] != "10.2.255.168" {
		t.Fatalf("display did not move to the operating system's agent: %+v", n)
	}
	if got := sk.count(LLDPUpdate); got != 2 {
		t.Fatalf("onset published %d LLDP events, want 2 (flagged, then moved)", got)
	}
}

func TestLLDP_twoAgentsOneIdentity_neitherHasAnIP_staysOnTheFirst(t *testing.T) {
	st, sk := newStore(true, false)
	sharedIdentity(st)
	agent(st, 0, "agent-a", "a", "a0", "AFAll802", nicMAC)
	agent(st, 5, "agent-b", "b", "b0", "AFAll802", "00:00:5e:00:53:91")
	agent(st, 30, "agent-a", "a", "a0", "AFAll802", nicMAC)
	st.Tick(at(31.5))
	sk.reset()
	agent(st, 35, "agent-b", "b", "b0", "AFAll802", "00:00:5e:00:53:91")
	st.Tick(at(36.5))
	if n := eth11(t, st); !n.Unstable || n.RemoteSystemName != "agent-b" || sk.count(LLDPUpdate) != 0 {
		t.Fatalf("want the held agent-b and no events, got %+v events=%d", n, sk.count(LLDPUpdate))
	}
}

func TestLLDP_unstableSettlesAfterFiveQuietMinutes_onWhatTheDeviceHolds(t *testing.T) {
	st, sk := newStore(true, false)
	sharedIdentity(st)
	nicAgent(st, 0)
	osAgent(st, 5)
	nicAgent(st, 30)
	osAgent(st, 35)
	nicAgent(st, 60) // the operating system's agent is then switched off: the firmware stays
	st.Tick(at(61.5))
	sk.reset()
	st.Tick(at(60 + 299))
	if n := eth11(t, st); !n.Unstable || n.RemoteSystemName != "srv22183" || sk.count(LLDPUpdate) != 0 {
		t.Fatalf("settled too early: %+v events=%d", n, sk.count(LLDPUpdate))
	}
	st.Tick(at(60 + 301))
	n := eth11(t, st)
	if n.Unstable || n.RemoteSystemName != "Broadcom Adv. Dual 25Gb Ethernet" || n.ManagementAddresses[0] != nicMAC {
		t.Fatalf("after the hold the device's current values must show: %+v", n)
	}
	if sk.count(LLDPUpdate) != 1 || sk.events[0].Change != "changed" {
		t.Fatalf("settling events = %+v, want one changed", sk.events)
	}
	// stable again: the next change is ordinary and immediate
	st.Apply([]semantic.Observation{lldp("Ethernet11", "7", semantic.LLDPSystemName, "renamed", 400)})
	if n := eth11(t, st); n.Unstable || n.RemoteSystemName != "renamed" {
		t.Fatalf("change after settling: %+v", n)
	}
}

func TestLLDP_renames_areNotFlapping(t *testing.T) {
	st, sk := newStore(true, false)
	st.Apply(identity(0))
	sk.reset()
	name := func(v string, sec float64) {
		st.Apply([]semantic.Observation{lldp("Ethernet49", "3", semantic.LLDPSystemName, v, sec)})
	}
	name("spine02-b", 10)
	name("spine02-c", 20)  // a different value each time: no return
	name("spine02-b", 400) // a return, but more than five minutes after spine02-b was left
	n := neighbors(t, st)[0]
	if n.Unstable || n.RemoteSystemName != "spine02-b" || sk.count(LLDPUpdate) != 3 {
		t.Fatalf("renames: %+v events=%d", n, sk.count(LLDPUpdate))
	}
}

func TestLLDP_unstableNeighbourRemoved_comesBackStable(t *testing.T) {
	st, _ := newStore(true, false)
	sharedIdentity(st)
	nicAgent(st, 0)
	osAgent(st, 5)
	nicAgent(st, 30)
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet11", NeighborKey: "7", Delete: true, RecvTS: at(40)}})
	if n := eth11(t, st); n.Unstable || n.NeighborState != Removed {
		t.Fatalf("removed neighbour still flagged: %+v", n)
	}
	st.Apply([]semantic.Observation{lldp("Ethernet11", "9", semantic.LLDPChassisID, nicMAC, 50), lldp("Ethernet11", "9", semantic.LLDPPortID, nicMAC, 50),
		lldp("Ethernet11", "9", semantic.LLDPSystemName, "Broadcom Adv. Dual 25Gb Ethernet", 50)})
	if n := eth11(t, st); n.Unstable || n.RemoteSystemName != "Broadcom Adv. Dual 25Gb Ethernet" {
		t.Fatalf("re-learned neighbour: %+v", n)
	}
}

func TestLLDP_agingRemovesAliasesAndIncompleteKeys(t *testing.T) {
	sk := &sink{}
	st := New(Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, sk)
	st.AddDevice(Device{Name: "leaf01", Platform: "arista-eos", LLDPAging: true, Domains: []semantic.Domain{semantic.DomainLLDP}})
	dev := st.getDevice("leaf01")
	ls := domainStoreOf[*lldpStore](dev, semantic.DomainLLDP)

	now := t0
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamConnected, nil, now)
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamSynced, nil, now)

	for round := 1; round <= 2; round++ {
		for i := 0; i < 1000; i++ {
			id := fmt.Sprintf("r%d-%d", round, i)
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "c-" + id, Field: semantic.LLDPChassisID, Str: "ch-" + id, RecvTS: now},
				{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "c-" + id, Field: semantic.LLDPPortID, Str: "port1", RecvTS: now},
			})
			if i%2 == 0 {
				st.Apply([]semantic.Observation{
					{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "inc-" + id, Field: semantic.LLDPChassisID, Str: "inc-" + id, RecvTS: now},
				})
			} else {
				st.Apply([]semantic.Observation{
					{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "lu-" + id, Field: semantic.LLDPLastUpdate, Uint: 12345, RecvTS: now},
				})
			}
		}
		if len(ls.pending) != 500 {
			t.Fatalf("round %d: len(ls.pending) = %d, want 500 (last_update_time-only keys must not create pending entries)", round, len(ls.pending))
		}
		// Advance past 2.5*LLDPInterval (75s): complete neighbors age to REMOVED (aliases pruned)
		// and incomplete pending keys expire.
		now = now.Add(76 * time.Second)
		st.Tick(now)
		if len(ls.byOC) != 0 || len(ls.pending) != 0 {
			t.Fatalf("round %d after aging tick: byOC=%d pending=%d, want 0, 0", round, len(ls.byOC), len(ls.pending))
		}
		// Advance past LLDPRemovedRetention (10m): REMOVED neighbors purged.
		now = now.Add(10*time.Minute + time.Second)
		st.Tick(now)
		if len(ls.neighbors) != 0 || len(ls.byOC) != 0 || len(ls.pending) != 0 {
			t.Fatalf("round %d after retention tick: neighbors=%d byOC=%d pending=%d, want 0, 0, 0",
				round, len(ls.neighbors), len(ls.byOC), len(ls.pending))
		}
	}

	// Valid split notification (chassis at t=0, port at t=5s) still materializes with original FirstSeen.
	splitStart := now
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "split-1", Field: semantic.LLDPChassisID, Str: "aa:bb:cc:dd:ee:01", RecvTS: splitStart},
	})
	st.Tick(splitStart.Add(3 * time.Second))
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "split-1", Field: semantic.LLDPPortID, Str: "Ethernet1", RecvTS: splitStart.Add(5 * time.Second)},
	})
	got := neighbors(t, st)
	if len(got) != 1 || !got[0].FirstSeen.Equal(splitStart) || !got[0].LastSeen.Equal(splitStart.Add(5*time.Second)) {
		t.Fatalf("split notification: neighbors=%+v, want FirstSeen=%v LastSeen=%v", got, splitStart, splitStart.Add(5*time.Second))
	}
	if len(ls.byOC) != 1 || len(ls.pending) != 0 {
		t.Fatalf("after split materialize: byOC=%d pending=%d, want 1, 0", len(ls.byOC), len(ls.pending))
	}

	// Reassigning OC ID on an existing neighbor cleans up the previous alias without disappearance.
	sk.reset()
	reassignAt := splitStart.Add(10 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "split-2", Field: semantic.LLDPChassisID, Str: "aa:bb:cc:dd:ee:01", RecvTS: reassignAt},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "split-2", Field: semantic.LLDPPortID, Str: "Ethernet1", RecvTS: reassignAt},
	})
	if len(ls.byOC) != 1 {
		t.Fatalf("after OC ID reassignment: len(ls.byOC) = %d, want 1 (old alias must be pruned)", len(ls.byOC))
	}
	if _, stale := ls.byOC[ocKey{"Ethernet49", "split-1"}]; stale {
		t.Fatalf("old alias split-1 still present in ls.byOC")
	}
	if _, active := ls.byOC[ocKey{"Ethernet49", "split-2"}]; !active {
		t.Fatalf("new alias split-2 missing from ls.byOC")
	}
	// Explicit delete of the retired old OC ID must not remove the neighbor.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "split-1", Delete: true, RecvTS: reassignAt.Add(time.Second)},
	})
	if n := neighbors(t, st); len(n) != 1 || n[0].NeighborState != Present || sk.count(LLDPUpdate) != 0 {
		t.Fatalf("delete of retired OC ID affected neighbor: neighbors=%+v events=%+v", n, sk.events)
	}
}

func TestLLDP_resyncPrunesOldPendingNotFresh(t *testing.T) {
	st, _ := newStore(true, false)
	ls := domainStoreOf[*lldpStore](st.getDevice("leaf01"), semantic.DomainLLDP)

	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{lldp("Ethernet49", "A", semantic.LLDPChassisID, "aa:00:00:00:00:01", 1)})
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamDisconnected, errString("drop"), at(5))
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamConnected, nil, at(10))
	st.Apply([]semantic.Observation{lldp("Ethernet49", "B", semantic.LLDPChassisID, "bb:00:00:00:00:02", 11)})
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamSynced, nil, at(12))

	if _, ok := ls.pending[ocKey{"Ethernet49", "A"}]; ok {
		t.Fatalf("old pending key A survived resync")
	}
	if _, ok := ls.pending[ocKey{"Ethernet49", "B"}]; !ok || len(ls.pending) != 1 {
		t.Fatalf("fresh pending key B missing after resync: pending=%+v", ls.pending)
	}

	// Completing key B materializes it with its original FirstSeen (t=11s).
	st.Apply([]semantic.Observation{lldp("Ethernet49", "B", semantic.LLDPPortID, "Ethernet2", 13)})
	n := neighbors(t, st)
	if len(n) != 1 || n[0].ChassisID != "bb:00:00:00:00:02" || n[0].PortID != "Ethernet2" ||
		!n[0].FirstSeen.Equal(at(11)) || !n[0].LastSeen.Equal(at(13)) {
		t.Fatalf("key B did not materialize cleanly: %+v", n)
	}
	if len(ls.pending) != 0 || len(ls.byOC) != 1 {
		t.Fatalf("after B materialized: pending=%d byOC=%d, want 0, 1", len(ls.pending), len(ls.byOC))
	}

	// A late port-id for pruned key A must not materialize A using stale chassis-id.
	st.Apply([]semantic.Observation{lldp("Ethernet49", "A", semantic.LLDPPortID, "Ethernet1", 13)})
	if len(neighbors(t, st)) != 1 {
		t.Fatalf("pruned key A materialized unexpectedly: %+v", neighbors(t, st))
	}
}

func TestLLDP_onChangeIncompletePendingExpires(t *testing.T) {
	st, _ := newStore(true, false) // ON_CHANGE platform: LLDPAging=false, LLDPInterval=30s -> TTL=75s
	ls := domainStoreOf[*lldpStore](st.getDevice("leaf01"), semantic.DomainLLDP)
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamConnected, nil, at(0))
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamSynced, nil, at(0))

	st.Apply(identity(0))
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet49", NeighborKey: "hb-only", Field: semantic.LLDPLastUpdate, Uint: 99, RecvTS: at(0)},
		lldp("Ethernet49", "orphan", semantic.LLDPChassisID, "cc:00:00:00:00:03", 0),
	})
	if len(ls.pending) != 1 {
		t.Fatalf("len(ls.pending) = %d, want 1", len(ls.pending))
	}

	// At exact boundary (75s), pending entry is kept.
	st.Tick(at(75))
	if len(ls.pending) != 1 {
		t.Fatalf("pending expired at exact boundary (75s): len=%d", len(ls.pending))
	}
	// Past 75s, orphaned pending entry expires while ON_CHANGE neighbor stays Present.
	st.Tick(at(76))
	if len(ls.pending) != 0 {
		t.Fatalf("orphaned pending not expired on ON_CHANGE device: len=%d", len(ls.pending))
	}
	if n := neighbors(t, st); len(n) != 1 || n[0].NeighborState != Present || len(ls.byOC) != 1 {
		t.Fatalf("ON_CHANGE neighbor must stay Present: neighbors=%+v byOC=%d", n, len(ls.byOC))
	}

	// Zero Options{} floors pending TTL at 1 minute so valid split notifications are safe.
	stZero := New(Options{}, nil)
	stZero.AddDevice(Device{Name: "leaf01", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainLLDP}})
	lsZero := domainStoreOf[*lldpStore](stZero.getDevice("leaf01"), semantic.DomainLLDP)
	stZero.Apply([]semantic.Observation{lldp("Ethernet49", "z1", semantic.LLDPChassisID, "dd:00:00:00:00:04", 0)})
	stZero.Tick(at(30))
	if len(lsZero.pending) != 1 {
		t.Fatalf("zero-options pending pruned before 1m floor: len=%d", len(lsZero.pending))
	}
	stZero.Apply([]semantic.Observation{lldp("Ethernet49", "z1", semantic.LLDPPortID, "Ethernet4", 35)})
	if n := neighbors(t, stZero); len(n) != 1 || !n[0].FirstSeen.Equal(at(0)) {
		t.Fatalf("zero-options split notification failed: %+v", n)
	}
	stZero.Apply([]semantic.Observation{lldp("Ethernet49", "z2", semantic.LLDPChassisID, "dd:00:00:00:00:05", 40)})
	stZero.Tick(at(100)) // 60s elapsed: still kept
	if len(lsZero.pending) != 1 {
		t.Fatalf("zero-options pending pruned at exact 60s: len=%d", len(lsZero.pending))
	}
	stZero.Tick(at(101)) // >60s elapsed: pruned
	if len(lsZero.pending) != 0 {
		t.Fatalf("zero-options pending not pruned after 60s floor: len=%d", len(lsZero.pending))
	}
}

func TestLLDP_churnBoundedMaps(t *testing.T) {
	st := New(Options{LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Second}, nil)
	st.AddDevice(Device{Name: "synthetic", LLDPAging: true, Domains: []semantic.Domain{semantic.DomainLLDP}})
	ls := domainStoreOf[*lldpStore](st.getDevice("synthetic"), semantic.DomainLLDP)
	now := t0

	for round := 1; round <= 3; round++ {
		for i := 0; i < 10000; i++ {
			id := fmt.Sprintf("r%d-%d", round, i)
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainLLDP, Device: "synthetic", Interface: "Ethernet1", NeighborKey: "inc-" + id, Field: semantic.LLDPSystemName, Str: "partial", RecvTS: now},
				{Domain: semantic.DomainLLDP, Device: "synthetic", Interface: "Ethernet1", NeighborKey: "lu-" + id, Field: semantic.LLDPLastUpdate, Uint: 1, RecvTS: now},
				{Domain: semantic.DomainLLDP, Device: "synthetic", Interface: "Ethernet1", NeighborKey: "c-" + id, Field: semantic.LLDPChassisID, Str: id, RecvTS: now},
				{Domain: semantic.DomainLLDP, Device: "synthetic", Interface: "Ethernet1", NeighborKey: "c-" + id, Field: semantic.LLDPPortID, Str: "port1", RecvTS: now},
			})
		}
		now = now.Add(76 * time.Second)
		st.Tick(now)
		now = now.Add(11 * time.Second)
		st.Tick(now)
		if len(ls.neighbors) != 0 || len(ls.byOC) != 0 || len(ls.pending) != 0 {
			t.Fatalf("round %d leaked state: neighbors=%d byOC=%d pending=%d",
				round, len(ls.neighbors), len(ls.byOC), len(ls.pending))
		}
	}
}

func TestStore_counterCompaction_fieldDeleteGapFrozenCachedAndSparse(t *testing.T) {
	t.Run("field_delete_and_full_clear_compaction", func(t *testing.T) {
		st, _ := newStore(true, false)
		sampleBoth(st, "Ethernet1", 1000, 500, 0)
		sampleBoth(st, "Ethernet1", 2000, 1500, 1)
		got := iface(t, st, "Ethernet1")
		if f64(got.RxBps) != 8000 || f64(got.TxBps) != 8000 || got.RateState != RateOK {
			t.Fatalf("initial rates: rx=%v tx=%v state=%s", f64(got.RxBps), f64(got.TxBps), got.RateState)
		}

		// Delete only RxOctets: RxOctets/RxBps and its slot baseline are cleared,
		// while TxOctets/TxBps keep producing rates uninterrupted.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.RxOctets, Delete: true, DeviceTS: at(1.5), RecvTS: at(1.5)},
		})
		got = iface(t, st, "Ethernet1")
		if got.RxOctets != nil || got.RxBps != nil {
			t.Fatalf("RxOctets/RxBps must be nil after delete: octets=%v bps=%v", got.RxOctets, got.RxBps)
		}
		if got.TxOctets == nil || *got.TxOctets != 1500 || f64(got.TxBps) != 8000 {
			t.Fatalf("Tx must remain intact after Rx delete: octets=%v bps=%v", got.TxOctets, got.TxBps)
		}
		rawIf := st.devices["leaf01"].ifaces.interfaces["Ethernet1"]
		if rawIf.counters == nil || !rawIf.counters.hasAny() {
			t.Fatalf("counters table must stay active while TxOctets remains")
		}

		// Next sample: Tx continues computing a rate uninterrupted, while Rx re-initializes (no rate yet).
		sampleBoth(st, "Ethernet1", 5000, 2500, 2)
		got = iface(t, st, "Ethernet1")
		if got.RxBps != nil || got.RxOctets == nil || *got.RxOctets != 5000 {
			t.Fatalf("first Rx sample after delete must re-initialize: octets=%v bps=%v", got.RxOctets, got.RxBps)
		}
		if f64(got.TxBps) != 8000 {
			t.Fatalf("Tx rate must continue uninterrupted: got %v, want 8000", f64(got.TxBps))
		}

		// Second Rx sample produces a valid rate from the fresh baseline.
		sampleBoth(st, "Ethernet1", 6000, 3500, 3)
		got = iface(t, st, "Ethernet1")
		if f64(got.RxBps) != 8000 || f64(got.TxBps) != 8000 || got.RateState != RateOK {
			t.Fatalf("recovered rates: rx=%v tx=%v state=%s", f64(got.RxBps), f64(got.TxBps), got.RateState)
		}

		// Deleting ALL counter fields compacts i.counters back to nil.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.RxOctets, Delete: true, DeviceTS: at(4), RecvTS: at(4)},
			{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.TxOctets, Delete: true, DeviceTS: at(4), RecvTS: at(4)},
		})
		if rawIf.counters != nil {
			t.Fatalf("deleting all counter fields must compact i.counters to nil, got %+v", rawIf.counters)
		}
		// Deleting a counter field again when i.counters is already nil is a safe no-op.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Field: semantic.RxOctets, Delete: true, DeviceTS: at(4.5), RecvTS: at(4.5)},
		})
		if rawIf.counters != nil {
			t.Fatalf("repeated counter delete must keep i.counters nil")
		}
	})

	t.Run("collector_time_gap_rebaselines_only_silent_counter", func(t *testing.T) {
		st, _ := newStore(true, false)
		// Both RxOctets and RxErrors arrive at t=0,1,2.
		for s := 0.0; s <= 2; s++ {
			st.Apply([]semantic.Observation{
				frozen("Ethernet1", semantic.RxOctets, uint64(s)*1000, s, s),
				frozen("Ethernet1", semantic.RxErrors, 10+uint64(s), s, s),
			})
		}
		got := iface(t, st, "Ethernet1")
		if f64(got.RxBps) != 8000 || f64(got.RxErrorsRate) != 1 {
			t.Fatalf("before gap: rxBps=%v rxErrRate=%v", f64(got.RxBps), f64(got.RxErrorsRate))
		}
		// RxOctets keeps arriving every second through t=9 while RxErrors goes silent (> 5s StaleAfter).
		for s := 3.0; s <= 9; s++ {
			st.Apply([]semantic.Observation{
				frozen("Ethernet1", semantic.RxOctets, uint64(s)*1000, s, s),
			})
			if r := f64(iface(t, st, "Ethernet1").RxBps); r != 8000 {
				t.Fatalf("t=%v: RxOctets disrupted: got %v, want 8000", s, r)
			}
		}
		// RxErrors returns at t=10 (8s collector gap > 5s MaxGap): re-baselines only RxErrors.
		st.Apply([]semantic.Observation{
			frozen("Ethernet1", semantic.RxOctets, 10*1000, 10, 10),
			frozen("Ethernet1", semantic.RxErrors, 112, 10, 10),
		})
		got = iface(t, st, "Ethernet1")
		if got.RxErrorsRate != nil {
			t.Fatalf("RxErrors after >MaxGap silence must re-baseline (nil rate), got %v", *got.RxErrorsRate)
		}
		if f64(got.RxBps) != 8000 {
			t.Fatalf("RxOctets must stay undisturbed at 8000 bps, got %v", f64(got.RxBps))
		}
		// Next sample computes RxErrorsRate from the new baseline.
		st.Apply([]semantic.Observation{
			frozen("Ethernet1", semantic.RxOctets, 11*1000, 11, 11),
			frozen("Ethernet1", semantic.RxErrors, 117, 11, 11),
		})
		got = iface(t, st, "Ethernet1")
		if f64(got.RxErrorsRate) != 5 || f64(got.RxBps) != 8000 {
			t.Fatalf("after recovery: rxErrRate=%v rxBps=%v", f64(got.RxErrorsRate), f64(got.RxBps))
		}
	})

	t.Run("frozen_timestamp_eos_and_cached_counters_iosxr", func(t *testing.T) {
		// EOS: frozen-timestamp repeat (dt == 0, same value) yields 0 rate and holds baseline
		// across > StaleAfter until a later jump yields a rate.
		st, _ := newStore(true, false)
		st.Apply([]semantic.Observation{frozen("Ethernet1", semantic.RxOctets, 1000, 0, 0)})
		for s := 1.0; s <= 10; s++ {
			st.Apply([]semantic.Observation{frozen("Ethernet1", semantic.RxOctets, 1000, 0, s)})
			if got := iface(t, st, "Ethernet1"); got.RxBps == nil || *got.RxBps != 0 {
				t.Fatalf("EOS frozen repeat t=%v: rxBps=%v, want 0", s, got.RxBps)
			}
		}
		// Jump after 11s (> 5s StaleAfter) with held baseline still yields a rate.
		st.Apply([]semantic.Observation{frozen("Ethernet1", semantic.RxOctets, 2100, 11, 11)})
		got := iface(t, st, "Ethernet1")
		wantBps := 1100.0 * 8 / 11.0
		if got.RxBps == nil || math.Abs(*got.RxBps-wantBps) > 1e-6 {
			t.Fatalf("EOS jump after frozen repeats: rxBps=%v, want %v", got.RxBps, wantBps)
		}

		// IOS-XR: CounterMaxGap > 0 -> same timestamp folds and preserves prior rate.
		xr, _ := newCachedCounterStore()
		xr.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "TenGigE0/0/0/1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: at(0), RecvTS: at(0)},
		})
		xr.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "TenGigE0/0/0/1", Field: semantic.RxOctets, Uint: 2000, DeviceTS: at(1), RecvTS: at(1)},
		})
		if r := f64(iface(t, xr, "TenGigE0/0/0/1").RxBps); r != 8000 {
			t.Fatalf("IOS-XR initial rate = %v, want 8000", r)
		}
		for s := 2.0; s <= 45; s++ {
			xr.Apply([]semantic.Observation{
				{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "TenGigE0/0/0/1", Field: semantic.RxOctets, Uint: 2000, DeviceTS: at(1), RecvTS: at(s)},
			})
			if r := f64(iface(t, xr, "TenGigE0/0/0/1").RxBps); r != 8000 {
				t.Fatalf("IOS-XR cached repeat t=%v must fold and preserve 8000 bps, got %v", s, r)
			}
		}
		// Cache refreshes at t=46 (45s <= 120s CounterMaxGap): computes new rate.
		xr.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "TenGigE0/0/0/1", Field: semantic.RxOctets, Uint: 2000 + 45*500, DeviceTS: at(46), RecvTS: at(46)},
		})
		if r := f64(iface(t, xr, "TenGigE0/0/0/1").RxBps); math.Abs(r-4000) > 1e-6 {
			t.Fatalf("IOS-XR cache refresh rate = %v, want 4000", r)
		}
	})

	t.Run("counterless_sparse_interfaces_acx_and_eos_vlan", func(t *testing.T) {
		st, _ := newStore(true, false)
		st.AddDevice(Device{
			Name:                  "acx1",
			Platform:              "juniper-junos-acx",
			Address:               "192.0.2.9:32767",
			Capacity:              gigCapacity,
			PerInterfaceStaleness: true,
			NoPortCounters:        true,
		})
		// EOS Vlan100 (counterless) + Ethernet1 (with counters to keep EOS interface domain live)
		st.Apply([]semantic.Observation{
			str("Vlan100", semantic.OperStatus, "UP", 0),
			counter("Ethernet1", semantic.RxOctets, 1000, 0),
		})
		// ACX xe-0/0/1 (counterless) + em0 (with counters to keep ACX interface domain live)
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "acx1", Interface: "xe-0/0/1", Field: semantic.OperStatus, Str: "UP", DeviceTS: at(0), RecvTS: at(0.01)},
			{Domain: semantic.DomainInterface, Device: "acx1", Interface: "em0", Field: semantic.RxOctets, Uint: 1000, DeviceTS: at(0), RecvTS: at(0.01)},
		})

		if st.devices["leaf01"].ifaces.interfaces["Vlan100"].counters != nil {
			t.Fatal("EOS Vlan100 must keep i.counters == nil")
		}
		if st.devices["acx1"].ifaces.interfaces["xe-0/0/1"].counters != nil {
			t.Fatal("ACX xe-0/0/1 must keep i.counters == nil")
		}

		// Advance past StaleAfter while keeping both domains live via other ports.
		for s := 1.0; s <= 8; s++ {
			st.Apply([]semantic.Observation{
				counter("Ethernet1", semantic.RxOctets, 1000+uint64(s)*100, s),
				{Domain: semantic.DomainInterface, Device: "acx1", Interface: "em0", Field: semantic.RxOctets, Uint: 1000 + uint64(s)*100, DeviceTS: at(s), RecvTS: at(s + 0.01)},
			})
			st.Tick(at(s + 0.5))
		}
		vlan := iface(t, st, "Vlan100")
		if vlan.TelemetryState != Live || vlan.RateState != RateInitializing {
			t.Fatalf("EOS Vlan100 = %s/%s, want LIVE/INITIALIZING", vlan.TelemetryState, vlan.RateState)
		}
		acxPort, _ := st.Interface("acx1", "xe-0/0/1")
		if acxPort.TelemetryState != Live || acxPort.RateState != RateUnsupported {
			t.Fatalf("ACX xe-0/0/1 = %s/%s, want LIVE/UNSUPPORTED", acxPort.TelemetryState, acxPort.RateState)
		}
		if st.devices["leaf01"].ifaces.interfaces["Vlan100"].counters != nil || st.devices["acx1"].ifaces.interfaces["xe-0/0/1"].counters != nil {
			t.Fatal("counterless interfaces must still have nil counters table after ticks")
		}
	})

	t.Run("delete_and_recreate_interface_starts_fresh", func(t *testing.T) {
		st, _ := newStore(true, false)
		sampleBoth(st, "Ethernet1", 1000, 500, 0)
		sampleBoth(st, "Ethernet1", 2000, 1500, 1)
		if got := iface(t, st, "Ethernet1"); got.RateState != RateOK || f64(got.RxBps) != 8000 {
			t.Fatalf("before delete: %+v", got)
		}

		// Entity delete removes the interface completely.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1", Delete: true, RecvTS: at(2)},
		})
		if _, ok := st.Interface("leaf01", "Ethernet1"); ok {
			t.Fatal("Ethernet1 must be gone after entity delete")
		}

		// Recreate with OperStatus only -> counters must be nil.
		st.Apply([]semantic.Observation{str("Ethernet1", semantic.OperStatus, "UP", 3)})
		if st.devices["leaf01"].ifaces.interfaces["Ethernet1"].counters != nil {
			t.Fatal("recreated counterless Ethernet1 must have nil counters")
		}

		// First counter sample after recreate initializes fresh (no rate from pre-delete baseline).
		sampleBoth(st, "Ethernet1", 5000, 5000, 3.5)
		got := iface(t, st, "Ethernet1")
		if got.RxBps != nil || got.TxBps != nil || got.RateState != RateInitializing {
			t.Fatalf("first sample after recreate must initialize: rx=%v tx=%v state=%s", got.RxBps, got.TxBps, got.RateState)
		}

		// Second sample produces rate from fresh baseline only.
		sampleBoth(st, "Ethernet1", 5500, 5250, 4.5)
		got = iface(t, st, "Ethernet1")
		if f64(got.RxBps) != 4000 || f64(got.TxBps) != 2000 || got.RateState != RateOK {
			t.Fatalf("second sample after recreate: rx=%v tx=%v state=%s", f64(got.RxBps), f64(got.TxBps), got.RateState)
		}
	})
}

func TestCounterSlot_update_matchesTrackerAndTableLifecycle(t *testing.T) {
	// Verify counterIndex covers all 17 counters and rejects non-counters.
	allCounters := []semantic.Field{
		semantic.RxOctets, semantic.TxOctets,
		semantic.RxPkts, semantic.TxPkts,
		semantic.RxErrors, semantic.TxErrors,
		semantic.RxDiscards, semantic.TxDiscards,
		semantic.RxFCSErrors,
		semantic.RxUnicastPkts, semantic.TxUnicastPkts,
		semantic.RxMulticastPkts, semantic.TxMulticastPkts,
		semantic.RxBroadcastPkts, semantic.TxBroadcastPkts,
		semantic.RxPausePkts, semantic.TxPausePkts,
	}
	seen := make(map[int]bool, len(allCounters))
	for wantIdx, f := range allCounters {
		idx, ok := counterIndex(f)
		if !ok || idx != wantIdx || seen[idx] {
			t.Fatalf("counterIndex(%q) = (%d, %v), want (%d, true)", f, idx, ok, wantIdx)
		}
		seen[idx] = true
	}
	if _, ok := counterIndex(semantic.OperStatus); ok {
		t.Fatal("counterIndex(OperStatus) = true, want false")
	}

	// Nil counterTable safety.
	var nilTbl *counterTable
	if nilTbl.hasAny() {
		t.Fatal("nil counterTable.hasAny() must be false")
	}
	nilTbl.dropAll()
	nilTbl.clear(0)

	// counterTable active bitmask + dropAll (preserves active) + clear (clears bit).
	tbl := &counterTable{}
	if tbl.hasAny() {
		t.Fatal("empty counterTable.hasAny() must be false")
	}
	tbl.active |= 1 << 0
	tbl.slots[0].update(100, t0, t0, time.Second, 5*time.Second, false)
	if !tbl.hasAny() {
		t.Fatal("counterTable with bit 0 must report hasAny() == true")
	}
	tbl.dropAll()
	if !tbl.hasAny() || tbl.slots[0] != (counterSlot{}) {
		t.Fatalf("dropAll must clear slot baselines while keeping active bit: active=%b slot=%+v", tbl.active, tbl.slots[0])
	}
	if _, out := tbl.slots[0].update(200, t0.Add(time.Second), t0.Add(time.Second), time.Second, 5*time.Second, false); out != rate.Initializing {
		t.Fatalf("first update after dropAll = %v, want Initializing", out)
	}
	tbl.clear(0)
	if tbl.hasAny() {
		t.Fatalf("clear(0) must clear active bit: active=%b", tbl.active)
	}

	// Exercise every branch of counterSlot.update and verify parity with rate.Tracker.Update.
	const (
		interval = time.Second
		maxGap   = 5 * time.Second
	)
	var slot counterSlot
	// 1. Initializing with zero recvTS (must leave lastRecv zero).
	if r, out := slot.update(1000, t0, time.Time{}, interval, maxGap, false); out != rate.Initializing || r != 0 || !slot.lastRecv.IsZero() {
		t.Fatalf("init(zero recvTS): got (%v, %v, lastRecv=%v)", r, out, slot.lastRecv)
	}
	// 2. Folded: dt < interval/2.
	if r, out := slot.update(1050, t0.Add(100*time.Millisecond), t0.Add(100*time.Millisecond), interval, maxGap, false); out != rate.Folded || r != 0 {
		t.Fatalf("folded: got (%v, %v), want (0, Folded)", r, out)
	}
	// 3. Normal OK rate computed against original baseline.
	if r, out := slot.update(2000, t0.Add(time.Second), t0.Add(time.Second), interval, maxGap, false); out != rate.OK || math.Abs(r-1000) > 1e-6 {
		t.Fatalf("ok: got (%v, %v), want (1000, OK)", r, out)
	}
	// 4. Reset: v < prev.
	if r, out := slot.update(100, t0.Add(2*time.Second), t0.Add(2*time.Second), interval, maxGap, false); out != rate.Reset || r != 0 {
		t.Fatalf("reset: got (%v, %v), want (0, Reset)", r, out)
	}
	// 5. ClockStep: dt <= 0 with v != prev.
	if r, out := slot.update(200, t0.Add(time.Second), t0.Add(3*time.Second), interval, maxGap, false); out != rate.ClockStep || r != 0 {
		t.Fatalf("clock step: got (%v, %v), want (0, ClockStep)", r, out)
	}
	// 6. Backward step with identical value (dt < 0, v == prev): OK=0 and must NOT bridge maxGap.
	if r, out := slot.update(200, t0, t0.Add(4*time.Second), interval, maxGap, false); out != rate.OK || r != 0 {
		t.Fatalf("backward repeat: got (%v, %v), want (0, OK)", r, out)
	}
	// 7. Device-time Gap: dt > maxGap while !held (collector recvTS stayed within maxGap).
	if r, out := slot.update(500, t0.Add(20*time.Second), t0.Add(5*time.Second), interval, maxGap, false); out != rate.Gap || r != 0 {
		t.Fatalf("device gap: got (%v, %v), want (0, Gap)", r, out)
	}
	// 8. Frozen repeat (dt == 0, v == prev, cached=false) holds baseline across device-time
	//    maxGap, while a collector-time recvTS gap drops the baseline to Initializing.
	if r, out := slot.update(500, t0.Add(20*time.Second), t0.Add(6*time.Second), interval, maxGap, false); out != rate.OK || r != 0 {
		t.Fatalf("frozen repeat: got (%v, %v), want (0, OK)", r, out)
	}
	if r, out := slot.update(600, t0.Add(30*time.Second), t0.Add(7*time.Second), interval, maxGap, false); out != rate.OK || math.Abs(r-10) > 1e-6 {
		t.Fatalf("held baseline across device gap: got (%v, %v), want (10, OK)", r, out)
	}
	if r, out := slot.update(900, t0.Add(31*time.Second), t0.Add(15*time.Second), interval, maxGap, false); out != rate.Initializing || r != 0 {
		t.Fatalf("collector gap drop: got (%v, %v), want (0, Initializing)", r, out)
	}
	// 9. Cached mode: duplicate (dt == 0, v == prev) folds without bridging maxGap.
	if r, out := slot.update(900, t0.Add(31*time.Second), t0.Add(16*time.Second), interval, maxGap, true); out != rate.Folded || r != 0 {
		t.Fatalf("cached duplicate: got (%v, %v), want (0, Folded)", r, out)
	}
	if r, out := slot.update(1000, t0.Add(50*time.Second), t0.Add(17*time.Second), interval, maxGap, true); out != rate.Gap || r != 0 {
		t.Fatalf("cached after device gap: got (%v, %v), want (0, Gap)", r, out)
	}
}

func TestStore_lazyDomains_disabledInterfaceAndUnusedDomainsSafeAndEmpty(t *testing.T) {
	sk := &sink{}
	st := New(Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, sk)

	// Device with only BGP and System enabled: interface, lldp, optics, isis, bfd, ospf, hardware, lsdb are disabled.
	st.AddDevice(Device{
		Name:     "sparse01",
		Platform: "juniper-junos",
		Address:  "192.0.2.50:32767",
		Domains:  []semantic.Domain{semantic.DomainBGP, semantic.DomainSystem},
	})
	dev := st.getDevice("sparse01")
	if dev == nil {
		t.Fatal("sparse01 missing")
	}

	disabled := []semantic.Domain{
		semantic.DomainInterface,
		semantic.DomainLLDP,
		semantic.DomainOptics,
		semantic.DomainISIS,
		semantic.DomainBFD,
		semantic.DomainOSPF,
		semantic.DomainHardware,
		semantic.DomainLSDB,
		semantic.DomainAlarms,
		semantic.DomainResources,
		semantic.DomainNTP,
		semantic.DomainEVPN,
		semantic.DomainVXLAN,
	}
	dev.mu.RLock()
	if dev.ifaces != nil {
		t.Fatal("dev.ifaces must be nil when DomainInterface is disabled")
	}
	for _, dom := range disabled {
		if dev.stores[dom] != nil {
			t.Fatalf("disabled domain %q has non-nil store: %T", dom, dev.stores[dom])
		}
		if dev.domains[dom] != nil {
			t.Fatalf("disabled domain %q has non-nil domainState", dom)
		}
	}
	for _, dom := range []semantic.Domain{semantic.DomainBGP, semantic.DomainSystem} {
		if dev.stores[dom] == nil {
			t.Fatalf("enabled domain %q has nil store", dom)
		}
	}
	dev.mu.RUnlock()

	// Observations for disabled domains are safely ignored and never allocate disabled stores.
	st.Apply([]semantic.Observation{
		{Device: "sparse01", Domain: semantic.DomainInterface, Interface: "et-0/0/0", Field: semantic.OperStatus, Str: "UP", RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainLLDP, Interface: "et-0/0/0", NeighborKey: "n1", Field: semantic.LLDPChassisID, Str: "aa:bb", RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainOptics, Interface: "et-0/0/0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainISIS, Interface: "et-0/0/0", NeighborKey: "0001", Field: semantic.ISISAdjState, Str: "UP", RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainBFD, Interface: "et-0/0/0", NeighborKey: "16", Field: semantic.BFDSessionState, Str: "UP", RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainOSPF, Interface: "et-0/0/0", NeighborKey: "1.1.1.1", Extra: &semantic.Scope{Area: "0"}, Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainHardware, Interface: "PSU1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainLSDB, Extra: &semantic.Scope{Level: 2, LSP: "0001.00-00"}, Field: semantic.LSDBSequence, Uint: 1, RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainAlarms, NeighborKey: "A1", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainResources, NeighborKey: "0", Field: semantic.CPUTotalInstant, Float: 10, RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainNTP, Field: semantic.NTPEnabled, Bool: true, RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainEVPN, Interface: "403", Field: semantic.EVPNVNI, Uint: 30403, RecvTS: at(1)},
		{Device: "sparse01", Domain: semantic.DomainVXLAN, Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: at(1)},
	})
	// Single-domain Apply on disabled interface must also be ignored cleanly.
	st.Apply([]semantic.Observation{
		{Device: "sparse01", Domain: semantic.DomainInterface, Interface: "et-0/0/0", Field: semantic.RxOctets, Uint: 100, RecvTS: at(2)},
	})
	dev.mu.RLock()
	for _, dom := range disabled {
		if dev.stores[dom] != nil {
			t.Fatalf("disabled domain %q allocated after Apply", dom)
		}
	}
	dev.mu.RUnlock()

	// SetStream on all domains (enabled + disabled) and Tick must never panic.
	for _, dom := range semantic.AllDomains() {
		st.SetStream("sparse01", dom, gnmi.StreamConnected, nil, at(3))
		st.SetStream("sparse01", dom, gnmi.StreamSynced, nil, at(4))
		st.SetStream("sparse01", dom, gnmi.StreamDisconnected, errString("drop"), at(5))
	}
	st.Tick(at(100))

	// Every Store read returns clean empty results and ok==true for existing device.
	if ifs, ok := st.Interfaces("sparse01"); !ok || ifs == nil || len(ifs) != 0 {
		t.Fatalf("Interfaces = (%v, %v), want empty non-nil slice, true", ifs, ok)
	}
	if _, ok := st.Interface("sparse01", "et-0/0/0"); ok {
		t.Fatal("Interface(disabled) = true, want false")
	}
	if ns, ok := st.Neighbors("sparse01"); !ok || ns == nil || len(ns) != 0 {
		t.Fatalf("Neighbors = (%v, %v), want empty non-nil slice, true", ns, ok)
	}
	if ns, ok := st.NeighborsOf("sparse01", "et-0/0/0"); !ok || ns == nil || len(ns) != 0 {
		t.Fatalf("NeighborsOf = (%v, %v), want empty non-nil slice, true", ns, ok)
	}
	if ns := st.AllNeighbors(); len(ns) != 0 {
		t.Fatalf("AllNeighbors = %v, want empty", ns)
	}
	if ops, ok := st.Optics("sparse01"); !ok || ops == nil || len(ops) != 0 {
		t.Fatalf("Optics = (%v, %v), want empty non-nil slice, true", ops, ok)
	}
	if _, ok := st.Optic("sparse01", "et-0/0/0"); ok {
		t.Fatal("Optic(disabled) = true, want false")
	}
	if ops := st.AllOptics(); len(ops) != 0 {
		t.Fatalf("AllOptics = %v, want empty", ops)
	}
	if adjs, ok := st.Adjacencies("sparse01"); !ok || adjs == nil || len(adjs) != 0 {
		t.Fatalf("Adjacencies = (%v, %v), want empty non-nil slice, true", adjs, ok)
	}
	if adjs := st.AllAdjacencies(); len(adjs) != 0 {
		t.Fatalf("AllAdjacencies = %v, want empty", adjs)
	}
	if bs, ok := st.BFDSessions("sparse01"); !ok || bs == nil || len(bs) != 0 {
		t.Fatalf("BFDSessions = (%v, %v), want empty non-nil slice, true", bs, ok)
	}
	if bs := st.AllBFDSessions(); len(bs) != 0 {
		t.Fatalf("AllBFDSessions = %v, want empty", bs)
	}
	if os, ok := st.OSPFAdjacencies("sparse01"); !ok || os == nil || len(os) != 0 {
		t.Fatalf("OSPFAdjacencies = (%v, %v), want empty non-nil slice, true", os, ok)
	}
	if al, ok := st.Alarms("sparse01"); !ok || al == nil || len(al) != 0 {
		t.Fatalf("Alarms = (%v, %v), want empty non-nil slice, true", al, ok)
	}
	if al := st.AllAlarms(); al == nil || len(al) != 0 {
		t.Fatalf("AllAlarms = %v, want empty non-nil slice", al)
	}
	if res, ok := st.Resources("sparse01"); !ok || res.Device != "sparse01" || res.HasData() || res.CPUCores == nil || res.ComponentCPUs == nil {
		t.Fatalf("Resources(disabled) = (%+v, %v), want empty DeviceResources, true", res, ok)
	}
	if res := st.AllResources(); res == nil || len(res) != 0 {
		t.Fatalf("AllResources = %v, want empty non-nil slice", res)
	}
	if ntp, ok := st.NTP("sparse01"); !ok || ntp.Device != "sparse01" || ntp.HasData() || ntp.Servers == nil || len(ntp.Servers) != 0 {
		t.Fatalf("NTP(disabled) = (%+v, %v), want empty DeviceNTP, true", ntp, ok)
	}
	if ntps := st.AllNTP(); ntps == nil || len(ntps) != 0 {
		t.Fatalf("AllNTP = %v, want empty non-nil slice", ntps)
	}
	if _, ok := st.EVPN("sparse01"); ok {
		t.Fatal("EVPN(disabled) = true, want false")
	}
	if evs := st.AllEVPN(); evs == nil || len(evs) != 0 {
		t.Fatalf("AllEVPN = %v, want empty non-nil slice", evs)
	}
	if _, ok := st.VXLAN("sparse01"); ok {
		t.Fatal("VXLAN(disabled) = true, want false")
	}
	if vxs := st.AllVXLAN(); vxs == nil || len(vxs) != 0 {
		t.Fatalf("AllVXLAN = %v, want empty non-nil slice", vxs)
	}
	if os := st.AllOSPFAdjacencies(); len(os) != 0 {
		t.Fatalf("AllOSPFAdjacencies = %v, want empty", os)
	}
	if bn, ok := st.BGPNeighbors("sparse01"); !ok || bn == nil || len(bn) != 0 {
		t.Fatalf("BGPNeighbors = (%v, %v), want empty non-nil slice, true", bn, ok)
	}
	if bg, ok := st.BGPPeerGroups("sparse01"); !ok || bg == nil || len(bg) != 0 {
		t.Fatalf("BGPPeerGroups = (%v, %v), want empty non-nil slice, true", bg, ok)
	}
	if hw, ok := st.Hardware("sparse01"); !ok || hw.Device != "sparse01" || hw.PSUs == nil || len(hw.PSUs) != 0 || hw.Fans == nil || len(hw.Fans) != 0 || hw.TempSensors == nil || len(hw.TempSensors) != 0 || hw.TotalPowerW != nil {
		t.Fatalf("Hardware = (%+v, %v), want empty DeviceHardware, true", hw, ok)
	}
	if hw := st.AllHardware(); len(hw) != 0 {
		t.Fatalf("AllHardware = %v, want empty", hw)
	}
	if links := st.Links(); len(links) != 0 {
		t.Fatalf("Links = %v, want empty", links)
	}
	if topo := st.Topology(); len(topo.Sources) != 0 || len(topo.Nodes) != 0 || len(topo.Links) != 0 {
		t.Fatalf("Topology = %+v, want empty", topo)
	}
	if h := st.Health(); h.Total != 1 || h.Stale != 1 {
		t.Fatalf("Health = %+v, want Total=1 Stale=1", h)
	}

	// Default Domains: nil keeps [interface, lldp, optics] enabled and all other 7 domains nil.
	st.AddDevice(Device{Name: "default01", Platform: "arista-eos"})
	def := st.getDevice("default01")
	def.mu.RLock()
	for _, dom := range []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainOptics} {
		if def.stores[dom] == nil {
			t.Fatalf("default01 missing default domain store %q", dom)
		}
	}
	for _, dom := range []semantic.Domain{semantic.DomainISIS, semantic.DomainLSDB, semantic.DomainBGP, semantic.DomainSystem, semantic.DomainHardware, semantic.DomainBFD, semantic.DomainOSPF, semantic.DomainAlarms, semantic.DomainResources, semantic.DomainNTP, semantic.DomainEVPN, semantic.DomainVXLAN} {
		if def.stores[dom] != nil {
			t.Fatalf("default01 unexpectedly allocated unused domain %q", dom)
		}
	}
	def.mu.RUnlock()
	if bn, ok := st.BGPNeighbors("default01"); !ok || bn == nil || len(bn) != 0 {
		t.Fatalf("BGPNeighbors(disabled) = (%v, %v), want empty non-nil slice, true", bn, ok)
	}
	if bg, ok := st.BGPPeerGroups("default01"); !ok || bg == nil || len(bg) != 0 {
		t.Fatalf("BGPPeerGroups(disabled) = (%v, %v), want empty non-nil slice, true", bg, ok)
	}

	// Mixed-domain batch containing DomainInterface + DomainLLDP dispatches through interfaceStore.Apply.
	st.Apply([]semantic.Observation{
		{Device: "default01", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.OperStatus, Str: "UP", RecvTS: at(10)},
		{Device: "default01", Domain: semantic.DomainLLDP, Interface: "Ethernet1", NeighborKey: "n1", Field: semantic.LLDPChassisID, Str: "aa:bb:cc:dd:ee:ff", RecvTS: at(10)},
		{Device: "default01", Domain: semantic.DomainLLDP, Interface: "Ethernet1", NeighborKey: "n1", Field: semantic.LLDPPortID, Str: "Ethernet2", RecvTS: at(10)},
	})
	if ifs, ok := st.Interfaces("default01"); !ok || len(ifs) != 1 || ifs[0].OperState != "UP" {
		t.Fatalf("mixed batch Interfaces = (%+v, %v), want 1 UP", ifs, ok)
	}
	if ns, ok := st.Neighbors("default01"); !ok || len(ns) != 1 || ns[0].PortID != "Ethernet2" {
		t.Fatalf("mixed batch Neighbors = (%+v, %v), want 1 neighbor", ns, ok)
	}
}

func TestStore_DomainConnected_states(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)

	// Unknown device -> false.
	if st.DomainConnected("ghost", semantic.DomainInterface) {
		t.Fatal("unknown device must report DomainConnected == false")
	}

	st.AddDevice(Device{
		Name:     "leaf01",
		Platform: "arista-eos",
		Domains:  []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP},
	})

	// Missing (disabled) domain -> false.
	if st.DomainConnected("leaf01", semantic.DomainBGP) {
		t.Fatal("disabled domain must report DomainConnected == false")
	}
	if st.DomainConnected("leaf01", semantic.DomainOptics) {
		t.Fatal("disabled optics domain must report DomainConnected == false")
	}

	// Initially disconnected -> false.
	if st.DomainConnected("leaf01", semantic.DomainInterface) {
		t.Fatal("newly registered domain must report DomainConnected == false")
	}

	// Connected -> true (other domains remain false).
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(0))
	if !st.DomainConnected("leaf01", semantic.DomainInterface) {
		t.Fatal("connected interface domain must report DomainConnected == true")
	}
	if st.DomainConnected("leaf01", semantic.DomainLLDP) {
		t.Fatal("disconnected lldp domain must stay DomainConnected == false")
	}

	// Synced keeps connected == true.
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamSynced, nil, at(1))
	if !st.DomainConnected("leaf01", semantic.DomainInterface) {
		t.Fatal("synced interface domain must report DomainConnected == true")
	}

	// Zero allocations on hot lookup.
	if allocs := testing.AllocsPerRun(200, func() {
		if !st.DomainConnected("leaf01", semantic.DomainInterface) {
			t.Fatal("expected connected")
		}
	}); allocs != 0 {
		t.Fatalf("DomainConnected allocated %.2f allocs/op, want 0", allocs)
	}

	// Disconnected -> false.
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamDisconnected, errString("EOF"), at(2))
	if st.DomainConnected("leaf01", semantic.DomainInterface) {
		t.Fatal("disconnected interface domain must report DomainConnected == false")
	}

	// Reconnect then remove device -> false.
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(3))
	if !st.DomainConnected("leaf01", semantic.DomainInterface) {
		t.Fatal("reconnected interface domain must report DomainConnected == true")
	}
	st.RemoveDevice("leaf01", at(4))
	if st.DomainConnected("leaf01", semantic.DomainInterface) {
		t.Fatal("removed device must report DomainConnected == false")
	}

	// Concurrent removal race: device entry still in map momentarily with removed=true -> false.
	st.AddDevice(Device{
		Name:     "racy01",
		Platform: "arista-eos",
		Domains:  []semantic.Domain{semantic.DomainInterface},
	})
	st.SetStream("racy01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(5))
	dev := st.getDevice("racy01")
	dev.mu.Lock()
	dev.removed = true
	dev.mu.Unlock()
	if st.DomainConnected("racy01", semantic.DomainInterface) {
		t.Fatal("device marked removed must report DomainConnected == false")
	}
}

func TestStore_deviceSampleIntervalOverrides(t *testing.T) {
	st := New(Options{
		StaleAfter:           10 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, nil)
	st.AddDevice(Device{
		Name:              "override",
		Platform:          "openconfig",
		LLDPAging:         true,
		InterfaceInterval: 4 * time.Second,
		LLDPInterval:      10 * time.Second,
	})
	st.AddDevice(Device{
		Name:      "fallback",
		Platform:  "openconfig",
		LLDPAging: true,
	})

	// InterfaceInterval=4s folds at 1.5s (< 2s); fallback=1s computes rate at 1.5s (>= 0.5s).
	for _, dev := range []string{"override", "fallback"} {
		st.SetStream(dev, semantic.DomainInterface, gnmi.StreamSynced, nil, at(0))
		st.Apply([]semantic.Observation{
			{Device: dev, Domain: semantic.DomainInterface, Interface: "eth1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: at(0), RecvTS: at(0)},
			{Device: dev, Domain: semantic.DomainInterface, Interface: "eth1", Field: semantic.TxOctets, Uint: 1000, DeviceTS: at(0), RecvTS: at(0)},
		})
		t15 := at(0).Add(1500 * time.Millisecond)
		st.Apply([]semantic.Observation{
			{Device: dev, Domain: semantic.DomainInterface, Interface: "eth1", Field: semantic.RxOctets, Uint: 2500, DeviceTS: t15, RecvTS: t15},
			{Device: dev, Domain: semantic.DomainInterface, Interface: "eth1", Field: semantic.TxOctets, Uint: 2500, DeviceTS: t15, RecvTS: t15},
		})
	}
	if i, _ := st.Interface("override", "eth1"); i.RxBps != nil || i.RateState != RateInitializing {
		t.Fatalf("override dt=1.5s: RateState=%s RxBps=%v, want INITIALIZING/nil", i.RateState, i.RxBps)
	}
	if i, _ := st.Interface("fallback", "eth1"); i.RateState != RateOK || i.RxBps == nil || *i.RxBps != 8000 {
		t.Fatalf("fallback dt=1.5s: RateState=%s RxBps=%v, want OK/8000", i.RateState, i.RxBps)
	}

	// LLDPInterval=10s ages neighbor at +26s (> 25s); fallback=30s keeps it PRESENT until +75s.
	for _, dev := range []string{"override", "fallback"} {
		st.SetStream(dev, semantic.DomainLLDP, gnmi.StreamSynced, nil, at(0))
		st.Apply([]semantic.Observation{
			{Device: dev, Domain: semantic.DomainLLDP, Interface: "eth1", NeighborKey: "n1", Field: semantic.LLDPChassisID, Str: "aa", RecvTS: at(0)},
			{Device: dev, Domain: semantic.DomainLLDP, Interface: "eth1", NeighborKey: "n1", Field: semantic.LLDPPortID, Str: "p1", RecvTS: at(0)},
		})
		st.Apply([]semantic.Observation{
			{Device: dev, Domain: semantic.DomainLLDP, Field: semantic.LLDPLocalSystemName, Str: dev, RecvTS: at(26)},
		})
	}
	st.Tick(at(26))
	if ns, _ := st.Neighbors("override"); len(ns) != 1 || ns[0].NeighborState != Removed {
		t.Fatalf("override neighbor at +26s = %+v, want REMOVED", ns)
	}
	if ns, _ := st.Neighbors("fallback"); len(ns) != 1 || ns[0].NeighborState != Present {
		t.Fatalf("fallback neighbor at +26s = %+v, want PRESENT", ns)
	}

	// Larger per-device LLDPInterval extends lldpPendingTTL beyond global 30s*5/2=75s.
	st.AddDevice(Device{
		Name:         "slow-lldp",
		Platform:     "arista-eos",
		LLDPInterval: 60 * time.Second, // TTL = 150s
	})
	st.SetStream("slow-lldp", semantic.DomainLLDP, gnmi.StreamSynced, nil, at(0))
	st.Apply([]semantic.Observation{
		{Device: "slow-lldp", Domain: semantic.DomainLLDP, Interface: "eth1", NeighborKey: "n1", Field: semantic.LLDPChassisID, Str: "bb", RecvTS: at(0)},
	})
	st.Tick(at(100)) // past global 75s, within 150s
	st.Apply([]semantic.Observation{
		{Device: "slow-lldp", Domain: semantic.DomainLLDP, Interface: "eth1", NeighborKey: "n1", Field: semantic.LLDPPortID, Str: "p2", RecvTS: at(101)},
	})
	if ns, _ := st.Neighbors("slow-lldp"); len(ns) != 1 || ns[0].PortID != "p2" {
		t.Fatalf("slow-lldp pending neighbor at +101s = %+v, want materialized", ns)
	}
}

func TestStore_opticsEnabledWithoutInterface_andAllBGPDisabled(t *testing.T) {
	if sz := unsafe.Sizeof(counterSlot{}); sz != 64 {
		t.Fatalf("unsafe.Sizeof(counterSlot{}) = %d, want 64", sz)
	}

	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, sk)
	st.AddDevice(Device{
		Name:     "junos-optics-only",
		Platform: "juniper-junos",
		Address:  "192.0.2.99:32767",
		TransceiverPort: func(comp string) (string, bool) {
			if comp == "FPC0:PIC0:PORT1:Xcvr0" {
				return "0/0/1", true
			}
			return "", false
		},
		Domains: []semantic.Domain{semantic.DomainOptics},
	})

	// AllBGP* across a store where no device enables DomainBGP must return empty cleanly.
	if bn := st.AllBGPNeighbors(); len(bn) != 0 {
		t.Fatalf("AllBGPNeighbors(disabled) = %v, want empty", bn)
	}
	if bg := st.AllBGPPeerGroups(); len(bg) != 0 {
		t.Fatalf("AllBGPPeerGroups(disabled) = %v, want empty", bg)
	}

	// Apply OpenConfig optic + Junos native DOM overlay on a TransceiverPort-equipped
	// device with DomainInterface disabled (dev.ifaces == nil): must never panic and
	// must fall back cleanly to the raw component name.
	st.SetStream("junos-optics-only", semantic.DomainOptics, gnmi.StreamSynced, nil, at(0))
	st.Apply([]semantic.Observation{
		{Device: "junos-optics-only", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: at(1)},
		{Device: "junos-optics-only", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticVendor, Str: "ACME", RecvTS: at(1)},
		{Device: "junos-optics-only", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticRxPower, Float: -3.2, RecvTS: at(1)},
		{Device: "junos-optics-only", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Extra: &semantic.Scope{Channel: -1, ByInterface: true}, Field: semantic.OpticRxHighAlarmThreshold, Float: 2.0, RecvTS: at(1)},
		{Device: "junos-optics-only", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Extra: &semantic.Scope{Channel: 0, ByInterface: true}, Field: semantic.OpticRxLOS, Bool: true, RecvTS: at(1)},
	})

	ops, ok := st.Optics("junos-optics-only")
	if !ok || len(ops) != 1 || ops[0].Interface != "FPC0:PIC0:PORT1:Xcvr0" || ops[0].Vendor != "ACME" {
		t.Fatalf("Optics = (%+v, %v), want 1 optic keyed by component name", ops, ok)
	}
	if len(ops[0].Channels) != 1 || ops[0].Channels[0].RxLOS == nil || !*ops[0].Channels[0].RxLOS {
		t.Fatalf("DOM overlay not merged onto component optic: %+v", ops[0].Channels)
	}
	op, ok := st.Optic("junos-optics-only", "FPC0:PIC0:PORT1:Xcvr0")
	if !ok || op.Interface != "FPC0:PIC0:PORT1:Xcvr0" {
		t.Fatalf("Optic = (%+v, %v), want found by component name", op, ok)
	}
	if all := st.AllOptics(); len(all) != 1 || all[0].Interface != "FPC0:PIC0:PORT1:Xcvr0" {
		t.Fatalf("AllOptics = %+v, want 1 optic", all)
	}

	// Delete the optic and confirm removal event + empty reads.
	st.Apply([]semantic.Observation{
		{Device: "junos-optics-only", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticPresent, Str: "NOT_PRESENT", RecvTS: at(2)},
	})
	if ops, ok := st.Optics("junos-optics-only"); !ok || len(ops) != 0 {
		t.Fatalf("after delete Optics = (%+v, %v), want empty", ops, ok)
	}
	var sawRemoved bool
	for _, ev := range sk.events {
		if ev.Kind == OpticUpdate && ev.Removed && ev.Optic != nil && ev.Optic.Interface == "FPC0:PIC0:PORT1:Xcvr0" {
			sawRemoved = true
		}
	}
	if !sawRemoved {
		t.Fatalf("expected OpticUpdate{Removed: true} for FPC0:PIC0:PORT1:Xcvr0; events=%+v", sk.events)
	}
}

func TestStore_extendedCounters_derivesRatesAndDropsOnStale(t *testing.T) {
	type counterCase struct {
		field semantic.Field
		v0    uint64
		v1    uint64
		rate  float64 // delta / 2s (or bytes*8 / 2s for octets)
		rawOf func(InterfaceState) *uint64
		ratOf func(InterfaceState) *float64
	}
	cases := []counterCase{
		{semantic.RxOctets, 1000, 1200, 800, func(s InterfaceState) *uint64 { return s.RxOctets }, func(s InterfaceState) *float64 { return s.RxBps }},
		{semantic.TxOctets, 1000, 1400, 1600, func(s InterfaceState) *uint64 { return s.TxOctets }, func(s InterfaceState) *float64 { return s.TxBps }},
		{semantic.RxPkts, 100, 120, 10, func(s InterfaceState) *uint64 { return s.RxPkts }, func(s InterfaceState) *float64 { return s.RxPps }},
		{semantic.TxPkts, 100, 140, 20, func(s InterfaceState) *uint64 { return s.TxPkts }, func(s InterfaceState) *float64 { return s.TxPps }},
		{semantic.RxErrors, 10, 14, 2, func(s InterfaceState) *uint64 { return s.RxErrors }, func(s InterfaceState) *float64 { return s.RxErrorsRate }},
		{semantic.TxErrors, 10, 16, 3, func(s InterfaceState) *uint64 { return s.TxErrors }, func(s InterfaceState) *float64 { return s.TxErrorsRate }},
		{semantic.RxDiscards, 10, 18, 4, func(s InterfaceState) *uint64 { return s.RxDiscards }, func(s InterfaceState) *float64 { return s.RxDiscardsRate }},
		{semantic.TxDiscards, 10, 20, 5, func(s InterfaceState) *uint64 { return s.TxDiscards }, func(s InterfaceState) *float64 { return s.TxDiscardsRate }},
		{semantic.RxFCSErrors, 10, 22, 6, func(s InterfaceState) *uint64 { return s.RxFCSErrors }, func(s InterfaceState) *float64 { return s.RxFCSErrorsRate }},
		{semantic.RxUnicastPkts, 100, 220, 60, func(s InterfaceState) *uint64 { return s.RxUnicastPkts }, func(s InterfaceState) *float64 { return s.RxUnicastPps }},
		{semantic.TxUnicastPkts, 100, 240, 70, func(s InterfaceState) *uint64 { return s.TxUnicastPkts }, func(s InterfaceState) *float64 { return s.TxUnicastPps }},
		{semantic.RxMulticastPkts, 100, 260, 80, func(s InterfaceState) *uint64 { return s.RxMulticastPkts }, func(s InterfaceState) *float64 { return s.RxMulticastPps }},
		{semantic.TxMulticastPkts, 100, 280, 90, func(s InterfaceState) *uint64 { return s.TxMulticastPkts }, func(s InterfaceState) *float64 { return s.TxMulticastPps }},
		{semantic.RxBroadcastPkts, 100, 300, 100, func(s InterfaceState) *uint64 { return s.RxBroadcastPkts }, func(s InterfaceState) *float64 { return s.RxBroadcastPps }},
		{semantic.TxBroadcastPkts, 100, 320, 110, func(s InterfaceState) *uint64 { return s.TxBroadcastPkts }, func(s InterfaceState) *float64 { return s.TxBroadcastPps }},
		{semantic.RxPausePkts, 100, 340, 120, func(s InterfaceState) *uint64 { return s.RxPausePkts }, func(s InterfaceState) *float64 { return s.RxPausePps }},
		{semantic.TxPausePkts, 100, 360, 130, func(s InterfaceState) *uint64 { return s.TxPausePkts }, func(s InterfaceState) *float64 { return s.TxPausePps }},
	}

	t.Run("all_17_counters_rates_reset_stale_and_delete", func(t *testing.T) {
		st, _ := newStore(true, false)
		// First sample: raw values populated, all rates nil, RateInitializing.
		obs0 := make([]semantic.Observation, 0, len(cases))
		for _, tc := range cases {
			obs0 = append(obs0, counter("Ethernet1", tc.field, tc.v0, 0))
		}
		st.Apply(obs0)
		got := iface(t, st, "Ethernet1")
		if got.RateState != RateInitializing {
			t.Fatalf("after 1st sample: RateState = %s, want INITIALIZING", got.RateState)
		}
		for _, tc := range cases {
			raw := tc.rawOf(got)
			if raw == nil || *raw != tc.v0 {
				t.Fatalf("after 1st sample %s: raw = %v, want %d", tc.field, raw, tc.v0)
			}
			if rat := tc.ratOf(got); rat != nil {
				t.Fatalf("after 1st sample %s: rate = %v, want nil", tc.field, *rat)
			}
		}

		// Second sample at +2s: all 17 raw values and derived rates accurate.
		obs1 := make([]semantic.Observation, 0, len(cases))
		for _, tc := range cases {
			obs1 = append(obs1, counter("Ethernet1", tc.field, tc.v1, 2))
		}
		st.Apply(obs1)
		snap2 := iface(t, st, "Ethernet1")
		if snap2.RateState != RateOK {
			t.Fatalf("after 2nd sample: RateState = %s, want OK", snap2.RateState)
		}
		for _, tc := range cases {
			raw := tc.rawOf(snap2)
			if raw == nil || *raw != tc.v1 {
				t.Fatalf("after 2nd sample %s: raw = %v, want %d", tc.field, raw, tc.v1)
			}
			rat := tc.ratOf(snap2)
			if rat == nil || math.Abs(*rat-tc.rate) > 1e-9 {
				t.Fatalf("after 2nd sample %s: rate = %v, want %v", tc.field, rat, tc.rate)
			}
		}

		// Counter reset on RxFCSErrors and TxPausePkts while RxUnicastPkts advances:
		// reset counters null their rate without spike while RxUnicastPps keeps advancing,
		// and snap2 remains immutable.
		st.Apply([]semantic.Observation{
			counter("Ethernet1", semantic.RxFCSErrors, 5, 4),
			counter("Ethernet1", semantic.TxPausePkts, 10, 4),
			counter("Ethernet1", semantic.RxUnicastPkts, 340, 4),
		})
		got = iface(t, st, "Ethernet1")
		if got.RxFCSErrors == nil || *got.RxFCSErrors != 5 || got.RxFCSErrorsRate != nil {
			t.Fatalf("RxFCSErrors after reset: raw=%v rate=%v, want 5/nil", got.RxFCSErrors, got.RxFCSErrorsRate)
		}
		if got.TxPausePkts == nil || *got.TxPausePkts != 10 || got.TxPausePps != nil {
			t.Fatalf("TxPausePkts after reset: raw=%v rate=%v, want 10/nil", got.TxPausePkts, got.TxPausePps)
		}
		if f64(got.RxUnicastPps) != 60 {
			t.Fatalf("RxUnicastPps during sibling reset = %v, want 60", f64(got.RxUnicastPps))
		}
		if *snap2.RxFCSErrors != 22 || *snap2.RxFCSErrorsRate != 6 {
			t.Fatalf("prior snapshot mutated after reset: raw=%d rate=%v", *snap2.RxFCSErrors, *snap2.RxFCSErrorsRate)
		}

		// Disconnect / staleness calls dropRates(): all 17 rates become nil while raw counters survive.
		st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamDisconnected, nil, at(5))
		got = iface(t, st, "Ethernet1")
		if got.TelemetryState != Stale || got.RateState != RateStale {
			t.Fatalf("after disconnect: telemetry=%s rate=%s, want STALE/STALE", got.TelemetryState, got.RateState)
		}
		for _, tc := range cases {
			if tc.rawOf(got) == nil {
				t.Fatalf("after disconnect %s: raw became nil", tc.field)
			}
			if rat := tc.ratOf(got); rat != nil {
				t.Fatalf("after disconnect %s: rate = %v, want nil", tc.field, *rat)
			}
		}

		// Delete first 16 counters (slots 0..15): counters table must stay non-nil for bit 16 (TxPausePkts).
		del16 := make([]semantic.Observation, 0, 16)
		for _, tc := range cases[:16] {
			del16 = append(del16, semantic.Observation{
				Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1",
				Field: tc.field, Delete: true, DeviceTS: at(6), RecvTS: at(6),
			})
		}
		st.Apply(del16)
		rawIf := st.devices["leaf01"].ifaces.interfaces["Ethernet1"]
		if rawIf.counters == nil || !rawIf.counters.hasAny() {
			t.Fatalf("counters table compacted prematurely while slot 16 (TxPausePkts) remained active")
		}
		got = iface(t, st, "Ethernet1")
		for _, tc := range cases[:16] {
			if tc.rawOf(got) != nil || tc.ratOf(got) != nil {
				t.Fatalf("deleted counter %s still non-nil: raw=%v rate=%v", tc.field, tc.rawOf(got), tc.ratOf(got))
			}
		}
		if got.TxPausePkts == nil || *got.TxPausePkts != 10 {
			t.Fatalf("remaining slot 16 TxPausePkts = %v, want 10", got.TxPausePkts)
		}

		// Delete the 17th counter (TxPausePkts, bit 16): all 17 bits reach 0, so i.counters compacts to nil.
		st.Apply([]semantic.Observation{{
			Domain: semantic.DomainInterface, Device: "leaf01", Interface: "Ethernet1",
			Field: semantic.TxPausePkts, Delete: true, DeviceTS: at(7), RecvTS: at(7),
		}})
		if rawIf.counters != nil {
			t.Fatalf("after deleting all 17 counters: i.counters = %+v, want nil", rawIf.counters)
		}
		got = iface(t, st, "Ethernet1")
		if got.TxPausePkts != nil || got.TxPausePps != nil {
			t.Fatalf("after deleting TxPausePkts: raw=%v rate=%v, want nil/nil", got.TxPausePkts, got.TxPausePps)
		}
	})

	t.Run("iosxr_CounterMaxGap_folds_extended_counters_cleanly", func(t *testing.T) {
		xr, _ := newCachedCounterStore()
		ext := cases[8:] // 9 extended counters
		sendAll := func(mult uint64, devSec, recvSec float64) {
			obs := make([]semantic.Observation, 0, len(ext))
			for _, tc := range ext {
				obs = append(obs, semantic.Observation{
					Domain: semantic.DomainInterface, Device: "leaf01", Interface: "TenGigE0/0/0/1",
					Field: tc.field, Uint: tc.v0 + mult*(tc.v1-tc.v0),
					DeviceTS: at(devSec), RecvTS: at(recvSec),
				})
			}
			xr.Apply(obs)
		}
		sendAll(0, 0, 0)
		sendAll(1, 2, 2)
		for _, tc := range ext {
			got := iface(t, xr, "TenGigE0/0/0/1")
			if rat := tc.ratOf(got); rat == nil || math.Abs(*rat-tc.rate) > 1e-9 {
				t.Fatalf("initial XR rate %s = %v, want %v", tc.field, rat, tc.rate)
			}
		}
		// Cached repeats with frozen DeviceTS=at(2) across 45s fold cleanly and keep prior rates.
		for s := 3.0; s <= 45; s++ {
			sendAll(1, 2, s)
		}
		got := iface(t, xr, "TenGigE0/0/0/1")
		for _, tc := range ext {
			if rat := tc.ratOf(got); rat == nil || math.Abs(*rat-tc.rate) > 1e-9 {
				t.Fatalf("folded XR rate %s = %v, want %v", tc.field, rat, tc.rate)
			}
		}
		// Cache refresh at t=47 (dt=45s <= 120s CounterMaxGap) updates all 9 rates.
		sendAll(46, 47, 47)
		got = iface(t, xr, "TenGigE0/0/0/1")
		for _, tc := range ext {
			// delta is 45 * (v1 - v0) over 45s => (v1 - v0)/s = 2 * tc.rate
			want := 2 * tc.rate
			if rat := tc.ratOf(got); rat == nil || math.Abs(*rat-want) > 1e-9 {
				t.Fatalf("refreshed XR rate %s = %v, want %v", tc.field, rat, want)
			}
		}
	})
}

func TestInterfaceStaleness_customSampleIntervalAndJunosDefaultClamp(t *testing.T) {
	t.Run("per_device_interval_10s_with_5s_stale_after_stays_live_and_computes_rates", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
		st.AddDevice(Device{
			Name: "slow-dev", Platform: "arista-eos", Address: "192.0.2.1:6030",
			Capacity: gigCapacity, PerInterfaceStaleness: true,
			InterfaceInterval: 10 * time.Second,
			Domains:           []semantic.Domain{semantic.DomainInterface},
		})
		st.SetStream("slow-dev", semantic.DomainInterface, gnmi.StreamConnected, nil, at(0))
		st.SetStream("slow-dev", semantic.DomainInterface, gnmi.StreamSynced, nil, at(0))
		send := func(sec float64, rx, tx uint64) {
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainInterface, Device: "slow-dev", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: rx, DeviceTS: at(sec), RecvTS: at(sec)},
				{Domain: semantic.DomainInterface, Device: "slow-dev", Interface: "Ethernet1", Field: semantic.TxOctets, Uint: tx, DeviceTS: at(sec), RecvTS: at(sec)},
			})
		}
		send(0, 1000, 500)
		// Tick at 8s (> 5s global stale_after, < 20s effective threshold): must remain LIVE.
		st.Tick(at(8))
		if got, _ := st.Interface("slow-dev", "Ethernet1"); got.TelemetryState != Live {
			t.Fatalf("at 8s: TelemetryState = %s, want LIVE", got.TelemetryState)
		}
		// Second sample at 10s (> 5s global stale_after, <= 20s effective maxGap): must compute RateOK.
		send(10, 11000, 5500)
		got, _ := st.Interface("slow-dev", "Ethernet1")
		if got.TelemetryState != Live || got.RateState != RateOK || got.RxBps == nil || *got.RxBps != 8000 {
			t.Fatalf("at 10s: state=%s rate=%s rxBps=%v, want LIVE/OK/8000", got.TelemetryState, got.RateState, got.RxBps)
		}
		// Another interface keeps domain live at 25s, Ethernet1 last updated at 10s (15s ago < 20s): still LIVE.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "slow-dev", Interface: "Ethernet2", Field: semantic.RxOctets, Uint: 100, DeviceTS: at(25), RecvTS: at(25)},
		})
		st.Tick(at(25))
		if got, _ = st.Interface("slow-dev", "Ethernet1"); got.TelemetryState != Live {
			t.Fatalf("at 25s (15s since Ethernet1): TelemetryState = %s, want LIVE", got.TelemetryState)
		}
		// Past 20s effective threshold (at 31s): Ethernet1 becomes STALE.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "slow-dev", Interface: "Ethernet2", Field: semantic.RxOctets, Uint: 200, DeviceTS: at(31), RecvTS: at(31)},
		})
		st.Tick(at(31))
		if got, _ = st.Interface("slow-dev", "Ethernet1"); got.TelemetryState != Stale {
			t.Fatalf("at 31s (21s since Ethernet1): TelemetryState = %s, want STALE", got.TelemetryState)
		}
	})

	t.Run("junos_default_2s_clamp_preserves_5s_stale_after", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
		st.AddDevice(Device{
			Name: "junos-dev", Platform: "juniper-junos", Address: "192.0.2.2:32767",
			Capacity: gigCapacity, InterfaceInterval: 2 * time.Second,
			Domains: []semantic.Domain{semantic.DomainInterface},
		})
		st.SetStream("junos-dev", semantic.DomainInterface, gnmi.StreamConnected, nil, at(0))
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: "junos-dev", Interface: "et-0/0/0", Field: semantic.RxOctets, Uint: 100, DeviceTS: at(0), RecvTS: at(0)},
		})
		st.Tick(at(4.5))
		if d, _ := st.Device("junos-dev"); d.Domains[semantic.DomainInterface].TelemetryState != Live {
			t.Fatalf("at 4.5s: state = %s, want LIVE", d.Domains[semantic.DomainInterface].TelemetryState)
		}
		st.Tick(at(5.5))
		if d, _ := st.Device("junos-dev"); d.Domains[semantic.DomainInterface].TelemetryState != Stale {
			t.Fatalf("at 5.5s: state = %s, want STALE (5s threshold must not stretch for 2s clamp)", d.Domains[semantic.DomainInterface].TelemetryState)
		}
	})
}

func TestStore_interfaceZeroDeviceTS_fallsBackToRecvTSAndSkipsDelayTrack(t *testing.T) {
	for _, tc := range []struct {
		name string
		ts   time.Time
	}{
		{"zero_time", time.Time{}},
		{"unix_epoch", time.Unix(0, 0)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LateAfter: 30 * time.Second}, nil)
			st.AddDevice(Device{
				Name: "r1", Platform: "openconfig", Address: "192.0.2.1:6030",
				Domains: []semantic.Domain{semantic.DomainInterface},
			})
			st.SetStream("r1", semantic.DomainInterface, gnmi.StreamConnected, nil, at(0))
			st.SetStream("r1", semantic.DomainInterface, gnmi.StreamSynced, nil, at(0))

			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainInterface, Device: "r1", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: tc.ts, RecvTS: at(1)},
				{Domain: semantic.DomainInterface, Device: "r1", Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 500, DeviceTS: tc.ts, RecvTS: at(1)},
			})
			st.Tick(at(1.5))
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainInterface, Device: "r1", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 2000, DeviceTS: tc.ts, RecvTS: at(2)},
				{Domain: semantic.DomainInterface, Device: "r1", Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 1500, DeviceTS: tc.ts, RecvTS: at(2)},
			})
			st.Tick(at(2.5))

			got, ok := st.Interface("r1", "Ethernet1")
			if !ok {
				t.Fatal("Ethernet1 missing")
			}
			if got.RateState != RateOK || got.RxBps == nil || *got.RxBps != 8000 || got.TxBps == nil || *got.TxBps != 8000 {
				t.Fatalf("zero/epoch DeviceTS rate = state:%s rx:%v tx:%v, want RateOK/8000/8000", got.RateState, got.RxBps, got.TxBps)
			}
			dev, _ := st.Device("r1")
			if h := dev.Domains[semantic.DomainInterface]; h.Delay != nil || h.TelemetryState != Live {
				t.Fatalf("epoch DeviceTS poisoned delayTrack: delay=%v state=%s, want nil/LIVE", h.Delay, h.TelemetryState)
			}
		})
	}
}

func TestStore_lldpRevival_resetsStaleOptionalFields(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	st.AddDevice(Device{Name: "leaf01", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainLLDP}})
	st.SetStream("leaf01", semantic.DomainLLDP, gnmi.StreamConnected, nil, at(0))

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPChassisID, Str: "aa:bb:cc:dd:ee:01", RecvTS: at(1)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPChassisIDType, Str: "MAC_ADDRESS", RecvTS: at(1)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPPortID, Str: "Ethernet2", RecvTS: at(1)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPPortIDType, Str: "INTERFACE_NAME", RecvTS: at(1)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPSystemName, Str: "old-peer", RecvTS: at(1)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPSystemDesc, Str: "Old OS 1.0", RecvTS: at(1)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPPortDesc, Str: "old-desc", RecvTS: at(1)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPMgmtAddr, Str: "192.0.2.9", RecvTS: at(1)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPMgmtAddrType, Str: "IPV4", RecvTS: at(1)},
	})
	// Neighbor disappears -> retained REMOVED.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "1", Delete: true, RecvTS: at(2)},
	})
	// Same chassis+port revives with only system-name (no desc, no port-desc, no mgmt-addr, no id types).
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "2", Field: semantic.LLDPChassisID, Str: "aa:bb:cc:dd:ee:01", RecvTS: at(5)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "2", Field: semantic.LLDPPortID, Str: "Ethernet2", RecvTS: at(5)},
		{Domain: semantic.DomainLLDP, Device: "leaf01", Interface: "Ethernet1", NeighborKey: "2", Field: semantic.LLDPSystemName, Str: "new-peer", RecvTS: at(5)},
	})

	ns, _ := st.Neighbors("leaf01")
	if len(ns) != 1 || ns[0].NeighborState != Present || ns[0].RemoteSystemName != "new-peer" {
		t.Fatalf("revived neighbor = %+v", ns)
	}
	if ns[0].RemoteSystemDescription != "" || ns[0].RemotePortDescription != "" ||
		len(ns[0].ManagementAddresses) != 0 || ns[0].ManagementAddressType != "" ||
		ns[0].ChassisIDType != "" || ns[0].PortIDType != "" {
		t.Fatalf("revived LLDP neighbor leaked stale optional fields: %+v", ns[0])
	}
}

func TestStore_isisRevival_resetsOptionalFieldsOncePreservingPreStateLeaves(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "r1", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainISIS}})
	obs := func(f semantic.Field, s string, strs []string, u uint64, sec float64) semantic.Observation {
		return semantic.Observation{
			Domain: semantic.DomainISIS, Device: "r1", Interface: "et-0/0/1", NeighborKey: "0000.0000.0001",
			Extra: &semantic.Scope{Level: 2}, Field: f, Str: s, Strs: strs, Uint: u, RecvTS: at(sec),
		}
	}
	st.Apply([]semantic.Observation{
		obs(semantic.ISISAdjState, "UP", nil, 0, 1),
		obs(semantic.ISISAdjType, "POINT_TO_POINT", nil, 0, 1),
		obs(semantic.ISISNeighborIPv4, "203.0.113.2", nil, 0, 1),
		obs(semantic.ISISNeighborIPv6, "2001:db8::2", nil, 0, 1),
		obs(semantic.ISISAreaAddresses, "", []string{"49.0001"}, 0, 1),
		obs(semantic.ISISUpTimestamp, "", nil, uint64(at(1).UnixNano()), 1),
	})
	// Adjacency removed (retained REMOVED).
	st.Apply([]semantic.Observation{{
		Domain: semantic.DomainISIS, Device: "r1", Interface: "et-0/0/1", NeighborKey: "0000.0000.0001",
		Extra: &semantic.Scope{Level: 2}, Delete: true, RecvTS: at(2),
	}})
	// Revives: pre-state leaf arrives FIRST, then ISISAdjState arrives in next notification.
	st.Apply([]semantic.Observation{
		obs(semantic.ISISNeighborIPv4, "198.51.100.9", nil, 0, 5),
	})
	st.Apply([]semantic.Observation{
		obs(semantic.ISISAdjState, "UP", nil, 0, 6),
	})

	adjs, _ := st.Adjacencies("r1")
	if len(adjs) != 1 || adjs[0].State != "UP" {
		t.Fatalf("adjacencies = %+v, want 1 UP", adjs)
	}
	a := adjs[0]
	if a.NeighborIPv4 == nil || *a.NeighborIPv4 != "198.51.100.9" {
		t.Fatalf("pre-state NeighborIPv4 lost on revival: %+v", a)
	}
	if a.Type != "" || a.NeighborIPv6 != nil || len(a.AreaAddresses) != 0 || a.UpSince != nil {
		t.Fatalf("revived IS-IS adjacency leaked stale optional fields: %+v", a)
	}
}

func TestInterfaceStore_CounterOnlyBatch_SkipsSnapshotWhenNoWSClient(t *testing.T) {
	noWS := &domainFilteredSink{wantsFull: false}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, noWS)
	st.AddDevice(Device{Name: "leaf01", Platform: "arista-eos", Address: "192.0.2.1:6030", Capacity: gigCapacity, PerInterfaceStaleness: true})

	countIf := func() int {
		n := 0
		for _, ev := range noWS.events {
			if ev.Kind == InterfaceUpdate {
				n++
			}
		}
		return n
	}

	// Initial creation emits 1 InterfaceUpdate so the journal records the interface.
	st.Apply([]semantic.Observation{
		str("Ethernet1", semantic.OperStatus, "UP", 0),
		str("Ethernet1", semantic.AdminStatus, "UP", 0),
		counter("Ethernet1", semantic.RxOctets, 1000, 0),
		counter("Ethernet1", semantic.TxOctets, 500, 0),
	})
	if got := countIf(); got != 1 {
		t.Fatalf("initial interface batch emitted %d InterfaceUpdate events, want 1", got)
	}

	// Steady counter-only updates with no OperState/AdminState/TelemetryState/lagDegraded change emit 0 events.
	noWS.events = nil
	st.Apply([]semantic.Observation{
		counter("Ethernet1", semantic.RxOctets, 2000, 1),
		counter("Ethernet1", semantic.TxOctets, 1000, 1),
	})
	if got := countIf(); got != 0 {
		t.Fatalf("counter-only batch without WS client emitted %d InterfaceUpdate events, want 0", got)
	}

	// OperState UP -> DOWN immediately emits 1 InterfaceUpdate.
	st.Apply([]semantic.Observation{
		str("Ethernet1", semantic.OperStatus, "DOWN", 2),
	})
	if got := countIf(); got != 1 {
		t.Fatalf("OperState UP->DOWN emitted %d InterfaceUpdate events, want 1", got)
	}
	if noWS.events[0].Interface.OperState != "DOWN" {
		t.Fatalf("OperState = %q, want DOWN", noWS.events[0].Interface.OperState)
	}

	// LAG nil (-1) -> healthy (0) -> degraded (1) transitions on an existing interface must all emit without a WS client.
	st.Apply([]semantic.Observation{
		str("Ethernet2", semantic.OperStatus, "UP", 3),
		str("Port-Channel1", semantic.OperStatus, "UP", 3),
	})
	noWS.events = nil
	st.Apply([]semantic.Observation{
		str("Ethernet2", semantic.AggregateID, "Port-Channel1", 4),
		str("Port-Channel1", semantic.LagType, "LACP", 4),
	})
	var sawBundleHealthy bool
	for _, ev := range noWS.events {
		if ev.Kind == InterfaceUpdate && ev.Interface != nil && ev.Interface.Name == "Port-Channel1" && ev.Interface.LAG != nil && !ev.Interface.LAG.Degraded {
			sawBundleHealthy = true
		}
	}
	if !sawBundleHealthy {
		t.Fatalf("LAG nil->healthy transition on existing interface did not emit InterfaceUpdate without WS client: %+v", noWS.events)
	}
	noWS.events = nil
	st.Apply([]semantic.Observation{
		str("Ethernet2", semantic.OperStatus, "DOWN", 5),
	})
	var sawBundleDegraded bool
	for _, ev := range noWS.events {
		if ev.Kind == InterfaceUpdate && ev.Interface != nil && ev.Interface.Name == "Port-Channel1" && ev.Interface.LAG != nil && ev.Interface.LAG.Degraded {
			sawBundleDegraded = true
		}
	}
	if !sawBundleDegraded {
		t.Fatalf("LAG bundle degradation did not emit InterfaceUpdate without WS client: %+v", noWS.events)
	}

	// WS client subscribing mid-run immediately receives counter updates.
	noWS.events = nil
	noWS.wantsFull = true
	st.Apply([]semantic.Observation{
		counter("Ethernet1", semantic.RxOctets, 4000, 6),
		counter("Ethernet1", semantic.TxOctets, 2000, 6),
	})
	if got := countIf(); got != 1 {
		t.Fatalf("counter batch after WS client subscribed emitted %d InterfaceUpdate events, want 1", got)
	}
	if noWS.events[0].Interface.RxOctets == nil || *noWS.events[0].Interface.RxOctets != 4000 {
		t.Fatalf("WS counter update RxOctets = %v, want 4000", noWS.events[0].Interface.RxOctets)
	}
}
