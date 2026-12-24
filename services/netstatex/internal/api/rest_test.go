package api

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

var t0 = time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)

func fixtureStore() *state.Store {
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	cap1G := func(s string) (uint64, bool) { return 1_000_000_000, s == "SPEED_1GB" }
	st.AddDevice(state.Device{Name: "lab-arista", Platform: "arista-eos", Address: "192.0.2.1:6030", Capacity: cap1G, PerInterfaceStaleness: true,
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainOptics, semantic.DomainISIS}})
	st.AddDevice(state.Device{Name: "leaf02", Platform: "openconfig", Address: "192.0.2.2:6030", Capacity: cap1G})
	obs := func(iface string, f semantic.Field, u uint64, s string, sec int) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: iface, Field: f, Uint: u, Str: s,
			DeviceTS: t0.Add(time.Duration(sec) * time.Second), RecvTS: t0.Add(time.Duration(sec)*time.Second + 10*time.Millisecond)}
	}
	st.SetStream("lab-arista", semantic.DomainInterface, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{obs("Management1", semantic.RxOctets, 1000, "", 0), obs("Management1", semantic.TxOctets, 500, "", 0),
		obs("Management1", semantic.RxPkts, 10, "", 0), obs("Management1", semantic.TxPkts, 5, "", 0),
		obs("Management1", semantic.OperStatus, 0, "UP", 0), obs("Management1", semantic.AdminStatus, 0, "UP", 0), obs("Management1", semantic.PortSpeed, 0, "SPEED_1GB", 0),
		obs("Management1", semantic.Description, 0, "oob uplink", 0), obs("Management1", semantic.MTU, 1500, "", 0),
		obs("Management1", semantic.IfType, 0, "ethernetCsmacd", 0), obs("Management1", semantic.CarrierTransitions, 2, "", 0)})
	st.Apply([]semantic.Observation{obs("Management1", semantic.RxOctets, 463_500, "", 1), obs("Management1", semantic.TxOctets, 150_500, "", 1),
		obs("Management1", semantic.RxPkts, 1290, "", 1), obs("Management1", semantic.TxPkts, 945, "", 1)})
	st.Apply([]semantic.Observation{obs("Ethernet49/1", semantic.OperStatus, 0, "NOT_PRESENT", 1)})
	st.SetStream("lab-arista", semantic.DomainLLDP, gnmi.StreamConnected, nil, t0)
	st.SetStream("lab-arista", semantic.DomainLLDP, gnmi.StreamSynced, nil, t0)
	l := func(f semantic.Field, s string) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainLLDP, Device: "lab-arista", Interface: "Management1", NeighborKey: "3", Field: f, Str: s, DeviceTS: t0, RecvTS: t0.Add(2 * time.Second)}
	}
	st.Apply([]semantic.Observation{l(semantic.LLDPChassisID, "00:00:5e:00:53:5c"), l(semantic.LLDPChassisIDType, "MAC_ADDRESS"), l(semantic.LLDPPortID, "Ethernet1/21"),
		l(semantic.LLDPPortIDType, "INTERFACE_NAME"), l(semantic.LLDPSystemName, "oob-switch01"), l(semantic.LLDPPortDesc, "lab-arista"), l(semantic.LLDPMgmtAddr, "00:00:5e:00:53:5c"), l(semantic.LLDPMgmtAddrType, "AFAll802")})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLLDP, Device: "lab-arista", Field: semantic.LLDPLocalChassisID, Str: "00:00:5e:00:53:88", RecvTS: t0},
		{Domain: semantic.DomainLLDP, Device: "lab-arista", Field: semantic.LLDPLocalSystemName, Str: "lab-arista", RecvTS: t0}})
	st.SetStream("lab-arista", semantic.DomainOptics, gnmi.StreamConnected, nil, t0)
	op := func(f semantic.Field, ch int, s string, fl float64, b bool) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainOptics, Device: "lab-arista", Interface: "Ethernet53", Field: f, Extra: &semantic.Scope{Channel: ch}, Str: s, Float: fl, Bool: b, DeviceTS: t0, RecvTS: t0.Add(3 * time.Second)}
	}
	st.Apply([]semantic.Observation{op(semantic.OpticPresent, 0, "PRESENT", 0, false), op(semantic.OpticFormFactor, 0, "QSFP28", 0, false),
		op(semantic.OpticVendor, 0, "CISCO-PROLABS", 0, false), op(semantic.OpticVendorPart, 0, "QSFP-100G-SR4-S", 0, false), op(semantic.OpticSerial, 0, "SN1", 0, false),
		op(semantic.OpticPMD, 0, "ETH_100GBASE_SR4", 0, false),
		op(semantic.OpticRxPower, 0, "", -1.25, false), op(semantic.OpticTxPower, 0, "", 0.5, false), op(semantic.OpticBias, 0, "", 35.1, false),
		op(semantic.OpticRxLOS, 0, "", 0, false), op(semantic.OpticTxFault, 0, "", 0, false)})
	st.SetStream("lab-arista", semantic.DomainISIS, gnmi.StreamConnected, nil, t0)
	isisAt := t0.Add(4 * time.Second)
	up := func(f semantic.Field, s string, strs []string, u uint64) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainISIS, Device: "lab-arista", Interface: "et-0/0/1", NeighborKey: "0000.0000.0001", Extra: &semantic.Scope{Level: 2},
			Field: f, Str: s, Strs: strs, Uint: u, DeviceTS: isisAt, RecvTS: isisAt}
	}
	st.Apply([]semantic.Observation{
		up(semantic.ISISAdjState, "UP", nil, 0),
		up(semantic.ISISAdjType, "POINT_TO_POINT", nil, 0),
		up(semantic.ISISNeighborIPv4, "203.0.113.2", nil, 0),
		up(semantic.ISISAreaAddresses, "", []string{"49.0001"}, 0),
		up(semantic.ISISUpTimestamp, "", nil, uint64(isisAt.UnixNano())),
	})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainISIS, Device: "lab-arista", Interface: "et-0/0/2", NeighborKey: "0000.0000.0002", Extra: &semantic.Scope{Level: 2},
		Field: semantic.ISISAdjState, Str: "UP", DeviceTS: isisAt, RecvTS: isisAt}})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainISIS, Device: "lab-arista", Interface: "et-0/0/2", NeighborKey: "0000.0000.0002", Extra: &semantic.Scope{Level: 2},
		Delete: true, RecvTS: isisAt}})
	return st
}

func get(t *testing.T, h http.Handler, path string) (int, string) {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	body, _ := io.ReadAll(rec.Body)
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("%s: content-type %q", path, ct)
	}
	return rec.Code, string(body)
}

func sameJSON(t *testing.T, got, want string) {
	t.Helper()
	var g, w any
	if err := json.Unmarshal([]byte(got), &g); err != nil {
		t.Fatalf("invalid JSON %q: %v", got, err)
	}
	if err := json.Unmarshal([]byte(want), &w); err != nil {
		t.Fatalf("invalid expected JSON: %v", err)
	}
	if !reflect.DeepEqual(g, w) {
		t.Fatalf("JSON mismatch\n got: %s\nwant: %s", got, want)
	}
}

func handler() http.Handler {
	return NewREST(fixtureStore(), "1.2.3", nil, nil)
}

