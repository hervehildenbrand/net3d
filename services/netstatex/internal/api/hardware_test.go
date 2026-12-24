package api

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func hardwareFixtureStore() (*state.Store, *Journal) {
	j := NewJournal(64)
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, j)
	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.PSUCapacity, Float: 500, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.PSUOutputPower, Float: 55.5, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.PSUInputVoltage, Float: 230.0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.PSUOutputVoltage, Float: 12.0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "Fan1/1", Field: semantic.CompType, Str: "FAN", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "Fan1/1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "Fan1/1", Field: semantic.FanSpeedRPM, Uint: 8400, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompType, Str: "SENSOR", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempInstant, Float: 42.5, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempAlarm, Bool: false, RecvTS: t0},
	})
	return st, j
}

func TestHardwareREST_allAndPerDevice(t *testing.T) {
	st, j := hardwareFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)

	code, body := get(t, h, "/api/v1/hardware")
	if code != 200 {
		t.Fatalf("/api/v1/hardware: code=%d body=%s", code, body)
	}
	var all []DeviceHardwareDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 1 {
		t.Fatalf("all=%+v err=%v", all, err)
	}
	hw := all[0]
	if hw.Device != "eos1" || hw.TotalPowerW == nil || *hw.TotalPowerW != 55.5 ||
		hw.PowerCapacityW == nil || *hw.PowerCapacityW != 500 ||
		hw.MaxTempC == nil || *hw.MaxTempC != 42.5 ||
		len(hw.PSUs) != 1 || len(hw.Fans) != 1 || len(hw.TempSensors) != 1 {
		t.Fatalf("unexpected hardware DTO: %+v", hw)
	}

	code, body = get(t, h, "/api/v1/devices/eos1/hardware")
	if code != 200 {
		t.Fatalf("/api/v1/devices/eos1/hardware: code=%d body=%s", code, body)
	}
	var one DeviceHardwareDTO
	if err := json.Unmarshal([]byte(body), &one); err != nil || one.Device != "eos1" {
		t.Fatalf("one=%+v err=%v", one, err)
	}

	code, body = get(t, h, "/api/v1/devices/nope/hardware")
	if code != 404 || !strings.Contains(body, `"DEVICE_NOT_FOUND"`) {
		t.Fatalf("unknown device: code=%d body=%s", code, body)
	}
}

func TestCollector_hardwareMetrics(t *testing.T) {
	st, _ := hardwareFixtureStore()
	c := NewCollector(st, stats{})
	want := `
# HELP network_device_power_watts Live total device power draw in watts.
# TYPE network_device_power_watts gauge
network_device_power_watts{device="eos1"} 55.5
# HELP network_fan_healthy Whether the fan is healthy (1) or faulted (0).
# TYPE network_fan_healthy gauge
network_fan_healthy{device="eos1",fan="Fan1/1"} 1
# HELP network_fan_speed_rpm Fan rotational speed in RPM.
# TYPE network_fan_speed_rpm gauge
network_fan_speed_rpm{device="eos1",fan="Fan1/1"} 8400
# HELP network_psu_healthy Whether the power supply unit is healthy (1) or faulted (0).
# TYPE network_psu_healthy gauge
network_psu_healthy{device="eos1",psu="PowerSupply1"} 1
# HELP network_psu_power_watts Live power supply unit draw in watts.
# TYPE network_psu_power_watts gauge
network_psu_power_watts{device="eos1",psu="PowerSupply1"} 55.5
# HELP network_temperature_alarm Whether the temperature sensor is currently in alarm (1) or normal (0).
# TYPE network_temperature_alarm gauge
network_temperature_alarm{device="eos1",sensor="TempSensor1"} 0
# HELP network_temperature_celsius Current hardware temperature reading in degrees Celsius.
# TYPE network_temperature_celsius gauge
network_temperature_celsius{device="eos1",sensor="TempSensor1"} 42.5
`
	names := []string{
		"network_device_power_watts",
		"network_psu_power_watts",
		"network_psu_healthy",
		"network_fan_speed_rpm",
		"network_fan_healthy",
		"network_temperature_celsius",
		"network_temperature_alarm",
	}
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), names...); err != nil {
		t.Fatal(err)
	}
}

