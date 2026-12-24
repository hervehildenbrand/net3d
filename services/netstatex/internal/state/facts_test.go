package state

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"google.golang.org/protobuf/encoding/protojson"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func loadFixture(t *testing.T, platform, name string) []*gnmipb.SubscribeResponse {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", platform, name))
	if err != nil {
		t.Fatal(err)
	}
	var raw []json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		t.Fatal(err)
	}
	out := make([]*gnmipb.SubscribeResponse, 0, len(raw))
	for _, r := range raw {
		resp := &gnmipb.SubscribeResponse{}
		if err := protojson.Unmarshal(r, resp); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		out = append(out, resp)
	}
	return out
}

func newFactsStore() (*Store, *sink) {
	sk := &sink{}
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, sk)
	st.AddDevice(Device{
		Name: "leaf01", Platform: "arista-eos", Address: "192.0.2.1:6030", Capacity: gigCapacity,
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainOptics, semantic.DomainSystem, semantic.DomainHardware},
	})
	return st, sk
}

func TestStore_facts_nilWhenUnpopulated(t *testing.T) {
	st, _ := newFactsStore()
	d, ok := st.Device("leaf01")
	if !ok || d.Facts != nil {
		t.Fatalf("Facts = %+v, want nil before any fact arrives", d.Facts)
	}
}

func TestStore_facts_systemAndChassisPopulatedAndNoDuplicateEvents(t *testing.T) {
	st, sk := newFactsStore()
	bootSec := uint64(1700000000)
	rebootNs := uint64(1700000100) * 1_000_000_000
	obs := []semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysHostname, Str: "leaf01.lab", RecvTS: at(1)},
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysSoftwareVersion, Str: "4.34.5M", RecvTS: at(1)},
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysBootTime, Uint: bootSec, RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Chassis", Field: semantic.CompType, Str: "CHASSIS", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Chassis", Field: semantic.CompMfgName, Str: "Arista Networks", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Chassis", Field: semantic.CompPartNo, Str: "DCS-7050SX3-48YC8", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Chassis", Field: semantic.CompSerialNo, Str: "SN-TEST-0001", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Chassis", Field: semantic.CompHardwareVersion, Str: "12.01", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Chassis", Field: semantic.CompDescription, Str: "48x25G + 8x100G", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Chassis", Field: semantic.CompLastRebootReason, Str: "REBOOT_USER_INITIATED", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Chassis", Field: semantic.CompLastRebootTime, Uint: rebootNs, RecvTS: at(1)},
	}
	st.Apply(obs)

	d, _ := st.Device("leaf01")
	if d.Facts == nil {
		t.Fatal("Facts is nil")
	}
	f := d.Facts
	if f.Hostname != "leaf01.lab" || f.SoftwareVersion != "4.34.5M" || f.Vendor != "Arista Networks" ||
		f.Model != "DCS-7050SX3-48YC8" || f.SerialNo != "SN-TEST-0001" || f.HardwareVersion != "12.01" ||
		f.Description != "48x25G + 8x100G" || f.LastRebootReason != "REBOOT_USER_INITIATED" {
		t.Fatalf("unexpected facts: %+v", f)
	}
	if f.BootTime == nil || f.BootTime.Unix() != int64(bootSec) {
		t.Fatalf("BootTime = %v, want %d", f.BootTime, bootSec)
	}
	if f.LastRebootTime == nil || f.LastRebootTime.UnixNano() != int64(rebootNs) {
		t.Fatalf("LastRebootTime = %v, want %d", f.LastRebootTime, rebootNs)
	}
	// Deep-copy check: mutating snapshot pointer must not mutate store.
	*f.BootTime = time.Unix(0, 0)
	d2, _ := st.Device("leaf01")
	if d2.Facts.BootTime.Unix() != int64(bootSec) {
		t.Fatalf("snapshot mutation leaked into store")
	}

	// Identical refresh must emit zero DeviceUpdate events.
	sk.reset()
	st.Apply(obs)
	if n := sk.count(DeviceUpdate); n != 0 {
		t.Fatalf("identical facts refresh emitted %d DeviceUpdate events, want 0", n)
	}

	// Reboot (boot-time changes) must emit one DeviceUpdate.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysBootTime, Uint: bootSec + 60, RecvTS: at(2)},
	})
	if n := sk.count(DeviceUpdate); n != 1 {
		t.Fatalf("boot-time change emitted %d DeviceUpdate events, want 1", n)
	}
}

func TestStore_facts_splitNotificationChassisTypeArrivingAfterLeaves(t *testing.T) {
	st, _ := newFactsStore()
	// Leaves arrive before CompType; PSU serial must never bleed into Chassis facts.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Chassis", Field: semantic.CompSerialNo, Str: "SN-CHASSIS", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Chassis", Field: semantic.CompPartNo, Str: "DCS-7280SR3K", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "PowerSupply1", Field: semantic.CompSerialNo, Str: "SN-PSU-1", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "PowerSupply1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: at(1)},
	})
	if d, _ := st.Device("leaf01"); d.Facts != nil {
		t.Fatalf("non-chassis component leaked into Facts: %+v", d.Facts)
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Chassis", Field: semantic.CompType, Str: "CHASSIS", RecvTS: at(2)},
	})
	d, _ := st.Device("leaf01")
	if d.Facts == nil || d.Facts.SerialNo != "SN-CHASSIS" || d.Facts.Model != "DCS-7280SR3K" {
		t.Fatalf("Facts after CHASSIS type arrived = %+v", d.Facts)
	}
}

