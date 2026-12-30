package state

import (
	"fmt"
	"math"
	"reflect"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func replayHardwareFixture(t *testing.T, platform, devName string) (*Store, DeviceHardware) {
	t.Helper()
	return replayHardwareFiles(t, platform, devName, "hardware.json")
}

// replayEOSHardware replays EOS 4.34 sample files, in order, into a fresh store
// holding one device "eos1".
func replayEOSHardware(t *testing.T, files ...string) (*Store, DeviceHardware) {
	t.Helper()
	return replayHardwareFiles(t, "eos-4.34.0F", "eos1", files...)
}

func replayHardwareFiles(t *testing.T, platform, devName string, files ...string) (*Store, DeviceHardware) {
	t.Helper()
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	st.AddDevice(Device{
		Name: devName, Platform: platform, Address: "192.0.2.1:6030",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	st.SetStream(devName, semantic.DomainHardware, gnmi.StreamConnected, nil, at(0))
	for _, file := range files {
		for _, resp := range loadFixture(t, platform, file) {
			res := semantic.Normalize(devName, resp, at(1))
			if res.DecodeErrors != 0 {
				t.Fatalf("%s: decodeErrors=%d", platform, res.DecodeErrors)
			}
			if len(res.Observations) > 0 {
				st.Apply(res.Observations)
			}
			if res.Sync {
				st.SetStream(devName, semantic.DomainHardware, gnmi.StreamSynced, nil, at(1))
			}
		}
	}
	hw, ok := st.Hardware(devName)
	if !ok {
		t.Fatalf("%s: Hardware(%s) not found", platform, devName)
	}
	return st, hw
}

func TestStore_hardware_eosFixture_rollsUpPSUExcludesSensorDuplicatesAndDomTemp(t *testing.T) {
	_, hw := replayHardwareFixture(t, "eos-4.34.0F", "eos1")

	if hw.TotalPowerW == nil || math.Abs(*hw.TotalPowerW-107.74) > 0.2 {
		t.Fatalf("TotalPowerW = %v, want ~107.74", hw.TotalPowerW)
	}
	if hw.PowerCapacityW == nil || math.Abs(*hw.PowerCapacityW-1000.0) > 0.1 {
		t.Fatalf("PowerCapacityW = %v, want 1000", hw.PowerCapacityW)
	}
	if len(hw.PSUs) != 2 || hw.PSUFaultCount != 0 {
		t.Fatalf("PSUs = %+v (faults=%d), want 2 healthy", hw.PSUs, hw.PSUFaultCount)
	}
	// FanSensor1/1 & FanSensor1/2 (type SENSOR) MUST be excluded so only 2 real FANs remain.
	if len(hw.Fans) != 2 || hw.FanFaultCount != 0 {
		t.Fatalf("Fans = %+v (faults=%d), want 2 healthy (no FanSensor duplicates)", hw.Fans, hw.FanFaultCount)
	}
	// DomTemperatureSensor5 MUST be excluded -> 3 chassis sensors, max ~41.84°C.
	if len(hw.TempSensors) != 3 || hw.TempAlarmCount != 0 {
		t.Fatalf("TempSensors = %+v (alarms=%d), want 3", hw.TempSensors, hw.TempAlarmCount)
	}
	if hw.MaxTempC == nil || math.Abs(*hw.MaxTempC-41.84) > 0.1 {
		t.Fatalf("MaxTempC = %v, want ~41.84", hw.MaxTempC)
	}
}

func TestStore_hardware_ptxEvoFixture_avoidsPowerDoubleCountAndExcludesPortTemps(t *testing.T) {
	_, hw := replayHardwareFixture(t, "juniper-junos-evo-24.4R2-S4.11", "ptx1")

	// PSM0 (362.26W) + PSM1 (494.38W) = 856.64W — MUST NOT add CHASSIS0 (868W) or RE0 (50W)!
	if hw.TotalPowerW == nil || math.Abs(*hw.TotalPowerW-856.64) > 0.2 {
		t.Fatalf("TotalPowerW = %v, want ~856.64", hw.TotalPowerW)
	}
	if hw.PowerCapacityW == nil || math.Abs(*hw.PowerCapacityW-6000.0) > 0.1 {
		t.Fatalf("PowerCapacityW = %v, want 6000", hw.PowerCapacityW)
	}
	if len(hw.PSUs) != 2 || hw.PSUFaultCount != 0 {
		t.Fatalf("PSUs = %+v", hw.PSUs)
	}
	if len(hw.Fans) != 2 || hw.FanFaultCount != 0 {
		t.Fatalf("Fans = %+v", hw.Fans)
	}
	// PORT and TRANSCEIVER temps excluded -> 2 sensors, MaxTempC = 74°C, zero alarm-threshold omitted.
	if len(hw.TempSensors) != 2 || hw.MaxTempC == nil || math.Abs(*hw.MaxTempC-74.0) > 0.1 {
		t.Fatalf("TempSensors = %+v MaxTempC = %v, want 2 sensors max 74", hw.TempSensors, hw.MaxTempC)
	}
	for _, ts := range hw.TempSensors {
		if ts.AlarmThresholdC != nil {
			t.Errorf("sensor %s AlarmThresholdC = %v, want nil for unconfigured 0", ts.Name, *ts.AlarmThresholdC)
		}
	}
}

func TestStore_hardware_mx204Fixture_ignoresZeroTempPlaceholder(t *testing.T) {
	_, hw := replayHardwareFixture(t, "juniper-junos-23.4R2-S4.11", "mx1")

	if hw.TotalPowerW != nil {
		t.Fatalf("MX204 TotalPowerW = %v, want nil (no power telemetry)", *hw.TotalPowerW)
	}
	if len(hw.PSUs) != 2 || hw.PSUFaultCount != 0 {
		t.Fatalf("PSUs = %+v, want 2 PEMs", hw.PSUs)
	}
	if len(hw.Fans) != 3 || hw.FanFaultCount != 0 {
		t.Fatalf("Fans = %+v, want 3 Fan Trays", hw.Fans)
	}
	// FPC0 reports 0.0°C placeholder -> excluded; only Routing Engine0 (46°C) kept.
	if len(hw.TempSensors) != 1 || hw.TempSensors[0].Name != "Routing Engine0" || hw.MaxTempC == nil || math.Abs(*hw.MaxTempC-46.0) > 0.1 {
		t.Fatalf("TempSensors = %+v MaxTempC = %v", hw.TempSensors, hw.MaxTempC)
	}
}

func TestStore_hardware_powerPrecedenceFaultCountsAndEvents(t *testing.T) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "sw1", Platform: "arista-eos", Address: "192.0.2.5:6030",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})

	// 1. Chassis used-power fallback when no PSU power exists; empty PSU slot is NOT a fault.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "Chassis", Field: semantic.CompType, Str: "CHASSIS", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "Chassis", Field: semantic.CompUsedPower, Uint: 420, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU2", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU2", Field: semantic.CompEmpty, Bool: true, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU2", Field: semantic.CompOperStatus, Str: "INACTIVE", RecvTS: at(1)},
	})
	hw, _ := st.Hardware("sw1")
	if hw.TotalPowerW == nil || *hw.TotalPowerW != 420 || hw.PSUFaultCount != 0 {
		t.Fatalf("chassis fallback / empty slot: TotalPowerW=%v faults=%d", hw.TotalPowerW, hw.PSUFaultCount)
	}

	// 2. PSU input_power overrides output_power and chassis used_power; faults detected across PSU, fan, temp.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.PSUInputPower, Float: 250.5, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.PSUOutputPower, Float: 220.0, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.PSUEnabled, Bool: false, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "Fan1", Field: semantic.CompType, Str: "FAN", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "Fan1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "Fan1", Field: semantic.FanSpeedRPM, Uint: 0, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "Temp1", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "Temp1", Field: semantic.CompTempInstant, Float: 82.5, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "Temp1", Field: semantic.CompTempAlarm, Bool: true, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "Temp1", Field: semantic.CompTempAlarmThreshold, Float: 80.0, RecvTS: at(2)},
	})
	hw, _ = st.Hardware("sw1")
	if hw.TotalPowerW == nil || math.Abs(*hw.TotalPowerW-250.5) > 1e-6 {
		t.Fatalf("input_power precedence failed: got %v, want 250.5", hw.TotalPowerW)
	}
	if hw.PSUFaultCount != 1 || hw.FanFaultCount != 1 || hw.TempAlarmCount != 1 {
		t.Fatalf("fault counts = psu:%d fan:%d temp:%d, want 1/1/1", hw.PSUFaultCount, hw.FanFaultCount, hw.TempAlarmCount)
	}
	if len(hw.TempSensors) != 1 || hw.TempSensors[0].AlarmThresholdC == nil || *hw.TempSensors[0].AlarmThresholdC != 80.0 {
		t.Fatalf("TempSensors = %+v", hw.TempSensors)
	}
	all := st.AllHardware()
	if len(all) != 1 || all[0].Device != "sw1" {
		t.Fatalf("AllHardware = %+v", all)
	}

	// Verify HardwareUpdate events were published.
	var sawHW bool
	for _, ev := range sk.events {
		if ev.Kind == HardwareUpdate && ev.Hardware != nil && ev.Hardware.PSUFaultCount == 1 {
			sawHW = true
		}
	}
	if !sawHW {
		t.Fatal("missing HardwareUpdate event with PSUFaultCount=1")
	}
}

