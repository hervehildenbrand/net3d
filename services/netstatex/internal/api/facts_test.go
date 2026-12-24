package api

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func factsFixtureStore() (*state.Store, *Journal) {
	j := NewJournal(64)
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, j)
	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainSystem, semantic.DomainHardware},
	})
	boot := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysHostname, Str: "eos1.lab", RecvTS: t0},
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysSoftwareVersion, Str: "4.34.5M", RecvTS: t0},
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysBootTime, Uint: uint64(boot.UnixNano()), RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "Chassis", Field: semantic.CompType, Str: "CHASSIS", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "Chassis", Field: semantic.CompMfgName, Str: "Arista Networks", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "Chassis", Field: semantic.CompPartNo, Str: "DCS-7050SX3", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "Chassis", Field: semantic.CompSerialNo, Str: "SN-TEST-0099", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "Chassis", Field: semantic.CompHardwareVersion, Str: "12.01", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "Chassis", Field: semantic.CompDescription, Str: "48x25G leaf", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "Chassis", Field: semantic.CompLastRebootReason, Str: "REBOOT_USER_INITIATED", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "Chassis", Field: semantic.CompLastRebootTime, Uint: uint64(boot.UnixNano()), RecvTS: t0},
	})
	return st, j
}

func TestDeviceREST_includesFactsWhenPopulated(t *testing.T) {
	st, j := factsFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)
	code, body := get(t, h, "/api/v1/devices/eos1")
	if code != 200 {
		t.Fatalf("code=%d body=%s", code, body)
	}
	var got DeviceDTO
	if err := json.Unmarshal([]byte(body), &got); err != nil {
		t.Fatal(err)
	}
	if got.Facts == nil {
		t.Fatalf("Facts is nil in %s", body)
	}
	if *got.Facts.Hostname != "eos1.lab" || *got.Facts.SoftwareVersion != "4.34.5M" ||
		*got.Facts.Vendor != "Arista Networks" || *got.Facts.Model != "DCS-7050SX3" ||
		*got.Facts.SerialNo != "SN-TEST-0099" || *got.Facts.HardwareVersion != "12.01" ||
		*got.Facts.Description != "48x25G leaf" || *got.Facts.LastRebootReason != "REBOOT_USER_INITIATED" ||
		got.Facts.BootTime == nil || got.Facts.LastRebootTime == nil {
		t.Fatalf("unexpected FactsDTO: %+v", got.Facts)
	}
}

func TestCollector_deviceFactsMetricsAndNoSerialLabel(t *testing.T) {
	st, _ := factsFixtureStore()
	c := NewCollector(st, stats{})
	want := `
# HELP netstatex_device_boot_time_seconds Device last boot time as Unix epoch seconds.
# TYPE netstatex_device_boot_time_seconds gauge
netstatex_device_boot_time_seconds{device="eos1"} 1.7935344e+09
# HELP netstatex_device_info Live device identity learned from system and chassis telemetry; value is always 1.
# TYPE netstatex_device_info gauge
netstatex_device_info{device="eos1",hardware_version="12.01",hostname="eos1.lab",model="DCS-7050SX3",platform="arista-eos",software_version="4.34.5M",vendor="Arista Networks"} 1
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), "netstatex_device_info", "netstatex_device_boot_time_seconds"); err != nil {
		t.Fatal(err)
	}
}

func TestJournal_recordsBootTimeAndSoftwareVersionChanges(t *testing.T) {
	st, j := factsFixtureStore()
	seqBefore := j.Since(0, "eos1", 100).Newest
	newBoot := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysBootTime, Uint: uint64(newBoot.UnixNano()), RecvTS: t0.Add(time.Minute)},
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysSoftwareVersion, Str: "4.35.0F", RecvTS: t0.Add(time.Minute)},
	})
	page := j.Since(seqBefore, "eos1", 100)
	fields := map[string]Entry{}
	for _, e := range page.Events {
		fields[e.Field] = e
	}
	if e, ok := fields["boot_time"]; !ok || e.Type != "device" || e.Change != "changed" || e.From == "" || e.To == "" {
		t.Fatalf("missing boot_time event in %+v", page.Events)
	}
	if e, ok := fields["software_version"]; !ok || e.From != "4.34.5M" || e.To != "4.35.0F" {
		t.Fatalf("missing software_version event in %+v", page.Events)
	}
}

func TestDeviceREST_includesClockSkewAndLastConfigChange(t *testing.T) {
	st, j := factsFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)

	// Backward compatibility: omitempty omits null last_config_change and clock_skew_seconds.
	code, body := get(t, h, "/api/v1/devices/eos1")
	if code != 200 {
		t.Fatalf("code=%d body=%s", code, body)
	}
	if strings.Contains(body, `"last_config_change"`) || strings.Contains(body, `"clock_skew_seconds"`) {
		t.Fatalf("nil clock_skew_seconds/last_config_change should be omitted: %s", body)
	}

	// Populate both fields and verify REST JSON returns them accurately.
	lastCfg := time.Date(2026, 11, 30, 10, 42, 9, 243_681_430, time.UTC)
	recvTS := time.Date(2026, 12, 6, 11, 26, 2, 403_000_000, time.UTC)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysLastConfigTimestamp, Uint: uint64(lastCfg.UnixNano()), RecvTS: recvTS},
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysCurrentDatetime, Str: "2026-12-06T13:26:03.903+02:00", RecvTS: recvTS},
	})
	code, body = get(t, h, "/api/v1/devices/eos1")
	if code != 200 {
		t.Fatalf("code=%d body=%s", code, body)
	}
	var got DeviceDTO
	if err := json.Unmarshal([]byte(body), &got); err != nil {
		t.Fatal(err)
	}
	if got.Facts == nil || got.Facts.LastConfigChange == nil || !got.Facts.LastConfigChange.Equal(lastCfg) {
		t.Fatalf("LastConfigChange = %v, want %v (body=%s)", got.Facts, lastCfg, body)
	}
	if got.Facts.ClockSkewSeconds == nil || math.Abs(*got.Facts.ClockSkewSeconds-1.5) > 1e-9 {
		t.Fatalf("ClockSkewSeconds = %v, want 1.5", got.Facts.ClockSkewSeconds)
	}

	// Zero clock skew (non-nil *float64 = 0) must still appear in JSON.
	exactTS := time.Date(2026, 12, 6, 11, 27, 0, 0, time.UTC)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysCurrentDatetime, Str: "2026-12-06T11:27:00Z", RecvTS: exactTS},
	})
	code, body = get(t, h, "/api/v1/devices/eos1")
	if code != 200 {
		t.Fatalf("code=%d body=%s", code, body)
	}
	if !strings.Contains(body, `"clock_skew_seconds":0`) {
		t.Fatalf("zero clock_skew_seconds missing from JSON: %s", body)
	}
}
