package semantic

import (
	"slices"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestDomainEVPN_registeredInDomainsAndMetrics(t *testing.T) {
	dom, ok := ValidDomain("evpn")
	if !ok || dom != DomainEVPN {
		t.Fatalf("ValidDomain(\"evpn\") = (%q, %v), want (%q, true)", dom, ok, DomainEVPN)
	}
	if !slices.Contains(AllDomains(), DomainEVPN) {
		t.Fatalf("AllDomains() missing DomainEVPN")
	}

	wantFields := []struct {
		field         Field
		kind          ValueKind
		allowEmptyNil bool
	}{
		{EVPNVNI, KindUint, false},
		{EVPNVlan, KindUint, false},
		{EVPNVrf, KindString, false},
		{EVPNRouteDistinguisher, KindString, true},
		{EVPNImportRT, KindStringList, false},
		{EVPNExportRT, KindStringList, false},
		{EVPNType2Routes, KindUint, false},
		{EVPNType3Routes, KindUint, false},
		{EVPNType5Routes, KindUint, false},
		{EVPNMacCount, KindUint, false},
		{EVPNIpCount, KindUint, false},
		{EVPNOperState, KindEnum, false},
		{EVPNEntity, KindEntity, false},
		{EVPNVXLANEnabled, KindBool, false},
		{EVPNESIState, KindEnum, false},
		{EVPNESIDesignatedForwarder, KindBool, false},
		{EVPNESIRedundancyMode, KindEnum, false},
		{EVPNESIInterface, KindString, false},
		{EVPNESIEntity, KindEntity, false},
	}
	for _, wf := range wantFields {
		spec, ok := LookupField(wf.field)
		if !ok {
			t.Errorf("LookupField(%q) = false, want true", wf.field)
			continue
		}
		if spec.Domain != DomainEVPN || spec.Kind != wf.kind || spec.AllowEmptyNil != wf.allowEmptyNil {
			t.Errorf("LookupField(%q) = %+v, want domain=%s kind=%d allowEmptyNil=%v",
				wf.field, spec, DomainEVPN, wf.kind, wf.allowEmptyNil)
		}
	}

	for _, want := range []struct {
		name string
		unit string
	}{
		{"evpn.instance", "instance"},
		{"evpn.esi", "esi"},
	} {
		m, ok := Lookup(want.name)
		if !ok {
			t.Fatalf("Lookup(%q) = false, want true", want.name)
		}
		if m.Domain != DomainEVPN || m.Kind != "object" || m.Unit != want.unit || m.Description == "" {
			t.Fatalf("Lookup(%q) = %+v, want domain=evpn kind=object unit=%s", want.name, m, want.unit)
		}
	}
	expanded, err := Expand([]string{"evpn.*"})
	if err != nil || !slices.Equal(expanded, []string{"evpn.esi", "evpn.instance"}) {
		t.Fatalf("Expand(evpn.*) = (%v, %v), want ([evpn.esi evpn.instance], nil)", expanded, err)
	}
}

func TestClassifyEVPN_EOSFixture(t *testing.T) {
	obs, _, unmapped, decodeErrs := normalizeAll(t, "eos-4.34.0F", "eos1", "evpn.json")
	if decodeErrs != 0 {
		t.Fatalf("decodeErrs = %d, want 0", decodeErrs)
	}
	// Fixture carries 9 unmodelled /Sysdb/evpn/status boolean/meta leaves and 9 key/redistribute leaves (3 EVIs x 3).
	if unmapped != 18 {
		t.Fatalf("unmapped = %d, want 18", unmapped)
	}

	byInst := map[string]map[Field]Observation{}
	var vxlanEnabledSeen bool
	var vxlanEnabledVal bool
	for _, o := range obs {
		if o.Domain != DomainEVPN {
			t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
		}
		if o.Extra != nil {
			t.Fatalf("expected nil Extra on EVPN observation, got %+v", o)
		}
		if o.Field == EVPNVXLANEnabled {
			if o.Interface != "" {
				t.Fatalf("EVPNVXLANEnabled Interface = %q, want empty", o.Interface)
			}
			vxlanEnabledSeen = true
			vxlanEnabledVal = o.Bool
			continue
		}
		if o.Interface == "" {
			t.Fatalf("missing Interface on EVPN observation: %+v", o)
		}
		if byInst[o.Interface] == nil {
			byInst[o.Interface] = map[Field]Observation{}
		}
		byInst[o.Interface][o.Field] = o
	}

	if !vxlanEnabledSeen || !vxlanEnabledVal {
		t.Fatalf("EVPNVXLANEnabled = (seen=%v val=%v), want (true, true)", vxlanEnabledSeen, vxlanEnabledVal)
	}

	wantL2 := []struct {
		evi  string
		vlan uint64
		vni  uint64
		rd   string
		rt   string
	}{
		{"403", 403, 30403, "198.51.100.10:403", "3:403"},
		{"503", 503, 30503, "198.51.100.10:503", "3:503"},
		{"523", 523, 30523, "198.51.100.10:523", "3:523"},
	}
	for _, w := range wantL2 {
		m := byInst[w.evi]
		if m == nil {
			t.Fatalf("missing L2 EVI %q in %v", w.evi, byInst)
		}
		if m[EVPNRouteDistinguisher].Str != w.rd {
			t.Errorf("EVI %s RD = %q, want %q", w.evi, m[EVPNRouteDistinguisher].Str, w.rd)
		}
		if !slices.Equal(m[EVPNImportRT].Strs, []string{w.rt}) {
			t.Errorf("EVI %s import RT = %v, want [%s]", w.evi, m[EVPNImportRT].Strs, w.rt)
		}
		if !slices.Equal(m[EVPNExportRT].Strs, []string{w.rt}) {
			t.Errorf("EVI %s export RT = %v, want [%s]", w.evi, m[EVPNExportRT].Strs, w.rt)
		}
		if m[EVPNVlan].Uint != w.vlan {
			t.Errorf("EVI %s VLAN = %d, want %d", w.evi, m[EVPNVlan].Uint, w.vlan)
		}
		if m[EVPNVNI].Uint != w.vni {
			t.Errorf("EVI %s VNI = %d, want %d (masked 24-bit from imetLabel)", w.evi, m[EVPNVNI].Uint, w.vni)
		}
	}

	wantL3 := map[string]string{
		"l3:16778001": "VRF_TENANT_1",
		"l3:16778002": "VRF_TENANT_2",
	}
	for id, vrf := range wantL3 {
		m := byInst[id]
		if m == nil {
			t.Fatalf("missing L3 EVI %q in %v", id, byInst)
		}
		if m[EVPNVrf].Str != vrf {
			t.Errorf("EVI %s VRF = %q, want %q", id, m[EVPNVrf].Str, vrf)
		}
	}
}

func TestClassifyEVPN_EOSDeletesIPv6AndEdgeCases(t *testing.T) {
	sysdbPath := func(elems ...string) *gnmipb.Path {
		p := gnmitest.Path(append([]string{"Sysdb", "evpn", "status"}, elems...)...)
		p.Origin = "eos_native"
		return p
	}
	eosPath := func(elems ...string) *gnmipb.Path {
		return gnmitest.Path(append([]string{"arista", "eos", "evpn"}, elems...)...)
	}

	// IPv6 brIdToL3VrfName, empty/nil RD, IMET label already <= 24 bits, and entity paths on Update (ignored).
	updResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: recv.UnixNano(),
		Update: []*gnmipb.Update{
			{
				Path: sysdbPath("brIdToL3VrfName", "ipv6", "l3VrfName", "16778009"),
				Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":"VRF_V6"}`)}},
			},
			{
				Path: sysdbPath("imetLabel", "600", "storage"),
				Val:  gnmitest.Uint(30600),
			},
			{
				Path: eosPath("evpn-instances", "evpn-instance[name=600]", "config", "route-distinguisher"),
				Val:  &gnmipb.TypedValue{},
			},
			// Entity container on Update must be Unmapped (0 DecodeErrors).
			{
				Path: eosPath("evpn-instances", "evpn-instance[name=600]"),
				Val:  gnmitest.Str("ignored"),
			},
			// 5-part imetLabel/<vlan> on Update has no storage leaf and must be Unmapped (0 DecodeErrors).
			{
				Path: sysdbPath("imetLabel", "600"),
				Val:  gnmitest.Str("ignored"),
			},
		},
	}}}
	ur := Normalize("eos1", updResp, recv)
	if ur.DecodeErrors != 0 || ur.Unmapped != 2 || len(ur.Observations) != 3 {
		t.Fatalf("upd = %+v, want 3 obs, 2 unmapped, 0 decodeErrs", ur)
	}
	if ur.Observations[0].Interface != "l3:16778009" || ur.Observations[0].Field != EVPNVrf || ur.Observations[0].Str != "VRF_V6" {
		t.Errorf("ipv6 l3VrfName = %+v", ur.Observations[0])
	}
	if ur.Observations[1].Interface != "600" || ur.Observations[1].Field != EVPNVNI || ur.Observations[1].Uint != 30600 {
		t.Errorf("imetLabel = %+v", ur.Observations[1])
	}
	if ur.Observations[2].Interface != "600" || ur.Observations[2].Field != EVPNRouteDistinguisher || ur.Observations[2].Str != "" {
		t.Errorf("empty RD = %+v", ur.Observations[2])
	}

	// Malformed jsonVal on EVPNVrf must count as DecodeErrors.
	badResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: recv.UnixNano(),
		Update: []*gnmipb.Update{
			{
				Path: sysdbPath("brIdToL3VrfName", "ipv4", "l3VrfName", "16778010"),
				Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"wrong":"VRF"}`)}},
			},
			{
				Path: sysdbPath("brIdToL3VrfName", "ipv4", "l3VrfName", "16778011"),
				Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":123}`)}},
			},
			{
				Path: sysdbPath("brIdToL3VrfName", "ipv4", "l3VrfName", "16778012"),
				Val:  &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{bad`)}},
			},
		},
	}}}
	br := Normalize("eos1", badResp, recv)
	if len(br.Observations) != 0 || br.DecodeErrors != 3 {
		t.Fatalf("bad jsonVal = %+v, want 0 obs, 3 decodeErrs", br)
	}

	// EOS delete scopes.
	delResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: recv.UnixNano(),
		Delete: []*gnmipb.Path{
			eosPath("evpn-instances", "evpn-instance[name=403]"),
			eosPath("evpn-instances"),
			eosPath(),
			eosPath("evpn-instances", "evpn-instance[name=403]", "vlans", "vlan[vlan-id=403]", "config", "vlan-id"),
			sysdbPath("imetLabel", "403", "storage"),
			sysdbPath("imetLabel", "503"),
			sysdbPath("brIdToL3VrfName", "ipv4", "l3VrfName", "16778001"),
		},
	}}}
	dr := Normalize("eos1", delResp, recv)
	if dr.DecodeErrors != 0 || dr.Unmapped != 0 || len(dr.Observations) != 7 {
		t.Fatalf("deletes = %+v, want 7 obs, 0 unmapped, 0 errs", dr)
	}
	wantDels := []struct {
		iface string
		field Field
	}{
		{"403", EVPNEntity},
		{"", EVPNEntity},
		{"", EVPNEntity},
		{"403", EVPNVlan},
		{"403", EVPNVNI},
		{"503", EVPNVNI},
		{"l3:16778001", EVPNVrf},
	}
	for i, w := range wantDels {
		o := dr.Observations[i]
		if !o.Delete || o.Domain != DomainEVPN || o.Interface != w.iface || o.Field != w.field {
			t.Errorf("del[%d] = %+v, want Interface=%q Field=%q Delete=true", i, o, w.iface, w.field)
		}
	}
}

func TestClassifyEVPN_OpenConfigInstancesAndESIs(t *testing.T) {
	eviPath := func(evi, leaf string) *gnmipb.Path {
		return gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "evpn-instances", "evpn-instance[evi="+evi+"]", "state", leaf)
	}
	esiPath := func(elem, leaf string) *gnmipb.Path {
		return gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "ethernet-segments", elem, "state", leaf)
	}
	esi := "00:11:22:33:44:55:66:77:88:99"

	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: recv.UnixNano(),
		Update: []*gnmipb.Update{
			{Path: eviPath("100", "vni"), Val: gnmitest.Uint(10100)},
			{Path: eviPath("100", "route-distinguisher"), Val: gnmitest.Str("198.51.100.1:100")},
			{Path: eviPath("100", "import-route-target"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_LeaflistVal{LeaflistVal: &gnmipb.ScalarArray{Element: []*gnmipb.TypedValue{gnmitest.Str("65001:100")}}}}},
			{Path: eviPath("100", "export-route-target"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_LeaflistVal{LeaflistVal: &gnmipb.ScalarArray{Element: []*gnmipb.TypedValue{gnmitest.Str("65001:100")}}}}},
			{Path: eviPath("100", "oper-state"), Val: gnmitest.Str("openconfig-evpn-types:UP")},
			{Path: eviPath("100", "type2-routes"), Val: gnmitest.Uint(42)},
			{Path: eviPath("100", "type3-routes"), Val: gnmitest.Uint(8)},
			{Path: eviPath("100", "type5-routes"), Val: gnmitest.Uint(12)},
			{Path: eviPath("100", "mac-count"), Val: gnmitest.Uint(35)},
			{Path: eviPath("100", "ip-count"), Val: gnmitest.Uint(19)},
			{Path: esiPath("ethernet-segment[name="+esi+"]", "oper-state"), Val: gnmitest.Str("openconfig-evpn-types:UP")},
			{Path: esiPath("ethernet-segment[name="+esi+"]", "designated-forwarder"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
			{Path: esiPath("ethernet-segment[name="+esi+"]", "redundancy-mode"), Val: gnmitest.Str("openconfig-evpn-types:ALL_ACTIVE")},
			{Path: esiPath("ethernet-segment[esi="+esi+"]", "interface"), Val: gnmitest.Str("Port-Channel10")},
			// Internal **iid network-instance must be skipped.
			{Path: gnmitest.Path("network-instances", "network-instance[name=**iid]", "evpn", "evpn-instances", "evpn-instance[evi=1]", "state", "vni"), Val: gnmitest.Uint(1)},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "evpn-instances", "evpn-instance[evi=100]"),
			gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "evpn-instances"),
			gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "ethernet-segments", "ethernet-segment[name="+esi+"]"),
			gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "ethernet-segments", "ethernet-segment[esi="+esi+"]"),
			gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "ethernet-segments"),
			gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn"),
		},
	}}}

	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 1 || len(r.Observations) != 20 {
		t.Fatalf("OC EVPN = %d obs, %d unmapped, %d errs: %+v", len(r.Observations), r.Unmapped, r.DecodeErrors, r)
	}

	eviObs := map[Field]Observation{}
	esiObs := map[Field]Observation{}
	for _, o := range r.Observations[:14] {
		if o.Domain != DomainEVPN {
			t.Fatalf("unexpected domain %s", o.Domain)
		}
		if o.Interface != "" {
			eviObs[o.Field] = o
		} else {
			esiObs[o.Field] = o
		}
	}
	if eviObs[EVPNVNI].Uint != 10100 || eviObs[EVPNRouteDistinguisher].Str != "198.51.100.1:100" ||
		eviObs[EVPNOperState].Str != "UP" || eviObs[EVPNType2Routes].Uint != 42 ||
		eviObs[EVPNType3Routes].Uint != 8 || eviObs[EVPNType5Routes].Uint != 12 ||
		eviObs[EVPNMacCount].Uint != 35 || eviObs[EVPNIpCount].Uint != 19 ||
		!slices.Equal(eviObs[EVPNImportRT].Strs, []string{"65001:100"}) ||
		!slices.Equal(eviObs[EVPNExportRT].Strs, []string{"65001:100"}) {
		t.Fatalf("unexpected OC EVI obs: %+v", eviObs)
	}
	if esiObs[EVPNESIState].Str != "UP" || esiObs[EVPNESIState].NeighborKey != esi ||
		!esiObs[EVPNESIDesignatedForwarder].Bool ||
		esiObs[EVPNESIRedundancyMode].Str != "ALL_ACTIVE" ||
		esiObs[EVPNESIInterface].Str != "Port-Channel10" || esiObs[EVPNESIInterface].NeighborKey != esi {
		t.Fatalf("unexpected OC ESI obs: %+v", esiObs)
	}

	dels := r.Observations[14:]
	wantDels := []struct {
		iface string
		nbr   string
		field Field
	}{
		{"100", "", EVPNEntity},
		{"", "", EVPNEntity},
		{"", esi, EVPNESIEntity},
		{"", esi, EVPNESIEntity},
		{"", "", EVPNESIEntity},
		{"", "", ""},
	}
	for i, w := range wantDels {
		d := dels[i]
		if !d.Delete || d.Domain != DomainEVPN || d.Interface != w.iface || d.NeighborKey != w.nbr || d.Field != w.field {
			t.Errorf("del[%d] = %+v, want iface=%q nbr=%q field=%q", i, d, w.iface, w.nbr, w.field)
		}
	}
}

func TestClassifyEVPN_rejectsPerMACAndPerIPTables(t *testing.T) {
	forbiddenPaths := []*gnmipb.Path{
		gnmitest.Path("arista", "eos", "evpn", "evpn-instances", "evpn-instance[name=403]", "mac-table", "entries", "entry[mac=00:11:22:33:44:55]", "state", "next-hop"),
		gnmitest.Path("arista", "eos", "evpn", "evpn-instances", "evpn-instance[name=403]", "mac-entries", "mac-entry[mac=00:11:22:33:44:55]"),
		gnmitest.Path("arista", "eos", "evpn", "evpn-instances", "evpn-instance[name=403]", "routes", "route[prefix=192.0.2.1/32]"),
		gnmitest.Path("arista", "eos", "evpn", "evpn-instances", "evpn-instance[name=403]", "host-table", "host[ip=192.0.2.1]"),
		gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "evpn-instances", "evpn-instance[evi=403]", "mac-table", "entries"),
		gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "evpn-instances", "evpn-instance[evi=403]", "mac-entries", "entry"),
		gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "evpn-instances", "evpn-instance[evi=403]", "routes", "route"),
		gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "evpn-instances", "evpn-instance[evi=403]", "rib", "entry"),
		gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "evpn-instances", "evpn-instance[evi=403]", "host-table", "host"),
		gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "evpn", "evpn-instances", "evpn-instance[evi=403]", "fdb", "mac"),
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "evpn", "status", "mac-table", "403").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "evpn", "status", "macTable", "403").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "evpn", "status", "routes", "403").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "evpn", "status", "rib", "403").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "evpn", "status", "fdb", "403").Elem},
	}

	var ups []*gnmipb.Update
	for _, p := range forbiddenPaths {
		ups = append(ups, &gnmipb.Update{Path: p, Val: gnmitest.Str("00:11:22:33:44:55")})
	}
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: recv.UnixNano(),
		Update:    ups,
		Delete:    forbiddenPaths,
	}}}
	r := Normalize("eos1", resp, recv)
	if len(r.Observations) != 0 || r.DecodeErrors != 0 || r.Unmapped != 2*len(forbiddenPaths) {
		t.Fatalf("forbidden EVPN tables must stay unmapped: obs=%+v unmapped=%d errs=%d",
			r.Observations, r.Unmapped, r.DecodeErrors)
	}
}

func TestClassifyEVPN_doesNotInterfereWithExistingClassifiers(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: recv.UnixNano(),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=ISIS][name=isis]", "isis", "interfaces", "interface[interface-id=et-0/0/1]", "levels", "level[level-number=2]", "adjacencies", "adjacency[system-id=0000.0000.0001]", "state", "adjacency-state"), Val: gnmitest.Str("UP")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=OSPF][name=ospf]", "ospfv2", "areas", "area[identifier=0.0.0.0]", "interfaces", "interface[id=Ethernet1]", "neighbors", "neighbor[router-id=192.0.2.1]", "state", "adjacency-state"), Val: gnmitest.Str("FULL")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=BGP][name=bgp]", "bgp", "neighbors", "neighbor[neighbor-address=192.0.2.2]", "state", "session-state"), Val: gnmitest.Str("ESTABLISHED")},
			{Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "state", "enabled"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
			{Path: &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "vxlan", "vtepHwStatus", "vtepStatus").Elem}, Val: gnmitest.Str("ignored")},
		},
	}}}
	r := Normalize("eos1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 1 || len(r.Observations) != 4 {
		t.Fatalf("got %d obs, %d unmapped, %d errs: %+v", len(r.Observations), r.Unmapped, r.DecodeErrors, r)
	}
	want := []Domain{DomainISIS, DomainOSPF, DomainBGP, DomainForwarding}
	for i, w := range want {
		if r.Observations[i].Domain != w {
			t.Errorf("obs[%d] domain = %s, want %s", i, r.Observations[i].Domain, w)
		}
	}
}