func TestInterface_contractJSON(t *testing.T) {
	code, body := get(t, handler(), "/api/v1/devices/lab-arista/interfaces/Management1")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	sameJSON(t, body, `{
	  "device": "lab-arista",
	  "interface": "Management1",
	  "oper_state": "UP",
	  "admin_state": "UP",
	  "description": "oob uplink",
	  "mtu": 1500,
	  "if_type": "ethernetCsmacd",
	  "telemetry_state": "LIVE",
	  "rate_state": "OK",
	  "capacity_bps": 1000000000,
	  "rx_octets": 463500, "tx_octets": 150500,
	  "rx_packets": 1290, "tx_packets": 945,
	  "rx_errors": null, "tx_errors": null,
	  "rx_discards": null, "tx_discards": null,
	  "rx_fcs_errors": null,
	  "rx_unicast_packets": null, "tx_unicast_packets": null,
	  "rx_multicast_packets": null, "tx_multicast_packets": null,
	  "rx_broadcast_packets": null, "tx_broadcast_packets": null,
	  "rx_pause_packets": null, "tx_pause_packets": null,
	  "carrier_transitions": 2,
	  "rx_bps": 3700000, "tx_bps": 1200000,
	  "rx_utilization": 0.37, "tx_utilization": 0.12,
	  "rx_pps": 1280, "tx_pps": 940,
	  "rx_errors_rate": null, "tx_errors_rate": null,
	  "rx_discards_rate": null, "tx_discards_rate": null,
	  "rx_fcs_errors_rate": null,
	  "rx_unicast_pps": null, "tx_unicast_pps": null,
	  "rx_multicast_pps": null, "tx_multicast_pps": null,
	  "rx_broadcast_pps": null, "tx_broadcast_pps": null,
	  "rx_pause_pps": null, "tx_pause_pps": null,
	  "last_update": "2026-09-02T00:00:01.01Z",
	  "device_timestamp": "2026-09-02T00:00:01Z"
	}`)
}

func TestInterface_percentEncodedSlashName(t *testing.T) {
	code, body := get(t, handler(), "/api/v1/devices/lab-arista/interfaces/Ethernet49%2F1")
	if code != 200 || !strings.Contains(body, `"interface":"Ethernet49/1"`) || !strings.Contains(body, `"oper_state":"NOT_PRESENT"`) || !strings.Contains(body, `"rate_state":"INITIALIZING"`) || !strings.Contains(body, `"rx_bps":null`) || !strings.Contains(body, `"description":null`) || !strings.Contains(body, `"mtu":null`) {
		t.Fatalf("code %d: %s", code, body)
	}
}

func TestInterfaces_listSorted(t *testing.T) {
	code, body := get(t, handler(), "/api/v1/devices/lab-arista/interfaces")
	var list []map[string]any
	if code != 200 || json.Unmarshal([]byte(body), &list) != nil || len(list) != 2 || list[0]["interface"] != "Ethernet49/1" {
		t.Fatalf("code %d: %s", code, body)
	}
}

func TestLLDP_contractJSON(t *testing.T) {
	code, body := get(t, handler(), "/api/v1/devices/lab-arista/interfaces/Management1/lldp")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	sameJSON(t, body, `[{
	  "device": "lab-arista",
	  "local_interface": "Management1",
	  "neighbor_id": "00:00:5e:00:53:5c|Ethernet1/21",
	  "remote_system_name": "oob-switch01",
	  "remote_chassis_id": "00:00:5e:00:53:5c",
	  "remote_chassis_id_type": "MAC_ADDRESS",
	  "remote_port_id": "Ethernet1/21",
	  "remote_port_id_type": "INTERFACE_NAME",
	  "remote_port_description": "lab-arista",
	  "remote_system_description": null,
	  "management_addresses": [{"address": "00:00:5e:00:53:5c", "type": "AFAll802"}],
	  "first_seen": "2026-09-02T00:00:02Z",
	  "last_seen": "2026-09-02T00:00:02Z",
	  "neighbor_state": "PRESENT",
	  "unstable": false,
	  "telemetry_state": "LIVE"
	}]`)
	if code, body := get(t, handler(), "/api/v1/devices/lab-arista/lldp"); code != 200 || !strings.Contains(body, "oob-switch01") {
		t.Fatalf("device lldp: %d %s", code, body)
	}
	if code, body := get(t, handler(), "/api/v1/lldp"); code != 200 || !strings.Contains(body, "oob-switch01") {
		t.Fatalf("all lldp: %d %s", code, body)
	}
	if code, body := get(t, handler(), "/api/v1/devices/lab-arista/interfaces/Ethernet49%2F1/lldp"); code != 200 || body != "[]\n" {
		t.Fatalf("empty lldp must be an empty array: %d %q", code, body)
	}
}

func TestDevices_andDevice(t *testing.T) {
	code, body := get(t, handler(), "/api/v1/devices")
	var list []map[string]any
	if code != 200 || json.Unmarshal([]byte(body), &list) != nil || len(list) != 2 || list[0]["name"] != "lab-arista" {
		t.Fatalf("code %d: %s", code, body)
	}
	code, body = get(t, handler(), "/api/v1/devices/lab-arista")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	sameJSON(t, body, `{
	  "name": "lab-arista", "platform": "arista-eos", "address": "192.0.2.1:6030",
	  "lldp": {"chassis_id": "00:00:5e:00:53:88", "chassis_id_type": null, "system_name": "lab-arista"},
	  "telemetry": {
	    "interface": {"state": "LIVE", "connected": true, "synced": false, "last_receive": "2026-09-02T00:00:01.01Z", "last_error": null},
	    "lldp": {"state": "LIVE", "connected": true, "synced": true, "last_receive": "2026-09-02T00:00:02Z", "last_error": null},
	    "optics": {"state": "LIVE", "connected": true, "synced": false, "last_receive": "2026-09-02T00:00:03Z", "last_error": null},
	    "isis": {"state": "LIVE", "connected": true, "synced": false, "last_receive": "2026-09-02T00:00:04Z", "last_error": null}
	  }
	}`)
}

// A domain goes LIVE on its first update, before the initial sync completes; only
// "synced" tells a consumer the snapshot is whole, so a missing entry means gone.
func TestDeviceDTO_syncedFollowsStream(t *testing.T) {
	dto := deviceDTO(state.DeviceState{Name: "r1", Domains: map[semantic.Domain]state.DomainHealth{
		semantic.DomainISIS: {TelemetryState: state.Live, Connected: true, Synced: true},
		semantic.DomainLLDP: {TelemetryState: state.Live, Connected: true},
	}})
	if !dto.Telemetry["isis"].Synced || dto.Telemetry["lldp"].Synced {
		t.Fatalf("synced not carried through: %+v", dto.Telemetry)
	}
}

func TestLinks_endpoint(t *testing.T) {
	code, body := get(t, handler(), "/api/v1/links")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	sameJSON(t, body, `[{
	  "a": {"device": "lab-arista", "interface": "Management1", "chassis_id": "00:00:5e:00:53:88", "system_name": "lab-arista"},
	  "b": {"device": null, "interface": null, "chassis_id": "00:00:5e:00:53:5c", "port_id": "Ethernet1/21", "system_name": "oob-switch01"},
	  "state": "PRESENT", "confirmed": false, "last_seen": "2026-09-02T00:00:02Z"
	}]`)
}

func TestLinkEnd_unknownChassisIDIsNull(t *testing.T) {
	// A device whose own /lldp/state never arrives (a platform that does not export
	// it) must not report its identity as "": null means unknown, page-wide.
	b, err := json.Marshal(linkEndDTO(state.LinkEnd{Device: "leaf02", Interface: "Ethernet1"}))
	if err != nil || string(b) != `{"device":"leaf02","interface":"Ethernet1","chassis_id":null,"system_name":null}` {
		t.Fatalf("unknown chassis id: %s (%v)", b, err)
	}
}

func TestOptics_contractJSON_andRoutes(t *testing.T) {
	code, body := get(t, handler(), "/api/v1/devices/lab-arista/interfaces/Ethernet53/optics")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	sameJSON(t, body, `{
	  "device": "lab-arista", "interface": "Ethernet53", "present": true,
	  "form_factor": "QSFP28", "vendor": "CISCO-PROLABS", "vendor_part": "QSFP-100G-SR4-S", "serial_no": "SN1", "ethernet_pmd": "ETH_100GBASE_SR4",
	  "channels": [{"index": 0, "rx_power_dbm": -1.25, "tx_power_dbm": 0.5, "laser_bias_ma": 35.1, "rx_los": false, "tx_fault": false}],
	  "telemetry_state": "LIVE", "last_update": "2026-09-02T00:00:03Z"
	}`)
	if code, body := get(t, handler(), "/api/v1/devices/lab-arista/optics"); code != 200 || !strings.HasPrefix(body, `[{"device":"lab-arista","interface":"Ethernet53"`) {
		t.Fatalf("device optics: %d %s", code, body)
	}
	if code, body := get(t, handler(), "/api/v1/optics"); code != 200 || !strings.Contains(body, `"interface":"Ethernet53"`) {
		t.Fatalf("all optics: %d %s", code, body)
	}
	if code, body := get(t, handler(), "/api/v1/devices/lab-arista/interfaces/Management1/optics"); code != 404 || !strings.Contains(body, "OPTIC_NOT_FOUND") {
		t.Fatalf("no module: %d %s", code, body)
	}
	if code, body := get(t, handler(), "/api/v1/devices/nope/optics"); code != 404 || !strings.Contains(body, "DEVICE_NOT_FOUND") {
		t.Fatalf("unknown device: %d %s", code, body)
	}
}

