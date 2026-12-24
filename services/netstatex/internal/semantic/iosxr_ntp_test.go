package semantic

import (
	"math"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func xrNTPResp(origin string, prefixElems []*gnmipb.PathElem, updates []*gnmipb.Update, deletes []*gnmipb.Path) *gnmipb.SubscribeResponse {
	var pfx *gnmipb.Path
	if origin != "" || prefixElems != nil {
		pfx = &gnmipb.Path{Origin: origin, Elem: prefixElems}
	}
	return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796536801000000000,
		Prefix:    pfx,
		Update:    updates,
		Delete:    deletes,
	}}}
}

func xrNTPNodeElem(keyName, node string) *gnmipb.PathElem {
	if node == "" {
		return &gnmipb.PathElem{Name: "node"}
	}
	return &gnmipb.PathElem{Name: "node", Key: map[string]string{keyName: node}}
}

func TestNormalizeIOSXRNTP_statusAndKeylessPeers(t *testing.T) {
	// Exact shape an N540 sends (Cisco-IOS-XR-ip-ntp-oper):
	// - multi-node status: 0/0/CPU0 (is-ntp-enabled=false) alongside 0/RP0/CPU0 (is-ntp-enabled=true, synced)
	// - keyless sequential peer-summary-info/peer-info-common/* for two peers without cross-peer bleeding
	statusUpdate := func(node, leaf string, val *gnmipb.TypedValue) *gnmipb.Update {
		return &gnmipb.Update{
			Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{
				{Name: "ntp"}, {Name: "nodes"}, xrNTPNodeElem("node", node),
				{Name: "status"}, {Name: leaf},
			}},
			Val: val,
		}
	}
	peerUpdate := func(node, leaf string, val *gnmipb.TypedValue) *gnmipb.Update {
		return &gnmipb.Update{
			Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{
				{Name: "ntp"}, {Name: "nodes"}, xrNTPNodeElem("node", node),
				{Name: "associations"}, {Name: "peer-summary-info"}, {Name: "peer-info-common"}, {Name: leaf},
			}},
			Val: val,
		}
	}

	resp := xrNTPResp("Cisco-IOS-XR-ip-ntp-oper", nil, []*gnmipb.Update{
		// Node 0/0/CPU0 (inactive standby linecard CPU)
		statusUpdate("0/0/CPU0", "is-ntp-enabled", ntpBoolVal(false)),
		statusUpdate("0/0/CPU0", "loop-filter-state", gnmitest.Str("ntp-loop-flt-uninit")),
		statusUpdate("0/0/CPU0", "sys-stratum", gnmitest.Uint(16)),
		// Node 0/RP0/CPU0 (active RP)
		statusUpdate("0/RP0/CPU0", "is-ntp-enabled", ntpBoolVal(true)),
		statusUpdate("0/RP0/CPU0", "loop-filter-state", gnmitest.Str("ntp-loop-flt-sync")),
		statusUpdate("0/RP0/CPU0", "sys-stratum", gnmitest.Uint(15)),
		statusUpdate("0/RP0/CPU0", "sys-offset", gnmitest.Str("0.015")),
		statusUpdate("0/RP0/CPU0", "sys-root-delay", gnmitest.Str("0.203")),
		statusUpdate("0/RP0/CPU0", "sys-root-dispersion", gnmitest.Str("9.96")),
		// Keyless Peer 1 (10.2.0.17)
		peerUpdate("0/RP0/CPU0", "address", gnmitest.Str("10.2.0.17")),
		peerUpdate("0/RP0/CPU0", "stratum", gnmitest.Uint(1)),
		peerUpdate("0/RP0/CPU0", "offset", gnmitest.Str("0.015")),
		peerUpdate("0/RP0/CPU0", "delay", gnmitest.Str("0.203")),
		peerUpdate("0/RP0/CPU0", "dispersion", gnmitest.Str("9.96")),
		peerUpdate("0/RP0/CPU0", "is-sys-peer", ntpBoolVal(true)),
		peerUpdate("0/RP0/CPU0", "reachability", gnmitest.Uint(255)),
		peerUpdate("0/RP0/CPU0", "status", gnmitest.Str("Cisco-IOS-XR-ip-ntp-oper:ntp-peer-status-active")),
		peerUpdate("0/RP0/CPU0", "host-poll", gnmitest.Uint(6)),
		// Keyless Peer 2 (10.2.0.18)
		peerUpdate("0/RP0/CPU0", "address", gnmitest.Str("10.2.0.18")),
		peerUpdate("0/RP0/CPU0", "stratum", gnmitest.Uint(2)),
		peerUpdate("0/RP0/CPU0", "offset", gnmitest.Str("-0.420")),
		peerUpdate("0/RP0/CPU0", "delay", gnmitest.Str("1.250")),
		peerUpdate("0/RP0/CPU0", "dispersion", gnmitest.Str("12.5")),
		peerUpdate("0/RP0/CPU0", "is-sys-peer", ntpBoolVal(false)),
		peerUpdate("0/RP0/CPU0", "reachability", gnmitest.Uint(63)),
		peerUpdate("0/RP0/CPU0", "status", gnmitest.Str("ntp-peer-status-configured")),
		peerUpdate("0/RP0/CPU0", "host-poll", gnmitest.Uint(6)),
	}, nil)

	r := Normalize("lab-xr-n540-02", resp, recv)
	// 9 status leaves + 1 leading NTPServersEntity reset for 0/RP0/CPU0 + 18 peer leaves = 28 obs.
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 28 {
		t.Fatalf("got %d obs, %d errs, %d unmapped; want 28 obs, 0 errs, 0 unmapped", len(r.Observations), r.DecodeErrors, r.Unmapped)
	}

	statusByNode := map[string]map[Field]Observation{}
	peersByKey := map[string]map[Field]Observation{}
	var peerResets []string
	for _, o := range r.Observations {
		if o.Domain != DomainNTP || o.Interface != "" {
			t.Fatalf("unexpected domain/interface on %+v", o)
		}
		node := o.Scope().Key
		if node == "" {
			t.Fatalf("missing Scope.Key (node) on %+v", o)
		}
		if o.Delete && o.Field == NTPServersEntity {
			peerResets = append(peerResets, node)
			continue
		}
		if o.NeighborKey == "" {
			if statusByNode[node] == nil {
				statusByNode[node] = map[Field]Observation{}
			}
			statusByNode[node][o.Field] = o
		} else {
			if node != "0/RP0/CPU0" {
				t.Fatalf("peer obs node = %q, want 0/RP0/CPU0", node)
			}
			if peersByKey[o.NeighborKey] == nil {
				peersByKey[o.NeighborKey] = map[Field]Observation{}
			}
			peersByKey[o.NeighborKey][o.Field] = o
		}
	}
	if len(peerResets) != 1 || peerResets[0] != "0/RP0/CPU0" {
		t.Fatalf("peerResets = %v, want [0/RP0/CPU0]", peerResets)
	}

	// Verify 0/0/CPU0 status.
	lc := statusByNode["0/0/CPU0"]
	if lc[NTPEnabled].Bool || lc[NTPSynced].Bool || lc[NTPSysStratum].Uint != 16 {
		t.Errorf("0/0/CPU0 status = %+v", lc)
	}

	// Verify 0/RP0/CPU0 status in canonical seconds.
	rp := statusByNode["0/RP0/CPU0"]
	if !rp[NTPEnabled].Bool || !rp[NTPSynced].Bool || rp[NTPSysStratum].Uint != 15 {
		t.Errorf("0/RP0/CPU0 status = %+v", rp)
	}
	if math.Abs(rp[NTPSysOffset].Float-0.000015) > 1e-12 {
		t.Errorf("NTPSysOffset = %g, want 0.000015", rp[NTPSysOffset].Float)
	}
	if math.Abs(rp[NTPSysRootDelay].Float-0.000203) > 1e-12 {
		t.Errorf("NTPSysRootDelay = %g, want 0.000203", rp[NTPSysRootDelay].Float)
	}
	if math.Abs(rp[NTPSysRootDispersion].Float-0.00996) > 1e-12 {
		t.Errorf("NTPSysRootDispersion = %g, want 0.00996", rp[NTPSysRootDispersion].Float)
	}

	// Verify Peer 1 and Peer 2 isolation (no cross-peer bleeding) and log2->seconds host-poll decoding.
	p1 := peersByKey["10.2.0.17"]
	if p1[NTPServerAddress].Str != "10.2.0.17" ||
		p1[NTPStratum].Uint != 1 ||
		math.Abs(p1[NTPOffset].Float-0.000015) > 1e-12 ||
		math.Abs(p1[NTPRootDelay].Float-0.000203) > 1e-12 ||
		math.Abs(p1[NTPRootDispersion].Float-0.00996) > 1e-12 ||
		!p1[NTPIsSysPeer].Bool ||
		p1[NTPReachability].Uint != 255 ||
		p1[NTPPeerStatus].Str != "ntp-peer-status-active" ||
		p1[NTPPollInterval].Uint != 64 {
		t.Errorf("peer 1 = %+v", p1)
	}

	p2 := peersByKey["10.2.0.18"]
	if p2[NTPServerAddress].Str != "10.2.0.18" ||
		p2[NTPStratum].Uint != 2 ||
		math.Abs(p2[NTPOffset].Float-(-0.000420)) > 1e-12 ||
		math.Abs(p2[NTPRootDelay].Float-0.001250) > 1e-12 ||
		math.Abs(p2[NTPRootDispersion].Float-0.0125) > 1e-12 ||
		p2[NTPIsSysPeer].Bool ||
		p2[NTPReachability].Uint != 63 ||
		p2[NTPPeerStatus].Str != "ntp-peer-status-configured" ||
		p2[NTPPollInterval].Uint != 64 {
		t.Errorf("peer 2 = %+v", p2)
	}
}

