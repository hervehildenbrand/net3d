package api

import (
	"compress/gzip"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

type stats struct{ s EngineStats }

func (s stats) EngineStats() EngineStats { return s.s }

func TestCollector_interfaceSeries(t *testing.T) {
	c := NewCollector(fixtureStore(), stats{EngineStats{Updates: 42, DecodeErrors: 1, Unmapped: 7, ReconnectsByDevice: map[string]uint64{"lab-arista": 2, "lab-xr": 0}, WebSocketClients: 3}})
	want := `
# HELP network_interface_oper_state Interface operational state (1 = UP, 0 = anything else).
# TYPE network_interface_oper_state gauge
network_interface_oper_state{device="lab-arista",interface="Ethernet49/1"} 0
network_interface_oper_state{device="lab-arista",interface="Management1"} 1
# HELP network_interface_rx_bits_per_second Received bits per second.
# TYPE network_interface_rx_bits_per_second gauge
network_interface_rx_bits_per_second{device="lab-arista",interface="Management1"} 3.7e+06
# HELP network_interface_tx_bits_per_second Transmitted bits per second.
# TYPE network_interface_tx_bits_per_second gauge
network_interface_tx_bits_per_second{device="lab-arista",interface="Management1"} 1.2e+06
# HELP network_interface_rx_utilization_ratio Received traffic as a fraction of interface capacity.
# TYPE network_interface_rx_utilization_ratio gauge
network_interface_rx_utilization_ratio{device="lab-arista",interface="Management1"} 0.0037
# HELP network_interface_tx_utilization_ratio Transmitted traffic as a fraction of interface capacity.
# TYPE network_interface_tx_utilization_ratio gauge
network_interface_tx_utilization_ratio{device="lab-arista",interface="Management1"} 0.0012
# HELP network_interface_capacity_bits_per_second Interface capacity in bits per second.
# TYPE network_interface_capacity_bits_per_second gauge
network_interface_capacity_bits_per_second{device="lab-arista",interface="Management1"} 1e+09
# HELP network_interface_rx_bytes_total Received octets (cumulative device counter).
# TYPE network_interface_rx_bytes_total counter
network_interface_rx_bytes_total{device="lab-arista",interface="Management1"} 463500
# HELP network_interface_tx_bytes_total Transmitted octets (cumulative device counter).
# TYPE network_interface_tx_bytes_total counter
network_interface_tx_bytes_total{device="lab-arista",interface="Management1"} 150500
# HELP network_interface_rx_packets_total Received packets (cumulative device counter).
# TYPE network_interface_rx_packets_total counter
network_interface_rx_packets_total{device="lab-arista",interface="Management1"} 1290
# HELP network_interface_tx_packets_total Transmitted packets (cumulative device counter).
# TYPE network_interface_tx_packets_total counter
network_interface_tx_packets_total{device="lab-arista",interface="Management1"} 945
# HELP network_interface_telemetry_live Whether telemetry for this interface is currently live (1) or not (0).
# TYPE network_interface_telemetry_live gauge
network_interface_telemetry_live{device="lab-arista",interface="Ethernet49/1"} 1
network_interface_telemetry_live{device="lab-arista",interface="Management1"} 1
`
	names := []string{"network_interface_oper_state", "network_interface_rx_bits_per_second", "network_interface_tx_bits_per_second",
		"network_interface_rx_utilization_ratio", "network_interface_tx_utilization_ratio", "network_interface_capacity_bits_per_second",
		"network_interface_rx_bytes_total", "network_interface_tx_bytes_total", "network_interface_rx_packets_total",
		"network_interface_tx_packets_total", "network_interface_telemetry_live"}
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), names...); err != nil {
		t.Fatal(err)
	}
}

func TestCollector_nullMetricsProduceNoSeries(t *testing.T) {
	c := NewCollector(fixtureStore(), stats{})
	// Ethernet49/1 has no counters at all: no rate, byte or capacity series for it.
	for _, name := range []string{"network_interface_rx_bits_per_second", "network_interface_rx_bytes_total",
		"network_interface_capacity_bits_per_second", "network_interface_rx_utilization_ratio", "network_interface_rx_errors_total"} {
		got := testutil.CollectAndCount(c, name)
		if name == "network_interface_rx_errors_total" && got != 0 {
			t.Errorf("%s: %d series, want 0 (counter never reported by the device)", name, got)
		}
		if name != "network_interface_rx_errors_total" && got != 1 {
			t.Errorf("%s: %d series, want 1 (only the interface that has the value)", name, got)
		}
	}
}

func TestCollector_lldpAndSelfMetrics(t *testing.T) {
	c := NewCollector(fixtureStore(), stats{EngineStats{Updates: 42, DecodeErrors: 1, Unmapped: 7, Prefiltered: 5, ReconnectsByDevice: map[string]uint64{"lab-arista": 2, "lab-xr": 0}, WebSocketClients: 3}})
	want := `
# HELP network_lldp_neighbor_count Number of LLDP neighbors currently present on a local interface.
# TYPE network_lldp_neighbor_count gauge
network_lldp_neighbor_count{device="lab-arista",interface="Management1"} 1
# HELP netstatex_devices_total Configured devices.
# TYPE netstatex_devices_total gauge
netstatex_devices_total 2
# HELP netstatex_devices_connected Devices with at least one live telemetry domain.
# TYPE netstatex_devices_connected gauge
netstatex_devices_connected 1
# HELP netstatex_stale_devices Devices with at least one stale telemetry domain.
# TYPE netstatex_stale_devices gauge
netstatex_stale_devices 0
# HELP netstatex_telemetry_updates_total Telemetry notifications received from devices.
# TYPE netstatex_telemetry_updates_total counter
netstatex_telemetry_updates_total 42
# HELP netstatex_telemetry_decode_errors_total Telemetry values that could not be decoded.
# TYPE netstatex_telemetry_decode_errors_total counter
netstatex_telemetry_decode_errors_total 1
# HELP netstatex_telemetry_unmapped_total Telemetry updates on paths NetStateX does not model.
# TYPE netstatex_telemetry_unmapped_total counter
netstatex_telemetry_unmapped_total 7
# HELP netstatex_telemetry_prefiltered_total Telemetry updates on unmodelled paths dropped before decoding; also counted in netstatex_telemetry_unmapped_total.
# TYPE netstatex_telemetry_prefiltered_total counter
netstatex_telemetry_prefiltered_total 5
# HELP netstatex_gnmi_reconnects_total gNMI stream disconnections that triggered a reconnect, per device.
# TYPE netstatex_gnmi_reconnects_total counter
netstatex_gnmi_reconnects_total{device="lab-arista"} 2
netstatex_gnmi_reconnects_total{device="lab-xr"} 0
# HELP netstatex_websocket_clients Connected WebSocket clients.
# TYPE netstatex_websocket_clients gauge
netstatex_websocket_clients 3
`
	names := []string{"network_lldp_neighbor_count", "netstatex_devices_total", "netstatex_devices_connected", "netstatex_stale_devices",
		"netstatex_telemetry_updates_total", "netstatex_telemetry_decode_errors_total", "netstatex_telemetry_unmapped_total",
		"netstatex_telemetry_prefiltered_total", "netstatex_gnmi_reconnects_total", "netstatex_websocket_clients"}
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), names...); err != nil {
		t.Fatal(err)
	}
}

func TestCollector_staleDeviceKeepsCountersDropsRates(t *testing.T) {
	st := fixtureStore()
	st.SetStream("lab-arista", semantic.DomainInterface, gnmi.StreamDisconnected, nil, t0.Add(time.Minute))
	c := NewCollector(st, stats{})
	if got := testutil.CollectAndCount(c, "network_interface_rx_bits_per_second"); got != 0 {
		t.Errorf("stale rates must not be exported: %d series", got)
	}
	if got := testutil.CollectAndCount(c, "network_interface_rx_bytes_total"); got != 1 {
		t.Errorf("raw counters must survive staleness: %d series", got)
	}
	want := `
# HELP netstatex_stale_devices Devices with at least one stale telemetry domain.
# TYPE netstatex_stale_devices gauge
netstatex_stale_devices 1
# HELP network_interface_telemetry_live Whether telemetry for this interface is currently live (1) or not (0).
# TYPE network_interface_telemetry_live gauge
network_interface_telemetry_live{device="lab-arista",interface="Ethernet49/1"} 0
network_interface_telemetry_live{device="lab-arista",interface="Management1"} 0
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), "netstatex_stale_devices", "network_interface_telemetry_live"); err != nil {
		t.Fatal(err)
	}
}

func TestCollector_registersWithoutDuplicateDescriptors(t *testing.T) {
	reg := prometheus.NewPedanticRegistry()
	if err := reg.Register(NewCollector(fixtureStore(), stats{})); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.Gather(); err != nil {
		t.Fatal(err)
	}
}

func TestCollector_carrierTransitionsAndInfo(t *testing.T) {
	c := NewCollector(fixtureStore(), stats{})
	want := `
# HELP network_interface_carrier_transitions_total Link up/down transitions (cumulative device counter).
# TYPE network_interface_carrier_transitions_total counter
network_interface_carrier_transitions_total{device="lab-arista",interface="Management1"} 2
# HELP network_interface_info Interface identity as labels; the value is always 1.
# TYPE network_interface_info gauge
network_interface_info{description="",device="lab-arista",interface="Ethernet49/1",type=""} 1
network_interface_info{description="oob uplink",device="lab-arista",interface="Management1",type="ethernetCsmacd"} 1
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), "network_interface_carrier_transitions_total", "network_interface_info"); err != nil {
		t.Fatal(err)
	}
}