func TestStore_hardware_ignoredComponentsDoNotEmitHardwareEvents(t *testing.T) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "sw1", Platform: "arista-eos", Address: "192.0.2.5:6030",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	// Seed one real PSU so hardware.hasData() is true.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(1)},
	})
	sk.reset()

	// Transceiver, Port, and DomTemperatureSensor updates do not contribute to DeviceHardware
	// and must not trigger full hardware snapshot events.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "Ethernet1", Field: semantic.CompType, Str: "TRANSCEIVER", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "Ethernet1", Field: semantic.CompTempInstant, Float: 42.0, RecvTS: at(2)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "DomTemperatureSensor1", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "DomTemperatureSensor1", Field: semantic.CompTempInstant, Float: 45.0, RecvTS: at(2)},
	})
	for _, ev := range sk.events {
		if ev.Kind == HardwareUpdate {
			t.Fatalf("ignored hardware component emitted spurious HardwareUpdate: %+v", ev)
		}
	}

	// If a component arrives with temp first (included) and later gets typed as TRANSCEIVER (excluded),
	// that transition MUST emit a HardwareUpdate so subscribers see it removed.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "XcvrLate", Field: semantic.CompTempInstant, Float: 55.0, RecvTS: at(3)},
	})
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "XcvrLate", Field: semantic.CompType, Str: "TRANSCEIVER", RecvTS: at(4)},
	})
	var sawRemoval bool
	for _, ev := range sk.events {
		if ev.Kind == HardwareUpdate && ev.Hardware != nil && len(ev.Hardware.TempSensors) == 0 {
			sawRemoval = true
		}
	}
	if !sawRemoval {
		t.Fatalf("transition from included to excluded component did not emit HardwareUpdate: %+v", sk.events)
	}
}

func TestStore_hardware_iosxrFixture_mergesChildSensorsAndExcludesModuleTemp(t *testing.T) {
	_, hw := replayHardwareFixture(t, "cisco-iosxr-25.2.2", "xr1")

	// 0/PM0 (60W) + 0/PM1 (55W) = 115W output power, 400W + 400W = 800W capacity.
	if hw.TotalPowerW == nil || math.Abs(*hw.TotalPowerW-115.0) > 0.1 {
		t.Fatalf("TotalPowerW = %v, want 115.0", hw.TotalPowerW)
	}
	if hw.PowerCapacityW == nil || math.Abs(*hw.PowerCapacityW-800.0) > 0.1 {
		t.Fatalf("PowerCapacityW = %v, want 800.0", hw.PowerCapacityW)
	}
	if len(hw.PSUs) != 2 || hw.PSUFaultCount != 0 {
		t.Fatalf("PSUs = %+v (faults=%d), want 2 healthy", hw.PSUs, hw.PSUFaultCount)
	}
	if hw.PSUs[0].Name != "0/PM0" || hw.PSUs[0].OutputPowerW == nil || math.Abs(*hw.PSUs[0].OutputPowerW-60.0) > 0.1 ||
		hw.PSUs[0].InputVoltageV == nil || math.Abs(*hw.PSUs[0].InputVoltageV-238.0) > 0.1 ||
		hw.PSUs[0].OutputVoltageV == nil || math.Abs(*hw.PSUs[0].OutputVoltageV-12.0) > 0.1 {
		t.Fatalf("PSU[0] = %+v, want 0/PM0 with 60W out, 238V in, 12V out", hw.PSUs[0])
	}
	// Two real fans (0/FT0-FAN_0 and 0/PM0-FAN_0) with RPM merged from child speed sensors, no duplicate speed components.
	if len(hw.Fans) != 2 || hw.FanFaultCount != 0 {
		t.Fatalf("Fans = %+v (faults=%d), want 2 healthy", hw.Fans, hw.FanFaultCount)
	}
	if hw.Fans[0].Name != "0/FT0-FAN_0" || hw.Fans[0].SpeedRPM == nil || *hw.Fans[0].SpeedRPM != 13235 || hw.Fans[0].OperStatus != "ACTIVE" {
		t.Fatalf("Fan[0] = %+v, want 0/FT0-FAN_0 13235 RPM ACTIVE", hw.Fans[0])
	}
	if hw.Fans[1].Name != "0/PM0-FAN_0" || hw.Fans[1].SpeedRPM == nil || *hw.Fans[1].SpeedRPM != 3232 {
		t.Fatalf("Fan[1] = %+v, want 0/PM0-FAN_0 3232 RPM", hw.Fans[1])
	}
	// TenGigE0/0/0/3-Module Temp must be excluded; 4 chassis/PSU temp sensors remain, max 45°C.
	if len(hw.TempSensors) != 4 || hw.TempAlarmCount != 0 {
		t.Fatalf("TempSensors = %+v (alarms=%d), want 4", hw.TempSensors, hw.TempAlarmCount)
	}
	for _, ts := range hw.TempSensors {
		if ts.Name == "TenGigE0/0/0/3-Module Temp" {
			t.Fatalf("transceiver module temp must be excluded from chassis TempSensors")
		}
	}
	if hw.MaxTempC == nil || math.Abs(*hw.MaxTempC-45.0) > 0.1 {
		t.Fatalf("MaxTempC = %v, want 45.0", hw.MaxTempC)
	}
}

func TestStore_hardware_iosxrChildSensorBeforeCompState_noPhantomPSUOrFan(t *testing.T) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.1:9339",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	// Child PSU and Fan sensor updates arrive BEFORE /components/component/state (compType == "").
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM0", Field: semantic.PSUCapacity, Float: 400.0, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM0-Output Power", Field: semantic.PSUOutputPower, Float: 60.0, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM0-Input Voltage", Field: semantic.PSUInputVoltage, Float: 238.0, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/FT0-FAN_0 speed", Field: semantic.FanSpeedRPM, Uint: 13235, RecvTS: at(1)},
	})
	hw, _ := st.Hardware("xr1")
	if len(hw.PSUs) != 1 || hw.PSUs[0].Name != "0/PM0" || hw.PSUs[0].OutputPowerW == nil || *hw.PSUs[0].OutputPowerW != 60.0 {
		t.Fatalf("before compState: PSUs = %+v, want only 0/PM0 with merged 60W", hw.PSUs)
	}
	if len(hw.Fans) != 0 {
		t.Fatalf("before compState: Fans = %+v, want 0 (no phantom speed sensor fan)", hw.Fans)
	}

	// Now compState arrives for 0/FT0-FAN_0; fan inherits 13235 RPM from child sensor.
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/FT0-FAN_0", Field: semantic.CompType, Str: "FAN", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/FT0-FAN_0 speed", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/FT0-FAN_0 speed", Field: semantic.CompParent, Str: "0/FT0-FAN_0", RecvTS: at(2)},
	})
	hw, _ = st.Hardware("xr1")
	if len(hw.Fans) != 1 || hw.Fans[0].Name != "0/FT0-FAN_0" || hw.Fans[0].SpeedRPM == nil || *hw.Fans[0].SpeedRPM != 13235 {
		t.Fatalf("after compState: Fans = %+v, want 0/FT0-FAN_0 with 13235 RPM", hw.Fans)
	}

	// Subsequent update to child sensor RPM triggers HardwareUpdate event!
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/FT0-FAN_0 speed", Field: semantic.FanSpeedRPM, Uint: 0, RecvTS: at(3)},
	})
	var sawFault bool
	for _, ev := range sk.events {
		if ev.Kind == HardwareUpdate && ev.Hardware != nil && ev.Hardware.FanFaultCount == 1 {
			sawFault = true
		}
	}
	if !sawFault {
		t.Fatalf("child fan sensor update to 0 RPM must emit HardwareUpdate with FanFaultCount=1, events=%+v", sk.events)
	}
}

func TestStore_hardware_fanTrayOperStatusEmitsUpdateAndEmptyPSUSkipsChildSensors(t *testing.T) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.1:9339",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/FT0", Field: semantic.CompType, Str: "FAN_TRAY", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/FT0", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/FT0-FAN_0", Field: semantic.CompType, Str: "FAN", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/FT0-FAN_0", Field: semantic.CompParent, Str: "0/FT0", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM1", Field: semantic.CompEmpty, Bool: true, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM1-Output Power", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM1-Output Power", Field: semantic.CompParent, Str: "0/PM1", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM1-Output Power", Field: semantic.PSUOutputPower, Float: 55.0, RecvTS: at(1)},
	})
	hw, _ := st.Hardware("xr1")
	if len(hw.PSUs) != 1 || hw.PSUs[0].OutputPowerW != nil {
		t.Fatalf("empty PSU must not inherit stale child sensor power: %+v", hw.PSUs)
	}

	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/FT0", Field: semantic.CompOperStatus, Str: "INACTIVE", RecvTS: at(2)},
	})
	var sawTrayFault bool
	for _, ev := range sk.events {
		if ev.Kind == HardwareUpdate && ev.Hardware != nil && ev.Hardware.FanFaultCount == 1 {
			sawTrayFault = true
		}
	}
	if !sawTrayFault {
		t.Fatalf("FAN_TRAY oper-status transition to INACTIVE must emit HardwareUpdate with FanFaultCount=1, events=%+v", sk.events)
	}
}

