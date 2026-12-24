package semantic

import (
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func resourcesUpdateResp(origin string, prefixElems []*gnmipb.PathElem, updates []*gnmipb.Update, deletes []*gnmipb.Path) *gnmipb.SubscribeResponse {
	var prefix *gnmipb.Path
	if origin != "" || prefixElems != nil {
		prefix = &gnmipb.Path{Origin: origin, Elem: prefixElems}
	}
	return &gnmipb.SubscribeResponse{
		Response: &gnmipb.SubscribeResponse_Update{
			Update: &gnmipb.Notification{
				Timestamp: 1796536801000000000,
				Prefix:    prefix,
				Update:    updates,
				Delete:    deletes,
			},
		},
	}
}

func cpuElem(index string) *gnmipb.PathElem {
	if index == "" {
		return &gnmipb.PathElem{Name: "cpu"}
	}
	return &gnmipb.PathElem{Name: "cpu", Key: map[string]string{"index": index}}
}

func nodeElem(nodeName string) *gnmipb.PathElem {
	if nodeName == "" {
		return &gnmipb.PathElem{Name: "node"}
	}
	return &gnmipb.PathElem{Name: "node", Key: map[string]string{"node-name": nodeName}}
}

func compElem(compName string) *gnmipb.PathElem {
	if compName == "" {
		return &gnmipb.PathElem{Name: "component"}
	}
	return &gnmipb.PathElem{Name: "component", Key: map[string]string{"name": compName}}
}

func pathElemsNamed(names ...string) []*gnmipb.PathElem {
	out := make([]*gnmipb.PathElem, len(names))
	for i, n := range names {
		out[i] = &gnmipb.PathElem{Name: n}
	}
	return out
}

func TestDomainResources_registeredInDomainsAndMetrics(t *testing.T) {
	dom, ok := ValidDomain("resources")
	if !ok || dom != DomainResources {
		t.Fatalf("ValidDomain(\"resources\") = (%q, %v), want (%q, true)", dom, ok, DomainResources)
	}
	found := false
	for _, d := range AllDomains() {
		if d == DomainResources {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("DomainResources missing from AllDomains(): %v", AllDomains())
	}

	wantMeta := map[string]struct {
		kind string
		unit string
	}{
		"resources.cpu":    {kind: "object", unit: "cpu"},
		"resources.memory": {kind: "object", unit: "memory"},
	}
	for name, want := range wantMeta {
		m, ok := Lookup(name)
		if !ok {
			t.Fatalf("Lookup(%q) = false, want true", name)
		}
		if m.Domain != DomainResources || m.Kind != want.kind || m.Unit != want.unit {
			t.Fatalf("Lookup(%q) = {Domain:%q Kind:%q Unit:%q}, want {Domain:%q Kind:%q Unit:%q}",
				name, m.Domain, m.Kind, m.Unit, DomainResources, want.kind, want.unit)
		}
	}
	if exp, err := Expand([]string{"resources.*"}); err != nil || len(exp) != 2 || exp[0] != "resources.cpu" || exp[1] != "resources.memory" {
		t.Fatalf("Expand([resources.*]) = (%v, %v), want ([resources.cpu resources.memory], nil)", exp, err)
	}
}

func TestNormalize_resources_ocSystemCPUs(t *testing.T) {
	// Test all 8 OC CPU buckets x 4 stats across numeric ("0", "23") and "ALL" keys,
	// with uintVal, intVal, floatVal, doubleVal, stringVal, and jsonIetfVal encodings.
	buckets := []struct {
		ocName string
		fields [4]Field
	}{
		{"total", [4]Field{CPUTotalInstant, CPUTotalAvg, CPUTotalMin, CPUTotalMax}},
		{"user", [4]Field{CPUUserInstant, CPUUserAvg, CPUUserMin, CPUUserMax}},
		{"kernel", [4]Field{CPUKernelInstant, CPUKernelAvg, CPUKernelMin, CPUKernelMax}},
		{"idle", [4]Field{CPUIdleInstant, CPUIdleAvg, CPUIdleMin, CPUIdleMax}},
		{"wait", [4]Field{CPUWaitInstant, CPUWaitAvg, CPUWaitMin, CPUWaitMax}},
		{"nice", [4]Field{CPUNiceInstant, CPUNiceAvg, CPUNiceMin, CPUNiceMax}},
		{"software-interrupt", [4]Field{CPUSoftIRQInstant, CPUSoftIRQAvg, CPUSoftIRQMin, CPUSoftIRQMax}},
		{"hardware-interrupt", [4]Field{CPUHardIRQInstant, CPUHardIRQAvg, CPUHardIRQMin, CPUHardIRQMax}},
	}
	stats := []string{"instant", "avg", "min", "max"}

	var updates []*gnmipb.Update
	wantByKeyField := map[string]map[Field]float64{
		"0":   {},
		"ALL": {},
	}
	for bIdx, b := range buckets {
		for sIdx, stat := range stats {
			v0 := float64(bIdx*4 + sIdx + 1)
			updates = append(updates, &gnmipb.Update{
				Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{
					{Name: "system"}, {Name: "cpus"}, cpuElem("0"), {Name: "state"}, {Name: b.ocName}, {Name: stat},
				}},
				Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: uint64(v0)}},
			})
			wantByKeyField["0"][b.fields[sIdx]] = v0

			vAll := v0 + 0.5
			updates = append(updates, &gnmipb.Update{
				Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{
					{Name: "system"}, {Name: "cpus"}, cpuElem("ALL"), {Name: "state"}, {Name: b.ocName}, {Name: stat},
				}},
				Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: vAll}},
			})
			wantByKeyField["ALL"][b.fields[sIdx]] = vAll
		}
	}

	// Prefix-joined core 23 + EVO idle/max=110 quirk + unmapped siblings (index, min-time, max-time, interval).
	prefixResp := resourcesUpdateResp(
		"openconfig",
		[]*gnmipb.PathElem{{Name: "system"}, {Name: "cpus"}, cpuElem("23"), {Name: "state"}},
		[]*gnmipb.Update{
			{Path: &gnmipb.Path{Elem: pathElemsNamed("total", "instant")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: 42}}},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("idle", "max")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 110}}},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("user", "avg")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonIetfVal{JsonIetfVal: []byte("12.5")}}},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("kernel", "min")}, Val: gnmitest.Str("3")},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("index")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 23}}},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("total", "min-time")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 100}}},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("total", "interval")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 30000000000}}},
		},
		nil,
	)

	res := Normalize("evo1", resourcesUpdateResp("", nil, updates, nil), recv)
	if res.DecodeErrors != 0 || res.Unmapped != 0 || len(res.Observations) != 64 {
		t.Fatalf("full OC CPUs = %d obs, unmapped=%d errs=%d", len(res.Observations), res.Unmapped, res.DecodeErrors)
	}
	for _, o := range res.Observations {
		if o.Domain != DomainResources || o.Interface != "" || o.Extra != nil {
			t.Fatalf("unexpected metadata on CPU obs: %+v", o)
		}
		want, ok := wantByKeyField[o.NeighborKey][o.Field]
		if !ok || o.Float != want {
			t.Fatalf("cpu[%s] %s = %v, want %v", o.NeighborKey, o.Field, o.Float, want)
		}
		delete(wantByKeyField[o.NeighborKey], o.Field)
	}
	for k, rem := range wantByKeyField {
		if len(rem) != 0 {
			t.Fatalf("cpu[%s] missing fields: %v", k, rem)
		}
	}

	pr := Normalize("evo1", prefixResp, recv)
	if pr.DecodeErrors != 0 || pr.Unmapped != 3 || len(pr.Observations) != 4 {
		t.Fatalf("prefix CPUs = %d obs, unmapped=%d errs=%d: %+v", len(pr.Observations), pr.Unmapped, pr.DecodeErrors, pr.Observations)
	}
	got23 := map[Field]float64{}
	for _, o := range pr.Observations {
		if o.Domain != DomainResources || o.NeighborKey != "23" || o.Interface != "" || o.Extra != nil {
			t.Fatalf("unexpected prefix CPU obs: %+v", o)
		}
		got23[o.Field] = o.Float
	}
	if got23[CPUTotalInstant] != 42 || got23[CPUIdleMax] != 110 || got23[CPUUserAvg] != 12.5 || got23[CPUKernelMin] != 3 {
		t.Fatalf("cpu[23] values = %+v", got23)
	}

	// Deletes (entity, state container, leaf) + decode error + missing index key.
	errAndDel := resourcesUpdateResp(
		"",
		nil,
		[]*gnmipb.Update{
			{Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "cpus"}, cpuElem("0"), {Name: "state"}, {Name: "total"}, {Name: "instant"}}}, Val: gnmitest.Str("bad-pct")},
			{Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "cpus"}, cpuElem(""), {Name: "state"}, {Name: "total"}, {Name: "instant"}}}, Val: gnmitest.Uint(5)},
		},
		[]*gnmipb.Path{
			{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "cpus"}, cpuElem("0")}},
			{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "cpus"}, cpuElem("ALL"), {Name: "state"}}},
			{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "cpus"}, cpuElem("1"), {Name: "state"}, {Name: "total"}, {Name: "instant"}}},
		},
	)
	ed := Normalize("evo1", errAndDel, recv)
	if ed.DecodeErrors != 1 || ed.Unmapped != 1 || len(ed.Observations) != 3 {
		t.Fatalf("CPU err/del = %d obs, unmapped=%d errs=%d: %+v", len(ed.Observations), ed.Unmapped, ed.DecodeErrors, ed.Observations)
	}
	wantDel := []struct {
		key   string
		field Field
	}{
		{"0", ""},
		{"ALL", ""},
		{"1", CPUTotalInstant},
	}
	for i, w := range wantDel {
		o := ed.Observations[i]
		if !o.Delete || o.Domain != DomainResources || o.NeighborKey != w.key || o.Field != w.field || o.Interface != "" {
			t.Fatalf("delete[%d] = %+v, want key=%q field=%q", i, o, w.key, w.field)
		}
	}
}

