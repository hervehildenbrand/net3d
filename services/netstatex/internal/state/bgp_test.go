package state

import (
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func newBGPStore() *Store {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{
		Name:     "xr1",
		Platform: "juniper-junos",
		Domains:  []semantic.Domain{semantic.DomainInterface, semantic.DomainBGP},
	})
	return st
}

func TestStore_bgpNeighborsPeerGroupsAndNIInterfaces(t *testing.T) {
	st := newBGPStore()
	t0 := time.Date(2026, 11, 29, 17, 0, 0, 0, time.UTC)
	st.SetStream("xr1", semantic.DomainBGP, gnmi.StreamConnected, nil, t0)

	obs := []semantic.Observation{
		// Neighbor in INET
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPPeerAS, Uint: 51706, RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPLocalAS, Uint: 64496, RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPPeerType, Str: "EXTERNAL", RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPPeerGroup, Str: "IPV4-FRANCE-IX", RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPDescription, Str: "PEERING: AS51706 - FRANCE-IX", RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPLastEstablished, Uint: uint64(t0.Add(-time.Hour).UnixNano()), RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPEstablishedTransitions, Uint: 2, RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPPrefixesReceived, Uint: 0, RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "203.0.113.250", Field: semantic.BGPPrefixesSent, Uint: 120, RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET", AFI: "IPV4_UNICAST"}},
		// Peer-group in INET
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.BGPGroupPeerType, Str: "EXTERNAL", RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET", PeerGroup: "IPV4-FRANCE-IX"}},
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.BGPGroupPrefixesReceived, Uint: 410483, RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET", PeerGroup: "IPV4-FRANCE-IX", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.BGPGroupPrefixesInstalled, Uint: 90515, RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET", PeerGroup: "IPV4-FRANCE-IX", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.BGPGroupPrefixesSent, Uint: 120, RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "INET", PeerGroup: "IPV4-FRANCE-IX", AFI: "IPV4_UNICAST"}},
		// Scrub peer-group + NI interface binding
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.BGPGroupPeerType, Str: "EXTERNAL", RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "VRF_SCRUB", PeerGroup: "IPV4-SCRUB-AS64400"}},
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.BGPGroupPeerAS, Uint: 64400, RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "VRF_SCRUB", PeerGroup: "IPV4-SCRUB-AS64400"}},
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.NIInterface, Str: "xe-0/1/2", RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "VRF_SCRUB", Key: "xe-0/1/2.100"}},
		{Domain: semantic.DomainBGP, Device: "xr1", Field: semantic.NIInterface, Str: "lo0", RecvTS: t0.Add(time.Second), Extra: &semantic.Scope{NetworkInstance: "VRF_SCRUB", Key: "lo0.2"}},
	}
	st.Apply(obs)
	st.SetStream("xr1", semantic.DomainBGP, gnmi.StreamSynced, nil, t0.Add(2*time.Second))

	ns, ok := st.BGPNeighbors("xr1")
	if !ok || len(ns) != 1 {
		t.Fatalf("BGPNeighbors = %d, ok=%v", len(ns), ok)
	}
	n := ns[0]
	if n.NetworkInstance != "INET" || n.NeighborAddress != "203.0.113.250" || n.PeerAS == nil || *n.PeerAS != 51706 || n.PeerGroup != "IPV4-FRANCE-IX" || n.SessionState != "ESTABLISHED" || n.TelemetryState != Live {
		t.Fatalf("unexpected neighbor: %+v", n)
	}
	if n.LastEstablished == nil || !n.LastEstablished.Equal(t0.Add(-time.Hour)) {
		t.Fatalf("LastEstablished = %v, want %v", n.LastEstablished, t0.Add(-time.Hour))
	}
	v4 := n.AFISAFIs["IPV4_UNICAST"]
	if v4.Sent == nil || *v4.Sent != 120 {
		t.Fatalf("neighbor sent = %+v", v4)
	}

	pgs := st.AllBGPPeerGroups()
	if len(pgs) != 2 {
		t.Fatalf("AllBGPPeerGroups = %d, want 2", len(pgs))
	}
	var scrub *BGPPeerGroup
	var ix *BGPPeerGroup
	for i := range pgs {
		if pgs[i].NetworkInstance == "VRF_SCRUB" {
			scrub = &pgs[i]
		} else {
			ix = &pgs[i]
		}
	}
	if ix == nil || ix.AFISAFIs["IPV4_UNICAST"].Received == nil || *ix.AFISAFIs["IPV4_UNICAST"].Received != 410483 {
		t.Fatalf("ix peer-group = %+v", ix)
	}
	if scrub == nil || len(scrub.Interfaces) != 2 || scrub.Interfaces[0] != "lo0" || scrub.Interfaces[1] != "xe-0/1/2" {
		t.Fatalf("scrub peer-group interfaces = %+v", scrub)
	}

	// Disconnect marks BGP stale
	st.SetStream("xr1", semantic.DomainBGP, gnmi.StreamDisconnected, nil, t0.Add(10*time.Second))
	ns = st.AllBGPNeighbors()
	if ns[0].TelemetryState != Stale {
		t.Fatalf("after disconnect TelemetryState = %q, want STALE", ns[0].TelemetryState)
	}

	// Reconnect + sync without re-sending neighbor prunes it via reconcile
	st.SetStream("xr1", semantic.DomainBGP, gnmi.StreamConnected, nil, t0.Add(20*time.Second))
	st.SetStream("xr1", semantic.DomainBGP, gnmi.StreamSynced, nil, t0.Add(21*time.Second))
	if got := len(st.AllBGPNeighbors()); got != 0 {
		t.Fatalf("reconcile left %d stale neighbors, want 0", got)
	}
	if got := len(st.AllBGPPeerGroups()); got != 0 {
		t.Fatalf("reconcile left %d stale peer-groups, want 0", got)
	}
}

