package semantic

import (
	"testing"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func TestNormalize_systemFixtures_mapsDeviceSystemLeavesWithZeroDecodeErrors(t *testing.T) {
	cases := []struct {
		platform    string
		wantHost    string
		wantVersion bool
		wantBoot    bool
	}{
		{"eos-4.34.0F", "lab-eos-1", true, true},
		{"cisco-iosxr-25.2.2", "xr-mpls-1", true, true},
		{"juniper-junos-23.4R2-S4.11", "lab-mx204-1", false, false},
		{"juniper-junos-evo-24.4R2-S4.11", "lab-ptx-1", true, true},
		{"juniper-junos-acx-23.4R2-S8.7", "lab-acx-1", false, false},
	}
	for _, tc := range cases {
		t.Run(tc.platform, func(t *testing.T) {
			obs, syncs, _, decodeErrs := normalizeAll(t, tc.platform, "dev1", "system.json")
			if syncs != 1 || decodeErrs != 0 {
				t.Fatalf("syncs=%d decodeErrs=%d", syncs, decodeErrs)
			}
			var gotHost, gotVer string
			var gotBoot uint64
			for _, o := range obs {
				if o.Domain != DomainSystem || o.Interface != "" {
					t.Fatalf("unexpected observation %+v", o)
				}
				switch o.Field {
				case SysHostname:
					gotHost = o.Str
				case SysSoftwareVersion:
					gotVer = o.Str
				case SysBootTime:
					gotBoot = o.Uint
				}
			}
			if gotHost != tc.wantHost {
				t.Errorf("hostname = %q, want %q", gotHost, tc.wantHost)
			}
			if tc.wantVersion && gotVer == "" {
				t.Errorf("software-version missing")
			}
			if tc.wantBoot && gotBoot == 0 {
				t.Errorf("boot-time missing")
			}
		})
	}
}

func TestNormalize_hardwareFixtures_mapsChassisIdentityWithZeroDecodeErrors(t *testing.T) {
	cases := []struct {
		platform      string
		chassisName   string
		wantPartNo    bool
		wantReboot    bool
		wantCompSWVer string // component name carrying software-version fallback
	}{
		{"eos-4.34.0F", "Chassis", true, true, "EOS"},
		{"cisco-iosxr-25.2.2", "Rack 0", true, false, "0/RP0"},
		{"juniper-junos-23.4R2-S4.11", "Chassis", false, false, "Routing Engine0"},
		{"juniper-junos-evo-24.4R2-S4.11", "CHASSIS0", true, true, "CHASSIS0"},
	}
	for _, tc := range cases {
		t.Run(tc.platform, func(t *testing.T) {
			obs, syncs, _, decodeErrs := normalizeAll(t, tc.platform, "dev1", "hardware.json")
			if syncs != 1 || decodeErrs != 0 {
				t.Fatalf("syncs=%d decodeErrs=%d", syncs, decodeErrs)
			}
			byComp := map[string]map[Field]Observation{}
			for _, o := range obs {
				if o.Domain != DomainHardware {
					t.Fatalf("unexpected domain %s in %+v", o.Domain, o)
				}
				if byComp[o.Interface] == nil {
					byComp[o.Interface] = map[Field]Observation{}
				}
				byComp[o.Interface][o.Field] = o
			}
			ch := byComp[tc.chassisName]
			if ch[CompType].Str != "CHASSIS" {
				t.Fatalf("%s type = %q, want CHASSIS", tc.chassisName, ch[CompType].Str)
			}
			if ch[CompSerialNo].Str == "" {
				t.Errorf("%s serial-no missing", tc.chassisName)
			}
			if ch[CompDescription].Str == "" {
				t.Errorf("%s description missing", tc.chassisName)
			}
			if tc.wantPartNo && ch[CompPartNo].Str == "" {
				t.Errorf("%s part-no missing", tc.chassisName)
			}
			if tc.wantReboot && (ch[CompLastRebootReason].Str == "" || ch[CompLastRebootTime].Uint == 0) {
				t.Errorf("%s reboot fields missing: reason=%q time=%d", tc.chassisName, ch[CompLastRebootReason].Str, ch[CompLastRebootTime].Uint)
			}
			if sw := byComp[tc.wantCompSWVer][CompSoftwareVersion].Str; sw == "" {
				t.Errorf("%s software-version missing", tc.wantCompSWVer)
			}
		})
	}
}

func TestNormalize_hardwareFixtures_mapsPSUFanAndTemperatureWithZeroDecodeErrors(t *testing.T) {
	// EOS 4.34: IEEE-754 bytesVal PSUs, uintVal fan speeds, doubleVal temperatures
	eosObs, _, _, eosErrs := normalizeAll(t, "eos-4.34.0F", "eos1", "hardware.json")
	if eosErrs != 0 {
		t.Fatalf("eos decodeErrs=%d, want 0", eosErrs)
	}
	var eosPSUCap, eosPSUOut, eosTemp int
	var eosFans int
	for _, o := range eosObs {
		switch o.Field {
		case PSUCapacity:
			if o.Float <= 0 {
				t.Errorf("eos %s PSUCapacity = %v", o.Interface, o.Float)
			}
			eosPSUCap++
		case PSUOutputPower:
			eosPSUOut++
		case FanSpeedRPM:
			eosFans++
		case CompTempInstant:
			eosTemp++
		}
	}
	if eosPSUCap == 0 || eosPSUOut == 0 || eosFans == 0 || eosTemp == 0 {
		t.Fatalf("eos missing hardware fields: cap=%d out=%d fans=%d temp=%d", eosPSUCap, eosPSUOut, eosFans, eosTemp)
	}

	// PTX EVO 24.4: IEEE-754 bytesVal PSUs + enabled + used-power + fan speed + alarm-threshold (uintVal -> float)
	ptxObs, _, _, ptxErrs := normalizeAll(t, "juniper-junos-evo-24.4R2-S4.11", "ptx1", "hardware.json")
	if ptxErrs != 0 {
		t.Fatalf("ptx decodeErrs=%d, want 0", ptxErrs)
	}
	var ptxPSUCap, ptxEnabled, ptxUsedPower, ptxFans, ptxAlarmThresh int
	for _, o := range ptxObs {
		switch o.Field {
		case PSUCapacity:
			ptxPSUCap++
		case PSUEnabled:
			ptxEnabled++
		case CompUsedPower:
			ptxUsedPower++
		case FanSpeedRPM:
			ptxFans++
		case CompTempAlarmThreshold:
			ptxAlarmThresh++
		}
	}
	if ptxPSUCap == 0 || ptxEnabled == 0 || ptxUsedPower == 0 || ptxFans == 0 || ptxAlarmThresh == 0 {
		t.Fatalf("ptx missing hardware fields: cap=%d enabled=%d used=%d fans=%d thresh=%d", ptxPSUCap, ptxEnabled, ptxUsedPower, ptxFans, ptxAlarmThresh)
	}

	// MX204 23.4: Decimal64 temperatures + oper-status + allocated-power
	mxObs, _, _, mxErrs := normalizeAll(t, "juniper-junos-23.4R2-S4.11", "mx1", "hardware.json")
	if mxErrs != 0 {
		t.Fatalf("mx decodeErrs=%d, want 0", mxErrs)
	}
	var mxTemp, mxOper, mxAlloc int
	for _, o := range mxObs {
		switch o.Field {
		case CompTempInstant:
			mxTemp++
		case CompOperStatus:
			mxOper++
		case CompAllocatedPower:
			mxAlloc++
		}
	}
	if mxTemp == 0 || mxOper == 0 || mxAlloc == 0 {
		t.Fatalf("mx missing hardware fields: temp=%d oper=%d alloc=%d", mxTemp, mxOper, mxAlloc)
	}

	// Cisco IOS-XR 25.2.2: split SENSOR components with state/parent pointing to parent PSU/FAN
	xrObs, _, _, xrErrs := normalizeAll(t, "cisco-iosxr-25.2.2", "xr1", "hardware.json")
	if xrErrs != 0 {
		t.Fatalf("iosxr decodeErrs=%d, want 0", xrErrs)
	}
	var xrParentPSU, xrParentFan string
	var xrPSUOut, xrFanRPM, xrTemp int
	for _, o := range xrObs {
		if o.Interface == "0/PM0-Output Power" && o.Field == CompParent {
			xrParentPSU = o.Str
		}
		if o.Interface == "0/FT0-FAN_0 speed" && o.Field == CompParent {
			xrParentFan = o.Str
		}
		switch o.Field {
		case PSUOutputPower:
			xrPSUOut++
		case FanSpeedRPM:
			xrFanRPM++
		case CompTempInstant:
			xrTemp++
		}
	}
	if xrParentPSU != "0/PM0" || xrParentFan != "0/FT0-FAN_0" {
		t.Fatalf("iosxr parents = psu:%q fan:%q, want 0/PM0 and 0/FT0-FAN_0", xrParentPSU, xrParentFan)
	}
	if xrPSUOut == 0 || xrFanRPM == 0 || xrTemp == 0 {
		t.Fatalf("iosxr missing hardware fields: psuOut=%d fanRPM=%d temp=%d", xrPSUOut, xrFanRPM, xrTemp)
	}
}

func TestNormalize_hardware_stripsEnumPrefixAndPreservesOpticsDelete(t *testing.T) {
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("components", "component[name=Chassis]", "state", "type"), Val: gnmitest.Str("openconfig-platform-types:CHASSIS")},
			{Path: gnmitest.Path("components", "component[name=Chassis]", "state", "last-reboot-reason"), Val: gnmitest.Str("openconfig-platform-types:REBOOT_POWER_FAILURE")},
			{Path: gnmitest.Path("components", "component[name=Chassis]", "state", "last-reboot-time"), Val: gnmitest.Uint(1700000000000000000)},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("components", "component[name=Ethernet1]"),
			gnmitest.Path("system", "state", "hostname"),
		},
	}}}
	r := Normalize("dev1", resp, recv)
	if r.DecodeErrors != 0 || len(r.Observations) != 5 {
		t.Fatalf("got %d obs, %d errs: %+v", len(r.Observations), r.DecodeErrors, r.Observations)
	}
	if r.Observations[0].Domain != DomainHardware || r.Observations[0].Str != "CHASSIS" {
		t.Errorf("obs[0] = %+v", r.Observations[0])
	}
	if r.Observations[1].Str != "REBOOT_POWER_FAILURE" {
		t.Errorf("obs[1] = %+v", r.Observations[1])
	}
	if r.Observations[3].Domain != DomainOptics || !r.Observations[3].Delete || r.Observations[3].Field != "" {
		t.Errorf("component delete must stay DomainOptics, got %+v", r.Observations[3])
	}
	if r.Observations[4].Domain != DomainSystem || !r.Observations[4].Delete || r.Observations[4].Field != SysHostname {
		t.Errorf("system delete = %+v", r.Observations[4])
	}
}

