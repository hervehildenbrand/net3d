package state

import (
	"maps"
	"slices"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func newBFDStore() (*Store, *sink) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "r1", Platform: "arista-eos", Address: "192.0.2.1:6030", Capacity: gigCapacity,
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainBFD},
	})
	return st, sk
}

func TestStore_bfd_realFixturesEOSMX204PTX(t *testing.T) {
	for _, platform := range []string{"eos-4.34.0F", "cisco-iosxr-25.2.2", "juniper-junos-23.4R2-S4.11", "juniper-junos-evo-24.4R2-S4.11"} {
		t.Run(platform, func(t *testing.T) {
			st, _ := newBFDStore()
			for _, resp := range loadFixture(t, platform, "bfd.json") {
				r := semantic.Normalize("r1", resp, at(1))
				if r.DecodeErrors != 0 {
					t.Fatalf("decode errors = %d", r.DecodeErrors)
				}
				st.Apply(r.Observations)
			}
			sessions, ok := st.BFDSessions("r1")
			if !ok || len(sessions) == 0 {
				t.Fatalf("BFDSessions = %d, ok=%v", len(sessions), ok)
			}
			for _, s := range sessions {
				if s.SessionState == "" || s.Interface == "" || s.LocalDiscriminator == "" {
					t.Errorf("incomplete session: %+v", s)
				}
				switch platform {
				case "eos-4.34.0F", "juniper-junos-23.4R2-S4.11", "juniper-junos-evo-24.4R2-S4.11":
					if s.RemoteMinRxInterval == nil || s.DesiredMinTxInterval == nil || s.DetectionMultiplier == nil {
						t.Errorf("%s %s/%s: missing BFD timer fields remote=%v desired=%v mult=%v",
							platform, s.Interface, s.LocalDiscriminator, s.RemoteMinRxInterval, s.DesiredMinTxInterval, s.DetectionMultiplier)
					}
				}
			}
		})
	}
}

func TestStore_bfd_lifecycleFlapsReconcileAndRetention(t *testing.T) {
	st, sk := newBFDStore()
	obs := func(disc string, f semantic.Field, s string, u uint64, strs []string, sec float64) semantic.Observation {
		return semantic.Observation{
			Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: disc,
			Field: f, Str: s, Uint: u, Strs: strs, RecvTS: at(sec),
		}
	}

	st.SetStream("r1", semantic.DomainBFD, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		obs("16", semantic.BFDLocalAddress, "198.51.100.1", 0, nil, 1),
		obs("16", semantic.BFDRemoteAddress, "198.51.100.2", 0, nil, 1),
		obs("16", semantic.BFDSessionState, "UP", 0, nil, 1),
		obs("16", semantic.BFDLocalDiag, "NO_DIAGNOSTIC", 0, nil, 1),
		obs("16", semantic.BFDFailureTransitions, "", 0, nil, 1),
		obs("16", semantic.BFDSubscribedProtocols, "", 0, []string{"ISIS L2"}, 1),
	})
	st.SetStream("r1", semantic.DomainBFD, gnmi.StreamSynced, nil, at(1.5))

	var bfdChanges []string
	for _, ev := range sk.events {
		if ev.Kind == BFDUpdate {
			bfdChanges = append(bfdChanges, ev.Change)
		}
	}
	if len(bfdChanges) != 1 || bfdChanges[0] != "appeared" {
		t.Fatalf("changes after appear = %v, want [appeared]", bfdChanges)
	}

	// Silent rapid flap: session stays UP, failure_transitions increments 0 -> 1.
	sk.reset()
	st.Apply([]semantic.Observation{
		obs("16", semantic.BFDFailureTransitions, "", 1, nil, 2),
		obs("16", semantic.BFDLastFailureTime, "", uint64(at(2).UnixNano()), nil, 2),
		obs("16", semantic.BFDLocalDiag, "CTRL_DETECTION_TIME_EXPIRED", 0, nil, 2),
	})
	if sk.count(BFDUpdate) != 1 || sk.events[0].Change != "changed" {
		t.Fatalf("failure_transitions increment events = %+v, want 1 changed", sk.events)
	}

	// State change UP -> DOWN.
	sk.reset()
	st.Apply([]semantic.Observation{obs("16", semantic.BFDSessionState, "DOWN", 0, nil, 3)})
	if sk.count(BFDUpdate) != 1 || sk.events[0].Change != "changed" || sk.events[0].BFDSession.SessionState != "DOWN" {
		t.Fatalf("DOWN events = %+v", sk.events)
	}

	// Reconnect reconcile without re-sending peer 16 marks it REMOVED.
	sk.reset()
	st.SetStream("r1", semantic.DomainBFD, gnmi.StreamDisconnected, nil, at(4))
	st.SetStream("r1", semantic.DomainBFD, gnmi.StreamConnected, nil, at(5))
	st.SetStream("r1", semantic.DomainBFD, gnmi.StreamSynced, nil, at(6))
	sessions, _ := st.BFDSessions("r1")
	if len(sessions) != 1 || sessions[0].SessionState != string(Removed) {
		t.Fatalf("after reconcile: %+v, want REMOVED", sessions)
	}
	// Deep-copy safety
	sessions[0].SubscribedProtocols[0] = "MUTATED"
	again, _ := st.BFDSessions("r1")
	if again[0].SubscribedProtocols[0] == "MUTATED" {
		t.Fatal("SubscribedProtocols mutation leaked into store")
	}

	// Retained before 10m, purged after 10m.
	st.Tick(at(6).Add(5 * time.Minute))
	if got, _ := st.BFDSessions("r1"); len(got) != 1 {
		t.Fatalf("purged too early: %+v", got)
	}
	st.Tick(at(6).Add(11 * time.Minute))
	if got, _ := st.BFDSessions("r1"); len(got) != 0 {
		t.Fatalf("not purged after retention: %+v", got)
	}
}