func TestNormalize_resources_ocSystemMemory(t *testing.T) {
	// Full 4-leaf memory update (Junos / EVO / EOS 4.34) + EOS 4.28 partial (physical + reserved only).
	full := resourcesUpdateResp(
		"",
		pathElemsNamed("system", "memory", "state"),
		[]*gnmipb.Update{
			{Path: &gnmipb.Path{Elem: pathElemsNamed("physical")}, Val: gnmitest.Uint(34359738368)},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("reserved")}, Val: gnmitest.Uint(1073741824)},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("used")}, Val: gnmitest.Uint(12884901888)},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("free")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonIetfVal{JsonIetfVal: []byte(`"21474836480"`)}}},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("available")}, Val: gnmitest.Uint(1)}, // unmapped sibling
		},
		nil,
	)
	r := Normalize("ptx1", full, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 1 || len(r.Observations) != 4 {
		t.Fatalf("full memory = %d obs, unmapped=%d errs=%d", len(r.Observations), r.Unmapped, r.DecodeErrors)
	}
	got := map[Field]uint64{}
	for _, o := range r.Observations {
		if o.Domain != DomainResources || o.Interface != "" || o.NeighborKey != "" || o.Extra != nil {
			t.Fatalf("unexpected memory obs metadata: %+v", o)
		}
		got[o.Field] = o.Uint
	}
	if got[MemPhysical] != 34359738368 || got[MemReserved] != 1073741824 || got[MemUsed] != 12884901888 || got[MemFree] != 21474836480 {
		t.Fatalf("memory values = %+v", got)
	}

	// EOS 4.28: physical + reserved only.
	eos428 := resourcesUpdateResp(
		"",
		nil,
		[]*gnmipb.Update{
			{Path: gnmitest.Path("system", "memory", "state", "physical"), Val: gnmitest.Uint(4294967296)},
			{Path: gnmitest.Path("system", "memory", "state", "reserved"), Val: gnmitest.Uint(536870912)},
		},
		nil,
	)
	r428 := Normalize("oob501", eos428, recv)
	if r428.DecodeErrors != 0 || r428.Unmapped != 0 || len(r428.Observations) != 2 {
		t.Fatalf("eos428 memory = %+v", r428)
	}
	if r428.Observations[0].Field != MemPhysical || r428.Observations[0].Uint != 4294967296 ||
		r428.Observations[1].Field != MemReserved || r428.Observations[1].Uint != 536870912 {
		t.Fatalf("eos428 obs = %+v", r428.Observations)
	}

	// Decode error + deletes.
	badAndDel := resourcesUpdateResp(
		"",
		nil,
		[]*gnmipb.Update{
			{Path: gnmitest.Path("system", "memory", "state", "used"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: -5}}},
		},
		[]*gnmipb.Path{
			gnmitest.Path("system", "memory"),
			gnmitest.Path("system", "memory", "state"),
			gnmitest.Path("system", "memory", "state", "used"),
		},
	)
	bd := Normalize("eos1", badAndDel, recv)
	if bd.DecodeErrors != 1 || bd.Unmapped != 0 || len(bd.Observations) != 3 {
		t.Fatalf("memory bad/del = %+v", bd)
	}
	if !bd.Observations[0].Delete || bd.Observations[0].Field != "" ||
		!bd.Observations[1].Delete || bd.Observations[1].Field != "" ||
		!bd.Observations[2].Delete || bd.Observations[2].Field != MemUsed {
		t.Fatalf("memory deletes = %+v", bd.Observations)
	}
}

