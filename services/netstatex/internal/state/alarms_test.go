package state

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func newAlarmsStore() (*Store, *sink) {
	sk := &sink{}
	st := New(Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, sk)
	st.AddDevice(Device{
		Name: "r1", Platform: "cisco-iosxr", Address: "192.0.2.1:57400", Capacity: gigCapacity,
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainAlarms},
	})
	return st, sk
}

func TestStore_alarms_lifecycleDeletesReconcileAndRetention(t *testing.T) {
	st, sk := newAlarmsStore()
	obs := func(id string, f semantic.Field, s string, u uint64, del bool, sec float64) semantic.Observation {
		return semantic.Observation{
			Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: id,
			Field: f, Str: s, Uint: u, Delete: del, RecvTS: at(sec),
		}
	}

	st.SetStream("r1", semantic.DomainAlarms, gnmi.StreamConnected, nil, at(0))

	// ID + TimeCreated alone remain hidden until severity, text, or resource arrives.
	st.Apply([]semantic.Observation{
		obs("A1", semantic.AlarmID, "A1", 0, false, 1),
		obs("A1", semantic.AlarmTimeCreated, "", 1780617537, false, 1), // IOS-XR Unix seconds
	})
	if sk.count(AlarmUpdate) != 0 {
		t.Fatalf("hidden alarm emitted events: %+v", sk.events)
	}
	if got, ok := st.Alarms("r1"); !ok || len(got) != 0 {
		t.Fatalf("hidden alarm leaked in snapshot: (%+v, %v)", got, ok)
	}

	// Severity makes it ACTIVE -> emits "appeared" once for the batch; TimeCreated decoded from seconds.
	st.Apply([]semantic.Observation{
		obs("A1", semantic.AlarmSeverity, "MAJOR", 0, false, 2),
		obs("A1", semantic.AlarmTypeID, "SMART_LIC_COMM_FAIL", 0, false, 2),
		obs("A1", semantic.AlarmText, "License check failed", 0, false, 2),
		obs("A1", semantic.AlarmResource, "0/RP0/CPU0", 0, false, 2),
	})
	st.SetStream("r1", semantic.DomainAlarms, gnmi.StreamSynced, nil, at(2.5))

	var changes []string
	for _, ev := range sk.events {
		if ev.Kind == AlarmUpdate {
			changes = append(changes, ev.Change)
		}
	}
	if len(changes) != 1 || changes[0] != "appeared" {
		t.Fatalf("appear events = %v, want [appeared]", changes)
	}

	alarms, ok := st.Alarms("r1")
	if !ok || len(alarms) != 1 {
		t.Fatalf("Alarms = (%+v, %v), want 1", alarms, ok)
	}
	a := alarms[0]
	if a.ID != "A1" || a.State != "ACTIVE" || a.Severity != "MAJOR" || a.TypeID != "SMART_LIC_COMM_FAIL" || a.Text != "License check failed" || a.Resource != "0/RP0/CPU0" {
		t.Fatalf("unexpected alarm = %+v", a)
	}
	wantTS := time.Unix(1780617537, 0).UTC()
	if a.TimeCreated == nil || !a.TimeCreated.Equal(wantTS) {
		t.Fatalf("TimeCreated = %v, want %v", a.TimeCreated, wantTS)
	}

	// Deep-copy safety on TimeCreated pointer.
	*alarms[0].TimeCreated = time.Unix(0, 0)
	again, _ := st.Alarms("r1")
	if !again[0].TimeCreated.Equal(wantTS) {
		t.Fatalf("mutating snapshot TimeCreated corrupted store: %v", again[0].TimeCreated)
	}

	// Unchanged re-emission must NOT emit "changed".
	sk.reset()
	st.Apply([]semantic.Observation{
		obs("A1", semantic.AlarmSeverity, "MAJOR", 0, false, 3),
		obs("A1", semantic.AlarmText, "License check failed", 0, false, 3),
	})
	if sk.count(AlarmUpdate) != 0 {
		t.Fatalf("unchanged re-emit caused events: %+v", sk.events)
	}

	// Changing severity/text emits "changed".
	sk.reset()
	st.Apply([]semantic.Observation{
		obs("A1", semantic.AlarmSeverity, "CRITICAL", 0, false, 4),
		obs("A1", semantic.AlarmText, "Critical failure", 0, false, 4),
	})
	if sk.count(AlarmUpdate) != 1 || sk.events[0].Change != "changed" || sk.events[0].Alarm.Severity != "CRITICAL" {
		t.Fatalf("changed events = %+v", sk.events)
	}

	// Entity delete clears alarm to CLEARED and emits "disappeared".
	sk.reset()
	st.Apply([]semantic.Observation{
		obs("A1", "", "", 0, true, 5),
	})
	if sk.count(AlarmUpdate) != 1 || sk.events[0].Change != "disappeared" || sk.events[0].Alarm.State != "CLEARED" {
		t.Fatalf("delete events = %+v", sk.events)
	}

	// Retained before retention, purged after retention.
	st.Tick(at(5).Add(5 * time.Minute))
	if got, _ := st.Alarms("r1"); len(got) != 1 || got[0].State != "CLEARED" {
		t.Fatalf("after 5m = %+v, want CLEARED alarm retained", got)
	}
	st.Tick(at(5).Add(11 * time.Minute))
	if got, _ := st.Alarms("r1"); len(got) != 0 {
		t.Fatalf("after 11m = %+v, want purged", got)
	}

	// Re-raising + container delete (NeighborKey=="") clears all active alarms, and Reconcile misses clear.
	st.Apply([]semantic.Observation{
		obs("B1", semantic.AlarmSeverity, "MINOR", 0, false, 700),
		obs("B2", semantic.AlarmSeverity, "WARNING", 0, false, 700),
	})
	sk.reset()
	st.Apply([]semantic.Observation{obs("", "", "", 0, true, 701)})
	if sk.count(AlarmUpdate) != 2 {
		t.Fatalf("container delete events = %d, want 2", sk.count(AlarmUpdate))
	}
	for _, ev := range sk.events {
		if ev.Change != "disappeared" || ev.Alarm.State != "CLEARED" {
			t.Fatalf("unexpected container delete event: %+v", ev)
		}
	}

	// Re-raise C1 & C2, then reconnect and re-send only C1 -> C2 reconciled to CLEARED.
	st.Apply([]semantic.Observation{
		obs("C1", semantic.AlarmSeverity, "MINOR", 0, false, 710),
		obs("C2", semantic.AlarmSeverity, "MINOR", 0, false, 710),
	})
	sk.reset()
	st.SetStream("r1", semantic.DomainAlarms, gnmi.StreamDisconnected, nil, at(711))
	st.SetStream("r1", semantic.DomainAlarms, gnmi.StreamConnected, nil, at(712))
	st.Apply([]semantic.Observation{
		obs("C1", semantic.AlarmSeverity, "MINOR", 0, false, 713),
	})
	st.SetStream("r1", semantic.DomainAlarms, gnmi.StreamSynced, nil, at(714))

	disappeared := 0
	for _, ev := range sk.events {
		if ev.Kind == AlarmUpdate && ev.Change == "disappeared" {
			disappeared++
			if ev.Alarm.ID != "C2" || ev.Alarm.State != "CLEARED" {
				t.Fatalf("unexpected reconcile disappear: %+v", ev)
			}
		}
	}
	if disappeared != 1 {
		t.Fatalf("reconcile disappeared = %d, want 1", disappeared)
	}
}