func TestStore_bfd_ignoresImplausiblePre2000RelativeFailureTime(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second}, nil)
	st.AddDevice(Device{Name: "mx1", Platform: "juniper-junos", Address: "192.0.2.1:50051", Domains: []semantic.Domain{semantic.DomainBFD}})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "mx1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDSessionState, Str: "UP", RecvTS: at(1)},
		// Junos MX204 emits relative uptime seconds (e.g. 1046203) instead of Unix epoch.
		{Domain: semantic.DomainBFD, Device: "mx1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDLastFailureTime, Uint: 1046203, RecvTS: at(1)},
	})
	ss, _ := st.BFDSessions("mx1")
	if len(ss) != 1 || ss[0].LastFailureTime != nil {
		t.Fatalf("relative Junos last-failure-time decoded as %v, want nil (no 1970 epoch)", ss[0].LastFailureTime)
	}
}

func TestStore_bfd_leafDeletesClearPointersWithoutRemovingSession(t *testing.T) {
	st, _ := newBFDStore()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDSessionState, Str: "UP", RecvTS: at(1)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDFailureTransitions, Uint: 4, RecvTS: at(1)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDLastFailureTime, Uint: uint64(at(1).UnixNano()), RecvTS: at(1)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDLocalDiag, Str: "PATH_DOWN", RecvTS: at(1)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDFailureTransitions, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDLastFailureTime, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDLocalDiag, Delete: true, RecvTS: at(2)},
	})
	ss, ok := st.BFDSessions("r1")
	if !ok || len(ss) != 1 {
		t.Fatalf("BFDSessions = %+v, ok=%v; want 1 session", ss, ok)
	}
	if ss[0].SessionState != "UP" {
		t.Fatalf("SessionState = %q, want UP", ss[0].SessionState)
	}
	if ss[0].FailureTransitions != nil {
		t.Fatalf("FailureTransitions = %v, want nil after leaf delete", *ss[0].FailureTransitions)
	}
	if ss[0].LastFailureTime != nil {
		t.Fatalf("LastFailureTime = %v, want nil after leaf delete", ss[0].LastFailureTime)
	}
	if ss[0].LocalDiagnosticCode != "" {
		t.Fatalf("LocalDiagnosticCode = %q, want empty after leaf delete", ss[0].LocalDiagnosticCode)
	}
}

