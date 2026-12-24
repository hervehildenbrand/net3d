package semantic

import (
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
)

func bgpPath(elems ...*gnmipb.PathElem) *gnmipb.Path { return &gnmipb.Path{Elem: elems} }

func pe(name string, kv ...string) *gnmipb.PathElem {
	m := map[string]string{}
	for i := 0; i+1 < len(kv); i += 2 {
		m[kv[i]] = kv[i+1]
	}
	if len(m) == 0 {
		return &gnmipb.PathElem{Name: name}
	}
	return &gnmipb.PathElem{Name: name, Key: m}
}

func TestNormalize_bgpNeighborAndPeerGroupLeaves_dropsAuthPassword(t *testing.T) {
	now := time.Date(2026, 11, 29, 17, 0, 0, 0, time.UTC)
	niPrefix := bgpPath(
		pe("network-instances"),
		pe("network-instance", "name", "INET"),
		pe("protocols"),
		pe("protocol", "identifier", "openconfig-policy-types:BGP", "name", "DEFAULT"),
		pe("bgp"),
	)
	resp := &gnmipb.SubscribeResponse{
		Response: &gnmipb.SubscribeResponse_Update{
			Update: &gnmipb.Notification{
				Timestamp: now.UnixNano(),
				Prefix:    niPrefix,
				Update: []*gnmipb.Update{
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "203.0.113.250"), pe("state"), pe("peer-as")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 51706}},
					},
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "203.0.113.250"), pe("state"), pe("local-as")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 64496}},
					},
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "203.0.113.250"), pe("state"), pe("peer-type")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "openconfig-bgp-types:EXTERNAL"}},
					},
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "203.0.113.250"), pe("state"), pe("peer-group")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "IPV4-FRANCE-IX"}},
					},
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "203.0.113.250"), pe("state"), pe("description")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "PEERING: AS51706 - FRANCE-IX"}},
					},
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "203.0.113.250"), pe("state"), pe("session-state")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "ESTABLISHED"}},
					},
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "203.0.113.250"), pe("state"), pe("last-established")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 1793662809000000000}},
					},
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "203.0.113.250"), pe("state"), pe("established-transitions")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 3}},
					},
					// Must NEVER be mapped (security guardrail)
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "203.0.113.250"), pe("state"), pe("auth-password")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "super-secret-md5"}},
					},
					// Empty/null description from Junos must decode cleanly without error
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "203.0.113.251"), pe("state"), pe("description")),
						Val:  &gnmipb.TypedValue{},
					},
					// Neighbor AFI/SAFI prefixes
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "203.0.113.250"), pe("afi-safis"), pe("afi-safi", "afi-safi-name", "openconfig-bgp-types:IPV4_UNICAST"), pe("state"), pe("prefixes"), pe("sent")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 120}},
					},
					// Peer-group state + prefixes
					{
						Path: bgpPath(pe("peer-groups"), pe("peer-group", "peer-group-name", "IPV4-FRANCE-IX"), pe("state"), pe("peer-type")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "EXTERNAL"}},
					},
					{
						Path: bgpPath(pe("peer-groups"), pe("peer-group", "peer-group-name", "IPV4-FRANCE-IX"), pe("afi-safis"), pe("afi-safi", "afi-safi-name", "IPV4_UNICAST"), pe("state"), pe("prefixes"), pe("received")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 410483}},
					},
					{
						Path: bgpPath(pe("peer-groups"), pe("peer-group", "peer-group-name", "IPV4-FRANCE-IX"), pe("afi-safis"), pe("afi-safi", "afi-safi-name", "IPV4_UNICAST"), pe("state"), pe("prefixes"), pe("installed")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 90515}},
					},
					{
						Path: bgpPath(pe("peer-groups"), pe("peer-group", "peer-group-name", "IPV4-FRANCE-IX"), pe("afi-safis"), pe("afi-safi", "afi-safi-name", "IPV4_UNICAST"), pe("state"), pe("prefixes"), pe("sent")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 120}},
					},
				},
			},
		},
	}

	res := Normalize("xr1", resp, now)
	if res.DecodeErrors != 0 {
		t.Fatalf("DecodeErrors = %d, want 0", res.DecodeErrors)
	}
	if res.Unmapped != 1 {
		t.Fatalf("Unmapped = %d, want 1 (auth-password only)", res.Unmapped)
	}
	if len(res.Observations) != 14 {
		t.Fatalf("Observations = %d, want 14", len(res.Observations))
	}

	byField := map[Field]Observation{}
	for _, o := range res.Observations {
		if o.Domain != DomainBGP {
			t.Errorf("field %s: domain = %q, want bgp", o.Field, o.Domain)
		}
		if o.Scope().NetworkInstance != "INET" {
			t.Errorf("field %s: network-instance = %q, want INET", o.Field, o.Scope().NetworkInstance)
		}
		if o.Str == "super-secret-md5" {
			t.Fatalf("auth-password leaked into observation: %+v", o)
		}
		// Keep first occurrence for 203.0.113.250
		if o.NeighborKey != "203.0.113.251" {
			byField[o.Field] = o
		}
	}
	if byField[BGPPeerAS].Uint != 51706 || byField[BGPPeerAS].NeighborKey != "203.0.113.250" {
		t.Errorf("peer-as = %+v", byField[BGPPeerAS])
	}
	if byField[BGPPeerType].Str != "EXTERNAL" {
		t.Errorf("peer-type = %q, want EXTERNAL", byField[BGPPeerType].Str)
	}
	if byField[BGPPrefixesSent].Scope().AFI != "IPV4_UNICAST" || byField[BGPPrefixesSent].Uint != 120 {
		t.Errorf("neighbor sent = %+v", byField[BGPPrefixesSent])
	}
	if byField[BGPGroupPrefixesReceived].Scope().PeerGroup != "IPV4-FRANCE-IX" || byField[BGPGroupPrefixesReceived].Scope().AFI != "IPV4_UNICAST" || byField[BGPGroupPrefixesReceived].Uint != 410483 {
		t.Errorf("group received = %+v", byField[BGPGroupPrefixesReceived])
	}
}