func TestISIS_contractJSON_andRoutes(t *testing.T) {
	code, body := get(t, handler(), "/api/v1/devices/lab-arista/isis/adjacencies")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	sameJSON(t, body, `[
	  {"device": "lab-arista", "interface": "et-0/0/1", "level": 2, "system_id": "0000.0000.0001",
	   "state": "UP", "type": "POINT_TO_POINT", "neighbor_ipv4": "203.0.113.2", "neighbor_ipv6": null, "neighbor_hostname": null,
	   "area_addresses": ["49.0001"], "up_since": "2026-09-02T00:00:04Z", "telemetry_state": "LIVE", "last_update": "2026-09-02T00:00:04Z"},
	  {"device": "lab-arista", "interface": "et-0/0/2", "level": 2, "system_id": "0000.0000.0002",
	   "state": "REMOVED", "type": null, "neighbor_ipv4": null, "neighbor_ipv6": null, "neighbor_hostname": null,
	   "area_addresses": [], "up_since": null, "telemetry_state": "LIVE", "last_update": "2026-09-02T00:00:04Z"}
	]`)
	if code, body := get(t, handler(), "/api/v1/isis/adjacencies"); code != 200 || !strings.Contains(body, `"system_id":"0000.0000.0001"`) {
		t.Fatalf("all isis adjacencies: %d %s", code, body)
	}
	if code, body := get(t, handler(), "/api/v1/devices/nope/isis/adjacencies"); code != 404 || !strings.Contains(body, "DEVICE_NOT_FOUND") {
		t.Fatalf("unknown device: %d %s", code, body)
	}
}

func TestISISTopology_contractJSON(t *testing.T) {
	// With no LSDB source, every array is empty.
	code, body := get(t, handler(), "/api/v1/isis/topology")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	sameJSON(t, body, `{"sources":[],"nodes":[],"links":[]}`)

	sys1, sys2 := "0000.0000.0011", "0000.0000.0012"
	lsp1, lsp2 := sys1+".00-00", sys2+".00-00"
	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{Name: "rr1", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainLSDB}})
	lo := func(lsp string, f semantic.Field, nbr, pfx, key string, u uint64, s string, leaves []string) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainLSDB, Device: "rr1", Field: f,
			NeighborKey: nbr, Extra: &semantic.Scope{Level: 2, LSP: lsp, Prefix: pfx, Key: key}, Uint: u, Str: s, Strs: leaves, DeviceTS: t0, RecvTS: t0}
	}
	st.SetStream("rr1", semantic.DomainLSDB, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		lo(lsp1, semantic.LSDBSequence, "", "", "", 5, "", nil),
		lo(lsp1, semantic.LSDBHostname, "", "", "", 0, "", []string{"node-01"}),
		lo(lsp1, semantic.LSDBRouterID, "", "", "", 0, "192.0.2.15", nil),
		lo(lsp1, semantic.LSDBSRGBLabel, "", "", "65536", 900000, "", nil),
		lo(lsp1, semantic.LSDBSRFlags, "", "", "", 0, "", []string{"MPLS_IPV4"}),
		lo(lsp1, semantic.LSDBSRAlgorithms, "", "", "", 0, "", []string{"0"}),
		lo(lsp1, semantic.LSDBPrefixSIDFlags, "", "192.0.2.15/32", "7", 0, "", []string{"NODE"}),
		lo(lsp1, semantic.LSDBPrefixSIDAlgorithm, "", "192.0.2.15/32", "7", 0, "", nil),
		lo(lsp1, semantic.LSDBMetric, sys2, "", "", 10, "", nil),
		lo(lsp1, semantic.LSDBLocalAddrs, sys2, "", "", 0, "", []string{"192.0.2.58"}),
		lo(lsp1, semantic.LSDBNeighborAddrs, sys2, "", "", 0, "", []string{"192.0.2.59"}),
		lo(lsp1, semantic.LSDBAdjSIDFlags, sys2, "", "19", 0, "", []string{"VALUE", "LOCAL"}),
		lo(lsp2, semantic.LSDBSequence, "", "", "", 3, "", nil), // no hostname: stays unknown
	})
	st.SetStream("rr1", semantic.DomainLSDB, gnmi.StreamSynced, nil, t0.Add(10*time.Second))

	code, body = get(t, NewREST(st, "1.2.3", nil, nil), "/api/v1/isis/topology")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	sameJSON(t, body, `{
	  "sources": [{"device": "rr1", "telemetry_state": "LIVE", "synced_at": "2026-09-02T00:00:10Z"}],
	  "nodes": [
	    {"level": 2, "system_id": "0000.0000.0011", "hostname": "node-01", "router_id": "192.0.2.15",
	     "srgb": [{"base": 900000, "range": 65536}], "sr_flags": ["MPLS_IPV4"], "sr_algorithms": ["0"],
	     "prefix_sids": [{"prefix": "192.0.2.15/32", "index": 7, "label": 900007, "flags": ["NODE"], "algorithm": 0}],
	     "sources": ["rr1"], "last_update": "2026-09-02T00:00:00Z"},
	    {"level": 2, "system_id": "0000.0000.0012", "hostname": null, "router_id": null,
	     "srgb": [], "sr_flags": [], "sr_algorithms": [], "prefix_sids": [],
	     "sources": ["rr1"], "last_update": "2026-09-02T00:00:00Z"}
	  ],
	  "links": [
	    {"level": 2,
	     "a": {"system_id": "0000.0000.0011", "hostname": "node-01", "metric": 10,
	           "addresses": ["192.0.2.58"], "neighbor_addresses": ["192.0.2.59"],
	           "adj_sids": [{"value": 19, "label": 19, "flags": ["VALUE", "LOCAL"], "weight": 0}]},
	     "b": {"system_id": "0000.0000.0012", "hostname": null, "metric": null,
	           "addresses": [], "neighbor_addresses": [], "adj_sids": []},
	     "two_way": false}
	  ]
	}`)
}

func TestHealth(t *testing.T) {
	code, body := get(t, handler(), "/api/v1/health")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	sameJSON(t, body, `{"status":"ok","version":"1.2.3","devices":{"total":2,"live":1,"stale":0,"unknown":1}}`)
}

func TestMetricsRegistry(t *testing.T) {
	code, body := get(t, handler(), "/api/v1/metrics")
	var list []map[string]any
	if code != 200 || json.Unmarshal([]byte(body), &list) != nil || len(list) != 59 || list[0]["name"] != "interface.state" {
		t.Fatalf("code %d: %s", code, body)
	}
	byName := make(map[string]map[string]any, len(list))
	for _, m := range list {
		if name, ok := m["name"].(string); ok {
			byName[name] = m
		}
	}
	for _, tc := range []struct {
		name   string
		domain string
		kind   string
		unit   string
	}{
		{"bgp.neighbor", "bgp", "object", "neighbor"},
		{"bgp.peer_group", "bgp", "object", "peer_group"},
		{"lsdb.topology", "lsdb", "object", "topology"},
		{"alarms.alarm", "alarms", "object", "alarm"},
		{"alarms.alarm_state", "alarms", "state", "enum"},
		{"resources.cpu", "resources", "object", "cpu"},
		{"resources.memory", "resources", "object", "memory"},
		{"ntp.state", "ntp", "object", "ntp"},
	} {
		m, ok := byName[tc.name]
		if !ok {
			t.Fatalf("/api/v1/metrics missing %q", tc.name)
		}
		if m["domain"] != tc.domain || m["kind"] != tc.kind || m["unit"] != tc.unit {
			t.Fatalf("/api/v1/metrics %q = %v, want domain=%q kind=%q unit=%q", tc.name, m, tc.domain, tc.kind, tc.unit)
		}
	}
}