func TestStore_bfd_timerEnrichmentsOrderIndependentAndDeepCopied(t *testing.T) {
	st, _ := newBFDStore()
	// Case 1: interface-level timers arrive BEFORE peer session appears.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDesiredMinTxInterval, Uint: 50, RecvTS: at(1)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDetectionMultiplier, Uint: 3, RecvTS: at(1)},
	})
	// Interface-level timers alone must NOT create a bogus empty-discriminator session.
	if ss, _ := st.BFDSessions("r1"); len(ss) != 0 {
		t.Fatalf("interface-level BFD timers created spurious sessions: %+v", ss)
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDSessionState, Str: "UP", RecvTS: at(2)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDRemoteMinRxInterval, Uint: 300, RecvTS: at(2)},
	})
	ss, _ := st.BFDSessions("r1")
	if len(ss) != 1 || ss[0].DesiredMinTxInterval == nil || *ss[0].DesiredMinTxInterval != 50 ||
		ss[0].DetectionMultiplier == nil || *ss[0].DetectionMultiplier != 3 ||
		ss[0].RemoteMinRxInterval == nil || *ss[0].RemoteMinRxInterval != 300 {
		t.Fatalf("merged timers = %+v", ss)
	}
	// Deep-copy safety on timer pointers.
	*ss[0].DesiredMinTxInterval = 9999
	*ss[0].RemoteMinRxInterval = 9999
	*ss[0].DetectionMultiplier = 99
	again, _ := st.BFDSessions("r1")
	if *again[0].DesiredMinTxInterval != 50 || *again[0].RemoteMinRxInterval != 300 || *again[0].DetectionMultiplier != 3 {
		t.Fatalf("timer mutation leaked into store: %+v", again[0])
	}
	// Case 2: updating interface timers updates existing peers; leaf delete clears them.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDesiredMinTxInterval, Uint: 100, RecvTS: at(3)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDRemoteMinRxInterval, Delete: true, RecvTS: at(3)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDetectionMultiplier, Delete: true, RecvTS: at(3)},
	})
	after, _ := st.BFDSessions("r1")
	if *after[0].DesiredMinTxInterval != 100 || after[0].RemoteMinRxInterval != nil || after[0].DetectionMultiplier != nil {
		t.Fatalf("after timer update/delete = %+v", after[0])
	}
	// Deleting remaining interface timer removes empty ifaceTimers map entry, and reconnect reconcile prunes stale interface timers.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDesiredMinTxInterval, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/2.0", Field: semantic.BFDDesiredMinTxInterval, Uint: 250, RecvTS: at(4)},
	})
	afterDel, _ := st.BFDSessions("r1")
	if afterDel[0].DesiredMinTxInterval != nil {
		t.Fatalf("DesiredMinTxInterval not cleared: %v", afterDel[0].DesiredMinTxInterval)
	}
	st.SetStream("r1", semantic.DomainBFD, gnmi.StreamConnected, nil, at(5))
	st.SetStream("r1", semantic.DomainBFD, gnmi.StreamSynced, nil, at(6))
	// Interface-level delete also clears cached timers cleanly.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/2.0", Field: semantic.BFDDetectionMultiplier, Uint: 4, RecvTS: at(7)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/2.0", Delete: true, RecvTS: at(8)},
	})
}

