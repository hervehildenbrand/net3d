package semantic

import (
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
)

func alarmUpdateResp(prefixElems []*gnmipb.PathElem, updates []*gnmipb.Update, deletes []*gnmipb.Path) *gnmipb.SubscribeResponse {
	var prefix *gnmipb.Path
	if prefixElems != nil {
		prefix = &gnmipb.Path{Elem: prefixElems}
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

func pathElems(names ...string) []*gnmipb.PathElem {
	out := make([]*gnmipb.PathElem, len(names))
	for i, n := range names {
		out[i] = &gnmipb.PathElem{Name: n}
	}
	return out
}

func alarmElem(id string) *gnmipb.PathElem {
	if id == "" {
		return &gnmipb.PathElem{Name: "alarm"}
	}
	return &gnmipb.PathElem{Name: "alarm", Key: map[string]string{"id": id}}
}

func TestDomainAlarms_registeredInDomainsAndMetrics(t *testing.T) {
	dom, ok := ValidDomain("alarms")
	if !ok || dom != DomainAlarms {
		t.Fatalf("ValidDomain(\"alarms\") = (%q, %v), want (%q, true)", dom, ok, DomainAlarms)
	}
	found := false
	for _, d := range AllDomains() {
		if d == DomainAlarms {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("DomainAlarms missing from AllDomains(): %v", AllDomains())
	}

	wantMeta := map[string]struct {
		kind string
		unit string
	}{
		"alarms.alarm":       {kind: "object", unit: "alarm"},
		"alarms.alarm_state": {kind: "state", unit: "enum"},
	}
	for name, want := range wantMeta {
		m, ok := Lookup(name)
		if !ok {
			t.Fatalf("Lookup(%q) = false, want true", name)
		}
		if m.Domain != DomainAlarms || m.Kind != want.kind || m.Unit != want.unit {
			t.Fatalf("Lookup(%q) = {Domain:%q Kind:%q Unit:%q}, want {Domain:%q Kind:%q Unit:%q}",
				name, m.Domain, m.Kind, m.Unit, DomainAlarms, want.kind, want.unit)
		}
	}
	if exp, err := Expand([]string{"alarms.*"}); err != nil || len(exp) != 2 || exp[0] != "alarms.alarm" || exp[1] != "alarms.alarm_state" {
		t.Fatalf("Expand([alarms.*]) = (%v, %v), want ([alarms.alarm alarms.alarm_state], nil)", exp, err)
	}
}

func TestNormalize_alarms_iosxrAndJunosShapes(t *testing.T) {
	// IOS-XR shape: prefix /system/alarms/alarm[id=LIC-01]/state, Unix seconds time-created,
	// module-prefixed enums for severity and type-id.
	iosxrResp := alarmUpdateResp(
		[]*gnmipb.PathElem{
			{Name: "system"},
			{Name: "alarms"},
			alarmElem("LIC-01"),
			{Name: "state"},
		},
		[]*gnmipb.Update{
			{Path: &gnmipb.Path{Elem: pathElems("id")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "LIC-01"}}},
			{Path: &gnmipb.Path{Elem: pathElems("severity")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "openconfig-alarm-types:MAJOR"}}},
			{Path: &gnmipb.Path{Elem: pathElems("type-id")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "openconfig-alarm-types:SMART_LIC_COMM_FAIL"}}},
			{Path: &gnmipb.Path{Elem: pathElems("text")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "Smart Licensing communication failure"}}},
			{Path: &gnmipb.Path{Elem: pathElems("resource")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "0/RP0/CPU0"}}},
			{Path: &gnmipb.Path{Elem: pathElems("time-created")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 1780617537}}},
		},
		nil,
	)

	res := Normalize("xr1", iosxrResp, recv)
	if res.Unmapped != 0 || res.DecodeErrors != 0 {
		t.Fatalf("iosxr unexpected unmapped=%d decodeErrors=%d", res.Unmapped, res.DecodeErrors)
	}
	if len(res.Observations) != 6 {
		t.Fatalf("iosxr obs = %d, want 6: %+v", len(res.Observations), res.Observations)
	}
	got := make(map[Field]Observation, len(res.Observations))
	for _, o := range res.Observations {
		if o.Domain != DomainAlarms || o.NeighborKey != "LIC-01" || o.Interface != "" || o.Extra != nil {
			t.Fatalf("unexpected alarm metadata on %+v", o)
		}
		got[o.Field] = o
	}
	if got[AlarmSeverity].Str != "MAJOR" {
		t.Fatalf("severity = %q, want MAJOR", got[AlarmSeverity].Str)
	}
	if got[AlarmTypeID].Str != "SMART_LIC_COMM_FAIL" {
		t.Fatalf("type-id = %q, want SMART_LIC_COMM_FAIL", got[AlarmTypeID].Str)
	}
	if got[AlarmTimeCreated].Uint != 1780617537 {
		t.Fatalf("time-created = %d, want 1780617537", got[AlarmTimeCreated].Uint)
	}
	if got[AlarmResource].Str != "0/RP0/CPU0" || got[AlarmText].Str != "Smart Licensing communication failure" || got[AlarmID].Str != "LIC-01" {
		t.Fatalf("unexpected strings: %+v", got)
	}

	// Junos EVO shape: full path without prefix, nanoseconds time-created, plain enums.
	evoResp := alarmUpdateResp(
		nil,
		[]*gnmipb.Update{
			{Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("irb"), {Name: "state"}, {Name: "severity"}}}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "MINOR"}}},
			{Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("irb"), {Name: "state"}, {Name: "resource"}}}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "LICENSE"}}},
			{Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("irb"), {Name: "state"}, {Name: "type-id"}}}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "SYSTEM"}}},
			{Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("irb"), {Name: "state"}, {Name: "time-created"}}}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_UintVal{UintVal: 1796536801000000000}}},
		},
		nil,
	)
	res = Normalize("evo1", evoResp, recv)
	if res.Unmapped != 0 || res.DecodeErrors != 0 || len(res.Observations) != 4 {
		t.Fatalf("evo res = %+v", res)
	}
	for _, o := range res.Observations {
		if o.NeighborKey != "irb" || o.Interface != "" {
			t.Fatalf("alarm id must use NeighborKey only: %+v", o)
		}
		if o.Field == AlarmSeverity && o.Str != "MINOR" {
			t.Fatalf("evo severity = %q, want MINOR", o.Str)
		}
		if o.Field == AlarmTypeID && o.Str != "SYSTEM" {
			t.Fatalf("evo type-id = %q, want SYSTEM", o.Str)
		}
		if o.Field == AlarmTimeCreated && o.Uint != 1796536801000000000 {
			t.Fatalf("evo time-created = %d, want 1796536801000000000", o.Uint)
		}
	}
}