func TestNormalize_networkInstanceInterface_mapsToDomainBGP(t *testing.T) {
	now := time.Now()
	resp := &gnmipb.SubscribeResponse{
		Response: &gnmipb.SubscribeResponse_Update{
			Update: &gnmipb.Notification{
				Timestamp: now.UnixNano(),
				Update: []*gnmipb.Update{
					{
						Path: bgpPath(pe("network-instances"), pe("network-instance", "name", "VRF_SCRUB"), pe("interfaces"), pe("interface", "id", "xe-0/1/2.100"), pe("state"), pe("interface")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "xe-0/1/2"}},
					},
				},
			},
		},
	}
	res := Normalize("xr1", resp, now)
	if res.DecodeErrors != 0 || res.Unmapped != 0 || len(res.Observations) != 1 {
		t.Fatalf("res = %+v", res)
	}
	o := res.Observations[0]
	if o.Domain != DomainBGP || o.Scope().NetworkInstance != "VRF_SCRUB" || o.Field != NIInterface || o.Scope().Key != "xe-0/1/2.100" || o.Str != "xe-0/1/2" {
		t.Errorf("obs = %+v", o)
	}
}

func TestClassifyBGP_safeExtraHealthLeaves(t *testing.T) {
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	niPrefix := bgpPath(
		pe("network-instances"),
		pe("network-instance", "name", "INET"),
		pe("protocols"),
		pe("protocol", "identifier", "openconfig-policy-types:BGP", "name", "DEFAULT"),
		pe("bgp"),
	)
	nbr := func(sub ...*gnmipb.PathElem) *gnmipb.Path {
		elems := []*gnmipb.PathElem{pe("neighbors"), pe("neighbor", "neighbor-address", "192.0.2.10")}
		return bgpPath(append(elems, sub...)...)
	}
	rxNotifTS := uint64(1733480000)
	txNotifTS := uint64(1733480100_000_000_000)
	resp := &gnmipb.SubscribeResponse{
		Response: &gnmipb.SubscribeResponse_Update{
			Update: &gnmipb.Notification{
				Timestamp: now.UnixNano(),
				Prefix:    niPrefix,
				Update: []*gnmipb.Update{
					{Path: nbr(pe("state"), pe("messages"), pe("received"), pe("UPDATE")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 120}}},
					{Path: nbr(pe("state"), pe("messages"), pe("received"), pe("NOTIFICATION")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 2}}},
					{Path: nbr(pe("state"), pe("messages"), pe("received"), pe("last-notification-error-code")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "openconfig-bgp-types:CEASE"}}},
					{Path: nbr(pe("state"), pe("messages"), pe("received"), pe("last-notification-error-subcode")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "openconfig-bgp-types:PEER_DE_CONFIGURED"}}},
					{Path: nbr(pe("state"), pe("messages"), pe("received"), pe("last-notification-time")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: rxNotifTS}}},
					{Path: nbr(pe("state"), pe("messages"), pe("sent"), pe("UPDATE")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 95}}},
					{Path: nbr(pe("state"), pe("messages"), pe("sent"), pe("NOTIFICATION")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 1}}},
					{Path: nbr(pe("state"), pe("messages"), pe("sent"), pe("last-notification-error-code")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "openconfig-bgp-types:HOLD_TIMER_EXPIRED"}}},
					{Path: nbr(pe("state"), pe("messages"), pe("sent"), pe("last-notification-error-subcode")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "0"}}},
					{Path: nbr(pe("state"), pe("messages"), pe("sent"), pe("last-notification-time")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: txNotifTS}}},
					{Path: nbr(pe("state"), pe("queues"), pe("input")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 4}}},
					{Path: nbr(pe("state"), pe("queues"), pe("output")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 7}}},
					{Path: nbr(pe("timers"), pe("state"), pe("negotiated-hold-time")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: 90.0}}},
					{Path: nbr(pe("afi-safis"), pe("afi-safi", "afi-safi-name", "openconfig-bgp-types:IPV4_UNICAST"), pe("state"), pe("active")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
				},
			},
		},
	}

	res := Normalize("r1", resp, now)
	if res.DecodeErrors != 0 || res.Unmapped != 0 {
		t.Fatalf("DecodeErrors=%d Unmapped=%d", res.DecodeErrors, res.Unmapped)
	}
	if len(res.Observations) != 14 {
		t.Fatalf("Observations = %d, want 14", len(res.Observations))
	}
	byField := map[Field]Observation{}
	for _, o := range res.Observations {
		byField[o.Field] = o
	}
	if byField[BGPUpdatesReceived].Uint != 120 || byField[BGPUpdatesSent].Uint != 95 {
		t.Errorf("updates rx/tx = %v / %v", byField[BGPUpdatesReceived].Uint, byField[BGPUpdatesSent].Uint)
	}
	if byField[BGPNotificationsReceived].Uint != 2 || byField[BGPNotificationsSent].Uint != 1 {
		t.Errorf("notifs rx/tx = %v / %v", byField[BGPNotificationsReceived].Uint, byField[BGPNotificationsSent].Uint)
	}
	if byField[BGPLastNotifErrorCodeReceived].Str != "CEASE" || byField[BGPLastNotifErrorSubcodeReceived].Str != "PEER_DE_CONFIGURED" || byField[BGPLastNotifTimeReceived].Uint != rxNotifTS {
		t.Errorf("rx last notif = code:%q sub:%q time:%d", byField[BGPLastNotifErrorCodeReceived].Str, byField[BGPLastNotifErrorSubcodeReceived].Str, byField[BGPLastNotifTimeReceived].Uint)
	}
	if byField[BGPLastNotifErrorCodeSent].Str != "HOLD_TIMER_EXPIRED" || byField[BGPLastNotifErrorSubcodeSent].Str != "0" || byField[BGPLastNotifTimeSent].Uint != txNotifTS {
		t.Errorf("tx last notif = code:%q sub:%q time:%d", byField[BGPLastNotifErrorCodeSent].Str, byField[BGPLastNotifErrorSubcodeSent].Str, byField[BGPLastNotifTimeSent].Uint)
	}
	if byField[BGPQueueInput].Uint != 4 || byField[BGPQueueOutput].Uint != 7 {
		t.Errorf("queues in/out = %v / %v", byField[BGPQueueInput].Uint, byField[BGPQueueOutput].Uint)
	}
	if byField[BGPNegotiatedHoldTime].Float != 90.0 {
		t.Errorf("negotiated-hold-time = %v, want 90.0", byField[BGPNegotiatedHoldTime].Float)
	}
	if !byField[BGPAFISActive].Bool || byField[BGPAFISActive].Scope().AFI != "IPV4_UNICAST" {
		t.Errorf("afi active = %+v", byField[BGPAFISActive])
	}

	// Verify leaf deletes map to target Field + Delete:true, and negotiated-hold-time as UintVal also decodes cleanly.
	delResp := &gnmipb.SubscribeResponse{
		Response: &gnmipb.SubscribeResponse_Update{
			Update: &gnmipb.Notification{
				Timestamp: now.UnixNano(),
				Prefix:    niPrefix,
				Update: []*gnmipb.Update{
					{Path: nbr(pe("timers"), pe("state"), pe("negotiated-hold-time")), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 30}}},
				},
				Delete: []*gnmipb.Path{
					nbr(pe("state"), pe("queues"), pe("input")),
					nbr(pe("afi-safis"), pe("afi-safi", "afi-safi-name", "IPV4_UNICAST"), pe("state"), pe("active")),
				},
			},
		},
	}
	delRes := Normalize("r1", delResp, now)
	if delRes.DecodeErrors != 0 || len(delRes.Observations) != 3 {
		t.Fatalf("delRes = %+v", delRes)
	}
	if delRes.Observations[0].Float != 30 {
		t.Errorf("uint negotiated-hold-time = %v, want 30", delRes.Observations[0].Float)
	}
	if !delRes.Observations[1].Delete || delRes.Observations[1].Field != BGPQueueInput {
		t.Errorf("queue delete = %+v", delRes.Observations[1])
	}
	if !delRes.Observations[2].Delete || delRes.Observations[2].Field != BGPAFISActive || delRes.Observations[2].Scope().AFI != "IPV4_UNICAST" {
		t.Errorf("active delete = %+v", delRes.Observations[2])
	}
}

