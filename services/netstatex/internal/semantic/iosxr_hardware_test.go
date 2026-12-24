package semantic

import (
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestNormalize_iosxrTempThresholds_realFixture_mapsMultiLevelLimitsAndSensorKeys(t *testing.T) {
	obs, syncs, _, decodeErrs := normalizeAll(t, "cisco-iosxr-25.2.2", "xr1", "hardware-thresholds.json")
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

	if len(bySensor) != 10 {
		t.Fatalf("got %d sensors, want 10", len(bySensor))
	}

	// loc-header=true sensor whose sensor_attributes key is just "0/RP0" must still join to "0/RP0-Control Sensor".
	ctrl := bySensor["0/RP0-Control Sensor"]
	if ctrl[CompTempLowAlarmThreshold].Float != -35 ||
		ctrl[CompTempLowWarnThreshold].Float != -30 ||
		ctrl[CompTempHighWarnThreshold].Float != 63 ||
		ctrl[CompTempHighAlarmThreshold].Float != 72 ||
		ctrl[CompTempHighShutdownThreshold].Float != 80 {
		t.Fatalf("0/RP0-Control Sensor = %+v", ctrl)
	}

	pm0 := bySensor["0/PM0-Hotspot Temperature"]
	if pm0[CompTempLowAlarmThreshold].Float != -35 ||
		pm0[CompTempLowWarnThreshold].Float != -25 ||
		pm0[CompTempHighWarnThreshold].Float != 90 ||
		pm0[CompTempHighAlarmThreshold].Float != 100 ||
		pm0[CompTempHighShutdownThreshold].Float != 110 {
		t.Fatalf("0/PM0-Hotspot Temperature = %+v", pm0)
	}

	cpu := bySensor["0/RP0-CPU"]
	if cpu[CompTempHighWarnThreshold].Float != 90 ||
		cpu[CompTempHighAlarmThreshold].Float != 96 ||
		cpu[CompTempHighShutdownThreshold].Float != 102 {
		t.Fatalf("0/RP0-CPU = %+v", cpu)
	}
}

func TestNormalize_iosxrTempThresholds_filtersOpticsHandlesDeletesAndErrors(t *testing.T) {
	pfx := gnmitest.Path("environment", "oper", "temperatures")
	pfx.Origin = "Cisco-IOS-XR-sysadmin-fretta-envmon-ui"
	locPfx := func(loc, sensor string) *gnmipb.Path {
		p := gnmitest.Path("environment", "oper", "temperatures", "location[location="+loc+"]", "sensor_attributes[sensor="+sensor+"]")
		p.Origin = "Cisco-IOS-XR-sysadmin-fretta-envmon-ui"
		return p
	}
	// Transceiver module temp (-Module Temp / Optics) must be ignored cleanly.
	optResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Prefix:    locPfx("0/RP0", "TenGigE0/0/0/3-Module Temp"),
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("minor-hi"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_IntVal{IntVal: 70}}},
		},
	}}}
	ro := Normalize("xr1", optResp, recv)
	if ro.DecodeErrors != 0 || len(ro.Observations) != 0 {
		t.Fatalf("optics temp obs = %+v (errs=%d), want 0", ro.Observations, ro.DecodeErrors)
	}

	// Keyed row delete + single-leaf delete + non-numeric decode error + loc-header-only unmapped delete.
	delAndErr := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 2000,
		Prefix:    pfx,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("location[location=0/RP0]", "sensor_attributes[sensor=0/RP0-CPU]", "minor-hi"), Val: gnmitest.Str("bad")},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("location[location=0/RP0]", "sensor_attributes[sensor=0/RP0-CPU]", "major-hi"),
			gnmitest.Path("location[location=0/RP0]", "sensor_attributes[sensor=0/RP0-Slice 0 Die Temp]"),
			gnmitest.Path("location[location=0/RP0]", "sensor_attributes[sensor=0/RP0]"),
		},
	}}}
	rde := Normalize("xr1", delAndErr, recv)
	if rde.DecodeErrors != 1 || rde.Unmapped != 1 || len(rde.Observations) != 6 {
		t.Fatalf("delete+err = obs:%d errs:%d unmapped:%d (%+v)", len(rde.Observations), rde.DecodeErrors, rde.Unmapped, rde.Observations)
	}
}