func TestCollector_opticSeries(t *testing.T) {
	c := NewCollector(fixtureStore(), stats{})
	want := `
# HELP network_optic_present Whether a transceiver is present in the port (1) or not reported (absent series).
# TYPE network_optic_present gauge
network_optic_present{device="lab-arista",interface="Ethernet53"} 1
# HELP network_optic_rx_power_dbm Received optical power per lane, dBm.
# TYPE network_optic_rx_power_dbm gauge
network_optic_rx_power_dbm{channel="0",device="lab-arista",interface="Ethernet53"} -1.25
# HELP network_optic_tx_power_dbm Transmitted optical power per lane, dBm.
# TYPE network_optic_tx_power_dbm gauge
network_optic_tx_power_dbm{channel="0",device="lab-arista",interface="Ethernet53"} 0.5
# HELP network_optic_laser_bias_ma Laser bias current per lane, mA.
# TYPE network_optic_laser_bias_ma gauge
network_optic_laser_bias_ma{channel="0",device="lab-arista",interface="Ethernet53"} 35.1
# HELP network_optic_rx_los Loss of signal on the lane (1) or not (0).
# TYPE network_optic_rx_los gauge
network_optic_rx_los{channel="0",device="lab-arista",interface="Ethernet53"} 0
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), "network_optic_present", "network_optic_rx_power_dbm", "network_optic_tx_power_dbm", "network_optic_laser_bias_ma", "network_optic_rx_los"); err != nil {
		t.Fatal(err)
	}
}

// Two present components that resolve to one port must not give
// two network_optic_present series with the same labels: Gather would then fail
// the whole scrape for every device.
func TestCollector_twoComponentsOnOnePort_scrapeStaysValid(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	d := leaf01()
	d.TransceiverPort = func(c string) (string, bool) { return "0/0/1", c == "FPC0:PIC0:PORT1" || c == "FPC0:PIC0:PORT1:Xcvr0" }
	st.AddDevice(d)
	st.Apply([]semantic.Observation{ifObs("et-0/0/1", semantic.OperStatus, 0, "UP", 0)})
	for _, comp := range []string{"FPC0:PIC0:PORT1:Xcvr0", "FPC0:PIC0:PORT1"} {
		st.Apply([]semantic.Observation{{Domain: semantic.DomainOptics, Device: "leaf01", Interface: comp, Field: semantic.OpticPresent, Str: "PRESENT", DeviceTS: t0, RecvTS: t0}})
	}
	reg := prometheus.NewPedanticRegistry()
	reg.MustRegister(NewCollector(st, stats{}))
	if _, err := reg.Gather(); err != nil {
		t.Fatalf("scrape failed: %v", err)
	}
	if n := testutil.CollectAndCount(NewCollector(st, stats{}), "network_optic_present"); n != 2 {
		t.Fatalf("network_optic_present series = %d, want one per component", n)
	}
}

func TestCollector_everyRegisteredDescDescribedAndValid(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	st.AddDevice(state.Device{
		Name: "all1", Platform: "arista-eos", Address: "192.0.2.99:6030",
		Capacity: func(s string) (uint64, bool) { return 1_000_000_000, s == "SPEED_1GB" },
		Domains:  semantic.AllDomains(),
	})
	boot := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(time.Second)
	st.Apply([]semantic.Observation{
		// System + chassis facts
		{Domain: semantic.DomainSystem, Device: "all1", Field: semantic.SysHostname, Str: "all1.lab", RecvTS: t0},
		{Domain: semantic.DomainSystem, Device: "all1", Field: semantic.SysSoftwareVersion, Str: "4.34.5M", RecvTS: t0},
		{Domain: semantic.DomainSystem, Device: "all1", Field: semantic.SysBootTime, Uint: uint64(boot.UnixNano()), RecvTS: t0},
		{Domain: semantic.DomainSystem, Device: "all1", Field: semantic.SysLastConfigTimestamp, Uint: uint64(boot.UnixNano()), RecvTS: t0},
		{Domain: semantic.DomainSystem, Device: "all1", Field: semantic.SysCurrentDatetime, Str: "2026-09-02T00:00:01Z", RecvTS: t0},
		// Interface counters (sample 1), identity, LAG
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.PortSpeed, Str: "SPEED_1GB", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.Description, Str: "uplink", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.IfType, Str: "ethernetCsmacd", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.CarrierTransitions, Uint: 3, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 2000, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxPkts, Uint: 10, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxPkts, Uint: 20, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxErrors, Uint: 1, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxErrors, Uint: 2, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxDiscards, Uint: 3, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxDiscards, Uint: 4, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxFCSErrors, Uint: 5, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxUnicastPkts, Uint: 100, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxUnicastPkts, Uint: 200, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxMulticastPkts, Uint: 300, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxMulticastPkts, Uint: 400, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxBroadcastPkts, Uint: 500, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxBroadcastPkts, Uint: 600, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxPausePkts, Uint: 700, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxPausePkts, Uint: 800, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Port-Channel1", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Port-Channel1", Field: semantic.LagType, Str: "LACP", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Port-Channel1", Field: semantic.LagMinLinks, Uint: 1, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.AggregateID, Str: "Port-Channel1", DeviceTS: t0, RecvTS: t0},
		// LLDP
		{Domain: semantic.DomainLLDP, Device: "all1", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPChassisID, Str: "00:11:22:33:44:55", RecvTS: t0},
		{Domain: semantic.DomainLLDP, Device: "all1", Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPPortID, Str: "Ethernet2", RecvTS: t0},
		// Optics
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Field: semantic.OpticTemperatureC, Float: 32.5, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Field: semantic.OpticSupplyVoltage, Float: 3.3, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Field: semantic.OpticFECCorrectedBits, Uint: 100, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Field: semantic.OpticFECUncorrectableBlocks, Uint: 1, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticRxPower, Float: -1.5, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticTxPower, Float: 0.5, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticBias, Float: 30.0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticRxLOS, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticTxFault, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticRxCDRLOL, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticRxLowAlarm, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticRxLowWarn, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticRxHighAlarm, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticRxHighWarn, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticTxLowAlarm, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticTxLowWarn, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticTxHighAlarm, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "all1", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticTxHighWarn, Bool: false, RecvTS: t0},
		// IS-IS
		{Domain: semantic.DomainISIS, Device: "all1", Interface: "et-0/0/1", NeighborKey: "0000.0000.0001", Extra: &semantic.Scope{Level: 2}, Field: semantic.ISISAdjState, Str: "UP", RecvTS: t0},
		// BGP neighbor + peer-group
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPPeerAS, Uint: 65001, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPPeerGroup, Str: "TRANSIT", RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPEstablishedTransitions, Uint: 2, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPNotificationsReceived, Uint: 1, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPNotificationsSent, Uint: 1, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPQueueInput, Uint: 0, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPQueueOutput, Uint: 0, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}},
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Uint: 100, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesAccepted, Uint: 95, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesInstalled, Uint: 90, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "all1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesSent, Uint: 50, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "all1", Field: semantic.BGPGroupPrefixesReceived, Uint: 100, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "TRANSIT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "all1", Field: semantic.BGPGroupPrefixesAccepted, Uint: 95, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "TRANSIT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "all1", Field: semantic.BGPGroupPrefixesInstalled, Uint: 90, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "TRANSIT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "all1", Field: semantic.BGPGroupPrefixesSent, Uint: 50, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "TRANSIT", AFI: "IPV4_UNICAST"}},
		// BFD
		{Domain: semantic.DomainBFD, Device: "all1", Interface: "Ethernet1", NeighborKey: "1001", Field: semantic.BFDSessionState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "all1", Interface: "Ethernet1", NeighborKey: "1001", Field: semantic.BFDFailureTransitions, Uint: 1, RecvTS: t0},
		// OSPF
		{Domain: semantic.DomainOSPF, Device: "all1", Interface: "Ethernet1", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: t0},
		// Alarms
		{Domain: semantic.DomainAlarms, Device: "all1", NeighborKey: "LIC-01", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: t0},
		// Hardware (chassis, PSU, fan, temp)
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Chassis", Field: semantic.CompType, Str: "CHASSIS", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Chassis", Field: semantic.CompSwitchoverReady, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Chassis", Field: semantic.CompEquipMismatch, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Chassis", Field: semantic.CompLastSwitchoverTime, Uint: uint64(boot.UnixNano()), RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Chassis", Field: semantic.CompLastRebootTime, Uint: uint64(boot.UnixNano()), RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Chassis", Field: semantic.CompMemoryAvailable, Uint: 8_000_000_000, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Chassis", Field: semantic.CompMemoryUtilized, Uint: 3_000_000_000, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "PSU1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "PSU1", Field: semantic.PSUOutputPower, Float: 45.0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "PSU1", Field: semantic.PSUInputCurrent, Float: 0.25, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "PSU1", Field: semantic.PSUOutputCurrent, Float: 3.75, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Fan1", Field: semantic.CompType, Str: "FAN", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Fan1", Field: semantic.FanSpeedRPM, Uint: 5000, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Temp1", Field: semantic.CompType, Str: "SENSOR", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Temp1", Field: semantic.CompTempInstant, Float: 38.0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Temp1", Field: semantic.CompTempAlarm, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Temp1", Field: semantic.CompTempLowAlarmThreshold, Float: -35.0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Temp1", Field: semantic.CompTempLowWarnThreshold, Float: -30.0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Temp1", Field: semantic.CompTempHighWarnThreshold, Float: 65.0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "all1", Interface: "Temp1", Field: semantic.CompTempHighAlarmThreshold, Float: 75.0, RecvTS: t0},
		// Resources (CPU, component CPU, memory)
		{Domain: semantic.DomainResources, Device: "all1", NeighborKey: "ALL", Field: semantic.CPUTotalInstant, Float: 25.0, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "all1", Interface: "CPU0", Field: semantic.CompCPUInstant, Float: 20.0, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "all1", Field: semantic.MemPhysical, Uint: 8_000_000_000, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "all1", Field: semantic.MemUsed, Uint: 3_000_000_000, RecvTS: t0},
		{Domain: semantic.DomainResources, Device: "all1", Field: semantic.MemFree, Uint: 5_000_000_000, RecvTS: t0},
		// NTP
		{Domain: semantic.DomainNTP, Device: "all1", Field: semantic.NTPEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "all1", NeighborKey: "10.2.0.17", Field: semantic.NTPStratum, Uint: 1, RecvTS: t0},
		{Domain: semantic.DomainNTP, Device: "all1", NeighborKey: "10.2.0.17", Field: semantic.NTPOffset, Float: -0.000154, RecvTS: t0},
		// QoS (sample 1)
		{Domain: semantic.DomainQoS, Device: "all1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Uint: 10, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "all1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedOctets, Uint: 1000, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "all1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueWREDDroppedPkts, Uint: 1, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "all1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueECNMarkedPkts, Uint: 2, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "all1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueMaxLenBytes, Uint: 4096, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "all1", Interface: "Ethernet1", NeighborKey: "3", Field: semantic.QoSPFCRxPausePkts, Uint: 10, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "all1", Interface: "Ethernet1", NeighborKey: "3", Field: semantic.QoSPFCTxPausePkts, Uint: 20, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "all1", Interface: "Ethernet1", NeighborKey: "3", Field: semantic.QoSPFCWatchdogDetected, Uint: 1, DeviceTS: t0, RecvTS: t0},
		// Pipeline (sample 1)
		{Domain: semantic.DomainPipeline, Device: "all1", Interface: "SwitchChip0", NeighborKey: "no_route", Field: semantic.PipelineDropCounter, Uint: 100, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainPipeline, Device: "all1", Interface: "SwitchChip0", NeighborKey: "parity_error", Field: semantic.PipelineErrorCounter, Uint: 1, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainPipeline, Device: "all1", Interface: "SwitchChip0", NeighborKey: "ipv4_lpm", Field: semantic.PipelineResourceUsed, Uint: 500, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainPipeline, Device: "all1", Interface: "SwitchChip0", NeighborKey: "ipv4_lpm", Field: semantic.PipelineResourceMax, Uint: 1000, DeviceTS: t0, RecvTS: t0},
		// Forwarding
		{Domain: semantic.DomainForwarding, Device: "all1", Interface: "DEFAULT", Field: semantic.FwdNIEnabled, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "all1", Interface: "DEFAULT", Field: semantic.FwdAFTStateSynced, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "all1", Interface: "DEFAULT", Field: semantic.FwdIPv4UnicastEntries, Uint: 1000, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "all1", Interface: "DEFAULT", Field: semantic.FwdNextHopEntries, Uint: 25, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "all1", Interface: "DEFAULT", Field: semantic.FwdNextHopGroupEntries, Uint: 10, RecvTS: t0},
		{Domain: semantic.DomainForwarding, Device: "all1", Interface: "DEFAULT", Field: semantic.FwdFIBAnomalies, Uint: 0, RecvTS: t0},
		// EVPN
		{Domain: semantic.DomainEVPN, Device: "all1", Interface: "100", Field: semantic.EVPNVNI, Uint: 10100, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "all1", Interface: "100", Field: semantic.EVPNMacCount, Uint: 25, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "all1", Interface: "100", Field: semantic.EVPNType2Routes, Uint: 30, RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "all1", NeighborKey: "00:11:22:33:44:55:66:77:88:99", Field: semantic.EVPNESIInterface, Str: "Port-Channel10", RecvTS: t0},
		{Domain: semantic.DomainEVPN, Device: "all1", NeighborKey: "00:11:22:33:44:55:66:77:88:99", Field: semantic.EVPNESIState, Str: "UP", RecvTS: t0},
		// VXLAN
		{Domain: semantic.DomainVXLAN, Device: "all1", Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "all1", Interface: "Vxlan1", NeighborKey: "vlan:100", Extra: &semantic.Scope{Key: "100"}, Field: semantic.VXLANVNIVlan, Uint: 10100, RecvTS: t0},
		{Domain: semantic.DomainVXLAN, Device: "all1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}, Field: semantic.VXLANRemoteVTEP, Uint: 1, RecvTS: t0},
	})
	// Second counter sample so derived rates (rx/tx bps, pps, utilization, extended rates) are populated.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 2000, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 4000, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxPkts, Uint: 20, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxPkts, Uint: 40, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxFCSErrors, Uint: 7, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxUnicastPkts, Uint: 110, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxUnicastPkts, Uint: 220, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxMulticastPkts, Uint: 330, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxMulticastPkts, Uint: 440, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxBroadcastPkts, Uint: 550, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxBroadcastPkts, Uint: 660, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.RxPausePkts, Uint: 770, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "all1", Interface: "Ethernet1", Field: semantic.TxPausePkts, Uint: 880, DeviceTS: t1, RecvTS: t1},
		// QoS (sample 2 at +30s so DroppedPps is populated)
		{Domain: semantic.DomainQoS, Device: "all1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Uint: 40, DeviceTS: t0.Add(30 * time.Second), RecvTS: t0.Add(30 * time.Second)},
		// Pipeline (sample 2 at +30s so drop/error rates are populated)
		{Domain: semantic.DomainPipeline, Device: "all1", Interface: "SwitchChip0", NeighborKey: "no_route", Field: semantic.PipelineDropCounter, Uint: 160, DeviceTS: t0.Add(30 * time.Second), RecvTS: t0.Add(30 * time.Second)},
		{Domain: semantic.DomainPipeline, Device: "all1", Interface: "SwitchChip0", NeighborKey: "parity_error", Field: semantic.PipelineErrorCounter, Uint: 4, DeviceTS: t0.Add(30 * time.Second), RecvTS: t0.Add(30 * time.Second)},
	})

	st.Tick(t1) // the delivery delay is measured at a tick

	c := NewCollector(st, stats{EngineStats{
		Updates: 10, DecodeErrors: 1, Unmapped: 3, Prefiltered: 2,
		ReconnectsByDevice: map[string]uint64{"all1": 1},
		WebSocketClients:   2,
	}})

	if len(c.domains) != 17 {
		t.Fatalf("len(c.domains) = %d, want 17", len(c.domains))
	}
	registered := map[string]bool{}
	for i, dc := range c.domains {
		if len(dc.descs) == 0 || dc.collect == nil {
			t.Fatalf("c.domains[%d] invalid: len(descs)=%d collect=%v", i, len(dc.descs), dc.collect != nil)
		}
		for _, d := range dc.descs {
			if d == nil {
				t.Fatalf("c.domains[%d] contains nil descriptor", i)
			}
			s := d.String()
			if registered[s] {
				t.Fatalf("duplicate descriptor in c.domains[%d]: %s", i, s)
			}
			registered[s] = true
		}
	}
	for _, d := range c.selfDescs {
		if d == nil {
			t.Fatal("c.selfDescs contains nil descriptor")
		}
		s := d.String()
		if registered[s] {
			t.Fatalf("duplicate descriptor in c.selfDescs: %s", s)
		}
		registered[s] = true
	}

	descCh := make(chan *prometheus.Desc, len(registered)+16)
	c.Describe(descCh)
	close(descCh)
	described := map[string]bool{}
	for d := range descCh {
		described[d.String()] = true
	}
	if len(described) != len(registered) {
		t.Fatalf("Describe emitted %d descs, registered has %d", len(described), len(registered))
	}
	for s := range registered {
		if !described[s] {
			t.Errorf("registered desc not emitted by Describe: %s", s)
		}
	}

	reg := prometheus.NewPedanticRegistry()
	if err := reg.Register(c); err != nil {
		t.Fatalf("PedanticRegistry.Register: %v", err)
	}
	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("PedanticRegistry.Gather: %v", err)
	}
	if len(mfs) != len(registered) {
		t.Fatalf("gathered %d metric families, want all %d registered descriptors", len(mfs), len(registered))
	}
}

func promGoldenFixtureStore() (*state.Store, EngineStats) {
	st := state.New(state.Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, nil)
	capFn := func(s string) (uint64, bool) {
		if s == "SPEED_1GB" {
			return 1_000_000_000, true
		}
		return 0, false
	}
	st.AddDevice(state.Device{
		Name: "dev-live", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Capacity: capFn, PerInterfaceStaleness: true, Domains: semantic.AllDomains(),
	})
	st.AddDevice(state.Device{
		Name: "dev-stale", Platform: "cisco-iosxr", Address: "192.0.2.11:9339",
		Capacity: capFn, Domains: semantic.AllDomains(),
	})
	st.AddDevice(state.Device{
		Name: "dev-unknown", Platform: "juniper-junos", Address: "192.0.2.12:50051",
		Domains: semantic.AllDomains(),
	})

	boot := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	t1 := t0.Add(time.Second)
	t2 := t0.Add(7 * time.Second)
	t3 := t0.Add(8 * time.Second)

	// dev-live: Ethernet3 gets 2 counter samples early so Tick(t3) marks it per-interface stale;
	// Ethernet4 has no counters at all; Port-Channel1 is a degraded LAG (min_links=2, 1/2 active).
	st.Apply([]semantic.Observation{
		// Facts (with boot time)
		{Domain: semantic.DomainSystem, Device: "dev-live", Field: semantic.SysHostname, Str: "dev-live.lab", RecvTS: t0},
		{Domain: semantic.DomainSystem, Device: "dev-live", Field: semantic.SysSoftwareVersion, Str: "4.34.5M", RecvTS: t0},
		{Domain: semantic.DomainSystem, Device: "dev-live", Field: semantic.SysBootTime, Uint: uint64(boot.UnixNano()), RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Chassis", Field: semantic.CompType, Str: "CHASSIS", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Chassis", Field: semantic.CompMfgName, Str: "Arista", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Chassis", Field: semantic.CompPartNo, Str: "DCS-7050", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Chassis", Field: semantic.CompHardwareVersion, Str: "12.01", RecvTS: t0},
		// Ethernet3 sample 1 (will become per-interface stale at t3)
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet3", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet3", Field: semantic.RxOctets, Uint: 500, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet3", Field: semantic.TxOctets, Uint: 600, DeviceTS: t0, RecvTS: t0},
		// Ethernet4: DOWN, counterless
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet4", Field: semantic.OperStatus, Str: "DOWN", DeviceTS: t0, RecvTS: t0},
		// LLDP: 2 present + 1 later removed on Ethernet1
		{Domain: semantic.DomainLLDP, Device: "dev-live", Interface: "Ethernet1", NeighborKey: "n1", Field: semantic.LLDPChassisID, Str: "00:11:22:33:44:01", RecvTS: t0},
		{Domain: semantic.DomainLLDP, Device: "dev-live", Interface: "Ethernet1", NeighborKey: "n1", Field: semantic.LLDPPortID, Str: "Eth1", RecvTS: t0},
		{Domain: semantic.DomainLLDP, Device: "dev-live", Interface: "Ethernet1", NeighborKey: "n2", Field: semantic.LLDPChassisID, Str: "00:11:22:33:44:02", RecvTS: t0},
		{Domain: semantic.DomainLLDP, Device: "dev-live", Interface: "Ethernet1", NeighborKey: "n2", Field: semantic.LLDPPortID, Str: "Eth2", RecvTS: t0},
		{Domain: semantic.DomainLLDP, Device: "dev-live", Interface: "Ethernet1", NeighborKey: "n3", Field: semantic.LLDPChassisID, Str: "00:11:22:33:44:03", RecvTS: t0},
		{Domain: semantic.DomainLLDP, Device: "dev-live", Interface: "Ethernet1", NeighborKey: "n3", Field: semantic.LLDPPortID, Str: "Eth3", RecvTS: t0},
		// Optics: multi-lane (0 and 1) + LOS false/true
		{Domain: semantic.DomainOptics, Device: "dev-live", Interface: "Ethernet1", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "dev-live", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticRxPower, Float: -1.5, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "dev-live", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticTxPower, Float: 0.5, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "dev-live", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticBias, Float: 30.0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "dev-live", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 0}, Field: semantic.OpticRxLOS, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "dev-live", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 1}, Field: semantic.OpticRxPower, Float: -25.0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "dev-live", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 1}, Field: semantic.OpticTxPower, Float: 0.25, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "dev-live", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 1}, Field: semantic.OpticBias, Float: 31.5, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "dev-live", Interface: "Ethernet1", Extra: &semantic.Scope{Channel: 1}, Field: semantic.OpticRxLOS, Bool: true, RecvTS: t0},
		// BGP peer-groups (one full, one missing Sent)
		{Domain: semantic.DomainBGP, Device: "dev-live", Field: semantic.BGPGroupPrefixesReceived, Uint: 120, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "TRANSIT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "dev-live", Field: semantic.BGPGroupPrefixesSent, Uint: 45, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "TRANSIT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "dev-live", Field: semantic.BGPGroupPrefixesReceived, Uint: 30, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "VRF1", PeerGroup: "PEERING", AFI: "IPV6_UNICAST"}},
		// BFD sessions: UP, DOWN, and one to be REMOVED
		{Domain: semantic.DomainBFD, Device: "dev-live", Interface: "Ethernet1", NeighborKey: "1001", Field: semantic.BFDSessionState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "dev-live", Interface: "Ethernet1", NeighborKey: "1001", Field: semantic.BFDFailureTransitions, Uint: 2, RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "dev-live", Interface: "Ethernet2", NeighborKey: "1002", Field: semantic.BFDSessionState, Str: "DOWN", RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "dev-live", Interface: "Ethernet2", NeighborKey: "1002", Field: semantic.BFDFailureTransitions, Uint: 5, RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "dev-live", Interface: "Ethernet3", NeighborKey: "1003", Field: semantic.BFDSessionState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainBFD, Device: "dev-live", Interface: "Ethernet3", NeighborKey: "1003", Field: semantic.BFDFailureTransitions, Uint: 9, RecvTS: t0},
		// OSPF adjacencies: FULL, TWO_WAY, INIT, and one to be REMOVED
		{Domain: semantic.DomainOSPF, Device: "dev-live", Interface: "Ethernet1", NeighborKey: "192.0.2.1", Extra: &semantic.Scope{Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: t0},
		{Domain: semantic.DomainOSPF, Device: "dev-live", Interface: "Ethernet1", NeighborKey: "192.0.2.2", Extra: &semantic.Scope{Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "TWO_WAY", RecvTS: t0},
		{Domain: semantic.DomainOSPF, Device: "dev-live", Interface: "Ethernet2", NeighborKey: "192.0.2.3", Extra: &semantic.Scope{Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "INIT", RecvTS: t0},
		{Domain: semantic.DomainOSPF, Device: "dev-live", Interface: "Ethernet3", NeighborKey: "192.0.2.4", Extra: &semantic.Scope{Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: t0},
		// Hardware: PSUs (input precedence, output fallback, used fallback, empty skipped, faulted), fans (healthy, faulted, empty skipped), temps (normal, alarm)
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU1", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU1", Field: semantic.PSUInputPower, Float: 120.5, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU1", Field: semantic.PSUOutputPower, Float: 100.0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU2", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU2", Field: semantic.CompOperStatus, Str: "INACTIVE", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU2", Field: semantic.PSUOutputPower, Float: 45.0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU3", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU3", Field: semantic.CompEmpty, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU4", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU4", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "PSU4", Field: semantic.CompUsedPower, Uint: 30, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Fan1", Field: semantic.CompType, Str: "FAN", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Fan1", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Fan1", Field: semantic.FanSpeedRPM, Uint: 6400, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Fan2", Field: semantic.CompType, Str: "FAN", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Fan2", Field: semantic.CompOperStatus, Str: "INACTIVE", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Fan2", Field: semantic.FanSpeedRPM, Uint: 0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Fan3", Field: semantic.CompType, Str: "FAN", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Fan3", Field: semantic.CompEmpty, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Temp1", Field: semantic.CompType, Str: "SENSOR", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Temp1", Field: semantic.CompTempInstant, Float: 41.5, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Temp1", Field: semantic.CompTempAlarm, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Temp2", Field: semantic.CompType, Str: "SENSOR", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Temp2", Field: semantic.CompTempInstant, Float: 78.0, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "dev-live", Interface: "Temp2", Field: semantic.CompTempAlarm, Bool: true, RecvTS: t0},
		// Alarms: 2 MAJOR + 1 unexpected (-> UNKNOWN) + 1 CRITICAL (deleted at t1 -> omitted)
		{Domain: semantic.DomainAlarms, Device: "dev-live", NeighborKey: "ALM-1", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "dev-live", NeighborKey: "ALM-1", Field: semantic.AlarmText, Str: "Optics Rx low", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "dev-live", NeighborKey: "ALM-2", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "dev-live", NeighborKey: "ALM-3", Field: semantic.AlarmSeverity, Str: "CUSTOM_LEVEL", RecvTS: t0},
		{Domain: semantic.DomainAlarms, Device: "dev-live", NeighborKey: "ALM-4", Field: semantic.AlarmSeverity, Str: "CRITICAL", RecvTS: t0},
	})
	// Ethernet3 sample 2 (at t1) + deletions for LLDP n3, BFD 1003, OSPF 192.0.2.4, Alarm ALM-4
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet3", Field: semantic.RxOctets, Uint: 1500, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet3", Field: semantic.TxOctets, Uint: 1600, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainLLDP, Device: "dev-live", Interface: "Ethernet1", NeighborKey: "n3", Delete: true, RecvTS: t1},
		{Domain: semantic.DomainBFD, Device: "dev-live", Interface: "Ethernet3", NeighborKey: "1003", Delete: true, RecvTS: t1},
		{Domain: semantic.DomainOSPF, Device: "dev-live", Interface: "Ethernet3", NeighborKey: "192.0.2.4", Extra: &semantic.Scope{Area: "0.0.0.0"}, Delete: true, RecvTS: t1},
		{Domain: semantic.DomainAlarms, Device: "dev-live", NeighborKey: "ALM-4", Delete: true, RecvTS: t1},
	})
	// Fresh samples at t2 and t3 for Ethernet1 (full live rates), Ethernet2 (1 sample = initializing), Port-Channel1 (LAG)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.OperStatus, Str: "UP", DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.PortSpeed, Str: "SPEED_1GB", DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.Description, Str: "uplink-1", DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.IfType, Str: "ethernetCsmacd", DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.CarrierTransitions, Uint: 3, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 2000, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.RxPkts, Uint: 10, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.TxPkts, Uint: 20, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.RxErrors, Uint: 1, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.TxErrors, Uint: 2, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.RxDiscards, Uint: 3, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.TxDiscards, Uint: 4, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.AggregateID, Str: "Port-Channel1", DeviceTS: t2, RecvTS: t2},
		// Ethernet2: DOWN, single sample -> RateInitializing (raw counters kept, rates absent)
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet2", Field: semantic.OperStatus, Str: "DOWN", DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet2", Field: semantic.RxOctets, Uint: 700, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet2", Field: semantic.AggregateID, Str: "Port-Channel1", DeviceTS: t2, RecvTS: t2},
		// Port-Channel1: LAG with 2 members (Ethernet1 UP, Ethernet2 DOWN), min_links=2 -> degraded=1
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Port-Channel1", Field: semantic.OperStatus, Str: "UP", DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Port-Channel1", Field: semantic.LagType, Str: "LACP", DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Port-Channel1", Field: semantic.LagMinLinks, Uint: 2, DeviceTS: t2, RecvTS: t2},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 2000, DeviceTS: t3, RecvTS: t3},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.TxOctets, Uint: 4000, DeviceTS: t3, RecvTS: t3},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.RxPkts, Uint: 25, DeviceTS: t3, RecvTS: t3},
		{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.TxPkts, Uint: 45, DeviceTS: t3, RecvTS: t3},
	})

	// dev-stale: facts without BootTime; interface goes stale when stream disconnects.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "dev-stale", Field: semantic.SysHostname, Str: "dev-stale.lab", RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "dev-stale", Interface: "TenGigE0/0/0/0", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "dev-stale", Interface: "TenGigE0/0/0/0", Field: semantic.RxOctets, Uint: 100, DeviceTS: t0, RecvTS: t0},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "dev-stale", Interface: "TenGigE0/0/0/0", Field: semantic.RxOctets, Uint: 200, DeviceTS: t1, RecvTS: t1},
	})
	st.SetStream("dev-stale", semantic.DomainInterface, gnmi.StreamDisconnected, nil, t2)
	st.Tick(t3)

	return st, EngineStats{
		Updates: 99, DecodeErrors: 2, Unmapped: 15, Prefiltered: 11,
		ReconnectsByDevice: map[string]uint64{"dev-live": 1, "dev-stale": 3},
		WebSocketClients:   4,
	}
}

func TestPromGather_goldenEquivalenceAndConcurrency(t *testing.T) {
	t.Run("golden_metric_families_and_content_negotiation", func(t *testing.T) {
		st, stStats := promGoldenFixtureStore()
		reg := prometheus.NewPedanticRegistry()
		reg.MustRegister(NewCollector(st, stats{stStats}))

		const wantGolden = `
# HELP netstatex_device_boot_time_seconds Device last boot time as Unix epoch seconds.
# TYPE netstatex_device_boot_time_seconds gauge
netstatex_device_boot_time_seconds{device="dev-live"} 1.7935344e+09
# HELP netstatex_device_info Live device identity learned from system and chassis telemetry; value is always 1.
# TYPE netstatex_device_info gauge
netstatex_device_info{device="dev-live",hardware_version="12.01",hostname="dev-live.lab",model="DCS-7050",platform="arista-eos",software_version="4.34.5M",vendor="Arista"} 1
netstatex_device_info{device="dev-stale",hardware_version="",hostname="dev-stale.lab",model="",platform="cisco-iosxr",software_version="",vendor=""} 1
# HELP netstatex_devices_connected Devices with at least one live telemetry domain.
# TYPE netstatex_devices_connected gauge
netstatex_devices_connected 1
# HELP netstatex_devices_total Configured devices.
# TYPE netstatex_devices_total gauge
netstatex_devices_total 3
# HELP netstatex_gnmi_reconnects_total gNMI stream disconnections that triggered a reconnect, per device.
# TYPE netstatex_gnmi_reconnects_total counter
netstatex_gnmi_reconnects_total{device="dev-live"} 1
netstatex_gnmi_reconnects_total{device="dev-stale"} 3
# HELP netstatex_stale_devices Devices with at least one stale telemetry domain.
# TYPE netstatex_stale_devices gauge
netstatex_stale_devices 1
# HELP netstatex_telemetry_decode_errors_total Telemetry values that could not be decoded.
# TYPE netstatex_telemetry_decode_errors_total counter
netstatex_telemetry_decode_errors_total 2
# HELP netstatex_telemetry_delay_seconds How late the freshest interface counter sample arrived, against the device's best since its stream connected.
# TYPE netstatex_telemetry_delay_seconds gauge
netstatex_telemetry_delay_seconds{device="dev-live"} 0
netstatex_telemetry_delay_seconds{device="dev-stale"} 0
# HELP netstatex_telemetry_prefiltered_total Telemetry updates on unmodelled paths dropped before decoding; also counted in netstatex_telemetry_unmapped_total.
# TYPE netstatex_telemetry_prefiltered_total counter
netstatex_telemetry_prefiltered_total 11
# HELP netstatex_telemetry_unmapped_total Telemetry updates on paths NetStateX does not model.
# TYPE netstatex_telemetry_unmapped_total counter
netstatex_telemetry_unmapped_total 15
# HELP netstatex_telemetry_updates_total Telemetry notifications received from devices.
# TYPE netstatex_telemetry_updates_total counter
netstatex_telemetry_updates_total 99
# HELP netstatex_websocket_clients Connected WebSocket clients.
# TYPE netstatex_websocket_clients gauge
netstatex_websocket_clients 4
# HELP network_bfd_failure_transitions_total Cumulative BFD session failure transitions.
# TYPE network_bfd_failure_transitions_total counter
network_bfd_failure_transitions_total{device="dev-live",discriminator="1001",interface="Ethernet1"} 2
network_bfd_failure_transitions_total{device="dev-live",discriminator="1002",interface="Ethernet2"} 5
# HELP network_bfd_session_up Whether the BFD peer session is UP (1) or not (0).
# TYPE network_bfd_session_up gauge
network_bfd_session_up{device="dev-live",discriminator="1001",interface="Ethernet1"} 1
network_bfd_session_up{device="dev-live",discriminator="1002",interface="Ethernet2"} 0
# HELP network_bgp_peer_group_prefixes_received BGP prefixes received by a peer-group and AFI/SAFI.
# TYPE network_bgp_peer_group_prefixes_received gauge
network_bgp_peer_group_prefixes_received{afi_safi="IPV4_UNICAST",device="dev-live",network_instance="DEFAULT",peer_group="TRANSIT"} 120
network_bgp_peer_group_prefixes_received{afi_safi="IPV6_UNICAST",device="dev-live",network_instance="VRF1",peer_group="PEERING"} 30
# HELP network_bgp_peer_group_prefixes_sent BGP prefixes advertised by a peer-group and AFI/SAFI.
# TYPE network_bgp_peer_group_prefixes_sent gauge
network_bgp_peer_group_prefixes_sent{afi_safi="IPV4_UNICAST",device="dev-live",network_instance="DEFAULT",peer_group="TRANSIT"} 45
# HELP network_device_alarms_active Number of currently active device alarms by device and severity.
# TYPE network_device_alarms_active gauge
network_device_alarms_active{device="dev-live",severity="MAJOR"} 2
network_device_alarms_active{device="dev-live",severity="UNKNOWN"} 1
# HELP network_device_power_watts Live total device power draw in watts.
# TYPE network_device_power_watts gauge
network_device_power_watts{device="dev-live"} 120.5
# HELP network_fan_healthy Whether the fan is healthy (1) or faulted (0).
# TYPE network_fan_healthy gauge
network_fan_healthy{device="dev-live",fan="Fan1"} 1
network_fan_healthy{device="dev-live",fan="Fan2"} 0
# HELP network_fan_speed_rpm Fan rotational speed in RPM.
# TYPE network_fan_speed_rpm gauge
network_fan_speed_rpm{device="dev-live",fan="Fan1"} 6400
network_fan_speed_rpm{device="dev-live",fan="Fan2"} 0
# HELP network_interface_capacity_bits_per_second Interface capacity in bits per second.
# TYPE network_interface_capacity_bits_per_second gauge
network_interface_capacity_bits_per_second{device="dev-live",interface="Ethernet1"} 1e+09
# HELP network_interface_carrier_transitions_total Link up/down transitions (cumulative device counter).
# TYPE network_interface_carrier_transitions_total counter
network_interface_carrier_transitions_total{device="dev-live",interface="Ethernet1"} 3
# HELP network_interface_info Interface identity as labels; the value is always 1.
# TYPE network_interface_info gauge
network_interface_info{description="uplink-1",device="dev-live",interface="Ethernet1",type="ethernetCsmacd"} 1
network_interface_info{description="",device="dev-live",interface="Ethernet2",type=""} 1
network_interface_info{description="",device="dev-live",interface="Ethernet3",type=""} 1
network_interface_info{description="",device="dev-live",interface="Ethernet4",type=""} 1
network_interface_info{description="",device="dev-live",interface="Port-Channel1",type=""} 1
network_interface_info{description="",device="dev-stale",interface="TenGigE0/0/0/0",type=""} 1
# HELP network_interface_lag_active_members Number of healthy active members in a LAG bundle.
# TYPE network_interface_lag_active_members gauge
network_interface_lag_active_members{device="dev-live",interface="Port-Channel1"} 1
# HELP network_interface_lag_degraded Whether the LAG bundle is degraded (1) or healthy (0).
# TYPE network_interface_lag_degraded gauge
network_interface_lag_degraded{device="dev-live",interface="Port-Channel1"} 1
# HELP network_interface_lag_member_count Configured member count of a LAG bundle.
# TYPE network_interface_lag_member_count gauge
network_interface_lag_member_count{device="dev-live",interface="Port-Channel1"} 2
# HELP network_interface_lag_min_links Configured minimum active links for a LAG bundle.
# TYPE network_interface_lag_min_links gauge
network_interface_lag_min_links{device="dev-live",interface="Port-Channel1"} 2
# HELP network_interface_oper_state Interface operational state (1 = UP, 0 = anything else).
# TYPE network_interface_oper_state gauge
network_interface_oper_state{device="dev-live",interface="Ethernet1"} 1
network_interface_oper_state{device="dev-live",interface="Ethernet2"} 0
network_interface_oper_state{device="dev-live",interface="Ethernet3"} 1
network_interface_oper_state{device="dev-live",interface="Ethernet4"} 0
network_interface_oper_state{device="dev-live",interface="Port-Channel1"} 1
network_interface_oper_state{device="dev-stale",interface="TenGigE0/0/0/0"} 1
# HELP network_interface_rx_bits_per_second Received bits per second.
# TYPE network_interface_rx_bits_per_second gauge
network_interface_rx_bits_per_second{device="dev-live",interface="Ethernet1"} 8000
# HELP network_interface_rx_bytes_total Received octets (cumulative device counter).
# TYPE network_interface_rx_bytes_total counter
network_interface_rx_bytes_total{device="dev-live",interface="Ethernet1"} 2000
network_interface_rx_bytes_total{device="dev-live",interface="Ethernet2"} 700
network_interface_rx_bytes_total{device="dev-live",interface="Ethernet3"} 1500
network_interface_rx_bytes_total{device="dev-stale",interface="TenGigE0/0/0/0"} 200
# HELP network_interface_rx_discards_total Input discards (cumulative device counter).
# TYPE network_interface_rx_discards_total counter
network_interface_rx_discards_total{device="dev-live",interface="Ethernet1"} 3
# HELP network_interface_rx_errors_total Input errors (cumulative device counter).
# TYPE network_interface_rx_errors_total counter
network_interface_rx_errors_total{device="dev-live",interface="Ethernet1"} 1
# HELP network_interface_rx_packets_per_second Received packets per second.
# TYPE network_interface_rx_packets_per_second gauge
network_interface_rx_packets_per_second{device="dev-live",interface="Ethernet1"} 15
# HELP network_interface_rx_packets_total Received packets (cumulative device counter).
# TYPE network_interface_rx_packets_total counter
network_interface_rx_packets_total{device="dev-live",interface="Ethernet1"} 25
# HELP network_interface_rx_utilization_ratio Received traffic as a fraction of interface capacity.
# TYPE network_interface_rx_utilization_ratio gauge
network_interface_rx_utilization_ratio{device="dev-live",interface="Ethernet1"} 8e-06
# HELP network_interface_telemetry_live Whether telemetry for this interface is currently live (1) or not (0).
# TYPE network_interface_telemetry_live gauge
network_interface_telemetry_live{device="dev-live",interface="Ethernet1"} 1
network_interface_telemetry_live{device="dev-live",interface="Ethernet2"} 1
network_interface_telemetry_live{device="dev-live",interface="Ethernet3"} 0
network_interface_telemetry_live{device="dev-live",interface="Ethernet4"} 1
network_interface_telemetry_live{device="dev-live",interface="Port-Channel1"} 1
network_interface_telemetry_live{device="dev-stale",interface="TenGigE0/0/0/0"} 0
# HELP network_interface_tx_bits_per_second Transmitted bits per second.
# TYPE network_interface_tx_bits_per_second gauge
network_interface_tx_bits_per_second{device="dev-live",interface="Ethernet1"} 16000
# HELP network_interface_tx_bytes_total Transmitted octets (cumulative device counter).
# TYPE network_interface_tx_bytes_total counter
network_interface_tx_bytes_total{device="dev-live",interface="Ethernet1"} 4000
network_interface_tx_bytes_total{device="dev-live",interface="Ethernet3"} 1600
# HELP network_interface_tx_discards_total Output discards (cumulative device counter).
# TYPE network_interface_tx_discards_total counter
network_interface_tx_discards_total{device="dev-live",interface="Ethernet1"} 4
# HELP network_interface_tx_errors_total Output errors (cumulative device counter).
# TYPE network_interface_tx_errors_total counter
network_interface_tx_errors_total{device="dev-live",interface="Ethernet1"} 2
# HELP network_interface_tx_packets_per_second Transmitted packets per second.
# TYPE network_interface_tx_packets_per_second gauge
network_interface_tx_packets_per_second{device="dev-live",interface="Ethernet1"} 25
# HELP network_interface_tx_packets_total Transmitted packets (cumulative device counter).
# TYPE network_interface_tx_packets_total counter
network_interface_tx_packets_total{device="dev-live",interface="Ethernet1"} 45
# HELP network_interface_tx_utilization_ratio Transmitted traffic as a fraction of interface capacity.
# TYPE network_interface_tx_utilization_ratio gauge
network_interface_tx_utilization_ratio{device="dev-live",interface="Ethernet1"} 1.6e-05
# HELP network_lldp_neighbor_count Number of LLDP neighbors currently present on a local interface.
# TYPE network_lldp_neighbor_count gauge
network_lldp_neighbor_count{device="dev-live",interface="Ethernet1"} 2
# HELP network_optic_laser_bias_ma Laser bias current per lane, mA.
# TYPE network_optic_laser_bias_ma gauge
network_optic_laser_bias_ma{channel="0",device="dev-live",interface="Ethernet1"} 30
network_optic_laser_bias_ma{channel="1",device="dev-live",interface="Ethernet1"} 31.5
# HELP network_optic_present Whether a transceiver is present in the port (1) or not reported (absent series).
# TYPE network_optic_present gauge
network_optic_present{device="dev-live",interface="Ethernet1"} 1
# HELP network_optic_rx_los Loss of signal on the lane (1) or not (0).
# TYPE network_optic_rx_los gauge
network_optic_rx_los{channel="0",device="dev-live",interface="Ethernet1"} 0
network_optic_rx_los{channel="1",device="dev-live",interface="Ethernet1"} 1
# HELP network_optic_rx_power_dbm Received optical power per lane, dBm.
# TYPE network_optic_rx_power_dbm gauge
network_optic_rx_power_dbm{channel="0",device="dev-live",interface="Ethernet1"} -1.5
network_optic_rx_power_dbm{channel="1",device="dev-live",interface="Ethernet1"} -25
# HELP network_optic_tx_power_dbm Transmitted optical power per lane, dBm.
# TYPE network_optic_tx_power_dbm gauge
network_optic_tx_power_dbm{channel="0",device="dev-live",interface="Ethernet1"} 0.5
network_optic_tx_power_dbm{channel="1",device="dev-live",interface="Ethernet1"} 0.25
# HELP network_ospf_adjacency_up Whether the OSPF adjacency is FULL or TWO_WAY (1) or not (0).
# TYPE network_ospf_adjacency_up gauge
network_ospf_adjacency_up{area="0.0.0.0",device="dev-live",interface="Ethernet1",neighbor_router_id="192.0.2.1"} 1
network_ospf_adjacency_up{area="0.0.0.0",device="dev-live",interface="Ethernet1",neighbor_router_id="192.0.2.2"} 1
network_ospf_adjacency_up{area="0.0.0.0",device="dev-live",interface="Ethernet2",neighbor_router_id="192.0.2.3"} 0
# HELP network_psu_healthy Whether the power supply unit is healthy (1) or faulted (0).
# TYPE network_psu_healthy gauge
network_psu_healthy{device="dev-live",psu="PSU1"} 1
network_psu_healthy{device="dev-live",psu="PSU2"} 0
network_psu_healthy{device="dev-live",psu="PSU4"} 1
# HELP network_psu_power_watts Live power supply unit draw in watts.
# TYPE network_psu_power_watts gauge
network_psu_power_watts{device="dev-live",psu="PSU1"} 120.5
network_psu_power_watts{device="dev-live",psu="PSU2"} 45
network_psu_power_watts{device="dev-live",psu="PSU4"} 30
# HELP network_temperature_alarm Whether the temperature sensor is currently in alarm (1) or normal (0).
# TYPE network_temperature_alarm gauge
network_temperature_alarm{device="dev-live",sensor="Temp1"} 0
network_temperature_alarm{device="dev-live",sensor="Temp2"} 1
# HELP network_temperature_celsius Current hardware temperature reading in degrees Celsius.
# TYPE network_temperature_celsius gauge
network_temperature_celsius{device="dev-live",sensor="Temp1"} 41.5
network_temperature_celsius{device="dev-live",sensor="Temp2"} 78
`
		if err := testutil.GatherAndCompare(reg, strings.NewReader(wantGolden)); err != nil {
			t.Fatalf("golden metric-family mismatch:\n%v", err)
		}

		// Verify gathered MetricFamily slice directly (names sorted, labels sorted, values deterministic across repeated gathers).
		mfs1, err := reg.Gather()
		if err != nil {
			t.Fatalf("first Gather: %v", err)
		}
		mfs2, err := reg.Gather()
		if err != nil {
			t.Fatalf("second Gather: %v", err)
		}
		if len(mfs1) != 54 {
			t.Fatalf("gathered %d metric families, want 54", len(mfs1))
		}
		if got1, got2 := canonicalMetricDump(mfs1), canonicalMetricDump(mfs2); got1 != got2 {
			t.Fatalf("non-deterministic gather output:\n--- run 1 ---\n%s\n--- run 2 ---\n%s", got1, got2)
		}

		// Verify gzip and OpenMetrics content negotiation via promhttp.HandlerFor.
		h := promhttp.HandlerFor(reg, promhttp.HandlerOpts{MaxRequestsInFlight: 1, EnableOpenMetrics: true})

		reqPlain := httptest.NewRequest(http.MethodGet, "/metrics", nil)
		recPlain := httptest.NewRecorder()
		h.ServeHTTP(recPlain, reqPlain)
		if recPlain.Code != http.StatusOK || !strings.Contains(recPlain.Body.String(), `network_interface_oper_state{device="dev-live",interface="Ethernet1"} 1`) {
			t.Fatalf("plain scrape: code=%d body-len=%d", recPlain.Code, recPlain.Body.Len())
		}

		reqGzip := httptest.NewRequest(http.MethodGet, "/metrics", nil)
		reqGzip.Header.Set("Accept-Encoding", "gzip")
		recGzip := httptest.NewRecorder()
		h.ServeHTTP(recGzip, reqGzip)
		if recGzip.Code != http.StatusOK || recGzip.Header().Get("Content-Encoding") != "gzip" {
			t.Fatalf("gzip scrape: code=%d encoding=%q", recGzip.Code, recGzip.Header().Get("Content-Encoding"))
		}
		zr, err := gzip.NewReader(recGzip.Body)
		if err != nil {
			t.Fatalf("gzip reader: %v", err)
		}
		unzipped, err := io.ReadAll(zr)
		_ = zr.Close()
		if err != nil || string(unzipped) != recPlain.Body.String() {
			t.Fatalf("gzip body mismatch: err=%v len=%d want=%d", err, len(unzipped), recPlain.Body.Len())
		}

		reqOM := httptest.NewRequest(http.MethodGet, "/metrics", nil)
		reqOM.Header.Set("Accept", "application/openmetrics-text; version=1.0.0")
		recOM := httptest.NewRecorder()
		h.ServeHTTP(recOM, reqOM)
		if recOM.Code != http.StatusOK || !strings.Contains(recOM.Header().Get("Content-Type"), "application/openmetrics-text") || !strings.HasSuffix(recOM.Body.String(), "# EOF\n") {
			t.Fatalf("openmetrics scrape: code=%d ct=%q hasEOF=%v", recOM.Code, recOM.Header().Get("Content-Type"), strings.HasSuffix(recOM.Body.String(), "# EOF\n"))
		}
	})

	t.Run("concurrent_gather_with_store_mutations", func(t *testing.T) {
		st, stStats := promGoldenFixtureStore()
		reg := prometheus.NewPedanticRegistry()
		reg.MustRegister(NewCollector(st, stats{stStats}))

		var wg sync.WaitGroup
		errCh := make(chan error, 8)
		stop := make(chan struct{})

		wg.Add(1)
		go func() {
			defer wg.Done()
			ts := t0.Add(10 * time.Second)
			for i := 0; i < 60; i++ {
				ts = ts.Add(time.Second)
				st.Apply([]semantic.Observation{
					{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.RxOctets, Uint: uint64(3000 + i*100), DeviceTS: ts, RecvTS: ts},
					{Domain: semantic.DomainInterface, Device: "dev-live", Interface: "Ethernet1", Field: semantic.TxOctets, Uint: uint64(5000 + i*100), DeviceTS: ts, RecvTS: ts},
				})
				st.Tick(ts)
			}
			close(stop)
		}()

		for range 3 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for {
					select {
					case <-stop:
						return
					default:
						mfs, err := reg.Gather()
						if err != nil {
							select {
							case errCh <- err:
							default:
							}
							return
						}
						if len(mfs) == 0 {
							select {
							case errCh <- fmt.Errorf("empty gather during concurrent mutation"):
							default:
							}
							return
						}
					}
				}
			}()
		}
		wg.Wait()
		select {
		case err := <-errCh:
			t.Fatalf("concurrent gather error: %v", err)
		default:
		}
	})

	t.Run("overlapping_scrape_returns_503", func(t *testing.T) {
		st, stStats := promGoldenFixtureStore()
		entered := make(chan struct{}, 2)
		release := make(chan struct{})
		reg := prometheus.NewRegistry()
		reg.MustRegister(
			NewCollector(st, stats{stStats}),
			&gatedCollector{
				desc:    prometheus.NewDesc("test_gate_metric", "gate", nil, nil),
				entered: entered,
				release: release,
			},
		)
		h := promhttp.HandlerFor(reg, promhttp.HandlerOpts{MaxRequestsInFlight: 1})
		scrape := func() int {
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
			return rec.Code
		}
		first, second := make(chan int, 1), make(chan int, 1)
		go func() { first <- scrape() }()
		<-entered
		go func() { second <- scrape() }()
		select {
		case code := <-second:
			if code != http.StatusServiceUnavailable {
				close(release)
				t.Fatalf("overlapping scrape status = %d, want 503", code)
			}
		case <-time.After(2 * time.Second):
			close(release)
			t.Fatal("overlapping scrape was not rejected with 503")
		}
		close(release)
		if code := <-first; code != http.StatusOK {
			t.Fatalf("first scrape status = %d, want 200", code)
		}
		if code := scrape(); code != http.StatusOK {
			t.Fatalf("follow-up scrape status = %d, want 200", code)
		}
	})

	t.Run("stalled_client_releases_slot_at_write_deadline", func(t *testing.T) {
		st, stStats := promGoldenFixtureStore()
		entered := make(chan struct{}, 1)
		reg := prometheus.NewRegistry()
		reg.MustRegister(
			NewCollector(st, stats{stStats}),
			&largeBodyCollector{
				desc:    prometheus.NewDesc("test_bulk_metric", "bulk", []string{"pad"}, nil),
				entered: entered,
			},
		)
		promH := promhttp.HandlerFor(reg, promhttp.HandlerOpts{MaxRequestsInFlight: 1})
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(time.Second))
			promH.ServeHTTP(w, r)
		}))
		defer srv.Close()

		conn, err := net.Dial("tcp", srv.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = conn.Close() }()
		_ = conn.(*net.TCPConn).SetReadBuffer(4096)
		if _, err := conn.Write([]byte("GET /metrics HTTP/1.1\r\nHost: x\r\n\r\n")); err != nil {
			t.Fatal(err)
		}
		<-entered

		scrape := func() int {
			resp, err := http.Get(srv.URL + "/metrics")
			if err != nil {
				return 0
			}
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
			return resp.StatusCode
		}
		if code := scrape(); code != http.StatusServiceUnavailable {
			t.Fatalf("scrape while client stalled: status = %d, want 503", code)
		}
		deadline := time.Now().Add(10 * time.Second)
		for scrape() != http.StatusOK {
			if time.Now().After(deadline) {
				t.Fatal("stalled scrape slot was not released after write deadline")
			}
			time.Sleep(50 * time.Millisecond)
		}
	})
}

type gatedCollector struct {
	desc    *prometheus.Desc
	entered chan struct{}
	release chan struct{}
}

func (c *gatedCollector) Describe(ch chan<- *prometheus.Desc) { ch <- c.desc }
func (c *gatedCollector) Collect(ch chan<- prometheus.Metric) {
	select {
	case c.entered <- struct{}{}:
	default:
	}
	<-c.release
	ch <- prometheus.MustNewConstMetric(c.desc, prometheus.GaugeValue, 1)
}

type largeBodyCollector struct {
	desc    *prometheus.Desc
	entered chan struct{}
}

func (c *largeBodyCollector) Describe(ch chan<- *prometheus.Desc) { ch <- c.desc }
func (c *largeBodyCollector) Collect(ch chan<- prometheus.Metric) {
	select {
	case c.entered <- struct{}{}:
	default:
	}
	pad := strings.Repeat("x", 4096)
	for i := range 4000 {
		ch <- prometheus.MustNewConstMetric(c.desc, prometheus.GaugeValue, 1, strconv.Itoa(i)+pad)
	}
}

// canonicalMetricDump formats gathered MetricFamily slices via generic type
// inference so prom_test.go compares exact names, HELP, TYPE, labels, and values
// without adding a direct dependency on prometheus/client_model to go.mod.
func canonicalMetricDump[MF interface {
	GetName() string
	GetHelp() string
	String() string
}](mfs []MF) string {
	var b strings.Builder
	for _, mf := range mfs {
		b.WriteString(mf.GetName())
		b.WriteByte('|')
		b.WriteString(mf.GetHelp())
		b.WriteByte('|')
		b.WriteString(mf.String())
		b.WriteByte('\n')
	}
	return b.String()
}

func TestProm_interfaceExtendedCountersAndRates(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
	st.AddDevice(state.Device{Name: "eos1", Platform: "arista-eos", Address: "192.0.2.1:6030", Domains: []semantic.Domain{semantic.DomainInterface}})
	st.SetStream("eos1", semantic.DomainInterface, gnmi.StreamConnected, nil, t0)

	obs := func(iface string, f semantic.Field, u uint64, sec int) semantic.Observation {
		ts := t0.Add(time.Duration(sec) * time.Second)
		return semantic.Observation{Domain: semantic.DomainInterface, Device: "eos1", Interface: iface, Field: f, Uint: u, DeviceTS: ts, RecvTS: ts}
	}

	// First sample on Ethernet1 (raw counters present, rates nil); Ethernet2 is counterless.
	st.Apply([]semantic.Observation{
		obs("Ethernet1", semantic.RxFCSErrors, 10, 0),
		obs("Ethernet1", semantic.RxUnicastPkts, 100, 0),
		obs("Ethernet1", semantic.TxUnicastPkts, 200, 0),
		obs("Ethernet1", semantic.RxMulticastPkts, 300, 0),
		obs("Ethernet1", semantic.TxMulticastPkts, 400, 0),
		obs("Ethernet1", semantic.RxBroadcastPkts, 500, 0),
		obs("Ethernet1", semantic.TxBroadcastPkts, 600, 0),
		obs("Ethernet1", semantic.RxPausePkts, 700, 0),
		obs("Ethernet1", semantic.TxPausePkts, 800, 0),
		{Domain: semantic.DomainInterface, Device: "eos1", Interface: "Ethernet2", Field: semantic.OperStatus, Str: "DOWN", DeviceTS: t0, RecvTS: t0},
	})

	extendedTotalNames := []string{
		"network_interface_rx_fcs_errors_total",
		"network_interface_rx_unicast_packets_total",
		"network_interface_tx_unicast_packets_total",
		"network_interface_rx_multicast_packets_total",
		"network_interface_tx_multicast_packets_total",
		"network_interface_rx_broadcast_packets_total",
		"network_interface_tx_broadcast_packets_total",
		"network_interface_rx_pause_packets_total",
		"network_interface_tx_pause_packets_total",
	}
	extendedRateNames := []string{
		"network_interface_rx_fcs_errors_per_second",
		"network_interface_rx_unicast_packets_per_second",
		"network_interface_tx_unicast_packets_per_second",
		"network_interface_rx_multicast_packets_per_second",
		"network_interface_tx_multicast_packets_per_second",
		"network_interface_rx_broadcast_packets_per_second",
		"network_interface_tx_broadcast_packets_per_second",
		"network_interface_rx_pause_packets_per_second",
		"network_interface_tx_pause_packets_per_second",
	}

	c := NewCollector(st, stats{})
	for _, name := range extendedTotalNames {
		if got := testutil.CollectAndCount(c, name); got != 1 {
			t.Errorf("initializing %s: got %d series, want 1 (Ethernet1 only)", name, got)
		}
	}
	for _, name := range extendedRateNames {
		if got := testutil.CollectAndCount(c, name); got != 0 {
			t.Errorf("initializing %s: got %d series, want 0", name, got)
		}
	}

	// Second sample at +2s populates all 18 series for Ethernet1.
	st.Apply([]semantic.Observation{
		obs("Ethernet1", semantic.RxFCSErrors, 12, 2),
		obs("Ethernet1", semantic.RxUnicastPkts, 120, 2),
		obs("Ethernet1", semantic.TxUnicastPkts, 240, 2),
		obs("Ethernet1", semantic.RxMulticastPkts, 360, 2),
		obs("Ethernet1", semantic.TxMulticastPkts, 480, 2),
		obs("Ethernet1", semantic.RxBroadcastPkts, 600, 2),
		obs("Ethernet1", semantic.TxBroadcastPkts, 720, 2),
		obs("Ethernet1", semantic.RxPausePkts, 840, 2),
		obs("Ethernet1", semantic.TxPausePkts, 960, 2),
	})

	wantAll := `
# HELP network_interface_rx_fcs_errors_total Received FCS errors (cumulative device counter).
# TYPE network_interface_rx_fcs_errors_total counter
network_interface_rx_fcs_errors_total{device="eos1",interface="Ethernet1"} 12
# HELP network_interface_rx_fcs_errors_per_second Received FCS errors per second.
# TYPE network_interface_rx_fcs_errors_per_second gauge
network_interface_rx_fcs_errors_per_second{device="eos1",interface="Ethernet1"} 1
# HELP network_interface_rx_unicast_packets_total Received unicast packets (cumulative device counter).
# TYPE network_interface_rx_unicast_packets_total counter
network_interface_rx_unicast_packets_total{device="eos1",interface="Ethernet1"} 120
# HELP network_interface_rx_unicast_packets_per_second Received unicast packets per second.
# TYPE network_interface_rx_unicast_packets_per_second gauge
network_interface_rx_unicast_packets_per_second{device="eos1",interface="Ethernet1"} 10
# HELP network_interface_tx_unicast_packets_total Transmitted unicast packets (cumulative device counter).
# TYPE network_interface_tx_unicast_packets_total counter
network_interface_tx_unicast_packets_total{device="eos1",interface="Ethernet1"} 240
# HELP network_interface_tx_unicast_packets_per_second Transmitted unicast packets per second.
# TYPE network_interface_tx_unicast_packets_per_second gauge
network_interface_tx_unicast_packets_per_second{device="eos1",interface="Ethernet1"} 20
# HELP network_interface_rx_multicast_packets_total Received multicast packets (cumulative device counter).
# TYPE network_interface_rx_multicast_packets_total counter
network_interface_rx_multicast_packets_total{device="eos1",interface="Ethernet1"} 360
# HELP network_interface_rx_multicast_packets_per_second Received multicast packets per second.
# TYPE network_interface_rx_multicast_packets_per_second gauge
network_interface_rx_multicast_packets_per_second{device="eos1",interface="Ethernet1"} 30
# HELP network_interface_tx_multicast_packets_total Transmitted multicast packets (cumulative device counter).
# TYPE network_interface_tx_multicast_packets_total counter
network_interface_tx_multicast_packets_total{device="eos1",interface="Ethernet1"} 480
# HELP network_interface_tx_multicast_packets_per_second Transmitted multicast packets per second.
# TYPE network_interface_tx_multicast_packets_per_second gauge
network_interface_tx_multicast_packets_per_second{device="eos1",interface="Ethernet1"} 40
# HELP network_interface_rx_broadcast_packets_total Received broadcast packets (cumulative device counter).
# TYPE network_interface_rx_broadcast_packets_total counter
network_interface_rx_broadcast_packets_total{device="eos1",interface="Ethernet1"} 600
# HELP network_interface_rx_broadcast_packets_per_second Received broadcast packets per second.
# TYPE network_interface_rx_broadcast_packets_per_second gauge
network_interface_rx_broadcast_packets_per_second{device="eos1",interface="Ethernet1"} 50
# HELP network_interface_tx_broadcast_packets_total Transmitted broadcast packets (cumulative device counter).
# TYPE network_interface_tx_broadcast_packets_total counter
network_interface_tx_broadcast_packets_total{device="eos1",interface="Ethernet1"} 720
# HELP network_interface_tx_broadcast_packets_per_second Transmitted broadcast packets per second.
# TYPE network_interface_tx_broadcast_packets_per_second gauge
network_interface_tx_broadcast_packets_per_second{device="eos1",interface="Ethernet1"} 60
# HELP network_interface_rx_pause_packets_total Received pause frames (cumulative device counter).
# TYPE network_interface_rx_pause_packets_total counter
network_interface_rx_pause_packets_total{device="eos1",interface="Ethernet1"} 840
# HELP network_interface_rx_pause_packets_per_second Received pause frames per second.
# TYPE network_interface_rx_pause_packets_per_second gauge
network_interface_rx_pause_packets_per_second{device="eos1",interface="Ethernet1"} 70
# HELP network_interface_tx_pause_packets_total Transmitted pause frames (cumulative device counter).
# TYPE network_interface_tx_pause_packets_total counter
network_interface_tx_pause_packets_total{device="eos1",interface="Ethernet1"} 960
# HELP network_interface_tx_pause_packets_per_second Transmitted pause frames per second.
# TYPE network_interface_tx_pause_packets_per_second gauge
network_interface_tx_pause_packets_per_second{device="eos1",interface="Ethernet1"} 80
`
	allNames := append(append([]string(nil), extendedTotalNames...), extendedRateNames...)
	if err := testutil.CollectAndCompare(c, strings.NewReader(wantAll), allNames...); err != nil {
		t.Fatalf("CollectAndCompare extended metrics:\n%v", err)
	}

	// Disconnect / staleness drops all 9 extended rate series while keeping the 9 raw counter series.
	st.SetStream("eos1", semantic.DomainInterface, gnmi.StreamDisconnected, nil, t0.Add(time.Minute))
	for _, name := range extendedTotalNames {
		if got := testutil.CollectAndCount(c, name); got != 1 {
			t.Errorf("stale %s: got %d series, want 1", name, got)
		}
	}
	for _, name := range extendedRateNames {
		if got := testutil.CollectAndCount(c, name); got != 0 {
			t.Errorf("stale %s: got %d series, want 0", name, got)
		}
	}
}

func TestProm_deviceClockSkewAndLastConfigMetrics(t *testing.T) {
	st, _ := factsFixtureStore()
	c := NewCollector(st, stats{})

	// Unknown values produce no series.
	for _, name := range []string{"netstatex_device_last_config_timestamp_seconds", "netstatex_device_clock_skew_seconds"} {
		if got := testutil.CollectAndCount(c, name); got != 0 {
			t.Fatalf("unpopulated %s = %d series, want 0", name, got)
		}
	}

	lastCfg := time.Date(2026, 11, 1, 13, 0, 0, 0, time.UTC)
	recvTS := time.Date(2026, 12, 6, 11, 26, 2, 403_000_000, time.UTC)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysLastConfigTimestamp, Uint: uint64(lastCfg.UnixNano()), RecvTS: recvTS},
		{Domain: semantic.DomainSystem, Device: "eos1", Field: semantic.SysCurrentDatetime, Str: "2026-12-06T13:26:03.903+02:00", RecvTS: recvTS},
	})

	want := `
# HELP netstatex_device_clock_skew_seconds Device clock minus collector receive time in seconds.
# TYPE netstatex_device_clock_skew_seconds gauge
netstatex_device_clock_skew_seconds{device="eos1"} 1.5
# HELP netstatex_device_last_config_timestamp_seconds Device last configuration change time as Unix epoch seconds.
# TYPE netstatex_device_last_config_timestamp_seconds gauge
netstatex_device_last_config_timestamp_seconds{device="eos1"} 1.793538e+09
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), "netstatex_device_last_config_timestamp_seconds", "netstatex_device_clock_skew_seconds"); err != nil {
		t.Fatal(err)
	}
}