func TestClassifyBGP_neverMapsAuthPassword(t *testing.T) {
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	niPrefix := bgpPath(
		pe("network-instances"),
		pe("network-instance", "name", "DEFAULT"),
		pe("protocols"),
		pe("protocol", "identifier", "BGP", "name", "BGP"),
		pe("bgp"),
	)
	resp := &gnmipb.SubscribeResponse{
		Response: &gnmipb.SubscribeResponse_Update{
			Update: &gnmipb.Notification{
				Timestamp: now.UnixNano(),
				Prefix:    niPrefix,
				Update: []*gnmipb.Update{
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "192.0.2.1"), pe("state"), pe("auth-password")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "top-secret-key"}},
					},
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "192.0.2.1"), pe("config"), pe("auth-password")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "top-secret-key"}},
					},
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "192.0.2.1"), pe("state"), pe("messages"), pe("received"), pe("OPEN")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 5}},
					},
					{
						Path: bgpPath(pe("rib"), pe("afi-safis"), pe("afi-safi", "afi-safi-name", "IPV4_UNICAST"), pe("loc-rib"), pe("routes"), pe("route"), pe("state"), pe("origin")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "IGP"}},
					},
				},
			},
		},
	}
	res := Normalize("r1", resp, now)
	if len(res.Observations) != 0 || res.Unmapped != 4 || res.DecodeErrors != 0 {
		t.Fatalf("auth-password/unallowlisted paths must stay unmapped: obs=%+v unmapped=%d errs=%d", res.Observations, res.Unmapped, res.DecodeErrors)
	}
}

