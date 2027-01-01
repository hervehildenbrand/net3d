# Platform compatibility

This file tracks **real tested behaviour**, not vendor claims. Words have exact meanings:
*tested* = validated on hardware with the OS version named; *experimental* = implemented from
documentation only; *planned* = not implemented.

## Summary

| Platform | Counters | LLDP | Optics | IS-IS adj | `isis_lsdb` | OSPF adj | System | Hardware (PSU/Fan/Temp) | LAG / LACP | BFD | Alarms | Resources | NTP | QoS | Pipeline | Forwarding | EVPN | VXLAN |
|----------|:--------:|:----:|:------:|:---------:|:-----------:|:--------:|:------:|:-----------------------:|:----------:|:---:|:------:|:---------:|:---:|:---:|:--------:|:----------:|:----:|:-----:|
| Arista EOS 4.34.0F, 4.34.5M | OK | OK | OK ¹ | OK ² | no ³ | opt-in ¹⁴ | OK ⁹ | OK ¹⁰ | OK ¹¹ | OK ¹² | opt-in ¹⁵ | OK ¹⁶ | OK ¹⁷ | opt-in ¹⁸ | opt-in ¹⁹ | opt-in ²⁰ | opt-in ²¹ | opt-in ²² |
| Cisco IOS XR 25.2.2 | OK ⁴ | OK | OK ⁵ | opt-in ⁷ | no ³ | OK ¹³ | OK ¹³ | OK ¹³ | OK ¹³ | OK ¹³ | OK ¹⁵ | OK ¹⁶ | OK ¹⁷ | opt-in ¹⁸ | opt-in ¹⁹ | opt-in ²⁰ | no | no |
| Juniper Junos (MX204) | OK | OK | OK | OK | OK | opt-in ¹⁴ | OK ⁹ | state only ¹⁰ | agg + lacp ¹¹ | OK ¹² | OK ¹⁵ | OK ¹⁶ | OK ¹⁷ | opt-in ¹⁸ | opt-in ¹⁹ | opt-in ²⁰ | no | no |
| Juniper Junos Evolved (PTX) | OK | OK | OK | OK | experimental ⁶ | opt-in ¹⁴ | OK ⁹ | OK ¹⁰ | OK ¹¹ | OK ¹² | OK ¹⁵ | OK ¹⁶ | OK ¹⁷ | opt-in ¹⁸ | opt-in ¹⁹ | opt-in ²⁰ | no | no |
| Juniper Junos (ACX5448), `juniper-junos-acx` | RE only ⁸ | OK | no | OK | no ³ | no ¹⁴ | OK ⁹ | no ¹⁰ | agg + lacp ¹¹ | no ¹² | no ¹⁵ | OK ¹⁶ | OK ¹⁷ | no ¹⁸ | no ¹⁹ | opt-in ²⁰ | no | no |
| `openconfig` (generic) | untested | untested | untested | no ⁷ | no ³ | no ¹⁴ | untested | untested | untested | untested | untested ¹⁵ | untested ¹⁶ | untested ¹⁷ | opt-in ¹⁸ | opt-in ¹⁹ | opt-in ²⁰ | no | no |