func TestNormalize_systemDatetimeAndLastConfig(t *testing.T) {
	cases := []struct {
		platform       string
		wantDatetime   string
		wantLastConfig uint64
	}{
		{"eos-4.34.0F", "2026-11-30T10:54:55Z", 1796035329243681430},
		{"juniper-junos-23.4R2-S4.11", "", 1794846720533739789},
		{"juniper-junos-evo-24.4R2-S4.11", "2026-11-30T10:56:03Z", 1794846318778609548},
	}
	for _, tc := range cases {
		t.Run(tc.platform, func(t *testing.T) {
			obs, syncs, _, decodeErrs := normalizeAll(t, tc.platform, "dev1", "system.json")
			if syncs != 1 || decodeErrs != 0 {
				t.Fatalf("syncs=%d decodeErrs=%d", syncs, decodeErrs)
			}
			var gotDatetime string
			var gotLastConfig uint64
			for _, o := range obs {
				if o.Domain != DomainSystem || o.Interface != "" {
					t.Fatalf("unexpected observation %+v", o)
				}
				switch o.Field {
				case SysCurrentDatetime:
					gotDatetime = o.Str
				case SysLastConfigTimestamp:
					gotLastConfig = o.Uint
				}
			}
			if gotDatetime != tc.wantDatetime {
				t.Errorf("current-datetime = %q, want %q", gotDatetime, tc.wantDatetime)
			}
			if gotLastConfig != tc.wantLastConfig {
				t.Errorf("last-configuration-timestamp = %d, want %d", gotLastConfig, tc.wantLastConfig)
			}
		})
	}

	// IOS-XR reports RFC3339Nano with a numeric timezone offset under origin "openconfig".
	xrResp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Prefix:    &gnmipb.Path{Origin: "openconfig", Elem: []*gnmipb.PathElem{{Name: "system"}}},
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("state", "current-datetime"), Val: gnmitest.Str("2026-12-06T13:26:03.903+02:00")},
		},
		Delete: []*gnmipb.Path{
			gnmitest.Path("state", "last-configuration-timestamp"),
		},
	}}}
	r := Normalize("xr1", xrResp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 2 {
		t.Fatalf("Normalize IOS-XR = %d obs, %d unmapped, %d errs: %+v", len(r.Observations), r.Unmapped, r.DecodeErrors, r.Observations)
	}
	if o := r.Observations[0]; o.Domain != DomainSystem || o.Field != SysCurrentDatetime || o.Str != "2026-12-06T13:26:03.903+02:00" || o.Interface != "" {
		t.Errorf("obs[0] = %+v, want SysCurrentDatetime with +02:00 offset", o)
	}
	if o := r.Observations[1]; o.Domain != DomainSystem || o.Field != SysLastConfigTimestamp || !o.Delete {
		t.Errorf("obs[1] = %+v, want Delete for SysLastConfigTimestamp", o)
	}
}