func TestStore_bfd_removedSessionSyncsInterfaceTimersOnRevival(t *testing.T) {
	st, _ := newBFDStore()
	// Subcase A: peer appears with interface timers, is deleted into Removed retention,
	// interface timers update/delete while peer is Removed, then peer revives.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDesiredMinTxInterval, Uint: 50, RecvTS: at(1)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDetectionMultiplier, Uint: 3, RecvTS: at(1)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDSessionState, Str: "UP", RecvTS: at(1)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Delete: true, RecvTS: at(2)},
	})
	// Update desired-min-tx and delete detection-multiplier while peer 16 is Removed.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDesiredMinTxInterval, Uint: 150, RecvTS: at(3)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDetectionMultiplier, Delete: true, RecvTS: at(3)},
	})
	// Peer 16 revives within retention window.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDSessionState, Str: "UP", RecvTS: at(4)},
	})
	ss, _ := st.BFDSessions("r1")
	if len(ss) != 1 || ss[0].SessionState != "UP" {
		t.Fatalf("revived sessions = %+v", ss)
	}
	if ss[0].DesiredMinTxInterval == nil || *ss[0].DesiredMinTxInterval != 150 {
		t.Fatalf("revived DesiredMinTxInterval = %v, want 150", ss[0].DesiredMinTxInterval)
	}
	if ss[0].DetectionMultiplier != nil {
		t.Fatalf("revived DetectionMultiplier = %v, want nil (deleted while Removed)", *ss[0].DetectionMultiplier)
	}

	// Subcase B: Reconcile marks peer Removed and prunes stale ifaceTimers;
	// reviving peer without fresh interface timers must not keep pre-reconcile stale timers.
	st.SetStream("r1", semantic.DomainBFD, gnmi.StreamConnected, nil, at(5))
	st.SetStream("r1", semantic.DomainBFD, gnmi.StreamSynced, nil, at(6))
	removed, _ := st.BFDSessions("r1")
	if len(removed) != 1 || removed[0].SessionState != string(Removed) {
		t.Fatalf("after reconcile: %+v, want REMOVED", removed)
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDSessionState, Str: "UP", RecvTS: at(7)},
	})
	revived, _ := st.BFDSessions("r1")
	if len(revived) != 1 || revived[0].SessionState != "UP" {
		t.Fatalf("revived after reconcile = %+v", revived)
	}
	if revived[0].DesiredMinTxInterval != nil || revived[0].DetectionMultiplier != nil {
		t.Fatalf("revived after reconcile kept stale timers: tx=%v mult=%v, want nil/nil",
			revived[0].DesiredMinTxInterval, revived[0].DetectionMultiplier)
	}
}

func TestStore_bfd_interfaceTimerChangeNotifiesActiveSessions(t *testing.T) {
	st, sk := newBFDStore()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDesiredMinTxInterval, Uint: 50, RecvTS: at(1)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDetectionMultiplier, Uint: 3, RecvTS: at(1)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDSessionState, Str: "UP", RecvTS: at(1)},
	})
	sk.reset()

	// Changing interface-level DesiredMinTxInterval must emit BFDUpdate for visible active session.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDesiredMinTxInterval, Uint: 100, RecvTS: at(2)},
	})
	if sk.count(BFDUpdate) != 1 || sk.events[0].BFDSession == nil ||
		sk.events[0].BFDSession.DesiredMinTxInterval == nil || *sk.events[0].BFDSession.DesiredMinTxInterval != 100 {
		t.Fatalf("timer update events = %+v, want 1 BFDUpdate with DesiredMinTxInterval=100", sk.events)
	}

	// Identical timer re-send must be idempotent (0 events).
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDesiredMinTxInterval, Uint: 100, RecvTS: at(3)},
	})
	if sk.count(BFDUpdate) != 0 {
		t.Fatalf("unchanged timer emitted spurious BFDUpdate: %+v", sk.events)
	}

	// Deleting interface-level DetectionMultiplier notifies active session with nil multiplier.
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", Field: semantic.BFDDetectionMultiplier, Delete: true, RecvTS: at(4)},
	})
	if sk.count(BFDUpdate) != 1 || sk.events[0].BFDSession.DetectionMultiplier != nil {
		t.Fatalf("timer delete events = %+v, want 1 BFDUpdate with DetectionMultiplier=nil", sk.events)
	}
}

