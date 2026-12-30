package semantic

import (
	"math"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestNormalize_eosTempThresholds_realFixture_mapsLimitsDescriptionsAndSkipsDOM(t *testing.T) {
	obs, syncs, _, decodeErrs := normalizeAll(t, "eos-4.34.0F", "eos1", "hardware-thresholds.json")
	if syncs != 1 || decodeErrs != 0 {
		t.Fatalf("syncs=%d decodeErrs=%d, want 1, 0", syncs, decodeErrs)
	}
	bySensor := map[string]map[Field]Observation{}
	for _, o := range obs {
		if o.Domain != DomainHardware {
			t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
		}
		if bySensor[o.Interface] == nil {
			bySensor[o.Interface] = map[Field]Observation{}
		}
		bySensor[o.Interface][o.Field] = o
	}

	if _, hasDom := bySensor["DomTemperatureSensor5"]; hasDom {
		t.Fatalf("must drop DomTemperatureSensor5, got %+v", bySensor["DomTemperatureSensor5"])
	}
	if len(bySensor) != 4 {
		t.Fatalf("got %d chassis sensors (%v), want 4 (TempSensor1, TempSensor3, TempSensorP1/2, TempSensor19/7)", len(bySensor), bySensor)
	}

	s1 := bySensor["TempSensor1"]
	if s1[CompTempDescription].Str != "Cpu temp sensor" ||
		s1[CompTempHighWarnThreshold].Float != 95 ||
		s1[CompTempHighAlarmThreshold].Float != 115 {
		t.Fatalf("TempSensor1 = %+v", s1)
	}
	sp := bySensor["TempSensorP1/2"]
	if sp[CompTempDescription].Str != "Inlet" ||
		sp[CompTempHighWarnThreshold].Float != 70 ||
		sp[CompTempHighAlarmThreshold].Float != 75 {
		t.Fatalf("TempSensorP1/2 = %+v", sp)
	}
	smod := bySensor["TempSensor19/7"]
	if smod[CompTempDescription].Str != "Fan Board Sensor" ||
		smod[CompTempHighWarnThreshold].Float != 80 ||
		smod[CompTempHighAlarmThreshold].Float != 95 {
		t.Fatalf("TempSensor19/7 = %+v", smod)
	}
	// Modular sensor's -Infinity lowTempThreshold must be ignored cleanly (0 decode errors, no CompTempLowAlarmThreshold).
	if _, hasLow := smod[CompTempLowAlarmThreshold]; hasLow {
		t.Fatalf("TempSensor19/7 -Infinity lowTempThreshold should be omitted, got %+v", smod[CompTempLowAlarmThreshold])
	}
}

func TestNormalize_eosTempThresholds_normalizesCellAndSystemKeysAndLeavesOtherSysdbUntouched(t *testing.T) {
	pfx := func(elems ...string) *gnmipb.Path {
		p := gnmitest.Path(elems...)
		p.Origin = "eos_native"
		return p
	}
	// Nested cell/1 and system prefixes normalize to OpenConfig component names; DomTemperatureSensor* dropped.
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Prefix:    pfx("Sysdb", "environment", "temperature", "config", "tempSensor"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("cell", "1", "TempSensor1", "overheatThreshold"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":75}`)}}},
			{Path: gnmitest.Path("system", "TempSensor1/1", "criticalThreshold"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":90}`)}}},
			{Path: gnmitest.Path("system", "TempSensor1/1", "description"), Val: gnmitest.Str("Board inlet")},
			{Path: gnmitest.Path("cell", "1", "DomTemperatureSensor9", "overheatThreshold"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":75}`)}}},
		},
	}}}
	r := Normalize("eos1", resp, recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 3 {
		t.Fatalf("got %d obs, %d decodeErrs: %+v", len(r.Observations), r.DecodeErrors, r.Observations)
	}
	if r.Observations[0].Interface != "TempSensor1" || r.Observations[0].Field != CompTempHighWarnThreshold || r.Observations[0].Float != 75 {
		t.Errorf("obs[0] = %+v", r.Observations[0])
	}
	if r.Observations[1].Interface != "TempSensor1/1" || r.Observations[1].Field != CompTempHighAlarmThreshold || r.Observations[1].Float != 90 {
		t.Errorf("obs[1] = %+v", r.Observations[1])
	}
	if r.Observations[2].Interface != "TempSensor1/1" || r.Observations[2].Field != CompTempDescription || r.Observations[2].Str != "Board inlet" {
		t.Errorf("obs[2] = %+v", r.Observations[2])
	}

	// Other Sysdb subtrees (e.g. VXLAN) must still fall through to their existing classifiers.
	vxlanResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Prefix:    pfx("Sysdb", "interface", "status", "eth", "vxlan", "vtiStatus", "Vxlan1"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("udpPort"), Val: gnmitest.Uint(4789)},
		},
	}}}
	rv := Normalize("eos1", vxlanResp, recv)
	if rv.DecodeErrors != 0 || len(rv.Observations) != 1 || rv.Observations[0].Domain != DomainVXLAN || rv.Observations[0].Field != VXLANUDPPort {
		t.Fatalf("VXLAN Sysdb fallthrough = %+v", rv)
	}
}