func TestStore_facts_softwareVersionFallbackFromControllerCard(t *testing.T) {
	st, _ := newFactsStore()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Routing Engine0", Field: semantic.CompSoftwareVersion, Str: "23.4R2-S8.13", RecvTS: at(1)},
		{Domain: semantic.DomainHardware, Device: "leaf01", Interface: "Routing Engine0", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: at(1)},
	})
	d, _ := st.Device("leaf01")
	if d.Facts == nil || d.Facts.SoftwareVersion != "23.4R2-S8.13" {
		t.Fatalf("fallback SoftwareVersion = %+v", d.Facts)
	}
	// System software-version takes precedence over component fallback.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysSoftwareVersion, Str: "24.4R2-S4.11-EVO", RecvTS: at(2)},
	})
	d, _ = st.Device("leaf01")
	if d.Facts.SoftwareVersion != "24.4R2-S4.11-EVO" {
		t.Fatalf("system SoftwareVersion did not win: %+v", d.Facts)
	}
}

func TestStore_facts_realFixturesEOSMX204PTX(t *testing.T) {
	cases := []struct {
		platform   string
		wantHost   string
		wantSW     bool
		wantModel  bool
		wantBoot   bool
		wantReboot bool
	}{
		{"eos-4.34.0F", "lab-eos-1", true, true, true, true},
		{"cisco-iosxr-25.2.2", "xr-mpls-1", true, true, true, false},
		{"juniper-junos-23.4R2-S4.11", "lab-mx204-1", true, false, false, false},
		{"juniper-junos-evo-24.4R2-S4.11", "lab-ptx-1", true, true, true, true},
	}
	for _, tc := range cases {
		t.Run(tc.platform, func(t *testing.T) {
			st, _ := newFactsStore()
			for _, fn := range []string{"system.json", "hardware.json"} {
				for _, resp := range loadFixture(t, tc.platform, fn) {
					r := semantic.Normalize("leaf01", resp, at(1))
					if r.DecodeErrors != 0 {
						t.Fatalf("%s decode errors = %d", fn, r.DecodeErrors)
					}
					st.Apply(r.Observations)
				}
			}
			d, _ := st.Device("leaf01")
			if d.Facts == nil {
				t.Fatal("Facts is nil")
			}
			if d.Facts.Hostname != tc.wantHost {
				t.Errorf("Hostname = %q, want %q", d.Facts.Hostname, tc.wantHost)
			}
			if tc.wantSW && d.Facts.SoftwareVersion == "" {
				t.Errorf("SoftwareVersion empty")
			}
			if d.Facts.SerialNo == "" {
				t.Errorf("SerialNo empty")
			}
			if tc.wantModel && d.Facts.Model == "" {
				t.Errorf("Model empty")
			}
			if tc.wantBoot && d.Facts.BootTime == nil {
				t.Errorf("BootTime nil")
			}
			if tc.wantReboot && (d.Facts.LastRebootReason == "" || d.Facts.LastRebootTime == nil) {
				t.Errorf("LastReboot missing: reason=%q time=%v", d.Facts.LastRebootReason, d.Facts.LastRebootTime)
			}
		})
	}
}

