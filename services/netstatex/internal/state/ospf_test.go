package state

import (
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func newOSPFStore() (*Store, *sink) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.1:9339", Capacity: gigCapacity,
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainOSPF},
	})
	return st, sk
}

func TestStore_ospf_iosxrFixture_rejectsRelativeUptimeTimestamp(t *testing.T) {
	st, _ := newOSPFStore()
	for _, resp := range loadFixture(t, "cisco-iosxr-25.2.2", "ospf.json") {
		r := semantic.Normalize("xr1", resp, at(1))
		if r.DecodeErrors != 0 {
			t.Fatalf("decode errors = %d", r.DecodeErrors)
		}
		st.Apply(r.Observations)
	}
	adjs, ok := st.OSPFAdjacencies("xr1")
	if !ok || len(adjs) != 2 {
		t.Fatalf("OSPFAdjacencies = %d, ok=%v (%+v)", len(adjs), ok, adjs)
	}
	for _, a := range adjs {
		if a.State != "FULL" || a.Area != "10" || a.NeighborRouterID == "" {
			t.Errorf("unexpected adjacency: %+v", a)
		}
		if a.DesignatedRouter != "0.0.0.0" || a.BackupDesignatedRouter != "0.0.0.0" {
			t.Errorf("%s: DR=%q BDR=%q, want 0.0.0.0/0.0.0.0", a.Interface, a.DesignatedRouter, a.BackupDesignatedRouter)
		}
		if a.RetransmissionQueueLength == nil || (*a.RetransmissionQueueLength != 444 && *a.RetransmissionQueueLength != 78) {
			t.Errorf("%s: RetransmissionQueueLength = %v, want 444 or 78", a.Interface, a.RetransmissionQueueLength)
		}
		// IOS-XR exports last-established-time as seconds since boot (277 / 14506772),
		// which must decode to nil rather than a bogus 1970-* timestamp.
		if a.UpSince != nil {
			t.Errorf("%s: UpSince = %v, want nil for relative uptime counter", a.Interface, a.UpSince)
		}
	}
}

func TestStore_ospf_lifecycleReconcileAndRetention(t *testing.T) {
	st, sk := newOSPFStore()
	obs := func(iface, area, rid string, f semantic.Field, s string, u uint64, sec float64) semantic.Observation {
		return semantic.Observation{
			Domain: semantic.DomainOSPF, Device: "xr1", Interface: iface, NeighborKey: rid,
			Extra: &semantic.Scope{Area: area},
			Field: f, Str: s, Uint: u, RecvTS: at(sec),
		}
	}

	st.SetStream("xr1", semantic.DomainOSPF, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		obs("TenGigE0/0/0/3", "10", "192.0.2.5", semantic.OSPFAdjState, "FULL", 0, 1),
		obs("TenGigE0/0/0/3", "10", "192.0.2.5", semantic.OSPFStateChanges, "", 6, 1),
		obs("TenGigE0/0/0/3", "10", "192.0.2.5", semantic.OSPFLastEstablished, "", uint64(at(1).UnixNano()), 1),
	})
	st.SetStream("xr1", semantic.DomainOSPF, gnmi.StreamSynced, nil, at(1.5))

	adjs, _ := st.OSPFAdjacencies("xr1")
	if len(adjs) != 1 || adjs[0].State != "FULL" || adjs[0].UpSince == nil {
		t.Fatalf("after appear: %+v", adjs)
	}
	if sk.count(OSPFUpdate) != 1 || sk.events[len(sk.events)-1].Change != "appeared" {
		t.Fatalf("events after appear = %+v", sk.events)
	}

	// State change FULL -> DOWN.
	sk.reset()
	st.Apply([]semantic.Observation{obs("TenGigE0/0/0/3", "10", "192.0.2.5", semantic.OSPFAdjState, "DOWN", 0, 2)})
	if sk.count(OSPFUpdate) != 1 || sk.events[0].Change != "changed" || sk.events[0].OSPFAdjacency.State != "DOWN" {
		t.Fatalf("DOWN events = %+v", sk.events)
	}

	// Reconnect reconcile without re-sending neighbor marks it REMOVED.
	sk.reset()
	st.SetStream("xr1", semantic.DomainOSPF, gnmi.StreamDisconnected, nil, at(4))
	st.SetStream("xr1", semantic.DomainOSPF, gnmi.StreamConnected, nil, at(5))
	st.SetStream("xr1", semantic.DomainOSPF, gnmi.StreamSynced, nil, at(6))
	adjs, _ = st.OSPFAdjacencies("xr1")
	if len(adjs) != 1 || adjs[0].State != string(Removed) {
		t.Fatalf("after reconcile: %+v, want REMOVED", adjs)
	}

	// Retention purges REMOVED after ospfRetention.
	st.Tick(at(6).Add(ospfRetention + time.Second))
	adjs, _ = st.OSPFAdjacencies("xr1")
	if len(adjs) != 0 {
		t.Fatalf("after retention: %+v, want empty", adjs)
	}
}

