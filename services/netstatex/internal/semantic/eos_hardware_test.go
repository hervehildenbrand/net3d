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