func TestClassifyBGP_EOSFixture(t *testing.T) {
	obs, _, unmapped, decodeErrs := normalizeAll(t, "eos-4.34.0F", "eos1", "bgp.json")
	if decodeErrs != 0 {
		t.Fatalf("decodeErrs = %d, want 0", decodeErrs)
	}
	// Fixture carries 6 unmapped EOS-extra prefix leaves (best-paths, best-ecmp-paths, received-pre-policy across 2 neighbors x 3 AFIs = 18).
	if unmapped != 18 {
		t.Fatalf("unmapped = %d, want 18", unmapped)
	}

	nis := map[string]bool{}
	afis := map[string]bool{}
	evpnReceived := map[string]uint64{}
	evpnActive := map[string]bool{}
	var pgPeerAS uint64
	var niIfaces int
	for _, o := range obs {
		if o.Domain != DomainBGP {
			t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
		}
		sc := o.Scope()
		nis[sc.NetworkInstance] = true
		if sc.AFI != "" {
			afis[sc.AFI] = true
		}
		if sc.AFI == "L2VPN_EVPN" && o.Field == BGPPrefixesReceived {
			evpnReceived[sc.NetworkInstance+"|"+o.NeighborKey] = o.Uint
		}
		if sc.AFI == "L2VPN_EVPN" && o.Field == BGPAFISActive {
			evpnActive[sc.NetworkInstance+"|"+o.NeighborKey] = o.Bool
		}
		if sc.PeerGroup == "PG_FABRIC_1" && o.Field == BGPGroupPeerAS {
			pgPeerAS = o.Uint
		}
		if o.Field == NIInterface {
			niIfaces++
		}
	}

	for _, wantNI := range []string{"default", "VRF_TENANT_1", "VRF_TENANT_2", "VRF_TENANT_3", "VRF_TENANT_4", "VRF_TENANT_5"} {
		if !nis[wantNI] {
			t.Errorf("missing NetworkInstance %q in %v", wantNI, nis)
		}
	}
	for _, wantAFI := range []string{"IPV4_UNICAST", "IPV6_UNICAST", "L2VPN_EVPN"} {
		if !afis[wantAFI] {
			t.Errorf("missing AFI %q in %v", wantAFI, afis)
		}
	}
	for _, nbr := range []string{"default|192.0.2.10", "default|192.0.2.11"} {
		if !evpnActive[nbr] || evpnReceived[nbr] != 12000 {
			t.Errorf("%s L2VPN_EVPN active=%v received=%d, want true and 12000", nbr, evpnActive[nbr], evpnReceived[nbr])
		}
	}
	if evpnActive["VRF_TENANT_1|198.51.100.50"] {
		t.Errorf("VRF_TENANT_1 neighbor should have L2VPN_EVPN active=false")
	}
	if pgPeerAS != 65001 {
		t.Errorf("PG_FABRIC_1 peer-as = %d, want 65001", pgPeerAS)
	}
	if niIfaces != 5 {
		t.Errorf("niIfaces = %d, want 5", niIfaces)
	}

	// Reject auth-password under both neighbor/state and peer-group/state as well as /rib.
	niPrefix := bgpPath(
		pe("network-instances"),
		pe("network-instance", "name", "default"),
		pe("protocols"),
		pe("protocol", "identifier", "BGP", "name", "BGP"),
		pe("bgp"),
	)
	guardResp := &gnmipb.SubscribeResponse{
		Response: &gnmipb.SubscribeResponse_Update{
			Update: &gnmipb.Notification{
				Timestamp: recv.UnixNano(),
				Prefix:    niPrefix,
				Update: []*gnmipb.Update{
					{
						Path: bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "192.0.2.10"), pe("state"), pe("auth-password")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "secret-nbr"}},
					},
					{
						Path: bgpPath(pe("peer-groups"), pe("peer-group", "peer-group-name", "PG_FABRIC_1"), pe("state"), pe("auth-password")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "secret-pg"}},
					},
					{
						Path: bgpPath(pe("peer-groups"), pe("peer-group", "peer-group-name", "PG_FABRIC_1"), pe("config"), pe("auth-password")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "secret-pg-cfg"}},
					},
					{
						Path: bgpPath(pe("rib"), pe("afi-safis"), pe("afi-safi", "afi-safi-name", "L2VPN_EVPN"), pe("loc-rib"), pe("routes"), pe("route"), pe("state"), pe("origin")),
						Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "IGP"}},
					},
				},
			},
		},
	}
	guardRes := Normalize("eos1", guardResp, recv)
	if len(guardRes.Observations) != 0 || guardRes.Unmapped != 4 || guardRes.DecodeErrors != 0 {
		t.Fatalf("EOS security guard failed: obs=%+v unmapped=%d errs=%d", guardRes.Observations, guardRes.Unmapped, guardRes.DecodeErrors)
	}
}