func TestProm_hardwarePSUCurrentMemoryAndHAMetrics(t *testing.T) {
	st, _ := hardwareFixtureStore()
	c := NewCollector(st, stats{})

	// Absent PSU currents and module HA/memory fields must emit 0 series.
	for _, name := range []string{
		"network_psu_input_current_amps",
		"network_psu_output_current_amps",
		"network_hardware_switchover_ready",
		"network_hardware_equipment_mismatch",
		"network_hardware_last_switchover_timestamp_seconds",
		"network_hardware_last_reboot_timestamp_seconds",
		"network_component_memory_available_bytes",
		"network_component_memory_utilized_bytes",
	} {
		if got := testutil.CollectAndCount(c, name); got != 0 {
			t.Fatalf("unpopulated %s = %d series, want 0", name, got)
		}
	}

	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.PSUInputCurrent, Float: 0.27, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "PowerSupply1", Field: semantic.PSUOutputCurrent, Float: 4.25, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "RE0", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "RE0", Field: semantic.CompSwitchoverReady, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "RE0", Field: semantic.CompEquipMismatch, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "RE0", Field: semantic.CompLastSwitchoverTime, Uint: 1700000500, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "RE0", Field: semantic.CompLastRebootTime, Uint: 1700000000, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "RE0", Field: semantic.CompMemoryAvailable, Uint: 68719476736, RecvTS: t0},
		{Domain: semantic.DomainHardware, Device: "eos1", Interface: "RE0", Field: semantic.CompMemoryUtilized, Uint: 12194168832, RecvTS: t0},
	})

	want := `
# HELP network_component_memory_available_bytes Available component memory in bytes.
# TYPE network_component_memory_available_bytes gauge
network_component_memory_available_bytes{component="RE0",device="eos1"} 6.8719476736e+10
# HELP network_component_memory_utilized_bytes Utilized component memory in bytes.
# TYPE network_component_memory_utilized_bytes gauge
network_component_memory_utilized_bytes{component="RE0",device="eos1"} 1.2194168832e+10
# HELP network_hardware_equipment_mismatch Whether the hardware component has an equipment mismatch (1) or not (0).
# TYPE network_hardware_equipment_mismatch gauge
network_hardware_equipment_mismatch{component="RE0",device="eos1"} 0
# HELP network_hardware_last_reboot_timestamp_seconds Component last reboot time as Unix epoch seconds.
# TYPE network_hardware_last_reboot_timestamp_seconds gauge
network_hardware_last_reboot_timestamp_seconds{component="RE0",device="eos1"} 1.7e+09
# HELP network_hardware_last_switchover_timestamp_seconds Component last redundancy switchover time as Unix epoch seconds.
# TYPE network_hardware_last_switchover_timestamp_seconds gauge
network_hardware_last_switchover_timestamp_seconds{component="RE0",device="eos1"} 1.7000005e+09
# HELP network_hardware_switchover_ready Whether the hardware component is ready for redundancy switchover (1) or not (0).
# TYPE network_hardware_switchover_ready gauge
network_hardware_switchover_ready{component="RE0",device="eos1"} 1
# HELP network_psu_input_current_amps Power supply unit input current in amperes.
# TYPE network_psu_input_current_amps gauge
network_psu_input_current_amps{device="eos1",psu="PowerSupply1"} 0.27
# HELP network_psu_output_current_amps Power supply unit output current in amperes.
# TYPE network_psu_output_current_amps gauge
network_psu_output_current_amps{device="eos1",psu="PowerSupply1"} 4.25
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want),
		"network_psu_input_current_amps",
		"network_psu_output_current_amps",
		"network_hardware_switchover_ready",
		"network_hardware_equipment_mismatch",
		"network_hardware_last_switchover_timestamp_seconds",
		"network_hardware_last_reboot_timestamp_seconds",
		"network_component_memory_available_bytes",
		"network_component_memory_utilized_bytes",
	); err != nil {
		t.Fatal(err)
	}
}

func TestProm_opticsDOMVoltageFECAndLaneAlarms(t *testing.T) {
	// Unknown/nil optic fields on fixtureStore() must emit 0 series.
	fc := NewCollector(fixtureStore(), stats{})
	for _, name := range []string{
		"network_optic_temperature_celsius",
		"network_optic_supply_voltage_volts",
		"network_optic_fec_corrected_bits_total",
		"network_optic_fec_uncorrectable_blocks_total",
		"network_optic_rx_cdr_lol",
		"network_optic_rx_low_alarm",
		"network_optic_rx_low_warn",
		"network_optic_rx_high_alarm",
		"network_optic_rx_high_warn",
		"network_optic_tx_low_alarm",
		"network_optic_tx_low_warn",
		"network_optic_tx_high_alarm",
		"network_optic_tx_high_warn",
	} {
		if got := testutil.CollectAndCount(fc, name); got != 0 {
			t.Fatalf("unpopulated %s = %d series, want 0", name, got)
		}
	}

	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	st.AddDevice(state.Device{Name: "ptx1", Platform: "juniper-junos-evo", Address: "192.0.2.10:32767",
		Domains: []semantic.Domain{semantic.DomainOptics}})
	st.Apply([]semantic.Observation{
		// et-0/0/0: full DOM temp, voltage, FEC, TxFault, RxCDRLOL, and all 8 lane alarm/warn flags.
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticTemperatureC, Extra: &semantic.Scope{ByInterface: true, Channel: -1}, Float: 31.5, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticSupplyVoltage, Float: 3.28, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticFECCorrectedBits, Uint: 420, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticFECUncorrectableBlocks, Uint: 3, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticRxCDRLOL, Extra: &semantic.Scope{Channel: 0}, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticTxFault, Extra: &semantic.Scope{Channel: 0}, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticRxLowAlarm, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticRxLowWarn, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticRxHighAlarm, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticRxHighWarn, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticTxLowAlarm, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Bool: false, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticTxLowWarn, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticTxHighAlarm, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Bool: true, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/0", Field: semantic.OpticTxHighWarn, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Bool: false, RecvTS: t0},
		// et-0/0/1: present optic with no temp/voltage/FEC/lane flags (nil must produce no series).
		{Domain: semantic.DomainOptics, Device: "ptx1", Interface: "et-0/0/1", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: t0},
	})

	reg := prometheus.NewPedanticRegistry()
	c := NewCollector(st, stats{})
	if err := reg.Register(c); err != nil {
		t.Fatalf("PedanticRegistry.Register: %v", err)
	}
	if _, err := reg.Gather(); err != nil {
		t.Fatalf("PedanticRegistry.Gather: %v", err)
	}

	want := `