func TestNormalize_resources_ocComponentCPUAndDisjointness(t *testing.T) {
	// Test EOS "CPU0", IOS-XR "0/RP0", Junos MX "CPU0:CORE0", Junos EVO "RE0:CPU0".
	vendors := []struct {
		comp string
		vals [4]float64
	}{
		{"CPU0", [4]float64{15, 14, 5, 30}},
		{"0/RP0", [4]float64{22, 20, 10, 45}},
		{"CPU0:CORE0", [4]float64{8, 7.5, 2, 19}},
		{"RE0:CPU0", [4]float64{11.2, 10.1, 4.0, 28.0}},
	}
	var updates []*gnmipb.Update
	for _, v := range vendors {
		for i, stat := range []string{"instant", "avg", "min", "max"} {
			updates = append(updates, &gnmipb.Update{
				Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{
					{Name: "components"}, compElem(v.comp), {Name: "cpu"}, {Name: "utilization"}, {Name: "state"}, {Name: stat},
				}},
				Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: v.vals[i]}},
			})
		}
	}
	// Add unmapped sibling under utilization/state + bad value + missing component name.
	updates = append(updates,
		&gnmipb.Update{
			Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "components"}, compElem("CPU0"), {Name: "cpu"}, {Name: "utilization"}, {Name: "state"}, {Name: "min-time"}}},
			Val:  gnmitest.Uint(123),
		},
		&gnmipb.Update{
			Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "components"}, compElem("CPU0"), {Name: "cpu"}, {Name: "utilization"}, {Name: "state"}, {Name: "instant"}}},
			Val:  gnmitest.Str("bad"),
		},
		&gnmipb.Update{
			Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "components"}, compElem(""), {Name: "cpu"}, {Name: "utilization"}, {Name: "state"}, {Name: "instant"}}},
			Val:  gnmitest.Uint(5),
		},
	)

	res := Normalize("dev1", resourcesUpdateResp("", nil, updates, nil), recv)
	if res.Unmapped != 2 || res.DecodeErrors != 1 || len(res.Observations) != 16 {
		t.Fatalf("component CPU = %d obs, unmapped=%d errs=%d", len(res.Observations), res.Unmapped, res.DecodeErrors)
	}
	byComp := map[string]map[Field]float64{}
	for _, o := range res.Observations {
		if o.Domain != DomainResources || o.NeighborKey != "" || o.Extra != nil {
			t.Fatalf("unexpected component CPU metadata: %+v", o)
		}
		if byComp[o.Interface] == nil {
			byComp[o.Interface] = map[Field]float64{}
		}
		byComp[o.Interface][o.Field] = o.Float
	}
	for _, v := range vendors {
		got := byComp[v.comp]
		if got[CompCPUInstant] != v.vals[0] || got[CompCPUAvg] != v.vals[1] || got[CompCPUMin] != v.vals[2] || got[CompCPUMax] != v.vals[3] {
			t.Fatalf("component %s CPU = %+v, want %v", v.comp, got, v.vals)
		}
	}

	// Verify direct disjointness between classifyHardwareComponent, classifyOpticsComponent, and classifyComponentCPU.
	cpuElems := []*gnmipb.PathElem{{Name: "components"}, compElem("CPU0"), {Name: "cpu"}, {Name: "utilization"}, {Name: "state"}, {Name: "instant"}}
	if o, ok := classifyHardwareComponent(cpuElems); ok {
		t.Fatalf("classifyHardwareComponent unexpectedly matched component CPU path: %+v", o)
	}
	if o, ok := classifyOpticsComponent(cpuElems); ok {
		t.Fatalf("classifyOpticsComponent unexpectedly matched component CPU path: %+v", o)
	}
	if o, ok := classifyComponentCPU(cpuElems); !ok || o.Domain != DomainResources || o.Interface != "CPU0" || o.Field != CompCPUInstant {
		t.Fatalf("classifyComponentCPU = (%+v, %v), want DomainResources CPU0 CompCPUInstant", o, ok)
	}

	// Mixed notification across hardware, optics, system, alarms, and resources + component/cpu deletes.
	mixed := resourcesUpdateResp(
		"",
		nil,
		[]*gnmipb.Update{
			{Path: gnmitest.Path("components", "component[name=Chassis]", "state", "type"), Val: gnmitest.Str("openconfig-platform-types:CHASSIS")},
			{Path: gnmitest.Path("components", "component[name=Ethernet1]", "transceiver", "state", "present"), Val: gnmitest.Str("PRESENT")},
			{Path: gnmitest.Path("components", "component[name=CPU0]", "cpu", "utilization", "state", "instant"), Val: gnmitest.Uint(17)},
			{Path: gnmitest.Path("system", "state", "hostname"), Val: gnmitest.Str("r1")},
			{Path: gnmitest.Path("system", "alarms", "alarm[id=A1]", "state", "severity"), Val: gnmitest.Str("MAJOR")},
			{Path: gnmitest.Path("system", "cpus", "cpu[index=0]", "state", "total", "instant"), Val: gnmitest.Uint(21)},
			{Path: gnmitest.Path("system", "memory", "state", "physical"), Val: gnmitest.Uint(1024)},
		},
		[]*gnmipb.Path{
			gnmitest.Path("components", "component[name=Ethernet1]"),
			gnmitest.Path("components", "component[name=CPU0]", "cpu"),
			gnmitest.Path("components", "component[name=CPU0]", "cpu", "utilization", "state"),
			gnmitest.Path("components", "component[name=CPU0]", "cpu", "utilization", "state", "instant"),
		},
	)
	mr := Normalize("dev1", mixed, recv)
	if mr.DecodeErrors != 0 || mr.Unmapped != 0 || len(mr.Observations) != 11 {
		t.Fatalf("mixed = %d obs, unmapped=%d errs=%d: %+v", len(mr.Observations), mr.Unmapped, mr.DecodeErrors, mr.Observations)
	}
	if mr.Observations[0].Domain != DomainHardware ||
		mr.Observations[1].Domain != DomainOptics ||
		mr.Observations[2].Domain != DomainResources || mr.Observations[2].Field != CompCPUInstant ||
		mr.Observations[3].Domain != DomainSystem ||
		mr.Observations[4].Domain != DomainAlarms ||
		mr.Observations[5].Domain != DomainResources || mr.Observations[5].Field != CPUTotalInstant ||
		mr.Observations[6].Domain != DomainResources || mr.Observations[6].Field != MemPhysical {
		t.Fatalf("mixed update domains unexpected: %+v", mr.Observations[:7])
	}
	// Component root delete MUST stay DomainOptics, while /cpu subtree deletes go to DomainResources.
	if mr.Observations[7].Domain != DomainOptics || !mr.Observations[7].Delete || mr.Observations[7].Field != "" {
		t.Fatalf("component root delete must stay DomainOptics: %+v", mr.Observations[7])
	}
	if mr.Observations[8].Domain != DomainResources || !mr.Observations[8].Delete || mr.Observations[8].Interface != "CPU0" || mr.Observations[8].Field != CompCPUEntity {
		t.Fatalf("component/cpu delete = %+v", mr.Observations[8])
	}
	if mr.Observations[9].Domain != DomainResources || !mr.Observations[9].Delete || mr.Observations[9].Interface != "CPU0" || mr.Observations[9].Field != CompCPUEntity {
		t.Fatalf("component/cpu/utilization/state delete = %+v", mr.Observations[9])
	}
	if mr.Observations[10].Domain != DomainResources || !mr.Observations[10].Delete || mr.Observations[10].Interface != "CPU0" || mr.Observations[10].Field != CompCPUInstant {
		t.Fatalf("component/cpu/.../instant delete = %+v", mr.Observations[10])
	}
}

