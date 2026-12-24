package semantic

import (
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestNormalize_ospf_iosxrFixture_mapsNeighborsWithZeroDecodeErrors(t *testing.T) {
	obs, syncs, _, decodeErrs := normalizeAll(t, "cisco-iosxr-25.2.2", "xr1", "ospf.json")
	if syncs != 1 || decodeErrs != 0 {
		t.Fatalf("syncs=%d decodeErrs=%d", syncs, decodeErrs)
	}
	peers := map[string]map[Field]Observation{}
	for _, o := range obs {
		if o.Domain != DomainOSPF {
			t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
		}
		k := o.Interface + "|" + o.Scope().Area + "|" + o.NeighborKey
		if peers[k] == nil {
			peers[k] = map[Field]Observation{}
		}
		peers[k][o.Field] = o
	}
	if len(peers) != 2 {
		t.Fatalf("peers = %d (%v), want 2", len(peers), peers)
	}
	for k, fields := range peers {
		if fields[OSPFAdjState].Str != "FULL" {
			t.Errorf("%s: adjacency_state = %q, want FULL", k, fields[OSPFAdjState].Str)
		}
		if fields[OSPFStateChanges].Uint == 0 {
			t.Errorf("%s: state_changes = 0, want > 0", k)
		}
		if fields[OSPFLastEstablished].Uint == 0 {
			t.Errorf("%s: last_established = 0, want > 0", k)
		}
		if fields[OSPFDesignatedRouter].Str != "0.0.0.0" {
			t.Errorf("%s: designated_router = %q, want 0.0.0.0", k, fields[OSPFDesignatedRouter].Str)
		}
		if fields[OSPFBackupDesignatedRouter].Str != "0.0.0.0" {
			t.Errorf("%s: backup_designated_router = %q, want 0.0.0.0", k, fields[OSPFBackupDesignatedRouter].Str)
		}
		if q := fields[OSPFRetransmissionQueueLength].Uint; q != 444 && q != 78 {
			t.Errorf("%s: retransmission_queue_length = %d, want 444 or 78", k, q)
		}
	}
}

func TestNormalize_ospf_stripsPrefixAndHandlesDeletes(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Update: []*gnmipb.Update{
			{
				Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=openconfig-policy-types:OSPF][name=1]",
					"ospfv2", "areas", "area[identifier=0.0.0.0]", "interfaces", "interface[id=TenGigE0/0/0/3]", "neighbors", "neighbor[router-id=192.0.2.9]", "state", "adjacency-state"),
				Val: gnmitest.Str("openconfig-ospf-types:FULL"),
			},
			{
				Path: gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=OSPF][name=1]",
					"ospfv2", "areas", "area[identifier=0.0.0.0]", "interfaces", "interface[id=TenGigE0/0/0/3]", "neighbors", "neighbor[router-id=192.0.2.9]", "state", "remote-address"),
				Val: gnmitest.Str("198.51.100.2"),
			},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=OSPF][name=1]",
				"ospfv2", "areas", "area[identifier=0.0.0.0]", "interfaces", "interface[id=TenGigE0/0/0/3]", "neighbors", "neighbor[router-id=192.0.2.9]", "state", "adjacency-state"),
			gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=OSPF][name=1]",
				"ospfv2", "areas", "area[identifier=0.0.0.10]", "interfaces", "interface[id=TenGigE0/0/0/4]"),
			gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=ISIS][name=core]"),
		},
	}}}
	r := Normalize("xr1", resp, recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 5 {
		t.Fatalf("got %d obs, %d errs: %+v", len(r.Observations), r.DecodeErrors, r.Observations)
	}
	if r.Observations[0].Domain != DomainOSPF || r.Observations[0].Scope().Area != "0.0.0.0" || r.Observations[0].NeighborKey != "192.0.2.9" || r.Observations[0].Str != "FULL" {
		t.Fatalf("obs[0] = %+v", r.Observations[0])
	}
	if r.Observations[1].Field != OSPFRemoteAddress || r.Observations[1].Str != "198.51.100.2" {
		t.Fatalf("obs[1] = %+v", r.Observations[1])
	}
	// Deleting adjacency-state becomes entity delete.
	if !r.Observations[2].Delete || r.Observations[2].Domain != DomainOSPF || r.Observations[2].Field != "" || r.Observations[2].NeighborKey != "192.0.2.9" {
		t.Fatalf("obs[2] = %+v", r.Observations[2])
	}
	// Deleting interface removes all neighbors on that interface in that area.
	if !r.Observations[3].Delete || r.Observations[3].Domain != DomainOSPF || r.Observations[3].Field != "" || r.Observations[3].Scope().Area != "0.0.0.10" || r.Observations[3].Interface != "TenGigE0/0/0/4" || r.Observations[3].NeighborKey != "" {
		t.Fatalf("obs[3] = %+v", r.Observations[3])
	}
	// Deleting ISIS protocol must classify as DomainISIS, never DomainOSPF.
	if r.Observations[4].Domain != DomainISIS {
		t.Fatalf("obs[4] = %+v, want DomainISIS", r.Observations[4])
	}
}