func TestNormalize_eosTempThresholds_finiteLowEmptyDescDecodeErrorsAndDeletes(t *testing.T) {
	pfx := func(elems ...string) *gnmipb.Path {
		p := gnmitest.Path(elems...)
		p.Origin = "eos_native"
		return p
	}
	// Finite lowTempThreshold (JSON string), empty description clearing, and bad JSON decode error.
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Prefix:    pfx("Sysdb", "environment", "temperature", "config", "tempSensor", "TempSensor2"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("lowTempThreshold"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":"-15"}`)}}},
			{Path: gnmitest.Path("description"), Val: gnmitest.Str("   ")},
			{Path: gnmitest.Path("overheatThreshold"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":"not-a-number"}`)}}},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("criticalThreshold"),
		},
	}}}
	r := Normalize("eos1", resp, recv)
	if r.DecodeErrors != 1 {
		t.Fatalf("DecodeErrors = %d, want 1", r.DecodeErrors)
	}
	if len(r.Observations) != 3 {
		t.Fatalf("got %d obs (%+v), want 3 (lowTemp, cleared description, deleted criticalThreshold)", len(r.Observations), r.Observations)
	}
	if r.Observations[0].Field != CompTempLowAlarmThreshold || r.Observations[0].Float != -15 {
		t.Errorf("obs[0] = %+v, want CompTempLowAlarmThreshold=-15", r.Observations[0])
	}
	if r.Observations[1].Field != CompTempDescription || r.Observations[1].Str != "" || r.Observations[1].Delete {
		t.Errorf("obs[1] = %+v, want empty non-delete CompTempDescription", r.Observations[1])
	}
	if r.Observations[2].Field != CompTempHighAlarmThreshold || !r.Observations[2].Delete {
		t.Errorf("obs[2] = %+v, want Delete CompTempHighAlarmThreshold", r.Observations[2])
	}

	// Whole-sensor config delete emits 4 EOS field deletes and leaves DomTemperatureSensor* ignored.
	delResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 2000,
		Prefix:    pfx("Sysdb", "environment", "temperature", "config", "tempSensor"),
		Delete: []*gnmipb.Path{
			gnmitest.Path("cell", "1", "TempSensor3"),
			gnmitest.Path("DomTemperatureSensor9"),
		},
	}}}
	rd := Normalize("eos1", delResp, recv)
	if rd.DecodeErrors != 0 || len(rd.Observations) != 4 {
		t.Fatalf("whole-sensor delete = %+v (errs=%d), want 4 field deletes", rd.Observations, rd.DecodeErrors)
	}
	for _, o := range rd.Observations {
		if o.Interface != "TempSensor3" || !o.Delete {
			t.Errorf("unexpected whole-sensor delete obs: %+v", o)
		}
	}
}

