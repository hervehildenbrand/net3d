package semantic

import (
	"math"
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestNormalize_iosxrOptics_realFixture_scalesPowersAndThresholdsAndExcludesFalseLaneAlarms(t *testing.T) {
	obs, syncs, _, decodeErrs := normalizeAll(t, "cisco-iosxr-25.2.2", "xr1", "optics-native.json")
	if syncs != 1 || decodeErrs != 0 {
		t.Fatalf("syncs=%d decodeErrs=%d", syncs, decodeErrs)
	}
	byPort := map[string]map[Field]Observation{}
	for _, o := range obs {
		if o.Domain != DomainOptics {
			t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
		}
		if o.Field == OpticRxLowAlarm || o.Field == OpticRxHighAlarm || o.Field == OpticTxLowAlarm || o.Field == OpticTxHighAlarm {
			t.Fatalf("must not emit IOS-XR lane-alarm-info %s (broken false on SFP+ hides threshold evaluation)", o.Field)
		}
		if byPort[o.Interface] == nil {
			byPort[o.Interface] = map[Field]Observation{}
		}
		byPort[o.Interface][o.Field] = o
	}

	// Empty bay Optics0/0/0/0 reports NOT_PRESENT and must skip "Unavailable" PMD placeholder.
	p0 := byPort["Optics0/0/0/0"]
	if p0[OpticPresent].Str != "NOT_PRESENT" {
		t.Fatalf("Optics0/0/0/0 present = %q, want NOT_PRESENT", p0[OpticPresent].Str)
	}
	if _, hasPMD := p0[OpticPMD]; hasPMD {
		t.Fatalf("Optics0/0/0/0 must skip Unavailable PMD, got %+v", p0[OpticPMD])
	}

	// Healthy SFP+ SR on Optics0/0/0/3.
	p3 := byPort["Optics0/0/0/3"]
	if p3[OpticPresent].Str != "PRESENT" || p3[OpticFormFactor].Str != "SFP_PLUS" ||
		p3[OpticVendor].Str != "CISCO-AVAGO" || p3[OpticVendorPart].Str != "SFBR-709SMZ-CS1" ||
		p3[OpticPMD].Str != "10G SFP+ SR" || p3[OpticSerial].Str == "" {
		t.Fatalf("Optics0/0/0/3 identity = %+v", p3)
	}
	if p3[OpticRxPower].Scope().Channel != 0 || math.Abs(p3[OpticRxPower].Float-(-2.78)) > 1e-6 {
		t.Errorf("Optics0/0/0/3 rx = %+v, want lane 0 -2.78 dBm", p3[OpticRxPower])
	}
	if p3[OpticTxPower].Scope().Channel != 0 || math.Abs(p3[OpticTxPower].Float-(-2.18)) > 1e-6 {
		t.Errorf("Optics0/0/0/3 tx = %+v, want lane 0 -2.18 dBm", p3[OpticTxPower])
	}
	if p3[OpticBias].Scope().Channel != 0 || math.Abs(p3[OpticBias].Float-6.24) > 1e-6 {
		t.Errorf("Optics0/0/0/3 bias = %+v, want lane 0 6.24 mA", p3[OpticBias])
	}
	if p3[OpticRxLOS].Scope().Channel != 0 || p3[OpticRxLOS].Bool != false || p3[OpticTxFault].Scope().Channel != 0 || p3[OpticTxFault].Bool != false {
		t.Errorf("Optics0/0/0/3 alarms = los:%+v txfault:%+v", p3[OpticRxLOS], p3[OpticTxFault])
	}
	wantThresh := map[Field]float64{
		OpticRxHighAlarmThreshold: 2.0,
		OpticRxHighWarnThreshold:  -1.0,
		OpticRxLowWarnThreshold:   -9.9,
		OpticRxLowAlarmThreshold:  -13.9,
		OpticTxHighAlarmThreshold: 1.6,
		OpticTxHighWarnThreshold:  -1.3,
		OpticTxLowWarnThreshold:   -7.3,
		OpticTxLowAlarmThreshold:  -11.3,
	}
	for f, want := range wantThresh {
		o, ok := p3[f]
		if !ok || o.Scope().Channel != -1 || math.Abs(o.Float-want) > 1e-6 {
			t.Errorf("Optics0/0/0/3 %s = %+v (ok=%v), want ch=-1 %.2f", f, o, ok, want)
		}
	}

	// Unplugged SFP+ SR on Optics0/0/0/5 reports RxLOS=true and -40.0 dBm.
	p5 := byPort["Optics0/0/0/5"]
	if p5[OpticPresent].Str != "PRESENT" || p5[OpticRxLOS].Bool != true || math.Abs(p5[OpticRxPower].Float-(-40.0)) > 1e-6 {
		t.Fatalf("Optics0/0/0/5 = present:%q los:%v rx:%.2f", p5[OpticPresent].Str, p5[OpticRxLOS].Bool, p5[OpticRxPower].Float)
	}
}

func TestNormalize_iosxrOptics_multiLaneQSFP_tracksSequentialLaneIndexAndDeletes(t *testing.T) {
	pfx := gnmitest.Path("optics-oper", "optics-ports", "optics-port[name=Optics0/0/1/0]", "optics-info")
	pfx.Origin = "Cisco-IOS-XR-controller-optics-oper"
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Prefix:    pfx,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("optics-present"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}},
			{Path: gnmitest.Path("form-factor"), Val: gnmitest.Str("qsfp28")},
			{Path: gnmitest.Path("lane-data", "lane-index"), Val: gnmitest.Uint(0)},
			{Path: gnmitest.Path("lane-data", "receive-power"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: -210}}},
			{Path: gnmitest.Path("lane-data", "lane-index"), Val: gnmitest.Uint(1)},
			{Path: gnmitest.Path("lane-data", "receive-power"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: -230}}},
			{Path: gnmitest.Path("lane-data", "lane-index"), Val: gnmitest.Uint(2)},
			{Path: gnmitest.Path("lane-data", "receive-power"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: -245}}},
			{Path: gnmitest.Path("lane-data", "lane-index"), Val: gnmitest.Uint(3)},
			{Path: gnmitest.Path("lane-data", "receive-power"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: -260}}},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("optics-present"),
		},
	}}}
	r := Normalize("xr1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 {
		t.Fatalf("decodeErrors=%d unmapped=%d", r.DecodeErrors, r.Unmapped)
	}
	rxByLane := map[int]float64{}
	var sawDelete bool
	for _, o := range r.Observations {
		if o.Delete && o.Interface == "Optics0/0/1/0" {
			sawDelete = true
		}
		if o.Field == OpticRxPower {
			rxByLane[o.Scope().Channel] = o.Float
		}
	}
	if len(rxByLane) != 4 || math.Abs(rxByLane[0]-(-2.10)) > 1e-6 || math.Abs(rxByLane[3]-(-2.60)) > 1e-6 {
		t.Fatalf("rxByLane = %v, want 4 lanes (-2.10..-2.60)", rxByLane)
	}
	if !sawDelete {
		t.Fatal("expected delete observation for Optics0/0/1/0")
	}
}