func TestStore_ospf_leafDeleteClearsOptionalPointersToNil(t *testing.T) {
	st, _ := newOSPFStore()
	obs := func(f semantic.Field, s string, u uint64, del bool, sec float64) semantic.Observation {
		return semantic.Observation{
			Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5",
			Extra: &semantic.Scope{Area: "10"},
			Field: f, Str: s, Uint: u, Delete: del, RecvTS: at(sec),
		}
	}
	st.Apply([]semantic.Observation{
		obs(semantic.OSPFAdjState, "FULL", 0, false, 1),
		obs(semantic.OSPFPriority, "", 1, false, 1),
		obs(semantic.OSPFStateChanges, "", 6, false, 1),
		obs(semantic.OSPFDeadTime, "", 40, false, 1),
		obs(semantic.OSPFLastEstablished, "", uint64(at(1).UnixNano()), false, 1),
		obs(semantic.OSPFDesignatedRouter, "10.0.0.1", 0, false, 1),
		obs(semantic.OSPFBackupDesignatedRouter, "10.0.0.2", 0, false, 1),
		obs(semantic.OSPFRetransmissionQueueLength, "", 5, false, 1),
	})
	// Deep-copy safety check on RetransmissionQueueLength before delete.
	snap, _ := st.OSPFAdjacencies("xr1")
	*snap[0].RetransmissionQueueLength = 999
	check, _ := st.OSPFAdjacencies("xr1")
	if *check[0].RetransmissionQueueLength != 5 {
		t.Fatalf("RetransmissionQueueLength mutation leaked into store: %d", *check[0].RetransmissionQueueLength)
	}
	st.Apply([]semantic.Observation{
		obs(semantic.OSPFPriority, "", 0, true, 2),
		obs(semantic.OSPFStateChanges, "", 0, true, 2),
		obs(semantic.OSPFDeadTime, "", 0, true, 2),
		obs(semantic.OSPFLastEstablished, "", 0, true, 2),
		obs(semantic.OSPFDesignatedRouter, "", 0, true, 2),
		obs(semantic.OSPFBackupDesignatedRouter, "", 0, true, 2),
		obs(semantic.OSPFRetransmissionQueueLength, "", 0, true, 2),
	})
	adjs, ok := st.OSPFAdjacencies("xr1")
	if !ok || len(adjs) != 1 {
		t.Fatalf("OSPFAdjacencies = %+v, ok=%v", adjs, ok)
	}
	a := adjs[0]
	if a.Priority != nil || a.StateChanges != nil || a.DeadTime != nil || a.UpSince != nil ||
		a.DesignatedRouter != "" || a.BackupDesignatedRouter != "" || a.RetransmissionQueueLength != nil {
		t.Fatalf("leaf deletes must clear fields, got priority=%v changes=%v dead=%v upSince=%v dr=%q bdr=%q retrans=%v",
			a.Priority, a.StateChanges, a.DeadTime, a.UpSince, a.DesignatedRouter, a.BackupDesignatedRouter, a.RetransmissionQueueLength)
	}
}