func TestStore_alarms_sortingAndNanosecondTimestampsAndRevive(t *testing.T) {
	st, sk := newAlarmsStore()
	st.AddDevice(Device{
		Name: "a0", Platform: "juniper-junos-evo", Address: "192.0.2.2:50051", Capacity: gigCapacity,
		Domains: []semantic.Domain{semantic.DomainAlarms},
	})

	// Junos EVO nanoseconds + multiple severities + CLEARED entry.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "Z-warn", Field: semantic.AlarmSeverity, Str: "WARNING", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "A-crit", Field: semantic.AlarmSeverity, Str: "CRITICAL", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "B-crit", Field: semantic.AlarmSeverity, Str: "CRITICAL", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "M-minor", Field: semantic.AlarmSeverity, Str: "MINOR", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "N-maj", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "X-unk", Field: semantic.AlarmSeverity, Str: "CUSTOM_SEV", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "0-cleared", Field: semantic.AlarmSeverity, Str: "CRITICAL", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "0-cleared", Field: "", Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainAlarms, Device: "a0", NeighborKey: "EVO-1", Field: semantic.AlarmResource, Str: "LICENSE", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "a0", NeighborKey: "EVO-1", Field: semantic.AlarmTimeCreated, Uint: 1796536801000000000, RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "a0", NeighborKey: "EVO-1", Field: semantic.AlarmTypeID, Str: "SYSTEM", RecvTS: at(1)},
	})

	r1Alarms, _ := st.Alarms("r1")
	wantIDs := []string{"A-crit", "B-crit", "N-maj", "M-minor", "Z-warn", "X-unk", "0-cleared"}
	if len(r1Alarms) != len(wantIDs) {
		t.Fatalf("len = %d, want %d", len(r1Alarms), len(wantIDs))
	}
	for i, w := range wantIDs {
		if r1Alarms[i].ID != w {
			t.Fatalf("sorted[%d] = %q, want %q (all=%+v)", i, r1Alarms[i].ID, w, r1Alarms)
		}
	}

	all := st.AllAlarms()
	if len(all) != 8 || all[0].Device != "a0" || all[0].ID != "EVO-1" {
		t.Fatalf("AllAlarms[0] = %+v (len=%d)", all[0], len(all))
	}
	wantNano := time.Unix(0, 1796536801000000000).UTC()
	if all[0].TimeCreated == nil || !all[0].TimeCreated.Equal(wantNano) {
		t.Fatalf("EVO TimeCreated = %v, want %v", all[0].TimeCreated, wantNano)
	}

	// Reviving CLEARED alarm emits "appeared".
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "0-cleared", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: at(3)},
	})
	if sk.count(AlarmUpdate) != 1 || sk.events[0].Change != "appeared" || sk.events[0].Alarm.State != "ACTIVE" {
		t.Fatalf("revive events = %+v", sk.events)
	}
}