func TestErrors(t *testing.T) {
	h := handler()
	cases := map[string]struct {
		code int
		err  string
	}{
		"/api/v1/devices/nope":                                 {404, "DEVICE_NOT_FOUND"},
		"/api/v1/devices/nope/interfaces":                      {404, "DEVICE_NOT_FOUND"},
		"/api/v1/devices/nope/lldp":                            {404, "DEVICE_NOT_FOUND"},
		"/api/v1/devices/lab-arista/interfaces/Ethernet7":      {404, "INTERFACE_NOT_FOUND"},
		"/api/v1/devices/lab-arista/interfaces/Ethernet7/lldp": {404, "INTERFACE_NOT_FOUND"},
		"/api/v1/nothing":                                      {404, "NOT_FOUND"},
	}
	for path, c := range cases {
		code, body := get(t, h, path)
		if code != c.code || !strings.Contains(body, `"code":"`+c.err+`"`) || !strings.Contains(body, `"message"`) {
			t.Errorf("%s: code %d body %s", path, code, body)
		}
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/devices", strings.NewReader("{}")))
	if rec.Code != 405 || !strings.Contains(rec.Body.String(), "INVALID_REQUEST") {
		t.Fatalf("POST: %d %s", rec.Code, rec.Body.String())
	}
}

func TestReady_beforeAnySync_returns503(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{Name: "lab-arista", Platform: "arista-eos", Address: "192.0.2.1:6030"})
	code, body := get(t, NewREST(st, "test", nil, nil), "/ready")
	if code != http.StatusServiceUnavailable {
		t.Fatalf("code %d, want 503", code)
	}
	if !strings.Contains(body, `"status":"not_ready"`) {
		t.Fatalf("body %s", body)
	}
}

func TestEvents_endpoint(t *testing.T) {
	j, st := journalStore(10)
	st.Apply([]semantic.Observation{ifObs("Ethernet1", semantic.OperStatus, 0, "UP", 0)})
	st.Apply([]semantic.Observation{ifObs("Ethernet1", semantic.OperStatus, 0, "DOWN", 1)})
	h := NewREST(st, "1.2.3", nil, j)
	code, body := get(t, h, "/api/v1/events")
	var p Page
	if code != 200 || json.Unmarshal([]byte(body), &p) != nil || len(p.Events) != 3 || p.Newest != 3 || p.Oldest != 1 || p.Gap {
		t.Fatalf("all: %d %s", code, body)
	}
	if e := p.Events[2]; e.Type != "interface" || e.Change != "changed" || e.From != "UP" || e.To != "DOWN" || e.Seq != 3 {
		t.Fatalf("last = %+v", e)
	}
	if code, body := get(t, h, "/api/v1/events?since=3"); code != 200 || !strings.Contains(body, `"events":[]`) || !strings.Contains(body, `"newest":3`) {
		t.Fatalf("caught up: %d %s", code, body)
	}
	if code, body := get(t, h, "/api/v1/events?since=1&limit=1&device=leaf01"); code != 200 || !strings.Contains(body, `"seq":2`) || strings.Contains(body, `"seq":3`) {
		t.Fatalf("limit and device: %d %s", code, body)
	}
	if code, body := get(t, h, "/api/v1/events?device=nope"); code != 404 || !strings.Contains(body, "DEVICE_NOT_FOUND") {
		t.Fatalf("unknown device: %d %s", code, body)
	}
	for _, q := range []string{"since=x", "limit=0", "limit=-1", "limit=abc"} {
		if code, body := get(t, h, "/api/v1/events?"+q); code != 400 || !strings.Contains(body, "INVALID_REQUEST") {
			t.Fatalf("%s: %d %s", q, code, body)
		}
	}
	if code, body := get(t, handler(), "/api/v1/events"); code != 404 || !strings.Contains(body, "events_buffer") {
		t.Fatalf("disabled: %d %s", code, body)
	}
}

func TestReady_afterSync_returns200_andLatches(t *testing.T) {
	st := fixtureStore() // lab-arista is LIVE
	h := NewREST(st, "test", nil, nil)
	if code, body := get(t, h, "/ready"); code != http.StatusOK || !strings.Contains(body, `"status":"ready"`) {
		t.Fatalf("code %d body %s; want 200 ready", code, body)
	}
	// Every domain goes stale: the process is still ready to serve.
	st.SetStream("lab-arista", semantic.DomainInterface, gnmi.StreamDisconnected, nil, t0.Add(time.Minute))
	st.SetStream("lab-arista", semantic.DomainLLDP, gnmi.StreamDisconnected, nil, t0.Add(time.Minute))
	if code, body := get(t, h, "/ready"); code != http.StatusOK || !strings.Contains(body, `"status":"ready"`) {
		t.Fatalf("after staleness: code %d body %s; want 200 ready", code, body)
	}
}

// A platform without port counters (ACX5448): the port is UNSUPPORTED with
// null rates and utilization, but speed and capacity are live; no optics domain.
func TestInterface_noPortCountersIsUnsupported(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	st.AddDevice(state.Device{Name: "lab-acx", Platform: "juniper-junos-acx", Address: "192.0.2.3:32767", NoPortCounters: true,
		Capacity: func(s string) (uint64, bool) { return 10_000_000_000, s == "SPEED_10GB" }, Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainISIS}})
	o := func(f semantic.Field, s string) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainInterface, Device: "lab-acx", Interface: "xe-0/0/1", Field: f, Str: s, DeviceTS: t0, RecvTS: t0}
	}
	st.Apply([]semantic.Observation{o(semantic.OperStatus, "UP"), o(semantic.PortSpeed, "SPEED_10GB")})
	h := NewREST(st, "1.2.3", nil, nil)
	code, body := get(t, h, "/api/v1/devices/lab-acx/interfaces/xe-0%2F0%2F1")
	if code != 200 || !strings.Contains(body, `"rate_state":"UNSUPPORTED"`) || !strings.Contains(body, `"rx_bps":null`) || !strings.Contains(body, `"rx_utilization":null`) || !strings.Contains(body, `"capacity_bps":10000000000`) {
		t.Fatalf("code %d: %s", code, body)
	}
	if code, body = get(t, h, "/api/v1/devices/lab-acx"); code != 200 || strings.Contains(body, `"optics"`) {
		t.Fatalf("code %d: %s", code, body)
	}
}

func TestOptics_contractJSON_includesThresholdsAndAlarmFlagsWhenPresent(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	st.AddDevice(state.Device{Name: "lab-ptx10k-2", Platform: "juniper-junos-evo", Address: "192.0.2.10:32767",
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainOptics}})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-2", Interface: "et-0/0/2", Field: semantic.OpticPresent, Str: "PRESENT", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-2", Interface: "et-0/0/2", Field: semantic.OpticRxPower, Extra: &semantic.Scope{Channel: 0}, Float: -22.68, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-2", Interface: "et-0/0/2", Field: semantic.OpticRxLowWarnThreshold, Extra: &semantic.Scope{ByInterface: true, Channel: -1}, Float: -32.21, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-2", Interface: "et-0/0/2", Field: semantic.OpticRxLowAlarmThreshold, Extra: &semantic.Scope{ByInterface: true, Channel: -1}, Float: -33.01, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-2", Interface: "et-0/0/2", Field: semantic.OpticRxLOS, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Bool: false, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-2", Interface: "et-0/0/2", Field: semantic.OpticRxLowWarn, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Bool: false, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-2", Interface: "et-0/0/2", Field: semantic.OpticRxLowAlarm, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Bool: false, DeviceTS: t0, RecvTS: t0},
	})
	h := NewREST(st, "1.2.3", nil, nil)
	code, body := get(t, h, "/api/v1/devices/lab-ptx10k-2/interfaces/et-0%2F0%2F2/optics")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	sameJSON(t, body, `{
	  "device": "lab-ptx10k-2", "interface": "et-0/0/2", "present": true,
	  "form_factor": null, "vendor": null, "vendor_part": null, "serial_no": null, "ethernet_pmd": null,
	  "thresholds": {"rx_low_warn_dbm": -32.21, "rx_low_alarm_dbm": -33.01},
	  "channels": [{"index": 0, "rx_power_dbm": -22.68, "tx_power_dbm": null, "laser_bias_ma": null, "rx_los": false, "tx_fault": null, "rx_low_warn": false, "rx_low_alarm": false}],
	  "telemetry_state": "LIVE", "last_update": "2026-09-02T00:00:00Z"
	}`)
}