func TestStore_bgpExtraHealthLeavesDeepCopyAndLeafDeletes(t *testing.T) {
	st := newBGPStore()
	t0 := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	rxTime := time.Date(2026, 12, 6, 10, 0, 0, 0, time.UTC)
	txTime := time.Date(2026, 12, 6, 11, 0, 0, 0, time.UTC)
	st.SetStream("xr1", semantic.DomainBGP, gnmi.StreamConnected, nil, t0)

	ni := &semantic.Scope{NetworkInstance: "INET"}
	afi := &semantic.Scope{NetworkInstance: "INET", AFI: "IPV4_UNICAST"}
	obs := []semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPUpdatesReceived, Uint: 120, RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPUpdatesSent, Uint: 95, RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPNotificationsReceived, Uint: 2, RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPNotificationsSent, Uint: 1, RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorCodeReceived, Str: "CEASE", RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorSubcodeReceived, Str: "PEER_DE_CONFIGURED", RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifTimeReceived, Uint: uint64(rxTime.Unix()), RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorCodeSent, Str: "HOLD_TIMER_EXPIRED", RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorSubcodeSent, Str: "0", RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifTimeSent, Uint: uint64(txTime.UnixNano()), RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPQueueInput, Uint: 4, RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPQueueOutput, Uint: 7, RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPNegotiatedHoldTime, Float: 90.0, RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPAFISActive, Bool: true, RecvTS: t0, Extra: afi},
	}
	st.Apply(obs)

	ns, ok := st.BGPNeighbors("xr1")
	if !ok || len(ns) != 1 {
		t.Fatalf("BGPNeighbors = %d, ok=%v", len(ns), ok)
	}
	n := ns[0]
	if n.UpdatesReceived == nil || *n.UpdatesReceived != 120 || n.UpdatesSent == nil || *n.UpdatesSent != 95 {
		t.Errorf("updates = %v / %v", n.UpdatesReceived, n.UpdatesSent)
	}
	if n.NotificationsReceived == nil || *n.NotificationsReceived != 2 || n.NotificationsSent == nil || *n.NotificationsSent != 1 {
		t.Errorf("notifications = %v / %v", n.NotificationsReceived, n.NotificationsSent)
	}
	if n.LastNotificationErrorCodeReceived != "CEASE" || n.LastNotificationErrorSubcodeReceived != "PEER_DE_CONFIGURED" ||
		n.LastNotificationTimeReceived == nil || !n.LastNotificationTimeReceived.Equal(rxTime) {
		t.Errorf("rx notif = %q / %q / %v", n.LastNotificationErrorCodeReceived, n.LastNotificationErrorSubcodeReceived, n.LastNotificationTimeReceived)
	}
	if n.LastNotificationErrorCodeSent != "HOLD_TIMER_EXPIRED" || n.LastNotificationErrorSubcodeSent != "0" ||
		n.LastNotificationTimeSent == nil || !n.LastNotificationTimeSent.Equal(txTime) {
		t.Errorf("tx notif = %q / %q / %v", n.LastNotificationErrorCodeSent, n.LastNotificationErrorSubcodeSent, n.LastNotificationTimeSent)
	}
	if n.QueueInput == nil || *n.QueueInput != 4 || n.QueueOutput == nil || *n.QueueOutput != 7 {
		t.Errorf("queues = %v / %v", n.QueueInput, n.QueueOutput)
	}
	if n.NegotiatedHoldTime == nil || *n.NegotiatedHoldTime != 90.0 {
		t.Errorf("negotiated hold time = %v", n.NegotiatedHoldTime)
	}
	v4 := n.AFISAFIs["IPV4_UNICAST"]
	if v4.Active == nil || !*v4.Active {
		t.Errorf("afi active = %v", v4.Active)
	}

	// Snapshot deep-copy safety on pointer fields & AFI Active pointer.
	*n.NotificationsReceived = 999
	*n.QueueInput = 999
	*n.NegotiatedHoldTime = 1
	*v4.Active = false
	again, _ := st.BGPNeighbors("xr1")
	if *again[0].NotificationsReceived != 2 || *again[0].QueueInput != 4 || *again[0].NegotiatedHoldTime != 90.0 || !*again[0].AFISAFIs["IPV4_UNICAST"].Active {
		t.Fatalf("snapshot mutation leaked into store: %+v", again[0])
	}

	// Leaf deletes clear optional pointers without dropping neighbor.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPUpdatesReceived, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPUpdatesSent, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPNotificationsReceived, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPNotificationsSent, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorCodeReceived, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorSubcodeReceived, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifTimeReceived, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorCodeSent, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifErrorSubcodeSent, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastNotifTimeSent, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPQueueInput, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPQueueOutput, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPNegotiatedHoldTime, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPAFISActive, Delete: true, RecvTS: t0.Add(time.Second), Extra: afi},
	})
	cleared, _ := st.BGPNeighbors("xr1")
	c := cleared[0]
	if c.UpdatesReceived != nil || c.UpdatesSent != nil ||
		c.NotificationsReceived != nil || c.NotificationsSent != nil ||
		c.LastNotificationErrorCodeReceived != "" || c.LastNotificationErrorSubcodeReceived != "" || c.LastNotificationTimeReceived != nil ||
		c.LastNotificationErrorCodeSent != "" || c.LastNotificationErrorSubcodeSent != "" || c.LastNotificationTimeSent != nil ||
		c.QueueInput != nil || c.QueueOutput != nil || c.NegotiatedHoldTime != nil ||
		c.AFISAFIs["IPV4_UNICAST"].Active != nil {
		t.Fatalf("leaf deletes left stale fields: %+v", c)
	}
}