# HELP network_optic_fec_corrected_bits_total Cumulative transceiver FEC corrected bits.
# TYPE network_optic_fec_corrected_bits_total counter
network_optic_fec_corrected_bits_total{device="ptx1",interface="et-0/0/0"} 420
# HELP network_optic_fec_uncorrectable_blocks_total Cumulative transceiver FEC uncorrectable blocks.
# TYPE network_optic_fec_uncorrectable_blocks_total counter
network_optic_fec_uncorrectable_blocks_total{device="ptx1",interface="et-0/0/0"} 3
# HELP network_optic_rx_cdr_lol Receiver CDR loss of lock on the lane (1) or not (0).
# TYPE network_optic_rx_cdr_lol gauge
network_optic_rx_cdr_lol{channel="0",device="ptx1",interface="et-0/0/0"} 1
# HELP network_optic_rx_high_alarm Received optical power high alarm on the lane (1) or not (0).
# TYPE network_optic_rx_high_alarm gauge
network_optic_rx_high_alarm{channel="0",device="ptx1",interface="et-0/0/0"} 0
# HELP network_optic_rx_high_warn Received optical power high warning on the lane (1) or not (0).
# TYPE network_optic_rx_high_warn gauge
network_optic_rx_high_warn{channel="0",device="ptx1",interface="et-0/0/0"} 1
# HELP network_optic_rx_low_alarm Received optical power low alarm on the lane (1) or not (0).
# TYPE network_optic_rx_low_alarm gauge
network_optic_rx_low_alarm{channel="0",device="ptx1",interface="et-0/0/0"} 1
# HELP network_optic_rx_low_warn Received optical power low warning on the lane (1) or not (0).
# TYPE network_optic_rx_low_warn gauge
network_optic_rx_low_warn{channel="0",device="ptx1",interface="et-0/0/0"} 0
# HELP network_optic_supply_voltage_volts Transceiver DOM supply voltage in volts.
# TYPE network_optic_supply_voltage_volts gauge
network_optic_supply_voltage_volts{device="ptx1",interface="et-0/0/0"} 3.28
# HELP network_optic_temperature_celsius Transceiver DOM module temperature in degrees Celsius.
# TYPE network_optic_temperature_celsius gauge
network_optic_temperature_celsius{device="ptx1",interface="et-0/0/0"} 31.5
# HELP network_optic_tx_fault Transmitter fault on the lane (1) or not (0).
# TYPE network_optic_tx_fault gauge
network_optic_tx_fault{channel="0",device="ptx1",interface="et-0/0/0"} 0
# HELP network_optic_tx_high_alarm Transmitted optical power high alarm on the lane (1) or not (0).
# TYPE network_optic_tx_high_alarm gauge
network_optic_tx_high_alarm{channel="0",device="ptx1",interface="et-0/0/0"} 1
# HELP network_optic_tx_high_warn Transmitted optical power high warning on the lane (1) or not (0).
# TYPE network_optic_tx_high_warn gauge
network_optic_tx_high_warn{channel="0",device="ptx1",interface="et-0/0/0"} 0
# HELP network_optic_tx_low_alarm Transmitted optical power low alarm on the lane (1) or not (0).
# TYPE network_optic_tx_low_alarm gauge
network_optic_tx_low_alarm{channel="0",device="ptx1",interface="et-0/0/0"} 0
# HELP network_optic_tx_low_warn Transmitted optical power low warning on the lane (1) or not (0).
# TYPE network_optic_tx_low_warn gauge
network_optic_tx_low_warn{channel="0",device="ptx1",interface="et-0/0/0"} 1
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want),
		"network_optic_temperature_celsius",
		"network_optic_supply_voltage_volts",
		"network_optic_fec_corrected_bits_total",
		"network_optic_fec_uncorrectable_blocks_total",
		"network_optic_rx_cdr_lol",
		"network_optic_tx_fault",
		"network_optic_rx_low_alarm",
		"network_optic_rx_low_warn",
		"network_optic_rx_high_alarm",
		"network_optic_rx_high_warn",
		"network_optic_tx_low_alarm",
		"network_optic_tx_low_warn",
		"network_optic_tx_high_alarm",
		"network_optic_tx_high_warn",
	); err != nil {
		t.Fatal(err)
	}
}

