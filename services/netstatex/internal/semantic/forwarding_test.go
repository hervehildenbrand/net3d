package semantic

import (
	"slices"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestDomainForwarding_registeredInDomainsAndMetrics(t *testing.T) {
	dom, ok := ValidDomain("forwarding")
	if !ok || dom != DomainForwarding {
		t.Fatalf("ValidDomain(\"forwarding\") = (%q, %v), want (%q, true)", dom, ok, DomainForwarding)
	}
	if !slices.Contains(AllDomains(), DomainForwarding) {
		t.Fatalf("AllDomains() missing DomainForwarding")
	}
	for _, want := range []struct {
		name string
		unit string
	}{
		{"forwarding.summary", "summary"},
		{"forwarding.vrf", "vrf"},
	} {
		m, ok := Lookup(want.name)
		if !ok {
			t.Fatalf("Lookup(%q) = false, want true", want.name)
		}
		if m.Domain != DomainForwarding || m.Kind != "object" || m.Unit != want.unit || m.Description == "" {
			t.Fatalf("Lookup(%q) = %+v, want domain=forwarding kind=object unit=%s", want.name, m, want.unit)
		}
	}
	expanded, err := Expand([]string{"forwarding.*"})
	if err != nil || !slices.Equal(expanded, []string{"forwarding.summary", "forwarding.vrf"}) {
		t.Fatalf("Expand(forwarding.*) = (%v, %v), want ([forwarding.summary forwarding.vrf], nil)", expanded, err)
	}
}

func TestNormalize_forwarding_openConfigAndNativeFixtures(t *testing.T) {
	// Replay all 5 hardware forwarding fixtures.
	for _, tc := range []struct {
		platform string
		device   string
		wantMin  int
	}{
		{"eos-4.34.0F", "eos-ref", 3},
		{"cisco-iosxr-25.2.2", "xr-ref", 8},
		{"juniper-junos-23.4R2-S4.11", "mx-ref", 6},
		{"juniper-junos-evo-24.4R2-S4.11", "ptx-ref", 6},
		{"juniper-junos-acx-23.4R2-S8.7", "acx-ref", 6},
	} {
		obs, _, _, errs := normalizeAll(t, tc.platform, tc.device, "forwarding.json")
		if errs != 0 {
			t.Fatalf("%s forwarding.json: DecodeErrors = %d, want 0", tc.platform, errs)
		}
		if len(obs) < tc.wantMin {
			t.Fatalf("%s forwarding.json: len(obs) = %d, want >= %d", tc.platform, len(obs), tc.wantMin)
		}
		for _, o := range obs {
			if o.Domain != DomainForwarding {
				t.Fatalf("%s forwarding.json: unexpected domain %q on %+v", tc.platform, o.Domain, o)
			}
			if o.Interface == "" {
				t.Fatalf("%s forwarding.json: empty Interface on %+v", tc.platform, o)
			}
		}
	}

	// Verify IOS-XR native FIB summary normalizes "default" -> "DEFAULT" and maps route/nexthop/anomaly counts.
	xrObs, _, _, _ := normalizeAll(t, "cisco-iosxr-25.2.2", "xr-ref", "forwarding.json")
	var seenDefaultIPv4, seenVRFAIPv4, seenNextHops, seenGroups, seenAnom bool
	for _, o := range xrObs {
		switch {
		case o.Interface == "DEFAULT" && o.Field == FwdIPv4UnicastEntries && o.Uint == 356:
			seenDefaultIPv4 = true
		case o.Interface == "VRF_A" && o.Field == FwdIPv4UnicastEntries && o.Uint == 4522:
			seenVRFAIPv4 = true
		case o.Interface == "DEFAULT" && o.Field == FwdNextHopEntries && o.Uint == 7:
			seenNextHops = true
		case o.Interface == "DEFAULT" && o.Field == FwdNextHopGroupEntries && o.Uint == 41:
			seenGroups = true
		case o.Interface == "DEFAULT" && o.Field == FwdFIBAnomalies && o.Uint == 0:
			seenAnom = true
		}
	}
	if !seenDefaultIPv4 || !seenVRFAIPv4 || !seenNextHops || !seenGroups || !seenAnom {
		t.Fatalf("XR forwarding.json: defaultIPv4=%v vrfAIPv4=%v nh=%v nhg=%v anom=%v, want all true",
			seenDefaultIPv4, seenVRFAIPv4, seenNextHops, seenGroups, seenAnom)
	}

	// Synthetic OC network-instance state, state-synced, aft-summaries, internal **iid skip, and entity delete.
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "state", "type"), Val: gnmitest.Str("openconfig-network-instance-types:DEFAULT_INSTANCE")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "state", "enabled"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "state", "route-distinguisher"), Val: gnmitest.Str("65001:1")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "state", "description"), Val: gnmitest.Str("default-vrf")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "state-synced", "state", "aft-state-synced"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "aft-summaries", "ipv4-unicast", "state", "count"), Val: gnmitest.Uint(1200)},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "aft-summaries", "ipv6-unicast", "state", "count"), Val: gnmitest.Uint(300)},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "aft-summaries", "mpls", "state", "count"), Val: gnmitest.Uint(50)},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "aft-summaries", "next-hops", "state", "count"), Val: gnmitest.Uint(40)},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "aft-summaries", "next-hop-groups", "state", "count"), Val: gnmitest.Uint(20)},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "aft-summaries", "mac-entries", "state", "count"), Val: gnmitest.Uint(15)},
			// Internal IOS-XR **iid VRF must be skipped (Unmapped).
			{Path: gnmitest.Path("network-instances", "network-instance[name=**iid]", "state", "enabled"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("network-instances", "network-instance[name=VRF_OLD]", "state"),
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 1 || len(r.Observations) != 12 {
		t.Fatalf("synthetic OC forwarding = %+v, want 12 obs, 0 errs, 1 unmapped (**iid)", r)
	}
	for _, o := range r.Observations {
		if o.Domain != DomainForwarding || o.Extra != nil {
			t.Fatalf("unexpected OC forwarding obs metadata: %+v", o)
		}
	}
}

func TestNormalize_forwarding_neverMapsFullFIBOrRIBEntries(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "ipv4-unicast", "ipv4-entry[prefix=0.0.0.0/0]", "state", "prefix"), Val: gnmitest.Str("0.0.0.0/0")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "ipv6-unicast", "ipv6-entry[prefix=::/0]", "state", "prefix"), Val: gnmitest.Str("::/0")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "mpls", "label-entry[label=16001]", "state", "label"), Val: gnmitest.Uint(16001)},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP][name=bgp]", "bgp", "rib", "afi-safis", "afi-safi[afi-safi-name=IPV4_UNICAST]", "ipv4-unicast", "loc-rib", "routes", "route[prefix=192.0.2.0/24]", "state", "prefix"), Val: gnmitest.Str("192.0.2.0/24")},
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 0 || r.Unmapped != 4 {
		t.Fatalf("full FIB/RIB paths = %+v, want 0 obs, 0 errs, 4 unmapped", r)
	}
}