func TestFacts_clockSkewAndLastConfigChange(t *testing.T) {
	st, sk := newFactsStore()

	// Invalid datetime string on empty facts is ignored safely (no panic, stays nil).
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysCurrentDatetime, Str: "not-a-timestamp", RecvTS: at(1)},
	})
	d, _ := st.Device("leaf01")
	if d.Facts != nil {
		t.Fatalf("invalid datetime populated Facts = %+v, want nil", d.Facts)
	}

	// Invalid epoch timestamp (0 and sub-year-2000) is ignored safely.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysLastConfigTimestamp, Uint: 0, RecvTS: at(1)},
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysLastConfigTimestamp, Uint: 12345, RecvTS: at(1)},
	})
	d, _ = st.Device("leaf01")
	if d.Facts != nil {
		t.Fatalf("invalid last-config-timestamp populated Facts = %+v, want nil", d.Facts)
	}

	// RFC3339Nano with +02:00 offset: 13:26:03.903+02:00 == 11:26:03.903Z.
	recv1 := time.Date(2026, 12, 6, 11, 26, 2, 403_000_000, time.UTC)
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysCurrentDatetime, Str: "2026-12-06T13:26:03.903+02:00", RecvTS: recv1},
	})
	d, _ = st.Device("leaf01")
	if d.Facts == nil || d.Facts.ClockSkewSeconds == nil {
		t.Fatalf("ClockSkewSeconds is nil after valid current-datetime: %+v", d.Facts)
	}
	if math.Abs(*d.Facts.ClockSkewSeconds-1.5) > 1e-9 {
		t.Fatalf("ClockSkewSeconds = %v, want 1.5", *d.Facts.ClockSkewSeconds)
	}

	// Subsequent 60s current-datetime ticks update ClockSkewSeconds in place without emitting DeviceUpdate.
	sk.reset()
	recv2 := time.Date(2026, 12, 6, 11, 27, 5, 0, time.UTC)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysCurrentDatetime, Str: "2026-12-06T11:27:02.25Z", RecvTS: recv2},
	})
	if n := sk.count(DeviceUpdate); n != 0 {
		t.Fatalf("routine clock skew tick emitted %d DeviceUpdate events, want 0", n)
	}
	d, _ = st.Device("leaf01")
	if d.Facts == nil || d.Facts.ClockSkewSeconds == nil || math.Abs(*d.Facts.ClockSkewSeconds-(-2.75)) > 1e-9 {
		t.Fatalf("updated ClockSkewSeconds = %v, want -2.75", d.Facts.ClockSkewSeconds)
	}

	// Invalid datetime after a valid reading is ignored safely without clearing prior reading.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysCurrentDatetime, Str: "", RecvTS: recv2.Add(time.Minute)},
	})
	d, _ = st.Device("leaf01")
	if d.Facts.ClockSkewSeconds == nil || math.Abs(*d.Facts.ClockSkewSeconds-(-2.75)) > 1e-9 {
		t.Fatalf("invalid datetime overwrote ClockSkewSeconds: %v", d.Facts.ClockSkewSeconds)
	}

	// LastConfigChange via decodeEpochTime (nanoseconds): emits DeviceUpdate on first set & change, 0 on identical refresh.
	cfgNs := uint64(1796035329243681430)
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysLastConfigTimestamp, Uint: cfgNs, RecvTS: recv2.Add(time.Minute)},
	})
	if n := sk.count(DeviceUpdate); n != 1 {
		t.Fatalf("initial LastConfigChange emitted %d DeviceUpdate events, want 1", n)
	}
	d, _ = st.Device("leaf01")
	if d.Facts.LastConfigChange == nil || d.Facts.LastConfigChange.UnixNano() != int64(cfgNs) {
		t.Fatalf("LastConfigChange = %v, want %d", d.Facts.LastConfigChange, cfgNs)
	}

	// Deep clone check: mutating snapshot pointers must not leak into store.
	*d.Facts.LastConfigChange = time.Unix(0, 0)
	*d.Facts.ClockSkewSeconds = 999.0
	dSnap, _ := st.Device("leaf01")
	if dSnap.Facts.LastConfigChange.UnixNano() != int64(cfgNs) {
		t.Fatalf("LastConfigChange snapshot mutation leaked into store")
	}
	if math.Abs(*dSnap.Facts.ClockSkewSeconds-(-2.75)) > 1e-9 {
		t.Fatalf("ClockSkewSeconds snapshot mutation leaked into store: %v", *dSnap.Facts.ClockSkewSeconds)
	}

	// Identical refresh emits 0 DeviceUpdate.
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysLastConfigTimestamp, Uint: cfgNs, RecvTS: recv2.Add(2 * time.Minute)},
	})
	if n := sk.count(DeviceUpdate); n != 0 {
		t.Fatalf("identical LastConfigChange emitted %d DeviceUpdate events, want 0", n)
	}

	// Config change emits 1 DeviceUpdate; seconds-precision epoch also decodes via decodeEpochTime.
	cfgSec := uint64(1796036000)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysLastConfigTimestamp, Uint: cfgSec, RecvTS: recv2.Add(3 * time.Minute)},
	})
	if n := sk.count(DeviceUpdate); n != 1 {
		t.Fatalf("changed LastConfigChange emitted %d DeviceUpdate events, want 1", n)
	}
	d, _ = st.Device("leaf01")
	if d.Facts.LastConfigChange == nil || d.Facts.LastConfigChange.Unix() != int64(cfgSec) {
		t.Fatalf("LastConfigChange (seconds) = %v, want %d", d.Facts.LastConfigChange, cfgSec)
	}

	// Delete clears fields safely.
	sk.reset()
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysCurrentDatetime, Delete: true, RecvTS: recv2.Add(4 * time.Minute)},
		{Domain: semantic.DomainSystem, Device: "leaf01", Field: semantic.SysLastConfigTimestamp, Delete: true, RecvTS: recv2.Add(4 * time.Minute)},
	})
	if n := sk.count(DeviceUpdate); n != 1 {
		t.Fatalf("LastConfigChange delete emitted %d DeviceUpdate events, want 1", n)
	}
	d, _ = st.Device("leaf01")
	if d.Facts != nil {
		t.Fatalf("Facts after deleting only clock skew and last config = %+v, want nil", d.Facts)
	}
}