func TestJournal_hardwareFaultTransitionsOnly(t *testing.T) {
	st, j := hardwareFixtureStore()
	seq := j.Since(0, "eos1", 100).Newest

	// Normal temperature/wattage drift must NOT spam the journal!
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempInstant, Float: 44.0, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.PSUOutputPower, Float: 58.0, RecvTS: t0.Add(time.Second)},
	})
	if p := j.Since(seq, "eos1", 100); len(p.Events) != 0 {
		t.Fatalf("normal drift must not log journal entries, got %+v", p.Events)
	}

	// PSU fault + temp alarm transition MUST log hardware entries.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.CompOperStatus, Str: "INACTIVE", RecvTS: t0.Add(2 * time.Second)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempAlarm, Bool: true, RecvTS: t0.Add(2 * time.Second)},
	})
	p := j.Since(seq, "eos1", 100)
	var sawPSUFault, sawTempAlarm bool
	for _, e := range p.Events {
		if e.Type == "hardware" && e.Field == "psu_fault_count" && e.From == "0" && e.To == "1" {
			sawPSUFault = true
		}
		if e.Type == "hardware" && e.Field == "temp_alarm_count" && e.From == "0" && e.To == "1" {
			sawTempAlarm = true
		}
	}
	if !sawPSUFault || !sawTempAlarm {
		t.Fatalf("missing hardware fault journal entries in %+v", p.Events)
	}
}

func TestWS_hardwareSnapshotAndLiveUpdate(t *testing.T) {
	_, st, srv := newHubServer(t)
	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainHardware},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.PSUOutputPower, Float: 55.5, RecvTS: t0},
	})

	ws := dial(t, srv)
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"eos1"}, "metrics": []string{"hardware.*"}, "snapshot": true}})
	if ack := ws.read(); ack["type"] != "subscribed" {
		t.Fatalf("expected subscribed, got %+v", ack)
	}
	snap := ws.readUntil(func(m msg) bool { return m["type"] == "hardware_update" && m["snapshot"] == true })
	if snap["device"] != "eos1" || snap["hardware"] == nil {
		t.Fatalf("unexpected hardware snapshot: %+v", snap)
	}

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.PSUOutputPower, Float: 62.0, RecvTS: t0.Add(time.Second)},
	})
	live := ws.readUntil(func(m msg) bool { return m["type"] == "hardware_update" && m["snapshot"] == nil })
	hw := live["hardware"].(map[string]any)
	if hw["total_power_w"] != 62.0 {
		t.Fatalf("unexpected live hardware update: %+v", live)
	}
}