func TestBGPStore_EOSMultiVRFAndEVPN(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{
		Name:     "eos1",
		Platform: "arista-eos",
		Domains:  []semantic.Domain{semantic.DomainInterface, semantic.DomainBGP},
	})
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	st.SetStream("eos1", semantic.DomainBGP, gnmi.StreamConnected, nil, t0)

	for _, resp := range loadFixture(t, "eos-4.34.0F", "bgp.json") {
		r := semantic.Normalize("eos1", resp, t0.Add(time.Second))
		if r.DecodeErrors != 0 {
			t.Fatalf("decode errors = %d", r.DecodeErrors)
		}
		st.Apply(r.Observations)
	}
	st.SetStream("eos1", semantic.DomainBGP, gnmi.StreamSynced, nil, t0.Add(2*time.Second))

	ns, ok := st.BGPNeighbors("eos1")
	if !ok || len(ns) != 3 {
		t.Fatalf("BGPNeighbors = %d, ok=%v (%+v)", len(ns), ok, ns)
	}

	byKey := map[string]BGPNeighbor{}
	for _, n := range ns {
		byKey[n.NetworkInstance+"|"+n.NeighborAddress] = n
	}

	for _, key := range []string{"default|192.0.2.10", "default|192.0.2.11"} {
		n, exists := byKey[key]
		if !exists {
			t.Fatalf("missing neighbor %s", key)
		}
		if n.SessionState != "ESTABLISHED" || n.TelemetryState != Live {
			t.Errorf("%s: session_state=%q telemetry=%q", key, n.SessionState, n.TelemetryState)
		}
		if n.PeerGroup != "PG_FABRIC_1" || n.PeerAS == nil || *n.PeerAS != 65001 {
			t.Errorf("%s: peer_group=%q peer_as=%v", key, n.PeerGroup, n.PeerAS)
		}
		if n.LastEstablished == nil || n.LastEstablished.Year() != 2026 {
			t.Errorf("%s: LastEstablished = %v, want year 2026", key, n.LastEstablished)
		}
		if n.LastNotificationErrorCodeSent != "HOLD_TIMER_EXPIRED" || n.LastNotificationErrorSubcodeSent != "UNSPECIFIC" ||
			n.LastNotificationTimeSent == nil || n.LastNotificationTimeSent.Year() != 2026 {
			t.Errorf("%s: sent notif = %q/%q @ %v", key, n.LastNotificationErrorCodeSent, n.LastNotificationErrorSubcodeSent, n.LastNotificationTimeSent)
		}
		evpn, ok := n.AFISAFIs["L2VPN_EVPN"]
		if !ok || evpn.Active == nil || !*evpn.Active {
			t.Fatalf("%s: L2VPN_EVPN active = %v, want true", key, evpn.Active)
		}
		if evpn.Received == nil || *evpn.Received != 12000 ||
			evpn.Installed == nil || *evpn.Installed != 12000 ||
			evpn.Sent == nil || *evpn.Sent != 713 {
			t.Errorf("%s: L2VPN_EVPN prefixes = %+v", key, evpn)
		}
	}

	tenant, exists := byKey["VRF_TENANT_1|198.51.100.50"]
	if !exists {
		t.Fatalf("missing VRF_TENANT_1 neighbor 198.51.100.50")
	}
	if tenant.SessionState != "ESTABLISHED" || tenant.PeerGroup != "PG_TENANT_1" || tenant.PeerAS == nil || *tenant.PeerAS != 65200 {
		t.Errorf("tenant neighbor = %+v", tenant)
	}
	if tenant.LastEstablished == nil || tenant.LastEstablished.Year() != 2026 {
		t.Errorf("tenant LastEstablished = %v, want year 2026", tenant.LastEstablished)
	}
	v4 := tenant.AFISAFIs["IPV4_UNICAST"]
	if v4.Active == nil || !*v4.Active || v4.Received == nil || *v4.Received != 42 || v4.Installed == nil || *v4.Installed != 42 || v4.Sent == nil || *v4.Sent != 15 {
		t.Errorf("tenant IPV4_UNICAST = %+v", v4)
	}
	if evpn := tenant.AFISAFIs["L2VPN_EVPN"]; evpn.Active == nil || *evpn.Active {
		t.Errorf("tenant L2VPN_EVPN active = %v, want false", evpn.Active)
	}

	pgs, ok := st.BGPPeerGroups("eos1")
	if !ok || len(pgs) != 1 {
		t.Fatalf("BGPPeerGroups = %d, ok=%v (%+v)", len(pgs), ok, pgs)
	}
	if pgs[0].NetworkInstance != "default" || pgs[0].PeerGroup != "PG_FABRIC_1" || pgs[0].PeerAS == nil || *pgs[0].PeerAS != 65001 {
		t.Fatalf("peer-group = %+v", pgs[0])
	}
	// Snapshot deep-copy safety on BGPPeerGroup.PeerAS.
	*pgs[0].PeerAS = 99999
	pgsAgain, _ := st.BGPPeerGroups("eos1")
	if *pgsAgain[0].PeerAS != 65001 {
		t.Fatalf("BGPPeerGroup.PeerAS mutation leaked into store: got %d, want 65001", *pgsAgain[0].PeerAS)
	}

	// Verify VRF non-collision for identical neighbor IP across default and VRF_TENANT_1 under concurrent reads.
	done := make(chan struct{})
	go func() {
		defer close(done)
		for range 50 {
			_, _ = st.BGPNeighbors("eos1")
			_, _ = st.BGPPeerGroups("eos1")
		}
	}()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "eos1", NeighborKey: "198.51.100.50", Field: semantic.BGPSessionState, Str: "ACTIVE", RecvTS: t0.Add(3 * time.Second), Extra: &semantic.Scope{NetworkInstance: "default"}},
		{Domain: semantic.DomainBGP, Device: "eos1", NeighborKey: "198.51.100.50", Field: semantic.BGPPeerAS, Uint: 65999, RecvTS: t0.Add(3 * time.Second), Extra: &semantic.Scope{NetworkInstance: "default"}},
	})
	<-done

	nsAfter, _ := st.BGPNeighbors("eos1")
	if len(nsAfter) != 4 {
		t.Fatalf("after adding same IP in default VRF: len=%d, want 4", len(nsAfter))
	}
	for _, n := range nsAfter {
		if n.NetworkInstance == "VRF_TENANT_1" && n.NeighborAddress == "198.51.100.50" {
			if n.SessionState != "ESTABLISHED" || *n.PeerAS != 65200 {
				t.Fatalf("VRF_TENANT_1 neighbor clobbered by default VRF update: %+v", n)
			}
		}
	}
}