func TestNormalizeEOSTempConfig_NativeNonFiniteFloat_SkipsWithoutDecodeError(t *testing.T) {
	pfx := gnmitest.Path("Sysdb", "environment", "temperature", "config", "tempSensor", "TempSensor2")
	pfx.Origin = "eos_native"
	notif := func(updates ...*gnmipb.Update) *gnmipb.SubscribeResponse {
		return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
			Timestamp: 1, Prefix: pfx, Update: updates,
		}}}
	}
	r := Normalize("eos1", notif(
		&gnmipb.Update{Path: gnmitest.Path("lowTempThreshold"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: math.Inf(-1)}}},
		&gnmipb.Update{Path: gnmitest.Path("criticalThreshold"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_FloatVal{FloatVal: float32(math.NaN())}}}, //nolint:staticcheck // devices still send it
	), recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 0 {
		t.Fatalf("native non-finite thresholds: %+v, want DecodeErrors=0 and 0 obs", r)
	}
	bad := Normalize("eos1", notif(&gnmipb.Update{Path: gnmitest.Path("lowTempThreshold"), Val: gnmitest.Str("bogus")}), recv)
	if bad.DecodeErrors != 1 || len(bad.Observations) != 0 {
		t.Fatalf("malformed threshold: %+v, want DecodeErrors=1 and 0 obs", bad)
	}
}

func psuObsByComponent(t *testing.T, obs []Observation) map[string]map[Field]Observation {
	t.Helper()
	by := map[string]map[Field]Observation{}
	for _, o := range obs {
		if o.Domain != DomainHardware {
			t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
		}
		if by[o.Interface] == nil {
			by[o.Interface] = map[Field]Observation{}
		}
		by[o.Interface][o.Field] = o
	}
	return by
}

func TestNormalize_eosPSUNative_emptySlotFixture_marksSlot2Empty(t *testing.T) {
	obs, syncs, unmapped, decodeErrs := normalizeAll(t, "eos-4.34.0F", "eos1", "hardware-psu-native-empty-slot.json")
	if syncs != 1 || unmapped != 0 || decodeErrs != 0 || len(obs) != 3 {
		t.Fatalf("syncs=%d unmapped=%d decodeErrs=%d obs=%d, want 1, 0, 0, 3: %+v", syncs, unmapped, decodeErrs, len(obs), obs)
	}
	by := psuObsByComponent(t, obs)
	if o, ok := by["PowerSupply2"][PSUSlotEmpty]; !ok || !o.Bool || o.Delete {
		t.Fatalf("PowerSupply2 = %+v, want slot empty", by["PowerSupply2"])
	}
	if _, has := by["PowerSupply2"][PSUNativeState]; has {
		t.Fatalf("PowerSupply2 = %+v, want no native state", by["PowerSupply2"])
	}
	if o, ok := by["PowerSupply1"][PSUSlotEmpty]; !ok || o.Bool || o.Delete {
		t.Fatalf("PowerSupply1 = %+v, want slot filled", by["PowerSupply1"])
	}
	if by["PowerSupply1"][PSUNativeState].Str != "ok" {
		t.Fatalf("PowerSupply1 = %+v, want native state ok", by["PowerSupply1"])
	}
}