func TestStore_ospf_eosFixture_normalizesStateAndFields(t *testing.T) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030", Capacity: gigCapacity,
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainOSPF},
	})
	for _, resp := range loadFixture(t, "eos-4.34.0F", "ospf.json") {
		r := semantic.Normalize("eos1", resp, at(1))
		if r.DecodeErrors != 0 {
			t.Fatalf("decode errors = %d", r.DecodeErrors)
		}
		st.Apply(r.Observations)
	}
	adjs, ok := st.OSPFAdjacencies("eos1")
	if !ok || len(adjs) != 2 {
		t.Fatalf("OSPFAdjacencies = %d, ok=%v (%+v)", len(adjs), ok, adjs)
	}
	for _, a := range adjs {
		if a.NetworkInstance != "" {
			t.Errorf("%s: NetworkInstance = %q, want empty for default VRF", a.Interface, a.NetworkInstance)
		}
		if a.State != "FULL" || a.Area != "0.0.0.0" {
			t.Errorf("%s: unexpected state=%q area=%q", a.Interface, a.State, a.Area)
		}
		if a.StateChanges == nil || *a.StateChanges != 7 {
			t.Errorf("%s: StateChanges = %v, want 7", a.Interface, a.StateChanges)
		}
		if a.RemoteAddress != a.NeighborRouterID || a.DesignatedRouter != "0.0.0.0" || a.BackupDesignatedRouter != "0.0.0.0" {
			t.Errorf("%s: remote=%q dr=%q bdr=%q", a.Interface, a.RemoteAddress, a.DesignatedRouter, a.BackupDesignatedRouter)
		}
	}
}

func TestStore_ospf_multiVRFNonCollisionAndScopedDeletes(t *testing.T) {
	st, sk := newOSPFStore()
	obs := func(ni, iface, area, rid, state string, changes uint64, sec float64) []semantic.Observation {
		return []semantic.Observation{
			{Domain: semantic.DomainOSPF, Device: "xr1", Interface: iface, NeighborKey: rid, Extra: &semantic.Scope{NetworkInstance: ni, Area: area}, Field: semantic.OSPFAdjState, Str: state, RecvTS: at(sec)},
			{Domain: semantic.DomainOSPF, Device: "xr1", Interface: iface, NeighborKey: rid, Extra: &semantic.Scope{NetworkInstance: ni, Area: area}, Field: semantic.OSPFStateChanges, Uint: changes, RecvTS: at(sec)},
		}
	}

	// Same (Interface, Area, RouterID) across default, VRF_A, and VRF_B must not collide;
	// "" and "default" / "DEFAULT" must resolve to the same default-VRF key.
	st.Apply(obs("default", "Ethernet1", "0.0.0.0", "198.51.100.5", "FULL", 3, 1))
	st.Apply(obs("", "Ethernet1", "0.0.0.0", "198.51.100.5", "FULL", 4, 1.5))
	st.Apply(obs("VRF_A", "Ethernet1", "0.0.0.0", "198.51.100.5", "FULL", 10, 2))
	st.Apply(obs("VRF_B", "Ethernet1", "0.0.0.0", "198.51.100.5", "TWO_WAY", 20, 2))

	adjs, ok := st.OSPFAdjacencies("xr1")
	if !ok || len(adjs) != 3 {
		t.Fatalf("OSPFAdjacencies = %d (%+v), want 3 (default unified + VRF_A + VRF_B)", len(adjs), adjs)
	}
	byNI := map[string]OSPFAdjacency{}
	for _, a := range adjs {
		byNI[a.NetworkInstance] = a
	}
	if byNI[""].State != "FULL" || byNI[""].StateChanges == nil || *byNI[""].StateChanges != 4 {
		t.Fatalf("default VRF adjacency = %+v, want State=FULL StateChanges=4", byNI[""])
	}
	if byNI["VRF_A"].State != "FULL" || byNI["VRF_A"].StateChanges == nil || *byNI["VRF_A"].StateChanges != 10 {
		t.Fatalf("VRF_A adjacency = %+v", byNI["VRF_A"])
	}
	if byNI["VRF_B"].State != "TWO_WAY" || byNI["VRF_B"].StateChanges == nil || *byNI["VRF_B"].StateChanges != 20 {
		t.Fatalf("VRF_B adjacency = %+v", byNI["VRF_B"])
	}

	// State change in VRF_A leaves default and VRF_B untouched.
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "Ethernet1", NeighborKey: "198.51.100.5", Extra: &semantic.Scope{NetworkInstance: "VRF_A", Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "DOWN", RecvTS: at(3)},
	})
	if sk.count(OSPFUpdate) != 1 || sk.events[0].OSPFAdjacency.NetworkInstance != "VRF_A" || sk.events[0].OSPFAdjacency.State != "DOWN" {
		t.Fatalf("VRF_A state change events = %+v", sk.events)
	}

	// Deleting "default" VRF must remove ONLY default VRF and NOT wipe VRF_A or VRF_B.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "xr1", Extra: &semantic.Scope{NetworkInstance: "default"}, Delete: true, RecvTS: at(4)},
	})
	adjs, _ = st.OSPFAdjacencies("xr1")
	byNI = map[string]OSPFAdjacency{}
	for _, a := range adjs {
		byNI[a.NetworkInstance] = a
	}
	if byNI[""].State != string(Removed) || byNI["VRF_A"].State != "DOWN" || byNI["VRF_B"].State != "TWO_WAY" {
		t.Fatalf("after deleting default VRF: %+v", byNI)
	}

	// Deleting VRF_A leaves VRF_B intact.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "xr1", Extra: &semantic.Scope{NetworkInstance: "VRF_A"}, Delete: true, RecvTS: at(5)},
	})
	adjs, _ = st.OSPFAdjacencies("xr1")
	byNI = map[string]OSPFAdjacency{}
	for _, a := range adjs {
		byNI[a.NetworkInstance] = a
	}
	if byNI["VRF_A"].State != string(Removed) || byNI["VRF_B"].State != "TWO_WAY" {
		t.Fatalf("after deleting VRF_A: %+v", byNI)
	}
}

