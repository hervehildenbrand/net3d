package state

import (
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

// lateStore has late_after 60 s and one MX-like device with a connected interface stream.
func lateStore(lateAfter time.Duration) (*Store, *sink) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LateAfter: lateAfter}, sk)
	st.AddDevice(Device{Name: "leaf01", Platform: "juniper-junos", Address: "192.0.2.1:32767"})
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(0))
	return st, sk
}

// sampleLate applies a counter sampled at sec and received delay seconds later, then ticks.
func sampleLate(st *Store, port string, v uint64, sec, delay float64) {
	o := counter(port, semantic.RxOctets, v, sec)
	o.RecvTS = at(sec + delay)
	st.Apply([]semantic.Observation{o})
	st.Tick(at(sec + delay))
}

func ifDomain(t *testing.T, st *Store) DomainHealth {
	t.Helper()
	d, _ := st.Device("leaf01")
	return d.Domains[semantic.DomainInterface]
}

// wantDelay fails unless the interface domain is in state want with the given delay.
func wantDelay(t *testing.T, st *Store, step string, want TelemetryState, delay time.Duration) {
	t.Helper()
	h := ifDomain(t, st)
	if h.TelemetryState != want || h.Delay == nil || *h.Delay != delay {
		t.Fatalf("%s: state %s delay %v, want %s %v", step, h.TelemetryState, fmtDelay(h.Delay), want, delay)
	}
}

func fmtDelay(d *time.Duration) string {
	if d == nil {
		return "nil"
	}
	return d.String()
}

func TestLate_backlogMarksPortDataStale(t *testing.T) {
	st, sk := lateStore(60 * time.Second)
	sampleLate(st, "et-0/0/1", 1000, 10, 1)
	sampleLate(st, "et-0/0/1", 2000, 15, 1)
	if h := ifDomain(t, st); h.TelemetryState != Live || h.Delay == nil || *h.Delay != 0 {
		t.Fatalf("fresh data: %+v", h)
	}
	sampleLate(st, "et-0/0/1", 3000, 20, 31) // 30 s late: under the limit
	if h := ifDomain(t, st); h.TelemetryState != Live || h.Delay == nil || *h.Delay != 30*time.Second {
		t.Fatalf("30 s late: %+v", h)
	}
	sk.reset()
	sampleLate(st, "et-0/0/1", 4000, 25, 62) // 61 s late
	h, i := ifDomain(t, st), iface(t, st, "et-0/0/1")
	if h.TelemetryState != Stale || h.Delay == nil || *h.Delay != 61*time.Second {
		t.Fatalf("61 s late: %+v", h)
	}
	if i.TelemetryState != Stale || i.RxBps != nil || i.RxOctets == nil || *i.RxOctets != 4000 || !i.DeviceTS.Equal(at(25)) {
		t.Fatalf("late interface: %+v", i)
	}
	if sk.count(DeviceUpdate) != 1 {
		t.Fatalf("device events = %d, want 1", sk.count(DeviceUpdate))
	}
}

func TestLate_arrivalsDoNotReviveWhileLate(t *testing.T) {
	st, sk := lateStore(60 * time.Second)
	sampleLate(st, "et-0/0/1", 1000, 10, 1)
	sampleLate(st, "et-0/0/1", 2000, 100, 62)
	wantDelay(t, st, "2nd", Stale, 61*time.Second)
	sk.reset()
	for n, s := range []struct{ sec, delay float64 }{{200, 90}, {300, 120}} {
		v := uint64(3000 + 1000*n)
		sampleLate(st, "et-0/0/1", v, s.sec, s.delay)
		wantDelay(t, st, "while late", Stale, time.Duration(s.delay-1)*time.Second)
		i := iface(t, st, "et-0/0/1")
		if i.TelemetryState != Stale || i.RxBps != nil || i.RateState != RateStale || *i.RxOctets != v {
			t.Fatalf("interface after (%v,%v): %+v", s.sec, s.delay, i)
		}
	}
	if n := sk.count(DeviceUpdate); n != 0 {
		t.Fatalf("device events while late = %d, want 0", n)
	}
}

func TestLate_recoversBelowHalfTheLimit(t *testing.T) {
	st, _ := lateStore(60 * time.Second)
	sampleLate(st, "et-0/0/1", 1000, 10, 1)
	sampleLate(st, "et-0/0/1", 2000, 100, 62)
	wantDelay(t, st, "2nd", Stale, 61*time.Second)
	sampleLate(st, "et-0/0/1", 3000, 200, 46) // under the limit, not under half of it
	wantDelay(t, st, "3rd", Stale, 45*time.Second)
	sampleLate(st, "et-0/0/1", 4000, 300, 30) // 29 s: the mark clears at this tick
	sampleLate(st, "et-0/0/1", 5000, 305, 30) // the next arrival brings the domain back
	wantDelay(t, st, "5th", Live, 29*time.Second)
	if i := iface(t, st, "et-0/0/1"); i.TelemetryState != Live || i.RxBps != nil {
		t.Fatalf("5th sample is a new rate baseline: %+v", i)
	}
	sampleLate(st, "et-0/0/1", 6000, 310, 30)
	sampleLate(st, "et-0/0/1", 7000, 315, 30)
	wantDelay(t, st, "7th", Live, 29*time.Second)
	if i := iface(t, st, "et-0/0/1"); i.RxBps == nil || *i.RxBps != 1600 || i.RateState == RateStale {
		t.Fatalf("rates after recovery: %+v", i)
	}
}