¹ QSFP28 modules may not report per-lane power on some ports; SFP+ modules work.
² Tested on EOS 4.34.5M (Level 2 adjacencies matching the CLI); not on 4.34.0F.
³ Config rejects it: `isis_lsdb` is accepted only on `juniper-junos` and `juniper-junos-evo` (EOS's OpenConfig LSDB is empty).
⁴ Physical interface counters refresh about every 45 s.
⁵ OpenConfig `/components/component/transceiver` remains empty on XR 25.2.2; `cisco-iosxr` instead subscribes to 17 targeted subpaths of native `Cisco-IOS-XR-controller-optics-oper` (`30 s` SAMPLE) for transceiver identity, per-lane power/bias (0.01 dBm / 0.01 mA), alarms, module temperature/voltage (`/100`), and EEPROM thresholds (0.1 dBm). Tested on N540-24Z8Q2C-M.
⁶ Not live-tested as an LSDB source; an MX204 route reflector is recommended instead.
⁷ `cisco-iosxr` supports IS-IS as an opt-in domain (`default: false`, `ON_CHANGE`); `openconfig` does not subscribe to IS-IS.
⁸ The forwarding engine exports no physical-port counters, so every physical port reports `rate_state: UNSUPPORTED` with null rates; status, speed and capacity are live. Only the routing-engine interfaces (`em0`, `lo0`, `bme0`, ...) carry counters and rates. Supported on 23.4R2-S8.7.
⁹ Tested: PTX EVO 24.4 populates all five `/system/state` leaves (`hostname`, `software-version`, `boot-time`, `current-datetime`, `last-configuration-timestamp`); `arista-eos` subscribes to the `/system/state` container because EOS 4.28.13.1M (`DCS-7010T-48`) rejects individual leaf paths `/system/state/software-version` and `/system/state/last-configuration-timestamp` (`InvalidArgument`), whereas `/system/state` works on both EOS 4.28 and 4.34 (and falls back to `component[name=EOS]/state/software-version` if absent); MX204 23.4 and ACX5448 23.4 subscribe to `/system/state` as a container (no `software-version`/`boot-time` under `/system/state`; MX204 reports `software-version` on `Routing Engine0` under `/components/component/state`).
¹⁰ Tested: EOS 4.34/4.28 and PTX EVO 24.4 answer `/components/component/{state,power-supply/state,fan/state}` with IEEE-754 32-bit big-endian `bytesVal` (`ieeefloat32`) on PSU power/voltage/current leaves, `uintVal` fan RPM (EOS also mirrors fan speeds onto `SENSOR` components `FanSensor*`, filtered by component type), and `doubleVal` temperatures (EOS `DomTemperatureSensor*` and PTX `PORT`/`TRANSCEIVER` temps excluded from chassis `max_temp_c`). OpenConfig populates zero chassis temperature thresholds on all probed platforms; native per-sensor thermal limits (and descriptions on EOS) are collected inside the `hardware` stream on `arista-eos` (`eos_native:/Sysdb/environment/temperature/config/tempSensor`, `ON_CHANGE`, validated on both EOS 4.28 and 4.34) and `cisco-iosxr` (`Cisco-IOS-XR-sysadmin-fretta-envmon-ui:environment/oper/temperatures`, `SAMPLE` >= 60 s). `juniper-junos` (MX204 23.4, `component/state` only), `juniper-junos-evo` (PTX 24.4, unconfigured `alarm-threshold: 0` dropped), and `juniper-junos-acx` (ACX5448 23.4, no `/components` model) expose no native thermal threshold leaves.
¹¹ Tested: EOS 4.34.5M answers `aggregation/state/{lag-type,lag-speed}` (Mbps; omits `aggregation/state/member`, so members are derived from `ethernet/state/aggregate-id` and LACP) plus `lacp/interfaces/interface/members/member/state` (`synchronization`: `IN_SYNC`/`OUT_SYNC`, `collecting`, `distributing`, `activity`) over `ON_CHANGE`. MX204 23.4 rejects `ethernet/state/aggregate-id` leaf path (`InvalidArgument`), so `juniper-junos` and `juniper-junos-acx` omit it while keeping `aggregation/state` and LACP.
¹² Tested: EOS 4.34.5M, MX204 23.4, and PTX EVO 24.4 answer `/bfd/interfaces/interface` with `peers/peer[local-discriminator]/state/{session-state,remote-session-state,local-diagnostic-code,remote-diagnostic-code,failure-transitions,last-failure-time,local-address,remote-address,subscribed-protocols}`. ACX5448 23.4 rejects `/bfd` (`Unsupported subscription path`), so `juniper-junos-acx` omits the `bfd` stream.
¹³ Tested on N540-24Z8Q2C-M using local `username netstatex` in built-in `group read-only-tg`: `/system/state/{hostname,software-version,boot-time,current-datetime}` (omitting `last-configuration-timestamp`, which closes the stream with EOF), `/components/component/{state,power-supply/state,fan/state}` (PSU output power/voltage and fan RPM arrive on sibling `SENSOR` components `0/PM*-Output Power`, `0/FT*-FAN_* speed` and are merged onto their parent PSU/fan component), LAG/LACP, `/bfd/interfaces/interface` (`ON_CHANGE`), and OpenConfig OSPFv2 adjacencies (`/network-instances/network-instance/protocols/protocol[identifier=OSPF]/ospfv2/areas/area/interfaces/interface/neighbors/neighbor/state`, `ON_CHANGE`).
¹⁴ `juniper-junos` and `juniper-junos-evo` support OSPFv2 as an opt-in domain (`default: false`, `ON_CHANGE`); `arista-eos` supports OSPFv2 as an opt-in domain (`default: false`, `ON_CHANGE`) via native `eos_native:/Shark/routing/ospf/ospfExport` (EOS 4.28 and 4.34 reject OpenConfig `ospfv2` neighbor/state paths with `InvalidArgument`); `juniper-junos-acx` and `openconfig` do not subscribe to OSPFv2.
¹⁵ `alarms` (`/system/alarms/alarm`): `ON_CHANGE` default-on on `cisco-iosxr`, `juniper-junos`, and `juniper-junos-evo`; `ON_CHANGE` opt-in (`default: false`) on `arista-eos` because EOS 4.28 rejects `/system/alarms/alarm` with `InvalidArgument`; `SAMPLE` (30 s) default-on on `openconfig`; unsupported on `juniper-junos-acx`.
¹⁶ `resources`: `SAMPLE` (30 s) default-on everywhere. `openconfig`, `arista-eos`, `juniper-junos`, and `juniper-junos-evo` subscribe to `/system/cpus/cpu/state`, `/system/memory/state`, and `/components/component/cpu/utilization/state`; `juniper-junos-acx` omits component CPU (no `/components` model); `cisco-iosxr` replaces `/system/memory/state` with native `Cisco-IOS-XR-nto-misc-oper:memory-summary/nodes/node/summary`. On `juniper-junos` and `juniper-junos-evo`, rolled-up `memory` uses the active/primary `CONTROLLER_CARD` component (`Routing Engine0` / `RE0`) from `hardware` instead of `/system/memory/state/used`; on `juniper-junos-acx` (no `/components` model), `used_bytes`/`free_bytes`/`utilization_pct` are `null`.
¹⁷ `ntp`: `SAMPLE` (60 s) default-on everywhere. OpenConfig `/system/ntp/{state,servers/server/state}` on `openconfig`, `arista-eos`, `juniper-junos`, `juniper-junos-evo`, and `juniper-junos-acx`; native `Cisco-IOS-XR-ip-ntp-oper:ntp/nodes/node/{status,associations}` on `cisco-iosxr`.
¹⁸ `qos`: `SAMPLE` (30 s) opt-in (`default: false`). `openconfig` subscribes to OpenConfig `/qos/interfaces/interface/output/queues/queue/state` and `/qos/interfaces/interface/pfc/pfc-priorities/pfc-priority/state`; `arista-eos` (EOS 4.34 & 4.28) subscribes to `/qos/interfaces/interface/output/queues/queue/state` only (EOS 4.28 rejects `/qos/.../pfc`); `cisco-iosxr` pairs OpenConfig queue state with native `Cisco-IOS-XR-qos-ma-oper:qos/interface-table/interface/output/service-policy-names/service-policy-instance/statistics` (keyless `class-stats` sequence per policy-map); `juniper-junos` subscribes to OpenConfig queue state (clamped ≥ 2 s); `juniper-junos-evo` adds `/interfaces/interface/ethernet/state/counters/jnx-pfc-statistics` (clamped ≥ 2 s); unsupported on `juniper-junos-acx` (no `/qos` model).
¹⁹ `pipeline`: `SAMPLE` (30 s) opt-in (`default: false`). `openconfig` subscribes to `/components/component/integrated-circuit/pipeline-counters` and `/components/component/integrated-circuit/utilization`; `arista-eos` (EOS 4.34 & 4.28) subscribes to the `/components/component/integrated-circuit` container only (EOS 4.28 rejects child `pipeline-counters/*` and `utilization/*` subpaths with `InvalidArgument`); `cisco-iosxr` pairs OpenConfig `drop`/`errors`/`utilization` with native `Cisco-IOS-XR-fretta-bcm-dpa-npu-stats-oper:dpa/stats/nodes/node/npu-numbers/npu-number/display/trap-ids` (strictly allowlisted); `juniper-junos` subscribes to OpenConfig `pipeline-counters` plus `/junos/system/linecard/npu/memory` (Junos emits NPU memory utilization under `/components/component/properties/property[name=mem-util-*]/state/value`, clamped ≥ 2 s); `juniper-junos-evo` subscribes to OpenConfig `pipeline-counters` (which covers `drop`, `errors`, and `control-plane-traffic`) plus `utilization` (clamped ≥ 2 s); unsupported on `juniper-junos-acx` (no `/components` model).
²⁰ `forwarding`: `SAMPLE` (60 s) opt-in (`default: false`, supported on all six adapters). Never subscribes to full FIB/RIB tables (`/ipv4-entry`, `/ipv6-entry`, `/label-entry`, `/rib`, or bare `/afts`). `openconfig` subscribes to `/network-instances/network-instance/state`, `/afts/state-synced`, and `/afts/aft-summaries`; `arista-eos` pairs `/network-instances/network-instance/state` (`SAMPLE` 60 s) with native `eos_native:/Sysdb/l3/intf/input/status/system/intfStatus` (`vrfId`→VRF name) and `eos_native:/Shark/routing/routeSummary/aggregated` (`ON_CHANGE` per-VRF IPv4/IPv6 FIB route counts excluding built-in `martian`/`receive`/`receiveBcast`, tested on EOS 4.28/4.34/4.36); `juniper-junos`, `juniper-junos-evo`, and `juniper-junos-acx` subscribe to `/network-instances/network-instance/state` (VRF inventory, type, RD, enabled, description; route counts stay `null` where routers do not export `aft-summaries`); `cisco-iosxr` adds native `Cisco-IOS-XR-fib-common-oper:fib/nodes/node/protocols/protocol/vrfs/vrf/summary` (deduplicated across RP/LC forwarding nodes so route totals are never double-counted).
²¹ `evpn`: `ON_CHANGE` opt-in (`default: false`) on `arista-eos` (`SkipPrefilter: true`). Subscribes to Arista OpenConfig `/arista/eos/evpn/evpn-instances/evpn-instance` (EVI name, RD, import/export RTs, VNI, VLAN ID, and oper-state) paired with native `eos_native:/Sysdb/evpn/status` (`vxlanEnabled`, `imetLabel`, `brIdToL3VrfName`), never subscribing to per-MAC or per-IP host tables. Unsupported on other platforms.
²² `vxlan`: `ON_CHANGE` opt-in (`default: false`) on `arista-eos` (`SkipPrefilter: true`). Subscribes strictly to native `eos_native:/Sysdb/interface/status/eth/vxlan/vtiStatus` (VTI tunnel state leaves, source interface/IP, UDP port, and `vlanToVniMap` / `vrfToVniMap` VLAN/VRF-to-VNI mappings) and `eos_native:/Sysdb/vxlan/vtepHwStatus/vtepStatus` (learned remote VTEP IPs across `vxlanHwHerTunnel` / `vxlanTunnel`); explicitly excludes per-MAC FDB tables (`/Smash/vxlan/hardware/fdbStatus`) and unnamed numeric counter tables (`/Smash/vxlan/counter/vxlanCounter`). Unsupported on other platforms.

See the detailed table below for OS versions and gNMI capabilities.

## Detailed compatibility

| Platform | OS version | gNMI | OC interfaces | Counters | Speed | LLDP | Native fallback | Status |
|----------|-----------|------|---------------|----------|-------|------|-----------------|--------|
| Arista DCS-7280SR3A-48YC8-R | EOS 4.34.0F | 0.7.0, JSON/JSON_IETF/ASCII, plaintext | openconfig-interfaces 3.7.2 | in/out octets, pkts, errors, discards, fcs-errors, carrier-transitions; 1 s SAMPLE; typed values | `ethernet/state/port-speed` identityref (`SPEED_1GB`…`SPEED_200GB` seen) | openconfig-lldp 0.2.1; ON_CHANGE works; `last-update-time` heartbeat every 30 s | none needed | **tested** (gnmic and the NetStateX engine: counters, rates, utilization, LLDP, multi-device); optics: **tested** (identity and per-lane power via Subscribe, fixture `transceiver.json`); IS-IS: **unverified on hardware** (the adjacency path itself is only proven empty, on a switch with no IS-IS instance; a loopback-only instance confirmed the OpenConfig shape); IS-IS LSDB (`isis_lsdb`): **not supported**, config rejects it because the OpenConfig LSDB is empty under every subscription mode (Sysdb `publishLsdb = false`); Arista SR state comes from the Junos LSDB instead |
| Arista DCS-7280SR3K-48YC8-F | EOS 4.34.5M | 0.7.0; plaintext and TLS (`ssl profile`) both used; `provider eos-native` and `notification timestamp send-time` work | openconfig-interfaces 3.8.0 | as the DCS-7280SR3A, on the Ethernet and Management ports; **none for Vlan, Loopback or Vxlan** | as the DCS-7280SR3A | openconfig-lldp 0.2.1, ON_CHANGE | none needed | **tested** at 2 s / 5 s with the NetStateX engine: counters (octets equal to the CLI), rates, LLDP, optics, WebSocket; **IS-IS: Level 2 adjacencies** UP as in the CLI (up-since can equal BFD's last-up) |
| Arista DCS-7050SX3-48YC8-R | EOS 4.34.5M | 0.7.0; plaintext only (TLS not tried); `provider eos-native` and `notification timestamp send-time` work | openconfig-interfaces 3.8.0 | in/out octets, pkts, errors, discards on the Ethernet, Management and Port-Channel interfaces; none for Vlan, Loopback or Vxlan | `ethernet/state/port-speed`; **Port-Channel has none**; bundle capacity now comes from `aggregation/state/lag-speed` (see [api.md](api.md#lag-bundles-and-members)) | openconfig-lldp 0.2.1, ON_CHANGE | none needed | **tested**: counters (octets equal to the CLI), rates, LLDP, optics, the links inside a leaf pair joined in `/api/v1/links`; IS-IS not tested on this model |
| Juniper MX204 (Junos) | 23.4R2-S4.11 | 0.7.0; advertises JSON/PROTO/ASCII/JSON_IETF but Subscribe accepts **PROTO and JSON only**; clear-text on **port 32767** (whatever `extension-service request-response grpc clear-text port` names) behind a term in your routing-engine filter; local view-only account | openconfig-interfaces 3.0.2 | in/out octets, pkts, errors, discards, unicast/multicast/broadcast, pause, fcs-errors, carrier-transitions, plus per-queue leaves; **2 s sample floor** (1 s delivers nothing); fresh every sample, values byte-identical to the CLI; **a zero-valued counter is sent once**, non-zero ones every interval | `ethernet/state/port-speed` identityref, bare (`SPEED_100GB`, `SPEED_10GB`, `SPEED_1GB`; pseudo interfaces say `SPEED_10MB`) | openconfig-lldp 0.2.1; ON_CHANGE works (initial sync, then silence); key `<chassis MAC>-<port-id>`; flat `management-address` with `IPv4` type; `port-id-type INTERFACE_NAME`; `last-update` is seconds, not a timestamp | none needed | **tested** with gnmic and the NetStateX engine (counters, rates, utilization, capacity, metadata, LLDP, links; 0 decode errors); optics: **delivered** as `/components/component` named `FPC0:PIC0:PORT1:Xcvr0` (the triple is the interface's `a/b/c`, joined by the adapter), four lanes per 100G module, module-level power only on the SFP+; IS-IS: **tested** (ON_CHANGE, 0 decode errors); IS-IS LSDB (`isis_lsdb`): **tested** as a source with two route reflectors (Level 2, `netstatex_telemetry_decode_errors_total` 0 after the full sync; `/api/v1/isis/topology` pinned against a 10-LSP capture, `testdata/juniper-junos-23.4R2-S4.11/isis-lsdb-onchange.json`) |
| Juniper ACX5448 / ACX5448-M (Junos), `juniper-junos-acx` | 23.4R2-S8.7 (22.4R3-S6.5 with gnmic only) | 0.7.0, 448 models; PROTO/JSON only on Subscribe, clear-text 32767 behind a term in your routing-engine filter, local view-only account | openconfig-interfaces 3.0.2 (2.5.0 on 22.4) | **the forwarding engine exports no physical-port counters** (empty heartbeats under any path form, native or provisioned sensor); the unkeyed `state/counters` SAMPLE answers for the routing-engine interfaces only (`bme0 em0 em1 em4 em5 lo0`, plus `lsi`), every 2 s; `em4` exports `in-octets` only and stays `INITIALIZING`; `ethernet/state/counters` (MAC-level: CRC, pause, frame sizes; no octets) arrives once with the sync and is unmapped | `ethernet/state/port-speed` in the ON_CHANGE `ethernet/state` container, bare identityref | ON_CHANGE, the MX204 shape; local identity leaves answer | none exists | **supported without port counters**: **23.4 ignores leaf and keyed paths**, so the adapter subscribes to the `state` and `ethernet/state` containers (ON_CHANGE: status, description, MTU, type and speed for every interface, then silence) and keeps the counters sample as the interface domain's heartbeat; no `/components`, so no optics domain; physical ports `UNSUPPORTED`. **Tested** with gnmic and the NetStateX engine: interfaces, LLDP neighbours and IS-IS adjacencies all match the CLI; 0 decode errors. The RE can pause the counters heartbeat for more than 5 s right after a BFD flap: the domain goes `STALE` for ~120 ms, and every interface returns to `LIVE` with it. A new session's initial sync costs the RE a few seconds of CPU (75 % idle for ~5 s, 97 % steady) |
| Juniper PTX10001-36MR (Junos Evolved) | 24.4R2-S4.11-EVO | 0.7.0; advertises JSON/PROTO/ASCII/JSON_IETF but Subscribe accepts **PROTO and JSON only**; clear-text on **port 32767** (fronted by nginx on Evolved) behind a term in your routing-engine filter, which on Evolved does not see management-port traffic; local view-only account | openconfig-interfaces 3.0.2 | the MX204 set, fresh every 2 s and byte-identical to the CLI; **2 s sample floor**; **a down port sends no counter at all**, an up port's zero counters once; **the `state/counters` container also carries per-queue statistics** (82 % of the stream), so `juniper-junos-evo` subscribes to the 16 `state/counters` leaves and 2 `ethernet/state/counters` pause leaves (`in-mac-pause-frames`, `out-mac-pause-frames`), which Evolved answers with exactly those leaves | `ethernet/state/port-speed` identityref, bare (`SPEED_100GB`, `SPEED_400GB`) | openconfig-lldp 0.2.1, the MX204 shape (ON_CHANGE, key `<chassis MAC>-<port-id>`, flat `management-address`, `INTERFACE_NAME`), plus `custom-tlvs` and `capabilities` subtrees | none needed | **tested** with gnmic and the NetStateX engine (counters, rates, utilization, capacity, metadata, LLDP, links, WebSocket; 0 decode errors); optics: **delivered** as `/components/component` named `FPC<a>:PIC<b>:PORT<c>:Xcvr0` with a correct `state/transceiver` leafref, four lanes per module (`doubleVal`, within 0.03 dB of the CLI) and power at module level too; one gRPC connection carrying four concurrent Subscribe RPCs sees some refused `Unauthenticated` on every (re)connect, retried by the engine (typically 3 refusals per router, every stream synced after retry); IS-IS: **tested** (ON_CHANGE, 0 decode errors, several links to one neighbour included); IS-IS LSDB (`isis_lsdb`): **experimental** (config accepts it on this platform, but it was not live-tested as a source; an MX204 route reflector is the recommended source instead, since it never showed the auth race above) |
| Cisco N540-24Z8Q2C-M (IOS XR) | 25.2.2 | 0.10.0, JSON_IETF/ASCII/PROTO (no JSON), TLS on **port 9339** (the gRPC server port 57400 is separate); self-signed certificate `CN=ems.cisco.com`, pinnable; local `read-only-tg` account works for Subscribe | openconfig-interfaces 3.0.0 | in/out octets, pkts, errors, discards, plus unicast/multicast/broadcast, fcs-errors, unknown-protos, carrier-transitions, last-read-time. **Physical interface counters come from a cache refreshed about every 45 s**; SAMPLE below that returns duplicates with a repeated timestamp; `Null0` dropped by adapter | `ethernet/state/port-speed` identityref, bare (`SPEED_25GB`, `SPEED_100GB` seen); `negotiated-port-speed` reports `SPEED_UNKNOWN` | openconfig-lldp 0.2.1; ON_CHANGE works; flat `management-address`; `ttl`/`age`/`last-update` present; neighbour key is `<system-name>#<port-id>` | `Cisco-IOS-XR-controller-optics-oper` (17 targeted subpaths for DOM, temperature/voltage, identity, alarms & EEPROM thresholds; OpenConfig transceiver path is empty) | **tested** with `netstatex` across all default domains (counters, rates, LLDP, native optics, OSPFv2 adjacencies, BFD, system, hardware PSU/fan/temp rollup, alarms, resources, NTP; 0 decode errors) |
| Cisco N540-24Z8Q2C-M (IOS XR) | 7.4.2 | server enabled and listening, but SYNs are punted by the NPU and never reach the Linux namespace. Not a firewall, ACL or configuration fault; needs TAC or an upgrade. | - | - | - | - | - | **blocked in the router**, not on the network |

## Known platform details (confirmed on hardware unless stated)

### Arista EOS 4.34.0F
- Encodings advertised: JSON, JSON_IETF, ASCII (no PROTO). Get returns JSON_IETF blobs with uint64 as strings; **Subscribe returns typed values** (`uintVal`, `stringVal`, …) regardless of the requested encoding.
- Notification timestamps are the leaf's **last change time** (EOS default `notification timestamp last-change-time`): unchanged leaves keep old timestamps while still being sampled every second. `suppress_redundant` is ignored.
- ON_CHANGE validated for `oper-status` and LLDP neighbors (initial sync + updates only on change).
- Identityrefs may carry a module prefix (`openconfig-if-ethernet:SPEED_1GB`) at leaf level and none inside containers.
- Empty list (no LLDP neighbors) = no updates, only `sync_response`.
- `openconfig-interfaces` deviations: `in-unknown-protos`, `last-clear`, `resets`, `state/logical`, `state/cpu` unsupported.
- `openconfig-lldp` 0.2.1: flat `management-address`/`management-address-type` leaves; `ttl`, `age`, `last-update` replaced by `arista-lldp-augments:registration-time` / `last-update-time`; neighbor list key `id` is a device-generated index.
- Speed identities `SPEED_10MB` … `SPEED_800GB`, `SPEED_UNKNOWN`.
- `state/description` is omitted when no description is configured; `state/mtu` is 0 on every interface; `state/type` carries the `iana-if-type:` prefix at leaf level.
- **Optics decimal leaves are `doubleVal` under Subscribe**, not decimal strings: `input-power`, `output-power` and `laser-bias-current` all arrive typed (`-30` for an uncabled lane's power, `0` for bias, `rx-los: true` as `boolVal`), matching EOS's typed-value behaviour on every other leaf.
- A transceiver's identity leaves (`date-code`, `form-factor`, `serial-no`, `vendor`, `vendor-part`, `vendor-rev`) arrive in an earlier notification than `present`, on the same component; the store handles that ordering.
- `transceiver.json` (`testdata/eos-4.34.0F/`) is a Subscribe ONCE capture from `Ethernet1`, an SFP+ (`SFP_PLUS`, `ETH_10GBASE_SR`): the QSFP28 in `Ethernet53` advertised its four lanes but delivered no `input-power`, `output-power` or `laser-bias-current` under either Get or Subscribe, only `index`, `description`, `rx-los`, `tx-failure` and `rx-cdr-lol`. `Ethernet2` and `Ethernet16` (also SFP+) deliver the power leaves; `Ethernet4`/`Ethernet5` deliver only `index`.
- `supply-voltage/instant` arrives in its own notification, prefixed to `transceiver/state/supply-voltage` with a bare `instant` leaf, and is mapped to `supply_voltage_v`; `rx-cdr-lol` is mapped per lane; `date-code`, `connector-type`, `vendor-rev`, and `enabled` remain unmapped.

### Arista EOS 4.34.5M (DCS-7280SR3K, DCS-7050SX3)
Everything listed for 4.34.0F holds. Measured with `provider eos-native`, `notification timestamp send-time` and plaintext:
- **Logical interfaces carry name, `type` and `ifindex` only**: Vlan, Loopback and Vxlan export no `oper-status`, no `admin-status` and no counters. They appear with a null `oper_state` and `rate_state` INITIALIZING. Per-interface staleness ignores them: an interface the device never samples cannot stop reporting. Before that fix, they went STALE whenever `stale_after` was shorter than their sparse update cadence.
- `notification timestamp send-time` stamps every sample with its send time instead of the leaf's last change. Rates and counters are unaffected.
- `provider eos-native` serves gNMI from the `Octa` agent instead of `OpenConfig`, with the same OpenConfig data.
- The agent's CPU cost follows the switch's state, not the sampling interval:
  - a DCS-7280SR3K with 100 VRFs:
    - OpenConfig agent: about 15 % of one core idle, 13 % at 10 s and 15 % at 1 s sampling;
    - Octa: 14.5–19 % at 2 s;
  - a 7050SX3 leaf: Octa about 4 %;
  - start-up burst: about 120 % for 30 s.
- Port-Channel interfaces carry counters but no `port-speed`, so they have no capacity or utilization.
- **BGP (`bgpEOS`):** omits `peer-groups/peer-group/state/peer-type` and `peer-groups/peer-group/afi-safis/afi-safi/state/prefixes` (EOS 4.28/4.34 reject both with `InvalidArgument`), while keeping all 13 non-secret neighbor paths (`L2VPN_EVPN` active + received/installed/sent prefixes, `IPV4_UNICAST`, `IPV6_UNICAST`), `peer-groups/peer-group/state/peer-as`, and `network-instances/network-instance/interfaces/interface/state/interface`.
- **OSPFv2 (`ospfEOS`):** uses native `eos_native:/Shark/routing/ospf/ospfExport` over `ON_CHANGE` (OpenConfig `ospfv2` neighbor paths return `InvalidArgument`).
- **Hardware thermal thresholds (`hardwareEOS`):** pairs OpenConfig `/components/component/...` with `eos_native:/Sysdb/environment/temperature/config/tempSensor` over `ON_CHANGE` (validated on EOS 4.28, EOS 4.34, and modular EOS chassis: initial sync once, 0 B steady-state traffic, `DomTemperatureSensor*` skipped, `"-Infinity"` sentinels ignored cleanly). Provides sensor `description`, `high_warn_c` (`overheatThreshold`), `high_alarm_c` (`criticalThreshold`), and finite `low_alarm_c` (`lowTempThreshold`).
- **Power supplies (`hardwareEOS`)** use two additional `ON_CHANGE` subscriptions. OpenConfig can omit a removed supply. The native `eos_native:/Sysdb/hardware/entmib/fixedSystem/powerSupplySlot` tree reports a missing supply as `powerSupply: null`. The `eos_native:/Sysdb/environment/archer/power/status/powerSupply` tree reports supply health in `state`. NetStateX ignores watt readings from this second tree and keeps the OpenConfig measurements.
- **EVPN & VXLAN (`evpnEOS`, `vxlanEOS`):** opt-in `ON_CHANGE` streams pinned against EOS 4.34.0F (`testdata/eos-4.34.0F/{evpn,vxlan}.json`) with strict bounded-cardinality allowlists (never per-MAC FDB, per-IP host tables, or unnamed VXLAN counters).

### Cisco IOS XR 25.2.2 (N540)

- **Encoding is not a preference.** Subscribe under `json_ietf` returns one opaque
  `jsonIetfVal` object per container; under `proto` it returns per-leaf typed values.
  Only the latter is usable, so the device config needs `encoding: proto`. This is the
  mirror image of EOS, which returns typed values whatever encoding is requested.
- **Get needs `--type STATE`.** The default request type is rejected with
  `InvalidArgument: invalid YangGetGnmi ... Function not implemented`. Counter paths
  are not retrievable by Get at all, under any type; only Subscribe returns them.
  `-e proto` is rejected for Get.
- **Counter cache.** Physical interface counters refresh roughly every 45 s. Between
  refreshes SAMPLE re-sends the previous value *with the previous timestamp*, so a
  duplicate means "no new reading", not "no traffic". A software interface
  (`MgmtEth0/RP0/CPU0/0`) advances its timestamp every second instead, and reads zero.
  Rates computed across real refreshes match `show interfaces`.
- **Subscriptions return whole containers.** A subscription to `state/counters` also
  delivers `name`, `type`, `mtu` and `description`. `type`, `mtu` and `description`
  are mapped by the normalizer like any other `state/*` leaf; `name` still lands
  in the unmapped count, which is the correct and harmless outcome.
- ON_CHANGE is accepted on counters, `oper-status`, `admin-status`, `port-speed` and
  LLDP neighbours. The adapter uses it everywhere except counters, where SAMPLE is
  needed to keep the collector's arrival timers fed.
- **LLDP** keys neighbours by `<system-name>#<port-id>` rather than the device-generated
  index EOS uses, and chassis IDs are in Cisco dotted form (`aaaa.bbbb.cccc`) rather than
  colon-separated. `age` changes continuously, so ON_CHANGE LLDP is effectively a
  steady stream; that leaf is unmapped and causes no semantic churn.
- **Least-privilege Subscribe works with built-in `read-only-tg`.** A hand-picked
  7-task custom taskgroup can run Capabilities and Get but receives
  `PermissionDenied` on every Subscribe.
  Assigning `username netstatex` to IOS XR's built-in `group read-only-tg`
  (strictly `READ` tasks, zero write/execute/debug) allows Subscribe across all
  seven domains with no custom taskgroup or usergroup required.
- **Native optics via `Cisco-IOS-XR-controller-optics-oper`.** OpenConfig
  `/components/component/transceiver` still returns only sync on 25.2.2. Instead,
  the `cisco-iosxr` adapter subscribes (`30 s` SAMPLE) to 17 targeted subpaths
  under `Cisco-IOS-XR-controller-optics-oper:optics-oper/optics-ports/optics-port/optics-info`
  (`optics-present`, `form-factor`, `derived-optics-type`, `transceiver-info`,
  `lane-data`, `optics-alarm-info/{rx-los,tx-fault}/is-detected`, `temperature`,
  `voltage`, and the 8 RX/TX high/low alarm & warning thresholds), cutting payload 16× compared to
  subscribing to the full `optics-info` container (547 KB → 34 KB, 9,226 → 588
  updates per sync). Lane power/bias arrive in 0.01 dBm / 0.01 mA integer units
  (e.g. `-4000` = `-40.00` dBm for no light), thresholds in 0.1 dBm integer
  units, and `Optics<a/b/c/d>` component names resolve automatically to the
  matching physical interface (`TenGigE<a/b/c/d>`, `GigabitEthernet<a/b/c/d>`,
  `HundredGigE<a/b/c/d>`).
- **Hardware PSU/fan sensor rollup.** IOS XR exports PSU output power/voltage
  and fan RPM on sibling `SENSOR` components (e.g. `0/PM0-Output Power`,
  `0/PM0-Output Voltage`, `0/FT0-FAN_0 speed`) whose `parent` points to `0/PM0`
  or `0/FT0-FAN_0`, while the parent `POWER_SUPPLY` / `FAN` components carry
  `oper-status` and `capacity` (`800 W`) without live watts or RPM. The store
  merges child sensor readings onto their parent PSU/fan component (in any
  arrival order) so `/api/v1/hardware` exposes live PSU watts, voltage, and fan
  RPM alongside status and capacity.
- **Hardware thermal thresholds (`hardwareIOSXR`).** Subscribes to native
  `Cisco-IOS-XR-sysadmin-fretta-envmon-ui:environment/oper/temperatures` at
  `SAMPLE >= 60 s` inside `DomainHardware`, joining multi-level limits (`minor-lo`,
  `major-lo`, `minor-hi`, `major-hi`, `critical-hi`) onto each matching
  `<location>-<sensor-id>` OpenConfig chassis/PSU sensor (including `loc-header`
  entries whose map key carries only `<location>`) while excluding
  transceiver module sensors.
- **OSPFv2 and BFD over `ON_CHANGE`.** OpenConfig OSPFv2 adjacencies
  (`/network-instances/.../protocol[identifier=OSPF]/ospfv2/.../neighbor/state`)
  and `/bfd/interfaces/interface` both work over `ON_CHANGE` and match
  `show ospf neighbor` / `show bfd session` cleanly. XR 25.2.2 exports
  `last-established-time` on OSPF neighbors as relative uptime seconds since
  boot rather than a Unix epoch, so `up_since` comes from the native
  `Cisco-IOS-XR-ipv4-ospf-oper` `neighbor-up-time` instead, sampled every 30 s
  on the same stream because XR does not serve it event-driven. With the `read-only-tg` account the
  result is within 2 s of the router's boot time plus `last-established-time`.
- **Pseudo-interface filtering.** `Null0` is dropped by the adapter before the
  store, matching Junos pseudo-interface filtering.
- **Unsynced router clocks and freshly minted self-signed certificates.** When
  `grpc` is enabled for the first time on a router without NTP whose clock runs
  ahead of UTC, `emsd` sets the
  self-signed certificate's `notBefore` to the router's clock. Pinned TLS
  (`ca_file`) will fail with `certificate is not yet valid` until UTC catches up
  to `notBefore`; once past `notBefore`, certificate pinning works normally for
  the remaining 20-year lifetime.
- `state/mtu` follows the interface configuration (1514 by default, 9216 on the
  jumbo-configured `TenGigE0/0/0/11` captured in the fixture);
  `state/last-change` is 0.
- **Load.** Streaming all seven domains (2 s interface sample) adds minimal load
  on N540-24Z8Q2C-M: `show processes cpu` measured 5–9 % 1-minute / 3–7 %
  15-minute total CPU.


### Juniper Junos 23.4R2-S4.11 (MX204)

- **Encoding.** The capabilities advertise four encodings; Subscribe accepts PROTO
  (per-leaf typed values, `floatVal` for optics) and JSON (base64 `jsonVal` per leaf)
  and refuses JSON_IETF with `Unimplemented: Encoding 4 not supported, Only PROTO/JSON
  encoding supported`. The device config needs `encoding: proto`.
- **Sample floor.** A 1 s `sample_interval` delivers nothing, not even the sync
  response; 2 s and above are honoured to the millisecond. The adapter clamps the
  configured interval to 2 s on this platform.
- **Zero suppression.** The forwarding engine re-sends a counter every interval only
  while it is non-zero: a constant `in-errors` of 3234 came every 2 s, an `in-errors`
  of 0 once. An idle port whose counters are non-zero keeps reporting and its rate
  goes to 0 correctly; a port that never carried a byte is silent after the sync and
  stays `INITIALIZING`. Per-interface staleness is therefore off for `juniper-junos`:
  a silent port is normal here, not a fault. RE interfaces (`fxp0`, `lo0`, `em*`) are
  served by `mib2d` at 1.6 s, zeros included.
- **Leaf, keyed and container paths all work** under STREAM, and one RPC may mix
  ON_CHANGE and SAMPLE subscriptions, so the adapter is the EOS shape. (The ACX5448
  on 23.4R2-S8 silently ignored leaf and keyed paths; that was not a Junos-wide rule.)
- **Interfaces.** 45 names: the physical ports, the RE interfaces and every pseudo
  interface (`cbp0`, `demux0`, `dsc`, `esi`, `fti0-7`, `gre`, `ipip`, `irb`, `jsrv`,
  `lsi`, `mif`, `mtun`, `pimd`, `pime`, `pip0`, `pp0`, `rbeb`, `tap`, `vtep`, plus
  `lc-0/0/0`, `pfe-0/0/0`, `pfh-0/0/0` in the counters stream), no logical units.
  Pseudo interfaces report `SPEED_10MB`, MTU 4294967295 and type `other`, never
  carry a counter and would sit in every view as `INITIALIZING`; **the adapter names
  them and the engine drops them before the store**, so the collector
  shows the physical ports, `lo0`, `fxp0` and the RE's `em2-4`. `lo0` reports
  `SPEED_10MB` and therefore a utilization percentage against 10 Mbps.
- **Optics.** Transceivers are components named `FPC<a>:PIC<b>:PORT<c>:Xcvr0` and on
  this platform `a/b/c` is the interface's `a/b/c` (`et-0/0/1`, `xe-0/1/6`); the
  adapter reads the triple and the store files the module under the one interface
  ending in `-a/b/c`. The `state/transceiver` leafref, which would have made that
  unnecessary, reports `PORT0:Xcvr0` for every port on this MX. 100G modules carry
  four `physical-channels` with power and bias matching the CLI to 0.01 dB and
  zeros at module level; the SFP+ has no channel and carries its power at module
  level, which the normalizer files as lane 0.
  The adapter also accepts the bare port component (`FPC0:PIC0:PORT1`). In the
  MX204 and PTX captures that component carries only `state/oper-status`, never
  `transceiver/state`, so each port has one transceiver. No capture rules out a
  release that reports both, so if two present components resolve to one port,
  both stay under their component names.
- **LLDP** is the ACX shape: key `<chassis MAC>-<port-id>`, `MAC_ADDRESS` chassis
  IDs, `INTERFACE_NAME` port IDs, flat management address. Junos sends one neighbour
  per response and never repeats it under ON_CHANGE, which is what exposed the
  first-response stamp race that `internal/gnmi/session.go` guards against.
- **Load.** RE 97-99 % idle and FPC CPU 6-7 % throughout, top-level `/interfaces/`
  and `/components/` subscriptions included. A top-level `/interfaces/` subscription
  also drags in the ARP and ND tables of every unit; NetStateX never subscribes that
  broadly.
- **Native sensors** (`/junos/system/linecard/interface/`, `/junos/system/linecard/optics/`)
  answer over gNMI too, with the interface record under OpenConfig paths and per-lane
  optics keyed by interface name; not needed.
- **Concurrent Subscribe RPC cap.** Junos `jsd` on MX204 enforces a ~20 concurrent
  gNMI `Subscribe` RPC cap across all clients (`OutOfRange: Maximum number of EOS
  subscribe requests reached`). A single NetStateX instance with all default domains
  plus the forwarding-plane ones (`qos`, `pipeline`, `forwarding`) stays within the limit, but running
  two collectors concurrently against the same MX204 can hit the cap.
- **Low-RTT delivery stall.** On Junos 23.4R2-S8.13 MX204 routers within ≤ 1 ms RTT
  of the collector, `jsd` stalls into ~2.9 s quiet gaps between TCP bursts at 1–3 %
  RE CPU, capping delivery near ~8–9 KB/s (vs 25 KB/s on identical 10 ms-RTT peers)
  and accumulating telemetry lag. Setting `nudge: 5s` on affected devices
  sends a periodic authenticated `Get` (`PROTO`) that flushes `jsd`'s output queue
  (0.05–1.98 s delay at ~17.7 KB/s and 2.2–3.4 % RE CPU). Junos runs AAA on every unary call,
  so use an account that the first method of `authentication-order` accepts;
  otherwise each `Get` logs a rejected login.

### Juniper Junos Evolved 24.4R2-S4.11 (PTX10001-36MR)

Everything in the MX204 section holds (encoding, 2 s floor, leaf and keyed paths,
ON_CHANGE semantics, LLDP shape, the `FPC:PIC:PORT:Xcvr` component names, native
sensors answering too). What differs:

- **The counters container floods.** `/interfaces/interface/state/counters` under
  SAMPLE carries `out-queue/*` per queue (queue number, packets, bytes, drops, buffer
  occupancy) plus `hardware-port`, `transceiver`, `physical-channel`, `high-speed`
  and `oper-status`: 661 unmapped updates/s against 142 mapped on this 36-port box.
  The 16 `state/counters` leaves plus 2 `ethernet/state/counters` pause leaves
  (`in-mac-pause-frames`, `out-mac-pause-frames`) subscribed individually
  deliver exactly themselves (the MX204 answers the leaf form with the container
  plus `init-time`, `parent-ae-name` and `high-speed`, so only Evolved uses it). The ethernet container likewise carries
  `jnx-pfc-statistics` per priority; the adapter subscribes to `port-speed` only.
- **Zero suppression is stronger.** A down port sends no counter at all, not even at
  the sync; an up port's zero `in-errors`/`in-discards` come once. RE-hosted names
  (`lo0`, `re0:mgmt-0`) repeat unchanged values every second. Per-interface staleness
  stays off.
- **The `state/transceiver` leafref is correct** (`et-a/b/c` → `FPC0:PICb:PORTc:Xcvr0`
  for all 36 ports) and `hardware-port` is present. The port-triple join is kept
  because it works on both platforms. The PTX also has a `pfh-0/0/0` pseudo interface
  (type `other`) next to `et-0/0/0`; the store prefers the Ethernet port when two
  names end in the same `-a/b/c`.
- **Optics.** 36 `TRANSCEIVER` components (one per port, `empty true` without a
  module), four `physical-channels` each (`doubleVal`, within 0.03 dB of
  `show interfaces diagnostics optics`), **and** module-level `input-power`,
  `output-power` and `laser-bias-current` on every module (the bias is the sum of the
  lanes). The store keeps the lanes and ignores the module-level value where lanes
  exist. Modules whose port is configured for a speed they do not support read
  −40 dBm, as on the CLI.
- **Interfaces.** 65 names in the counters stream: 36 `et-`, `re0:mgmt-0`, `lo0` and
  the pseudo interfaces (`.dlb0-5`, `.rlb0-5`, `dsc`, `esi`, `fti0-7`, `irb`, `lsi`,
  `pfh-0/0/0`, `pip0`, `vtep`, `.local.`), all dropped by the adapter as on the MX;
  `high-speed` is in Mbps (100000 / 400000; 4154504685 on pseudo interfaces).
  Port-speed identities `SPEED_100GB` and `SPEED_400GB`.
- **Authentication race.** `jsd` behind nginx authenticates per RPC and refuses two of
  three Subscribe RPCs opened at once on one connection (`Unauthenticated: RPC not
  authenticated/authorized`); one `capabilities` call takes 1.5 s when a remote
  method comes before the local password in `authentication-order`. The engine retries: a few
  seconds at start-up, up to one grown backoff period on one stream after an outage.
  gnmic with one connection per process never sees it; the MX204 never showed it.
- **Management-port traffic bypasses the `lo0` filter chain** on Evolved: the
  filter's counters stay at zero for traffic arriving on `re0:mgmt-0`. The filter
  protects the forwarding-plane path only.
- **Load.** RE 98 % idle throughout; the PFE-side daemons (`evo-cda-bt`,
  `EvoAftManBt`, `mib2d`, `ifstatsd`) rise to ~45 % of one core in aggregate while
  the counters stream runs. `show agent sensors` is empty and `show chassis fpc` has
  no CPU column on this fixed-form chassis.