func TestStore_hardware_reconcilePrunesComponentTypesAndPendingLeaves(t *testing.T) {
	st, _ := newFactsStore()
	hwObs := func(comp string, f semantic.Field, str string, ts float64) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainHardware, Device: "leaf01", Interface: comp, Field: f, Str: str, RecvTS: at(ts)}
	}
	st.SetStream("leaf01", semantic.DomainHardware, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		hwObs("PSU9", semantic.CompType, "POWER_SUPPLY", 1),     // typed, gone after the outage
		hwObs("Orphan1", semantic.CompSerialNo, "SN-ORPHAN", 1), // leaf with no type ever
		hwObs("PSU1", semantic.CompType, "POWER_SUPPLY", 1),     // re-sent after the reconnect
		hwObs("PSU1", semantic.CompOperStatus, "ACTIVE", 1),
	})
	st.SetStream("leaf01", semantic.DomainHardware, gnmi.StreamSynced, nil, at(1.5))

	st.SetStream("leaf01", semantic.DomainHardware, gnmi.StreamDisconnected, nil, at(4))
	st.SetStream("leaf01", semantic.DomainHardware, gnmi.StreamConnected, nil, at(5))
	// Within the sync a chassis leaf arrives before its type: it must still be buffered and applied.
	st.Apply([]semantic.Observation{
		hwObs("PSU1", semantic.CompType, "POWER_SUPPLY", 5.1),
		hwObs("Chassis", semantic.CompSerialNo, "SN-CHASSIS", 5.1),
	})
	st.Apply([]semantic.Observation{hwObs("Chassis", semantic.CompType, "CHASSIS", 5.2)})
	st.SetStream("leaf01", semantic.DomainHardware, gnmi.StreamSynced, nil, at(6))

	dev := st.getDevice("leaf01")
	dev.mu.RLock()
	defer dev.mu.RUnlock()
	hw := domainStoreOf[*hardwareStore](dev, semantic.DomainHardware)
	for _, gone := range []string{"PSU9", "Orphan1"} {
		if _, ok := hw.components[gone]; ok {
			t.Errorf("hwComponents still holds %s after sync", gone)
		}
		if _, ok := hw.compTypes[gone]; ok {
			t.Errorf("compTypes still holds %s after sync", gone)
		}
		if _, ok := hw.compPending[gone]; ok {
			t.Errorf("compPending still holds %s after sync", gone)
		}
	}
	if hw.compTypes["PSU1"] != "POWER_SUPPLY" || hw.compTypes["Chassis"] != "CHASSIS" {
		t.Errorf("re-sent component types lost: %v", hw.compTypes)
	}
	if dev.facts.SerialNo != "SN-CHASSIS" {
		t.Errorf("buffered chassis leaf not applied: SerialNo=%q", dev.facts.SerialNo)
	}
}

func TestHardware_psuCurrents_eosEvoAndIOSXRChildMerge(t *testing.T) {
	// EOS 4.34 fixture PSU currents
	_, eosHW := replayHardwareFixture(t, "eos-4.34.0F", "eos1")
	if len(eosHW.PSUs) != 2 || eosHW.PSUs[0].InputCurrentA == nil || math.Abs(*eosHW.PSUs[0].InputCurrentA-0.2705) > 0.01 ||
		eosHW.PSUs[0].OutputCurrentA == nil || math.Abs(*eosHW.PSUs[0].OutputCurrentA-4.2734) > 0.01 {
		t.Fatalf("EOS PSU[0] currents = %+v", eosHW.PSUs[0])
	}

	// Junos EVO fixture PSU currents
	_, ptxHW := replayHardwareFixture(t, "juniper-junos-evo-24.4R2-S4.11", "ptx1")
	if len(ptxHW.PSUs) != 2 || ptxHW.PSUs[0].InputCurrentA == nil || *ptxHW.PSUs[0].InputCurrentA != 2.0 ||
		ptxHW.PSUs[0].OutputCurrentA == nil || *ptxHW.PSUs[0].OutputCurrentA != 30.125 {
		t.Fatalf("EVO PSU[0] currents = %+v", ptxHW.PSUs[0])
	}

	// IOS-XR child current sensors arrive BEFORE CompType and fold onto parent PSU 0/PM0 without leaking standalone PSUs.
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.1:9339",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM0", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM0-Input Current", Field: semantic.PSUInputCurrent, Float: 1.5, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM0-Output Current", Field: semantic.PSUOutputCurrent, Float: 12.25, RecvTS: at(1)},
	})
	hw, _ := st.Hardware("xr1")
	if len(hw.PSUs) != 1 || hw.PSUs[0].Name != "0/PM0" {
		t.Fatalf("IOS-XR leaked standalone PSU from current sensor: %+v", hw.PSUs)
	}
	if hw.PSUs[0].InputCurrentA == nil || *hw.PSUs[0].InputCurrentA != 1.5 ||
		hw.PSUs[0].OutputCurrentA == nil || *hw.PSUs[0].OutputCurrentA != 12.25 {
		t.Fatalf("IOS-XR PSU currents not merged: %+v", hw.PSUs[0])
	}

	// Subsequent update when sensors get CompType="SENSOR" and CompParent="0/PM0" stays clean.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM0-Input Current", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM0-Input Current", Field: semantic.CompParent, Str: "0/PM0", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "xr1", Interface: "0/PM0-Input Current", Field: semantic.PSUInputCurrent, Float: 1.75, RecvTS: at(2)},
	})
	hw, _ = st.Hardware("xr1")
	if len(hw.PSUs) != 1 || *hw.PSUs[0].InputCurrentA != 1.75 {
		t.Fatalf("IOS-XR PSU after SENSOR type: %+v", hw.PSUs)
	}
}

func TestHardware_modules_redundancySwitchoverAndMemory(t *testing.T) {
	// 1. Junos EVO fixture: includes CHASSIS0 and RE0 ONLY, excludes PORT/TRANSCEIVER (including 41 zero-memory ports), PSU, FAN, SENSOR.
	_, ptxHW := replayHardwareFixture(t, "juniper-junos-evo-24.4R2-S4.11", "ptx1")
	if len(ptxHW.Modules) != 2 {
		t.Fatalf("EVO Modules len = %d, want 2 (CHASSIS0, RE0): %+v", len(ptxHW.Modules), ptxHW.Modules)
	}
	if ptxHW.Modules[0].Name != "CHASSIS0" || ptxHW.Modules[1].Name != "RE0" {
		t.Fatalf("EVO Modules order = %q, %q; want CHASSIS0, RE0", ptxHW.Modules[0].Name, ptxHW.Modules[1].Name)
	}
	re0 := ptxHW.Modules[1]
	if re0.Type != "CONTROLLER_CARD" || re0.FirmwareVersion != "28.01" || re0.RedundantRole != "PRIMARY" ||
		re0.SwitchoverReady == nil || *re0.SwitchoverReady ||
		re0.LastSwitchoverTime != nil || re0.LastSwitchoverReason != "No Switchover" ||
		re0.EquipmentMismatch == nil || *re0.EquipmentMismatch ||
		re0.LastRebootTime == nil || re0.LastRebootTime.UnixNano() != 1785379910811715456 ||
		re0.LastRebootReason != "REBOOT_USER_INITIATED" ||
		re0.MemoryAvailableBytes == nil || *re0.MemoryAvailableBytes != 68719476736 ||
		re0.MemoryUtilizedBytes == nil || *re0.MemoryUtilizedBytes != 12194168832 {
		t.Fatalf("EVO RE0 module = %+v", re0)
	}

	// 2. EOS fixture: Chassis only (excludes OPERATING_SYSTEM EOS, TRANSCEIVER Ethernet1, PSUs, Fans, Sensors).
	_, eosHW := replayHardwareFixture(t, "eos-4.34.0F", "eos1")
	if len(eosHW.Modules) != 1 || eosHW.Modules[0].Name != "Chassis" {
		t.Fatalf("EOS Modules = %+v, want [Chassis]", eosHW.Modules)
	}
	if eosHW.Modules[0].MemoryAvailableBytes == nil || *eosHW.Modules[0].MemoryAvailableBytes != 8293916672 ||
		eosHW.Modules[0].MemoryUtilizedBytes == nil || *eosHW.Modules[0].MemoryUtilizedBytes != 3100098560 ||
		eosHW.Modules[0].FirmwareVersion != "Aboot-norcal9-9.0.3-4core-14223577" {
		t.Fatalf("EOS Chassis module = %+v", eosHW.Modules[0])
	}

	// 3. MX204 fixture: Chassis, FPC0 (LINECARD), Routing Engine0 (CONTROLLER_CARD).
	_, mxHW := replayHardwareFixture(t, "juniper-junos-23.4R2-S4.11", "mx1")
	if len(mxHW.Modules) != 3 || mxHW.Modules[0].Name != "Chassis" || mxHW.Modules[1].Name != "FPC0" || mxHW.Modules[2].Name != "Routing Engine0" {
		t.Fatalf("MX204 Modules = %+v", mxHW.Modules)
	}
	if mxHW.Modules[1].FirmwareVersion != "PC Bios" || mxHW.Modules[2].MemoryAvailableBytes == nil || *mxHW.Modules[2].MemoryAvailableBytes != 17179869184 {
		t.Fatalf("MX204 module details = %+v", mxHW.Modules)
	}

	// 4. Synthetic test: FABRIC, CPU, untyped component with non-zero memory/HA, 41 zero-memory PORT/TRANSCEIVER
	// do not emit noisy HardwareUpdate events, empty reason doesn't overwrite non-empty reason, and snapshot deep-copies pointers.
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "sw1", Platform: "juniper-junos-evo", Address: "192.0.2.9:50051",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "FAB0", Field: semantic.CompType, Str: "FABRIC", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "CPU0", Field: semantic.CompType, Str: "CPU", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompRedundantRole, Str: "BACKUP", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompSwitchoverReady, Bool: true, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompLastSwitchoverTime, Uint: 1700000000, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompLastSwitchoverReason, Str: "USER_INITIATED", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompLastSwitchoverReason, Str: "", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompEquipMismatch, Bool: true, RecvTS: at(1)},
	})
	sk.reset()
	for i := range 41 {
		port := "FPC0:PIC0:PORT" + string(rune('A'+i%26)) + string(rune('0'+i/26))
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainHardware, Device: "sw1", Interface: port, Field: semantic.CompType, Str: "PORT", RecvTS: at(2)},
			{Domain: semantic.DomainHardware, Device: "sw1", Interface: port, Field: semantic.CompFirmwareVersion, Str: "0.0", RecvTS: at(2)},
			{Domain: semantic.DomainHardware, Device: "sw1", Interface: port, Field: semantic.CompMemoryAvailable, Uint: 0, RecvTS: at(2)},
			{Domain: semantic.DomainHardware, Device: "sw1", Interface: port, Field: semantic.CompMemoryUtilized, Uint: 0, RecvTS: at(2)},
			{Domain: semantic.DomainHardware, Device: "sw1", Interface: port + ":Xcvr0", Field: semantic.CompType, Str: "TRANSCEIVER", RecvTS: at(2)},
			{Domain: semantic.DomainHardware, Device: "sw1", Interface: port + ":Xcvr0", Field: semantic.CompMemoryAvailable, Uint: 0, RecvTS: at(2)},
		})
	}
	if n := sk.count(HardwareUpdate); n != 0 {
		t.Fatalf("41 zero-memory PORT/TRANSCEIVER components emitted %d HardwareUpdate events, want 0", n)
	}
	hw, _ := st.Hardware("sw1")
	if len(hw.Modules) != 3 {
		t.Fatalf("Modules = %+v, want 3 (CPU0, FAB0, HA-MOD)", hw.Modules)
	}
	ha := hw.Modules[2]
	if ha.Name != "HA-MOD" || ha.LastSwitchoverReason != "USER_INITIATED" ||
		ha.LastSwitchoverTime == nil || ha.LastSwitchoverTime.Unix() != 1700000000 ||
		ha.SwitchoverReady == nil || !*ha.SwitchoverReady ||
		ha.EquipmentMismatch == nil || !*ha.EquipmentMismatch {
		t.Fatalf("HA-MOD = %+v", ha)
	}
	if !hw.HasData() {
		t.Fatal("HasData() = false for module-only DeviceHardware, want true")
	}

	// Deep copy check on snapshot pointers.
	*ha.SwitchoverReady = false
	*ha.LastSwitchoverTime = time.Unix(0, 0)
	hw2, _ := st.Hardware("sw1")
	if !*hw2.Modules[2].SwitchoverReady || hw2.Modules[2].LastSwitchoverTime.Unix() != 1700000000 {
		t.Fatal("mutating returned HardwareModuleState snapshot leaked into store")
	}

	// Leaf deletes clear each new hardware field cleanly.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(3)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.PSUInputCurrent, Float: 1.0, RecvTS: at(3)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.PSUOutputCurrent, Float: 2.0, RecvTS: at(3)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompFirmwareVersion, Str: "1.2", RecvTS: at(3)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompLastRebootTime, Uint: 1700000100, RecvTS: at(3)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompLastRebootReason, Str: "REBOOT_POWER_FAILURE", RecvTS: at(3)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompMemoryAvailable, Uint: 1024, RecvTS: at(3)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompMemoryUtilized, Uint: 512, RecvTS: at(3)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.PSUInputCurrent, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PSU1", Field: semantic.PSUOutputCurrent, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompFirmwareVersion, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompRedundantRole, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompSwitchoverReady, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompLastSwitchoverTime, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompLastSwitchoverReason, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompLastRebootTime, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompLastRebootReason, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompEquipMismatch, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompMemoryAvailable, Delete: true, RecvTS: at(4)},
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "HA-MOD", Field: semantic.CompMemoryUtilized, Delete: true, RecvTS: at(4)},
	})
	hw3, _ := st.Hardware("sw1")
	if len(hw3.PSUs) != 1 || hw3.PSUs[0].InputCurrentA != nil || hw3.PSUs[0].OutputCurrentA != nil {
		t.Fatalf("PSU currents not cleared on Delete: %+v", hw3.PSUs)
	}
	if len(hw3.Modules) != 2 {
		t.Fatalf("HA-MOD should drop out of Modules once all HA/memory fields deleted, got %+v", hw3.Modules)
	}
}