func TestProm_isisAdjacencyUp(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{
		Name: "p1", Platform: "juniper-junos-evo", Address: "192.0.2.10:32767",
		Domains: []semantic.Domain{semantic.DomainISIS},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainISIS, Device: "p1", Interface: "et-0/0/1", NeighborKey: "0000.0000.0001", Extra: &semantic.Scope{Level: 2}, Field: semantic.ISISAdjState, Str: "UP", RecvTS: t0},
		{Domain: semantic.DomainISIS, Device: "p1", Interface: "et-0/0/2", NeighborKey: "0000.0000.0002", Extra: &semantic.Scope{Level: 1}, Field: semantic.ISISAdjState, Str: "INIT", RecvTS: t0},
		{Domain: semantic.DomainISIS, Device: "p1", Interface: "et-0/0/3", NeighborKey: "0000.0000.0003", Extra: &semantic.Scope{Level: 2}, Field: semantic.ISISAdjState, Str: "DOWN", RecvTS: t0},
		{Domain: semantic.DomainISIS, Device: "p1", Interface: "et-0/0/4", NeighborKey: "0000.0000.0004", Extra: &semantic.Scope{Level: 2}, Field: semantic.ISISAdjState, Str: "UP", RecvTS: t0},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainISIS, Device: "p1", Interface: "et-0/0/4", NeighborKey: "0000.0000.0004", Extra: &semantic.Scope{Level: 2}, Delete: true, RecvTS: t0.Add(time.Second)},
	})

	reg := prometheus.NewPedanticRegistry()
	c := NewCollector(st, stats{})
	if err := reg.Register(c); err != nil {
		t.Fatalf("PedanticRegistry.Register: %v", err)
	}
	if _, err := reg.Gather(); err != nil {
		t.Fatalf("PedanticRegistry.Gather: %v", err)
	}

	want := `
# HELP network_isis_adjacency_up Whether the IS-IS adjacency is UP (1) or not (0).
# TYPE network_isis_adjacency_up gauge
network_isis_adjacency_up{device="p1",interface="et-0/0/1",level="2",system_id="0000.0000.0001"} 1
network_isis_adjacency_up{device="p1",interface="et-0/0/2",level="1",system_id="0000.0000.0002"} 0
network_isis_adjacency_up{device="p1",interface="et-0/0/3",level="2",system_id="0000.0000.0003"} 0
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), "network_isis_adjacency_up"); err != nil {
		t.Fatal(err)
	}
}

func TestProm_bgpNeighborAndPeerGroupComplete(t *testing.T) {
	// Unpopulated optional fields must produce 0 series.
	stEmpty := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	stEmpty.AddDevice(state.Device{Name: "r0", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainBGP}})
	stEmpty.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "r0", NeighborKey: "192.0.2.9", Field: semantic.BGPPrefixesReceived, Uint: 7, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", AFI: "IPV4_UNICAST"}},
		{Domain: semantic.DomainBGP, Device: "r0", Field: semantic.BGPGroupPrefixesReceived, Uint: 7, RecvTS: t0, Extra: &semantic.Scope{NetworkInstance: "DEFAULT", PeerGroup: "EMPTY", AFI: "IPV4_UNICAST"}},
	})
	cEmpty := NewCollector(stEmpty, stats{})
	for _, name := range []string{
		"network_bgp_neighbor_state",
		"network_bgp_neighbor_transitions_total",
		"network_bgp_neighbor_prefixes_accepted",
		"network_bgp_neighbor_prefixes_installed",
		"network_bgp_neighbor_prefixes_sent",
		"network_bgp_neighbor_notifications_received_total",
		"network_bgp_neighbor_notifications_sent_total",
		"network_bgp_neighbor_queue_input",
		"network_bgp_neighbor_queue_output",
		"network_bgp_peer_group_prefixes_accepted",
		"network_bgp_peer_group_prefixes_installed",
	} {
		if got := testutil.CollectAndCount(cEmpty, name); got != 0 {
			t.Fatalf("unpopulated %s = %d series, want 0", name, got)
		}
	}

	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{
		Name: "r1", Platform: "arista-eos", Address: "192.0.2.1:6030",
		Domains: []semantic.Domain{semantic.DomainBGP},
	})
	inet := &semantic.Scope{NetworkInstance: "INET"}
	inetV4 := &semantic.Scope{NetworkInstance: "INET", AFI: "IPV4_UNICAST"}
	vrf1 := &semantic.Scope{NetworkInstance: "VRF1"}
	vrf1V6 := &semantic.Scope{NetworkInstance: "VRF1", AFI: "IPV6_UNICAST"}
	vrf1V4 := &semantic.Scope{NetworkInstance: "VRF1", AFI: "IPV4_UNICAST"}
	pgV4 := &semantic.Scope{NetworkInstance: "INET", PeerGroup: "TRANSIT", AFI: "IPV4_UNICAST"}
	st.Apply([]semantic.Observation{
		// Neighbor 1: ESTABLISHED with full counters, queues, and prefixes
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPeerAS, Uint: 65001, RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPeerGroup, Str: "TRANSIT", RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPEstablishedTransitions, Uint: 3, RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPNotificationsReceived, Uint: 1, RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPNotificationsSent, Uint: 2, RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPQueueInput, Uint: 4, RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPQueueOutput, Uint: 5, RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesReceived, Uint: 1000, RecvTS: t0, Extra: inetV4},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesAccepted, Uint: 950, RecvTS: t0, Extra: inetV4},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesInstalled, Uint: 900, RecvTS: t0, Extra: inetV4},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.1", Field: semantic.BGPPrefixesSent, Uint: 50, RecvTS: t0, Extra: inetV4},
		// Neighbor 2: ACTIVE with nil PeerAS and empty PeerGroup
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.2", Field: semantic.BGPSessionState, Str: "ACTIVE", RecvTS: t0, Extra: vrf1},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.2", Field: semantic.BGPPrefixesReceived, Uint: 200, RecvTS: t0, Extra: vrf1V6},
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.2", Field: semantic.BGPPrefixesSent, Uint: 10, RecvTS: t0, Extra: vrf1V6},
		// Neighbor 3: no SessionState yet -> network_bgp_neighbor_state omitted, prefixes emitted
		{Domain: semantic.DomainBGP, Device: "r1", NeighborKey: "192.0.2.3", Field: semantic.BGPPrefixesReceived, Uint: 7, RecvTS: t0, Extra: vrf1V4},
		// Peer-group: all four prefix metrics
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesReceived, Uint: 1000, RecvTS: t0, Extra: pgV4},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesAccepted, Uint: 950, RecvTS: t0, Extra: pgV4},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesInstalled, Uint: 900, RecvTS: t0, Extra: pgV4},
		{Domain: semantic.DomainBGP, Device: "r1", Field: semantic.BGPGroupPrefixesSent, Uint: 50, RecvTS: t0, Extra: pgV4},
	})

	reg := prometheus.NewPedanticRegistry()
	c := NewCollector(st, stats{})
	if err := reg.Register(c); err != nil {
		t.Fatalf("PedanticRegistry.Register: %v", err)
	}
	if _, err := reg.Gather(); err != nil {
		t.Fatalf("PedanticRegistry.Gather: %v", err)
	}

	want := `