func TestNormalize_ospf_drBdrRetransAndLeafDeletes(t *testing.T) {
	p := func(leaf string) *gnmipb.Path {
		return gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols", "protocol[identifier=OSPF][name=1]",
			"ospfv2", "areas", "area[identifier=0.0.0.0]", "interfaces", "interface[id=eth0]", "neighbors", "neighbor[router-id=10.0.0.2]", "state", leaf)
	}
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 2000,
		Update: []*gnmipb.Update{
			{Path: p("designated-router"), Val: gnmitest.Str("10.0.0.1")},
			{Path: p("backup-designated-router"), Val: gnmitest.Str("10.0.0.2")},
			{Path: p("retransmission-queue-length"), Val: gnmitest.Uint(12)},
		},
		Delete: []*gnmipb.Path{
			p("designated-router"),
			p("backup-designated-router"),
			p("retransmission-queue-length"),
		},
	}}}
	r := Normalize("xr1", resp, recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 6 {
		t.Fatalf("got %d obs, %d errs: %+v", len(r.Observations), r.DecodeErrors, r.Observations)
	}
	if r.Observations[0].Field != OSPFDesignatedRouter || r.Observations[0].Str != "10.0.0.1" {
		t.Errorf("dr = %+v", r.Observations[0])
	}
	if r.Observations[1].Field != OSPFBackupDesignatedRouter || r.Observations[1].Str != "10.0.0.2" {
		t.Errorf("bdr = %+v", r.Observations[1])
	}
	if r.Observations[2].Field != OSPFRetransmissionQueueLength || r.Observations[2].Uint != 12 {
		t.Errorf("retrans = %+v", r.Observations[2])
	}
	if !r.Observations[3].Delete || r.Observations[3].Field != OSPFDesignatedRouter ||
		!r.Observations[4].Delete || r.Observations[4].Field != OSPFBackupDesignatedRouter ||
		!r.Observations[5].Delete || r.Observations[5].Field != OSPFRetransmissionQueueLength {
		t.Errorf("deletes = %+v", r.Observations[3:])
	}
}

func TestClassifyOSPF_EOSFixture(t *testing.T) {
	obs, _, _, decodeErrs := normalizeAll(t, "eos-4.34.0F", "eos1", "ospf.json")
	if decodeErrs != 0 {
		t.Fatalf("decodeErrs = %d, want 0", decodeErrs)
	}
	peers := map[string]map[Field]Observation{}
	for _, o := range obs {
		if o.Domain != DomainOSPF {
			t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
		}
		if o.Scope().NetworkInstance != "default" {
			t.Errorf("%+v: NetworkInstance = %q, want default", o, o.Scope().NetworkInstance)
		}
		k := o.Scope().NetworkInstance + "|" + o.Interface + "|" + o.Scope().Area + "|" + o.NeighborKey
		if peers[k] == nil {
			peers[k] = map[Field]Observation{}
		}
		peers[k][o.Field] = o
	}
	if len(peers) != 2 {
		t.Fatalf("peers = %d (%v), want 2", len(peers), peers)
	}
	wantPeers := []struct {
		iface string
		rid   string
	}{
		{"Ethernet49/1", "198.51.100.11"},
		{"Ethernet50/1", "198.51.100.12"},
	}
	for _, wp := range wantPeers {
		k := "default|" + wp.iface + "|0.0.0.0|" + wp.rid
		fields := peers[k]
		if fields == nil {
			t.Fatalf("missing peer %s in %v", k, peers)
		}
		if fields[OSPFAdjState].Str != "FULL" {
			t.Errorf("%s: adjacency_state = %q, want FULL", k, fields[OSPFAdjState].Str)
		}
		if fields[OSPFRemoteAddress].Str != wp.rid {
			t.Errorf("%s: remote_address = %q, want %q", k, fields[OSPFRemoteAddress].Str, wp.rid)
		}
		if fields[OSPFDesignatedRouter].Str != "0.0.0.0" {
			t.Errorf("%s: designated_router = %q, want 0.0.0.0", k, fields[OSPFDesignatedRouter].Str)
		}
		if fields[OSPFBackupDesignatedRouter].Str != "0.0.0.0" {
			t.Errorf("%s: backup_designated_router = %q, want 0.0.0.0", k, fields[OSPFBackupDesignatedRouter].Str)
		}
		if fields[OSPFStateChanges].Uint != 7 {
			t.Errorf("%s: state_changes = %d, want 7", k, fields[OSPFStateChanges].Uint)
		}
	}
}