func TestHardwareStore_tempThresholds_populatesAndMirrorsAlarmThreshold(t *testing.T) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempInstant, Float: 42.5, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempDescription, Str: "Front-panel inlet", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempHighWarnThreshold, Float: 55, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempHighAlarmThreshold, Float: 65, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempHighShutdownThreshold, Float: 75, RecvTS: at(1)},
		// Legacy OpenConfig alarm-threshold only -> mirrors to HighAlarmC.
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor2", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor2", Field: semantic.CompTempInstant, Float: 39.0, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor2", Field: semantic.CompTempAlarmThreshold, Float: 70, RecvTS: at(1)},
		// Full two-sided bounds.
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor3", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor3", Field: semantic.CompTempInstant, Float: 33.0, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor3", Field: semantic.CompTempLowAlarmThreshold, Float: -35, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor3", Field: semantic.CompTempLowWarnThreshold, Float: -30, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor3", Field: semantic.CompTempHighWarnThreshold, Float: 63, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor3", Field: semantic.CompTempHighAlarmThreshold, Float: 72, RecvTS: at(1)},
	})

	hw, ok := st.Hardware("eos1")
	if !ok || len(hw.TempSensors) != 3 {
		t.Fatalf("Hardware = %+v, want 3 temp sensors", hw)
	}
	s1 := hw.TempSensors[0]
	if s1.Name != "TempSensor1" || s1.Description != "Front-panel inlet" ||
		s1.HighWarnC == nil || *s1.HighWarnC != 55 ||
		s1.HighAlarmC == nil || *s1.HighAlarmC != 65 ||
		s1.AlarmThresholdC == nil || *s1.AlarmThresholdC != 65 ||
		s1.HighShutdownC == nil || *s1.HighShutdownC != 75 {
		t.Fatalf("TempSensor1 = %+v", s1)
	}
	s2 := hw.TempSensors[1]
	if s2.Name != "TempSensor2" || s2.HighAlarmC == nil || *s2.HighAlarmC != 70 ||
		s2.AlarmThresholdC == nil || *s2.AlarmThresholdC != 70 {
		t.Fatalf("TempSensor2 = %+v, want HighAlarmC and AlarmThresholdC mirrored to 70", s2)
	}
	s3 := hw.TempSensors[2]
	if s3.LowAlarmC == nil || *s3.LowAlarmC != -35 || s3.LowWarnC == nil || *s3.LowWarnC != -30 ||
		s3.HighWarnC == nil || *s3.HighWarnC != 63 || s3.HighAlarmC == nil || *s3.HighAlarmC != 72 {
		t.Fatalf("TempSensor3 = %+v", s3)
	}

	// Snapshot deep-copy check.
	*s1.HighWarnC = 999
	hwCheck, _ := st.Hardware("eos1")
	if *hwCheck.TempSensors[0].HighWarnC != 55 {
		t.Fatal("mutating TempSensorState snapshot leaked into store")
	}

	// Delete clears threshold and description fields cleanly.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempDescription, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempHighWarnThreshold, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempHighAlarmThreshold, Delete: true, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempHighShutdownThreshold, Delete: true, RecvTS: at(2)},
	})
	hwDel, _ := st.Hardware("eos1")
	sd := hwDel.TempSensors[0]
	if sd.Description != "" || sd.HighWarnC != nil || sd.HighAlarmC != nil || sd.AlarmThresholdC != nil || sd.HighShutdownC != nil {
		t.Fatalf("expected cleared thresholds/description after Delete, got %+v", sd)
	}
}

func TestHardwareStore_tempThresholds_dropsZeroSentinelAndInvertedSets(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	st.AddDevice(Device{
		Name: "ptx1", Platform: "juniper-junos-evo", Address: "192.0.2.20:32767",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	st.Apply([]semantic.Observation{
		// PTX/unprogrammed 0/0 upper sentinels.
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorZero", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorZero", Field: semantic.CompTempInstant, Float: 41.0, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorZero", Field: semantic.CompTempHighWarnThreshold, Float: 0, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorZero", Field: semantic.CompTempHighAlarmThreshold, Float: 0, RecvTS: at(1)},
		// Inverted high warn >= high alarm.
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorInvHigh", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorInvHigh", Field: semantic.CompTempInstant, Float: 42.0, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorInvHigh", Field: semantic.CompTempHighWarnThreshold, Float: 80, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorInvHigh", Field: semantic.CompTempHighAlarmThreshold, Float: 70, RecvTS: at(1)},
		// Inverted low warn >= high warn.
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorInvWindow", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorInvWindow", Field: semantic.CompTempInstant, Float: 43.0, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorInvWindow", Field: semantic.CompTempLowWarnThreshold, Float: 50, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorInvWindow", Field: semantic.CompTempHighWarnThreshold, Float: 40, RecvTS: at(1)},
		// Out-of-range and NaN values.
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorOOB", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorOOB", Field: semantic.CompTempInstant, Float: 44.0, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorOOB", Field: semantic.CompTempLowAlarmThreshold, Float: -99, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorOOB", Field: semantic.CompTempHighWarnThreshold, Float: math.NaN(), RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SensorOOB", Field: semantic.CompTempHighAlarmThreshold, Float: 250, RecvTS: at(1)},
	})

	hw, _ := st.Hardware("ptx1")
	if len(hw.TempSensors) != 4 {
		t.Fatalf("got %d sensors, want 4", len(hw.TempSensors))
	}
	for _, s := range hw.TempSensors {
		if s.InstantC <= 0 {
			t.Errorf("%s: InstantC=%v, want >0", s.Name, s.InstantC)
		}
		if s.LowAlarmC != nil || s.LowWarnC != nil || s.HighWarnC != nil || s.HighAlarmC != nil || s.AlarmThresholdC != nil || s.HighShutdownC != nil {
			t.Errorf("%s: expected all invalid thresholds nil, got %+v", s.Name, s)
		}
	}
}