func TestNormalizeIOSXROptics_temperatureAndVoltageScaling(t *testing.T) {
	intVal := func(v int64) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: v}}
	}
	boolVal := func(b bool) *gnmipb.TypedValue {
		return &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: b}}
	}
	makeNotif := func(port string, updates []*gnmipb.Update) *gnmipb.SubscribeResponse {
		pfx := gnmitest.Path("optics-oper", "optics-ports", "optics-port[name="+port+"]", "optics-info")
		pfx.Origin = "Cisco-IOS-XR-controller-optics-oper"
		return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
			Timestamp: 2000,
			Prefix:    pfx,
			Update:    updates,
		}}}
	}

	// Present SFP+ Optics0/0/0/3: temperature 2900 -> 29.0 °C, voltage 331 -> 3.31 V;
	// lane-alarm-info/* must stay intentionally unmapped.
	presentResp := makeNotif("Optics0/0/0/3", []*gnmipb.Update{
		{Path: gnmitest.Path("optics-present"), Val: boolVal(true)},
		{Path: gnmitest.Path("temperature"), Val: intVal(2900)},
		{Path: gnmitest.Path("voltage"), Val: intVal(331)},
		{Path: gnmitest.Path("lane-data", "lane-index"), Val: gnmitest.Uint(0)},
		{Path: gnmitest.Path("lane-data", "lane-alarm-info", "low-rx-power", "is-detected"), Val: boolVal(false)},
	})
	pr := Normalize("xr1", presentResp, recv)
	if pr.DecodeErrors != 0 || pr.Unmapped != 1 {
		t.Fatalf("present decodeErrors=%d unmapped=%d (want 0 and 1 for lane-alarm-info)", pr.DecodeErrors, pr.Unmapped)
	}
	got := map[Field]Observation{}
	for _, o := range pr.Observations {
		if o.Field == OpticRxLowAlarm || o.Field == OpticRxHighAlarm || o.Field == OpticTxLowAlarm || o.Field == OpticTxHighAlarm {
			t.Fatalf("lane-alarm-info %s must remain unmapped", o.Field)
		}
		got[o.Field] = o
	}
	if got[OpticPresent].Str != "PRESENT" {
		t.Fatalf("present = %+v, want PRESENT", got[OpticPresent])
	}
	if o, ok := got[OpticTemperatureC]; !ok || o.Scope().Channel != -1 || math.Abs(o.Float-29.0) > 1e-6 {
		t.Errorf("OpticTemperatureC = (%+v, ok=%v), want ch=-1 29.0", o, ok)
	}
	if o, ok := got[OpticSupplyVoltage]; !ok || o.Scope().Channel != -1 || math.Abs(o.Float-3.31) > 1e-6 {
		t.Errorf("OpticSupplyVoltage = (%+v, ok=%v), want ch=-1 3.31", o, ok)
	}

	// Empty cage Optics0/0/0/0: optics-present=false and temperature == 0 && voltage == 0 never leaks.
	emptyResp := makeNotif("Optics0/0/0/0", []*gnmipb.Update{
		{Path: gnmitest.Path("optics-present"), Val: boolVal(false)},
		{Path: gnmitest.Path("temperature"), Val: intVal(0)},
		{Path: gnmitest.Path("voltage"), Val: intVal(0)},
	})
	er := Normalize("xr1", emptyResp, recv)
	if er.DecodeErrors != 0 || len(er.Observations) != 1 || er.Observations[0].Field != OpticPresent || er.Observations[0].Str != "NOT_PRESENT" {
		t.Fatalf("empty cage observations = %+v (errs=%d), want only NOT_PRESENT", er.Observations, er.DecodeErrors)
	}

	// Negative sub-zero temperature (-500 -> -5.0 °C) and decode errors on invalid types.
	edgeResp := makeNotif("Optics0/0/0/4", []*gnmipb.Update{
		{Path: gnmitest.Path("temperature"), Val: intVal(-500)},
		{Path: gnmitest.Path("voltage"), Val: gnmitest.Str("bad")},
		{Path: gnmitest.Path("temperature", "nested"), Val: intVal(100)},
	})
	ed := Normalize("xr1", edgeResp, recv)
	if ed.DecodeErrors != 1 || ed.Unmapped != 1 || len(ed.Observations) != 1 || math.Abs(ed.Observations[0].Float-(-5.0)) > 1e-6 {
		t.Fatalf("edge = %+v", ed)
	}
}