const xrOSPFNeighborCount = 6

// applyXR normalizes and applies a capture, all of it received at sec.
func applyXR(t *testing.T, st *Store, name string, sec float64) {
	t.Helper()
	for _, resp := range loadFixture(t, "cisco-iosxr-25.2.2", name) {
		st.Apply(semantic.Normalize("xr1", resp, at(sec)).Observations)
	}
}

// xrUptime is one native uptime sample for TenGigE0/0/0/3's neighbour.
func xrUptime(deviceTS time.Time, seconds uint64, sec float64) []semantic.Observation {
	return []semantic.Observation{{
		Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.106",
		Field: "ospf_up_seconds", Uint: seconds, DeviceTS: deviceTS, RecvTS: at(sec),
	}}
}

func xrAdjacency(t *testing.T, st *Store) OSPFAdjacency {
	t.Helper()
	adjs, _ := st.OSPFAdjacencies("xr1")
	for _, a := range adjs {
		if a.Interface == "TenGigE0/0/0/3" {
			return a
		}
	}
	t.Fatalf("TenGigE0/0/0/3 missing from %+v", adjs)
	return OSPFAdjacency{}
}

func TestStore_ospf_iosxrNativeUptimeSetsUpSince(t *testing.T) {
	st, sk := newOSPFStore()
	applyXR(t, st, "ospf-onchange.json", 1)
	sk.reset()
	applyXR(t, st, "ospf-native-sample.json", 2)

	// The router's boot time plus the OpenConfig last-established-time (seconds
	// since boot), from the same capture session.
	want := time.Unix(1780617227+277, 0)
	if a := xrAdjacency(t, st); a.UpSince == nil || a.UpSince.Sub(want).Abs() > 2*time.Second || a.Area != "10" {
		t.Errorf("TenGigE0/0/0/3 = %+v, want up_since within 2 s of %v", a, want)
	}
	adjs, _ := st.OSPFAdjacencies("xr1")
	if len(adjs) != xrOSPFNeighborCount {
		t.Fatalf("adjacencies = %d, want %d: the native list must not create any", len(adjs), xrOSPFNeighborCount)
	}
	for _, a := range adjs {
		if a.UpSince == nil {
			t.Errorf("%s: up_since is nil", a.Interface)
		}
	}
	// The capture holds two samples 30 s apart: the second says the same thing.
	if n := sk.count(OSPFUpdate); n != xrOSPFNeighborCount {
		t.Errorf("events = %d, want %d: one per adjacency, none for the repeated sample", n, xrOSPFNeighborCount)
	}
	for _, e := range sk.events {
		if e.Change != "" {
			t.Errorf("event change = %q, want none: an uptime is not a transition", e.Change)
		}
	}
}

