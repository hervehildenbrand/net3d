package semantic

import (
	"slices"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestDomainPipeline_registeredInDomainsAndMetrics(t *testing.T) {
	dom, ok := ValidDomain("pipeline")
	if !ok || dom != DomainPipeline {
		t.Fatalf("ValidDomain(\"pipeline\") = (%q, %v), want (%q, true)", dom, ok, DomainPipeline)
	}
	if !slices.Contains(AllDomains(), DomainPipeline) {
		t.Fatalf("AllDomains() missing DomainPipeline")
	}
	for _, want := range []struct {
		name string
		unit string
	}{
		{"pipeline.drops", "drops"},
		{"pipeline.resources", "resources"},
	} {
		m, ok := Lookup(want.name)
		if !ok {
			t.Fatalf("Lookup(%q) = false, want true", want.name)
		}
		if m.Domain != DomainPipeline || m.Kind != "object" || m.Unit != want.unit || m.Description == "" {
			t.Fatalf("Lookup(%q) = %+v, want domain=pipeline kind=object unit=%s", want.name, m, want.unit)
		}
	}
	expanded, err := Expand([]string{"pipeline.*"})
	if err != nil || !slices.Equal(expanded, []string{"pipeline.drops", "pipeline.resources"}) {
		t.Fatalf("Expand(pipeline.*) = (%v, %v), want ([pipeline.drops pipeline.resources], nil)", expanded, err)
	}
}

func TestNormalize_pipeline_openConfigAndNativeFixtures(t *testing.T) {
	// Replay all 4 hardware pipeline captures.
	for _, tc := range []struct {
		platform string
		device   string
		wantMin  int
	}{
		{"eos-4.34.0F", "eos-ref", 10},
		{"cisco-iosxr-25.2.2", "xr-ref", 3},
		{"juniper-junos-23.4R2-S4.11", "mx-ref", 15},
		{"juniper-junos-evo-24.4R2-S4.11", "ptx-ref", 15},
	} {
		obs, _, _, errs := normalizeAll(t, tc.platform, tc.device, "pipeline.json")
		if errs != 0 {
			t.Fatalf("%s pipeline.json: DecodeErrors = %d, want 0", tc.platform, errs)
		}
		if len(obs) < tc.wantMin {
			t.Fatalf("%s pipeline.json: len(obs) = %d, want >= %d", tc.platform, len(obs), tc.wantMin)
		}
		for _, o := range obs {
			if o.Domain != DomainPipeline {
				t.Fatalf("%s pipeline.json: unexpected domain %q on %+v", tc.platform, o.Domain, o)
			}
			if o.Interface == "" || o.NeighborKey == "" || o.Extra != nil {
				t.Fatalf("%s pipeline.json: unexpected metadata on %+v", tc.platform, o)
			}
		}
	}

	// Verify MX204 fixture produces both OC drops and Junos native NPU memory resources.
	mxObs, _, _, _ := normalizeAll(t, "juniper-junos-23.4R2-S4.11", "mx-ref", "pipeline.json")
	var seenNoRoute, seenEdmemUsed, seenEdmemUtil bool
	for _, o := range mxObs {
		switch {
		case o.Field == PipelineDropCounter && o.NeighborKey == "no_route" && o.Interface == "FPC0:NPU0":
			seenNoRoute = true
		case o.Field == PipelineResourceUsed && o.NeighborKey == "npu_edmem" && o.Interface == "FPC0:NPU0":
			seenEdmemUsed = true
		case o.Field == PipelineResourceUtilPct && o.NeighborKey == "npu_edmem" && o.Interface == "FPC0:NPU0":
			seenEdmemUtil = true
		}
	}
	if !seenNoRoute || !seenEdmemUsed || !seenEdmemUtil {
		t.Fatalf("MX204 pipeline.json: noRoute=%v edmemUsed=%v edmemUtil=%v, want all true", seenNoRoute, seenEdmemUsed, seenEdmemUtil)
	}

	// Verify synthetic OC errors, fabric, control-plane, utilization, and entity delete.
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "pipeline-counters", "drop", "state", "urpf-fail"), Val: gnmitest.Uint(11)},
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "pipeline-counters", "errors", "lookup-block", "state", "parity-error"), Val: gnmitest.Uint(2)},
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "pipeline-counters", "control-plane-traffic", "state", "dropped-aggregate"), Val: gnmitest.Uint(99)},
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "pipeline-counters", "drop", "fabric-block", "state", "fabric-drops"), Val: gnmitest.Uint(5)},
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "utilization", "resources", "resource[name=ipv4-lpm]", "state", "used"), Val: gnmitest.Uint(4000)},
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "utilization", "resources", "resource[name=ipv4-lpm]", "state", "max-limit"), Val: gnmitest.Uint(10000)},
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "utilization", "resources", "resource[name=ipv4-lpm]", "state", "used-percent"), Val: gnmitest.Uint(40)},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("components", "component[name=IC0]", "integrated-circuit"),
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 8 {
		t.Fatalf("synthetic OC pipeline = %+v, want 8 obs 0 errs 0 unmapped", r)
	}
	var gotDrop, gotErr, gotCP, gotFab, gotUsed, gotMax, gotUtil, gotDel bool
	for _, o := range r.Observations {
		switch {
		case o.Delete && o.Field == PipelineComponentEntity && o.Interface == "IC0":
			gotDel = true
		case o.Field == PipelineDropCounter && o.NeighborKey == "urpf_fail" && o.Uint == 11:
			gotDrop = true
		case o.Field == PipelineErrorCounter && o.NeighborKey == "lookup_parity_error" && o.Uint == 2:
			gotErr = true
		case o.Field == PipelineControlPlaneCounter && o.NeighborKey == "cp_dropped_pkts" && o.Uint == 99:
			gotCP = true
		case o.Field == PipelineFabricCounter && o.NeighborKey == "fabric_drop" && o.Uint == 5:
			gotFab = true
		case o.Field == PipelineResourceUsed && o.NeighborKey == "ipv4_lpm" && o.Uint == 4000:
			gotUsed = true
		case o.Field == PipelineResourceMax && o.NeighborKey == "ipv4_lpm" && o.Uint == 10000:
			gotMax = true
		case o.Field == PipelineResourceUtilPct && o.NeighborKey == "ipv4_lpm" && o.Float == 40:
			gotUtil = true
		}
	}
	if !gotDrop || !gotErr || !gotCP || !gotFab || !gotUsed || !gotMax || !gotUtil || !gotDel {
		t.Fatalf("missing synthetic obs: drop=%v err=%v cp=%v fab=%v used=%v max=%v util=%v del=%v",
			gotDrop, gotErr, gotCP, gotFab, gotUsed, gotMax, gotUtil, gotDel)
	}
}