func TestStore_alarms_leafDeletesAndUnknownDeviceSafe(t *testing.T) {
	st, sk := newAlarmsStore()
	if got, ok := st.Alarms("unknown"); ok || got != nil {
		t.Fatalf("unknown device Alarms = (%v, %v), want (nil, false)", got, ok)
	}

	ts := uint64(1780617537)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "L1", Field: semantic.AlarmID, Str: "L1", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "L1", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "L1", Field: semantic.AlarmText, Str: "fan tray", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "L1", Field: semantic.AlarmResource, Str: "Fan1", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "L1", Field: semantic.AlarmTypeID, Str: "FAN", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "L1", Field: semantic.AlarmTimeCreated, Uint: ts, RecvTS: at(1)},
	})
	sk.reset()

	// Deleting individual optional leaves updates the alarm without clearing it.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "L1", Field: semantic.AlarmText, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "L1", Field: semantic.AlarmResource, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "L1", Field: semantic.AlarmTypeID, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "L1", Field: semantic.AlarmTimeCreated, Delete: true, RecvTS: at(2)},
		// Delete of non-existent key is a safe no-op.
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "NOPE", Field: semantic.AlarmText, Delete: true, RecvTS: at(2)},
	})
	if sk.count(AlarmUpdate) != 1 || sk.events[0].Change != "changed" {
		t.Fatalf("leaf deletes events = %+v, want 1 changed", sk.events)
	}
	got, _ := st.Alarms("r1")
	if len(got) != 1 || got[0].State != "ACTIVE" || got[0].Text != "" || got[0].Resource != "" || got[0].TypeID != "" || got[0].TimeCreated != nil {
		t.Fatalf("after leaf deletes: %+v", got)
	}
}

type alarmRaceSink struct {
	mu     sync.Mutex
	events int
}

func (s *alarmRaceSink) Publish(_ Event) {
	s.mu.Lock()
	s.events++
	s.mu.Unlock()
}

func TestStore_alarms_concurrentReadersWritersAndLifecycle(t *testing.T) {
	st := New(Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, &alarmRaceSink{})
	st.AddDevice(Device{
		Name: "r1", Platform: "cisco-iosxr", Address: "192.0.2.1:57400", Capacity: gigCapacity,
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainAlarms},
	})
	stop := make(chan struct{})
	var wg sync.WaitGroup

	// Writer 1: rapid Apply + Tick mutations on r1.
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			sec := float64(i + 1)
			id := fmt.Sprintf("A-%d", i%5)
			sev := "MAJOR"
			if i%2 == 1 {
				sev = "CRITICAL"
			}
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: id, Field: semantic.AlarmSeverity, Str: sev, RecvTS: at(sec)},
				{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: id, Field: semantic.AlarmText, Str: fmt.Sprintf("msg-%d", i), RecvTS: at(sec)},
			})
			if i%7 == 0 {
				st.Apply([]semantic.Observation{
					{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: id, Delete: true, RecvTS: at(sec)},
				})
			}
			st.Tick(at(sec).Add(11 * time.Minute))
		}
	}()

	// Writer 2: reconnect / Reconcile cycles on r1.
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			ts := at(float64(i + 1000))
			st.SetStream("r1", semantic.DomainAlarms, gnmi.StreamDisconnected, nil, ts)
			st.SetStream("r1", semantic.DomainAlarms, gnmi.StreamConnected, nil, ts.Add(time.Millisecond))
			st.SetStream("r1", semantic.DomainAlarms, gnmi.StreamSynced, nil, ts.Add(2*time.Millisecond))
		}
	}()

	// Writer 3: AddDevice / RemoveDevice churn taking s.mu.Lock() against AllAlarms().
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			st.AddDevice(Device{
				Name: "churn", Platform: "cisco-iosxr", Address: "192.0.2.99:57400",
				Domains: []semantic.Domain{semantic.DomainAlarms},
			})
			st.Apply([]semantic.Observation{
				{Domain: semantic.DomainAlarms, Device: "churn", NeighborKey: "C1", Field: semantic.AlarmSeverity, Str: "MINOR", RecvTS: at(float64(i + 1))},
			})
			st.RemoveDevice("churn", at(float64(i+2)))
		}
	}()

	// Readers: concurrent Alarms + AllAlarms snapshots.
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				_, _ = st.Alarms("r1")
				_, _ = st.Alarms("churn")
				_ = st.AllAlarms()
			}
		}()
	}

	time.Sleep(250 * time.Millisecond)
	close(stop)
	wg.Wait()

	// Verify removed device is skipped cleanly if flagged removed before map removal.
	st.AddDevice(Device{Name: "ghost", Platform: "cisco-iosxr", Address: "192.0.2.50:57400", Domains: []semantic.Domain{semantic.DomainAlarms}})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainAlarms, Device: "ghost", NeighborKey: "G1", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: at(1)}})
	dev := st.getDevice("ghost")
	dev.mu.Lock()
	dev.removed = true
	dev.mu.Unlock()
	if got, ok := st.Alarms("ghost"); ok || got != nil {
		t.Fatalf("removed device Alarms = (%+v, %v), want (nil, false)", got, ok)
	}
	for _, a := range st.AllAlarms() {
		if a.Device == "ghost" {
			t.Fatalf("AllAlarms leaked removed device: %+v", a)
		}
	}
}