func TestStore_ospf_iosxrUpSinceFollowsAReestablishedAdjacency(t *testing.T) {
	st, _ := newOSPFStore()
	applyXR(t, st, "ospf-onchange.json", 1)
	st.Apply(xrUptime(t0, 3600, 2))
	if a := xrAdjacency(t, st); a.UpSince == nil || !a.UpSince.Equal(t0.Add(-time.Hour)) {
		t.Fatalf("up_since = %v, want %v", a.UpSince, t0.Add(-time.Hour))
	}
	// XR re-sends last-established-time when the adjacency re-forms: the old
	// uptime no longer holds, and the next sample brings the new one.
	applyXR(t, st, "ospf-onchange.json", 3)
	if a := xrAdjacency(t, st); a.UpSince != nil {
		t.Fatalf("up_since = %v after the adjacency re-formed, want nil until the next sample", a.UpSince)
	}
	st.Apply(xrUptime(t0.Add(time.Minute), 20, 4))
	if a := xrAdjacency(t, st); a.UpSince == nil || !a.UpSince.Equal(t0.Add(40*time.Second)) {
		t.Fatalf("up_since = %v, want %v", a.UpSince, t0.Add(40*time.Second))
	}
}

func TestStore_ospf_iosxrUnusableUptimeClearsUpSince(t *testing.T) {
	deleted := xrUptime(t0, 0, 3)
	deleted[0].Delete = true
	for name, obs := range map[string][]semantic.Observation{
		"zero": xrUptime(t0, 0, 3), "deleted": deleted,
		"longer than the clock has run": xrUptime(t0, 3<<62, 3), "no device timestamp": xrUptime(time.Unix(0, 0), 60, 3),
	} {
		st, sk := newOSPFStore()
		applyXR(t, st, "ospf-onchange.json", 1)
		st.Apply(xrUptime(t0, 3600, 2))
		st.Apply(obs)
		if a := xrAdjacency(t, st); a.UpSince != nil {
			t.Errorf("%s: up_since = %v, want nil", name, a.UpSince)
		}
		sk.reset()
		st.Apply(obs)
		if n := sk.count(OSPFUpdate); n != 0 {
			t.Errorf("%s: repeating it sent %d events, want 0", name, n)
		}
	}
}

func TestStore_ospf_iosxrUptimeDoesNotKeepAVanishedAdjacency(t *testing.T) {
	st, sk := newOSPFStore()
	st.SetStream("xr1", semantic.DomainOSPF, gnmi.StreamConnected, nil, at(0))
	applyXR(t, st, "ospf-onchange.json", 1)
	st.SetStream("xr1", semantic.DomainOSPF, gnmi.StreamSynced, nil, at(2))
	st.SetStream("xr1", semantic.DomainOSPF, gnmi.StreamDisconnected, nil, at(3))
	st.SetStream("xr1", semantic.DomainOSPF, gnmi.StreamConnected, nil, at(4))
	// Only the native sample arrives in the new sync: OpenConfig decides what exists.
	st.Apply(xrUptime(t0, 3600, 5))
	st.SetStream("xr1", semantic.DomainOSPF, gnmi.StreamSynced, nil, at(6))
	gone := xrAdjacency(t, st)
	if gone.State != string(Removed) {
		t.Fatalf("state = %s, want REMOVED", gone.State)
	}
	sk.reset()
	st.Apply(xrUptime(t0, 60, 7))
	if a := xrAdjacency(t, st); sk.count(OSPFUpdate) != 0 || !a.UpSince.Equal(*gone.UpSince) || !a.LastUpdate.Equal(gone.LastUpdate) {
		t.Errorf("a late sample changed a removed adjacency: %+v, %d events", a, sk.count(OSPFUpdate))
	}
}