func TestNormalize_forwarding_doesNotBreakISISOSPFOrBGP(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=ISIS][name=isis]", "isis", "interfaces", "interface[interface-id=et-0/0/1]", "levels", "level[level-number=2]", "adjacencies", "adjacency[system-id=0000.0000.0001]", "state", "adjacency-state"), Val: gnmitest.Str("UP")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=OSPF][name=ospf]", "ospfv2", "areas", "area[identifier=0.0.0.0]", "interfaces", "interface[id=Ethernet1]", "neighbors", "neighbor[router-id=192.0.2.1]", "state", "adjacency-state"), Val: gnmitest.Str("FULL")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP][name=bgp]", "bgp", "neighbors", "neighbor[neighbor-address=192.0.2.2]", "state", "session-state"), Val: gnmitest.Str("ESTABLISHED")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=VRF_A]", "interfaces", "interface[id=Ethernet1.10]", "state", "interface"), Val: gnmitest.Str("Ethernet1")},
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 4 {
		t.Fatalf("existing network-instances domains = %+v, want 4 obs 0 errs 0 unmapped", r)
	}
	want := []Domain{DomainISIS, DomainOSPF, DomainBGP, DomainBGP}
	for i, o := range r.Observations {
		if o.Domain != want[i] {
			t.Errorf("obs[%d] domain = %q, want %q", i, o.Domain, want[i])
		}
	}
}

