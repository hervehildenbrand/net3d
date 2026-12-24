package semantic

import (
	"slices"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestDomainVXLAN_registeredInDomainsAndMetrics(t *testing.T) {
	dom, ok := ValidDomain("vxlan")
	if !ok || dom != DomainVXLAN {
		t.Fatalf("ValidDomain(\"vxlan\") = (%q, %v), want (%q, true)", dom, ok, DomainVXLAN)
	}
	if !slices.Contains(AllDomains(), DomainVXLAN) {
		t.Fatalf("AllDomains() missing DomainVXLAN")
	}

	wantFields := []struct {
		field         Field
		kind          ValueKind
		allowEmptyNil bool
	}{
		{VXLANOperState, KindEnum, false},
		{VXLANAdminState, KindEnum, false},
		{VXLANSourceInterface, KindString, true},
		{VXLANSourceVTEP, KindString, true},
		{VXLANUDPPort, KindUint, false},
		{VXLANTunnelEntity, KindEntity, false},
		{VXLANVNIVlan, KindUint, false},
		{VXLANVNIVrf, KindUint, false},
		{VXLANVNIOperState, KindEnum, false},
		{VXLANVNIFloodVTEPCount, KindUint, false},
		{VXLANRemoteVTEP, KindUint, false},
	}
	for _, wf := range wantFields {
		spec, ok := LookupField(wf.field)
		if !ok {
			t.Errorf("LookupField(%q) = false, want true", wf.field)
			continue
		}
		if spec.Domain != DomainVXLAN || spec.Kind != wf.kind || spec.AllowEmptyNil != wf.allowEmptyNil {
			t.Errorf("LookupField(%q) = %+v, want domain=%s kind=%d allowEmptyNil=%v",
				wf.field, spec, DomainVXLAN, wf.kind, wf.allowEmptyNil)
		}
	}

	for _, want := range []struct {
		name string
		unit string
	}{
		{"vxlan.tunnel", "tunnel"},
		{"vxlan.vni", "vni"},
	} {
		m, ok := Lookup(want.name)
		if !ok {
			t.Fatalf("Lookup(%q) = false, want true", want.name)
		}
		if m.Domain != DomainVXLAN || m.Kind != "object" || m.Unit != want.unit || m.Description == "" {
			t.Fatalf("Lookup(%q) = %+v, want domain=vxlan kind=object unit=%s", want.name, m, want.unit)
		}
	}
	expanded, err := Expand([]string{"vxlan.*"})
	if err != nil || !slices.Equal(expanded, []string{"vxlan.tunnel", "vxlan.vni"}) {
		t.Fatalf("Expand(vxlan.*) = (%v, %v), want ([vxlan.tunnel vxlan.vni], nil)", expanded, err)
	}
}

func TestClassifyVXLAN_EOSFixture(t *testing.T) {
	obs, _, unmapped, decodeErrs := normalizeAll(t, "eos-4.34.0F", "eos1", "vxlan.json")
	if decodeErrs != 0 {
		t.Fatalf("decodeErrs = %d, want 0", decodeErrs)
	}
	// Fixture carries 3 unmodelled vtiStatus leaves (intfId, name, linkStatus) and 4x2 vlanToVniMap leaves (vti, internalVlan).
	if unmapped != 11 {
		t.Fatalf("unmapped = %d, want 11", unmapped)
	}

	tunnel := map[Field]Observation{}
	vlans := map[string]Observation{}
	vrfs := map[string]Observation{}
	vtepsByTunnel := map[string]map[string]Observation{}
	distinctVTEPs := map[string]bool{}

	for _, o := range obs {
		if o.Domain != DomainVXLAN {
			t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
		}
		switch o.Field {
		case VXLANOperState, VXLANAdminState, VXLANSourceInterface, VXLANSourceVTEP, VXLANUDPPort:
			if o.Interface != "Vxlan1" || o.Extra != nil {
				t.Fatalf("unexpected tunnel obs %+v", o)
			}
			tunnel[o.Field] = o
		case VXLANVNIVlan:
			if o.Interface != "Vxlan1" {
				t.Fatalf("VXLANVNIVlan Interface = %q, want Vxlan1", o.Interface)
			}
			vlan := o.Scope().Key
			if vlan == "" || o.NeighborKey != "vlan:"+vlan {
				t.Fatalf("VXLANVNIVlan bad scope/neighborKey: %+v", o)
			}
			vlans[vlan] = o
		case VXLANVNIVrf:
			if o.Interface != "Vxlan1" {
				t.Fatalf("VXLANVNIVrf Interface = %q, want Vxlan1", o.Interface)
			}
			vrf := o.Scope().NetworkInstance
			if vrf == "" || o.NeighborKey != "vrf:"+vrf {
				t.Fatalf("VXLANVNIVrf bad scope/neighborKey: %+v", o)
			}
			vrfs[vrf] = o
		case VXLANRemoteVTEP:
			if o.Interface != "" || o.NeighborKey == "" {
				t.Fatalf("VXLANRemoteVTEP bad identity: %+v", o)
			}
			tt := o.Scope().Key
			if tt == "" {
				t.Fatalf("VXLANRemoteVTEP missing tunnel type in Scope.Key: %+v", o)
			}
			if vtepsByTunnel[tt] == nil {
				vtepsByTunnel[tt] = map[string]Observation{}
			}
			vtepsByTunnel[tt][o.NeighborKey] = o
			distinctVTEPs[o.NeighborKey] = true
		default:
			t.Fatalf("unexpected field %q in %+v", o.Field, o)
		}
	}

	if tunnel[VXLANOperState].Str != "UP" {
		t.Errorf("VXLANOperState = %q, want UP", tunnel[VXLANOperState].Str)
	}
	if tunnel[VXLANAdminState].Str != "UP" {
		t.Errorf("VXLANAdminState = %q, want UP", tunnel[VXLANAdminState].Str)
	}
	if tunnel[VXLANSourceInterface].Str != "Loopback3" {
		t.Errorf("VXLANSourceInterface = %q, want Loopback3", tunnel[VXLANSourceInterface].Str)
	}
	if tunnel[VXLANSourceVTEP].Str != "198.51.100.10" {
		t.Errorf("VXLANSourceVTEP = %q, want 198.51.100.10", tunnel[VXLANSourceVTEP].Str)
	}
	if tunnel[VXLANUDPPort].Uint != 4789 {
		t.Errorf("VXLANUDPPort = %d, want 4789", tunnel[VXLANUDPPort].Uint)
	}

	wantVLANs := map[string]uint64{
		"403":  30403,
		"503":  30503,
		"3001": 360001,
		"3002": 360002,
	}
	if len(vlans) != len(wantVLANs) {
		t.Fatalf("len(vlans) = %d (%v), want %d", len(vlans), vlans, len(wantVLANs))
	}
	for vlan, vni := range wantVLANs {
		if got := vlans[vlan].Uint; got != vni {
			t.Errorf("VLAN %s VNI = %d, want %d", vlan, got, vni)
		}
	}

	wantVRFs := map[string]uint64{
		"VRF_TENANT_1": 360001,
		"VRF_TENANT_2": 360002,
	}
	if len(vrfs) != len(wantVRFs) {
		t.Fatalf("len(vrfs) = %d (%v), want %d", len(vrfs), vrfs, len(wantVRFs))
	}
	for vrf, vni := range wantVRFs {
		if got := vrfs[vrf].Uint; got != vni {
			t.Errorf("VRF %s VNI = %d, want %d", vrf, got, vni)
		}
	}

	if len(distinctVTEPs) != 3 {
		t.Fatalf("distinct remote VTEPs = %d (%v), want 3", len(distinctVTEPs), distinctVTEPs)
	}
	for _, ip := range []string{"198.51.100.11", "198.51.100.12", "198.51.100.13"} {
		if !distinctVTEPs[ip] {
			t.Errorf("missing distinct remote VTEP %s", ip)
		}
		if o, ok := vtepsByTunnel["vxlanHwHerTunnel"][ip]; !ok || o.Uint != 1 {
			t.Errorf("vxlanHwHerTunnel[%s] = (%+v, ok=%v), want Uint=1", ip, o, ok)
		}
	}
	if o, ok := vtepsByTunnel["vxlanTunnel"]["198.51.100.11"]; !ok || o.Uint != 1777410734634596 {
		t.Errorf("vxlanTunnel[198.51.100.11] = (%+v, ok=%v), want Uint=1777410734634596", o, ok)
	}
	if o, ok := vtepsByTunnel["vxlanTunnel"]["198.51.100.12"]; !ok || o.Uint != 1777410734634597 {
		t.Errorf("vxlanTunnel[198.51.100.12] = (%+v, ok=%v), want Uint=1777410734634597", o, ok)
	}
}

func TestClassifyVXLAN_stateNormalizationFallbackFormatsAndDeletes(t *testing.T) {
	vtiPath := func(elems ...string) *gnmipb.Path {
		p := gnmitest.Path(append([]string{"Sysdb", "interface", "status", "eth", "vxlan", "vtiStatus"}, elems...)...)
		p.Origin = "eos_native"
		return p
	}
	vtepPath := func(elems ...string) *gnmipb.Path {
		p := gnmitest.Path(append([]string{"Sysdb", "vxlan", "vtepHwStatus", "vtepStatus"}, elems...)...)
		p.Origin = "eos_native"
		return p
	}

	// Oper/admin state normalizations, uintVal fallback, /value paths, IPv6 VTEP with colons, empty/nil strings, entity update.
	updResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: recv.UnixNano(),
		Update: []*gnmipb.Update{
			{Path: vtiPath("Vxlan1", "operStatus"), Val: gnmitest.Str("intfOperDown")},
			{Path: vtiPath("Vxlan2", "operStatus"), Val: gnmitest.Str("intfOperNotPresent")},
			{Path: vtiPath("Vxlan3", "operStatus"), Val: gnmitest.Str("testing")},
			{Path: vtiPath("Vxlan1", "active"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: false}}},
			{Path: vtiPath("Vxlan2", "active"), Val: gnmitest.Str("openconfig-interfaces:UP")},
			{Path: vtiPath("Vxlan3", "active"), Val: gnmitest.Str("down")},
			{Path: vtiPath("Vxlan2", "localVtepAddr"), Val: gnmitest.Str("198.51.100.20")},
			{Path: vtiPath("Vxlan3", "localVtepAddr"), Val: &gnmipb.TypedValue{}},
			{Path: vtiPath("Vxlan3", "srcIpIntf"), Val: &gnmipb.TypedValue{}},
			{Path: vtiPath("Vxlan1", "vlanToVniMap", "600", "vni"), Val: gnmitest.Uint(30600)},
			{Path: vtiPath("Vxlan1", "vlanToVniMap", "601", "vni", "value"), Val: gnmitest.Uint(30601)},
			{Path: vtiPath("Vxlan1", "vrfToVniMap", "VRF_A"), Val: gnmitest.Uint(360010)},
			{Path: vtiPath("Vxlan1", "vrfToVniMap", "VRF_B", "value"), Val: gnmitest.Uint(360011)},
			{Path: vtepPath("vxlanRoutingTunnel", "vtepList", "2001:db8::1"), Val: gnmitest.Uint(1)},
			{Path: vtepPath("vxlanL2EcmpMemberTunnel", "vtepList", "198.51.100.14"), Val: gnmitest.Uint(2)},
			// Entity container on Update must be Unmapped (0 DecodeErrors).
			{Path: vtiPath("Vxlan1"), Val: gnmitest.Str("ignored")},
			{Path: vtiPath(), Val: gnmitest.Str("ignored")},
		},
	}}}
	ur := Normalize("eos1", updResp, recv)
	if ur.DecodeErrors != 0 || ur.Unmapped != 2 || len(ur.Observations) != 15 {
		t.Fatalf("upd = %d obs, %d unmapped, %d errs: %+v", len(ur.Observations), ur.Unmapped, ur.DecodeErrors, ur)
	}
	checks := []struct {
		iface string
		nbr   string
		field Field
		str   string
		u     uint64
		key   string
		ni    string
	}{
		{"Vxlan1", "", VXLANOperState, "DOWN", 0, "", ""},
		{"Vxlan2", "", VXLANOperState, "NOT_PRESENT", 0, "", ""},
		{"Vxlan3", "", VXLANOperState, "TESTING", 0, "", ""},
		{"Vxlan1", "", VXLANAdminState, "DOWN", 0, "", ""},
		{"Vxlan2", "", VXLANAdminState, "UP", 0, "", ""},
		{"Vxlan3", "", VXLANAdminState, "DOWN", 0, "", ""},
		{"Vxlan2", "", VXLANSourceVTEP, "198.51.100.20", 0, "", ""},
		{"Vxlan3", "", VXLANSourceVTEP, "", 0, "", ""},
		{"Vxlan3", "", VXLANSourceInterface, "", 0, "", ""},
		{"Vxlan1", "vlan:600", VXLANVNIVlan, "", 30600, "600", ""},
		{"Vxlan1", "vlan:601", VXLANVNIVlan, "", 30601, "601", ""},
		{"Vxlan1", "vrf:VRF_A", VXLANVNIVrf, "", 360010, "", "VRF_A"},
		{"Vxlan1", "vrf:VRF_B", VXLANVNIVrf, "", 360011, "", "VRF_B"},
		{"", "2001:db8::1", VXLANRemoteVTEP, "", 1, "vxlanRoutingTunnel", ""},
		{"", "198.51.100.14", VXLANRemoteVTEP, "", 2, "vxlanL2EcmpMemberTunnel", ""},
	}
	for i, w := range checks {
		o := ur.Observations[i]
		sc := o.Scope()
		if o.Domain != DomainVXLAN || o.Interface != w.iface || o.NeighborKey != w.nbr ||
			o.Field != w.field || o.Str != w.str || o.Uint != w.u || sc.Key != w.key || sc.NetworkInstance != w.ni {
			t.Errorf("obs[%d] = %+v (scope=%+v), want %+v", i, o, sc, w)
		}
	}

	// Malformed/negative/non-integer jsonVal and invalid admin-state values must count as DecodeErrors.
	badResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: recv.UnixNano(),
		Update: []*gnmipb.Update{
			{Path: vtiPath("Vxlan1", "vlanToVniMap", "403", "vni"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"wrong":30403}`)}}},
			{Path: vtiPath("Vxlan1", "vlanToVniMap", "404", "vni"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":-1}`)}}},
			{Path: vtiPath("Vxlan1", "vlanToVniMap", "405", "vni"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":30405.5}`)}}},
			{Path: vtiPath("Vxlan1", "vlanToVniMap", "406", "vni"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":"30406"}`)}}},
			{Path: vtiPath("Vxlan1", "vlanToVniMap", "407", "vni"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":null}`)}}},
			{Path: vtiPath("Vxlan1", "vrfToVniMap", "VRF_BAD1"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{bad`)}}},
			{Path: vtiPath("Vxlan1", "vrfToVniMap", "VRF_BAD2"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: -5}}},
			{Path: vtiPath("Vxlan1", "active"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BytesVal{BytesVal: []byte{1}}}},
		},
	}}}
	br := Normalize("eos1", badResp, recv)
	if len(br.Observations) != 0 || br.DecodeErrors != 8 {
		t.Fatalf("bad values = %+v, want 0 obs, 8 decodeErrs", br)
	}

	// Delete scopes across vtiStatus and vtepStatus.
	delResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: recv.UnixNano(),
		Delete: []*gnmipb.Path{
			vtiPath("Vxlan1"),
			vtiPath(),
			vtiPath("Vxlan1", "vlanToVniMap", "403"),
			vtiPath("Vxlan1", "vlanToVniMap", "403", "vni"),
			vtiPath("Vxlan1", "vrfToVniMap", "VRF_TENANT_1"),
			vtepPath("vxlanHwHerTunnel", "vtepList", "198.51.100.11"),
			vtepPath("vxlanHwHerTunnel", "vtepList"),
			vtepPath("vxlanHwHerTunnel"),
		},
	}}}
	dr := Normalize("eos1", delResp, recv)
	if dr.DecodeErrors != 0 || dr.Unmapped != 0 || len(dr.Observations) != 8 {
		t.Fatalf("deletes = %d obs, %d unmapped, %d errs: %+v", len(dr.Observations), dr.Unmapped, dr.DecodeErrors, dr)
	}
	wantDels := []struct {
		iface string
		nbr   string
		field Field
		key   string
		ni    string
	}{
		{"Vxlan1", "", VXLANTunnelEntity, "", ""},
		{"", "", VXLANTunnelEntity, "", ""},
		{"Vxlan1", "vlan:403", VXLANVNIVlan, "403", ""},
		{"Vxlan1", "vlan:403", VXLANVNIVlan, "403", ""},
		{"Vxlan1", "vrf:VRF_TENANT_1", VXLANVNIVrf, "", "VRF_TENANT_1"},
		{"", "198.51.100.11", VXLANRemoteVTEP, "vxlanHwHerTunnel", ""},
		{"", "", VXLANRemoteVTEP, "vxlanHwHerTunnel", ""},
		{"", "", VXLANRemoteVTEP, "vxlanHwHerTunnel", ""},
	}
	for i, w := range wantDels {
		o := dr.Observations[i]
		sc := o.Scope()
		if !o.Delete || o.Domain != DomainVXLAN || o.Interface != w.iface || o.NeighborKey != w.nbr ||
			o.Field != w.field || sc.Key != w.key || sc.NetworkInstance != w.ni {
			t.Errorf("del[%d] = %+v (scope=%+v), want %+v", i, o, sc, w)
		}
	}
}

func TestClassifyVXLAN_rejectsPerMACFloodTables(t *testing.T) {
	forbiddenPaths := []*gnmipb.Path{
		{Origin: "eos_native", Elem: gnmitest.Path("Smash", "vxlan", "hardware", "fdbStatus").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "vxlan", "activeArpIpTable").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "vxlan", "input", "macaddr").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "interface", "status", "eth", "vxlan", "vtiStatus", "Vxlan1", "fdbStatus").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "interface", "status", "eth", "vxlan", "vtiStatus", "Vxlan1", "fdb").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "vxlan", "vtepHwStatus", "vtepStatus", "vxlanTunnel", "fdb").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "vxlan", "vtepHwStatus", "vtepStatus", "vxlanTunnel", "mac-table").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "vxlan", "vtepHwStatus", "vtepStatus", "vxlanTunnel", "mac-entries").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "vxlan", "vtepHwStatus", "vtepStatus", "vxlanTunnel", "macaddr").Elem},
		{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "vxlan", "vtepHwStatus", "vtepStatus", "vxlanTunnel", "activeArpIpTable").Elem},
		gnmitest.Path("mac-table", "entries", "entry"),
		gnmitest.Path("mac-entries", "entry"),
		{Origin: "eos_native", Elem: gnmitest.Path("Smash", "vxlan", "counter", "vxlanCounter", "0").Elem},
	}

	ups := make([]*gnmipb.Update, 0, len(forbiddenPaths))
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
		t.Fatalf("forbidden VXLAN paths must stay unmapped: obs=%+v unmapped=%d errs=%d",
			r.Observations, r.Unmapped, r.DecodeErrors)
	}
}

func TestClassifyVXLAN_doesNotInterfereWithEVPN(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: recv.UnixNano(),
		Update: []*gnmipb.Update{
			{Path: &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "evpn", "status", "vxlanEnabled").Elem}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
			{Path: &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "evpn", "status", "imetLabel", "403", "storage").Elem}, Val: gnmitest.Uint(16807619)},
			{Path: &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "interface", "status", "eth", "vxlan", "vtiStatus", "Vxlan1", "udpPort").Elem}, Val: gnmitest.Uint(4789)},
			{Path: &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "vxlan", "vtepHwStatus", "vtepStatus", "vxlanTunnel", "vtepList", "198.51.100.11").Elem}, Val: gnmitest.Uint(1)},
			{Path: &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "vxlan", "vtepHwStatus", "vtepStatus").Elem}, Val: gnmitest.Str("ignored")},
		},
	}}}
	r := Normalize("eos1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 1 || len(r.Observations) != 4 {
		t.Fatalf("got %d obs, %d unmapped, %d errs: %+v", len(r.Observations), r.Unmapped, r.DecodeErrors, r)
	}
	want := []Domain{DomainEVPN, DomainEVPN, DomainVXLAN, DomainVXLAN}
	for i, w := range want {
		if r.Observations[i].Domain != w {
			t.Errorf("obs[%d] domain = %s, want %s", i, r.Observations[i].Domain, w)
		}
	}
}