func TestNormalizeIOSXRNTP_edgeCasesAndDeletes(t *testing.T) {
	// 1. Mid-record address + repeated leaf triggers flush without losing pre-address leaves;
	//    direct leaf under peer-summary-info/<leaf>; node-name key; whitespace float strings;
	//    buffered peer with no address dropped safely into Unmapped; unmapped nested leaves.
	pfx := &gnmipb.Path{
		Origin: "Cisco-IOS-XR-ip-ntp-oper",
		Elem:   []*gnmipb.PathElem{{Name: "ntp"}, {Name: "nodes"}, xrNTPNodeElem("node-name", "0/RP0/CPU0")},
	}
	resp := xrNTPResp("Cisco-IOS-XR-ip-ntp-oper", pfx.Elem, []*gnmipb.Update{
		// Peer A: host-poll arrives BEFORE address!
		{Path: gnmitest.Path("associations", "peer-summary-info", "peer-info-common", "host-poll"), Val: gnmitest.Uint(6)},
		{Path: gnmitest.Path("associations", "peer-summary-info", "peer-info-common", "address"), Val: gnmitest.Str("10.0.0.1")},
		{Path: gnmitest.Path("associations", "peer-summary-info", "peer-info-common", "offset"), Val: gnmitest.Str(" 0.015 ")},
		// Peer B: host-poll repeats -> flushes Peer A cleanly; address arrives directly under peer-summary-info
		{Path: gnmitest.Path("associations", "peer-summary-info", "peer-info-common", "host-poll"), Val: gnmitest.Uint(7)},
		{Path: gnmitest.Path("associations", "peer-summary-info", "address"), Val: gnmitest.Str("10.0.0.2")},
		// Unmapped leaf on Peer B (direct and nested)
		{Path: gnmitest.Path("associations", "peer-summary-info", "time-since"), Val: gnmitest.Uint(10)},
		{Path: gnmitest.Path("associations", "peer-summary-info", "peer-info-common", "filter-details", "offset"), Val: gnmitest.Str("1.0")},
	}, nil)
	r := Normalize("xr1", resp, recv)
	// 1 leading NTPServersEntity reset + 5 peer leaves = 6 obs.
	if r.DecodeErrors != 0 || r.Unmapped != 2 || len(r.Observations) != 6 {
		t.Fatalf("edge peer grouping = %+v, want 6 obs 0 errs 2 unmapped", r)
	}
	if !r.Observations[0].Delete || r.Observations[0].Field != NTPServersEntity || r.Observations[0].Scope().Key != "0/RP0/CPU0" {
		t.Fatalf("obs[0] = %+v, want leading NTPServersEntity delete for 0/RP0/CPU0", r.Observations[0])
	}
	gotPoll := map[string]uint64{}
	for _, o := range r.Observations {
		if o.Field == NTPPollInterval {
			gotPoll[o.NeighborKey] = o.Uint
		}
		if o.Scope().Key != "0/RP0/CPU0" {
			t.Errorf("node = %q, want 0/RP0/CPU0", o.Scope().Key)
		}
	}
	if gotPoll["10.0.0.1"] != 64 || gotPoll["10.0.0.2"] != 128 {
		t.Fatalf("gotPoll = %v, want {10.0.0.1:64, 10.0.0.2:128}", gotPoll)
	}

	// 2. Buffered peer with NO address on node change and at end of notification -> dropped cleanly as Unmapped.
	noAddr := xrNTPResp("", nil, []*gnmipb.Update{
		{Path: gnmitest.Path("Cisco-IOS-XR-ip-ntp-oper:ntp", "nodes", "node[node=0/RP0/CPU0]", "associations", "peer-summary-info", "peer-info-common", "stratum"), Val: gnmitest.Uint(2)},
		{Path: gnmitest.Path("Cisco-IOS-XR-ip-ntp-oper:ntp", "nodes", "node[node=0/RP1/CPU0]", "associations", "peer-summary-info", "peer-info-common", "stratum"), Val: gnmitest.Uint(3)},
	}, nil)
	rna := Normalize("xr1", noAddr, recv)
	if len(rna.Observations) != 0 || rna.DecodeErrors != 0 || rna.Unmapped != 2 {
		t.Fatalf("addressless peers = %+v, want 0 obs 2 unmapped", rna)
	}

	// 3. Unmapped status/associations shapes & decode errors.
	bad := xrNTPResp("Cisco-IOS-XR-ip-ntp-oper", nil, []*gnmipb.Update{
		{Path: gnmitest.Path("other", "nodes", "node[node=0/RP0/CPU0]", "status", "is-ntp-enabled"), Val: ntpBoolVal(true)},
		{Path: gnmitest.Path("ntp", "wrong", "node[node=0/RP0/CPU0]", "status", "is-ntp-enabled"), Val: ntpBoolVal(true)},
		{Path: gnmitest.Path("ntp", "nodes", "wrong[node=0/RP0/CPU0]", "status", "is-ntp-enabled"), Val: ntpBoolVal(true)},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "status"), Val: gnmitest.Uint(1)},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "status", "sys-ref-id"), Val: gnmitest.Str("GPS")},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=]", "status", "is-ntp-enabled"), Val: ntpBoolVal(true)},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "other-sub", "x"), Val: gnmitest.Str("x")},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations", "peer-summary-info"), Val: gnmitest.Str("x")},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations", "other-list", "x"), Val: gnmitest.Str("x")},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "status", "is-ntp-enabled"), Val: gnmitest.Uint(1)},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "status", "loop-filter-state"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BytesVal{BytesVal: []byte{1}}}},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "status", "sys-stratum"), Val: gnmitest.Str("bad")},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "status", "sys-offset"), Val: gnmitest.Str("bad")},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations", "peer-summary-info", "peer-info-common", "address"), Val: gnmitest.Str("")},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations", "peer-summary-info", "peer-info-common", "stratum"), Val: gnmitest.Str("bad")},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations", "peer-summary-info", "peer-info-common", "offset"), Val: gnmitest.Str("bad")},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations", "peer-summary-info", "peer-info-common", "is-sys-peer"), Val: gnmitest.Uint(1)},
		{Path: gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations", "peer-summary-info", "peer-info-common", "status"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BytesVal{BytesVal: []byte{1}}}},
	}, nil)
	rb := Normalize("xr1", bad, recv)
	if len(rb.Observations) != 0 || rb.Unmapped != 10 || rb.DecodeErrors != 8 {
		t.Fatalf("bad = %+v, want 0 obs 10 unmapped 8 decode errors", rb)
	}

	// 4. Deletes on node, status, associations, status leaf, and container.
	dels := xrNTPResp("Cisco-IOS-XR-ip-ntp-oper", nil, nil, []*gnmipb.Path{
		gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]"),
		gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "status"),
		gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations"),
		gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "status", "sys-stratum"),
		gnmitest.Path("ntp", "nodes", "node"),
		gnmitest.Path("ntp", "nodes"),
		gnmitest.Path("ntp"),
		gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "other"),
		gnmitest.Path("other", "x"),
	})
	rd := Normalize("xr1", dels, recv)
	if rd.Unmapped != 2 || len(rd.Observations) != 7 {
		t.Fatalf("deletes = %+v, want 7 obs 2 unmapped", rd)
	}
	if o := rd.Observations[0]; !o.Delete || o.Domain != DomainNTP || o.Scope().Key != "0/RP0/CPU0" || o.Field != "" {
		t.Errorf("node delete = %+v", o)
	}
	if o := rd.Observations[3]; !o.Delete || o.Domain != DomainNTP || o.Scope().Key != "0/RP0/CPU0" || o.Field != NTPSysStratum {
		t.Errorf("leaf delete = %+v", o)
	}
	if o := rd.Observations[4]; !o.Delete || o.Domain != DomainNTP || o.Extra != nil || o.Field != "" {
		t.Errorf("container delete = %+v", o)
	}
}