func TestHardwareStore_tempThresholds_thresholdOnlyWithoutInstantDoesNotCreateGhostSensor(t *testing.T) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor99", Field: semantic.CompTempDescription, Str: "Ghost Sensor", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor99", Field: semantic.CompTempHighWarnThreshold, Float: 75, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor99", Field: semantic.CompTempHighAlarmThreshold, Float: 85, RecvTS: at(1)},
	})
	hw, _ := st.Hardware("eos1")
	if len(hw.TempSensors) != 0 {
		t.Fatalf("expected 0 TempSensors without InstantC, got %+v", hw.TempSensors)
	}
	if n := sk.count(HardwareUpdate); n != 0 {
		t.Fatalf("threshold-only update emitted %d HardwareUpdate events, want 0", n)
	}

	// Now verify threshold arrival AFTER InstantC updates existing sensor and emits HardwareUpdate.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempInstant, Float: 40, RecvTS: at(2)},
	})
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempHighWarnThreshold, Float: 70, RecvTS: at(3)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempHighAlarmThreshold, Float: 80, RecvTS: at(3)},
	})
	if n := sk.count(HardwareUpdate); n == 0 {
		t.Fatal("late threshold update for existing sensor must emit HardwareUpdate")
	}
	hw2, _ := st.Hardware("eos1")
	if len(hw2.TempSensors) != 1 || hw2.TempSensors[0].HighWarnC == nil || *hw2.TempSensors[0].HighWarnC != 70 {
		t.Fatalf("TempSensor1 after late thresholds = %+v", hw2.TempSensors)
	}
}

func TestHardwareStore_eosAndIOSXRFixtures_joinNativeThresholdsInBothOrders(t *testing.T) {
	runPair := func(t *testing.T, platform, dir, dev string, ocFirst bool) DeviceHardware {
		t.Helper()
		st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
		st.AddDevice(Device{
			Name: dev, Platform: platform, Address: "192.0.2.1:6030",
			Domains: []semantic.Domain{semantic.DomainHardware},
		})
		st.SetStream(dev, semantic.DomainHardware, gnmi.StreamConnected, nil, at(0))
		files := []string{"hardware-thresholds.json", "hardware.json"}
		if ocFirst {
			files = []string{"hardware.json", "hardware-thresholds.json"}
		}
		for idx, f := range files {
			for _, resp := range loadFixture(t, dir, f) {
				res := semantic.Normalize(dev, resp, at(float64(idx+1)))
				if res.DecodeErrors != 0 {
					t.Fatalf("%s/%s: decodeErrors=%d", dir, f, res.DecodeErrors)
				}
				if len(res.Observations) > 0 {
					st.Apply(res.Observations)
				}
				if res.Sync {
					st.SetStream(dev, semantic.DomainHardware, gnmi.StreamSynced, nil, at(float64(idx+1)))
				}
			}
		}
		hw, ok := st.Hardware(dev)
		if !ok {
			t.Fatalf("%s (%v): Hardware(%s) missing", dir, files, dev)
		}
		return hw
	}

	sensorMap := func(hw DeviceHardware) map[string]TempSensorState {
		m := make(map[string]TempSensorState, len(hw.TempSensors))
		for _, s := range hw.TempSensors {
			m[s.Name] = s
		}
		return m
	}

	for _, tc := range []struct {
		name    string
		ocFirst bool
	}{
		{name: "oc_first", ocFirst: true},
		{name: "native_first", ocFirst: false},
	} {
		t.Run("eos_"+tc.name, func(t *testing.T) {
			hw := runPair(t, "arista-eos", "eos-4.34.0F", "eos1", tc.ocFirst)
			// 3 OC chassis sensors (TempSensor1, TempSensor3, TempSensorP1/2); TempSensor19/7 has no InstantC and must not create a ghost row.
			if len(hw.TempSensors) != 3 {
				t.Fatalf("got %d TempSensors (%+v), want 3", len(hw.TempSensors), hw.TempSensors)
			}
			byName := sensorMap(hw)
			s1, ok := byName["TempSensor1"]
			if !ok || s1.InstantC <= 0 || s1.Description != "Cpu temp sensor" ||
				s1.HighWarnC == nil || *s1.HighWarnC != 95 ||
				s1.HighAlarmC == nil || *s1.HighAlarmC != 115 ||
				s1.AlarmThresholdC == nil || *s1.AlarmThresholdC != 115 {
				t.Fatalf("TempSensor1 = %+v", s1)
			}
			sp, ok := byName["TempSensorP1/2"]
			if !ok || sp.InstantC <= 0 || sp.Description != "Inlet" ||
				sp.HighWarnC == nil || *sp.HighWarnC != 70 ||
				sp.HighAlarmC == nil || *sp.HighAlarmC != 75 {
				t.Fatalf("TempSensorP1/2 = %+v", sp)
			}
		})

		t.Run("iosxr_"+tc.name, func(t *testing.T) {
			hw := runPair(t, "cisco-iosxr", "cisco-iosxr-25.2.2", "xr1", tc.ocFirst)
			// 4 OC chassis sensors joined; extra native sensors without OC InstantC must not create ghost rows.
			if len(hw.TempSensors) != 4 {
				t.Fatalf("got %d TempSensors (%+v), want 4", len(hw.TempSensors), hw.TempSensors)
			}
			byName := sensorMap(hw)
			ctrl, ok := byName["0/RP0-Control Sensor"]
			if !ok || ctrl.InstantC <= 0 ||
				ctrl.LowAlarmC == nil || *ctrl.LowAlarmC != -35 ||
				ctrl.LowWarnC == nil || *ctrl.LowWarnC != -30 ||
				ctrl.HighWarnC == nil || *ctrl.HighWarnC != 63 ||
				ctrl.HighAlarmC == nil || *ctrl.HighAlarmC != 72 ||
				ctrl.AlarmThresholdC == nil || *ctrl.AlarmThresholdC != 72 ||
				ctrl.HighShutdownC == nil || *ctrl.HighShutdownC != 80 {
				t.Fatalf("0/RP0-Control Sensor = %+v", ctrl)
			}
			pm0, ok := byName["0/PM0-Hotspot Temperature"]
			if !ok || pm0.InstantC <= 0 || pm0.HighWarnC == nil || *pm0.HighWarnC != 90 || pm0.HighAlarmC == nil || *pm0.HighAlarmC != 100 {
				t.Fatalf("0/PM0-Hotspot Temperature = %+v", pm0)
			}
		})
	}
}

func TestHardwareStore_domainSnapshotSink_skipsRoutineAndCoalescesSync(t *testing.T) {
	noWS := &domainFilteredSink{wantsFull: false}
	st := New(Options{StaleAfter: 5 * time.Second}, noWS)
	st.AddDevice(Device{Name: "r1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainHardware}})
	st.SetStream("r1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Temp1", Field: semantic.CompTempInstant, Float: 40, RecvTS: at(1)},
	})
	countHW := func() int {
		n := 0
		for _, ev := range noWS.events {
			if ev.Kind == HardwareUpdate {
				n++
			}
		}
		return n
	}
	if got := countHW(); got != 0 {
		t.Fatalf("pre-sync HardwareUpdate = %d, want 0", got)
	}
	st.SetStream("r1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(2))
	if got := countHW(); got != 1 {
		t.Fatalf("post-sync HardwareUpdate = %d, want 1", got)
	}
	// Routine post-sync temp and PSU power readings must NOT emit HardwareUpdate when wantsFull=false.
	st.Apply([]semantic.Observation{{Domain: semantic.DomainHardware, Device: "r1", Interface: "Temp1", Field: semantic.CompTempInstant, Float: 41, RecvTS: at(3)}})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.PSUOutputPower, Float: 120, RecvTS: at(3)}})
	if got := countHW(); got != 1 {
		t.Fatalf("routine post-sync hardware readings emitted HardwareUpdate: got %d, want 1", got)
	}
	// Fault transition MUST still emit HardwareUpdate for the journal.
	st.Apply([]semantic.Observation{{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.CompOperStatus, Str: "INACTIVE", RecvTS: at(4)}})
	if got := countHW(); got != 2 {
		t.Fatalf("fault transition did not emit HardwareUpdate: got %d, want 2", got)
	}
}

func TestHardwareStore_UnchangedJournalField_SkipsSnapshotWhenNoWSClient(t *testing.T) {
	noWS := &domainFilteredSink{wantsFull: false}
	st := New(Options{StaleAfter: 5 * time.Second}, noWS)
	st.AddDevice(Device{Name: "r1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainHardware}})
	st.SetStream("r1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(0))
	st.SetStream("r1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(0))

	countHW := func() int {
		n := 0
		for _, ev := range noWS.events {
			if ev.Kind == HardwareUpdate {
				n++
			}
		}
		return n
	}

	batch := []semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.PSUEnabled, Bool: true, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Temp1", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Temp1", Field: semantic.CompTempInstant, Float: 42, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Temp1", Field: semantic.CompTempAlarm, Bool: false, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Fan1", Field: semantic.CompType, Str: "FAN", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Fan1", Field: semantic.FanSpeedRPM, Uint: 5000, RecvTS: at(1)},
	}
	st.Apply(batch)
	if got := countHW(); got != 1 {
		t.Fatalf("first batch HardwareUpdate = %d, want 1", got)
	}

	// Second identical batch with journal-only sink must emit 0 events.
	noWS.events = nil
	identical := []semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.PSUEnabled, Bool: true, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Temp1", Field: semantic.CompTempAlarm, Bool: false, RecvTS: at(2)},
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Fan1", Field: semantic.FanSpeedRPM, Uint: 5000, RecvTS: at(2)},
	}
	st.Apply(identical)
	if got := countHW(); got != 0 {
		t.Fatalf("unchanged batch without WS client emitted %d HardwareUpdate events, want 0", got)
	}

	// Third batch with CompTempAlarm=true must immediately emit 1 event.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Temp1", Field: semantic.CompTempAlarm, Bool: true, RecvTS: at(3)},
	})
	if got := countHW(); got != 1 {
		t.Fatalf("CompTempAlarm=true batch emitted %d HardwareUpdate events, want 1", got)
	}

	// Fan 0 RPM and PSUEnabled=false transitions must also emit immediately.
	noWS.events = nil
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Fan1", Field: semantic.FanSpeedRPM, Uint: 0, RecvTS: at(4)},
	})
	if got := countHW(); got != 1 || noWS.events[0].Hardware.FanFaultCount != 1 {
		t.Fatalf("FanSpeedRPM=0 transition events = %+v, want 1 event with FanFaultCount=1", noWS.events)
	}
	noWS.events = nil
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "PSU1", Field: semantic.PSUEnabled, Bool: false, RecvTS: at(5)},
	})
	if got := countHW(); got != 1 || noWS.events[0].Hardware.PSUFaultCount != 1 {
		t.Fatalf("PSUEnabled=false transition events = %+v, want 1 event with PSUFaultCount=1", noWS.events)
	}

	// Temp sensor receiving CompTempAlarm=true before CompTempInstant must still emit once it becomes relevant.
	noWS.events = nil
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Temp2", Field: semantic.CompTempAlarm, Bool: true, RecvTS: at(6)},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "r1", Interface: "Temp2", Field: semantic.CompTempInstant, Float: 85, RecvTS: at(7)},
	})
	if got := countHW(); got != 1 || noWS.events[0].Hardware.TempAlarmCount != 2 {
		t.Fatalf("late-relevant alarmed temp sensor events = %+v, want 1 event with TempAlarmCount=2", noWS.events)
	}

	// When a WS client connects (wantsFull == true), an identical batch must emit.
	noWS.events = nil
	noWS.wantsFull = true
	st.Apply(identical)
	if got := countHW(); got != 1 {
		t.Fatalf("identical batch with WS client emitted %d HardwareUpdate events, want 1", got)
	}
}