func TestNormalize_pipeline_siblingBlocksDoNotCollide(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "pipeline-counters", "drop", "lookup-block", "state", "in-drops"), Val: gnmitest.Uint(10)},
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "pipeline-counters", "drop", "queueing-block", "state", "in-drops"), Val: gnmitest.Uint(20)},
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "pipeline-counters", "errors", "lookup-block", "state", "parity-error"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "pipeline-counters", "errors", "queueing-block", "state", "parity-error"), Val: gnmitest.Uint(3)},
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 4 {
		t.Fatalf("sibling blocks = %+v, want 4 obs 0 errs 0 unmapped", r)
	}
	got := map[string]uint64{}
	for _, o := range r.Observations {
		got[o.NeighborKey] = o.Uint
	}
	if got["lookup_in_drops"] != 10 || got["queueing_in_drops"] != 20 ||
		got["lookup_parity_error"] != 1 || got["queueing_parity_error"] != 3 {
		t.Fatalf("sibling block keys collided: %+v", got)
	}
}

func TestNormalize_pipeline_unallowlistedLeafRejected(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "pipeline-counters", "drop", "state", "vendor-custom-mystery-drop"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "pipeline-counters", "errors", "state", "unknown-silicon-bitflip"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("components", "component[name=IC0]", "integrated-circuit", "utilization", "resources", "resource[name=UnboundedVendorTable/42]", "state", "used"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("components", "component[name=FPC0:NPU0]", "properties", "property[name=mem-util-counters-counter-0-test-bytes-allocated]", "state", "value"), Val: gnmitest.Uint(1)},
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 0 || r.Unmapped != 4 {
		t.Fatalf("unallowlisted pipeline = %+v, want 0 obs, 0 errs, 4 unmapped", r)
	}

	// Unknown IOS-XR DPA trap-string must also count as Unmapped (never unbounded label).
	pfx := gnmitest.Path("dpa", "stats", "nodes", "node[node-name=0/0/CPU0]", "npu-numbers", "npu-number[npu-id=0]", "display", "trap-ids", "trap-id[trap-id=999]")
	pfx.Origin = "Cisco-IOS-XR-fretta-bcm-dpa-npu-stats-oper"
	xrResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Prefix:    pfx,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("trap-string"), Val: gnmitest.Str("RxTrapUnboundedDebugVendorSpecific")},
			{Path: gnmitest.Path("packet-dropped"), Val: gnmitest.Uint(42)},
		},
	}}}
	xrRes := Normalize("xr1", xrResp, recv)
	if xrRes.DecodeErrors != 0 || len(xrRes.Observations) != 0 || xrRes.Unmapped == 0 {
		t.Fatalf("unallowlisted XR trap = %+v, want 0 obs, 0 errs, >0 unmapped", xrRes)
	}
}

func TestNormalize_pipeline_doesNotStealHardwareOrOptics(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1796662200000000000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("components", "component[name=Chassis]", "state", "type"), Val: gnmitest.Str("CHASSIS")},
			{Path: gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "state", "present"), Val: gnmitest.Str("PRESENT")},
			{Path: gnmitest.Path("components", "component[name=PSU1]", "power-supply", "state", "output-power"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: 120.5}}},
			{Path: gnmitest.Path("components", "component[name=Fan1]", "fan", "state", "speed"), Val: gnmitest.Uint(4500)},
			{Path: gnmitest.Path("components", "component[name=CPU0]", "cpu", "utilization", "state", "instant"), Val: gnmitest.Uint(22)},
		},
	}}}
	r := Normalize("r1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 5 {
		t.Fatalf("non-pipeline components = %+v, want 5 obs 0 errs 0 unmapped", r)
	}
	wantDomains := map[string]Domain{
		"Chassis":   DomainHardware,
		"Ethernet1": DomainOptics,
		"PSU1":      DomainHardware,
		"Fan1":      DomainHardware,
		"CPU0":      DomainResources,
	}
	for _, o := range r.Observations {
		if want := wantDomains[o.Interface]; o.Domain != want {
			t.Errorf("component %s classified into %q, want %q", o.Interface, o.Domain, want)
		}
	}
}