func TestStore_bfd_nilSinkReconcileSkipsEventAllocation(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "r1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainBFD}})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1.0", NeighborKey: "16", Field: semantic.BFDSessionState, Str: "UP", RecvTS: at(1)},
	})
	dev := st.getDevice("r1")
	dev.mu.Lock()
	bs := dev.stores[semantic.DomainBFD].(*bfdStore)
	evs := bs.Reconcile(dev, at(5), at(6), &applyCtx{hasSink: false})
	dev.mu.Unlock()
	if len(evs) != 0 {
		t.Fatalf("Reconcile with !hasSink returned %d events, want 0", len(evs))
	}
	ss, _ := st.BFDSessions("r1")
	if len(ss) != 1 || ss[0].SessionState != string(Removed) {
		t.Fatalf("nil-sink Reconcile did not mark stale session REMOVED: %+v", ss)
	}
}

// IOS-XR replaces a failed session with one under another discriminator and never
// deletes the old peer (25.2.2).
func TestStore_bfd_replacedSessionIsRemovedWithoutADelete(t *testing.T) {
	report := func(disc, local, remote, state string, sec float64) []semantic.Observation {
		o := func(f semantic.Field, s string) semantic.Observation {
			return semantic.Observation{Domain: semantic.DomainBFD, Device: "r1", Interface: "Gi0/0/0/15",
				NeighborKey: disc, Field: f, Str: s, RecvTS: at(sec)}
		}
		var out []semantic.Observation
		if local != "" {
			out = append(out, o(semantic.BFDLocalAddress, local))
		}
		if remote != "" {
			out = append(out, o(semantic.BFDRemoteAddress, remote))
		}
		return append(out, o(semantic.BFDSessionState, state))
	}
	states := func(st *Store) map[string]string {
		got := map[string]string{}
		sessions, _ := st.BFDSessions("r1")
		for _, s := range sessions {
			got[s.LocalDiscriminator] = s.SessionState
		}
		return got
	}
	const a, b, c = "198.51.100.1", "198.51.100.2", "198.51.100.3"
	removed := string(Removed)

	for _, tc := range []struct {
		name    string
		batches [][]semantic.Observation
		want    map[string]string
	}{
		{"new discriminator for the same peer", [][]semantic.Observation{
			report("58", a, b, "DOWN", 1), report("59", a, b, "DOWN", 2)},
			map[string]string{"58": removed, "59": "DOWN"}},
		{"both in one batch keeps the later", [][]semantic.Observation{
			append(report("58", a, b, "DOWN", 1), report("59", a, b, "UP", 1)...)},
			map[string]string{"58": removed, "59": "UP"}},
		{"addresses arriving after the state", [][]semantic.Observation{
			report("58", a, b, "DOWN", 1), report("59", "", "", "UP", 2), report("59", a, b, "UP", 3)},
			map[string]string{"58": removed, "59": "UP"}},
		{"a reused discriminator comes back", [][]semantic.Observation{
			report("58", a, b, "DOWN", 1), report("59", a, b, "DOWN", 2), report("58", a, b, "UP", 3)},
			map[string]string{"58": "UP", "59": removed}},
		{"another peer on the port stays", [][]semantic.Observation{
			report("58", a, b, "DOWN", 1), report("59", a, c, "UP", 2)},
			map[string]string{"58": "DOWN", "59": "UP"}},
		{"unknown addresses never match", [][]semantic.Observation{
			report("58", "", "", "DOWN", 1), report("59", "", "", "UP", 2)},
			map[string]string{"58": "DOWN", "59": "UP"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st, _ := newBFDStore()
			for _, batch := range tc.batches {
				st.Apply(batch)
			}
			if got := states(st); !maps.Equal(got, tc.want) {
				t.Fatalf("sessions = %v, want %v", got, tc.want)
			}
		})
	}

	t.Run("announced once and purged after retention", func(t *testing.T) {
		st, sk := newBFDStore()
		st.Apply(report("58", a, b, "DOWN", 1))
		sk.reset()
		st.Apply(report("59", a, b, "DOWN", 2))
		st.Apply(report("59", a, b, "DOWN", 3))
		var gone []string
		for _, ev := range sk.events {
			if ev.Change == "disappeared" {
				gone = append(gone, ev.BFDSession.LocalDiscriminator)
			}
		}
		if !slices.Equal(gone, []string{"58"}) {
			t.Fatalf("disappeared = %v, want [58]", gone)
		}
		st.Tick(at(2).Add(11 * time.Minute))
		if got := states(st); !maps.Equal(got, map[string]string{"59": "DOWN"}) {
			t.Fatalf("after retention = %v, want only 59", got)
		}
	})
}

