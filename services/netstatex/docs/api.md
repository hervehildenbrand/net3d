# NetStateX API (v1)

All endpoints are read-only and return `application/json`. The API exposes only
normalized state: no gNMI paths, no vendor structures. Field names are a contract;
new fields may be added, existing ones are not renamed or removed within `/api/v1`.

Null means **unknown** (no sample yet, stale telemetry, unsupported on the platform).
Zero means the device reported zero. See [Enumerations](#enumerations) for valid
values of state fields.

## Endpoints

| Method | Path | Returns |
|--------|------|---------|
| GET | `/api/v1/health` | process health and device counts |
| GET | `/api/v1/stats` | collector process, Go runtime, engine counters, entity counts, and per-device rollups |
| GET | `/api/v1/metrics` | the semantic metric registry (names, units, descriptions) |
| GET | `/api/v1/devices` | `[Device]` |
| GET | `/api/v1/devices/{device}` | `Device` |
| GET | `/api/v1/devices/{device}/interfaces` | `[Interface]` sorted by name |
| GET | `/api/v1/devices/{device}/interfaces/{interface}` | `Interface` |
| GET | `/api/v1/devices/{device}/interfaces/{interface}/lldp` | `[Neighbor]` on that local interface |
| GET | `/api/v1/devices/{device}/lldp` | `[Neighbor]` of the device |
| GET | `/api/v1/lldp` | `[Neighbor]` across devices |
| GET | `/api/v1/devices/{device}/interfaces/{interface}/optics` | `Optic` on that interface |
| GET | `/api/v1/devices/{device}/optics` | `[Optic]` of the device |
| GET | `/api/v1/optics` | `[Optic]` across devices |
| GET | `/api/v1/links` | `[Link]`: LLDP adjacencies joined across monitored devices, sorted by `a.device`, then `a.interface` |
| GET | `/api/v1/devices/{device}/isis/adjacencies` | `[ISISAdjacency]` of the device |
| GET | `/api/v1/isis/adjacencies` | `[ISISAdjacency]` across devices |
| GET | `/api/v1/isis/topology` | `{sources, nodes, links}`, joined from every device's IS-IS LSDB, see [IS-IS topology](#is-is-topology) |
| GET | `/api/v1/devices/{device}/ospf/adjacencies` | `[OSPFAdjacency]` of the device |
| GET | `/api/v1/ospf/adjacencies` | `[OSPFAdjacency]` across devices |
| GET | `/api/v1/devices/{device}/bgp/neighbors` | `[BGPNeighbor]` of the device (requires `bgp: true` or `domains.bgp.enabled: true`) |
| GET | `/api/v1/bgp/neighbors?devices=A,B&network_instance=X` | `[BGPNeighbor]` across devices, see [Filters](#filters) |
| GET | `/api/v1/bgp/summary` | `[BGPDeviceSummary]`: neighbor counts and totals per device, see [BGP summary](#bgp-summary) |
| GET | `/api/v1/devices/{device}/bgp/peer-groups` | `[BGPPeerGroup]` of the device (with per-AFI prefix totals and network-instance interfaces) |
| GET | `/api/v1/bgp/peer-groups` | `[BGPPeerGroup]` across devices |
| GET | `/api/v1/devices/{device}/bfd/sessions` | `[BFDSession]` of the device |
| GET | `/api/v1/bfd/sessions` | `[BFDSession]` across devices |
| GET | `/api/v1/devices/{device}/alarms` | `[Alarm]` of the device (active-first, then severity and ID) |
| GET | `/api/v1/alarms` | `[Alarm]` across devices |
| GET | `/api/v1/devices/{device}/hardware` | `DeviceHardware` (PSUs, fans, chassis temperatures, and chassis/card/CPU modules) |
| GET | `/api/v1/hardware` | `[DeviceHardware]` across devices with hardware telemetry |
| GET | `/api/v1/devices/{device}/resources` | `DeviceResources` (CPU cores, component CPUs, rolled-up memory, and IOS-XR node memory) |
| GET | `/api/v1/resources` | `[DeviceResources]` across devices with CPU/memory telemetry |
| GET | `/api/v1/devices/{device}/ntp` | `DeviceNTP` (sync state, stratum, offset, delays, and servers) |
| GET | `/api/v1/ntp` | `[DeviceNTP]` across devices with NTP telemetry |
| GET | `/api/v1/devices/{device}/qos` | `DeviceQoS` (output queues, drop rates, and PFC pause/watchdog state; 404 if domain disabled) |
| GET | `/api/v1/devices/{device}/interfaces/{interface}/qos` | `InterfaceQoS` (queues and PFC entries for one interface) |
| GET | `/api/v1/qos` | `[DeviceQoS]` across devices with QoS telemetry |
| GET | `/api/v1/devices/{device}/pipeline` | `DevicePipeline` (per-ASIC/NPU drop/error/control-plane counters and table/memory utilization; 404 if domain disabled) |
| GET | `/api/v1/pipeline` | `[DevicePipeline]` across devices with pipeline telemetry |
| GET | `/api/v1/devices/{device}/forwarding` | `DeviceForwarding` (VRF inventory, AFT sync state, route/next-hop summaries, and FIB anomalies; 404 if domain disabled) |
| GET | `/api/v1/forwarding` | `[DeviceForwarding]` across devices with forwarding telemetry |
| GET | `/api/v1/devices/{device}/evpn` | `DeviceEVPN` (EVPN instances, VXLAN enable flag, L2/L3 VNI counts, MAC/IP & Type-2/3/5 totals, ESIs; 404 if domain disabled) |
| GET | `/api/v1/evpn?devices=A,B&summary=true` | `[DeviceEVPN]` across devices with EVPN telemetry, see [Filters](#filters) |
| GET | `/api/v1/devices/{device}/vxlan` | `DeviceVXLAN` (VTI tunnel state, source VTEP, deduplicated L2/L3 VNIs, remote VTEPs; 404 if domain disabled) |
| GET | `/api/v1/vxlan?devices=A,B&summary=true&include_tunnels=false` | `[DeviceVXLAN]` across devices with VXLAN telemetry, see [Filters](#filters) |
| GET | `/api/v1/events?since=N&device=X&limit=L` | recent state transitions (or `?tail=1&device=X&limit=L` for newest entries), see [Events](#events) |
| WS | `/api/v1/stream` | WebSocket upgrade, see [WebSocket stream](#websocket-stream) |
| GET | `/ready` | orchestration readiness, 503 until the first device syncs |
| GET | `/metrics` | Prometheus exposition, see [configuration.md](configuration.md#prometheus) |

Interface names are used exactly as the device reports them (`Ethernet49/1`,
`et-0/0/0`, `HundredGigE0/0/0/0`). Percent-encode the slash in the path:
`/api/v1/devices/lab-arista/interfaces/Ethernet49%2F1`.

### Filters

All filters are optional; without them the full answer is returned.

| Parameter | Endpoints | Effect |
|-----------|-----------|--------|
| `devices` | `/api/v1/bgp/neighbors`, `/api/v1/evpn`, `/api/v1/vxlan` | Only these devices: comma-separated names, repeated parameters, or both (`devices=a,b&devices=c`). Exact match. Unknown names are ignored, so a list of only unknown names returns `[]`; an empty value means all devices. |
| `network_instance` | `/api/v1/bgp/neighbors` | Only neighbors in this network instance. Exact match; empty means all. |
| `summary` | `/api/v1/evpn`, `/api/v1/vxlan` | `true` returns `instances` (EVPN) or `tunnels` and `vnis` (VXLAN) as `[]`. All counts, `esis` and `remote_vteps` stay. Any other value is ignored. |
| `include_tunnels` | `/api/v1/vxlan` | `false` returns `tunnels` as `[]` and keeps `vnis`. Default `true`; any other value is ignored, and `summary=true` always drops them. |

## Interface

```json
{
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
  "rx_unicast_packets": 1200, "tx_unicast_packets": 900,
  "rx_multicast_packets": 60, "tx_multicast_packets": 35,
  "rx_broadcast_packets": 30, "tx_broadcast_packets": 10,
  "rx_pause_packets": 0, "tx_pause_packets": 0,
  "carrier_transitions": 2,
  "rx_bps": 3700000, "tx_bps": 1200000,
  "rx_utilization": 0.37, "tx_utilization": 0.12,
  "rx_pps": 1280, "tx_pps": 940,
  "rx_errors_rate": null, "tx_errors_rate": null,
  "rx_discards_rate": null, "tx_discards_rate": null,
  "rx_fcs_errors_rate": null,
  "rx_unicast_pps": 1190, "tx_unicast_pps": 895,
  "rx_multicast_pps": 60, "tx_multicast_pps": 35,
  "rx_broadcast_pps": 30, "tx_broadcast_pps": 10,
  "rx_pause_pps": 0, "tx_pause_pps": 0,
  "last_update": "2026-09-02T00:00:01.01Z",
  "device_timestamp": "2026-09-02T00:00:01Z"
}
```

(values illustrative; they come from the contract test's fixture store, not from a capture)

- `oper_state` / `admin_state`: the OpenConfig enum as reported (`UP`, `DOWN`, `TESTING`, `UNKNOWN`, `DORMANT`, `NOT_PRESENT`, `LOWER_LAYER_DOWN`).
- `description` is the text configured on the device, `null` when there is none. `if_type` is the IANA interface type with the module prefix removed (`ethernetCsmacd`, `ieee8023adLag`, `softwareLoopback`); it is not called `type` because the WebSocket envelope already uses that key for the message kind. `mtu` is what the device reports: EOS 4.34.0F reports 0 on every port.
- `carrier_transitions` is the device's cumulative link up/down count. It is a raw counter, like `rx_octets`; a flap is a change in it, and NetStateX does not derive a rate from it.
- `telemetry_state`: `LIVE` (updates arriving), `STALE` (data was received before but stopped, or the stream dropped), `UNKNOWN` (never received). Every leaf for the interface counts toward this, so the 30 s description/mtu/type samples keep an interface `LIVE` even while its counters are silent. An interface that never carries a counter (an EOS `Vlan`, every `juniper-junos-acx` port) has no arrival of its own after a stall, so it returns to `LIVE` with its interface domain.
- `rate_state`: `INITIALIZING` (waiting for a second counter sample), `OK`, `STALE` (rates were nulled because telemetry went stale), `UNSUPPORTED` (the platform exports no counters for this port: the ACX5448's physical ports; rates and utilization stay null for good while status, speed and `capacity_bps` are live).
- `rx_utilization` / `tx_utilization` are percentages of `capacity_bps` (0–100 scale, so `0.37` means 0.37 %); null when capacity is unknown. Prometheus exports these as `*_utilization_ratio` in 0–1 scale.
- `last_update` is the collector's receive time of the latest observation; `device_timestamp` is the device's own clock and may be skewed, by many minutes on a device without NTP. Staleness is judged on collector receive time: at the domain level (any update from the device's interface stream), or per-interface when the platform adapter enables it (each interface has its own `last_update`). Per-interface staleness is on for EOS, IOS XR and `openconfig`; off for Junos and Evolved, where zero suppression makes a silent port normal.
- Counters (`rx_octets`, `tx_octets`, `rx_packets`, `tx_packets`, `rx_errors`, `tx_errors`, `rx_discards`, `tx_discards`, `rx_fcs_errors`, `rx_unicast_packets`, `tx_unicast_packets`, `rx_multicast_packets`, `tx_multicast_packets`, `rx_broadcast_packets`, `tx_broadcast_packets`, `rx_pause_packets`, `tx_pause_packets`) are the raw cumulative values; rates (`rx_bps`, `tx_bps`, `rx_pps`, `tx_pps`, `rx_errors_rate`, `tx_errors_rate`, `rx_discards_rate`, `tx_discards_rate`, `rx_fcs_errors_rate`, `rx_unicast_pps`, `tx_unicast_pps`, `rx_multicast_pps`, `tx_multicast_pps`, `rx_broadcast_pps`, `tx_broadcast_pps`, `rx_pause_pps`, `tx_pause_pps`) are derived from consecutive samples using device timestamps for the delta. `rx_pause_packets` and `tx_pause_packets` read both OpenConfig `state/counters/{in,out}-pause-pkts` and `ethernet/state/counters/{in,out}-mac-pause-frames` (`juniper-junos-evo` excludes rejected `state/counters/*-pause-pkts` and uses the `ethernet` pause frames instead). Prometheus exports every counter (`network_interface_*_total`) and rate (`network_interface_*_per_second`, `network_interface_*_bits_per_second`, `network_interface_*_utilization_ratio`) with labels `device`, `interface`.

### LAG bundles and members

Three more keys appear only when the device reports them; unlike the fields above
they are omitted, not `null`, when unknown. A bundle carries `lag`, a member port
carries `aggregate_id` and `lacp`:

```json
{"interface": "Port-Channel11", "if_type": "ieee8023adLag", "capacity_bps": 50000000000,
 "lag": {"type": "LACP", "speed_bps": 50000000000, "min_links": 1,
         "members": ["Ethernet1", "Ethernet2"], "active_members": 2, "degraded": false}, ...}

{"interface": "Ethernet1", "aggregate_id": "Port-Channel11",
 "lacp": {"bundle": "Port-Channel11", "sync_state": "IN_SYNC", "activity": "ACTIVE",
          "collecting": true, "distributing": true}, ...}
```

- `aggregate_id`: the bundle this port belongs to, from `ethernet/state/aggregate-id` (not subscribed on `juniper-junos` and `juniper-junos-acx`, whose 23.4 rejects the path; their members are known through `lacp.bundle`).
- `lag.type` is the OpenConfig `lag-type` (`LACP`, `STATIC`); `lag.speed_bps` is `aggregation/state/lag-speed` converted from Mbps, and becomes the bundle's `capacity_bps`, so utilization works on bundles. `speed_bps`, `min_links` and `type` are `null` until reported.
- `lag.members` is sorted, the union of the bundle's own `member` list and every port whose `aggregate_id` or `lacp.bundle` names the bundle (EOS sends no `member` list). `active_members` counts the members that are `UP` and, when LACP reports on them, `IN_SYNC`, collecting and distributing.
- `lag.degraded` is `true` when the bundle is not admin `DOWN` and either some member is inactive or `active_members` is below `min_links`.
- `lacp` is the member's state under `/lacp/interfaces/interface/members/member`: `bundle`, `sync_state` (`IN_SYNC`, `OUT_SYNC`), `activity` (`ACTIVE`, `PASSIVE`), `collecting`, `distributing`; a leaf not yet reported is `null`. Seven optional (`omitempty`) fields appear once reported by the device: `lacp_errors`, `lacp_rx_errors`, `lacp_tx_errors`, `actor_sync_transitions`, `partner_sync_transitions`, `selected` (normalizes Arista EOS `"selected"` / `"unselected"` / `"standby"` strings to boolean; standby reads as `false`), and `timeout`.
- On the WebSocket they are the metrics `interface.aggregate_id`, `interface.lag` and `interface.lacp`, sent under the same keys. Prometheus exports, per bundle (labels `device`, `interface`), `network_interface_lag_member_count`, `network_interface_lag_active_members`, `network_interface_lag_min_links` (absent until reported) and `network_interface_lag_degraded` (1 or 0).

## Neighbor

```json
{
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
}
```

- `neighbor_id` is `remote_chassis_id + "|" + remote_port_id`: protocol-level identifiers that survive device restarts and re-learning. System names are optional and non-unique, so they are never used as identity.
- `neighbor_state`: `PRESENT`, or `REMOVED` for a neighbor that disappeared (kept for `lldp_removed_retention`, default 10 minutes, then purged).
- A neighbor whose device stream dropped keeps its `neighbor_state` and shows `telemetry_state: "STALE"`. Loss of telemetry is never reported as loss of a neighbor.
- Several neighbors can exist on one local interface.
- `unstable` is `true` while the descriptive attributes (`remote_system_name`, `remote_system_description`, `remote_port_description`, `management_addresses`) keep flipping between two sets. The usual cause is two LLDP agents on one link that announce the same chassis and port id, typically a NIC's firmware next to the host's operating system: the device holds one entry and rewrites it on every frame from either. NetStateX flags the neighbour when an attribute returns to a value it left less than 5 minutes earlier, then holds the attributes whole, preferring the set that announces an IP management address (the host) over one that does not (the firmware). Further flips produce no `lldp_update` and no journal entry. After 5 minutes without a change from the device the flag clears and the attributes show what the device holds. `last_seen` keeps moving throughout. To list the affected ports: `jq '.[] | select(.unstable)'` on `/api/v1/lldp`; the fix belongs on the host (one LLDP agent per port).

## Optic

```json
{
  "device": "lab-arista", "interface": "Ethernet53", "present": true,
  "form_factor": "QSFP28", "vendor": "CISCO-PROLABS", "vendor_part": "QSFP-100G-SR4-S", "serial_no": "SN1", "ethernet_pmd": "ETH_100GBASE_SR4",
  "temperature_c": 34.5, "supply_voltage_v": 3.31,
  "fec_mode": "FEC_RS", "fec_status": "FEC_STATUS_LOCKED",
  "fec_corrected_bits": 128, "fec_uncorrectable_blocks": 0, "fault_condition": false,
  "thresholds": {
    "rx_high_alarm_dbm": 4.5, "rx_high_warn_dbm": 2.4,
    "rx_low_warn_dbm": -10.3, "rx_low_alarm_dbm": -13.3,
    "tx_high_alarm_dbm": 4.5, "tx_high_warn_dbm": 2.4,
    "tx_low_warn_dbm": -8.4, "tx_low_alarm_dbm": -11.4
  },
  "channels": [{"index": 0, "rx_power_dbm": -1.25, "tx_power_dbm": 0.5, "laser_bias_ma": 35.1, "rx_los": false, "tx_fault": false, "rx_cdr_lol": false}],
  "telemetry_state": "LIVE", "last_update": "2026-09-02T00:00:03Z"
}
```

(values illustrative; they come from contract/test shapes, not from a live capture)

- Module-level DOM, FEC, and threshold fields (`temperature_c`, `supply_voltage_v`, `fec_mode`, `fec_status`, `fec_corrected_bits`, `fec_uncorrectable_blocks`, `fault_condition`, `thresholds`) and extended per-lane fields (`rx_cdr_lol`, `rx_low_alarm`, `rx_low_warn`, `rx_high_alarm`, `rx_high_warn`, `tx_low_alarm`, `tx_low_warn`, `tx_high_alarm`, `tx_high_warn`, `fec_corrected_bits`, `fec_uncorrectable_blocks`) use `omitempty` and appear once reported.
- Platform sources differ:
  - `arista-eos`: subscribes to `/components/component/transceiver` as one container (EOS 4.28 rejects `/transceiver/thresholds`, while 4.32+ delivers identity, channels, and thresholds together).
  - `cisco-iosxr`: subscribes to 17 targeted paths under native `Cisco-IOS-XR-controller-optics-oper:optics-oper/optics-ports/optics-port/optics-info` (because OpenConfig `/components/component/transceiver` is empty on IOS XR 25.2.2), scaling `temperature` (`/100` to °C), `voltage` (`/100` to V), thresholds (`/10`), and lane readings (`/100`). `optics-alarm-info/{rx-los,tx-fault}/is-detected` maps module-level RX-LOS / TX-fault (`lane-alarm-info/*` is unmapped because IOS XR leaves it false on SFP+ under RX-LOS).
  - `juniper-junos` / `juniper-junos-evo`: pairs OpenConfig transceiver state/channels with native `/junos/system/linecard/optics` for EEPROM thresholds and per-lane alarm/warning flags (`juniper-junos-acx` omits `optics`).
- The component name equals the interface name on EOS 4.34.0F. On Junos and
  Evolved, transceiver component names (`FPC0:PIC0:PORT1:Xcvr0`) are resolved to
  interface names (`et-0/0/1`) using a port-triple mapping; on IOS XR 25.2.2,
  native `Optics0/0/0/3` controller names are resolved to their matching physical
  interface (`TenGigE0/0/0/3`, `GigabitEthernet0/0/0/3`, `HundredGigE0/0/0/3`).
  The optic is reported under its interface name when exactly one Ethernet
  interface matches the port suffix and no other present component resolves to
  the same port, and under the component name otherwise, so two components on
  one port never share a name (or a Prometheus label set).
- Only present modules are listed: an empty cage produces no `Optic` at all, not
  one with `present: false`.
- A lane reporting `-30.0` dBm on `rx_power_dbm` or `tx_power_dbm` is what the
  device reports for no light on that lane, not a decode failure.
- Prometheus exports port-level (`device`, `interface`) series `network_optic_present`, `network_optic_temperature_celsius`, `network_optic_supply_voltage_volts`, `network_optic_fec_corrected_bits_total`, and `network_optic_fec_uncorrectable_blocks_total`, plus per-lane (`device`, `interface`, `channel`) series `network_optic_rx_power_dbm`, `network_optic_tx_power_dbm`, `network_optic_laser_bias_ma`, `network_optic_rx_los`, `network_optic_tx_fault`, `network_optic_rx_cdr_lol`, and `network_optic_{rx,tx}_{low,high}_{alarm,warn}`.
- `optics` is a domain like `interface` and `lldp`: it has its own gNMI stream and
  its own entry in a device's `telemetry` health map (see Device, below).

## Links

```json
{
  "a": {"device": "lab-eos-03", "interface": "Ethernet49/1", "chassis_id": "00:00:5e:00:53:88", "system_name": "lab-eos-03"},
  "b": {"device": "lab-eos-04", "interface": "Ethernet49/1", "chassis_id": "00:00:5e:00:53:99", "port_id": "Ethernet49/1", "system_name": "lab-eos-04"},
  "state": "PRESENT", "confirmed": true, "last_seen": "2026-09-04T09:00:00Z"
}
```

A link is one LLDP adjacency as `a` sees it. `b.device` is set when the
neighbour's chassis id belongs to a monitored device, and `b.interface` when the
advertised port id is an interface name or when `b` sees `a` back, which also
makes the link `confirmed`. A confirmed pair appears once. When both ends
advertise a MAC address as port id, neither can name the other's interface, so
the adjacency is listed once from each side, unconfirmed; the chassis ids still
say it is one link. An unmonitored far end has `"device": null` and keeps its
chassis id, port id and system name. Nothing is matched by system name: names are
not identity. `state` is `REMOVED` for an adjacency that disappeared within
`lldp_removed_retention`.

Chassis ids are compared case-insensitively and with separators ignored, so a
platform that writes `0000.5e00.5388` joins one that writes
`00:00:5e:00:53:88`; the reported values are as each device advertised them.
Links are derived from the LLDP domain at read time: there is no links stream,
no `telemetry.links` entry and no `links.*` WebSocket metric.

## IS-IS adjacency

```json
{
  "device": "lab-mx204-01", "interface": "et-0/0/2.0", "level": 2, "system_id": "0000.0000.0001",
  "state": "UP", "type": "LEVEL_2",
  "neighbor_ipv4": "192.0.2.144", "neighbor_ipv6": null, "neighbor_hostname": "lab-rr-001",
  "area_addresses": ["49.0001"],
  "up_since": "2026-09-02T00:00:04Z",
  "telemetry_state": "LIVE", "last_update": "2026-09-02T00:00:04Z"
}
```

An adjacency is keyed by `(device, interface, level, system_id)`: the same
neighbour reached on two interfaces is two adjacencies. `state` is the
device-reported `adjacency-state` (`UP`, `INIT`, …), or `REMOVED` once it
disappears; it is hidden from these endpoints until the device has reported a
state at least once. A removed adjacency is kept for 10 minutes, then purged.
`up_since` comes from the device's `up-timestamp` whatever `state` is; it is null when
the device reports none or 0, and it is kept after `state` goes `REMOVED`.
`neighbor_hostname` is looked up by system-id from the LSDB topology (any
configured source), null when no source names it or none is configured.

## IS-IS topology

`/api/v1/isis/topology` joins the IS-IS LSDB across every device configured with
`isis_lsdb: true` (Junos and Evolved only, see [configuration.md](configuration.md#devices)).
It reports nodes and links from any level the sources' LSDB contains (Level 1 and/or
Level 2), with no filtering. It reports what the LSDB advertises, with nothing else
inferred. There is no per-device topology route, and query parameters such as
`?level=` are ignored: every read returns the whole topology, computed from one
consistent view of the sources. Nothing pushes topology changes; see
[integration.md](integration.md#polling-the-is-is-topology) for polling it.

```json
{
  "sources": [{"device": "lab-rr-001", "telemetry_state": "LIVE", "synced_at": "2026-09-25T00:00:01Z"}],
  "nodes": [{
    "level": 2, "system_id": "0000.0000.0002", "hostname": "node-02", "router_id": "192.0.2.128",
    "srgb": [{"base": 900000, "range": 65536}], "sr_flags": ["IPV4_MPLS"], "sr_algorithms": ["SPF", "STRICT_SPF"],
    "prefix_sids": [{"prefix": "192.0.2.128/32", "index": 128, "label": 900128, "flags": ["NODE"], "algorithm": 0}],
    "sources": ["lab-rr-001"], "last_update": "2026-09-25T00:00:01Z"
  }],
  "links": [{
    "level": 2, "two_way": true,
    "a": {"system_id": "0000.0000.0002", "hostname": "node-02", "metric": 1, "addresses": ["192.0.2.58"], "neighbor_addresses": ["192.0.2.59"],
          "adj_sids": [{"value": 34, "label": 34, "flags": ["VALUE", "LOCAL"], "weight": 0}]},
    "b": {"system_id": "0000.0000.0003", "hostname": "node-03", "metric": 1, "addresses": ["192.0.2.59"], "neighbor_addresses": ["192.0.2.58"],
          "adj_sids": [{"value": 23, "label": 23, "flags": ["VALUE", "LOCAL"], "weight": 0}]}
  }]
}
```

(values illustrative, from the sanitized capture in `testdata/juniper-junos-23.4R2-S4.11/isis-lsdb-onchange.json`)

- A node is `(level, system_id)`, merged across its LSP fragments, so a router
  in both levels is two nodes. Nodes are sorted by `level`, then `system_id`;
  links by `level`, `a.system_id`, `b.system_id`. Per LSP fragment, the copy
  with the highest sequence number wins, ties going to the first source by
  name. `hostname` falls back across sources when the winning copy's LSP lacks
  it (same for a link end's `addresses`/`neighbor_addresses`), and is null when
  no copy carries it; `router_id` has no such
  fallback, so it is null unless the winning copy itself carries it. `sources`
  lists every LSDB source holding any of the node's fragments, whether or not
  its copy won. Links are undirected, `a.system_id < b.system_id`; both ends
  always carry their identity, but `metric`, `addresses`, `neighbor_addresses`
  and `adj_sids` are null/empty on an end that does not itself advertise the
  link. `two_way` is true only when both ends advertise it. A link end can name
  a system-id that has no entry in `nodes` (a one-way link to a system whose LSP
  no source holds), so look each end up in `nodes` rather than assume it is there.
- **Label rules.** A prefix-SID's `label` is its value when `flags` includes
  `VALUE`; otherwise it is `srgb.base + index`, and only when the node carries
  exactly one SRGB block and the index falls inside its range — `null` otherwise.
  An adj-SID's `label` is its value when flagged `VALUE`, else `null`.
- **Ceilings.** A Junos LSP fragment collapses parallel links to one neighbour
  entry (the last-written metric and addresses survive; every adj-SID does too).
  About 30–45 leaf-lists per sync arrive with no LSP to attach to (mostly link
  addresses, occasionally a hostname) and are lost unless a second source's copy
  of the same fragment fills them in. An entity the device drops without sending
  a delete stays until its stream reconnects. After a new LSP sequence number,
  the LSP is rebuilt from about 50 notifications; for a sub-second window it
  shows in the topology without its links and SIDs. A disconnected source no
  longer contributes while another source is `LIVE`. A source that stays
  connected but silently stops streaming (no disconnect, just no new data)
  still counts as `LIVE`; its stale LSPs are superseded only as another
  source's copies refresh with a higher sequence number, so an LSP purged
  while it was the only source stalling lingers, and that node's `sources`
  shows only the stale source. An LSP restarted at a low sequence number,
  after aging out, loses to a stale copy's higher one until the stale source
  resyncs. A delete at `isis` level or above clears adjacencies, never the
  LSDB. Not modelled: pseudonode LSPs, SRLB/MSD/Area Leader, IPv6,
  multi-topology, multi-block SRGB labels, and more than one IS-IS instance.
  Each LSDB (re)sync raises `netstatex_telemetry_unmapped_total` by roughly
  8,000–10,000 per source; the header, type and undefined sub-TLV leaves are
  not modelled.
- `lsdb` is its own domain, alongside `interface`/`lldp`/`optics`/`isis`, in a
  device's `telemetry` map (see Device, below): it appears only for a device
  configured with `isis_lsdb: true`, and goes `STALE` only when its own stream
  drops, same as `lldp`/`optics`/`isis`. It goes `LIVE` from its first
  notification, about 20 s before the source appears in the topology's
  `sources` — the committed copy readers see is only swapped in when the
  stream syncs. `sources` therefore lists only devices whose LSDB has synced
  at least once: `[]` means none has yet, or none is configured. `synced_at`
  is the source's last full (re)sync; updates between syncs apply in place
  without changing it. When no source is `LIVE`, the topology keeps serving
  the last copies it has, so check `sources[].telemetry_state`.
- A full LSDB sync of 100 nodes takes about 20 s on an MX204, so
  give the CLI room: `netstatex snapshot -wait 90s <device> isis-nodes` (or
  `isis-links`) rather than the default `-wait 30s`, which can time out
  before the first sync completes.

## OSPF adjacency

```json
{
  "device": "lab-iosxr", "interface": "TenGigE0/0/0/3", "area": "10",
  "neighbor_router_id": "192.0.2.5", "remote_address": "198.51.100.1",
  "designated_router": "198.51.100.1", "backup_designated_router": "198.51.100.2",
  "state": "FULL", "priority": 1, "state_changes": 6, "retransmission_queue_length": 0,
  "up_since": "2026-08-09T23:58:25Z",
  "telemetry_state": "LIVE", "last_update": "2026-12-01T18:00:00Z"
}
```

An OSPFv2 adjacency is keyed by `(device, interface, area, neighbor_router_id)`
(plus `network_instance` when in a non-default VRF).
`state` is the device-reported `adjacency-state` (`FULL`, `TWO_WAY`, `INIT`,
`DOWN`, …), or `REMOVED` once it disappears; an entry stays hidden until
`adjacency-state` arrives at least once. A removed adjacency is kept for 10
minutes, then purged. Optional (`omitempty`) fields `network_instance` (emitted
for non-default VRFs), `designated_router`,
`backup_designated_router`, `retransmission_queue_length`, `remote_address`,
`priority`, and `state_changes` appear once reported. `up_since` comes from
`last-established-time` and is `null` when the device reports `0` or a
non-epoch uptime counter. IOS XR 25.2.2 exports relative uptime seconds since
boot there, so on `cisco-iosxr` `up_since` is the device's timestamp minus the
native neighbor uptime instead: on the router's clock, accurate to about 2 s,
default VRF only, and `null` until the first 30 s sample after the adjacency
appears. `ospf` is its own
gNMI stream and domain in `Device.telemetry` (`ON_CHANGE`, plus that sampled
uptime on IOS XR; default-on on
`cisco-iosxr`, opt-in via `domains.ospf.enabled: true` on `arista-eos` (`eos_native:/Shark/routing/ospf/ospfExport`), `juniper-junos`, and
`juniper-junos-evo`, unsupported on `openconfig` and
`juniper-junos-acx`; goes `STALE` only when its stream drops).

Prometheus exports `network_ospf_adjacency_up` (labels `device`, `interface`,
`area`, `neighbor_router_id`; value `1` for `FULL` or `TWO_WAY`, `0` otherwise,
omitting `REMOVED`).

## BGP

Opt-in domain (`bgp: true` or `domains.bgp.enabled: true` on `openconfig`,
`arista-eos`, `cisco-iosxr`, `juniper-junos`, and `juniper-junos-evo`;
unsupported on `juniper-junos-acx`). Subscriptions use an explicit non-secret
allowlist of leaves (never `/neighbors/neighbor/state`, which exposes
`auth-password` on Junos, and never `/rib`). `bgp` is sampled (`bgp_sample_interval`,
default 30 s) and exposed via REST and Prometheus (no WebSocket `bgp_update`
stream or event-journal entries).

```json
{
  "device": "lab-arista", "network_instance": "default", "neighbor_address": "192.0.2.20",
  "peer_as": 65002, "local_as": 65001, "peer_type": "EXTERNAL", "peer_group": "TRANSIT",
  "description": "transit peer", "session_state": "ESTABLISHED",
  "last_established": "2026-12-01T12:00:00Z", "established_transitions": 3,
  "updates_received": 1240, "updates_sent": 410,
  "notifications_received": 1, "notifications_sent": 0,
  "last_notification_error_code_received": "CEASE",
  "last_notification_error_subcode_received": "ADMINISTRATIVE_RESET",
  "last_notification_time_received": "2026-11-30T08:15:00Z",
  "queue_input": 0, "queue_output": 0, "negotiated_hold_time": 90,
  "afi_safis": {"IPV4_UNICAST": {"received": 950000, "accepted": 948000, "installed": 948000, "sent": 12, "active": true}},
  "telemetry_state": "LIVE", "last_update": "2026-12-01T18:00:00Z"
}
```

- `BGPNeighbor` optional (`omitempty`) fields `updates_received`, `updates_sent`,
  `notifications_received`, `notifications_sent`,
  `last_notification_error_code_received`,
  `last_notification_error_subcode_received`,
  `last_notification_time_received`, `last_notification_error_code_sent`,
  `last_notification_error_subcode_sent`, `last_notification_time_sent`,
  `queue_input`, `queue_output`, `negotiated_hold_time`, and per-AFI `active`
  appear once reported.
- `BGPPeerGroup` returns `device`, `network_instance`, `peer_group`, `peer_type`,
  `peer_as`, `afi_safis`, `interfaces` (interfaces assigned to the same
  `network_instance`), `telemetry_state`, and `last_update`.
- Prometheus exports:
  - Per neighbor (`device`, `network_instance`, `neighbor`, `peer_as`, `peer_group`):
    `network_bgp_neighbor_state` (`1` when `ESTABLISHED`, omitted until
    `session_state` is known), `network_bgp_neighbor_transitions_total`,
    `network_bgp_neighbor_notifications_received_total`,
    `network_bgp_neighbor_notifications_sent_total`,
    `network_bgp_neighbor_queue_input`, `network_bgp_neighbor_queue_output`.
  - Per neighbor AFI (`device`, `network_instance`, `neighbor`, `afi_safi`):
    `network_bgp_neighbor_prefixes_{received,accepted,installed,sent}`.
  - Per peer-group AFI (`device`, `network_instance`, `peer_group`, `afi_safi`):
    `network_bgp_peer_group_prefixes_{received,accepted,installed,sent}`.

### BGP summary

`GET /api/v1/bgp/summary` returns one object per device that has at least one BGP
neighbor, sorted by device name, without sending the neighbors themselves. It
takes no parameters and returns `[]` when no device has any.

```json
[
  {
    "device": "lab-arista", "telemetry_state": "LIVE",
    "peer_count": 4, "established_count": 3, "down_count": 1,
    "prefixes_received": 950120, "prefixes_accepted": 948100,
    "prefixes_installed": 948100, "prefixes_sent": 36,
    "notifications_received": 1, "notifications_sent": 0,
    "queue_input": 0, "queue_output": 0,
    "last_update": "2026-12-01T18:00:00Z"
  }
]
```

- `down_count` counts every neighbor whose `session_state` is not `ESTABLISHED`,
  including those that have not reported a state yet.
- `prefixes_*` add up all neighbors and address families, except families
  reported with `active: false`. `notifications_*` and `queue_*` add up all
  neighbors. Each of these eight fields is omitted when no neighbor reports it.
- `last_update` is the newest `last_update` of the device's neighbors.

## BFD session

```json
{
  "device": "lab-arista", "interface": "Ethernet1", "local_discriminator": "4097",
  "session_state": "UP", "remote_session_state": "UP",
  "local_diagnostic_code": "NO_DIAGNOSTIC", "remote_diagnostic_code": "NO_DIAGNOSTIC",
  "local_address": "198.51.100.1", "remote_address": "198.51.100.2",
  "failure_transitions": 0, "last_failure_time": null,
  "subscribed_protocols": ["BGP", "OSPF"],
  "remote_min_rx_interval": 100000, "desired_min_tx_interval": 100000, "detection_multiplier": 3,
  "telemetry_state": "LIVE", "last_update": "2026-12-01T18:00:00Z"
}
```

Keyed by `(device, interface, local_discriminator)` (retained for 10 minutes as
`REMOVED` on disappearance). IOS XR replaces a failed session with one under
another discriminator without deleting the old peer, so a new session between the
same two addresses on an interface also marks the previous one `REMOVED`. `desired_min_tx_interval` and
`detection_multiplier` originate on the parent interface (`/bfd/interfaces/interface/state/*`)
and are attached onto matching peer sessions (including after session revival).
`bfd` is `ON_CHANGE` on `arista-eos`, `cisco-iosxr`, `juniper-junos`, and
`juniper-junos-evo`; `SAMPLE` (30 s default) on `openconfig`; and unsupported on
`juniper-junos-acx`. Prometheus exports `network_bfd_session_up` and
`network_bfd_failure_transitions_total` (labels `device`, `interface`,
`discriminator`, omitting `REMOVED`).

## Hardware

```json
{
  "device": "lab-arista",
  "total_power_w": 184.5, "power_capacity_w": 1500, "max_temp_c": 41.2,
  "temp_alarm_count": 0, "psu_fault_count": 0, "fan_fault_count": 0,
  "psus": [
    {"name": "PowerSupply1", "oper_status": "ACTIVE", "capacity_w": 750,
     "input_power_w": 92.5, "output_power_w": 84.0, "input_voltage_v": 230.1,
     "output_voltage_v": 12.1, "input_current_a": 0.42, "output_current_a": 6.9,
     "fault": false, "last_update": "2026-12-01T18:00:00Z"}
  ],
  "fans": [{"name": "Fan1", "oper_status": "ACTIVE", "speed_rpm": 5400, "fault": false, "last_update": "2026-12-01T18:00:00Z"}],
  "temp_sensors": [
    {"name": "CpuTempSensor", "description": "Cpu temp sensor", "instant_c": 41.2,
     "alarm": false, "alarm_threshold_c": 115, "high_warn_c": 95, "high_alarm_c": 115,
     "last_update": "2026-12-01T18:00:00Z"}
  ],
  "modules": [
    {"name": "Chassis", "type": "CHASSIS", "oper_status": "ACTIVE",
     "firmware_version": "4.34.5M", "redundant_role": "PRIMARY", "switchover_ready": true,
     "last_update": "2026-12-01T18:00:00Z"}
  ],
  "telemetry_state": "LIVE", "last_update": "2026-12-01T18:00:00Z"
}
```

On fixed-system Arista EOS switches, a native empty power supply slot adds a
row with `empty: true` and `fault: true` to `psus` and increments
`psu_fault_count`. This row has no power readings or capacity. An OpenConfig
empty flag alone does not count as a fault. A reported native supply state
other than `ok` or `unknown`, such as `powerLoss`, also flags a fault.
The collector ignores capitalization in these native states. After a reconnect,
a fresh OpenConfig status can restore a known supply without repeating its
type. Old native faults and power readings must be reported again.
Prometheus omits empty rows from `network_psu_healthy`.

- `modules` (`omitempty`) lists components of type `CHASSIS`, `CONTROLLER_CARD`,
  `LINECARD`, `FABRIC`, or `CPU`, plus any component reporting non-zero memory
  (`memory_available_bytes`, `memory_utilized_bytes`) or module HA signals
  (`redundant_role`, `switchover_ready: true`, `equipment_mismatch: true`,
  `last_switchover_time`, `last_switchover_reason`), while filtering out
  zero-memory `PORT`/`TRANSCEIVER` components and non-module components such as
  EVO `FAN` or `POWER_SUPPLY` that report only `last_reboot_time` /
  `last_reboot_reason` (or `false`-valued `switchover_ready` / `equipment_mismatch`).
- On `cisco-iosxr`, sibling `SENSOR` components (`0/PM*-Input Current`,
  `0/PM*-Output Current`, power/voltage, fan RPM) roll up onto their parent PSU
  or fan. On `juniper-junos` (MX204), the adapter subscribes only to
  `/components/component/state` (`hardwareStateOnly`) because `/power-supply/state`
  and `/fan/state` are rejected. `juniper-junos-acx` does not support `hardware`.
- Each `temp_sensors[]` entry carries optional (`omitempty`) fields populated from
  native hardware subscriptions on `arista-eos` (`ON_CHANGE`) and `cisco-iosxr`
  (`SAMPLE >= 60 s`): `description` (EOS human sensor description), `low_alarm_c`,
  `low_warn_c`, `high_warn_c`, `high_alarm_c` (mirrored to `alarm_threshold_c` for
  compatibility), and `high_shutdown_c`. Thresholds outside `[-40, 150]` °C,
  non-positive upper limits (`<= 0`), or inverted threshold sets are omitted, and
  native-only sensors without a positive OpenConfig `instant_c` reading never emit
  synthetic `0 °C` rows. `juniper-junos` (MX204), `juniper-junos-evo` (PTX), and
  `juniper-junos-acx` expose no native hardware threshold leaves (`alarm_threshold_c: 0`
  on EVO is dropped).
- Prometheus exports:
  - `network_device_power_watts{device}`
  - `network_psu_power_watts`, `network_psu_input_current_amps`, `network_psu_output_current_amps`, `network_psu_healthy` (`{device, psu}`, skipping `empty: true` slots; `network_psu_power_watts` prefers `input_power_w`, then `output_power_w`, then `used_power_w`)
  - `network_fan_speed_rpm`, `network_fan_healthy` (`{device, fan}`, skipping `empty: true`)
  - `network_temperature_celsius`, `network_temperature_alarm`, plus (emitted only when reported by hardware) `network_temperature_high_warn_celsius`, `network_temperature_high_alarm_celsius`, `network_temperature_low_warn_celsius`, `network_temperature_low_alarm_celsius` (`{device, sensor}`)
  - `network_hardware_switchover_ready`, `network_hardware_equipment_mismatch`, `network_hardware_last_switchover_timestamp_seconds`, `network_hardware_last_reboot_timestamp_seconds`, `network_component_memory_available_bytes`, `network_component_memory_utilized_bytes` (`{device, component}`).

## Alarms

```json
{
  "device": "lab-iosxr",
  "id": "0/RP0/CPU0:PSU_FAULT",
  "resource": "0/PM0",
  "severity": "MAJOR",
  "text": "Power supply input lost",
  "type_id": "EQPT",
  "time_created": "2026-12-01T17:55:00Z",
  "state": "ACTIVE",
  "telemetry_state": "LIVE",
  "last_update": "2026-12-01T18:00:00Z"
}
```

- Alarms stay hidden until content (`severity`, `text`, or `resource`) is
  observed, transition from `ACTIVE` to `CLEARED` on path delete or reconnect
  reconciliation, and remain retained for `lldp_removed_retention` (default 10
  minutes) before purge. Results are sorted active-first, then severity rank
  (`CRITICAL`, `MAJOR`, `MINOR`, `WARNING`, `UNKNOWN`), then `id`. `time_created`
  accepts Unix epoch values in seconds or nanoseconds (Junos Evolved).
- Platform defaults: `ON_CHANGE` default-on on `cisco-iosxr`, `juniper-junos`,
  and `juniper-junos-evo`; `ON_CHANGE` **opt-in** on `arista-eos` (`defaultOn: false`
  because EOS 4.28 rejects `/system/alarms/alarm` with `InvalidArgument`; enable
  via `domains.alarms.enabled: true` on EOS 4.34+); `SAMPLE` (30 s) on
  `openconfig`; unsupported on `juniper-junos-acx`.
- Prometheus exports `network_device_alarms_active{device, severity}` for
  currently `ACTIVE` alarms (zero-count severities are omitted).

## Resources

```json
{
  "device": "lab-iosxr",
  "cpu_total_pct": 14.5,
  "cpu_cores": [{"index": "ALL", "total_instant": 14.5, "total_avg": 13.0, "idle_instant": 85.5, "last_update": "2026-12-01T18:00:00Z"}],
  "component_cpus": [{"name": "0/RP0/CPU0", "instant_pct": 15.0, "avg_pct": 14.2, "min_pct": 8.0, "max_pct": 31.0, "last_update": "2026-12-01T18:00:00Z"}],
  "memory": {"total_bytes": 34359738368, "reserved_bytes": 1073741824, "used_bytes": 8589934592, "free_bytes": 25769803776, "utilization_pct": 25.0},
  "node_memory": [{"node": "0/RP0/CPU0", "total_bytes": 34359738368, "free_bytes": 25769803776, "free_app_bytes": 24000000000, "reserved_bytes": 1073741824, "used_bytes": 8589934592, "utilization_pct": 25.0, "last_update": "2026-12-01T18:00:00Z"}],
  "telemetry_state": "LIVE",
  "last_update": "2026-12-01T18:00:00Z"
}
```

- `cpu_total_pct` uses core `"ALL"` (`total_instant`, falling back to
  `total_avg`) when present, otherwise averages reported per-core values. CPU
  percentages are clamped to `[0, 100]` (handling Junos Evolved values such as
  `idle` / `max` exceeding 100). `component_cpus` reads `/components/component/cpu/utilization/state`
  (omitted on `juniper-junos-acx`).
- OpenConfig `memory` reads `/system/memory/state` (`physical`, `reserved`,
  `used`, `free`; when `used` is absent and `physical >= free`, `used_bytes = physical - free`).
  EOS 4.28 exports `physical` and `reserved` only, leaving `used_bytes`,
  `free_bytes`, and `utilization_pct` `null`.
- On Juniper (`juniper-junos`, `juniper-junos-evo`, `juniper-junos-acx`),
  `/system/memory/state/used` is unreliable (FreeBSD Junos 23.4 reports a narrow
  ~4% subset; Junos Evolved includes Linux page cache ~50%). On `juniper-junos`
  and `juniper-junos-evo`, `memory` is populated from the active/primary
  `CONTROLLER_CARD` component (`Routing Engine0` / `RE0` `memory/utilized` over
  `memory/available`, matching `show chassis routing-engine` and SNMP
  `jnxOperatingBuffer`), falling back to `total_bytes` + `reserved_bytes` with
  `null` usage before hardware syncs. On `juniper-junos-acx` (no `/components`
  model), `used_bytes`, `free_bytes`, and `utilization_pct` stay `null`.
- On `cisco-iosxr`, native `Cisco-IOS-XR-nto-misc-oper:memory-summary/nodes/node/summary`
  populates `node_memory` (including `free_app_bytes`) and feeds the rolled-up
  `memory` object from the active `*RP*` node (`used_bytes = total_bytes - free_bytes`).
- Prometheus exports `network_device_cpu_utilization_ratio{device}`,
  `network_component_cpu_utilization_ratio{device, component}` (uses `instant_pct`
  with fallback to `avg_pct`), `network_device_memory_total_bytes{device}`,
  `network_device_memory_used_bytes{device}`, `network_device_memory_free_bytes{device}`,
  and `network_device_memory_utilization_ratio{device}`.

## NTP

```json
{
  "device": "lab-arista",
  "enabled": true, "auth_enabled": false, "auth_mismatch": 0,
  "synchronized": true, "system_peer": "192.0.2.123", "stratum": 2,
  "offset_seconds": -0.00042, "root_delay_seconds": 0.0031, "root_dispersion_seconds": 0.0018,
  "servers": [
    {"address": "192.0.2.123", "port": 123, "version": 4, "association_type": "SERVER",
     "iburst": true, "prefer": true, "stratum": 1, "poll_interval": 64,
     "root_delay_seconds": 0.0031, "root_dispersion_seconds": 0.0018,
     "offset_seconds": -0.00042, "reachable": true, "last_update": "2026-12-01T18:00:00Z"}
  ],
  "telemetry_state": "LIVE", "last_update": "2026-12-01T18:00:00Z"
}
```

- All delays/dispersions (OpenConfig `ms`) and offsets (OpenConfig `ns`) are
  normalized to seconds via `FieldSpec.Divisor`. Default `sample_interval` is
  60 s (clamped by `clampJunos` on Junos adapters).
- Platform notes:
  - `arista-eos`: includes Arista augments (`system-peer`, `auth-mismatch`).
  - `juniper-junos` / `juniper-junos-evo` / `juniper-junos-acx`: when
    `system-peer` is absent, `synchronized` is derived as `true` if any server
    has `1 <= stratum < 16` (selecting the best server's stratum, offset, and
    delays), or `false` if server strata are present with none in `[1, 15]`.
    When Junos MX204 or ACX5448 exports config-state only (no `system-peer` and
    no server `stratum`), `synchronized` and server `reachable` remain `null`.
  - `cisco-iosxr`: subscribes to native `Cisco-IOS-XR-ip-ntp-oper:ntp/nodes/node/{status,associations}`
    (OpenConfig `/system/ntp` is stubbed at stratum 16 / offset 0 on IOS XR 25.2.2),
    sets `active_node` (preferring an enabled RP node, breaking ties by synchronized state), converts ms
    offset/delay strings to seconds, and resolves keyless sequential
    `peer-summary-info` lists per node (`is_sys_peer`, `reachability`, `peer_status`).
- Prometheus exports (omitting devices with no NTP data):
  `network_ntp_synchronized{device}`, `network_ntp_stratum{device}`,
  `network_ntp_offset_seconds{device}`, `network_ntp_server_stratum{device, server}`,
  `network_ntp_server_offset_seconds{device, server}`, and
  `network_ntp_server_reachable{device, server}`.

## QoS

Opt-in domain (`domains.qos.enabled: true`; `SAMPLE` 30 s default; supported on
`openconfig`, `arista-eos`, `cisco-iosxr`, `juniper-junos`, and
`juniper-junos-evo`; unsupported on `juniper-junos-acx`). Per-device endpoints
return `404 DOMAIN_NOT_ENABLED` when the domain is not enabled on that device.

```json
{
  "device": "lab-arista",
  "queues": [
    {"interface": "Ethernet1", "queue": "UC0",
     "transmit_pkts": 912340, "transmit_octets": 620400000,
     "dropped_pkts": 42, "dropped_octets": 54000,
     "wred_dropped_pkts": 2, "ecn_marked_pkts": 10,
     "max_len_bytes": 131072, "avg_len_bytes": 4096,
     "dropped_pps": 1.5, "dropped_bps": 16000,
     "last_update": "2026-12-07T18:00:00Z"}
  ],
  "pfc": [
    {"interface": "Ethernet1", "priority": "3",
     "rx_pause_pkts": 12, "tx_pause_pkts": 0,
     "rx_pause_pps": 0.4, "tx_pause_pps": 0,
     "watchdog_detected": 0, "watchdog_restored": 0,
     "last_update": "2026-12-07T18:00:00Z"}
  ],
  "total_dropped_pkts": 42, "total_dropped_pps": 1.5,
  "queues_with_drops": 1, "interfaces_with_drops": 1,
  "telemetry_state": "LIVE", "last_update": "2026-12-07T18:00:00Z"
}
```

- `GET /api/v1/devices/{device}/interfaces/{interface}/qos` returns `{device, interface, queues, pfc}` filtered to one interface.
- Drop and PFC pause rates (`dropped_pps`, `dropped_bps`, `wred_dropped_pps`, `ecn_marked_pps`, `rx_pause_pps`, `tx_pause_pps`) use the same reset/gap-safe baseline tracker as interface counters (`sample_interval` default 30 s) and are nulled on `STALE` / disconnect while preserving cumulative counters.
- `cisco-iosxr` pairs OpenConfig queue counters with native `Cisco-IOS-XR-qos-ma-oper` egress policy-map class statistics (`queue` is the policy class name, e.g. `class-default`); `juniper-junos-evo` adds keyed `/interfaces/interface/ethernet/state/counters/jnx-pfc-statistics[priority=P]` PFC pause counters.
- Prometheus exports per-queue (`device`, `interface`, `queue`): `network_qos_queue_dropped_packets_total`, `network_qos_queue_dropped_packets_per_second`, `network_qos_queue_dropped_bytes_total`, `network_qos_queue_wred_dropped_packets_total`, `network_qos_queue_ecn_marked_packets_total`, `network_qos_queue_max_length_bytes`; and per-PFC priority (`device`, `interface`, `priority`): `network_qos_pfc_rx_pause_packets_total`, `network_qos_pfc_tx_pause_packets_total`, `network_qos_pfc_watchdog_detected_total`.

## Pipeline

Opt-in domain (`domains.pipeline.enabled: true`; `SAMPLE` 30 s default; supported
on `openconfig`, `arista-eos`, `cisco-iosxr`, `juniper-junos`, and
`juniper-junos-evo`; unsupported on `juniper-junos-acx`). Per-device endpoint
returns `404 DOMAIN_NOT_ENABLED` when disabled.

```json
{
  "device": "lab-junos",
  "components": [
    {
      "component": "FPC0:NPU0",
      "drops": [{"reason": "no_route", "count": 120, "rate_per_sec": 2.0, "last_update": "2026-12-07T18:00:00Z"}],
      "errors": [{"reason": "lookup_memory_error", "count": 0, "rate_per_sec": 0, "last_update": "2026-12-07T18:00:00Z"}],
      "control_plane": [{"reason": "bgp", "count": 540, "rate_per_sec": 1.2, "last_update": "2026-12-07T18:00:00Z"}],
      "fabric": [],
      "resources": [{"resource": "mem-util-kht-used", "used": 800, "max": 1000, "utilization_pct": 80.0, "last_update": "2026-12-07T18:00:00Z"}],
      "last_update": "2026-12-07T18:00:00Z"
    }
  ],
  "total_drop_rate": 2.0, "total_error_rate": 0,
  "max_resource_utilization_pct": 80.0,
  "telemetry_state": "LIVE", "last_update": "2026-12-07T18:00:00Z"
}
```

- All `reason` names come from strict bounded snake_case allowlists (OpenConfig `pipeline-counters/{drop,errors,control-plane-traffic,packet}` and Cisco IOS-XR `dpa/.../trap-ids`), preventing unbounded Prometheus label cardinality.
- `resources[].utilization_pct` is computed as `used / max * 100` whenever `used` and `max > 0` are reported (or uses the device-reported `utilization_pct` leaf directly, e.g. Junos `/junos/system/linecard/npu/memory` `mem-util-*` properties). Rates are nulled on `STALE` / disconnect while preserving cumulative counts.
- Prometheus exports (`device`, `component`, `reason`): `network_pipeline_drops_total`, `network_pipeline_drops_per_second`, `network_pipeline_errors_total`, `network_pipeline_errors_per_second`; and (`device`, `component`, `resource`): `network_pipeline_resource_used`, `network_pipeline_resource_max`, `network_pipeline_resource_utilization_ratio`.

## Forwarding

Opt-in domain (`domains.forwarding.enabled: true`; `SAMPLE` 60 s default;
supported on all six platform adapters including `juniper-junos-acx`). Never
subscribes to full FIB/RIB tables (`/ipv4-entry`, `/ipv6-entry`, `/label-entry`,
`/rib`, or bare `/afts`). Per-device endpoint returns `404 DOMAIN_NOT_ENABLED`
when disabled.

```json
{
  "device": "lab-iosxr",
  "instances": [
    {
      "name": "DEFAULT", "type": "DEFAULT_INSTANCE", "enabled": true,
      "aft_state_synced": true,
      "ipv4_unicast_entries": 950000, "ipv6_unicast_entries": 220000,
      "mpls_entries": 1800, "next_hop_entries": 4200, "next_hop_groups": 310,
      "fib_anomalies": 0, "last_update": "2026-12-07T18:00:00Z"
    }
  ],
  "vrf_count": 1,
  "total_ipv4_entries": 950000, "total_ipv6_entries": 220000,
  "total_mpls_entries": 1800, "total_next_hops": 4200,
  "all_synced": true, "fib_anomalies": 0,
  "telemetry_state": "LIVE", "last_update": "2026-12-07T18:00:00Z"
}
```

- On platforms that only export `/network-instances/network-instance/state` (`arista-eos`, `juniper-junos`, `juniper-junos-evo`, `juniper-junos-acx`), `instances` reports VRF inventory (`name`, `type`, `enabled`, `route_distinguisher`, `description`) and `vrf_count`, while unexported route counts and `all_synced` remain `null`.
- On `cisco-iosxr`, native `Cisco-IOS-XR-fib-common-oper` per-node summaries are deduplicated across RP and linecard nodes (selecting one deterministic forwarding node) so route totals are never double-counted, and `"default"` is normalized to `"DEFAULT"` to merge with OpenConfig `/network-instances`.
- Prometheus exports: `network_forwarding_vrf_count{device}`, `network_forwarding_fib_anomalies{device}`, `network_forwarding_aft_synced{device, network_instance}`, `network_forwarding_routes{device, network_instance, afi}` (`afi` in `ipv4_unicast`, `ipv6_unicast`, `mpls`, `mac`), `network_forwarding_nexthops{device, network_instance}`, and `network_forwarding_nexthop_groups{device, network_instance}`.

## EVPN

Returned by `/api/v1/devices/{device}/evpn` and `/api/v1/evpn` (`404 DEVICE_NOT_FOUND` for unknown devices, `404 DOMAIN_NOT_ENABLED` when `evpn` is disabled). Supported on `arista-eos` (`opt-in`).

```json
{
  "device": "lab-arista",
  "vxlan_enabled": true,
  "evi_count": 3, "l2_vni_count": 2, "l3_vni_count": 1,
  "esi_count": 1, "esi_down_count": 0,
  "mac_count": 42, "ip_count": 18,
  "type2_routes": 60, "type3_routes": 6, "type5_routes": 12,
  "instances": [
    {
      "name": "VLAN110", "vni": 10110, "vlan": 110,
      "route_distinguisher": "198.51.100.10:10110",
      "import_rts": ["65001:10110"], "export_rts": ["65001:10110"],
      "oper_state": "UP", "type2_routes": 24, "type3_routes": 3, "mac_count": 21,
      "last_update": "2026-12-08T12:00:00Z"
    }
  ],
  "esis": [
    {
      "esi": "00:11:22:33:44:55:66:77:88:99",
      "interface": "Port-Channel10", "oper_state": "UP",
      "designated_forwarder": true, "redundancy_mode": "ALL_ACTIVE",
      "last_update": "2026-12-08T12:00:00Z"
    }
  ],
  "telemetry_state": "LIVE", "last_update": "2026-12-08T12:00:00Z"
}
```

- **Arista EOS native coverage:** EOS subscriptions (`/arista/eos/evpn/evpn-instances` and `/Sysdb/evpn/status`) populate `vxlan_enabled`, EVI `vni`/`vlan`/`vrf` bindings, `route_distinguisher`, `import_rts`/`export_rts`, and `oper_state`. Summary route/MAC counts (`mac_count`, `ip_count`, `type2_routes`, `type3_routes`, `type5_routes`) and `esis` require OpenConfig EVPN paths not subscribed on EOS and remain `0` / `[]` there.
- Prometheus exports: `network_evpn_instances_total{device}`, `network_evpn_mac_entries_total{device}`, `network_evpn_routes_total{device, route_type}` (`route_type` in `type2`, `type3`, `type5`), and `network_evpn_esi_up{device, esi, interface}`.

## VXLAN

Returned by `/api/v1/devices/{device}/vxlan` and `/api/v1/vxlan` (`404 DEVICE_NOT_FOUND` for unknown devices, `404 DOMAIN_NOT_ENABLED` when `vxlan` is disabled; `/api/v1/vxlan` returns `[]` when no device has `vxlan` enabled). Supported on `arista-eos` (`opt-in`).

```json
{
  "device": "lab-arista",
  "telemetry_state": "LIVE",
  "interface": "Vxlan1",
  "oper_state": "UP", "admin_state": "UP",
  "source_interface": "Loopback3", "source_vtep": "198.51.100.10",
  "udp_port": 4789,
  "l2_vni_count": 2, "l3_vni_count": 2, "vni_down_count": 0, "remote_vtep_count": 3,
  "remote_vteps": ["198.51.100.11", "198.51.100.12", "198.51.100.13"],
  "tunnels": [
    {
      "interface": "Vxlan1", "oper_state": "UP", "admin_state": "UP",
      "source_interface": "Loopback3", "source_vtep": "198.51.100.10", "udp_port": 4789,
      "l2_vni_count": 2, "l3_vni_count": 2, "vni_down_count": 0,
      "vnis": [
        { "vni": 10110, "type": "l2", "vlan": "110", "last_update": "2026-12-08T12:00:00Z" },
        { "vni": 360001, "type": "l3", "vlan": "3001", "vrf": "VRF_TENANT_1", "last_update": "2026-12-08T12:00:00Z" }
      ],
      "last_update": "2026-12-08T12:00:00Z"
    }
  ],
  "vnis": [
    { "vni": 10110, "type": "l2", "vlan": "110", "last_update": "2026-12-08T12:00:00Z" },
    { "vni": 10210, "type": "l2", "vlan": "210", "last_update": "2026-12-08T12:00:00Z" },
    { "vni": 360001, "type": "l3", "vlan": "3001", "vrf": "VRF_TENANT_1", "last_update": "2026-12-08T12:00:00Z" },
    { "vni": 360002, "type": "l3", "vlan": "3002", "vrf": "VRF_TENANT_2", "last_update": "2026-12-08T12:00:00Z" }
  ],
  "last_update": "2026-12-08T12:00:00Z"
}
```

- **VNI L2/L3 deduplication:** when a VNI carries both a VLAN binding (e.g. `3001 -> 360001`) and a VRF binding (`VRF_TENANT_1 -> 360001`), the store merges them into one `VXLANVNI` entry with `type: "l3"`, both `vlan` and `vrf` preserved, and counted once in `l3_vni_count` (never double-counted in `l2_vni_count`). Top-level `interface`, `oper_state`, `admin_state`, `source_interface`, `source_vtep`, and `udp_port` reflect the primary VTI (first sorted tunnel), while `tunnels` holds all reported VTIs and top-level `vnis` aggregates sorted deduplicated VNIs across tunnels.
- `remote_vteps`, `tunnels`, and `vnis` are always JSON arrays (`[]`, never `null`); optional fields (`vlan`, `vrf`, `oper_state`, `flood_vtep_count`) are omitted when absent.
- **`vni_down_count` semantics:** counts only VNIs that explicitly report a non-`UP` per-VNI `oper_state`. EOS Sysdb exports VTI-level `oper_state` and VLAN/VRF-to-VNI mappings without per-VNI operational state, so per-VNI `oper_state` is omitted and `vni_down_count` stays `0` on EOS (check tunnel `oper_state` for VTI health).
- Prometheus exports bounded-cardinality metrics only (zero remote VTEP IP or per-VNI labels): `network_vxlan_interface_up{device, interface}`, `network_vxlan_vni_count{device, type}` (`type` in `l2`, `l3`), and `network_vxlan_remote_vteps{device}`.

## Device

```json
{
  "name": "lab-arista", "platform": "arista-eos", "address": "192.0.2.1:6030",
  "lldp": {"chassis_id": "00:00:5e:00:53:88", "chassis_id_type": "MAC_ADDRESS", "system_name": "lab-arista"},
  "telemetry": {
    "interface": {"state": "LIVE", "connected": true, "synced": true, "last_receive": "2026-09-02T00:00:01.01Z", "last_error": null},
    "lldp":      {"state": "LIVE", "connected": true, "synced": true, "last_receive": "2026-09-02T00:00:02Z",  "last_error": null},
    "optics":    {"state": "LIVE", "connected": true, "synced": true, "last_receive": "2026-09-02T00:00:03Z",  "last_error": null},
    "isis":      {"state": "LIVE", "connected": true, "synced": true, "last_receive": "2026-09-02T00:00:04Z",  "last_error": null}
  }
}
```

A domain turns `LIVE` on its first update, before the stream's initial sync is
done. `synced` turns true on the gNMI `sync_response` and back to false when the
stream disconnects: only then is the domain's snapshot complete, so an entry
missing from it (an IS-IS adjacency, say) is really gone rather than not yet sent.

`delay_seconds` says how late a domain's data arrives. Only `interface` carries
it; the key is absent on every other domain, and on `interface` until the first
counter sample after the stream connected:

```json
"interface": {"state": "STALE", "connected": true, "synced": true, "last_receive": "2026-12-17T23:11:04Z", "last_error": null, "delay_seconds": 1719}
```

- It is the collector's receive time minus the device's timestamp, taken on the
  freshest counter sample of the last second, minus the smallest such value
  since the stream connected. A router clock that is off therefore reads 0.
  A counter re-sent under a timestamp already seen (an idle port on a device
  that stamps the last change) is not counted.
- A healthy device reads 0 to 3. A value that keeps growing means the device
  is delivering a backlog: what the API shows is that many seconds old.
- Above `telemetry.late_after` (default 60 s) the `interface` domain and its
  interfaces go `STALE` with null rates, while counters and `device_timestamp`
  keep updating. They return to `LIVE` once the delay is back under half the
  limit.
- A reconnect of the stream starts the measurement again from 0.
- On the WebSocket, a `device_update` message carries the value of that moment;
  a change of delay alone sends no message. Poll REST or Prometheus to follow it.

`lldp` is the device's own LLDP identity, from `/lldp/state`: `chassis_id`,
`chassis_id_type` and `system_name` are null until the device reports them. They
are what `/api/v1/links` matches far ends against.

`facts` is the device's live identity, present once any of it is known and
omitted before that:

```json
"facts": {
  "hostname": "eos1.lab", "software_version": "4.34.5M", "boot_time": "2026-11-01T12:00:00Z",
  "last_config_change": "2026-11-15T09:30:00Z", "clock_skew_seconds": -0.012,
  "vendor": "Arista Networks", "model": "DCS-7050SX3", "serial_no": "SN-TEST-0099",
  "hardware_version": "12.01", "description": "48x25G leaf",
  "last_reboot_reason": "REBOOT_USER_INITIATED", "last_reboot_time": "2026-11-01T12:00:00Z"
}
```

- `hostname`, `software_version`, `boot_time`, `last_config_change` (`last-configuration-timestamp`),
  and `clock_skew_seconds` (`current-datetime` minus collector receive time)
  come from `/system/state` (the `system` domain); `vendor`, `model` (part
  number), `serial_no`, `hardware_version`, `description`, `last_reboot_reason`
  and `last_reboot_time` come from the `CHASSIS` component (the `hardware`
  domain). On `arista-eos`, `/system/state` is subscribed as one container
  because EOS 4.28 rejects individual leaves such as `software-version` and
  `last-configuration-timestamp`; `cisco-iosxr` omits `last-configuration-timestamp`
  (which closes the stream with EOF on hardware). When `/system/state` has no
  `software-version`, it is taken from the operating-system, controller-card or
  chassis component ([platforms.md](platforms.md) footnote 9 lists what each
  platform reports). Any omitted/unknown field is `null` (`last_config_change`
  and `clock_skew_seconds` use `omitempty`); times are UTC.
- `clock_skew_seconds` updates in place on each 60 s `current-datetime` tick
  without emitting `device_update` WebSocket messages or journal entries.
- `facts` is served by REST only; a `device_update` on the WebSocket carries
  `telemetry`, not `facts`.
- Prometheus exports `netstatex_device_info` (value 1; labels `device`, `platform`,
  `hostname`, `software_version`, `vendor`, `model`, `hardware_version`, empty when
  unknown), `netstatex_device_boot_time_seconds` (Unix seconds, label `device`),
  `netstatex_device_last_config_timestamp_seconds` (Unix seconds, label `device`),
  and `netstatex_device_clock_skew_seconds` (seconds, label `device`). Time and
  skew series are absent until reported; all are absent while `facts` is `null`.

`telemetry` lists only the domains that device actually streams: a device
configured without an `isis` stream has no `isis` key at all, rather than one
showing `UNKNOWN`.

Each semantic domain has its own gNMI stream and its own health. `interface`
goes `STALE` when no sample arrives for `stale_after`, when its data arrives
more than `late_after` late (see `delay_seconds` above), or when the stream drops;
the other seventeen domains (`lldp`, `optics`, `isis`, `lsdb`, `bgp`, `system`,
`hardware`, `bfd`, `ospf`, `alarms`, `resources`, `ntp`, `qos`, `pipeline`,
`forwarding`, `evpn`, and `vxlan`) go `STALE` only when their own stream drops (an `ON_CHANGE` stream
can be legitimately silent, and sampled domains such as `optics`, `hardware`,
`resources`, `ntp`, `qos`, `pipeline`, and `forwarding` use intervals longer
than `stale_after`).

## Health

```json
{"status":"ok","version":"0.1.0","devices":{"total":2,"live":1,"stale":0,"unknown":1}}
```

`status` reflects the process, not the network: a disconnected router makes a device
`stale`, not NetStateX unhealthy.

## Stats

`GET /api/v1/stats` returns collector process metrics, Go runtime statistics,
engine ingest counters, fleet entity counts per domain, and per-device
interface/LAG/optics rollups without materialising Prometheus series:

```json
{
  "version": "v0.2.0",
  "collected_at": "2026-12-09T14:00:00Z",
  "process": {
    "start_time_seconds": 1796700000,
    "rss_bytes": 1500000000,
    "virtual_bytes": 5000000000,
    "cpu_seconds_total": 180000.5,
    "open_fds": 150,
    "max_fds": 1048576
  },
  "runtime": {
    "heap_alloc_bytes": 700000000,
    "heap_inuse_bytes": 1000000000,
    "heap_sys_bytes": 4000000000,
    "heap_live_bytes": 600000000,
    "total_alloc_bytes": 15000000000000,
    "goroutines": 4000,
    "threads": 14,
    "gc_count": 27000,
    "gc_avg_pause_ms": 0.5
  },
  "telemetry": {
    "updates_total": 5000000000,
    "decode_errors_total": 215,
    "unmapped_total": 4200000000,
    "prefiltered_total": 250000000,
    "websocket_clients": 0,
    "reconnects_total": 900,
    "reconnects_by_device": {"oob626": 756},
    "by_stream": {
      "interface": {"updates_total": 4000000000, "unmapped_total": 3700000000, "prefiltered_total": 240000000, "decode_errors_total": 0},
      "bgp": {"updates_total": 310000000, "unmapped_total": 12000000, "prefiltered_total": 900000, "decode_errors_total": 215}
    }
  },
  "devices": {"total": 120, "live": 118, "stale": 2, "unknown": 0},
  "entity_counts": {"interface": 7200, "bgp": 480, "optics": 2400},
  "total_entities": 10080,
  "by_device": {
    "lf411": {
      "if_total": 64, "if_oper_up": 52, "if_stale": 0,
      "rx_bps": 12345678, "tx_bps": 9876543, "capacity_bps": 6400000000000,
      "rx_pps": 12000, "tx_pps": 11000,
      "lag_total": 4, "lag_degraded": 0, "fcs_active_ports": 0,
      "error_sum": 0, "discard_sum": 12,
      "optics_present": 48, "optics_rx_los": 0, "optics_tx_fault": 0,
      "optics_dom_alarms": 0, "optics_dom_warnings": 1,
      "optics_max_temp_c": 41.2, "optics_fec_uncorrectable_ports": 0
    }
  }
}
```

- `process` fields are `null` on platforms or environments where the Prometheus process collector cannot read them (for example non-Linux hosts without procfs or CGO memory stats).
- `runtime.heap_live_bytes` is the heap still in use after the last garbage collection (`0` before the first one). `runtime.total_alloc_bytes` is every byte allocated on the heap since start; it only grows, so the difference between two reads gives the allocation rate.
- `runtime.gc_avg_pause_ms` is `null` when `gc_count` is `0`.
- `telemetry.reconnects_by_device` omits devices with `0` reconnects (`{}` when none). All telemetry counters are `0` when the handler is constructed without an engine stats source.
- `telemetry.by_stream` splits `updates_total`, `unmapped_total`, `prefiltered_total` and `decode_errors_total` by stream, keyed by domain name. Streams with only zero counters are left out, and the whole field is omitted when there are none.
- `entity_counts` lists non-zero active entity counts keyed by semantic domain name; `total_entities` is their fleet sum.
- `by_device` aggregates per-device interface, LAG, error/discard, and present-optic metrics using the same rules as `/metrics`; `optics_max_temp_c` is `null` when no present optic on the device reports temperature, and devices with neither interfaces nor present optics are omitted.

## Readiness

`/ready` answers a different question from `/api/v1/health`: not "is this process
alive" but "does it have anything to serve yet". It returns `503` with
`{"status":"not_ready", ...}` until at least one device reaches sync, then `200`
with `{"status":"ready", ...}`. The body is otherwise the health payload.

It **latches**: once a device has been live, the process stays ready even if every
device later goes stale. An orchestrator that removed the process because telemetry
went stale would take away the only thing that reports the staleness.

`/ready` lives outside `/api/v1` because it is infrastructure rather than data, and
it is served only when `api.rest` is enabled.

With `server.auth` configured, `/ready` is the only endpoint that needs no token:
an orchestrator's probe carries none.

## Events

`/api/v1/events` is a bounded journal of state transitions, for consumers that poll rather than hold a WebSocket open. Counter, CPU/memory (`resources`), optical power, and `clock_skew_seconds` samples never appear in it; only these do:

| `type` | `change` | fields |
|---|---|---|
| `device` | `changed` (`field` is `telemetry_state` for any of the 18 enabled `domain`s, with `from` and `to`; or `field` is `software_version`, `boot_time`, or `last_config_change`, `domain` is `system`, when a known value changes), `removed` (a reload dropped the device, or changed its entry: a changed entry is stopped, removed and started with fresh state, so its `removed` is followed by `changed` `UNKNOWN`→`LIVE` and `appeared` entries under the same name) | `domain` |
| `interface` | `appeared` (`field` is `oper_state`, `to` the first known state, absent when none is known yet), `changed` (`field` is `oper_state`, `admin_state`, `telemetry_state` or, on a LAG bundle, `lag_degraded` (`true`/`false`), with `from` and `to`), `removed` | `interface` |
| `lldp` | `appeared`, `changed`, `disappeared` | `interface` (local), `neighbor_id`; a `changed` entry carries `field` `unstable` with `from` and `to` (`true`/`false`) when a neighbour's attributes start or stop flipping (see [Neighbor](#neighbor)) |
| `optic` | `appeared`, `removed` | `interface` |
| `isis` | `appeared`, `changed`, `disappeared` (`field` is `adjacency_state`, with `to`; no `from`) | `interface`, `neighbor_id` (system-id); no `level`, so a Level 1 and a Level 2 adjacency to the same neighbour on one interface look alike (the WebSocket `isis_update` and REST carry `level`) |
| `ospf` | `appeared`, `changed`, `disappeared` (`field` is `adjacency_state`, with `to`; no `from`) | `interface`, `neighbor_id` (neighbor router-id) |
| `bfd` | `appeared` (`field` `session_state`, `to`), `changed` (`field` is `session_state` or `failure_transitions`, with `from` and `to`), `disappeared` | `interface`, `neighbor_id` (local discriminator) |
| `hardware` | `changed` (`field` is `psu_fault_count`, `fan_fault_count`, `temp_alarm_count`, or per-module `switchover_ready`, `redundant_role`, `equipment_mismatch` with `interface` set to module name, `from`, `to`) | `domain` (`hardware`), `interface` (module name when module-scoped) |
| `alarm` | `appeared` (`field` is `severity` with `to`, or `alarm_state` when severity unknown), `changed` (`field` is `alarm_state`, `severity`, `text`, `resource`, or `type_id` with `from` and `to`), `disappeared` | `domain` (`alarms`), `neighbor_id` (alarm `id`) |
| `ntp` | `changed` (`field` is `synchronized` or `system_peer`, with `from` and `to`) | `domain` (`ntp`) |
| `qos` | `changed` (`field` is `pfc_watchdog_detected`, with `from` and `to`; ordinary queue drops are sampled, not journaled) | `domain` (`qos`), `interface`, `neighbor_id` (PFC priority) |
| `pipeline` | `changed` (`field` is `error_count`, only on `0` → `>0` onset per component/reason; ordinary drops and table utilization are sampled, not journaled) | `domain` (`pipeline`), `interface` (component), `neighbor_id` (reason) |
| `forwarding` | `appeared`, `removed` (VRF lifecycle), `changed` (`field` is `enabled`, `aft_state_synced` per VRF, or device-level `fib_anomalies` on `0` ↔ `>0` transitions; route counts are not journaled) | `domain` (`forwarding`), `interface` (VRF name when VRF-scoped) |
| `evpn` | `changed` (`field` is `evi_state` on EVI oper state transitions, or `esi_state` / `esi_df` on ESI changes), `appeared` / `removed` (ESI lifecycle; route and MAC counters are not journaled) | `domain` (`evpn`), `interface`, `neighbor_id` (ESI) |
| `vxlan` | `changed` (`field` is `vti_state` on VTI oper state transitions, or `vni_state` on VNI oper state transitions), `appeared` (`field` is `vtep_appeared`, `to` is peer IP), `disappeared` (`field` is `vtep_disappeared`, `from` is peer IP); tunnel metadata, VNI bindings, flood counts, and identical refreshes are not journaled | `domain` (`vxlan`), `interface` (VTI when tunnel/VNI-scoped), `neighbor_id` (VNI string or remote VTEP IP) |

```json
{"events":[
  {"seq":41,"timestamp":"2026-09-04T11:12:03.4+02:00","type":"interface","device":"lab-arista","interface":"Ethernet3","change":"changed","field":"oper_state","from":"UP","to":"DOWN"},
  {"seq":42,"timestamp":"2026-09-04T11:12:03.4+02:00","type":"lldp","device":"lab-arista","interface":"Ethernet3","neighbor_id":"00:00:5e:00:53:5c|Ethernet1/21","change":"disappeared"}
 ],"oldest":1,"newest":42,"gap":false}
```

An entry's `timestamp` carries the collector's local offset (`Z` only when the
collector runs in UTC), where REST fields are always UTC: parse the offset.

Pass `?tail=1` (or `?tail=true`, with optional `device=X` and `limit=L`) to fetch
the newest up to `limit` entries directly (still ordered oldest-to-newest) instead
of paging with `since`. Links and `resources` samples are not journaled: every link
change is already an `lldp` entry on one of its ends. A transceiver's optical readings are samples, not transitions; its staleness is the `optics` domain's `device` entry. On Junos, where modules are named by port, a transceiver seen before its interface is reported in its `appeared` entry under the component name (`FPC0:PIC0:PORT1:Xcvr0`); it is still one transceiver, and its `removed` entry carries the interface name. `device=X` answers 404 once X has left the configuration; poll without it to see the `removed` entry.

Continue from the `seq` of the last event returned. Use `newest` instead only when the page held fewer than `limit` events: after a full page, `newest` would skip what the page did not reach. `since` defaults to 0, i.e. everything still held. `oldest`, `newest` and `gap` describe the whole journal, even when `device=` filters the page. `oldest` is the earliest sequence still held; when `gap` is true, entries between your `since` and `oldest` were evicted and a snapshot from `/api/v1/devices/...` is the way to resynchronise.

The journal is per process and lost on restart, where sequences start again at 1. A `since` above `newest` therefore means the process restarted: `gap` is true, and a snapshot is again the way to resynchronise. Startup records one `appeared` entry per interface, neighbour, transceiver and IS-IS adjacency, so size `api.events_buffer` to the estate, or skip that burst by starting from the `newest` of a first poll.

A first value is learned, not changed: an interface whose `oper_state` was unknown and becomes `UP` produces no `changed` entry. `limit` defaults to 100. The journal holds `api.events_buffer` entries (default 1000); at 0 it is disabled and `/api/v1/events` answers 404 `NOT_FOUND` with a message naming the setting (`events are disabled (api.events_buffer: 0)`).

## Errors

```json
{"error":{"code":"DEVICE_NOT_FOUND","message":"device \"foo\" does not exist"}}
```

| HTTP | code |
|------|------|
| 400 | `INVALID_REQUEST` (malformed `since` or `limit`) |
| 401 | `UNAUTHORIZED` (a bearer token is configured and missing or wrong) |
| 404 | `DEVICE_NOT_FOUND`, `INTERFACE_NOT_FOUND`, `OPTIC_NOT_FOUND`, `DOMAIN_NOT_ENABLED`, `NOT_FOUND` |
| 405 | `INVALID_REQUEST` (the API is read-only) |

## WebSocket stream

Connect to `/api/v1/stream` and send a subscribe request. Every message carries
`schema_version`, currently `"1"`.

```json
{"subscribe": {
  "devices": ["lab-arista"],
  "metrics": ["interface.rx_bps", "interface.tx_bps", "interface.state", "lldp.neighbor"],
  "snapshot": true,
  "min_interval_ms": 1000
}}
```

- `devices`: device names, or `["*"]`/omitted for all. An unknown device name is an error.
- `metrics`: required, must not be empty. Names from `/api/v1/metrics`; `interface.*`, `lldp.*`, `optics.*`, `isis.*`, `ospf.*`, `bfd.*`, `hardware.*`, `bgp.*`, `lsdb.*`, `alarms.*`, `resources.*`, `ntp.*`, `qos.*`, `pipeline.*`, `forwarding.*`, `evpn.*`, and `vxlan.*` expand to a whole domain (registered names `bgp.*` and `lsdb.*` pass expansion and subscribe validation, while live/snapshot WebSocket streaming covers the fifteen non-REST-only domains — `interface`, `lldp`, `optics`, `isis`, `ospf`, `bfd`, `hardware`, `alarms`, `resources`, `ntp`, `qos`, `pipeline`, `forwarding`, `evpn`, and `vxlan` — plus `device_update`). Only the requested interface/optics fields appear in updates.
- `snapshot`: send current state before live updates (each such message carries `"snapshot": true`).
- `min_interval_ms`: minimum delay between flushes to this client. Updates are coalesced per entity, so a slow or throttled client receives the latest value, never a backlog.

The server replies with an acknowledgement listing the expanded metric names:

```json
{"schema_version":"1","type":"subscribed","devices":["lab-arista"],"metrics":["interface.rx_bps","interface.state","interface.tx_bps","lldp.neighbor"]}
```

### Messages

```json
{"schema_version":"1","type":"interface_update","device":"lab-arista","interface":"Management1",
 "telemetry_state":"LIVE","rate_state":"OK","oper_state":"UP",
 "rx_bps":13927.7,"tx_bps":290491.8,"timestamp":"2026-09-01T23:07:22.239697Z"}
```

```json
{"schema_version":"1","type":"lldp_update","device":"lab-arista","local_interface":"Management1",
 "neighbor_id":"00:00:5e:00:53:5c|Ethernet1/21","neighbor_state":"PRESENT","telemetry_state":"LIVE",
 "change":"appeared","neighbor":{ /* the Neighbor object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"device_update","device":"lab-arista",
 "telemetry":{"interface":{"state":"STALE","connected":false,"last_receive":"...","last_error":"EOF"},
              "lldp":{"state":"LIVE","connected":true,"last_receive":"...","last_error":null}},
 "timestamp":"..."}
```

```json
{"schema_version":"1","type":"optic_update","device":"lab-arista","interface":"Ethernet53",
 "telemetry_state":"LIVE","present":true,"transceiver":{ /* the Optic object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"isis_update","device":"lab-mx204-01","interface":"et-0/0/2.0","level":2,
 "system_id":"0000.0000.0001","adjacency_state":"UP","telemetry_state":"LIVE",
 "change":"appeared","adjacency":{ /* the ISISAdjacency object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"ospf_update","device":"lab-iosxr","interface":"TenGigE0/0/0/3","area":"10",
 "neighbor_router_id":"192.0.2.5","adjacency_state":"FULL","telemetry_state":"LIVE",
 "change":"appeared","adjacency":{ /* the OSPFAdjacency object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"bfd_update","device":"lab-arista","interface":"Ethernet1",
 "discriminator":"4097","session_state":"UP","telemetry_state":"LIVE",
 "change":"appeared","session":{ /* the BFDSession object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"hardware_update","device":"lab-arista",
 "telemetry_state":"LIVE","hardware":{ /* the DeviceHardware object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"alarm_update","device":"lab-iosxr","id":"0/RP0/CPU0:PSU_FAULT",
 "severity":"MAJOR","alarm_state":"ACTIVE","telemetry_state":"LIVE",
 "change":"appeared","alarm":{ /* the Alarm object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"resources_update","device":"lab-iosxr",
 "telemetry_state":"LIVE","resources":{ /* the DeviceResources object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"ntp_update","device":"lab-arista",
 "telemetry_state":"LIVE","ntp":{ /* the DeviceNTP object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"qos_update","device":"lab-arista",
 "telemetry_state":"LIVE","qos":{ /* the DeviceQoS object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"pipeline_update","device":"lab-junos",
 "telemetry_state":"LIVE","pipeline":{ /* the DevicePipeline object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"forwarding_update","device":"lab-iosxr",
 "telemetry_state":"LIVE","forwarding":{ /* the DeviceForwarding object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"evpn_update","device":"lab-arista",
 "telemetry_state":"LIVE","evpn":{ /* the DeviceEVPN object above */ },"timestamp":"..."}
```

```json
{"schema_version":"1","type":"vxlan_update","device":"lab-arista",
 "telemetry_state":"LIVE","vxlan":{ /* the DeviceVXLAN object above */ },"timestamp":"..."}
```

- An interface that no longer exists arrives as `{"type":"interface_update","interface":"...","removed":true}`;
  a transceiver that was removed the same way, as `{"type":"optic_update","interface":"...","removed":true}`.
  A device removed by a configuration reload arrives as `{"type":"device_update","device":"...","removed":true}` and sends nothing further unless the reload re-adds it: a changed entry is removed, then starts again with fresh state under the same name.
- `present` appears in an `optic_update` only when the client subscribed to `optics.present`; `transceiver` only when it subscribed to `optics.transceiver`.
- `change` on an LLDP message is `appeared`, `changed` or `disappeared`. Telemetry loss is never reported as `disappeared`; it shows up as `telemetry_state: "STALE"` and a `device_update`.
- `change` on an `isis_update` follows the same shape: `appeared`, `changed` or `disappeared`; an update carrying no state change (a leaf other than `adjacency_state`) omits `change` entirely. A disappeared adjacency is sent like LLDP: `adjacency_state: "REMOVED"`, `change: "disappeared"`, no `removed` key, and it is kept for 10 minutes before it stops being reported at all.
- `ospf_update` includes top-level `network_instance` (and `adjacency.network_instance`) when the adjacency belongs to a non-default VRF; both are omitted (`omitempty`) for the default VRF.
- `isis_update` (and its embedded `adjacency`) carries the neighbour hostname the LSDB topology knows when the event is sent. At startup the initial `appeared` events usually go out before the LSDB has synced, so `neighbor_hostname` is `null` in them even when a source is configured; a REST read or a WebSocket `snapshot` taken after the sync is current.
- Errors are `{"type":"error","code":"INVALID_REQUEST","message":"unknown metric \"interface.nope\""}`; the connection stays open so the client can retry with a corrected request.
- Only changing operational state is streamed. Static metadata is not resent every second.
- A client whose write blocks for 10 seconds is disconnected with close code 1013 (try again later). The close frame follows the messages already in flight, so the client sees it once it reads again; a client that does not read within a further 5 seconds is dropped without one (abnormal closure, 1006). NetStateX never lets a slow consumer slow telemetry collection.

Minimal consumer:

```python
import asyncio, json, websockets

async def main():
    async with websockets.connect("ws://127.0.0.1:8080/api/v1/stream") as ws:
        await ws.send(json.dumps({"subscribe": {"metrics": ["interface.rx_bps", "interface.tx_bps"]}}))
        async for message in ws:
            print(json.loads(message))

asyncio.run(main())
```

## Enumerations

This section lists every enumeration used in the API, with values and what a
client should do.

### telemetry_state

Whether NetStateX is receiving data for an entity or domain.

| Value | Meaning | Client action |
|-------|---------|---------------|
| `UNKNOWN` | Never received valid data for this entity. | Wait for sync; the entity is being learned. |
| `LIVE` | Updates arriving within tolerance. | Normal operation. |
| `STALE` | Data was received before but stopped (stream dropped, or silence beyond `stale_after`). | Rates are null. Alert or investigate the source. |

Applies to: interfaces, LLDP neighbours, optics, IS-IS adjacencies, topology
sources, OSPF adjacencies, BFD sessions, BGP neighbors/peer-groups, hardware,
alarms, resources, NTP, QoS, pipeline, forwarding, EVPN, VXLAN, and per-domain health in
`Device.telemetry`.

### rate_state

Whether derived rates on an interface are trustworthy.

| Value | Meaning | Client action |
|-------|---------|---------------|
| `INITIALIZING` | Waiting for a second counter sample. | `rx_bps`, `tx_bps`, etc. are null. Wait one sample interval. |
| `OK` | Both rx and tx rates have values. | Normal operation. |
| `STALE` | Rates nulled because telemetry went stale. | Same as `telemetry_state: STALE`. |
| `UNSUPPORTED` | The platform exports no counters for this port (`juniper-junos-acx`: every physical port). | Rates and utilization never arrive; do not wait or alert on them. Status, speed and capacity are live. |

### oper_state / admin_state

OpenConfig operational and administrative status as reported by the device.

| Value | Meaning |
|-------|---------|
| `UP` | Interface is operational (oper) or enabled (admin). |
| `DOWN` | Interface is down. |
| `TESTING` | Interface is in test mode. |
| `UNKNOWN` | State not known. |
| `DORMANT` | Interface is waiting for external action. |
| `NOT_PRESENT` | Interface hardware is not present. |
| `LOWER_LAYER_DOWN` | Interface is down because a lower layer is down. |

The values are the OpenConfig `oper-status` / `admin-status` enum with the
module prefix stripped.

### neighbor_state

LLDP neighbour lifecycle.

| Value | Meaning | Client action |
|-------|---------|---------------|
| `PRESENT` | Neighbour is currently seen on the interface. | Normal. |
| `REMOVED` | Neighbour disappeared; kept for `lldp_removed_retention` (default 10 min), then purged. | Update your model; the adjacency is gone. |

### adjacency_state (IS-IS)

IS-IS adjacency state, as reported by the device, plus a synthetic state.

| Value | Meaning | Client action |
|-------|---------|---------------|
| `UP` | Adjacency is established. | Normal. |
| `INIT` | Adjacency is initialising. | Wait; not yet usable. |
| `DOWN` | Adjacency is down. | Investigate. |
| `REMOVED` | Adjacency disappeared; kept for 10 minutes, then purged. | Update your model. |

The device reports `UP`, `INIT`, `DOWN`, etc. NetStateX adds `REMOVED` after a
delete or a resync miss.

### link state

LLDP link state (same values as `neighbor_state`).

| Value | Meaning |
|-------|---------|
| `PRESENT` | Link is active. |
| `REMOVED` | Link disappeared; kept for `lldp_removed_retention`. |

### link confirmed

| Value | Meaning |
|-------|---------|
| `true` | Both ends see each other (reverse match). |
| `false` | Only one end sees the other, or both use MAC port IDs so interface names cannot be resolved. |

### session_state (BFD)

BFD peer session state as reported by the device (`UP`, `DOWN`, `INIT`, `ADMIN_DOWN`), plus synthetic `REMOVED` kept for 10 minutes after a delete or resync miss before purge.

### alarm_state

| Value | Meaning | Client action |
|-------|---------|---------------|
| `ACTIVE` | Alarm is currently raised on the device. | Surface / alert per `severity`. |
| `CLEARED` | Alarm cleared on delete or resync miss; retained for `lldp_removed_retention` (default 10 min) then purged. | Clear active alert state. |

### event type

The `type` field in `/api/v1/events` entries.

| Value | Meaning |
|-------|---------|
| `interface` | Interface state transition. |
| `lldp` | LLDP neighbour transition. |
| `optic` | Transceiver appeared or removed. |
| `isis` | IS-IS adjacency transition. |
| `ospf` | OSPFv2 adjacency transition. |
| `bfd` | BFD session transition or failure transition count change. |
| `hardware` | Hardware PSU/fan/temp fault count or module HA status change. |
| `alarm` | System alarm appeared, changed, or cleared (`disappeared`). |
| `ntp` | NTP `synchronized` or `system_peer` change. |
| `qos` | QoS PFC watchdog detection counter change. |
| `pipeline` | ASIC/NPU hardware error counter onset (`0` → `>0`). |
| `forwarding` | VRF appeared/removed, VRF `enabled` or `aft_state_synced` change, or device `fib_anomalies` `0` ↔ `>0` transition. |
| `evpn` | EVPN instance oper-state change, or ESI appearance/removal/state/DF change. |
| `vxlan` | VTI or VNI operational state transition, or remote VTEP IP appearance/disappearance. |
| `device` | Device telemetry domain state change, `facts` change, or device removed. |

### event change

The `change` field in `/api/v1/events` entries.

| Value | Meaning |
|-------|---------|
| `appeared` | Entity became known. For interfaces, `field` is `oper_state`, `to` is the first known state. |
| `changed` | A state field changed. `field` names the field, `from` and `to` show values. |
| `disappeared` | Entity went away (LLDP neighbour, IS-IS/OSPF adjacency, BFD session, cleared alarm, or VXLAN remote VTEP). |
| `removed` | Entity removed (interface, optic, device dropped from configuration, forwarding VRF, or EVPN ESI). |

### WebSocket message type

The `type` field in WebSocket messages.

| Value | Meaning |
|-------|---------|
| `subscribed` | Subscription acknowledged. |
| `interface_update` | Interface state or metrics. |
| `lldp_update` | LLDP neighbour state. |
| `device_update` | Device telemetry health. |
| `optic_update` | Transceiver state. |
| `isis_update` | IS-IS adjacency state. |
| `ospf_update` | OSPFv2 adjacency state. |
| `bfd_update` | BFD peer session state. |
| `hardware_update` | Device hardware rollup and modules. |
| `alarm_update` | System alarm state. |
| `resources_update` | Device CPU and memory utilization. |
| `ntp_update` | Device NTP state and servers. |
| `qos_update` | Device QoS queues and PFC state. |
| `pipeline_update` | Device ASIC/NPU pipeline counters and hardware table utilization. |
| `forwarding_update` | Device VRF inventory, AFT sync, route summaries, and FIB anomalies. |
| `evpn_update` | Device EVPN instances, L2/L3 VNI counts, and Ethernet Segments. |
| `vxlan_update` | Device VXLAN tunnel interfaces, deduplicated VNIs, and remote VTEPs. |
| `error` | Error response (connection stays open). |

### WebSocket close codes

| Code | Meaning | Client action |
|------|---------|---------------|
| 1001 | Server shutting down (going away). | Reconnect after a delay. |
| 1013 | Client too slow (write blocked for 10 s). A client that stays stalled 5 s longer sees 1006 instead. | Reconnect and consider increasing `min_interval_ms`. |

### SR flags and algorithms

`flags` on prefix-SIDs and adj-SIDs, `sr_flags` and `sr_algorithms` on nodes are
passed through as the device reports them: OpenConfig identity names, not an
enumeration of NetStateX's own. Values seen on Junos 23.4R2 (MX204 LSDB source):

| Field | Values seen | Meaning |
|-------|-------------|---------|
| adj-SID `flags` | `VALUE`, `LOCAL`, `BACKUP` | the SID is an absolute label (so `label` is set), locally significant, protected by a backup path |
| prefix-SID `flags` | `NODE` | the SID identifies the node (a node SID) |
| node `sr_flags` | `IPV4_MPLS` | the node accepts SR-MPLS for IPv4 (SR-Capabilities I-flag) |
| `sr_algorithms` | `SPF`, `STRICT_SPF`, or `[]` | algorithms 0 and 1; `[]` when the node's LSP carries no SR-Algorithm sub-TLV, as on the Arista border leaves of the reference backbone, which still carry an SRGB and prefix-SIDs |

Other identities of the OpenConfig model (`NO_PHP`, `EXPLICIT_NULL`, `SET`,
`PERSISTENT`, ...) appear as the device sends them. A prefix-SID's `algorithm`
is the number the device reports (0 SPF, 1 strict SPF, 128–255 flexible
algorithms; only 0 seen). An adj-SID's `weight` is the device-reported
load-balancing weight (0 on every adj-SID seen).

See [integration.md](integration.md) for how to join these enumerations across
entities.