func TestNormalizeIOSXROptics_NonFiniteThresholdsAndDOM_ClearsWithoutDecodeError(t *testing.T) {
	pfx := gnmitest.Path("optics-oper", "optics-ports", "optics-port[name=Optics0/0/0/3]", "optics-info")
	pfx.Origin = "Cisco-IOS-XR-controller-optics-oper"
	notif := func(updates ...*gnmipb.Update) *gnmipb.SubscribeResponse {
		return &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
			Timestamp: 1, Prefix: pfx, Update: updates,
		}}}
	}
	leaves := []struct {
		leaf  string
		field Field
	}{
		{"rx-low-threshold", OpticRxLowAlarmThreshold},
		{"temperature", OpticTemperatureC},
		{"voltage", OpticSupplyVoltage},
	}
	for _, v := range []float64{math.Inf(-1), math.Inf(1), math.NaN()} {
		for _, l := range leaves {
			val := &gnmipb.TypedValue{Value: &gnmipb.TypedValue_DoubleVal{DoubleVal: v}}
			r := Normalize("xr1", notif(&gnmipb.Update{Path: gnmitest.Path(l.leaf), Val: val}), recv)
			if r.DecodeErrors != 0 || len(r.Observations) != 1 {
				t.Fatalf("%v on %s: %+v, want DecodeErrors=0 and 1 obs", v, l.leaf, r)
			}
			if o := r.Observations[0]; o.Field != l.field || !o.Delete || o.Scope().Channel != -1 {
				t.Fatalf("%v on %s: obs = %+v, want module-level delete of %s", v, l.leaf, o, l.field)
			}
		}
	}
	for _, l := range leaves {
		r := Normalize("xr1", notif(&gnmipb.Update{Path: gnmitest.Path(l.leaf), Val: gnmitest.Str("abc")}), recv)
		if r.DecodeErrors != 1 || r.FirstDecodeErr.Field != l.field || len(r.Observations) != 0 {
			t.Fatalf("malformed %s: %+v, want DecodeErrors=1 on %s", l.leaf, r, l.field)
		}
	}
}