func TestBGPStore_lastEstablishedSecondsAndNanoseconds(t *testing.T) {
	st := newBGPStore()
	t0 := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	ni := &semantic.Scope{NetworkInstance: "default"}

	const eosNS = uint64(1794348067792643308)
	const junosSec = uint64(1794348067)

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastEstablished, Uint: eosNS, RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.11", Field: semantic.BGPLastEstablished, Uint: junosSec, RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.12", Field: semantic.BGPLastEstablished, Uint: 3600, RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.13", Field: semantic.BGPLastEstablished, Uint: 0, RecvTS: t0, Extra: ni},
	})

	ns, ok := st.BGPNeighbors("xr1")
	if !ok || len(ns) != 4 {
		t.Fatalf("BGPNeighbors = %d, ok=%v", len(ns), ok)
	}
	byAddr := map[string]BGPNeighbor{}
	for _, n := range ns {
		byAddr[n.NeighborAddress] = n
	}

	wantNS := time.Unix(0, int64(eosNS)).UTC()
	if got := byAddr["192.0.2.10"].LastEstablished; got == nil || !got.Equal(wantNS) {
		t.Errorf("EOS ns LastEstablished = %v, want %v", got, wantNS)
	}
	wantSec := time.Unix(int64(junosSec), 0).UTC()
	if got := byAddr["192.0.2.11"].LastEstablished; got == nil || !got.Equal(wantSec) {
		t.Errorf("epoch sec LastEstablished = %v, want %v", got, wantSec)
	}
	if got := byAddr["192.0.2.12"].LastEstablished; got != nil {
		t.Errorf("relative uptime LastEstablished = %v, want nil", got)
	}
	if got := byAddr["192.0.2.13"].LastEstablished; got != nil {
		t.Errorf("zero LastEstablished = %v, want nil", got)
	}

	// Delete clears LastEstablished to nil.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.10", Field: semantic.BGPLastEstablished, Delete: true, RecvTS: t0.Add(time.Second), Extra: ni},
	})
	ns, _ = st.BGPNeighbors("xr1")
	for _, n := range ns {
		if n.NeighborAddress == "192.0.2.10" && n.LastEstablished != nil {
			t.Errorf("deleted LastEstablished = %v, want nil", n.LastEstablished)
		}
	}
}