func TestClassifyOSPF_EOSStateNormalizationMultiVRFAndDeletes(t *testing.T) {
	eosPath := func(vrf string, rest ...string) *gnmipb.Path {
		elems := []string{"Shark", "routing", "ospf", "ospfExport", vrf}
		elems = append(elems, rest...)
		p := gnmitest.Path(elems...)
		p.Origin = "eos_native"
		return p
	}
	nbrPath := func(vrf, leaf string) *gnmipb.Path {
		return eosPath(vrf, "instanceStatus[instanceId=1]", "area[areaId=0.0.0.0]", "intf[intfId=Ethernet49/1]", "neighbor[nbrId=198.51.100.11]", leaf)
	}

	stateCases := []struct {
		raw  string
		want string
	}{
		{"full", "FULL"},
		{"twoWay", "TWO_WAY"},
		{"2way", "TWO_WAY"},
		{"exstart", "EXSTART"},
		{"exStart", "EXSTART"},
		{"exchange", "EXCHANGE"},
		{"loading", "LOADING"},
		{"init", "INIT"},
		{"attempt", "ATTEMPT"},
		{"down", "DOWN"},
		{"customFoo", "CUSTOMFOO"},
	}
	for _, tc := range stateCases {
		resp := gnmitest.Update(100, nbrPath("VRF_BLUE", "adjacencyState"), gnmitest.Str(tc.raw))
		r := Normalize("eos1", resp, recv)
		if r.DecodeErrors != 0 || len(r.Observations) != 1 {
			t.Fatalf("%s: got %+v", tc.raw, r)
		}
		o := r.Observations[0]
		if o.Domain != DomainOSPF || o.Field != OSPFAdjState || o.Str != tc.want ||
			o.Scope().NetworkInstance != "VRF_BLUE" || o.Scope().Area != "0.0.0.0" ||
			o.Interface != "Ethernet49/1" || o.NeighborKey != "198.51.100.11" {
			t.Errorf("%s: obs = %+v, want State=%q NetworkInstance=VRF_BLUE", tc.raw, o, tc.want)
		}
	}

	// OpenConfig non-default VRF also captures NetworkInstance on both updates and protocol deletes.
	ocResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 100,
		Update: []*gnmipb.Update{{
			Path: gnmitest.Path("network-instances", "network-instance[name=VRF_BLUE]", "protocols", "protocol[identifier=OSPF][name=1]",
				"ospfv2", "areas", "area[identifier=0.0.0.0]", "interfaces", "interface[id=Eth1]", "neighbors", "neighbor[router-id=192.0.2.9]", "state", "adjacency-state"),
			Val: gnmitest.Str("FULL"),
		}},
		Delete: []*gnmipb.Path{
			gnmitest.Path("network-instances", "network-instance[name=VRF_BLUE]", "protocols", "protocol[identifier=OSPF][name=1]"),
		},
	}}}
	ocRes := Normalize("xr1", ocResp, recv)
	if ocRes.DecodeErrors != 0 || len(ocRes.Observations) != 2 ||
		ocRes.Observations[0].Scope().NetworkInstance != "VRF_BLUE" ||
		!ocRes.Observations[1].Delete || ocRes.Observations[1].Field != "" || ocRes.Observations[1].Scope().NetworkInstance != "VRF_BLUE" {
		t.Fatalf("OC multi-VRF obs = %+v", ocRes)
	}

	// EOS delete scopes at every hierarchy level + leaf deletes, and unexpected 4-part Update stays unmapped.
	delResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 200,
		Update: []*gnmipb.Update{
			{Path: &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Shark", "routing", "ospf", "ospfExport").Elem}, Val: gnmitest.Str("ignored")},
		},
		Delete: []*gnmipb.Path{
			{Origin: "eos_native", Elem: gnmitest.Path("Shark", "routing", "ospf", "ospfExport").Elem},
			eosPath("VRF_BLUE"),
			eosPath("VRF_BLUE", "instanceStatus[instanceId=1]"),
			eosPath("VRF_BLUE", "instanceStatus[instanceId=1]", "area[areaId=0.0.0.1]"),
			eosPath("VRF_BLUE", "instanceStatus[instanceId=1]", "area[areaId=0.0.0.1]", "intf[intfId=Ethernet49/1]"),
			eosPath("VRF_BLUE", "instanceStatus[instanceId=1]", "area[areaId=0.0.0.1]", "intf[intfId=Ethernet49/1]", "neighbor[nbrId=198.51.100.11]"),
			nbrPath("VRF_BLUE", "adjacencyState"),
			nbrPath("VRF_BLUE", "drIpAddr"),
		},
	}}}
	dr := Normalize("eos1", delResp, recv)
	if dr.DecodeErrors != 0 || dr.Unmapped != 1 || len(dr.Observations) != 8 {
		t.Fatalf("deletes = %+v", dr)
	}
	wantDels := []struct {
		ni    string
		area  string
		iface string
		nbr   string
		field Field
	}{
		{"", "", "", "", ""},
		{"VRF_BLUE", "", "", "", ""},
		{"VRF_BLUE", "", "", "", ""},
		{"VRF_BLUE", "0.0.0.1", "", "", ""},
		{"VRF_BLUE", "0.0.0.1", "Ethernet49/1", "", ""},
		{"VRF_BLUE", "0.0.0.1", "Ethernet49/1", "198.51.100.11", ""},
		{"VRF_BLUE", "0.0.0.0", "Ethernet49/1", "198.51.100.11", ""},
		{"VRF_BLUE", "0.0.0.0", "Ethernet49/1", "198.51.100.11", OSPFDesignatedRouter},
	}
	for i, w := range wantDels {
		o := dr.Observations[i]
		if !o.Delete || o.Domain != DomainOSPF || o.Scope().NetworkInstance != w.ni ||
			o.Scope().Area != w.area || o.Interface != w.iface || o.NeighborKey != w.nbr || o.Field != w.field {
			t.Errorf("del[%d] = %+v (scope=%+v), want ni=%q area=%q iface=%q nbr=%q field=%q",
				i, o, o.Scope(), w.ni, w.area, w.iface, w.nbr, w.field)
		}
	}
}