func TestNormalize_alarms_deletesAndSystemDisjointnessAndErrors(t *testing.T) {
	// 1. Entity delete, container delete, severity leaf->entity delete, text leaf delete, /state delete.
	delResp := alarmUpdateResp(
		nil,
		nil,
		[]*gnmipb.Path{
			{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("A-1")}},
			{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("")}},
			{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("A-2"), {Name: "state"}, {Name: "severity"}}},
			{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("A-3"), {Name: "state"}, {Name: "text"}}},
			{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("A-4"), {Name: "state"}}},
		},
	)
	res := Normalize("r1", delResp, recv)
	if res.Unmapped != 0 || res.DecodeErrors != 0 {
		t.Fatalf("deletes unmapped=%d decodeErrors=%d", res.Unmapped, res.DecodeErrors)
	}
	if len(res.Observations) != 5 {
		t.Fatalf("delete obs = %d, want 5: %+v", len(res.Observations), res.Observations)
	}
	want := []struct {
		key   string
		field Field
	}{
		{"A-1", ""},
		{"", ""},
		{"A-2", ""},        // severity has DeleteTarget: entityDelete
		{"A-3", AlarmText}, // text stays leaf delete
		{"A-4", ""},        // /state delete = entity delete
	}
	for i, w := range want {
		o := res.Observations[i]
		if !o.Delete || o.Domain != DomainAlarms || o.NeighborKey != w.key || o.Field != w.field {
			t.Fatalf("delete[%d] = %+v, want delete=true key=%q field=%q", i, o, w.key, w.field)
		}
	}

	// 2. Disjoint from /system/state/* and /system/alarms errors.
	sysResp := alarmUpdateResp(
		nil,
		[]*gnmipb.Update{
			{Path: &gnmipb.Path{Elem: pathElems("system", "state", "hostname")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "core1"}}},
			{Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("A-5"), {Name: "state"}, {Name: "time-created"}}}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "not-a-uint"}}},
			{Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("A-5"), {Name: "state"}, {Name: "unknown-leaf"}}}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "x"}}},
			{Path: &gnmipb.Path{Elem: pathElems("system", "alarms")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "unexpected-update"}}},
			{Path: &gnmipb.Path{Elem: pathElems("system", "alarms", "other")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "x"}}},
			{Path: &gnmipb.Path{Elem: pathElems("system", "alarms", "alarm", "state", "severity")}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "MAJOR"}}},
			{Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("A-5"), {Name: "config"}, {Name: "severity"}}}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "MAJOR"}}},
			{Path: &gnmipb.Path{Elem: []*gnmipb.PathElem{{Name: "system"}, {Name: "alarms"}, alarmElem("A-5"), {Name: "state"}, {Name: "severity"}, {Name: "extra"}}}, Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_StringVal{StringVal: "x"}}},
		},
		nil,
	)
	res = Normalize("r1", sysResp, recv)
	if len(res.Observations) != 1 || res.Observations[0].Domain != DomainSystem || res.Observations[0].Field != SysHostname {
		t.Fatalf("system hostname broken: %+v", res.Observations)
	}
	if res.DecodeErrors != 1 {
		t.Fatalf("DecodeErrors = %d, want 1", res.DecodeErrors)
	}
	if res.Unmapped != 6 {
		t.Fatalf("Unmapped = %d, want 6", res.Unmapped)
	}
}