func TestHardwareStore_RelevancePolicy_SkipsPortAndTransceiverByDefault(t *testing.T) {
	ingest := func(storeAll bool) (*Store, *hardwareStore, DeviceState, DeviceHardware) {
		st := New(Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(Device{
			Name:               "ptx1",
			Platform:           "juniper-junos-evo",
			StoreAllComponents: storeAll,
			Domains:            []semantic.Domain{semantic.DomainHardware, semantic.DomainResources},
		})
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "CHASSIS0", Field: semantic.CompType, Str: "CHASSIS", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "CHASSIS0", Field: semantic.CompSerialNo, Str: "SN12345", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompMemoryAvailable, Uint: 1024, RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "RE0", Field: semantic.CompMemoryUtilized, Uint: 256, RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "PSU0", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "FAN0", Field: semantic.CompType, Str: "FAN", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "TEMP0", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "TEMP0", Field: semantic.CompTempInstant, Float: 42.0, RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "DomTemperatureSensor1", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "DomTemperatureSensor1", Field: semantic.CompTempInstant, Float: 45.0, RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "FanSensor1/1", Field: semantic.CompType, Str: "SENSOR", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "FanSensor1/1", Field: semantic.FanSpeedRPM, Uint: 5000, RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "PORT0", Field: semantic.CompType, Str: "PORT", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "XCVR0", Field: semantic.CompType, Str: "TRANSCEIVER", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "SSD0", Field: semantic.CompType, Str: "STORAGE", RecvTS: at(1)},
			// Provisionally created component later typed as TRANSCEIVER must be evicted when !storeAll.
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "XCVRLate", Field: semantic.CompTempInstant, Float: 51.0, RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "XCVRLate", Field: semantic.CompType, Str: "TRANSCEIVER", RecvTS: at(2)},
		})
		dev := st.getDevice("ptx1")
		hs := domainStoreOf[*hardwareStore](dev, semantic.DomainHardware)
		ds, _ := st.Device("ptx1")
		hw, _ := st.Hardware("ptx1")
		return st, hs, ds, hw
	}

	stDef, hsDef, dsDef, hwDef := ingest(false)
	for _, skipped := range []string{"PORT0", "XCVR0", "SSD0", "XCVRLate", "DomTemperatureSensor1", "FanSensor1/1"} {
		if _, ok := hsDef.components[skipped]; ok {
			t.Errorf("default StoreAllComponents=false retained skipped component %q", skipped)
		}
	}
	for _, kept := range []string{"CHASSIS0", "RE0", "PSU0", "FAN0", "TEMP0"} {
		if _, ok := hsDef.components[kept]; !ok {
			t.Errorf("default StoreAllComponents=false dropped required component %q", kept)
		}
	}
	if dsDef.Facts == nil || dsDef.Facts.SerialNo != "SN12345" {
		t.Fatalf("chassis fact extraction failed: %+v", dsDef.Facts)
	}
	resDef, ok := stDef.Resources("ptx1")
	if !ok || resDef.Memory.TotalBytes == nil || *resDef.Memory.TotalBytes != 1024 || resDef.Memory.UsedBytes == nil || *resDef.Memory.UsedBytes != 256 {
		t.Fatalf("controller-card memory extraction failed: %+v (ok=%v)", resDef, ok)
	}
	if len(hwDef.PSUs) != 1 || len(hwDef.Fans) != 1 || len(hwDef.TempSensors) != 1 || len(hwDef.Modules) != 2 {
		t.Fatalf("unexpected default hardware snapshot: %+v", hwDef)
	}

	_, hsAll, _, _ := ingest(true)
	for _, comp := range []string{"CHASSIS0", "RE0", "PSU0", "FAN0", "TEMP0", "PORT0", "XCVR0", "SSD0", "XCVRLate", "DomTemperatureSensor1", "FanSensor1/1"} {
		if _, ok := hsAll.components[comp]; !ok {
			t.Errorf("StoreAllComponents=true missing component %q", comp)
		}
	}
}

func TestHardwareStore_MaxEntities_CapsInsertionSafely(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{
		Name:        "ptx1",
		Platform:    "juniper-junos-evo",
		MaxEntities: map[semantic.Domain]int{semantic.DomainHardware: 2},
		Domains:     []semantic.Domain{semantic.DomainHardware},
	})
	for _, name := range []string{"PSU0", "PSU1", "PSU2", "PSU3"} {
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: name, Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(1)},
			{Domain: semantic.DomainHardware, Device: "ptx1", Interface: name, Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: at(1)},
		})
	}
	hs := domainStoreOf[*hardwareStore](st.getDevice("ptx1"), semantic.DomainHardware)
	if len(hs.components) != 2 {
		t.Fatalf("len(hs.components) = %d, want capped at 2", len(hs.components))
	}
	// Updates to existing capped components must still succeed.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "ptx1", Interface: "PSU0", Field: semantic.CompOperStatus, Str: "INACTIVE", RecvTS: at(2)},
	})
	hw, ok := st.Hardware("ptx1")
	if !ok || hw.PSUFaultCount != 1 {
		t.Fatalf("existing PSU update rejected under cap: %+v (ok=%v)", hw, ok)
	}
}

// psuRow returns the row with that name, or nil.
func psuRow(hw DeviceHardware, name string) *PSUState {
	for i := range hw.PSUs {
		if hw.PSUs[i].Name == name {
			return &hw.PSUs[i]
		}
	}
	return nil
}

// newPSUStore returns a store holding one arista-eos device "sw1", and its sink.
func newPSUStore(t *testing.T) (*Store, *sink) {
	t.Helper()
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "sw1", Platform: "arista-eos", Address: "192.0.2.5:6030",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	return st, sk
}

func hwB(comp string, f semantic.Field, v bool, ts float64) semantic.Observation {
	return semantic.Observation{Domain: semantic.DomainHardware, Device: "sw1", Interface: comp, Field: f, Bool: v, RecvTS: at(ts)}
}

func hwS(comp string, f semantic.Field, v string, ts float64) semantic.Observation {
	return semantic.Observation{Domain: semantic.DomainHardware, Device: "sw1", Interface: comp, Field: f, Str: v, RecvTS: at(ts)}
}

func TestStore_hardware_eosPSUNative_fullFixtureChangesNothing(t *testing.T) {
	_, without := replayEOSHardware(t, "hardware.json")
	_, hw := replayEOSHardware(t, "hardware.json", "hardware-psu-native.json")
	if !reflect.DeepEqual(without, hw) {
		t.Fatalf("the native feeds changed the answer of a healthy switch:\nwithout: %+v\nwith:    %+v", without, hw)
	}
	if len(hw.PSUs) != 2 || hw.PSUFaultCount != 0 {
		t.Fatalf("PSUs = %+v (faults=%d), want 2 healthy", hw.PSUs, hw.PSUFaultCount)
	}
	if hw.TotalPowerW == nil || math.Abs(*hw.TotalPowerW-107.74) > 0.2 ||
		hw.PowerCapacityW == nil || math.Abs(*hw.PowerCapacityW-1000) > 0.1 {
		t.Fatalf("TotalPowerW=%v PowerCapacityW=%v, want ~107.74 and 1000", hw.TotalPowerW, hw.PowerCapacityW)
	}
}

func TestStore_hardware_eosPSUNative_emptySlotAddsFaultRow(t *testing.T) {
	st, sk := newPSUStore(t)
	st.Apply([]semantic.Observation{
		hwS("PowerSupply1", semantic.CompType, "POWER_SUPPLY", 1),
		hwS("PowerSupply1", semantic.CompOperStatus, "ACTIVE", 1),
		hwB("PowerSupply2", semantic.PSUSlotEmpty, true, 1),
	})
	hw, _ := st.Hardware("sw1")
	p2 := psuRow(hw, "PowerSupply2")
	if len(hw.PSUs) != 2 || hw.PSUFaultCount != 1 || p2 == nil {
		t.Fatalf("PSUs = %+v (faults=%d), want 2 rows and 1 fault", hw.PSUs, hw.PSUFaultCount)
	}
	if !p2.Fault || p2.Empty == nil || !*p2.Empty || p2.OperStatus != "" || !p2.LastUpdate.Equal(at(1)) {
		t.Fatalf("PowerSupply2 = %+v, want empty fault row", *p2)
	}
	if p1 := psuRow(hw, "PowerSupply1"); p1 == nil || p1.Fault {
		t.Fatalf("PowerSupply1 = %+v, want healthy", p1)
	}
	// The change must reach subscribers: last HardwareUpdate event carries the fault.
	last := sk.events[len(sk.events)-1]
	if last.Kind != HardwareUpdate || last.Hardware == nil || last.Hardware.PSUFaultCount != 1 {
		t.Fatalf("last event = %+v, want HardwareUpdate with 1 PSU fault", last)
	}
	removed := hwB("PowerSupply2", semantic.PSUSlotEmpty, false, 2)
	removed.Delete = true
	st.Apply([]semantic.Observation{removed})
	hw, _ = st.Hardware("sw1")
	if len(hw.PSUs) != 1 || hw.PSUFaultCount != 0 || psuRow(hw, "PowerSupply2") != nil {
		t.Fatalf("after deleting the slot: PSUs = %+v (faults=%d), want one healthy supply", hw.PSUs, hw.PSUFaultCount)
	}
}