func TestLate_constantClockOffsetIsNotLate(t *testing.T) {
	for name, c := range map[string]struct{ start, offset float64 }{
		"router clock 7 minutes behind": {10, 421},
		"router clock 7 minutes ahead":  {500, -419},
	} {
		t.Run(name, func(t *testing.T) {
			st, sk := lateStore(60 * time.Second)
			for n := 0; n < 30; n++ {
				sampleLate(st, "et-0/0/1", uint64(1000*(n+1)), c.start+5*float64(n), c.offset)
				wantDelay(t, st, "constant offset", Live, 0)
			}
			if n := sk.count(DeviceUpdate); n != 1 { // the first arrival only
				t.Fatalf("device events = %d, want 1", n)
			}
		})
	}
}

func TestLate_freshestSampleInTheWindowDecides(t *testing.T) {
	st, _ := lateStore(60 * time.Second)
	sampleLate(st, "et-0/0/1", 1000, 10, 1) // the baseline: 1 s
	fresh := counter("et-0/0/1", semantic.RxOctets, 2000, 3699)
	idle := counter("et-0/0/2", semantic.RxOctets, 7, 100) // an idle port's hour-old stamp
	fresh.RecvTS, idle.RecvTS = at(3700), at(3700)
	st.Apply([]semantic.Observation{idle, fresh})
	st.Tick(at(3700))
	wantDelay(t, st, "one window", Live, 0)
}

func TestLate_ignoresNonCounterAndUnstampedObservations(t *testing.T) {
	st, _ := lateStore(60 * time.Second)
	status := str("et-0/0/1", semantic.OperStatus, "UP", 10) // changed a day ago
	status.RecvTS = at(10 + 86400)
	st.Apply([]semantic.Observation{status})
	st.Tick(at(10 + 86400))
	unstamped := counter("et-0/0/1", semantic.RxOctets, 1000, 0)
	unstamped.DeviceTS, unstamped.RecvTS = time.Time{}, at(11+86400)
	st.Apply([]semantic.Observation{unstamped})
	st.Tick(at(11 + 86400))
	if h := ifDomain(t, st); h.TelemetryState != Live || h.Delay != nil {
		t.Fatalf("state %s delay %s, want LIVE and no delay", h.TelemetryState, fmtDelay(h.Delay))
	}
}

func TestLate_reconnectResetsBaselineAndState(t *testing.T) {
	st, _ := lateStore(60 * time.Second)
	sampleLate(st, "et-0/0/1", 1000, 10, 1)
	sampleLate(st, "et-0/0/1", 2000, 100, 62)
	wantDelay(t, st, "before the reconnect", Stale, 61*time.Second)
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamDisconnected, nil, at(170))
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamConnected, nil, at(180))
	if h := ifDomain(t, st); h.Delay != nil {
		t.Fatalf("delay after reconnect = %s, want unknown", fmtDelay(h.Delay))
	}
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamSynced, nil, at(190))
	sampleLate(st, "et-0/0/1", 3000, 200, 300)
	sampleLate(st, "et-0/0/1", 4000, 205, 300)
	wantDelay(t, st, "after the reconnect", Live, 0)
	if i := iface(t, st, "et-0/0/1"); i.TelemetryState != Live || i.RxBps == nil {
		t.Fatalf("interface after the reconnect: %+v", i)
	}
}

func TestLate_zeroLateAfterOnlyMeasures(t *testing.T) {
	st, _ := lateStore(0)
	sampleLate(st, "et-0/0/1", 1000, 10, 1)
	sampleLate(st, "et-0/0/1", 2000, 100, 600)
	wantDelay(t, st, "limit off", Live, 599*time.Second)
}

// A slow router can deliver its sync marker after its data is already late.
func TestLate_syncDoesNotReviveWhileLate(t *testing.T) {
	st, sk := lateStore(60 * time.Second)
	sampleLate(st, "et-0/0/1", 1000, 10, 1)
	sampleLate(st, "et-0/0/1", 2000, 100, 62)
	sk.reset()
	st.SetStream("leaf01", semantic.DomainInterface, gnmi.StreamSynced, nil, at(163))
	st.Tick(at(163))
	wantDelay(t, st, "after the sync", Stale, 61*time.Second)
	if n := sk.count(DeviceUpdate); n != 0 {
		t.Fatalf("device events = %d, want 0", n)
	}
}

// A device that stamps a counter with its last change (EOS) re-sends an idle
// counter under the same timestamp: that is no traffic, not a backlog.
func TestLate_frozenTimestampsAreNotLate(t *testing.T) {
	st, sk := lateStore(60 * time.Second)
	sampleLate(st, "Ethernet1", 1000, 10, 1)
	for recv := 12.0; recv <= 310; recv += 2 { // unchanged for five minutes, re-sent every 2 s
		o := counter("Ethernet1", semantic.RxOctets, 1000, 10)
		o.RecvTS = at(recv)
		st.Apply([]semantic.Observation{o})
		st.Tick(at(recv))
		wantDelay(t, st, "idle port", Live, 0)
	}
	sampleLate(st, "Ethernet1", 2000, 311, 1) // traffic again
	wantDelay(t, st, "traffic again", Live, 0)
	if n := sk.count(DeviceUpdate); n != 1 { // the first arrival only
		t.Fatalf("device events = %d, want 1", n)
	}
}