func TestNormalize_hardware_psuCurrentsMemoryFirmwareAndHA(t *testing.T) {
	// 1. EOS 4.34: PSU input/output currents (IEEE-754 bytesVal), Chassis memory + firmware-version.
	eosObs, _, _, eosErrs := normalizeAll(t, "eos-4.34.0F", "eos1", "hardware.json")
	if eosErrs != 0 {
		t.Fatalf("eos decodeErrs=%d, want 0", eosErrs)
	}
	eosByComp := map[string]map[Field]Observation{}
	for _, o := range eosObs {
		if eosByComp[o.Interface] == nil {
			eosByComp[o.Interface] = map[Field]Observation{}
		}
		eosByComp[o.Interface][o.Field] = o
	}
	psu1 := eosByComp["PowerSupply1"]
	if psu1[PSUInputCurrent].Float < 0.25 || psu1[PSUInputCurrent].Float > 0.30 {
		t.Errorf("PowerSupply1 PSUInputCurrent = %+v, want ~0.2705 A", psu1[PSUInputCurrent])
	}
	if psu1[PSUOutputCurrent].Float < 4.2 || psu1[PSUOutputCurrent].Float > 4.35 {
		t.Errorf("PowerSupply1 PSUOutputCurrent = %+v, want ~4.2734 A", psu1[PSUOutputCurrent])
	}
	ch := eosByComp["Chassis"]
	if ch[CompMemoryAvailable].Uint != 8293916672 || ch[CompMemoryUtilized].Uint != 3100098560 {
		t.Errorf("Chassis memory = avail:%d util:%d", ch[CompMemoryAvailable].Uint, ch[CompMemoryUtilized].Uint)
	}
	if ch[CompFirmwareVersion].Str != "Aboot-norcal9-9.0.3-4core-14223577" {
		t.Errorf("Chassis firmware = %q", ch[CompFirmwareVersion].Str)
	}

	// 2. Junos EVO 24.4: PSU currents, RE0 HA fields, memory, firmware-version.
	ptxObs, _, _, ptxErrs := normalizeAll(t, "juniper-junos-evo-24.4R2-S4.11", "ptx1", "hardware.json")
	if ptxErrs != 0 {
		t.Fatalf("ptx decodeErrs=%d, want 0", ptxErrs)
	}
	ptxByComp := map[string]map[Field]Observation{}
	for _, o := range ptxObs {
		if ptxByComp[o.Interface] == nil {
			ptxByComp[o.Interface] = map[Field]Observation{}
		}
		ptxByComp[o.Interface][o.Field] = o
	}
	if psm0 := ptxByComp["PSM0"]; psm0[PSUInputCurrent].Float != 2.0 || psm0[PSUOutputCurrent].Float != 30.125 {
		t.Errorf("PSM0 currents = in:%v out:%v, want 2.0 / 30.125", psm0[PSUInputCurrent].Float, psm0[PSUOutputCurrent].Float)
	}
	re0 := ptxByComp["RE0"]
	if re0[CompRedundantRole].Str != "PRIMARY" {
		t.Errorf("RE0 redundant-role = %q, want PRIMARY", re0[CompRedundantRole].Str)
	}
	if o, ok := re0[CompSwitchoverReady]; !ok || o.Bool {
		t.Errorf("RE0 switchover-ready = (%+v, %v), want false", o, ok)
	}
	if o, ok := re0[CompLastSwitchoverTime]; !ok || o.Uint != 0 {
		t.Errorf("RE0 last-switchover-time = (%+v, %v), want 0", o, ok)
	}
	if re0[CompLastSwitchoverReason].Str != "No Switchover" {
		t.Errorf("RE0 last-switchover-reason = %q, want \"No Switchover\"", re0[CompLastSwitchoverReason].Str)
	}
	if o, ok := re0[CompEquipMismatch]; !ok || o.Bool {
		t.Errorf("RE0 equipment-mismatch = (%+v, %v), want false", o, ok)
	}
	if re0[CompFirmwareVersion].Str != "28.01" {
		t.Errorf("RE0 firmware-version = %q, want 28.01", re0[CompFirmwareVersion].Str)
	}
	if re0[CompMemoryAvailable].Uint != 68719476736 || re0[CompMemoryUtilized].Uint != 12194168832 {
		t.Errorf("RE0 memory = avail:%d util:%d", re0[CompMemoryAvailable].Uint, re0[CompMemoryUtilized].Uint)
	}

	// 3. last-switchover-reason/trigger strips OpenConfig enum prefix, while details preserves colons;
	// IOS-XR child current sensors 0/PM0-{Input,Output} Current decode to PSU{Input,Output}Current.
	resp := &gnmipb.SubscribeResponse{Response: &gnmipb.SubscribeResponse_Update{Update: &gnmipb.Notification{
		Timestamp: 1000,
		Update: []*gnmipb.Update{
			{Path: gnmitest.Path("components", "component[name=RE0]", "state", "redundant-role"), Val: gnmitest.Str("openconfig-platform-types:SECONDARY")},
			{Path: gnmitest.Path("components", "component[name=RE0]", "state", "last-switchover-reason", "trigger"), Val: gnmitest.Str("openconfig-platform-types:USER_INITIATED")},
			{Path: gnmitest.Path("components", "component[name=RE1]", "state", "last-switchover-reason", "details"), Val: gnmitest.Str("Reason: manual switchover")},
			{Path: gnmitest.Path("components", "component[name=0/PM0-Input Current]", "power-supply", "state", "input-current"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BytesVal{BytesVal: []byte{0x3f, 0x80, 0x00, 0x00}}}},
			{Path: gnmitest.Path("components", "component[name=0/PM0-Output Current]", "power-supply", "state", "output-current"), Val: &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BytesVal{BytesVal: []byte{0x41, 0x20, 0x00, 0x00}}}},
		},
	}}}
	r := Normalize("dev1", resp, recv)
	if r.DecodeErrors != 0 || r.Unmapped != 0 || len(r.Observations) != 5 {
		t.Fatalf("Normalize = %d obs, %d unmapped, %d errs: %+v", len(r.Observations), r.Unmapped, r.DecodeErrors, r.Observations)
	}
	if r.Observations[0].Field != CompRedundantRole || r.Observations[0].Str != "SECONDARY" {
		t.Errorf("obs[0] = %+v, want CompRedundantRole=SECONDARY", r.Observations[0])
	}
	if r.Observations[1].Field != CompLastSwitchoverReason || r.Observations[1].Str != "USER_INITIATED" {
		t.Errorf("obs[1] = %+v, want CompLastSwitchoverReason=USER_INITIATED", r.Observations[1])
	}
	if r.Observations[2].Field != CompLastSwitchoverReason || r.Observations[2].Str != "Reason: manual switchover" {
		t.Errorf("obs[2] = %+v, want preserved details string", r.Observations[2])
	}
	if r.Observations[3].Interface != "0/PM0-Input Current" || r.Observations[3].Field != PSUInputCurrent || r.Observations[3].Float != 1.0 {
		t.Errorf("obs[3] = %+v, want 0/PM0-Input Current PSUInputCurrent=1.0", r.Observations[3])
	}
	if r.Observations[4].Interface != "0/PM0-Output Current" || r.Observations[4].Field != PSUOutputCurrent || r.Observations[4].Float != 10.0 {
		t.Errorf("obs[4] = %+v, want 0/PM0-Output Current PSUOutputCurrent=10.0", r.Observations[4])
	}
}