func TestNormalize_eosPSUNative_fullFixture_bothSlotsFilledAndOK(t *testing.T) {
	obs, syncs, unmapped, decodeErrs := normalizeAll(t, "eos-4.34.0F", "eos1", "hardware-psu-native.json")
	if syncs != 1 || unmapped != 0 || decodeErrs != 0 || len(obs) != 4 {
		t.Fatalf("syncs=%d unmapped=%d decodeErrs=%d obs=%d, want 1, 0, 0, 4: %+v", syncs, unmapped, decodeErrs, len(obs), obs)
	}
	by := psuObsByComponent(t, obs)
	for _, name := range []string{"PowerSupply1", "PowerSupply2"} {
		if o, ok := by[name][PSUSlotEmpty]; !ok || o.Bool {
			t.Fatalf("%s = %+v, want slot filled", name, by[name])
		}
		if by[name][PSUNativeState].Str != "ok" {
			t.Fatalf("%s = %+v, want native state ok", name, by[name])
		}
	}
}

func TestNormalize_eosPSUNative_changesAndDeletes(t *testing.T) {
	slot := []string{"Sysdb", "hardware", "entmib", "fixedSystem", "powerSupplySlot"}
	status := []string{"Sysdb", "environment", "archer", "power", "status", "powerSupply"}
	under := func(base []string, more ...string) []string { return append(append([]string{}, base...), more...) }
	jsonVal := func(s string) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(s)}}
	}
	notif := func(prefix []string, n *gnmipb.Notification) *gnmipb.SubscribeResponse {
		n.Timestamp = 1000
		n.Prefix = gnmitest.Path(prefix...)
		n.Prefix.Origin = "eos_native"
		return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}
	}
	up := func(val *gnmipb.TypedValue, elems ...string) *gnmipb.Notification {
		return &gnmipb.Notification{Update: []*gnmipb.Update{{Path: gnmitest.Path(elems...), Val: val}}}
	}
	del := func(elems ...string) *gnmipb.Notification {
		return &gnmipb.Notification{Delete: []*gnmipb.Path{gnmitest.Path(elems...)}}
	}
	type want struct {
		field  Field
		b, del bool
		str    string
	}
	cases := []struct {
		name string
		resp *gnmipb.SubscribeResponse
		want *want // nil: no observation at all
	}{
		{"supply loses power", notif(under(status, "PowerSupply2"), up(gnmitest.Str(" powerLoss "), "state")), &want{field: PSUNativeState, str: "powerLoss"}},
		{"supply status removed", notif(status, del("PowerSupply2")), &want{field: PSUNativeState, del: true}},
		{"state leaf removed", notif(under(status, "PowerSupply2"), del("state")), &want{field: PSUNativeState, del: true}},
		{"supply pulled, delete form", notif(under(slot, "2"), del("powerSupply")), &want{field: PSUSlotEmpty, b: true}},
		{"supply inserted", notif(under(slot, "2", "powerSupply"), up(gnmitest.Str("PowerSupply"), "tag")), &want{field: PSUSlotEmpty}},
		{"slot removed", notif(slot, del("2")), &want{field: PSUSlotEmpty, del: true}},
		{"short prefix", notif([]string{"Sysdb"}, up(jsonVal("null"), under(slot[1:], "2", "powerSupply")...)), &want{field: PSUSlotEmpty, b: true}},
		{"slot pointer that is not null", notif(under(slot, "2"), up(jsonVal(`{"_ptr":"/x"}`), "powerSupply")), nil},
		{"tag of the slot itself", notif(under(slot, "2"), up(gnmitest.Str("PowerSupply"), "tag")), nil},
		{"tag below the supply", notif(under(slot, "2", "powerSupply", "sensor", "1"), up(gnmitest.Str("TempSensor"), "tag")), nil},
		{"watt reading", notif(under(status, "PowerSupply2"), up(jsonVal(`{"value":165.25}`), "inputPower")), nil},
		{"other leaf removed", notif(under(status, "PowerSupply2"), del("inputPower")), nil},
	}
	for _, tc := range cases {
		r := Normalize("eos1", tc.resp, recv)
		if r.Unmapped != 0 || r.DecodeErrors != 0 {
			t.Errorf("%s: unmapped=%d decodeErrs=%d, want 0, 0", tc.name, r.Unmapped, r.DecodeErrors)
		}
		if tc.want == nil {
			if len(r.Observations) != 0 {
				t.Errorf("%s: got %+v, want no observation", tc.name, r.Observations)
			}
			continue
		}
		if len(r.Observations) != 1 {
			t.Errorf("%s: got %d observations (%+v), want 1", tc.name, len(r.Observations), r.Observations)
			continue
		}
		o := r.Observations[0]
		if o.Domain != DomainHardware || o.Device != "eos1" || o.Interface != "PowerSupply2" ||
			o.Field != tc.want.field || o.Bool != tc.want.b || o.Delete != tc.want.del || o.Str != tc.want.str {
			t.Errorf("%s: got %+v, want %+v on PowerSupply2", tc.name, o, *tc.want)
		}
	}

	// Ignore unrelated paths in the same notification, including their deletes.
	mixed := notif([]string{"Sysdb"}, &gnmipb.Notification{
		Delete: []*gnmipb.Path{gnmitest.Path("other")},
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path(under(slot[1:], "2", "powerSupply")...), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonIetfVal{JsonIetfVal: []byte("null")}}},
			{Path: gnmitest.Path("other"), Val: gnmitest.Str("ok")},
			{Path: gnmitest.Path(under(status[1:], "PowerSupply2", "state")...), Val: jsonVal("{")},
		},
	})
	r := Normalize("eos1", mixed, recv)
	if r.DecodeErrors != 1 || len(r.Observations) != 1 || r.Observations[0].Field != PSUSlotEmpty || !r.Observations[0].Bool {
		t.Fatalf("mixed paths: %+v, want one empty slot and one malformed state", r)
	}

	// gNMI replaces a node by sending its delete and its new content in one
	// notification, and the delete applies first: the update is what remains.
	replaced := []struct {
		name string
		resp *gnmipb.SubscribeResponse
		want want
	}{
		{"supply inserted, replace form", notif(under(slot, "2"), &gnmipb.Notification{
			Update: []*gnmipb.Update{{Path: gnmitest.Path("powerSupply", "tag"), Val: gnmitest.Str("PowerSupply")}},
			Delete: []*gnmipb.Path{gnmitest.Path("powerSupply")},
		}), want{field: PSUSlotEmpty}},
		{"status entry replaced while the supply has no power", notif(status, &gnmipb.Notification{
			Update: []*gnmipb.Update{{Path: gnmitest.Path("PowerSupply2", "state"), Val: gnmitest.Str("powerLoss")}},
			Delete: []*gnmipb.Path{gnmitest.Path("PowerSupply2")},
		}), want{field: PSUNativeState, str: "powerLoss"}},
	}
	for _, tc := range replaced {
		r := Normalize("eos1", tc.resp, recv)
		if len(r.Observations) != 2 || r.Unmapped != 0 || r.DecodeErrors != 0 {
			t.Errorf("%s: got %d observations (%+v), unmapped=%d decodeErrs=%d, want 2, 0, 0", tc.name, len(r.Observations), r.Observations, r.Unmapped, r.DecodeErrors)
			continue
		}
		last := r.Observations[1]
		if last.Interface != "PowerSupply2" || last.Field != tc.want.field || last.Bool != tc.want.b || last.Delete != tc.want.del || last.Str != tc.want.str {
			t.Errorf("%s: last observation = %+v, want %+v (the update, after the delete)", tc.name, last, tc.want)
		}
	}
}