func TestNormalize_forwarding_perAFIStateSynced(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "state-synced", "state", "ipv4-unicast"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "afts", "state-synced", "state", "ipv6-unicast"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: false}}},
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 2 {
		t.Fatalf("per-AFI state-synced = %+v, want 2 obs 0 errs 0 unmapped", r)
	}
	if r.Observations[0].Extra == nil || r.Observations[0].Extra.AFI != "ipv4" || !r.Observations[0].Bool {
		t.Fatalf("ipv4 obs = %+v, want AFI=ipv4 Bool=true", r.Observations[0])
	}
	if r.Observations[1].Extra == nil || r.Observations[1].Extra.AFI != "ipv6" || r.Observations[1].Bool {
		t.Fatalf("ipv6 obs = %+v, want AFI=ipv6 Bool=false", r.Observations[1])
	}
}

func TestNormalize_forwarding_eosNativeRouteSummaryAndL3Intf(t *testing.T) {
	eosPath := func(elems ...string) *gnmipb.Path {
		p := gnmitest.Path(elems...)
		p.Origin = "eos_native"
		return p
	}
	jsonVal := func(s string) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(s)}}
	}

	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			// EOS 4.34/4.36 L3 interface -> VRF name & vrfId mapping (both simple and slashed iface).
			{Path: eosPath("Sysdb", "l3", "intf", "input", "status", "system", "intfStatus", "Vlan1318", "vrf"), Val: jsonVal(`{"value":"VRF_A"}`)},
			{Path: eosPath("Sysdb", "l3", "intf", "input", "status", "system", "intfStatus", "Vlan1318", "vrfId"), Val: jsonVal(`{"value":141}`)},
			{Path: eosPath("Sysdb", "l3", "intf", "input", "status", "system", "intfStatus", "Ethernet49", "1", "vrf"), Val: jsonVal(`{"value":"default"}`)},
			{Path: eosPath("Sysdb", "l3", "intf", "input", "status", "system", "intfStatus", "Ethernet49", "1", "vrfId"), Val: jsonVal(`{"value":0}`)},
			// EOS 4.34/4.36 priority-bucketed route counts (IPv4 & IPv6, including martian).
			{Path: eosPath("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=0]", "v4RouteCount[key__type=ospfIntraArea]", "prioritiesCount", "counter[counterKey=2]", "counterValue"), Val: gnmitest.Uint(221)},
			{Path: eosPath("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=0]", "v6RouteCount[key__type=martian]", "prioritiesCount", "counter[counterKey=1]", "counterValue"), Val: gnmitest.Uint(3)},
			{Path: eosPath("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=141]", "v4RouteCount[key__type=lbgp]", "prioritiesCount", "counter[counterKey=1]", "counterValue"), Val: gnmitest.Uint(238)},
			// EOS 4.28 direct count leaf.
			{Path: eosPath("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=1]", "v4RouteCount[key__type=attached]", "count"), Val: gnmitest.Uint(11)},
			// Unmapped metadata / maskLen / forbidden full tables must not produce observations or decode errors.
			{Path: eosPath("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=0]", "v4MaskLen[key=24]", "count"), Val: gnmitest.Uint(10)},
			{Path: eosPath("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=0]", "vrfId"), Val: gnmitest.Uint(0)},
			{Path: eosPath("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=0]"), Val: gnmitest.Str("container-update-ignored")},
			{Path: eosPath("Sysdb", "l3", "intf", "input", "status", "system", "intfStatus", "Vlan1318", "name"), Val: gnmitest.Str("Vlan1318")},
			{Path: eosPath("Smash", "routing", "status", "route", "192.0.2.0/24", "metric"), Val: gnmitest.Uint(0)},
			{Path: eosPath("Smash", "forwardingGen", "unifiedStatus", "fec", "123", "fecType"), Val: gnmitest.Uint(0)},
		},
		Delete: []*gnmipb.Path{
			eosPath("Sysdb", "l3", "intf", "input", "status", "system", "intfStatus", "Vlan1318"),
			eosPath("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=141]", "v4RouteCount[key__type=lbgp]"),
			eosPath("Shark", "routing", "routeSummary", "aggregated", "vrfRouteSummary[vrfId=141]"),
		},
	}}}

	r := Normalize("eos1", resp, recv)
	if r.DecodeErrors != 0 {
		t.Fatalf("EOS native forwarding DecodeErrors = %d, want 0 (result=%+v)", r.DecodeErrors, r)
	}
	if r.Unmapped != 6 {
		t.Fatalf("EOS native forwarding Unmapped = %d, want 6", r.Unmapped)
	}
	if len(r.Observations) != 11 {
		t.Fatalf("EOS native forwarding len(Observations) = %d, want 11 (%+v)", len(r.Observations), r.Observations)
	}

	var seenVrfName, seenSlashedID, seenOSPFBucket, seenV6Martian, seen428Count bool
	var seenIntfDel, seenRouteTypeDel, seenVRFDel bool
	for _, o := range r.Observations {
		if o.Domain != DomainForwarding {
			t.Fatalf("unexpected domain %q on %+v", o.Domain, o)
		}
		switch {
		case !o.Delete && o.Field == FwdIntfVRFName && o.Interface == "Vlan1318" && o.Str == "VRF_A":
			seenVrfName = true
		case !o.Delete && o.Field == FwdIntfVRFID && o.Interface == "Ethernet49/1" && o.Uint == 0:
			seenSlashedID = true
		case !o.Delete && o.Field == FwdEOSRouteBucket && o.Interface == "0" && o.Uint == 221 && o.Extra != nil && o.Extra.AFI == "ipv4" && o.Extra.Key == "ospfIntraArea|2":
			seenOSPFBucket = true
		case !o.Delete && o.Field == FwdEOSRouteBucket && o.Interface == "0" && o.Uint == 3 && o.Extra != nil && o.Extra.AFI == "ipv6" && o.Extra.Key == "martian|1":
			seenV6Martian = true
		case !o.Delete && o.Field == FwdEOSRouteBucket && o.Interface == "1" && o.Uint == 11 && o.Extra != nil && o.Extra.AFI == "ipv4" && o.Extra.Key == "attached|":
			seen428Count = true
		case o.Delete && o.Field == FwdIntfVRFEntity && o.Interface == "Vlan1318":
			seenIntfDel = true
		case o.Delete && o.Field == FwdEOSRouteBucket && o.Interface == "141" && o.Extra != nil && o.Extra.AFI == "ipv4" && o.Extra.Key == "lbgp|":
			seenRouteTypeDel = true
		case o.Delete && o.Field == FwdEOSRouteBucket && o.Interface == "141" && o.Extra == nil:
			seenVRFDel = true
		}
	}
	if !seenVrfName || !seenSlashedID || !seenOSPFBucket || !seenV6Martian || !seen428Count || !seenIntfDel || !seenRouteTypeDel || !seenVRFDel {
		t.Fatalf("missing expected EOS forwarding observations: vrfName=%v slashedID=%v ospf=%v v6Martian=%v eos428=%v intfDel=%v rtDel=%v vrfDel=%v",
			seenVrfName, seenSlashedID, seenOSPFBucket, seenV6Martian, seen428Count, seenIntfDel, seenRouteTypeDel, seenVRFDel)
	}
}