func TestNormalizeIOSXRNTP_subcontainerDeleteMarkersDistinct(t *testing.T) {
	dels := xrNTPResp("Cisco-IOS-XR-ip-ntp-oper", nil, nil, []*gnmipb.Path{
		gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]"),
		gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "status"),
		gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations"),
		gnmitest.Path("ntp", "nodes", "node[node=0/RP0/CPU0]", "associations", "peer-summary-info"),
	})
	rd := Normalize("xr1", dels, recv)
	if rd.DecodeErrors != 0 || rd.Unmapped != 0 || len(rd.Observations) != 4 {
		t.Fatalf("subcontainer deletes = %+v, want 4 obs", rd)
	}
	nodeDel, statusDel, assocDel, psiDel := rd.Observations[0], rd.Observations[1], rd.Observations[2], rd.Observations[3]
	if nodeDel.Field != "" || nodeDel.Scope().Key != "0/RP0/CPU0" {
		t.Fatalf("node delete = %+v, want Field=\"\" Scope.Key=0/RP0/CPU0", nodeDel)
	}
	if statusDel.Field != NTPSysEntity || statusDel.Scope().Key != "0/RP0/CPU0" {
		t.Fatalf("status delete = %+v, want Field=%q and Scope.Key=0/RP0/CPU0", statusDel, NTPSysEntity)
	}
	if assocDel.Field != NTPServersEntity || assocDel.Scope().Key != "0/RP0/CPU0" {
		t.Fatalf("associations delete = %+v, want Field=%q and Scope.Key=0/RP0/CPU0", assocDel, NTPServersEntity)
	}
	if psiDel.Field != NTPServersEntity || psiDel.Scope().Key != "0/RP0/CPU0" {
		t.Fatalf("peer-summary-info delete = %+v, want Field=%q", psiDel, NTPServersEntity)
	}
}