func TestREST_interfaces_includesExtendedCountersAndRates(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
	st.AddDevice(state.Device{Name: "eos1", Platform: "arista-eos", Address: "192.0.2.1:6030"})
	obs := func(iface string, f semantic.Field, u uint64, sec int) semantic.Observation {
		ts := t0.Add(time.Duration(sec) * time.Second)
		return semantic.Observation{Domain: semantic.DomainInterface, Device: "eos1", Interface: iface, Field: f, Uint: u, DeviceTS: ts, RecvTS: ts}
	}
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

	h := NewREST(st, "1.2.3", nil, nil)

	code, body := get(t, h, "/api/v1/devices/eos1/interfaces/Ethernet1")
	if code != 200 {
		t.Fatalf("Ethernet1 code %d: %s", code, body)
	}
	var populated map[string]any
	if err := json.Unmarshal([]byte(body), &populated); err != nil {
		t.Fatalf("unmarshal Ethernet1: %v", err)
	}
	wantPopulated := map[string]float64{
		"rx_fcs_errors": 12, "rx_fcs_errors_rate": 1,
		"rx_unicast_packets": 120, "rx_unicast_pps": 10,
		"tx_unicast_packets": 240, "tx_unicast_pps": 20,
		"rx_multicast_packets": 360, "rx_multicast_pps": 30,
		"tx_multicast_packets": 480, "tx_multicast_pps": 40,
		"rx_broadcast_packets": 600, "rx_broadcast_pps": 50,
		"tx_broadcast_packets": 720, "tx_broadcast_pps": 60,
		"rx_pause_packets": 840, "rx_pause_pps": 70,
		"tx_pause_packets": 960, "tx_pause_pps": 80,
	}
	for k, want := range wantPopulated {
		v, ok := populated[k]
		if !ok {
			t.Errorf("Ethernet1 missing key %q", k)
			continue
		}
		if v != want {
			t.Errorf("Ethernet1[%q] = %v, want %v", k, v, want)
		}
	}

	code, body = get(t, h, "/api/v1/devices/eos1/interfaces/Ethernet2")
	if code != 200 {
		t.Fatalf("Ethernet2 code %d: %s", code, body)
	}
	var unknown map[string]any
	if err := json.Unmarshal([]byte(body), &unknown); err != nil {
		t.Fatalf("unmarshal Ethernet2: %v", err)
	}
	for k := range wantPopulated {
		v, ok := unknown[k]
		if !ok {
			t.Errorf("Ethernet2 missing nullable key %q", k)
			continue
		}
		if v != nil {
			t.Errorf("Ethernet2[%q] = %v, want nil", k, v)
		}
	}
}

func TestOptics_contractJSON_includesDOMTemperatureVoltageFECAndCDRLOL(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	st.AddDevice(state.Device{Name: "lab-ptx10k-1", Platform: "juniper-junos-evo", Address: "192.0.2.10:32767",
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainOptics}})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticPresent, Str: "PRESENT", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticTemperatureC, Extra: &semantic.Scope{ByInterface: true, Channel: -1}, Float: 31.1, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticSupplyVoltage, Float: 3.26, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticFECMode, Str: "FEC_DISABLED", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticFECStatus, Str: "FEC_STATUS_LOCKED", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticFECCorrectedBits, Uint: 0, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticFECUncorrectableBlocks, Uint: 0, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticFaultCondition, Bool: false, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticRxPower, Extra: &semantic.Scope{Channel: 0}, Float: -1.05, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticRxCDRLOL, Extra: &semantic.Scope{Channel: 0}, Bool: false, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticLaneFECCorrectedBits, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Uint: 12, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainOptics, Device: "lab-ptx10k-1", Interface: "et-0/0/0", Field: semantic.OpticLaneFECUncorrectableBlocks, Extra: &semantic.Scope{ByInterface: true, Channel: 0}, Uint: 0, DeviceTS: t0, RecvTS: t0},
	})
	h := NewREST(st, "1.2.3", nil, nil)
	code, body := get(t, h, "/api/v1/devices/lab-ptx10k-1/interfaces/et-0%2F0%2F0/optics")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	sameJSON(t, body, `{
	  "device": "lab-ptx10k-1", "interface": "et-0/0/0", "present": true,
	  "form_factor": null, "vendor": null, "vendor_part": null, "serial_no": null, "ethernet_pmd": null,
	  "temperature_c": 31.1, "supply_voltage_v": 3.26,
	  "fec_mode": "FEC_DISABLED", "fec_status": "FEC_STATUS_LOCKED",
	  "fec_corrected_bits": 0, "fec_uncorrectable_blocks": 0, "fault_condition": false,
	  "channels": [{"index": 0, "rx_power_dbm": -1.05, "tx_power_dbm": null, "laser_bias_ma": null, "rx_los": null, "tx_fault": null, "rx_cdr_lol": false, "fec_corrected_bits": 12, "fec_uncorrectable_blocks": 0}],
	  "telemetry_state": "LIVE", "last_update": "2026-09-02T00:00:00Z"
	}`)
}

// delayStore has leaf01, whose counters arrive 30 s later than they first did,
// and leaf02, which never sent a counter sample.
func delayStore() *state.Store {
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LateAfter: time.Minute}, nil)
	for _, name := range []string{"leaf01", "leaf02"} {
		st.AddDevice(state.Device{Name: name, Platform: "juniper-junos", Address: name + ":32767"})
		st.SetStream(name, semantic.DomainInterface, gnmi.StreamConnected, nil, t0)
		st.SetStream(name, semantic.DomainLLDP, gnmi.StreamConnected, nil, t0)
		st.SetStream(name, semantic.DomainLLDP, gnmi.StreamSynced, nil, t0)
	}
	for _, s := range []struct{ sampled, received time.Duration }{{10 * time.Second, 11 * time.Second}, {20 * time.Second, 51 * time.Second}} {
		st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "leaf01", Interface: "et-0/0/1", Field: semantic.RxOctets,
			Uint: uint64(s.sampled), DeviceTS: t0.Add(s.sampled), RecvTS: t0.Add(s.received)}})
		st.Tick(t0.Add(s.received))
	}
	return st
}

func TestREST_device_delaySeconds(t *testing.T) {
	code, body := get(t, NewREST(delayStore(), "1.2.3", nil, nil), "/api/v1/devices/leaf01")
	if code != 200 {
		t.Fatalf("code %d: %s", code, body)
	}
	var dev struct {
		Telemetry map[string]map[string]any `json:"telemetry"`
	}
	if err := json.Unmarshal([]byte(body), &dev); err != nil {
		t.Fatal(err)
	}
	if got := dev.Telemetry["interface"]["delay_seconds"]; got != float64(30) {
		t.Fatalf("telemetry.interface.delay_seconds = %v, want 30: %s", got, body)
	}
	if dev.Telemetry["interface"]["state"] != "LIVE" {
		t.Fatalf("30 s late is under the limit: %s", body)
	}
	if _, has := dev.Telemetry["lldp"]["delay_seconds"]; has || dev.Telemetry["lldp"] == nil {
		t.Fatalf("lldp must be listed without delay_seconds: %s", body)
	}
}