func TestStore_ospf_iosxrUptimeReachesOnlyItsOwnNeighbor(t *testing.T) {
	st, _ := newOSPFStore()
	adj := func(ni, rid string) semantic.Observation {
		return semantic.Observation{
			Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: rid,
			Extra: &semantic.Scope{NetworkInstance: ni, Area: "10"}, Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: at(1),
		}
	}
	st.Apply([]semantic.Observation{adj("DEFAULT", "192.0.2.106"), adj("DEFAULT", "192.0.2.109"), adj("VRF_A", "192.0.2.106")})
	st.Apply(xrUptime(t0, 3600, 2))
	adjs, _ := st.OSPFAdjacencies("xr1")
	if len(adjs) != 3 {
		t.Fatalf("adjacencies = %d, want 3", len(adjs))
	}
	for _, a := range adjs {
		if want := a.NetworkInstance == "" && a.NeighborRouterID == "192.0.2.106"; (a.UpSince != nil) != want {
			t.Errorf("%q %s: up_since = %v, want set = %v", a.NetworkInstance, a.NeighborRouterID, a.UpSince, want)
		}
	}
}

func TestStore_ospfRevival_resetsOptionalFieldsOncePreservingPreStateLeaves(t *testing.T) {
	st, _ := newOSPFStore()
	obs := func(f semantic.Field, s string, u uint64, sec float64) semantic.Observation {
		return semantic.Observation{
			Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "198.18.0.106",
			Extra: &semantic.Scope{NetworkInstance: "DEFAULT", Area: "10"},
			Field: f, Str: s, Uint: u, RecvTS: at(sec),
		}
	}
	st.Apply([]semantic.Observation{
		obs(semantic.OSPFAdjState, "FULL", 0, 1),
		obs(semantic.OSPFRemoteAddress, "10.0.0.2", 0, 1),
		obs(semantic.OSPFDesignatedRouter, "10.0.0.1", 0, 1),
		obs(semantic.OSPFBackupDesignatedRouter, "10.0.0.2", 0, 1),
		obs(semantic.OSPFPriority, "", 1, 1),
		obs(semantic.OSPFStateChanges, "", 5, 1),
		obs(semantic.OSPFDeadTime, "", 40, 1),
		obs(semantic.OSPFRetransmissionQueueLength, "", 2, 1),
		obs(semantic.OSPFLastEstablished, "", uint64(at(1).Unix()), 1),
	})
	// Removed.
	st.Apply([]semantic.Observation{{
		Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "198.18.0.106",
		Extra: &semantic.Scope{NetworkInstance: "DEFAULT", Area: "10"}, Delete: true, RecvTS: at(2),
	}})
	// Revives: pre-state RemoteAddress arrives before OSPFAdjState.
	st.Apply([]semantic.Observation{
		obs(semantic.OSPFRemoteAddress, "10.0.0.99", 0, 5),
	})
	st.Apply([]semantic.Observation{
		obs(semantic.OSPFAdjState, "FULL", 0, 6),
	})

	adjs, _ := st.OSPFAdjacencies("xr1")
	if len(adjs) != 1 || adjs[0].State != "FULL" {
		t.Fatalf("adjacencies = %+v, want 1 FULL", adjs)
	}
	a := adjs[0]
	if a.RemoteAddress != "10.0.0.99" {
		t.Fatalf("pre-state RemoteAddress lost on revival: %+v", a)
	}
	if a.DesignatedRouter != "" || a.BackupDesignatedRouter != "" ||
		a.Priority != nil || a.StateChanges != nil || a.DeadTime != nil ||
		a.RetransmissionQueueLength != nil || a.UpSince != nil {
		t.Fatalf("revived OSPF adjacency leaked stale optional fields: %+v", a)
	}
}