func TestStore_bfdRevival_resetsOptionalFieldsOncePreservingPreStateLeaves(t *testing.T) {
	st, _ := newBFDStore()
	// Set interface-level timers.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1", Field: semantic.BFDDesiredMinTxInterval, Uint: 100000, RecvTS: at(0)},
		{Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1", Field: semantic.BFDDetectionMultiplier, Uint: 3, RecvTS: at(0)},
	})
	obs := func(f semantic.Field, s string, strs []string, u uint64, sec float64) semantic.Observation {
		return semantic.Observation{
			Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1", NeighborKey: "101",
			Field: f, Str: s, Strs: strs, Uint: u, RecvTS: at(sec),
		}
	}
	st.Apply([]semantic.Observation{
		obs(semantic.BFDSessionState, "UP", nil, 0, 1),
		obs(semantic.BFDRemoteSessionState, "UP", nil, 0, 1),
		obs(semantic.BFDLocalDiag, "CONTROL_DETECTION_TIME_EXPIRED", nil, 0, 1),
		obs(semantic.BFDRemoteDiag, "NEIGHBOR_SIGNALED_SESSION_DOWN", nil, 0, 1),
		obs(semantic.BFDLocalAddress, "10.0.0.1", nil, 0, 1),
		obs(semantic.BFDRemoteAddress, "10.0.0.2", nil, 0, 1),
		obs(semantic.BFDSubscribedProtocols, "", []string{"ISIS"}, 0, 1),
		obs(semantic.BFDFailureTransitions, "", nil, 7, 1),
		obs(semantic.BFDLastFailureTime, "", nil, uint64(at(1).UnixNano()), 1),
		obs(semantic.BFDRemoteMinRxInterval, "", nil, 50000, 1),
	})
	// Removed.
	st.Apply([]semantic.Observation{{
		Domain: semantic.DomainBFD, Device: "r1", Interface: "et-0/0/1", NeighborKey: "101",
		Delete: true, RecvTS: at(2),
	}})
	// Revives: pre-state RemoteAddress arrives first, then BFDSessionState.
	st.Apply([]semantic.Observation{
		obs(semantic.BFDRemoteAddress, "10.0.0.99", nil, 0, 5),
	})
	st.Apply([]semantic.Observation{
		obs(semantic.BFDSessionState, "UP", nil, 0, 6),
	})

	sess, _ := st.BFDSessions("r1")
	if len(sess) != 1 || sess[0].SessionState != "UP" {
		t.Fatalf("sessions = %+v, want 1 UP", sess)
	}
	b := sess[0]
	if b.RemoteAddress != "10.0.0.99" {
		t.Fatalf("pre-state RemoteAddress lost on revival: %+v", b)
	}
	if b.DesiredMinTxInterval == nil || *b.DesiredMinTxInterval != 100000 ||
		b.DetectionMultiplier == nil || *b.DetectionMultiplier != 3 {
		t.Fatalf("interface timers not preserved on revival: %+v", b)
	}
	if b.RemoteSessionState != "" || b.LocalDiagnosticCode != "" || b.RemoteDiagnosticCode != "" ||
		b.LocalAddress != "" || len(b.SubscribedProtocols) != 0 || b.FailureTransitions != nil ||
		b.LastFailureTime != nil || b.RemoteMinRxInterval != nil {
		t.Fatalf("revived BFD session leaked stale optional fields: %+v", b)
	}
}