func TestWriteJSON_marshalError_returns500ErrorDTOAndLogs(t *testing.T) {
	var logBuf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(old) })

	rec := httptest.NewRecorder()
	writeJSON(rec, http.StatusOK, map[string]any{"bad": math.Inf(-1)})

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want %d (body=%q)", rec.Code, http.StatusInternalServerError, rec.Body.String())
	}
	var errDTO ErrorDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &errDTO); err != nil {
		t.Fatalf("body is not valid JSON ErrorDTO: %v (body=%q)", err, rec.Body.String())
	}
	if errDTO.Error.Code == "" || errDTO.Error.Message == "" {
		t.Fatalf("empty ErrorDTO fields: %+v", errDTO)
	}
	if !strings.Contains(logBuf.String(), "level=ERROR") || !strings.Contains(logBuf.String(), "event=api_encode") {
		t.Fatalf("expected ERROR log entry with event=api_encode, got %q", logBuf.String())
	}
}

func TestReady_latchesOnStreamSyncedNotPrematureLive(t *testing.T) {
	t.Run("live_before_sync_stays_503_until_StreamSynced", func(t *testing.T) {
		st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(state.Device{
			Name: "r1", Platform: "arista-eos", Address: "192.0.2.1:6030",
			Domains: []semantic.Domain{semantic.DomainInterface},
		})
		st.SetStream("r1", semantic.DomainInterface, gnmi.StreamConnected, nil, t0)
		// First observation flips domain state to Live BEFORE sync_response arrives.
		st.Apply([]semantic.Observation{{
			Domain: semantic.DomainInterface, Device: "r1", Interface: "Ethernet1",
			Field: semantic.OperStatus, Str: "UP", RecvTS: t0.Add(time.Second),
		}})
		h := NewREST(st, "test", nil, nil)
		if code, body := get(t, h, "/ready"); code != http.StatusServiceUnavailable {
			t.Fatalf("before StreamSynced: code %d body %s; want 503 not_ready", code, body)
		}
		st.SetStream("r1", semantic.DomainInterface, gnmi.StreamSynced, nil, t0.Add(2*time.Second))
		if code, body := get(t, h, "/ready"); code != http.StatusOK || !strings.Contains(body, `"status":"ready"`) {
			t.Fatalf("after StreamSynced: code %d body %s; want 200 ready", code, body)
		}
	})

	t.Run("sync_then_disconnect_before_first_probe_still_ready", func(t *testing.T) {
		st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
		st.AddDevice(state.Device{
			Name: "r1", Platform: "arista-eos", Address: "192.0.2.1:6030",
			Domains: []semantic.Domain{semantic.DomainInterface},
		})
		st.SetStream("r1", semantic.DomainInterface, gnmi.StreamConnected, nil, t0)
		st.SetStream("r1", semantic.DomainInterface, gnmi.StreamSynced, nil, t0.Add(time.Second))
		st.SetStream("r1", semantic.DomainInterface, gnmi.StreamDisconnected, nil, t0.Add(2*time.Second))
		// First /ready probe happens only AFTER the device disconnected.
		h := NewREST(st, "test", nil, nil)
		if code, body := get(t, h, "/ready"); code != http.StatusOK || !strings.Contains(body, `"status":"ready"`) {
			t.Fatalf("synced then disconnected before first probe: code %d body %s; want 200 ready", code, body)
		}
	})
}

func TestREST_EVPN_SummaryAndDeviceFilter_PreservesDefault(t *testing.T) {
	st, j := evpnFixtureStore(t)
	h := NewREST(st, "1.2.3", nil, j)

	code, body := get(t, h, "/api/v1/evpn")
	if code != http.StatusOK {
		t.Fatalf("/api/v1/evpn: code=%d body=%s", code, body)
	}
	var full []EVPNStateDTO
	if err := json.Unmarshal([]byte(body), &full); err != nil {
		t.Fatalf("decode full EVPN: %v", err)
	}
	if len(full) != 2 || full[0].Device != "eos1" || len(full[0].Instances) != 5 || full[1].Device != "oc1" || len(full[1].Instances) != 2 {
		t.Fatalf("unexpected default EVPN response: %+v", full)
	}

	code, body = get(t, h, "/api/v1/evpn?summary=true")
	if code != http.StatusOK {
		t.Fatalf("/api/v1/evpn?summary=true: code=%d body=%s", code, body)
	}
	var sum []EVPNStateDTO
	if err := json.Unmarshal([]byte(body), &sum); err != nil {
		t.Fatalf("decode summary EVPN: %v", err)
	}
	if len(sum) != len(full) {
		t.Fatalf("summary len = %d, want %d", len(sum), len(full))
	}
	for i := range full {
		want := full[i]
		want.Instances = []EVPNInstanceDTO{}
		if len(sum[i].Instances) != 0 {
			t.Fatalf("summary[%d] expected empty instances, got %d", i, len(sum[i].Instances))
		}
		got := sum[i]
		if got.Instances == nil {
			got.Instances = []EVPNInstanceDTO{}
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("summary[%d] mismatch:\n got=%+v\nwant=%+v", i, got, want)
		}
	}

	code, body = get(t, h, "/api/v1/evpn?devices=oc1")
	if code != http.StatusOK {
		t.Fatalf("/api/v1/evpn?devices=oc1: code=%d body=%s", code, body)
	}
	var devOnly []EVPNStateDTO
	if err := json.Unmarshal([]byte(body), &devOnly); err != nil {
		t.Fatalf("decode filtered EVPN: %v", err)
	}
	if len(devOnly) != 1 || !reflect.DeepEqual(devOnly[0], full[1]) {
		t.Fatalf("filtered EVPN = %+v, want [%+v]", devOnly, full[1])
	}

	code, body = get(t, h, "/api/v1/evpn?devices=eos1,oc1&summary=true")
	if code != http.StatusOK {
		t.Fatalf("/api/v1/evpn?devices=eos1,oc1&summary=true: code=%d body=%s", code, body)
	}
	var both []EVPNStateDTO
	if err := json.Unmarshal([]byte(body), &both); err != nil {
		t.Fatalf("decode combined EVPN: %v", err)
	}
	if len(both) != 2 || len(both[0].Instances) != 0 || len(both[1].Instances) != 0 {
		t.Fatalf("combined EVPN = %+v, want 2 devices with empty instances", both)
	}

	code, body = get(t, h, "/api/v1/evpn?devices=nonexistent")
	if code != http.StatusOK || strings.TrimSpace(body) != "[]" {
		t.Fatalf("nonexistent device filter = (%d, %q), want (200, [])", code, body)
	}

	code, body = get(t, h, "/api/v1/evpn?devices=")
	if code != http.StatusOK {
		t.Fatalf("empty devices filter = %d: %s", code, body)
	}
	var allEmptyParam []EVPNStateDTO
	if err := json.Unmarshal([]byte(body), &allEmptyParam); err != nil || len(allEmptyParam) != 2 {
		t.Fatalf("empty devices param = %+v err=%v, want 2 devices", allEmptyParam, err)
	}
}