# HELP network_bgp_neighbor_notifications_received_total Cumulative BGP NOTIFICATION messages received from a neighbor.
# TYPE network_bgp_neighbor_notifications_received_total counter
network_bgp_neighbor_notifications_received_total{device="r1",neighbor="192.0.2.1",network_instance="INET",peer_as="65001",peer_group="TRANSIT"} 1
# HELP network_bgp_neighbor_notifications_sent_total Cumulative BGP NOTIFICATION messages sent to a neighbor.
# TYPE network_bgp_neighbor_notifications_sent_total counter
network_bgp_neighbor_notifications_sent_total{device="r1",neighbor="192.0.2.1",network_instance="INET",peer_as="65001",peer_group="TRANSIT"} 2
# HELP network_bgp_neighbor_prefixes_accepted BGP prefixes accepted from a neighbor and AFI/SAFI.
# TYPE network_bgp_neighbor_prefixes_accepted gauge
network_bgp_neighbor_prefixes_accepted{afi_safi="IPV4_UNICAST",device="r1",neighbor="192.0.2.1",network_instance="INET"} 950
# HELP network_bgp_neighbor_prefixes_installed BGP prefixes installed from a neighbor and AFI/SAFI.
# TYPE network_bgp_neighbor_prefixes_installed gauge
network_bgp_neighbor_prefixes_installed{afi_safi="IPV4_UNICAST",device="r1",neighbor="192.0.2.1",network_instance="INET"} 900
# HELP network_bgp_neighbor_prefixes_received BGP prefixes received from a neighbor and AFI/SAFI.
# TYPE network_bgp_neighbor_prefixes_received gauge
network_bgp_neighbor_prefixes_received{afi_safi="IPV4_UNICAST",device="r1",neighbor="192.0.2.1",network_instance="INET"} 1000
network_bgp_neighbor_prefixes_received{afi_safi="IPV6_UNICAST",device="r1",neighbor="192.0.2.2",network_instance="VRF1"} 200
network_bgp_neighbor_prefixes_received{afi_safi="IPV4_UNICAST",device="r1",neighbor="192.0.2.3",network_instance="VRF1"} 7
# HELP network_bgp_neighbor_prefixes_sent BGP prefixes advertised to a neighbor and AFI/SAFI.
# TYPE network_bgp_neighbor_prefixes_sent gauge
network_bgp_neighbor_prefixes_sent{afi_safi="IPV4_UNICAST",device="r1",neighbor="192.0.2.1",network_instance="INET"} 50
network_bgp_neighbor_prefixes_sent{afi_safi="IPV6_UNICAST",device="r1",neighbor="192.0.2.2",network_instance="VRF1"} 10
# HELP network_bgp_neighbor_queue_input Messages queued on a BGP neighbor input queue.
# TYPE network_bgp_neighbor_queue_input gauge
network_bgp_neighbor_queue_input{device="r1",neighbor="192.0.2.1",network_instance="INET",peer_as="65001",peer_group="TRANSIT"} 4
# HELP network_bgp_neighbor_queue_output Messages queued on a BGP neighbor output queue.
# TYPE network_bgp_neighbor_queue_output gauge
network_bgp_neighbor_queue_output{device="r1",neighbor="192.0.2.1",network_instance="INET",peer_as="65001",peer_group="TRANSIT"} 5
# HELP network_bgp_neighbor_state Whether the BGP neighbor session is ESTABLISHED (1) or not (0).
# TYPE network_bgp_neighbor_state gauge
network_bgp_neighbor_state{device="r1",neighbor="192.0.2.1",network_instance="INET",peer_as="65001",peer_group="TRANSIT"} 1
network_bgp_neighbor_state{device="r1",neighbor="192.0.2.2",network_instance="VRF1",peer_as="",peer_group=""} 0
# HELP network_bgp_neighbor_transitions_total Cumulative BGP neighbor transitions into ESTABLISHED state.
# TYPE network_bgp_neighbor_transitions_total counter
network_bgp_neighbor_transitions_total{device="r1",neighbor="192.0.2.1",network_instance="INET",peer_as="65001",peer_group="TRANSIT"} 3
# HELP network_bgp_peer_group_prefixes_accepted BGP prefixes accepted by a peer-group and AFI/SAFI.
# TYPE network_bgp_peer_group_prefixes_accepted gauge
network_bgp_peer_group_prefixes_accepted{afi_safi="IPV4_UNICAST",device="r1",network_instance="INET",peer_group="TRANSIT"} 950
# HELP network_bgp_peer_group_prefixes_installed BGP prefixes installed by a peer-group and AFI/SAFI.
# TYPE network_bgp_peer_group_prefixes_installed gauge
network_bgp_peer_group_prefixes_installed{afi_safi="IPV4_UNICAST",device="r1",network_instance="INET",peer_group="TRANSIT"} 900
# HELP network_bgp_peer_group_prefixes_received BGP prefixes received by a peer-group and AFI/SAFI.
# TYPE network_bgp_peer_group_prefixes_received gauge
network_bgp_peer_group_prefixes_received{afi_safi="IPV4_UNICAST",device="r1",network_instance="INET",peer_group="TRANSIT"} 1000
# HELP network_bgp_peer_group_prefixes_sent BGP prefixes advertised by a peer-group and AFI/SAFI.
# TYPE network_bgp_peer_group_prefixes_sent gauge
network_bgp_peer_group_prefixes_sent{afi_safi="IPV4_UNICAST",device="r1",network_instance="INET",peer_group="TRANSIT"} 50
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want),
		"network_bgp_neighbor_state",
		"network_bgp_neighbor_transitions_total",
		"network_bgp_neighbor_prefixes_received",
		"network_bgp_neighbor_prefixes_accepted",
		"network_bgp_neighbor_prefixes_installed",
		"network_bgp_neighbor_prefixes_sent",
		"network_bgp_neighbor_notifications_received_total",
		"network_bgp_neighbor_notifications_sent_total",
		"network_bgp_neighbor_queue_input",
		"network_bgp_neighbor_queue_output",
		"network_bgp_peer_group_prefixes_received",
		"network_bgp_peer_group_prefixes_accepted",
		"network_bgp_peer_group_prefixes_installed",
		"network_bgp_peer_group_prefixes_sent",
	); err != nil {
		t.Fatal(err)
	}
}

func TestCollector_telemetryDelay(t *testing.T) {
	want := `
# HELP netstatex_telemetry_delay_seconds How late the freshest interface counter sample arrived, against the device's best since its stream connected.
# TYPE netstatex_telemetry_delay_seconds gauge
netstatex_telemetry_delay_seconds{device="leaf01"} 30
`
	if err := testutil.CollectAndCompare(NewCollector(delayStore(), stats{}), strings.NewReader(want), "netstatex_telemetry_delay_seconds"); err != nil {
		t.Fatal(err)
	}
}