func TestStore_hardware_eosPSUNative_emptySlotOverridesStaleRow(t *testing.T) {
	_, hw := replayEOSHardware(t, "hardware.json", "hardware-psu-native-empty-slot.json")
	p2 := psuRow(hw, "PowerSupply2")
	if len(hw.PSUs) != 2 || hw.PSUFaultCount != 1 || p2 == nil {
		t.Fatalf("PSUs = %+v (faults=%d), want 2 rows and 1 fault", hw.PSUs, hw.PSUFaultCount)
	}
	if !p2.Fault || p2.Empty == nil || !*p2.Empty || p2.OperStatus != "" || p2.Enabled != nil ||
		p2.CapacityW != nil || p2.InputPowerW != nil || p2.OutputPowerW != nil || p2.UsedPowerW != nil {
		t.Fatalf("PowerSupply2 = %+v, want empty fault row without readings", *p2)
	}
	if hw.PowerCapacityW == nil || math.Abs(*hw.PowerCapacityW-500) > 0.1 {
		t.Fatalf("PowerCapacityW = %v, want 500 (supply 1 only)", hw.PowerCapacityW)
	}
}

func TestStore_hardware_eosPSUNative_emptySlotSurvivesComponentDelete(t *testing.T) {
	st, _ := newPSUStore(t)
	st.Apply([]semantic.Observation{
		hwS("PowerSupply2", semantic.CompType, "POWER_SUPPLY", 1),
		hwS("PowerSupply2", semantic.CompOperStatus, "ACTIVE", 1),
		hwB("PowerSupply2", semantic.PSUSlotEmpty, true, 2),
	})
	gone := semantic.Observation{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PowerSupply2", Field: semantic.CompEntity, Delete: true, RecvTS: at(3)}
	st.Apply([]semantic.Observation{gone})
	hw, _ := st.Hardware("sw1")
	if p2 := psuRow(hw, "PowerSupply2"); p2 == nil || !p2.Fault || hw.PSUFaultCount != 1 {
		t.Fatalf("after the OpenConfig delete: PSUs = %+v (faults=%d), want the empty fault row", hw.PSUs, hw.PSUFaultCount)
	}
	st.Apply([]semantic.Observation{hwB("PowerSupply2", semantic.PSUSlotEmpty, false, 4)})
	hw, _ = st.Hardware("sw1")
	if len(hw.PSUs) != 0 || hw.PSUFaultCount != 0 {
		t.Fatalf("after the slot is filled: PSUs = %+v (faults=%d), want none", hw.PSUs, hw.PSUFaultCount)
	}
}

func TestStore_hardware_eosPSUNative_powerLossFlagsAndClears(t *testing.T) {
	st, _ := newPSUStore(t)
	faults := func() int { hw, _ := st.Hardware("sw1"); return hw.PSUFaultCount }
	st.Apply([]semantic.Observation{
		hwS("PowerSupply2", semantic.CompType, "POWER_SUPPLY", 1),
		hwS("PowerSupply2", semantic.CompOperStatus, "ACTIVE", 1),
		hwS("PowerSupply2", semantic.PSUNativeState, "ok", 1),
	})
	if faults() != 0 {
		t.Fatalf("state ok: faults = %d, want 0", faults())
	}
	st.Apply([]semantic.Observation{hwS("PowerSupply2", semantic.PSUNativeState, "powerLoss", 2)})
	hw, _ := st.Hardware("sw1")
	if p2 := psuRow(hw, "PowerSupply2"); p2 == nil || !p2.Fault || p2.OperStatus != "ACTIVE" || hw.PSUFaultCount != 1 {
		t.Fatalf("state powerLoss: PSUs = %+v (faults=%d), want 1 fault on a row that keeps its OpenConfig status", hw.PSUs, hw.PSUFaultCount)
	}
	st.Apply([]semantic.Observation{hwS("PowerSupply2", semantic.PSUNativeState, "unknown", 3)})
	if faults() != 0 {
		t.Fatalf("state unknown: faults = %d, want 0", faults())
	}
	st.Apply([]semantic.Observation{hwS("PowerSupply2", semantic.PSUNativeState, "powerLoss", 4)})
	cleared := hwS("PowerSupply2", semantic.PSUNativeState, "", 5)
	cleared.Delete = true
	st.Apply([]semantic.Observation{cleared})
	if faults() != 0 {
		t.Fatalf("state deleted: faults = %d, want 0 (no frozen alarm)", faults())
	}
	// A supply known only by its native state still gets a row when that state is a fault.
	st.Apply([]semantic.Observation{hwS("PowerSupply1", semantic.PSUNativeState, "powerLoss", 6)})
	hw, _ = st.Hardware("sw1")
	if p1 := psuRow(hw, "PowerSupply1"); p1 == nil || !p1.Fault || hw.PSUFaultCount != 1 {
		t.Fatalf("native-only powerLoss: PSUs = %+v (faults=%d), want 1 fault row", hw.PSUs, hw.PSUFaultCount)
	}
}

func TestStore_hardware_eosPSUNative_emptySlotPrunedAfterReconnect(t *testing.T) {
	st, _ := newPSUStore(t)
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{hwB("PowerSupply2", semantic.PSUSlotEmpty, true, 1)})
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(1.5))
	if hw, _ := st.Hardware("sw1"); hw.PSUFaultCount != 1 {
		t.Fatalf("before the reconnect: faults = %d, want 1", hw.PSUFaultCount)
	}
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamDisconnected, nil, at(4))
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(5))
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(6)) // the slot was not sent again
	if hw, _ := st.Hardware("sw1"); len(hw.PSUs) != 0 || hw.PSUFaultCount != 0 {
		t.Fatalf("after the reconnect: PSUs = %+v (faults=%d), want none", hw.PSUs, hw.PSUFaultCount)
	}
}

func TestStore_eosPSUNative_partialReplayExpiresOnlyMissingFeeds(t *testing.T) {
	for _, tc := range []struct {
		name       string
		resend     semantic.Observation
		wantFaults int
		wantEmpty  bool
	}{
		{"OpenConfig only", hwS("PowerSupply2", semantic.CompType, "POWER_SUPPLY", 6), 0, false},
		{"slot only", hwB("PowerSupply2", semantic.PSUSlotEmpty, false, 6), 0, false},
		{"status only", hwS("PowerSupply2", semantic.PSUNativeState, "ok", 6), 0, false},
		{"new fault", hwS("PowerSupply2", semantic.PSUNativeState, "powerLoss", 6), 1, false},
		{"still empty", hwB("PowerSupply2", semantic.PSUSlotEmpty, true, 6), 1, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st, sk := newPSUStore(t)
			st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(0))
			st.Apply([]semantic.Observation{
				hwB("PowerSupply2", semantic.PSUSlotEmpty, true, 1),
				hwS("PowerSupply2", semantic.PSUNativeState, "powerLoss", 2),
			})
			st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(3))
			st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamDisconnected, nil, at(4))
			st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(5))
			sk.reset()
			st.Apply([]semantic.Observation{tc.resend})
			st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(7))
			hw, _ := st.Hardware("sw1")
			p := psuRow(hw, "PowerSupply2")
			empty := p != nil && p.Empty != nil && *p.Empty
			if hw.PSUFaultCount != tc.wantFaults || empty != tc.wantEmpty || sk.count(HardwareUpdate) != 1 {
				t.Fatalf("got %d faults, empty=%t, %d events", hw.PSUFaultCount, empty, sk.count(HardwareUpdate))
			}
		})
	}
}

func TestStore_eosPSUNative_reinsertionNeedsFreshPower(t *testing.T) {
	st, _ := newPSUStore(t)
	power := func(f semantic.Field, value float64, ts float64) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PowerSupply2", Field: f, Float: value, RecvTS: at(ts)}
	}
	st.Apply([]semantic.Observation{
		hwS("PowerSupply2", semantic.CompType, "POWER_SUPPLY", 1),
		power(semantic.PSUInputPower, 50, 1),
		power(semantic.PSUCapacity, 500, 1),
		hwB("PowerSupply2", semantic.PSUSlotEmpty, true, 2),
		hwB("PowerSupply2", semantic.PSUSlotEmpty, false, 3),
	})
	hw, _ := st.Hardware("sw1")
	if hw.TotalPowerW != nil || hw.PowerCapacityW != nil || hw.PSUFaultCount != 0 {
		t.Fatalf("removed supply counted after reinsertion: %+v", hw.PSUs)
	}
	st.Apply([]semantic.Observation{power(semantic.PSUInputPower, 40, 4)})
	hw, _ = st.Hardware("sw1")
	if hw.TotalPowerW == nil || *hw.TotalPowerW != 40 || hw.PowerCapacityW != nil {
		t.Fatalf("fresh power reading lost: %+v", hw.PSUs)
	}
}