func TestBGPStore_afiSafiRemoval_reconcileAndLeafDeletes(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "r1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainBGP}})
	st.SetStream("r1", semantic.DomainBGP, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(1), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Uint: 10, RecvTS: at(1), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Uint: 5, RecvTS: at(1), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV6_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPeerType, Str: "EXTERNAL", RecvTS: at(1), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1"}},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 10, RecvTS: at(1), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 5, RecvTS: at(1), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1", AFI: "IPV6_UNICAST"}},
	})
	st.SetStream("r1", semantic.DomainBGP, gnmi.StreamSynced, nil, at(2))

	// Reconnect: only IPV4_UNICAST is re-sent; IPV6_UNICAST must be pruned on Reconcile.
	st.SetStream("r1", semantic.DomainBGP, gnmi.StreamDisconnected, nil, at(5))
	st.SetStream("r1", semantic.DomainBGP, gnmi.StreamConnected, nil, at(10))
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(11), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Uint: 12, RecvTS: at(11), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPeerType, Str: "EXTERNAL", RecvTS: at(11), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1"}},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 12, RecvTS: at(11), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1", AFI: "IPV4_UNICAST"}},
	})
	st.SetStream("r1", semantic.DomainBGP, gnmi.StreamSynced, nil, at(12))

	ns, _ := st.BGPNeighbors("r1")
	if _, stale := ns[0].AFISAFIs["IPV6_UNICAST"]; stale {
		t.Fatalf("neighbor IPV6_UNICAST survived Reconcile: %+v", ns[0].AFISAFIs)
	}
	pgs, _ := st.BGPPeerGroups("r1")
	if _, stale := pgs[0].AFISAFIs["IPV6_UNICAST"]; stale {
		t.Fatalf("peer-group IPV6_UNICAST survived Reconcile: %+v", pgs[0].AFISAFIs)
	}

	// Leaf delete leaving empty AFI must prune the AFI map entry.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Delete: true, RecvTS: at(13), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Delete: true, RecvTS: at(13), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1", AFI: "IPV4_UNICAST"}},
	})
	ns, _ = st.BGPNeighbors("r1")
	if len(ns[0].AFISAFIs) != 0 {
		t.Fatalf("neighbor empty AFI not pruned after leaf delete: %+v", ns[0].AFISAFIs)
	}
	pgs, _ = st.BGPPeerGroups("r1")
	if len(pgs[0].AFISAFIs) != 0 {
		t.Fatalf("peer-group empty AFI not pruned after leaf delete: %+v", pgs[0].AFISAFIs)
	}

	// Keyed AFI-SAFI entity delete removes AFI directly even when multiple fields are populated.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Uint: 20, RecvTS: at(14), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "L2VPN_EVPN"}},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPAFISActive, Bool: true, RecvTS: at(14), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "L2VPN_EVPN"}},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 20, RecvTS: at(14), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1", AFI: "L2VPN_EVPN"}},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPAFISEntity, Delete: true, RecvTS: at(15), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "L2VPN_EVPN"}},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPAFISEntity, Delete: true, RecvTS: at(15), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1", AFI: "L2VPN_EVPN"}},
	})
	ns, _ = st.BGPNeighbors("r1")
	if len(ns[0].AFISAFIs) != 0 {
		t.Fatalf("neighbor AFI survived BGPAFISEntity delete: %+v", ns[0].AFISAFIs)
	}
	pgs, _ = st.BGPPeerGroups("r1")
	if len(pgs[0].AFISAFIs) != 0 {
		t.Fatalf("peer-group AFI survived BGPAFISEntity delete: %+v", pgs[0].AFISAFIs)
	}
}

func TestBGPStore_peerGroupsRawSkipsInterfacesAndGroupsNIOnce(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{Name: "r1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainBGP}})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.NIInterface, Str: "et-0/0/2", RecvTS: at(1), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", Key: "et-0/0/2.0"}},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.NIInterface, Str: "et-0/0/1", RecvTS: at(1), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", Key: "et-0/0/1.0"}},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 42, RecvTS: at(1), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 7, RecvTS: at(1), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG2", AFI: "IPV4_UNICAST"}},
	})
	full, _ := st.BGPPeerGroups("r1")
	if len(full) != 2 || len(full[0].Interfaces) != 2 || full[0].Interfaces[0] != "et-0/0/1" || full[1].Interfaces[1] != "et-0/0/2" {
		t.Fatalf("BGPPeerGroups = %+v, want 2 groups each with [et-0/0/1 et-0/0/2]", full)
	}
	raw, _ := st.BGPPeerGroupsRaw("r1")
	if len(raw) != 2 || len(raw[0].Interfaces) != 0 || raw[0].AFISAFIs["IPV4_UNICAST"].Received == nil || *raw[0].AFISAFIs["IPV4_UNICAST"].Received != 42 {
		t.Fatalf("BGPPeerGroupsRaw = %+v, want nil Interfaces and Received=42", raw)
	}
}