func TestNormalize_ospfIOSXRNative_mapsUptimeOnly(t *testing.T) {
	obs, syncs, unmapped, decodeErrs := normalizeAll(t, "cisco-iosxr-25.2.2", "xr1", "ospf-native-sample.json")
	// Two samples of six neighbours; neighbor-ip-address is in the capture but not modelled.
	if syncs != 1 || decodeErrs != 0 || len(obs) != 12 || unmapped != 12 {
		t.Fatalf("syncs=%d decodeErrs=%d obs=%d unmapped=%d, want 1, 0, 12, 12", syncs, decodeErrs, len(obs), unmapped)
	}
	o := obs[0]
	if o.Domain != DomainOSPF || o.Field != "ospf_up_seconds" || o.Interface != "TenGigE0/0/0/3" || o.NeighborKey != "192.0.2.106" || o.Uint != 9895392 {
		t.Errorf("obs[0] = %+v", o)
	}
}

func TestNormalize_ospfIOSXRNative_deleteAboveTheLeafIsNotAnEntityDelete(t *testing.T) {
	// A field-less OSPF delete removes adjacencies, with empty keys matching all of
	// them. The native list only enriches what OpenConfig reports, so it must not.
	for _, path := range []*gnmipb.Path{
		gnmitest.Path("ospf"),
		gnmitest.Path("ospf", "processes", "process[process-name=10]", "default-vrf", "adjacency-information", "neighbors"),
		gnmitest.Path("ospf", "processes", "process[process-name=10]", "default-vrf", "adjacency-information", "neighbors", "neighbor[interface-name=TenGigE0/0/0/3][neighbor-address=192.0.2.106]"),
	} {
		r := Normalize("xr1", &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
			Timestamp: 1000, Delete: []*gnmipb.Path{path},
		}}}, recv)
		if len(r.Observations) != 0 || r.Unmapped != 1 {
			t.Errorf("delete %v = %+v (unmapped %d), want no observation", path, r.Observations, r.Unmapped)
		}
	}
}