func TestREST_VXLAN_SummaryAndNoTunnels_PreservesDefault(t *testing.T) {
	st, j := vxlanFixtureStore(t)
	h := NewREST(st, "1.2.3", nil, j)

	code, body := get(t, h, "/api/v1/vxlan")
	if code != http.StatusOK {
		t.Fatalf("/api/v1/vxlan: code=%d body=%s", code, body)
	}
	var full []VXLANStateDTO
	if err := json.Unmarshal([]byte(body), &full); err != nil {
		t.Fatalf("decode full VXLAN: %v", err)
	}
	if len(full) != 2 || len(full[0].Tunnels) != 1 || len(full[0].Tunnels[0].VNIs) != 4 || len(full[0].VNIs) != 4 {
		t.Fatalf("unexpected default VXLAN response: %+v", full)
	}

	code, body = get(t, h, "/api/v1/vxlan?summary=true")
	if code != http.StatusOK {
		t.Fatalf("/api/v1/vxlan?summary=true: code=%d body=%s", code, body)
	}
	var sum []VXLANStateDTO
	if err := json.Unmarshal([]byte(body), &sum); err != nil {
		t.Fatalf("decode summary VXLAN: %v", err)
	}
	if len(sum) != len(full) {
		t.Fatalf("summary len = %d, want %d", len(sum), len(full))
	}
	for i := range full {
		want := full[i]
		want.Tunnels = []VXLANTunnelDTO{}
		want.VNIs = []VXLANVNIDTO{}
		if len(sum[i].Tunnels) != 0 || len(sum[i].VNIs) != 0 {
			t.Fatalf("summary[%d] expected empty tunnels and vnis, got tunnels=%d vnis=%d", i, len(sum[i].Tunnels), len(sum[i].VNIs))
		}
		got := sum[i]
		if got.Tunnels == nil {
			got.Tunnels = []VXLANTunnelDTO{}
		}
		if got.VNIs == nil {
			got.VNIs = []VXLANVNIDTO{}
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("summary[%d] mismatch:\n got=%+v\nwant=%+v", i, got, want)
		}
	}

	code, body = get(t, h, "/api/v1/vxlan?include_tunnels=false")
	if code != http.StatusOK {
		t.Fatalf("/api/v1/vxlan?include_tunnels=false: code=%d body=%s", code, body)
	}
	var noTuns []VXLANStateDTO
	if err := json.Unmarshal([]byte(body), &noTuns); err != nil {
		t.Fatalf("decode include_tunnels=false VXLAN: %v", err)
	}
	if len(noTuns) != len(full) {
		t.Fatalf("include_tunnels=false len = %d, want %d", len(noTuns), len(full))
	}
	for i := range full {
		want := full[i]
		want.Tunnels = []VXLANTunnelDTO{}
		if len(noTuns[i].Tunnels) != 0 || len(noTuns[i].VNIs) != len(full[i].VNIs) {
			t.Fatalf("noTuns[%d] expected empty tunnels and full vnis, got tunnels=%d vnis=%d", i, len(noTuns[i].Tunnels), len(noTuns[i].VNIs))
		}
		if !reflect.DeepEqual(noTuns[i], want) {
			t.Fatalf("noTuns[%d] mismatch:\n got=%+v\nwant=%+v", i, noTuns[i], want)
		}
	}

	code, body = get(t, h, "/api/v1/vxlan?summary=true&include_tunnels=true")
	if code != http.StatusOK {
		t.Fatalf("summary precedence: code=%d body=%s", code, body)
	}
	var sumPrec []VXLANStateDTO
	if err := json.Unmarshal([]byte(body), &sumPrec); err != nil || len(sumPrec) != 2 || len(sumPrec[0].Tunnels) != 0 || len(sumPrec[0].VNIs) != 0 {
		t.Fatalf("summary precedence = %+v err=%v", sumPrec, err)
	}

	code, body = get(t, h, "/api/v1/vxlan?devices=eos1&include_tunnels=false")
	if code != http.StatusOK {
		t.Fatalf("filtered no-tunnels: code=%d body=%s", code, body)
	}
	var devNoTuns []VXLANStateDTO
	if err := json.Unmarshal([]byte(body), &devNoTuns); err != nil {
		t.Fatalf("decode filtered no-tunnels VXLAN: %v", err)
	}
	if len(devNoTuns) != 1 || devNoTuns[0].Device != "eos1" || len(devNoTuns[0].Tunnels) != 0 || len(devNoTuns[0].VNIs) != 4 {
		t.Fatalf("filtered no-tunnels = %+v", devNoTuns)
	}

	code, body = get(t, h, "/api/v1/vxlan?devices=nonexistent")
	if code != http.StatusOK || strings.TrimSpace(body) != "[]" {
		t.Fatalf("nonexistent device filter = (%d, %q), want (200, [])", code, body)
	}
}