func TestHardwareREST_andWS_psuCurrentsAndModules(t *testing.T) {
	_, st, srv := newHubServer(t)
	j := NewJournal(64)
	stREST := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, j)
	for _, target := range []*state.Store{st, stREST} {
		target.AddDevice(state.Device{
			Name: "mx1", Platform: "juniper-junos", Address: "192.0.2.20:50051",
			Domains: []semantic.Domain{semantic.DomainHardware},
		})
		target.Apply([]semantic.Observation{
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: t0},
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: t0},
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompFirmwareVersion, Str: "28.01", RecvTS: t0},
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompRedundantRole, Str: "PRIMARY", RecvTS: t0},
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompSwitchoverReady, Bool: true, RecvTS: t0},
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompLastSwitchoverTime, Uint: 1700000500, RecvTS: t0},
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompLastSwitchoverReason, Str: "USER_INITIATED", RecvTS: t0},
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompLastRebootTime, Uint: 1700000000, RecvTS: t0},
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompLastRebootReason, Str: "REBOOT_USER_INITIATED", RecvTS: t0},
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompMemoryAvailable, Uint: 17179869184, RecvTS: t0},
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompMemoryUtilized, Uint: 3435134976, RecvTS: t0},
			{Domain: semantic.DomainHardware, Device: "mx1", Interface: "Routing Engine0", Field: semantic.CompEquipMismatch, Bool: false, RecvTS: t0},
		})
	}

	// WS snapshot MUST include module-only devices (e.g. MX204 Routing Engine0 without PSUs/fans/temps).
	ws := dial(t, srv)
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"mx1"}, "metrics": []string{"hardware.*"}, "snapshot": true}})
	if ack := ws.read(); ack["type"] != "subscribed" {
		t.Fatalf("expected subscribed, got %+v", ack)
	}
	snap := ws.readUntil(func(m msg) bool {
		return m["type"] == "hardware_update" && m["device"] == "mx1" && m["snapshot"] == true
	})
	wsHW := snap["hardware"].(map[string]any)
	wsMods, ok := wsHW["modules"].([]any)
	if !ok || len(wsMods) != 1 {
		t.Fatalf("WS snapshot missing modules for module-only device: %+v", snap)
	}

	// REST DTO check: PSU currents + Modules.
	stREST.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "PSM0", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "PSM0", Field: semantic.PSUInputCurrent, Float: 2.0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "mx1", Interface: "PSM0", Field: semantic.PSUOutputCurrent, Float: 30.125, RecvTS: t0},
	})
	h := NewREST(stREST, "1.2.3", nil, j)
	code, body := get(t, h, "/api/v1/devices/mx1/hardware")
	if code != 200 {
		t.Fatalf("code=%d body=%s", code, body)
	}
	var dto DeviceHardwareDTO
	if err := json.Unmarshal([]byte(body), &dto); err != nil {
		t.Fatal(err)
	}
	if len(dto.PSUs) != 1 || dto.PSUs[0].InputCurrentA == nil || *dto.PSUs[0].InputCurrentA != 2.0 ||
		dto.PSUs[0].OutputCurrentA == nil || *dto.PSUs[0].OutputCurrentA != 30.125 {
		t.Fatalf("PSU DTO currents = %+v", dto.PSUs)
	}
	if len(dto.Modules) != 1 {
		t.Fatalf("Modules DTO len = %d, want 1: %+v", len(dto.Modules), dto.Modules)
	}
	m := dto.Modules[0]
	if m.Name != "Routing Engine0" || m.Type == nil || *m.Type != "CONTROLLER_CARD" ||
		m.FirmwareVersion == nil || *m.FirmwareVersion != "28.01" ||
		m.RedundantRole == nil || *m.RedundantRole != "PRIMARY" ||
		m.SwitchoverReady == nil || !*m.SwitchoverReady ||
		m.LastSwitchoverTime == nil || m.LastSwitchoverTime.Unix() != 1700000500 ||
		m.LastSwitchoverReason == nil || *m.LastSwitchoverReason != "USER_INITIATED" ||
		m.LastRebootTime == nil || m.LastRebootTime.Unix() != 1700000000 ||
		m.LastRebootReason == nil || *m.LastRebootReason != "REBOOT_USER_INITIATED" ||
		m.MemoryAvailableBytes == nil || *m.MemoryAvailableBytes != 17179869184 ||
		m.MemoryUtilizedBytes == nil || *m.MemoryUtilizedBytes != 3435134976 ||
		m.EquipmentMismatch == nil || *m.EquipmentMismatch {
		t.Fatalf("unexpected Module DTO: %+v", m)
	}
}

