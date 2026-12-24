package semantic

import (
	"fmt"
	"sort"
	"strings"
)

// Metric describes one semantic metric consumers can ask for.
type Metric struct {
	Name        string `json:"name"`
	Domain      Domain `json:"domain"`
	Kind        string `json:"kind"` // gauge, state, object
	Unit        string `json:"unit"`
	Description string `json:"description"`
}

// Metrics is the v1 registry. Names are the public contract used by the
// WebSocket subscribe filter and /api/v1/metrics.
var Metrics = []Metric{
	{"interface.state", DomainInterface, "state", "enum", "Operational status as reported by the device (UP, DOWN, NOT_PRESENT, ...)"},
	{"interface.speed", DomainInterface, "gauge", "bits_per_second", "Interface capacity derived from the negotiated or configured port speed"},
	{"interface.rx_bps", DomainInterface, "gauge", "bits_per_second", "Received bits per second, derived from in-octets"},
	{"interface.tx_bps", DomainInterface, "gauge", "bits_per_second", "Transmitted bits per second, derived from out-octets"},
	{"interface.rx_utilization", DomainInterface, "gauge", "percent", "rx_bps as a percentage of capacity; null when capacity is unknown"},
	{"interface.tx_utilization", DomainInterface, "gauge", "percent", "tx_bps as a percentage of capacity; null when capacity is unknown"},
	{"interface.rx_pps", DomainInterface, "gauge", "packets_per_second", "Received packets per second"},
	{"interface.tx_pps", DomainInterface, "gauge", "packets_per_second", "Transmitted packets per second"},
	{"interface.rx_errors_rate", DomainInterface, "gauge", "errors_per_second", "Input errors per second"},
	{"interface.tx_errors_rate", DomainInterface, "gauge", "errors_per_second", "Output errors per second"},
	{"interface.rx_discards_rate", DomainInterface, "gauge", "discards_per_second", "Input discards per second"},
	{"interface.tx_discards_rate", DomainInterface, "gauge", "discards_per_second", "Output discards per second"},
	{"interface.rx_fcs_errors_rate", DomainInterface, "gauge", "errors_per_second", "Input FCS errors per second"},
	{"interface.rx_unicast_pps", DomainInterface, "gauge", "packets_per_second", "Received unicast packets per second"},
	{"interface.tx_unicast_pps", DomainInterface, "gauge", "packets_per_second", "Transmitted unicast packets per second"},
	{"interface.rx_multicast_pps", DomainInterface, "gauge", "packets_per_second", "Received multicast packets per second"},
	{"interface.tx_multicast_pps", DomainInterface, "gauge", "packets_per_second", "Transmitted multicast packets per second"},
	{"interface.rx_broadcast_pps", DomainInterface, "gauge", "packets_per_second", "Received broadcast packets per second"},
	{"interface.tx_broadcast_pps", DomainInterface, "gauge", "packets_per_second", "Transmitted broadcast packets per second"},
	{"interface.rx_pause_pps", DomainInterface, "gauge", "packets_per_second", "Received pause frames per second"},
	{"interface.tx_pause_pps", DomainInterface, "gauge", "packets_per_second", "Transmitted pause frames per second"},
	{"interface.description", DomainInterface, "state", "text", "Interface description as configured on the device; null when none"},
	{"interface.mtu", DomainInterface, "gauge", "bytes", "Interface MTU as reported by the device (EOS 4.34.0F reports 0)"},
	{"interface.type", DomainInterface, "state", "enum", "IANA interface type (ethernetCsmacd, ieee8023adLag, ...)"},
	{"interface.carrier_transitions", DomainInterface, "counter", "count", "Cumulative link up/down transitions reported by the device"},
	{"interface.aggregate_id", DomainInterface, "state", "text", "Parent LAG bundle interface name when this port is a bundle member"},
	{"interface.lag", DomainInterface, "object", "lag", "LAG bundle state (type, speed, min_links, members, active_members, degraded)"},
	{"interface.lacp", DomainInterface, "object", "lacp", "LACP member state (bundle, sync_state, activity, collecting, distributing)"},
	{"lldp.neighbor", DomainLLDP, "object", "neighbor", "LLDP neighbor identity (chassis and port IDs) and descriptions"},
	{"lldp.neighbor_state", DomainLLDP, "state", "enum", "PRESENT while the neighbor is seen, REMOVED after it disappears"},
	{"optics.transceiver", DomainOptics, "object", "transceiver", "Transceiver identity and per-lane optical readings"},
	{"optics.present", DomainOptics, "state", "boolean", "Whether a transceiver is present in the port"},
	{"isis.adjacency", DomainISIS, "object", "adjacency", "IS-IS adjacency identity and state (type, neighbor addresses, area addresses, up-since)"},
	{"isis.adjacency_state", DomainISIS, "state", "enum", "Device-reported adjacency state (UP, INIT, ...); REMOVED after it disappears"},
	{"bfd.session", DomainBFD, "object", "session", "BFD peer session state, diagnostics, failure transitions and subscribed protocols"},
	{"bfd.session_state", DomainBFD, "state", "enum", "Device-reported BFD session state (UP, DOWN, INIT, ADMIN_DOWN); REMOVED after it disappears"},
	{"hardware.psu", DomainHardware, "object", "psu", "Power supply operational status, capacity, power draw, voltage, and fault state"},
	{"hardware.fan", DomainHardware, "object", "fan", "Chassis and PSU fan operational status, speed (RPM), and fault state"},
	{"hardware.temperature", DomainHardware, "object", "temperature", "Chassis and board temperature sensor readings and thermal alarms"},
	{"ospf.adjacency", DomainOSPF, "object", "adjacency", "OSPFv2 adjacency identity and state (area, neighbor router-id, state, state changes, up-since)"},
	{"ospf.adjacency_state", DomainOSPF, "state", "enum", "Device-reported OSPF adjacency state (FULL, TWO_WAY, INIT, ...); REMOVED after it disappears"},
	{"bgp.neighbor", DomainBGP, "object", "neighbor", "BGP neighbor session state, transitions, message counters, queues, and per-AFI/SAFI prefixes"},
	{"bgp.peer_group", DomainBGP, "object", "peer_group", "BGP peer-group identity, interfaces, and per-AFI/SAFI prefix counts"},
	{"lsdb.topology", DomainLSDB, "object", "topology", "Joined IS-IS link-state database topology (sources, nodes, SRGB/SIDs, and links)"},
	{"alarms.alarm", DomainAlarms, "object", "alarm", "Active and recently cleared device system alarm record (id, resource, severity, text, type_id, time_created)"},
	{"alarms.alarm_state", DomainAlarms, "state", "enum", "Device alarm lifecycle state (ACTIVE or CLEARED)"},
	{"resources.cpu", DomainResources, "object", "cpu", "Device and component CPU utilization (aggregate, per-core, and per-component instant/avg/min/max)"},
	{"resources.memory", DomainResources, "object", "memory", "Device physical, reserved, used, and free memory and utilization percentage"},
	{"ntp.state", DomainNTP, "object", "ntp", "Device NTP synchronization state, stratum, clock offset, and configured/active NTP servers"},
	{"qos.queue", DomainQoS, "object", "queue", "Per-interface QoS output queue counters, drop rates, ECN markings, and buffer depth"},
	{"qos.pfc", DomainQoS, "object", "pfc", "Per-interface, per-priority PFC pause counters, rates, and watchdog transitions"},
	{"pipeline.drops", DomainPipeline, "object", "drops", "Per-ASIC/NPU pipeline drop, error, control-plane, and fabric counters and rates"},
	{"pipeline.resources", DomainPipeline, "object", "resources", "Per-ASIC/NPU forwarding table, TCAM, and NPU memory utilization"},
	{"forwarding.summary", DomainForwarding, "object", "summary", "Device forwarding summary (VRF count, aggregate AFT/FIB route and next-hop counts, sync status, FIB anomalies)"},
	{"forwarding.vrf", DomainForwarding, "object", "vrf", "Per-VRF/network-instance operational state, AFT sync status, and AFT/FIB summary counts"},
	{"evpn.instance", DomainEVPN, "object", "instance", "EVPN instance (EVI) VNI/VLAN/VRF bindings, RD/RTs, and state (summary route/MAC counts when reported via OpenConfig; not subscribed on EOS native)"},
	{"evpn.esi", DomainEVPN, "object", "esi", "EVPN Ethernet Segment (ESI) operational state, DF election, redundancy mode, and interface (OpenConfig only; not subscribed on EOS native)"},
	{"vxlan.tunnel", DomainVXLAN, "object", "tunnel", "VXLAN VTI tunnel interface operational state, source interface/VTEP, UDP port, and remote VTEP count"},
	{"vxlan.vni", DomainVXLAN, "object", "vni", "VXLAN L2 (VLAN) and L3 (VRF) VNI mappings (per-VNI operational state only when reported; omitted on EOS Sysdb)"},
}

// Lookup finds a metric by name.
func Lookup(name string) (Metric, bool) {
	for _, m := range Metrics {
		if m.Name == name {
			return m, true
		}
	}
	return Metric{}, false
}

// Expand resolves names and "domain.*" wildcards into concrete metric names.
func Expand(names []string) ([]string, error) {
	set := map[string]bool{}
	for _, n := range names {
		if domain, ok := strings.CutSuffix(n, ".*"); ok {
			matched := false
			for _, m := range Metrics {
				if string(m.Domain) == domain {
					set[m.Name] = true
					matched = true
				}
			}
			if !matched {
				return nil, fmt.Errorf("unknown metric domain %q", domain)
			}
			continue
		}
		if _, ok := Lookup(n); !ok {
			return nil, fmt.Errorf("unknown metric %q", n)
		}
		set[n] = true
	}
	out := make([]string, 0, len(set))
	for n := range set {
		out = append(out, n)
	}
	sort.Strings(out)
	return out, nil
}