func TestNormalize_eosPSUNative_mixedSysdbPaths(t *testing.T) {
	power := &gnmipb.Update{Path: gnmitest.Path("environment", "archer", "power", "status", "powerSupply", "PowerSupply2", "state"), Val: gnmitest.Str("powerLoss")}
	temp := &gnmipb.Update{Path: gnmitest.Path("environment", "temperature", "config", "tempSensor", "TempSensor1", "description"), Val: gnmitest.Str("Inlet")}
	vxlan := &gnmipb.Update{Path: gnmitest.Path("interface", "status", "eth", "vxlan", "vtiStatus", "Vxlan1", "udpPort"), Val: gnmitest.Uint(4789)}
	for _, updates := range [][]*gnmipb.Update{{temp, power, vxlan}, {power, temp, vxlan}, {vxlan, temp, power}} {
		prefix := gnmitest.Path("Sysdb")
		prefix.Origin = "eos_native"
		n := &gnmipb.Notification{Prefix: prefix, Update: updates, Delete: []*gnmipb.Path{power.Path}}
		r := Normalize("eos1", &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}, recv)
		var deleted, restored, thermal, tunnel bool
		for _, o := range r.Observations {
			switch o.Field {
			case PSUNativeState:
				if o.Delete {
					deleted = true
				} else {
					restored = deleted && o.Str == "powerLoss"
				}
			case CompTempDescription:
				thermal = o.Str == "Inlet"
			case VXLANUDPPort:
				tunnel = o.Uint == 4789
			}
		}
		if len(r.Observations) != 4 || !restored || !thermal || !tunnel || r.Unmapped != 0 || r.DecodeErrors != 0 {
			t.Errorf("first path %v: got %d observations, restored=%t temperature=%t VXLAN=%t, unmapped=%d errors=%d", updates[0].Path, len(r.Observations), restored, thermal, tunnel, r.Unmapped, r.DecodeErrors)
		}
	}
}