func TestStore_eosPSUNative_lastFaultClearedPublishesEmptySnapshot(t *testing.T) {
	for _, field := range []semantic.Field{semantic.PSUSlotEmpty, semantic.PSUNativeState} {
		st, sk := newPSUStore(t)
		start, end := hwB("PowerSupply2", field, true, 1), hwB("PowerSupply2", field, false, 2)
		if field == semantic.PSUNativeState {
			start, end = hwS("PowerSupply2", field, "powerLoss", 1), hwS("PowerSupply2", field, "ok", 2)
		}
		st.Apply([]semantic.Observation{start})
		sk.reset()
		st.Apply([]semantic.Observation{end})
		if len(sk.events) != 1 || sk.events[0].Kind != HardwareUpdate || sk.events[0].Hardware == nil || sk.events[0].Hardware.HasData() || sk.events[0].Hardware.PSUFaultCount != 0 {
			t.Errorf("%s cleared: want empty snapshot, got %+v", field, sk.events)
		}
	}
}

func TestStore_hardware_eosPSUNative_stateCompareIgnoresCase(t *testing.T) {
	for _, tc := range []struct {
		state string
		fault bool
	}{{"OK", false}, {"Ok", false}, {"Unknown", false}, {"PowerLoss", true}} {
		st, _ := newPSUStore(t)
		st.Apply([]semantic.Observation{
			hwS("PowerSupply1", semantic.CompType, "POWER_SUPPLY", 1),
			hwS("PowerSupply1", semantic.CompOperStatus, "ACTIVE", 1),
			hwS("PowerSupply1", semantic.PSUNativeState, tc.state, 1),
		})
		hw, _ := st.Hardware("sw1")
		if got := hw.PSUFaultCount == 1; len(hw.PSUs) != 1 || got != tc.fault || hw.PSUs[0].Fault != tc.fault {
			t.Errorf("state %q: fault = %v, want %v (PSUs = %+v)", tc.state, got, tc.fault, hw.PSUs)
		}
	}
}

// reconnectPSUStore holds two supplies with a native mark each, then drops and
// reopens the hardware stream. resend says whether the native feeds repeat the marks.
func reconnectPSUStore(t *testing.T, resend bool) (DeviceHardware, *sink) {
	t.Helper()
	st, sk := newPSUStore(t)
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		hwS("PowerSupply1", semantic.CompType, "POWER_SUPPLY", 1),
		hwS("PowerSupply1", semantic.CompOperStatus, "ACTIVE", 1),
		hwS("PowerSupply1", semantic.PSUNativeState, "powerLoss", 1),
		{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PowerSupply1", Field: semantic.PSUInputPower, Float: 50, RecvTS: at(1)},
		hwS("PowerSupply2", semantic.CompType, "POWER_SUPPLY", 1),
		hwS("PowerSupply2", semantic.CompOperStatus, "ACTIVE", 1),
		hwB("PowerSupply2", semantic.PSUSlotEmpty, true, 1),
	})
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(1.5))
	if hw, _ := st.Hardware("sw1"); hw.PSUFaultCount != 2 {
		t.Fatalf("before the reconnect: faults = %d, want 2", hw.PSUFaultCount)
	}
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamDisconnected, nil, at(4))
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(5))
	sk.reset()
	again := []semantic.Observation{
		hwS("PowerSupply1", semantic.CompOperStatus, "ACTIVE", 5.5),
		hwS("PowerSupply2", semantic.CompOperStatus, "ACTIVE", 5.5),
	}
	if resend {
		again = append(again,
			hwS("PowerSupply1", semantic.PSUNativeState, "powerLoss", 5.5),
			hwB("PowerSupply2", semantic.PSUSlotEmpty, true, 5.5))
	}
	st.Apply(again)
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(6))
	hw, _ := st.Hardware("sw1")
	return hw, sk
}

func TestStore_hardware_eosPSUNative_staleMarksClearedAfterReconnect(t *testing.T) {
	hw, sk := reconnectPSUStore(t, false)
	if len(hw.PSUs) != 2 || hw.PSUFaultCount != 0 {
		t.Fatalf("PSUs = %+v (faults=%d), want 2 healthy rows", hw.PSUs, hw.PSUFaultCount)
	}
	if hw.TotalPowerW != nil {
		t.Fatal("pre-disconnect power survived a status-only replay")
	}
	if p2 := psuRow(hw, "PowerSupply2"); p2 == nil || p2.Empty != nil || p2.OperStatus != "ACTIVE" {
		t.Fatalf("PowerSupply2 = %+v, want the live OpenConfig row back", p2)
	}
	if sk.count(HardwareUpdate) != 1 {
		t.Fatalf("missing reconnect event: %+v", sk.events)
	}
	last := sk.events[len(sk.events)-1]
	if last.Kind != HardwareUpdate || last.Hardware == nil || len(last.Hardware.PSUs) != 2 || last.Hardware.PSUFaultCount != 0 {
		t.Fatalf("last event = %+v, want HardwareUpdate with no PSU fault", last)
	}
}

func TestStore_hardware_eosPSUNative_marksSentAgainSurviveReconnect(t *testing.T) {
	hw, _ := reconnectPSUStore(t, true)
	p2 := psuRow(hw, "PowerSupply2")
	if len(hw.PSUs) != 2 || hw.PSUFaultCount != 2 || p2 == nil || p2.Empty == nil || !*p2.Empty {
		t.Fatalf("PSUs = %+v (faults=%d), want both faults kept and supply 2 empty", hw.PSUs, hw.PSUFaultCount)
	}
}

func TestStore_eosPSUNative_deleteBeforeStatusReplay(t *testing.T) {
	st, _ := newPSUStore(t)
	st.Apply([]semantic.Observation{
		hwS("PowerSupply1", semantic.CompType, "POWER_SUPPLY", 1),
		hwS("PowerSupply1", semantic.PSUNativeState, "powerLoss", 1),
	})
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(2))
	clear := hwS("PowerSupply1", semantic.PSUNativeState, "", 3)
	clear.Delete = true
	st.Apply([]semantic.Observation{clear})
	if hw, _ := st.Hardware("sw1"); len(hw.PSUs) != 0 {
		t.Fatalf("clearing a fault alone revived the old supply: %+v", hw.PSUs)
	}
	st.Apply([]semantic.Observation{hwS("PowerSupply1", semantic.CompOperStatus, "ACTIVE", 4)})
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(5))
	if hw, _ := st.Hardware("sw1"); len(hw.PSUs) != 1 || hw.PSUs[0].Fault || hw.PSUs[0].OperStatus != "ACTIVE" {
		t.Fatalf("clearing a fault lost the fresh status: %+v", hw.PSUs)
	}
}

func TestStore_hardware_eosPSUNative_emptySlotShownAtEntityCap(t *testing.T) {
	st := New(Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(Device{
		Name: "sw1", Platform: "arista-eos", Address: "192.0.2.5:6030",
		MaxEntities: map[semantic.Domain]int{semantic.DomainHardware: 2},
		Domains:     []semantic.Domain{semantic.DomainHardware},
	})
	st.Apply([]semantic.Observation{
		hwS("PowerSupply1", semantic.CompType, "POWER_SUPPLY", 1),
		hwS("PowerSupply1", semantic.CompOperStatus, "ACTIVE", 1),
		hwS("Fan1", semantic.CompType, "FAN", 1),
		hwS("Fan2", semantic.CompType, "FAN", 1), // refused: the table is full
		hwB("PowerSupply2", semantic.PSUSlotEmpty, true, 1),
		hwS("PowerSupply3", semantic.PSUNativeState, "powerLoss", 1),
	})
	hw, _ := st.Hardware("sw1")
	if p2 := psuRow(hw, "PowerSupply2"); p2 == nil || !p2.Fault || hw.PSUFaultCount != 2 {
		t.Fatalf("PSUs = %+v (faults=%d), want both native faults despite the full table", hw.PSUs, hw.PSUFaultCount)
	}
	hs := domainStoreOf[*hardwareStore](st.getDevice("sw1"), semantic.DomainHardware)
	if hs.components["Fan2"] != nil {
		t.Fatalf("Fan2 was stored above the cap; only native supply marks may pass")
	}
	// A device that invents slot numbers must not grow the table without limit.
	for i := 4; i < 100; i++ {
		st.Apply([]semantic.Observation{hwB(fmt.Sprintf("PowerSupply%d", i), semantic.PSUSlotEmpty, true, 1)})
	}
	if got, limit := len(hs.components), 2+16; got != limit {
		t.Fatalf("len(hs.components) = %d, want it to stop at %d", got, limit)
	}
	// A status replay updates an existing slot even when all extra space is in use.
	st.Apply([]semantic.Observation{hwS("PowerSupply2", semantic.CompType, "POWER_SUPPLY", 2)})
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(3))
	st.Apply([]semantic.Observation{hwS("PowerSupply2", semantic.CompOperStatus, "ACTIVE", 4)})
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(5))
	hw, _ = st.Hardware("sw1")
	if p := psuRow(hw, "PowerSupply2"); p == nil || p.Fault || p.OperStatus != "ACTIVE" {
		t.Fatalf("status replay dropped at the cap: %+v", hw.PSUs)
	}
}

func TestStore_hardware_eosPSUNative_markKeptWhenComponentDeletedBeforeSync(t *testing.T) {
	st, _ := newPSUStore(t)
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamConnected, nil, at(0))
	st.Apply([]semantic.Observation{
		hwS("PowerSupply2", semantic.CompType, "POWER_SUPPLY", 1),
		hwB("PowerSupply2", semantic.PSUSlotEmpty, true, 1),
	})
	// OpenConfig drops the component before the sync: the mark sent on this connection must stay.
	gone := semantic.Observation{Domain: semantic.DomainHardware, Device: "sw1", Interface: "PowerSupply2", Field: semantic.CompEntity, Delete: true, RecvTS: at(1.2)}
	st.Apply([]semantic.Observation{gone})
	st.SetStream("sw1", semantic.DomainHardware, gnmi.StreamSynced, nil, at(1.5))
	hw, _ := st.Hardware("sw1")
	if p2 := psuRow(hw, "PowerSupply2"); p2 == nil || !p2.Fault || hw.PSUFaultCount != 1 {
		t.Fatalf("PSUs = %+v (faults=%d), want the empty fault row kept", hw.PSUs, hw.PSUFaultCount)
	}
}