func TestClassifyBGP_afiSafiEntityDelete(t *testing.T) {
	pfx := bgpPath(
		pe("network-instances"),
		pe("network-instance", "name", "DEFAULT"),
		pe("protocols"),
		pe("protocol", "identifier", "BGP", "name", "BGP"),
		pe("bgp"),
	)
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: recv.UnixNano(),
		Prefix:    pfx,
		Delete: []*gnmipb.Path{
			bgpPath(pe("neighbors"), pe("neighbor", "neighbor-address", "192.0.2.10"), pe("afi-safis"), pe("afi-safi", "afi-safi-name", "openconfig-bgp-types:IPV4_UNICAST")),
			bgpPath(pe("peer-groups"), pe("peer-group", "peer-group-name", "PG1"), pe("afi-safis"), pe("afi-safi", "afi-safi-name", "openconfig-bgp-types:L2VPN_EVPN")),
		},
	}}}
	r := Normalize("eos1", resp, recv)
	if r.Unmapped != 0 || len(r.Observations) != 2 {
		t.Fatalf("afi-safi deletes: obs=%+v unmapped=%d, want 2 obs 0 unmapped", r.Observations, r.Unmapped)
	}
	if !r.Observations[0].Delete || r.Observations[0].NeighborKey != "192.0.2.10" || r.Observations[0].Scope().AFI != "IPV4_UNICAST" || r.Observations[0].Field == "" {
		t.Fatalf("nbr afi-safi delete obs = %+v", r.Observations[0])
	}
	if !r.Observations[1].Delete || r.Observations[1].Scope().PeerGroup != "PG1" || r.Observations[1].Scope().AFI != "L2VPN_EVPN" || r.Observations[1].Field == "" {
		t.Fatalf("pg afi-safi delete obs = %+v", r.Observations[1])
	}
}