func TestHardwareREST_and_Prom_exportTempThresholdsAndDescription(t *testing.T) {
	st, j := hardwareFixtureStore()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempDescription, Str: "Front-panel inlet", RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempHighWarnThreshold, Float: 55, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempHighAlarmThreshold, Float: 65, RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensor1", Field: semantic.CompTempHighShutdownThreshold, Float: 75, RecvTS: t0.Add(time.Second)},
		// Second sensor with zero thresholds to ensure omitempty and zero Prom threshold series.
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensorPlain", Field: semantic.CompType, Str: "SENSOR", RecvTS: t0.Add(time.Second)},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "TempSensorPlain", Field: semantic.CompTempInstant, Float: 37.5, RecvTS: t0.Add(time.Second)},
	})

	h := NewREST(st, "1.2.3", nil, j)
	code, body := get(t, h, "/api/v1/hardware")
	if code != 200 {
		t.Fatalf("/api/v1/hardware: code=%d body=%s", code, body)
	}
	var all []DeviceHardwareDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 1 || len(all[0].TempSensors) != 2 {
		t.Fatalf("all=%+v err=%v", all, err)
	}
	s1 := all[0].TempSensors[0]
	if s1.Name != "TempSensor1" || s1.Description == nil || *s1.Description != "Front-panel inlet" ||
		s1.HighWarnC == nil || *s1.HighWarnC != 55 ||
		s1.HighAlarmC == nil || *s1.HighAlarmC != 65 ||
		s1.AlarmThresholdC == nil || *s1.AlarmThresholdC != 65 ||
		s1.HighShutdownC == nil || *s1.HighShutdownC != 75 {
		t.Fatalf("TempSensor1 DTO = %+v", s1)
	}
	// Verify unset threshold fields are omitted in JSON for TempSensorPlain and unset low thresholds on TempSensor1.
	var raw []map[string]any
	if err := json.Unmarshal([]byte(body), &raw); err != nil {
		t.Fatal(err)
	}
	sensors := raw[0]["temp_sensors"].([]any)
	rawS1 := sensors[0].(map[string]any)
	for _, wantPresent := range []string{"description", "high_warn_c", "high_alarm_c", "alarm_threshold_c", "high_shutdown_c"} {
		if _, ok := rawS1[wantPresent]; !ok {
			t.Errorf("TempSensor1 JSON missing %q: %v", wantPresent, rawS1)
		}
	}
	for _, wantOmitted := range []string{"low_alarm_c", "low_warn_c"} {
		if _, ok := rawS1[wantOmitted]; ok {
			t.Errorf("TempSensor1 JSON unexpectedly includes %q: %v", wantOmitted, rawS1)
		}
	}
	rawPlain := sensors[1].(map[string]any)
	for _, wantOmitted := range []string{"description", "low_alarm_c", "low_warn_c", "high_warn_c", "high_alarm_c", "alarm_threshold_c", "high_shutdown_c"} {
		if _, ok := rawPlain[wantOmitted]; ok {
			t.Errorf("TempSensorPlain JSON unexpectedly includes %q: %v", wantOmitted, rawPlain)
		}
	}

	// Prometheus threshold gauges: exported only for TempSensor1 (none for TempSensorPlain or unset low bounds).
	c := NewCollector(st, stats{})
	wantProm := `
# HELP network_temperature_high_alarm_celsius Hardware temperature high alarm threshold in degrees Celsius.
# TYPE network_temperature_high_alarm_celsius gauge
network_temperature_high_alarm_celsius{device="eos1",sensor="TempSensor1"} 65
# HELP network_temperature_high_warn_celsius Hardware temperature high warning threshold in degrees Celsius.
# TYPE network_temperature_high_warn_celsius gauge
network_temperature_high_warn_celsius{device="eos1",sensor="TempSensor1"} 55
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(wantProm),
		"network_temperature_high_warn_celsius",
		"network_temperature_high_alarm_celsius",
		"network_temperature_low_warn_celsius",
		"network_temperature_low_alarm_celsius",
	); err != nil {
		t.Fatal(err)
	}
}