func TestNormalize_resources_iosxrNativeMemory(t *testing.T) {
	// Prefix form with Cisco-IOS-XR-nto-misc-oper origin.
	pfxResp := resourcesUpdateResp(
		"Cisco-IOS-XR-nto-misc-oper",
		[]*gnmipb.PathElem{{Name: "memory-summary"}, {Name: "nodes"}, nodeElem("0/0/CPU0"), {Name: "summary"}},
		[]*gnmipb.Update{
			{Path: &gnmipb.Path{Elem: pathElemsNamed("ram-memory")}, Val: gnmitest.Uint(17179869184)},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("free-physical-memory")}, Val: gnmitest.Uint(10737418240)},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("free-application-memory")}, Val: gnmitest.Uint(10200547328)},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("reserved-memory")}, Val: gnmitest.Uint(2147483648)},
			{Path: &gnmipb.Path{Elem: pathElemsNamed("system-ram-memory")}, Val: gnmitest.Uint(17179869184)}, // unmapped sibling
		},
		nil,
	)
	r := Normalize("xr1", pfxResp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 1 || len(r.Observations) != 4 {
		t.Fatalf("iosxr memory = %d obs, unmapped=%d errs=%d: %+v", len(r.Observations), r.Unmapped, r.DecodeErrors, r.Observations)
	}
	got := map[Field]uint64{}
	for _, o := range r.Observations {
		if o.Domain != DomainResources || o.Interface != "0/0/CPU0" || o.NeighborKey != "" || o.Extra != nil {
			t.Fatalf("unexpected iosxr memory obs: %+v", o)
		}
		got[o.Field] = o.Uint
	}
	if got[NodeMemTotal] != 17179869184 || got[NodeMemFree] != 10737418240 ||
		got[NodeMemFreeApp] != 10200547328 || got[NodeMemReserved] != 2147483648 {
		t.Fatalf("iosxr memory fields = %+v", got)
	}

	// Full-path form + origin with empty prefix elems + deletes + errors.
	fullResp := resourcesUpdateResp(
		"Cisco-IOS-XR-nto-misc-oper",
		nil,
		[]*gnmipb.Update{
			{
				Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "memory-summary"}, {Name: "nodes"}, nodeElem("0/RP0/CPU0"), {Name: "summary"}, {Name: "ram-memory"}}},
				Val:  gnmitest.Uint(34359738368),
			},
			{
				Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "memory-summary"}, {Name: "nodes"}, nodeElem("0/RP0/CPU0"), {Name: "summary"}, {Name: "free-physical-memory"}}},
				Val:  gnmitest.Str("not-uint"),
			},
			{
				Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "memory-summary"}, {Name: "nodes"}, nodeElem(""), {Name: "summary"}, {Name: "ram-memory"}}},
				Val:  gnmitest.Uint(1),
			},
		},
		[]*gnmipb.Path{
			{Elem: []*gnmipb.PathElem{{Name: "memory-summary"}, {Name: "nodes"}, nodeElem("0/0/CPU0")}},
			{Elem: []*gnmipb.PathElem{{Name: "memory-summary"}, {Name: "nodes"}, nodeElem("0/1/CPU0"), {Name: "summary"}}},
			{Elem: []*gnmipb.PathElem{{Name: "memory-summary"}, {Name: "nodes"}, nodeElem("0/RP0/CPU0"), {Name: "summary"}, {Name: "reserved-memory"}}},
		},
	)
	fr := Normalize("xr1", fullResp, recv)
	if fr.DecodeErrors != 1 || fr.Unmapped != 1 || len(fr.Observations) != 4 {
		t.Fatalf("iosxr full/del = %d obs, unmapped=%d errs=%d: %+v", len(fr.Observations), fr.Unmapped, fr.DecodeErrors, fr.Observations)
	}
	if fr.Observations[0].Interface != "0/RP0/CPU0" || fr.Observations[0].Field != NodeMemTotal || fr.Observations[0].Uint != 34359738368 {
		t.Fatalf("obs[0] = %+v", fr.Observations[0])
	}
	if !fr.Observations[1].Delete || fr.Observations[1].Interface != "0/0/CPU0" || fr.Observations[1].Field != NodeMemEntity {
		t.Fatalf("obs[1] = %+v", fr.Observations[1])
	}
	if !fr.Observations[2].Delete || fr.Observations[2].Interface != "0/1/CPU0" || fr.Observations[2].Field != NodeMemEntity {
		t.Fatalf("obs[2] = %+v", fr.Observations[2])
	}
	if !fr.Observations[3].Delete || fr.Observations[3].Interface != "0/RP0/CPU0" || fr.Observations[3].Field != NodeMemReserved {
		t.Fatalf("obs[3] = %+v", fr.Observations[3])
	}
}