func TestBGPStore_sampleAging_expiresVanishedEntitiesWhenConnectedAndSynced(t *testing.T) {
	t.Run("sampled_connected_and_synced_expires_after_3x_interval", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name: "r1", Platform: "juniper-junos",
			Domains:     []semantic.Domain{semantic.DomainBGP},
			BGPInterval: 30 * time.Second,
		})
		st.SetStream("r1", semantic.DomainBGP, gnmi.StreamConnected, nil, at(0))
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Uint: 10, RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV4_UNICAST"}},
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Uint: 5, RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV6_UNICAST"}},
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.2", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
			{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 10, RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1", AFI: "IPV4_UNICAST"}},
			{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 10, RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG2", AFI: "IPV4_UNICAST"}},
			{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.NIInterface, Str: "et-0/0/1", RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", Key: "et-0/0/1.0"}},
			{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.NIInterface, Str: "et-0/0/2", RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", Key: "et-0/0/2.0"}},
		})
		st.SetStream("r1", semantic.DomainBGP, gnmi.StreamSynced, nil, at(1))

		// Refresh 192.0.2.1 (IPV4 only), PG1, and et-0/0/1 at t=90s (exact 3*30s boundary):
		// nothing expired yet because dom.lastRecv - 0 == 90s <= 90s.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(90), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Uint: 11, RecvTS: at(90), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV4_UNICAST"}},
			{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 11, RecvTS: at(90), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1", AFI: "IPV4_UNICAST"}},
			{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.NIInterface, Str: "et-0/0/1", RecvTS: at(90), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", Key: "et-0/0/1.0"}},
		})
		st.Tick(at(90))
		if ns, _ := st.BGPNeighbors("r1"); len(ns) != 2 {
			t.Fatalf("at 90s: neighbors = %d, want 2", len(ns))
		}

		// Next healthy poll at t=91s advances dom.lastRecv past 3 * 30s:
		// vanished neighbor 192.0.2.2, vanished AFI IPV6_UNICAST, and vanished PG2 expire.
		// niIface uses max(30s, 60s)=60s -> 180s threshold, so et-0/0/2 stays until > 180s.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(91), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		})
		// Within the 15s BGP tick cadence after at(90), at(91) is skipped; aging fires at at(105).
		st.Tick(at(91))
		if ns, _ := st.BGPNeighbors("r1"); len(ns) != 2 {
			t.Fatalf("at 91s (before next BGP tick): neighbors = %d, want 2", len(ns))
		}
		st.Tick(at(105))
		ns, _ := st.BGPNeighbors("r1")
		if len(ns) != 1 || ns[0].NeighborAddress != "192.0.2.1" {
			t.Fatalf("at 91s: neighbors = %+v, want only 192.0.2.1", ns)
		}
		if _, hasV6 := ns[0].AFISAFIs["IPV6_UNICAST"]; hasV6 {
			t.Fatalf("at 91s: vanished IPV6_UNICAST survived aging: %+v", ns[0].AFISAFIs)
		}
		pgs, _ := st.BGPPeerGroups("r1")
		if len(pgs) != 1 || pgs[0].PeerGroup != "PG1" || len(pgs[0].Interfaces) != 2 {
			t.Fatalf("at 91s: peer-groups = %+v, want PG1 with 2 interfaces", pgs)
		}

		// Keep PG1 and et-0/0/1 alive at 181s; et-0/0/2 (> 180s behind dom.lastRecv) expires.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 12, RecvTS: at(181), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1", AFI: "IPV4_UNICAST"}},
			{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.NIInterface, Str: "et-0/0/1", RecvTS: at(181), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", Key: "et-0/0/1.0"}},
		})
		st.Tick(at(181))
		pgs, _ = st.BGPPeerGroups("r1")
		if len(pgs) != 1 || len(pgs[0].Interfaces) != 1 || pgs[0].Interfaces[0] != "et-0/0/1" {
			t.Fatalf("at 181s: peer-groups = %+v, want PG1 with only et-0/0/1", pgs)
		}
	})

	t.Run("silent_stream_stall_preserves_entities_while_live", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name: "r1", Platform: "juniper-junos",
			Domains:     []semantic.Domain{semantic.DomainBGP},
			BGPInterval: 30 * time.Second,
		})
		st.SetStream("r1", semantic.DomainBGP, gnmi.StreamConnected, nil, at(0))
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
			{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 10, RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "PG1", AFI: "IPV4_UNICAST"}},
		})
		st.SetStream("r1", semantic.DomainBGP, gnmi.StreamSynced, nil, at(1))

		// Stream stays connected & LIVE with zero responses for 10 minutes (silent sensor hang):
		// must NOT wipe last-known BGP entities.
		st.Tick(at(600))
		if ns, _ := st.BGPNeighbors("r1"); len(ns) != 1 {
			t.Fatalf("silent stream stall wiped BGP neighbors: %+v", ns)
		}
		if pgs, _ := st.BGPPeerGroups("r1"); len(pgs) != 1 {
			t.Fatalf("silent stream stall wiped BGP peer-groups: %+v", pgs)
		}
	})

	t.Run("no_aging_when_onchange_disconnected_or_unsynced", func(t *testing.T) {
		for _, tc := range []struct {
			name       string
			interval   time.Duration
			sync       bool
			disconnect bool
		}{
			{"onchange_zero_interval", 0, true, false},
			{"not_synced_yet", 30 * time.Second, false, false},
			{"disconnected_stale", 30 * time.Second, true, true},
		} {
			t.Run(tc.name, func(t *testing.T) {
				st := New(Options{StaleAfter: 5 * time.Second}, nil)
				st.AddDevice(Device{
					Name: "r1", Platform: "juniper-junos",
					Domains:     []semantic.Domain{semantic.DomainBGP},
					BGPInterval: tc.interval,
				})
				st.SetStream("r1", semantic.DomainBGP, gnmi.StreamConnected, nil, at(0))
				st.Apply([]semantic.Observation{
					{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
				})
				if tc.sync {
					st.SetStream("r1", semantic.DomainBGP, gnmi.StreamSynced, nil, at(1))
				}
				if tc.disconnect {
					st.SetStream("r1", semantic.DomainBGP, gnmi.StreamDisconnected, nil, at(2))
				}
				st.Tick(at(600))
				if ns, _ := st.BGPNeighbors("r1"); len(ns) != 1 {
					t.Fatalf("%s: neighbor unexpectedly aged out: %+v", tc.name, ns)
				}
			})
		}
	})
}