func TestREST_BGPNeighbors_FilterAndSummary(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{Name: "rt1", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainBGP}})
	st.AddDevice(state.Device{Name: "rt2", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainBGP}})
	st.AddDevice(state.Device{Name: "nobgp", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainInterface}})

	t1 := t0.Add(10 * time.Second)
	t2 := t0.Add(20 * time.Second)
	inet := &semantic.Scope{NetworkInstance: "INTERNET"}
	inetV4 := &semantic.Scope{NetworkInstance: "INTERNET", AFI: "IPV4_UNICAST"}
	inetV6 := &semantic.Scope{NetworkInstance: "INTERNET", AFI: "IPV6_UNICAST"}
	vrfA := &semantic.Scope{NetworkInstance: "VRF_A"}
	vrfAV4 := &semantic.Scope{NetworkInstance: "VRF_A", AFI: "IPV4_UNICAST"}

	st.SetStream("rt1", semantic.DomainBGP, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.1", Field: semantic.BGPNotificationsReceived, Uint: 2, RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.1", Field: semantic.BGPNotificationsSent, Uint: 1, RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.1", Field: semantic.BGPQueueInput, Uint: 5, RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.1", Field: semantic.BGPQueueOutput, Uint: 7, RecvTS: t0, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.1", Field: semantic.BGPPrefixesReceived, Uint: 100, RecvTS: t0, Extra: inetV4},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.1", Field: semantic.BGPPrefixesAccepted, Uint: 90, RecvTS: t0, Extra: inetV4},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.1", Field: semantic.BGPPrefixesInstalled, Uint: 80, RecvTS: t0, Extra: inetV4},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.1", Field: semantic.BGPPrefixesSent, Uint: 10, RecvTS: t0, Extra: inetV4},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.2", Field: semantic.BGPSessionState, Str: "IDLE", RecvTS: t1, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.2", Field: semantic.BGPNotificationsReceived, Uint: 3, RecvTS: t1, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.2", Field: semantic.BGPQueueOutput, Uint: 4, RecvTS: t1, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "198.51.100.2", Field: semantic.BGPPrefixesReceived, Uint: 50, RecvTS: t1, Extra: inetV6},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "10.0.0.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t2, Extra: vrfA},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "10.0.0.1", Field: semantic.BGPPrefixesReceived, Uint: 25, RecvTS: t2, Extra: vrfAV4},
		{Domain: semantic.DomainBGP, Device: "rt1", NeighborKey: "10.0.0.1", Field: semantic.BGPPrefixesSent, Uint: 5, RecvTS: t2, Extra: vrfAV4},
	})
	st.SetStream("rt1", semantic.DomainBGP, gnmi.StreamSynced, nil, t2)

	st.SetStream("rt2", semantic.DomainBGP, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainBGP, Device: "rt2", NeighborKey: "203.0.113.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t1, Extra: inet},
		{Domain: semantic.DomainBGP, Device: "rt2", NeighborKey: "203.0.113.1", Field: semantic.BGPPrefixesReceived, Uint: 0, RecvTS: t1, Extra: inetV4},
		{Domain: semantic.DomainBGP, Device: "rt2", NeighborKey: "203.0.113.2", Field: semantic.BGPPeerAS, Uint: 65002, RecvTS: t1, Extra: inet},
	})
	st.SetStream("rt2", semantic.DomainBGP, gnmi.StreamSynced, nil, t1)

	h := NewREST(st, "1.2.3", nil, nil)

	// Default returns all 5 neighbors.
	code, body := get(t, h, "/api/v1/bgp/neighbors")
	if code != http.StatusOK {
		t.Fatalf("/api/v1/bgp/neighbors: code=%d body=%s", code, body)
	}
	var all []BGPNeighborDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 5 {
		t.Fatalf("default BGP neighbors = len %d err=%v, want 5", len(all), err)
	}

	// Filter by device and network_instance.
	code, body = get(t, h, "/api/v1/bgp/neighbors?devices=rt1&network_instance=INTERNET")
	if code != http.StatusOK {
		t.Fatalf("filtered BGP neighbors: code=%d body=%s", code, body)
	}
	var filtered []BGPNeighborDTO
	if err := json.Unmarshal([]byte(body), &filtered); err != nil || len(filtered) != 2 {
		t.Fatalf("filtered BGP neighbors = %+v err=%v, want 2", filtered, err)
	}
	for _, n := range filtered {
		if n.Device != "rt1" || n.NetworkInstance != "INTERNET" {
			t.Fatalf("unexpected neighbor in filtered result: %+v", n)
		}
	}

	// Filter by network_instance only.
	code, body = get(t, h, "/api/v1/bgp/neighbors?network_instance=INTERNET")
	if code != http.StatusOK {
		t.Fatalf("ni-only BGP neighbors: code=%d body=%s", code, body)
	}
	var byNI []BGPNeighborDTO
	if err := json.Unmarshal([]byte(body), &byNI); err != nil || len(byNI) != 4 {
		t.Fatalf("ni-only BGP neighbors = len %d err=%v, want 4", len(byNI), err)
	}

	// Filter by multiple devices and network_instance.
	code, body = get(t, h, "/api/v1/bgp/neighbors?devices=rt1,rt2&network_instance=VRF_A")
	if code != http.StatusOK {
		t.Fatalf("multi-device VRF_A BGP neighbors: code=%d body=%s", code, body)
	}
	var byMulti []BGPNeighborDTO
	if err := json.Unmarshal([]byte(body), &byMulti); err != nil || len(byMulti) != 1 || byMulti[0].NeighborAddress != "10.0.0.1" {
		t.Fatalf("multi-device VRF_A = %+v err=%v", byMulti, err)
	}

	code, body = get(t, h, "/api/v1/bgp/neighbors?devices=nonexistent")
	if code != http.StatusOK || strings.TrimSpace(body) != "[]" {
		t.Fatalf("nonexistent device BGP filter = (%d, %q), want (200, [])", code, body)
	}

	// Summary endpoint aggregates per-device counts matching full neighbor list.
	code, body = get(t, h, "/api/v1/bgp/summary")
	if code != http.StatusOK {
		t.Fatalf("/api/v1/bgp/summary: code=%d body=%s", code, body)
	}
	var summaries []struct {
		Device                string    `json:"device"`
		TelemetryState        string    `json:"telemetry_state"`
		PeerCount             int       `json:"peer_count"`
		EstablishedCount      int       `json:"established_count"`
		DownCount             int       `json:"down_count"`
		PrefixesReceived      *uint64   `json:"prefixes_received"`
		PrefixesAccepted      *uint64   `json:"prefixes_accepted"`
		PrefixesInstalled     *uint64   `json:"prefixes_installed"`
		PrefixesSent          *uint64   `json:"prefixes_sent"`
		NotificationsReceived *uint64   `json:"notifications_received"`
		NotificationsSent     *uint64   `json:"notifications_sent"`
		QueueInput            *uint64   `json:"queue_input"`
		QueueOutput           *uint64   `json:"queue_output"`
		LastUpdate            time.Time `json:"last_update"`
	}
	if err := json.Unmarshal([]byte(body), &summaries); err != nil {
		t.Fatalf("decode BGP summary: %v (body=%s)", err, body)
	}
	if len(summaries) != 2 || summaries[0].Device != "rt1" || summaries[1].Device != "rt2" {
		t.Fatalf("summaries = %+v, want [rt1, rt2]", summaries)
	}
	s1 := summaries[0]
	if s1.TelemetryState != "LIVE" || s1.PeerCount != 3 || s1.EstablishedCount != 2 || s1.DownCount != 1 ||
		s1.PrefixesReceived == nil || *s1.PrefixesReceived != 175 ||
		s1.PrefixesAccepted == nil || *s1.PrefixesAccepted != 90 ||
		s1.PrefixesInstalled == nil || *s1.PrefixesInstalled != 80 ||
		s1.PrefixesSent == nil || *s1.PrefixesSent != 15 ||
		s1.NotificationsReceived == nil || *s1.NotificationsReceived != 5 ||
		s1.NotificationsSent == nil || *s1.NotificationsSent != 1 ||
		s1.QueueInput == nil || *s1.QueueInput != 5 ||
		s1.QueueOutput == nil || *s1.QueueOutput != 11 ||
		!s1.LastUpdate.Equal(t2) {
		t.Fatalf("rt1 summary mismatch: %+v", s1)
	}
	s2 := summaries[1]
	if s2.TelemetryState != "LIVE" || s2.PeerCount != 2 || s2.EstablishedCount != 1 || s2.DownCount != 1 ||
		s2.PrefixesReceived == nil || *s2.PrefixesReceived != 0 ||
		s2.PrefixesAccepted != nil || s2.PrefixesInstalled != nil || s2.PrefixesSent != nil ||
		s2.NotificationsReceived != nil || s2.NotificationsSent != nil ||
		s2.QueueInput != nil || s2.QueueOutput != nil ||
		!s2.LastUpdate.Equal(t1) {
		t.Fatalf("rt2 summary mismatch: %+v", s2)
	}

	// Verify omitempty on nil sums in rt2 JSON object.
	var rawSums []map[string]any
	if err := json.Unmarshal([]byte(body), &rawSums); err != nil {
		t.Fatal(err)
	}
	for _, omitted := range []string{"prefixes_accepted", "prefixes_installed", "prefixes_sent", "notifications_received", "notifications_sent", "queue_input", "queue_output"} {
		if _, ok := rawSums[1][omitted]; ok {
			t.Errorf("rt2 summary unexpectedly contains %q: %v", omitted, rawSums[1])
		}
	}
	if got, ok := rawSums[1]["prefixes_received"]; !ok || got != float64(0) {
		t.Errorf("rt2 summary prefixes_received = (%v, %v), want (0, true)", got, ok)
	}

	// Empty fleet returns [] (never null).
	emptyH := NewREST(state.New(state.Options{StaleAfter: 5 * time.Second}, nil), "1.2.3", nil, nil)
	code, body = get(t, emptyH, "/api/v1/bgp/summary")
	if code != http.StatusOK || strings.TrimSpace(body) != "[]" {
		t.Fatalf("empty /api/v1/bgp/summary = (%d, %q), want (200, [])", code, body)
	}
}

func TestParseDeviceFilter_handlesWhitespaceAndRepeatedParams(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/v1/evpn?devices=%20rt1%20,%20,rt2&devices=rt3", nil)
	got := parseDeviceFilter(req)
	want := map[string]struct{}{"rt1": {}, "rt2": {}, "rt3": {}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("parseDeviceFilter = %v, want %v", got, want)
	}
	if f := parseDeviceFilter(httptest.NewRequest(http.MethodGet, "/api/v1/evpn?devices=,%20,", nil)); f != nil {
		t.Fatalf("parseDeviceFilter(empty items) = %v, want nil", f)
	}
}

func TestWriteJSON_poolReusesNormalAndDropsOversized(t *testing.T) {
	// One P and a pool emptied before the stale buffer goes in: writeJSON can then
	// only get that buffer or a new one, also under -race, where Put drops items.
	procs := runtime.GOMAXPROCS(1)
	t.Cleanup(func() { runtime.GOMAXPROCS(procs) })

	// Ensure oversized (> 2 MiB) payloads do not leave huge buffers in jsonBufPool.
	big := map[string]string{"blob": strings.Repeat("a", maxPooledJSONBufCap+1024)}
	rec := httptest.NewRecorder()
	writeJSON(rec, http.StatusOK, big)
	if rec.Code != http.StatusOK {
		t.Fatalf("big writeJSON status = %d, want 200", rec.Code)
	}
	if b := jsonBufPool.Get().(*bytes.Buffer); b.Cap() > maxPooledJSONBufCap {
		t.Fatalf("oversized buffer (cap=%d > %d) retained in jsonBufPool", b.Cap(), maxPooledJSONBufCap)
	} else {
		jsonBufPool.Put(b)
	}

	// Normal-sized buffer placed in pool should be reused and reset before/after writeJSON.
	norm := bytes.NewBuffer(make([]byte, 0, 4096))
	norm.WriteString("stale")
	runtime.GC() // a pool gives up its items over two collections
	runtime.GC()
	jsonBufPool.Put(norm)
	rec = httptest.NewRecorder()
	writeJSON(rec, http.StatusOK, map[string]string{"ok": "yes"})
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"ok":"yes"}` {
		t.Fatalf("normal writeJSON = (%d, %q)", rec.Code, rec.Body.String())
	}
	if got := jsonBufPool.Get().(*bytes.Buffer); got.Len() != 0 || got.Cap() > maxPooledJSONBufCap {
		t.Fatalf("pooled buffer after writeJSON: len=%d cap=%d, want len=0 cap<=%d", got.Len(), got.Cap(), maxPooledJSONBufCap)
	} else {
		jsonBufPool.Put(got)
	}
}