func TestNormalizeIOSXRNTP_hostPollLog2BoundsAndEmptyAssociationsReset(t *testing.T) {
	pfx := []*gnmipb.PathElem{
		{Name: "ntp"}, {Name: "nodes"}, xrNTPNodeElem("node", "0/RP0/CPU0"), {Name: "associations"},
	}
	// host-poll 0 -> 0, 10 -> 1024, 31 -> decode error.
	resp := xrNTPResp("Cisco-IOS-XR-ip-ntp-oper", pfx, []*gnmipb.Update{
		{Path: gnmitest.Path("peer-summary-info", "peer-info-common", "address"), Val: gnmitest.Str("10.0.0.1")},
		{Path: gnmitest.Path("peer-summary-info", "peer-info-common", "host-poll"), Val: gnmitest.Uint(0)},
		{Path: gnmitest.Path("peer-summary-info", "peer-info-common", "address"), Val: gnmitest.Str("10.0.0.2")},
		{Path: gnmitest.Path("peer-summary-info", "peer-info-common", "host-poll"), Val: gnmitest.Uint(10)},
		{Path: gnmitest.Path("peer-summary-info", "peer-info-common", "address"), Val: gnmitest.Str("10.0.0.3")},
		{Path: gnmitest.Path("peer-summary-info", "peer-info-common", "host-poll"), Val: gnmitest.Uint(31)},
	}, nil)
	r := Normalize("xr1", resp, recv)
	if r.DecodeErrors != 1 || r.Unmapped != 0 {
		t.Fatalf("host-poll bounds = %+v, want 1 decode error and 0 unmapped", r)
	}
	got := map[string]uint64{}
	for _, o := range r.Observations {
		if o.Field == NTPPollInterval {
			got[o.NeighborKey] = o.Uint
		}
	}
	if got["10.0.0.1"] != 0 || got["10.0.0.2"] != 1024 {
		t.Fatalf("got host-poll = %v, want {10.0.0.1:0, 10.0.0.2:1024}", got)
	}
	if _, ok := got["10.0.0.3"]; ok {
		t.Fatalf("out-of-range host-poll=31 should not emit observation: %v", got)
	}

	// Empty associations notification (only container leaves is-ntp-enabled & sys-leap) still emits
	// one NTPServersEntity reset so removed peers clear cleanly.
	emptyResp := xrNTPResp("Cisco-IOS-XR-ip-ntp-oper", pfx, []*gnmipb.Update{
		{Path: gnmitest.Path("is-ntp-enabled"), Val: ntpBoolVal(true)},
		{Path: gnmitest.Path("sys-leap"), Val: gnmitest.Str("ntp-leap-not-in-sync")},
	}, nil)
	re := Normalize("xr1", emptyResp, recv)
	if re.DecodeErrors != 0 || re.Unmapped != 2 || len(re.Observations) != 1 {
		t.Fatalf("empty associations = %+v, want 1 reset obs, 2 unmapped, 0 errs", re)
	}
	if o := re.Observations[0]; !o.Delete || o.Field != NTPServersEntity || o.Scope().Key != "0/RP0/CPU0" {
		t.Fatalf("empty associations obs = %+v, want Delete NTPServersEntity 0/RP0/CPU0", o)
	}
}