func TestNormalize_eosPSUNative_overlongPathsIgnored(t *testing.T) {
	deep := &gnmipb.Path{Elem: longPath("PowerSupply2", maxPathElems)}
	n := &gnmipb.Notification{
		Prefix: gnmitest.Path("Sysdb", "environment", "archer", "power", "status", "powerSupply"),
		Delete: []*gnmipb.Path{deep},
		Update: []*gnmipb.Update{{Path: deep, Val: gnmitest.Str("powerLoss")}},
	}
	r := Normalize("eos1", &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}, recv)
	if len(r.Observations) != 0 {
		t.Fatalf("unexpected observations on overlong paths: %+v", r.Observations)
	}
}

func TestNormalize_eosPSUNative_mixedNotificationCountsOtherPaths(t *testing.T) {
	jsonVal := func(s string) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(s)}}
	}
	n := &gnmipb.Notification{
		Timestamp: 1000,
		Prefix:    gnmitest.Path("Sysdb"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("hardware", "entmib", "fixedSystem", "powerSupplySlot", "2", "powerSupply"), Val: jsonVal("null")},
			// Another feed in the same notification: not ours, so it must be counted.
			{Path: gnmitest.Path("hardware", "entmib", "fixedSystem", "fanTraySlot", "1", "tag"), Val: gnmitest.Str("FanTray")},
			// A watt reading of the supply status feed: ignored on purpose, never counted.
			{Path: gnmitest.Path("environment", "archer", "power", "status", "powerSupply", "PowerSupply1", "inputPower"), Val: jsonVal(`{"value":165.25}`)},
		},
		Delete: []*gnmipb.Path{gnmitest.Path("environment", "archer", "cooling", "status", "Fan1")},
	}
	n.Prefix.Origin = "eos_native"
	r := Normalize("eos1", &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: n}}, recv)
	if len(r.Observations) != 1 || r.Observations[0].Interface != "PowerSupply2" || r.Observations[0].Field != PSUSlotEmpty || !r.Observations[0].Bool {
		t.Fatalf("observations = %+v, want only slot 2 empty", r.Observations)
	}
	if r.Unmapped != 2 || r.DecodeErrors != 0 {
		t.Fatalf("unmapped=%d decodeErrs=%d, want 2 (the fan tray update and the cooling delete) and 0", r.Unmapped, r.DecodeErrors)
	}
}