func TestNormalize_resources_edgeShapesAndDirectGuards(t *testing.T) {
	// Direct guard checks for short / unrecognized paths.
	if o, ok := classifySystemResources(pathElemsNamed("system")); ok {
		t.Fatalf("short system path unexpectedly matched: %+v", o)
	}
	if o, ok := classifyIOSXRMemory(pathElemsNamed("memory-summary", "other")); ok {
		t.Fatalf("invalid memory-summary path unexpectedly matched: %+v", o)
	}

	// Unmapped shapes + container deletes across system/cpus, components/cpu/utilization, and memory-summary.
	resp := resourcesUpdateResp(
		"",
		nil,
		[]*gnmipb.Update{
			{Path: gnmitest.Path("system", "cpus", "other"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("system", "cpus", "cpu[index=0]", "config", "index"), Val: gnmitest.Uint(0)},
			{Path: gnmitest.Path("system", "memory", "config", "physical"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("components", "component[name=CPU0]", "cpu", "other"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("memory-summary", "nodes", "node[node-name=0/0/CPU0]", "other"), Val: gnmitest.Uint(1)},
		},
		[]*gnmipb.Path{
			gnmitest.Path("components", "component[name=CPU0]", "cpu", "utilization"),
		},
	)
	r := Normalize("dev1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 5 || len(r.Observations) != 1 {
		t.Fatalf("edge shapes = %d obs, unmapped=%d errs=%d: %+v", len(r.Observations), r.Unmapped, r.DecodeErrors, r.Observations)
	}
	if !r.Observations[0].Delete || r.Observations[0].Domain != DomainResources || r.Observations[0].Interface != "CPU0" || r.Observations[0].Field != CompCPUEntity {
		t.Fatalf("utilization delete = %+v", r.Observations[0])
	}
}

func TestNormalize_resources_distinctEntityDeleteMarkers(t *testing.T) {
	compDelResp := resourcesUpdateResp(
		"",
		nil,
		nil,
		[]*gnmipb.Path{
			gnmitest.Path("components", "component[name=0/RP0/CPU0]", "cpu"),
			gnmitest.Path("components", "component[name=0/RP0/CPU0]", "cpu", "utilization"),
			gnmitest.Path("components", "component[name=0/RP0/CPU0]", "cpu", "utilization", "state"),
		},
	)
	nodeDelResp := resourcesUpdateResp(
		"Cisco-IOS-XR-nto-misc-oper",
		nil,
		nil,
		[]*gnmipb.Path{
			gnmitest.Path("memory-summary", "nodes", "node[node-name=0/RP0/CPU0]"),
			gnmitest.Path("memory-summary", "nodes", "node[node-name=0/RP0/CPU0]", "summary"),
		},
	)
	cr := Normalize("xr1", compDelResp, recv)
	nr := Normalize("xr1", nodeDelResp, recv)
	if len(cr.Observations) != 3 || len(nr.Observations) != 2 {
		t.Fatalf("unexpected obs counts: comp=%+v node=%+v", cr, nr)
	}
	for i, o := range cr.Observations {
		if !o.Delete || o.Interface != "0/RP0/CPU0" || o.Field != CompCPUEntity {
			t.Fatalf("comp delete[%d] = %+v, want Field=%q", i, o, CompCPUEntity)
		}
	}
	for i, o := range nr.Observations {
		if !o.Delete || o.Interface != "0/RP0/CPU0" || o.Field != NodeMemEntity {
			t.Fatalf("node mem delete[%d] = %+v, want Field=%q", i, o, NodeMemEntity)
		}
	}
	if cr.Observations[0].Field == nr.Observations[0].Field {
		t.Fatalf("comp CPU and node memory delete markers collide on %q", cr.Observations[0].Field)
	}
}