func TestStore_alarms_alarmIDImmutableAcrossMismatch(t *testing.T) {
	st, sk := newAlarmsStore()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "K1", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: at(1)},
	})
	sk.reset()

	// Mismatched AlarmID leaf MUST NOT mutate Alarm.ID away from NeighborKey or desync delete.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "K1", Field: semantic.AlarmID, Str: "MISMATCHED", RecvTS: at(2)},
	})
	if sk.count(AlarmUpdate) != 0 {
		t.Fatalf("AlarmID update emitted unexpected events: %+v", sk.events)
	}
	alarms, _ := st.Alarms("r1")
	if len(alarms) != 1 || alarms[0].ID != "K1" {
		t.Fatalf("Alarms = %+v, want ID pinned to \"K1\"", alarms)
	}

	// Delete by NeighborKey "K1" clears and emits WS event with ID == "K1".
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "K1", Delete: true, RecvTS: at(3)},
	})
	if sk.count(AlarmUpdate) != 1 || sk.events[0].Alarm.ID != "K1" || sk.events[0].Alarm.State != "CLEARED" {
		t.Fatalf("delete after mismatched AlarmID = %+v, want ID=\"K1\" CLEARED", sk.events)
	}
}

func TestStore_alarms_timeCreatedEditEmitsChangedAndIdempotent(t *testing.T) {
	st, sk := newAlarmsStore()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "T1", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: at(1)},
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "T1", Field: semantic.AlarmTimeCreated, Uint: 1780617537, RecvTS: at(1)},
	})
	sk.reset()

	// Identical TimeCreated re-emission must NOT emit a WS changed event.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "T1", Field: semantic.AlarmTimeCreated, Uint: 1780617537, RecvTS: at(2)},
	})
	if sk.count(AlarmUpdate) != 0 {
		t.Fatalf("duplicate TimeCreated emitted events: %+v", sk.events)
	}

	// Modified TimeCreated MUST emit "changed" with updated timestamp.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "T1", Field: semantic.AlarmTimeCreated, Uint: 1780617999, RecvTS: at(3)},
	})
	if sk.count(AlarmUpdate) != 1 || sk.events[0].Change != "changed" {
		t.Fatalf("modified TimeCreated events = %+v, want 1 changed", sk.events)
	}
	wantTS := time.Unix(1780617999, 0).UTC()
	if sk.events[0].Alarm.TimeCreated == nil || !sk.events[0].Alarm.TimeCreated.Equal(wantTS) {
		t.Fatalf("modified TimeCreated = %v, want %v", sk.events[0].Alarm.TimeCreated, wantTS)
	}

	// Deleting non-nil TimeCreated emits "changed", and re-deleting nil TimeCreated is a no-op.
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "T1", Field: semantic.AlarmTimeCreated, Delete: true, RecvTS: at(4)},
	})
	if sk.count(AlarmUpdate) != 1 || sk.events[0].Change != "changed" || sk.events[0].Alarm.TimeCreated != nil {
		t.Fatalf("delete TimeCreated events = %+v, want 1 changed with nil TimeCreated", sk.events)
	}
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainAlarms, Device: "r1", NeighborKey: "T1", Field: semantic.AlarmTimeCreated, Delete: true, RecvTS: at(5)},
	})
	if sk.count(AlarmUpdate) != 0 {
		t.Fatalf("redundant TimeCreated delete emitted events: %+v", sk.events)
	}
}