func TestStore_Tick_RespectsPerDomainTickInterval(t *testing.T) {
	t.Run("bgp_skips_redundant_scans_and_ages_on_schedule", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name: "r1", Platform: "juniper-junos",
			Domains:     []semantic.Domain{semantic.DomainBGP},
			BGPInterval: 30 * time.Second, // TickInterval = max(15s, 15s) = 15s
		})
		st.SetStream("r1", semantic.DomainBGP, gnmi.StreamConnected, nil, at(0))
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.2", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(0), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.3", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(1), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		})
		st.SetStream("r1", semantic.DomainBGP, gnmi.StreamSynced, nil, at(1))

		// First tick establishes lastTick[BGP] = at(0).
		st.Tick(at(0))

		// Advance keepalive peer and dom.lastRecv to 91s: 192.0.2.2 (LastUpdate=0s)
		// is now past ttl=90s, while 192.0.2.3 (LastUpdate=1s) is still at the boundary.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(91), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		})

		// Ticks 1s..14s must skip bgpStore.Tick because interval (15s) has not elapsed.
		for s := 1; s <= 14; s++ {
			st.Tick(at(float64(s)))
			if ns, _ := st.BGPNeighbors("r1"); len(ns) != 3 {
				t.Fatalf("at tick %ds: neighbors = %d, want 3 (bgpStore.Tick should be skipped)", s, len(ns))
			}
		}

		// Tick 15s runs bgpStore.Tick and ages out 192.0.2.2 promptly.
		st.Tick(at(15))
		if ns, _ := st.BGPNeighbors("r1"); len(ns) != 2 {
			t.Fatalf("at tick 15s: neighbors = %d, want 2 (192.0.2.2 expired)", len(ns))
		}

		// Make 192.0.2.3 eligible to expire; ticks 16s..29s must skip until 30s.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: at(92), Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		})
		for s := 16; s <= 29; s++ {
			st.Tick(at(float64(s)))
			if ns, _ := st.BGPNeighbors("r1"); len(ns) != 2 {
				t.Fatalf("at tick %ds: neighbors = %d, want 2 (bgpStore.Tick should be skipped)", s, len(ns))
			}
		}
		st.Tick(at(30))
		if ns, _ := st.BGPNeighbors("r1"); len(ns) != 1 || ns[0].NeighborAddress != "192.0.2.1" {
			t.Fatalf("at tick 30s: neighbors = %+v, want only 192.0.2.1", ns)
		}
	})

	t.Run("ntp_skips_redundant_scans_and_ages_on_schedule", func(t *testing.T) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name: "r1", Platform: "arista-eos",
			Domains:     []semantic.Domain{semantic.DomainNTP},
			NTPInterval: 60 * time.Second, // TickInterval = max(30s, 30s) = 30s
		})
		st.SetStream("r1", semantic.DomainNTP, gnmi.StreamConnected, nil, at(0))
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(0)},
			{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.2", Field: semantic.NTPStratum, Uint: 3, RecvTS: at(0)},
		})
		st.SetStream("r1", semantic.DomainNTP, gnmi.StreamSynced, nil, at(1))
		st.Tick(at(0))

		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainNTP, Device: "r1", NeighborKey: "10.0.0.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: at(181)},
		})
		for s := 1; s <= 29; s++ {
			st.Tick(at(float64(s)))
			if got, _ := st.NTP("r1"); len(got.Servers) != 2 {
				t.Fatalf("at tick %ds: servers = %d, want 2 (ntpStore.Tick should be skipped)", s, len(got.Servers))
			}
		}
		st.Tick(at(30))
		if got, _ := st.NTP("r1"); len(got.Servers) != 1 || got.Servers[0].Address != "10.0.0.1" {
			t.Fatalf("at tick 30s: servers = %+v, want only 10.0.0.1", got.Servers)
		}
	})
}

func TestStore_AllBGPSummaries_skipsInactiveAFIsAndCountsSessionStates(t *testing.T) {
	st := newBGPStore()
	st.AddDevice(Device{
		Name:     "xr2",
		Platform: "juniper-junos",
		Domains:  []semantic.Domain{semantic.DomainBGP},
	})
	t0 := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	st.SetStream("xr1", semantic.DomainBGP, gnmi.StreamConnected, nil, t0)
	st.SetStream("xr2", semantic.DomainBGP, gnmi.StreamConnected, nil, t0)

	ni := &semantic.Scope{NetworkInstance: "INET"}
	v4 := &semantic.Scope{NetworkInstance: "INET", AFI: "IPV4_UNICAST"}
	evpn := &semantic.Scope{NetworkInstance: "INET", AFI: "L2VPN_EVPN"}

	st.Apply([]semantic.Observation{
		// Active AFI/SAFI counted; inactive AFI/SAFI with non-zero counters excluded.
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.1", Field: semantic.BGPAFISActive, Bool: true, RecvTS: t0, Extra: v4},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Uint: 100, RecvTS: t0, Extra: v4},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesAccepted, Uint: 90, RecvTS: t0, Extra: v4},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesInstalled, Uint: 80, RecvTS: t0, Extra: v4},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesSent, Uint: 10, RecvTS: t0, Extra: v4},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.1", Field: semantic.BGPAFISActive, Bool: false, RecvTS: t0, Extra: evpn},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Uint: 500, RecvTS: t0, Extra: evpn},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesAccepted, Uint: 400, RecvTS: t0, Extra: evpn},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesInstalled, Uint: 300, RecvTS: t0, Extra: evpn},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesSent, Uint: 50, RecvTS: t0, Extra: evpn},
		// Lowercase "established" with unset Active (nil) still counts as established and includes prefixes.
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.2", Field: semantic.BGPSessionState, Str: "established", RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.2", Field: semantic.BGPPrefixesReceived, Uint: 20, RecvTS: t0, Extra: v4},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.2", Field: semantic.BGPPrefixesAccepted, Uint: 15, RecvTS: t0, Extra: v4},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.2", Field: semantic.BGPPrefixesInstalled, Uint: 10, RecvTS: t0, Extra: v4},
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.2", Field: semantic.BGPPrefixesSent, Uint: 5, RecvTS: t0, Extra: v4},
		// Mixed-case "Established" counts as established.
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.3", Field: semantic.BGPSessionState, Str: "Established", RecvTS: t0, Extra: ni},
		// Empty SessionState counts in DownCount.
		{Domain: semantic.DomainBGP, Device: "xr1", NeighborKey: "192.0.2.4", Field: semantic.BGPPeerAS, Uint: 65004, RecvTS: t0, Extra: ni},

		// Device with only an inactive AFI/SAFI and empty SessionState keeps prefix sums nil.
		{Domain: semantic.DomainBGP, Device: "xr2", NeighborKey: "198.51.100.1", Field: semantic.BGPPeerAS, Uint: 65010, RecvTS: t0, Extra: ni},
		{Domain: semantic.DomainBGP, Device: "xr2", NeighborKey: "198.51.100.1", Field: semantic.BGPAFISActive, Bool: false, RecvTS: t0, Extra: evpn},
		{Domain: semantic.DomainBGP, Device: "xr2", NeighborKey: "198.51.100.1", Field: semantic.BGPPrefixesReceived, Uint: 77, RecvTS: t0, Extra: evpn},
		{Domain: semantic.DomainBGP, Device: "xr2", NeighborKey: "198.51.100.1", Field: semantic.BGPPrefixesAccepted, Uint: 66, RecvTS: t0, Extra: evpn},
		{Domain: semantic.DomainBGP, Device: "xr2", NeighborKey: "198.51.100.1", Field: semantic.BGPPrefixesInstalled, Uint: 55, RecvTS: t0, Extra: evpn},
		{Domain: semantic.DomainBGP, Device: "xr2", NeighborKey: "198.51.100.1", Field: semantic.BGPPrefixesSent, Uint: 44, RecvTS: t0, Extra: evpn},
	})

	sums := st.AllBGPSummaries()
	if len(sums) != 2 || sums[0].Device != "xr1" || sums[1].Device != "xr2" {
		t.Fatalf("AllBGPSummaries = %+v, want [xr1, xr2]", sums)
	}

	s1 := sums[0]
	if s1.PeerCount != 4 || s1.EstablishedCount != 3 || s1.DownCount != 1 {
		t.Errorf("xr1 counts = (peers=%d est=%d down=%d), want (4, 3, 1)", s1.PeerCount, s1.EstablishedCount, s1.DownCount)
	}
	if s1.PrefixesReceived == nil || *s1.PrefixesReceived != 120 ||
		s1.PrefixesAccepted == nil || *s1.PrefixesAccepted != 105 ||
		s1.PrefixesInstalled == nil || *s1.PrefixesInstalled != 90 ||
		s1.PrefixesSent == nil || *s1.PrefixesSent != 15 {
		t.Errorf("xr1 prefixes = (rx=%v acc=%v inst=%v sent=%v), want (120, 105, 90, 15)",
			s1.PrefixesReceived, s1.PrefixesAccepted, s1.PrefixesInstalled, s1.PrefixesSent)
	}

	s2 := sums[1]
	if s2.PeerCount != 1 || s2.EstablishedCount != 0 || s2.DownCount != 1 {
		t.Errorf("xr2 counts = (peers=%d est=%d down=%d), want (1, 0, 1)", s2.PeerCount, s2.EstablishedCount, s2.DownCount)
	}
	if s2.PrefixesReceived != nil || s2.PrefixesAccepted != nil || s2.PrefixesInstalled != nil || s2.PrefixesSent != nil {
		t.Errorf("xr2 prefixes = (rx=%v acc=%v inst=%v sent=%v), want all nil",
			s2.PrefixesReceived, s2.PrefixesAccepted, s2.PrefixesInstalled, s2.PrefixesSent)
	}
}
