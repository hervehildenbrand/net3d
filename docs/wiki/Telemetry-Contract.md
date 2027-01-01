net3d can colour cables, map circuit arcs and room DC links by live utilisation, and
show per-port rates in the device panel. The rates come from a **telemetry collector**
that the net3d **server** polls over HTTP. The feature is optional: without a
collector, net3d looks and behaves as if the feature did not exist.

This page is the whole contract. net3d reads two endpoints, a list of device names and
five fields per interface, plus one optional field (`description`), so any collector that serves them works.

## Turning it on

| Variable | Meaning |
|---|---|
| `NETSTATEX_URL` | Collector base URL, e.g. `http://collector:8090`. net3d appends `/api/v1/...`; surrounding spaces and a trailing `/` are ignored. Unset or blank = off. Any other value turns the feature on and is not validated: a wrong or unreachable URL makes the telemetry routes answer `503`, it does not stop net3d from starting. |
| `NETSTATEX_TOKEN` | Optional. Sent as `Authorization: Bearer <token>` on every collector request. Surrounding spaces are trimmed; blank = no header. Ignored when `NETSTATEX_URL` is unset. |
| `BGP_INTERNET_VRFS`, `BGP_EXCLUDED_GROUPS`, `BGP_EXCLUDED_ASNS` | Optional. Which BGP sessions the map draws; see [below](#bgp-peering-transit-and-scrubbing-endpoints-optional). |
| `BGP_SCRUB_ACTIVE_BPS` | Optional. Traffic threshold in bits per second above which a DDoS scrubbing (`VRF_SCRUB`) stub switches from standby to pulsing active alert. Defaults to `100000` (100 kbps). Non-zero BGP prefixes on a scrub link also trigger active alert regardless of bps. |

The variable names come from NetStateX, the collector bundled in
[`services/netstatex/`](https://github.com/hervehildenbrand/net3d/tree/main/services/netstatex); they work with any collector.

With `NETSTATEX_URL` set, `GET /api/meta` includes `"telemetryAvailable": true` and the
Layers panel offers the **live** cable colouring. Unset, the key is absent, the
telemetry routes don't exist (`404`) and the browser makes no telemetry requests.

For a Docker Compose setup, see [Live Telemetry](Live-Telemetry.md).

## Endpoints the collector serves

Both are `GET` requests with `Accept: application/json` (plus the bearer token when
set) and must answer with a 2xx status and a JSON array. Any other status, invalid
JSON, or no answer within **1.5 s** (shorter than the browser's 2 s poll, so slow calls
never pile up) counts as a failure of that call.

### `GET /api/v1/devices`

```json
[{ "name": "FRA1-core-01" }, { "name": "FRA1-core-02" }]
```

Only `name` is read. Any other field (addresses included) is ignored and never
forwarded.

### `GET /api/v1/devices/{device}/interfaces`

`{device}` is a name from the list above, URL-encoded (`/` arrives as `%2F`).

```json
[
  { "interface": "et-0/0/0", "telemetry_state": "LIVE", "capacity_bps": 100000000000, "rx_bps": 12500000000, "tx_bps": 830000000 },
  { "interface": "et-0/0/1", "telemetry_state": "STALE", "capacity_bps": 100000000000, "rx_bps": null, "tx_bps": null }
]
```

| Field | Type | Meaning |
|---|---|---|
| `interface` | string | Interface name, exactly as in your source of truth. |
| `telemetry_state` | string | Only `STALE` matters: the port shows `stale` and turns grey. Any other value (netstatex sends `LIVE` or `UNKNOWN`) counts as healthy. |
| `device_timestamp` | string, optional | The device's own time on the port's newest sample. When the median over a device's ports that are up and have a rate is more than 60 s old, net3d shows all its ports as `stale` and logs one line per device and hour. Without the field nothing is checked. |
| `capacity_bps` | number or null | Line rate in bits per second. Drives every % and colour. `null` or `0`: rates show without a %, and the cable keeps its normal "up" colour. |
| `rx_bps` | number or null | Bits per second received on this port. `null` = not known yet. |
| `tx_bps` | number or null | Bits per second sent from this port. `null` = not known yet. |
| `description` | string or null, optional | The text configured on the port. Used only for the rack view's described server links: a description of the form `<device>_<nic>` whose `<device>` is mounted at the same site draws a dotted link from that port to the device. A collector that omits it changes nothing else; net3d then asks NAPALM for the descriptions when NAPALM is available. |

Other fields (counters, ...) are dropped by net3d's collector client and never reach
the browser. `description` reaches the browser only through the descriptions route
below, and only when it names a device of the same site. A port whose rates are both `null` and that is not `STALE`
(for example, a collector still waiting for its second sample) renders as if it had no
telemetry.

## Logical topology endpoints (optional)

net3d can display a **logical topology view** when the collector serves four additional
endpoints. All four are fetched in parallel with a 5 s timeout; any that answers
contributes its layer to the view.

At map level, the **Physical | Logical** switch changes how the backbone topology is drawn
on the Leaflet canvas:

- **Physical mode:** draws each routed circuit using the path in `CIRCUIT_ROUTES_FILE`
  ([made from a KMZ](Fiber-Paths.md)),
  including any inferred sections. Unrouted pairs use illustrative great-circle arcs.
  Parallel arcs between the same two sites fan slightly apart, while routed paths stay fixed.
  The map also shows live two-way rate beads, IS-IS metrics, alarms, BGP external stubs,
  and zoom-to-enter 3D sites.
  Where links overlap (shared ducts), no link is singled out for being on top: resting the
  pointer there lists every link at that spot, most severe first. Pointing at a row previews
  that link on the map, a click selects it and opens the link inspector with a
  `◀ Path i of N here ▶` switcher to step through the others, and Shift-click adds it to the
  comparison. A click on the stack pins the list, so the arrow keys and Enter work in it; from
  eight links a filter box narrows it by site, circuit id or carrier. A link with nothing
  stacked on it keeps its tooltip.
- **Logical mode:** subtly desaturates the basemap, ignores geographic fiber detours, and
  draws gently curved router-to-router quadratic Bézier arcs that fan parallel corridors and
  bend clear of collinear hubs, with hover spotlighting. Multi-router hubs show a dashed outer
  ring at wide zoom (`z < 7`) and bloom into bearing-ordered router satellite pods (including
  unpacked co-located metro sites) on regional zoom (`z >= 7`, with short router suffixes at
  `z >= 8`). Hovering or clicking a router square isolates its incident links; clicking the
  pod halo opens that site's 2D Logical Diagram.

In both modes, the Layers panel exposes Physical, IS-IS, OSPF and SR (the ones present) plus
**Live bandwidth**, **IS-IS metric**, and **BGP external**. Grey lines indicate stale
telemetry. The tooltip names the router and interface on both ends of each link where
they are known (`?` otherwise), and clicking a link
labels its two ends on the map and keeps the link inspector open across Physical ↔ Logical
toggles. Without telemetry the map draws NetBox circuits only.

On **Physical** circuits, the center of the line shows the source of the geometry.
The legend and the link inspector use the same key, including in the reliability lens.

| Line | Meaning |
|---|---|
| Solid | **KMZ path** follows the selected source trace. |
| Long dashes | **Inferred** bridges a gap between traces or connects a trace to a site. |
| Dots | **No KMZ path** means the loaded routes contain no match. The inspector shows the direct distance between sites when available, shared by grouped circuits. |
| Dash-dot | **Source detail unavailable** covers older exports and invalid or missing source metadata. The map also uses this pattern while routes load or if the request fails. |

Outer dashes flag a partial adjacency or, in the reliability lens, at least three flaps.
Logical links and topology-only lines retain their center dashes for health.

Check **Route coverage** in the link inspector to see the total length, the KMZ and
inferred shares, and counts of gaps and site connections. The inspector measures the
exported path before zoom simplification and rounds each value separately. Short joins
can be hard to see at wide zoom. **Complete KMZ** means the selected source covers the
whole route. **Partial KMZ** means at least one section was inferred. Review equally
ranked matches before relying on a route. Even complete coverage cannot confirm where
the cable was installed. An illustrative arc gives no estimate of fiber length.

At site level, a flat top-down 2D board replaces the 3D room. Rows of pills
(peers, then core routers and border leafs) sit above one row of spine blocks.
Below them, each rack is a tile, grouped by location under a `<location> · N racks`
header. A device that belongs in a tile but has no rack goes in a last group,
`other`. A tile holds the rack's leaf rows, a `+N` chip that unfolds its other
devices, and a chip that unfolds its servers; the End devices toggle hides the
server chips.

Only leaf rows and pills that have spine links carry a strip; a row without spine
links shows its name instead. A strip has one cell per spine, in the order of the
spine blocks. A cell takes the utilisation colour of
the link's busier direction. Green means no live data, grey means stale, and a
hollow red cell with a diagonal means the adjacency is down. A small dot marks a
spine with no link to the switch in the shown layers. With telemetry, the strip
ends with `↑X ↓Y`, the switch's total over its spine links: `↑` is traffic going
up the board, `↓` going down. Telemetry also adds `out · in` to each spine block,
over all its links, and rate beads to the trunk links between pills.

Spine links are not drawn at rest. Hover or select a switch to draw its links
above the tiles, with a rate label on each spine link when live telemetry is
available. Hover or select a spine to
see its share: every strip then shows that switch's rate to that spine (`–` when
it has no link to it), and the other spines' cells dim.

A device's row comes from its role name only, never from the rack it shares. The
first matching rule wins, in this order:

| Role name contains | Drawn |
|---|---|
| `firewall` | in its rack's tile |
| `border` | core row |
| `spine` | spines row |
| `leaf`, `access`, `oob`, `switch`, or `tor` as a separate word (`tor`, `dc1-tor`; not `storage` or `monitor`) | in its rack's tile |
| `core`, `router`, `edge` | core row |
| anything else | core row if it speaks an IGP; otherwise counted in its rack's server chip when it has at least one link (a device with no link is not drawn) |

A saved rule for the exact role name overrides this table, and rows can be added in the editor when layout editing is enabled (see [Layout Editing](Layout-Editing.md)).

Devices that belong to another site are always peers, on the top row.

Rack level is always physical.

### `GET /api/v1/links`

LLDP adjacencies joined from both ends of each link.

```json
[{
  "a": { "device": "core-01", "interface": "et-0/0/0", "chassis_id": "02:…", "port_id": "et-0/0/0", "system_name": "core-01.example.net" },
  "b": { "device": "core-02", "interface": "et-0/0/1", "chassis_id": "02:…", "port_id": "et-0/0/1", "system_name": "core-02.example.net" },
  "state": "PRESENT",
  "confirmed": true,
  "last_seen": "2026-01-01T00:00:00Z"
}]
```

| Field | Meaning |
|---|---|
| `state` | Only `PRESENT` links are kept; `REMOVED` links are dropped. |
| `confirmed` | When `true`, the pair is emitted once (from the alphabetically-first device); unconfirmed links appear twice. |
| `b.device` | `null` for an unmonitored far end; `system_name` is used as the node name. |

net3d's server strips `chassis_id` before facts reach the browser.

### `GET /api/v1/isis/adjacencies`

IS-IS adjacencies per device and interface.

```json
[{
  "device": "core-01",
  "interface": "et-0/0/0.0",
  "level": 2,
  "system_id": "0000.0000.0001",
  "state": "UP",
  "neighbor_hostname": "core-02",
  "telemetry_state": "LIVE",
  "last_update": "2026-01-01T00:00:00Z"
}]
```

| Field | Meaning |
|---|---|
| `state` | `UP` = adjacency up. `REMOVED` adjacencies are dropped. |
| `telemetry_state` | `STALE` appends "stale" to the label and marks the adjacency down. |
| `neighbor_hostname` | Resolved from the LSDB when available; `null` before sync or without an LSDB source. |

net3d's server strips `system_id`, `neighbor_ipv4` and `neighbor_ipv6` before facts reach
the browser.

### `GET /api/v1/isis/topology`

IS-IS link-state database: nodes with Segment Routing info and links with metrics.
Returns empty arrays (`{sources:[], nodes:[], links:[]}`) when no device has LSDB
collection enabled.

```json
{
  "sources": [{ "device": "core-01", "telemetry_state": "LIVE", "synced_at": "2026-01-01T00:00:00Z" }],
  "nodes": [{
    "level": 2,
    "system_id": "0000.0000.0001",
    "hostname": "core-01",
    "prefix_sids": [{ "prefix": "192.0.2.1/32", "index": 1, "label": 16001, "flags": ["NODE"], "algorithm": 0 }]
  }],
  "links": [{
    "level": 2,
    "two_way": true,
    "a": { "system_id": "0000.0000.0001", "hostname": "core-01", "metric": 10, "adj_sids": [{ "value": 24001, "label": null, "flags": ["VALUE", "LOCAL"], "weight": 0 }] },
    "b": { "system_id": "0000.0000.0002", "hostname": "core-02", "metric": 10, "adj_sids": [{ "value": 24002, "label": null, "flags": ["VALUE", "LOCAL"], "weight": 0 }] }
  }]
}
```

net3d uses the LSDB only when at least one source has `telemetry_state: "LIVE"`. SR node
SIDs and adj-SIDs are extracted from `prefix_sids` (flags include `NODE`, algorithm 0)
and `adj_sids` (label from `label ?? value`). Each end's `metric` becomes the IS-IS metric
of that direction: the map's IS-IS tooltip row ends with `metric 10` (or `metric → 1 · ← 10`
when the two ends differ), and the map-only **IS-IS metric** checkbox labels every router
link with the metric each end advertises. Junos keeps one neighbour entry per router pair,
so parallel links between two routers show one metric. Without a live LSDB source, SR
labels and metrics stay dark.

net3d's server strips `system_id`, `router_id`, and all IP addresses (`prefix`,
`addresses`, `neighbor_addresses`) before facts reach the browser.

### `GET /api/v1/ospf/adjacencies`

OSPFv2 adjacencies per device and interface. Served by netstatex for both Cisco IOS-XR
(`cisco-iosxr`) routers and Arista EOS (`arista-eos`, opt-in via
`eos_native:/Shark/routing/ospf/ospfExport`) switches; optional for other collectors (a `404`
response keeps the OSPF layer dark).

```json
[{
  "device": "rtr-pe-bru02",
  "network_instance": "default",
  "interface": "TenGigE0/0/0/3",
  "area": "10",
  "neighbor_router_id": "192.0.2.5",
  "state": "FULL",
  "telemetry_state": "LIVE",
  "last_update": "2026-12-01T18:00:00Z"
}]
```

| Field | Meaning |
|---|---|
| `state` | `FULL` or `TWO_WAY` = adjacency up. `REMOVED` adjacencies are dropped. |
| `area` | Dotted-quad or integer; net3d converts dotted-quad to integer for display. |
| `telemetry_state` | `STALE` appends "stale" to the label and marks the adjacency down. |

OSPF has no hostname TLV, so net3d resolves the remote device and remote port
strictly from unambiguous physical-port LLDP coincidence: subinterfaces
(`/\.\d+$/`, e.g. `HundredGigE0/0/1/1.3000`), logical/SVI interfaces (`Vlan*`, `irb*`, `bvi*`,
`Loopback*`), interfaces with multiple distinct OSPF `neighbor_router_id`s, and ports with
ambiguous LLDP peers are never guessed (`remote` stays `null`). Non-`default` `network_instance`
names are preserved (IP-redacted) in link labels for VRF-scoped adjacencies.

net3d's server strips `neighbor_router_id`, `remote_address`, `neighbor_address`,
`designated_router` and `backup_designated_router` before facts reach the
browser.

## BGP peering, transit, and scrubbing endpoints (optional)

net3d can display automatically discovered **Transit**, **IXP peering**, **Private peering (PNI)**, and **DDoS scrubbing (`VRF_SCRUB`)** links on the world map as radial external stubs (off by default via the **BGP external** checkbox in the map Layers panel) when the collector serves two optional endpoints. A `404` response disables the BGP toggle cleanly.

### `GET /api/v1/bgp/neighbors`

External BGP sessions across monitored routers (iBGP sessions are filtered out on the WAN map stub pipeline). On `/api/telemetry/bgp`, a filter for sessions with an outside network restricts external map stub discovery and interface/optics fan-out to the routers that hold such a session; fabric switches running EVPN, tenant or underlay BGP never trigger external-map interface/optics fan-out and instead surface their per-device BGP summaries in `DevicePanel`, `RackLivePanel`, and `StatusPage`.

```json
[{
  "device": "tls-edge-1",
  "network_instance": "INET",
  "neighbor_address": "192.0.2.1",
  "peer_as": 3356,
  "peer_type": "EXTERNAL",
  "peer_group": "IPV4-AS3356-TRANSIT",
  "description": "TRANSIT: AS3356 - Lumen",
  "session_state": "ESTABLISHED",
  "last_established": "2026-11-29T10:00:00Z",
  "established_transitions": 1,
  "afi_safi": [{ "name": "IPV4_UNICAST", "received": 0, "accepted": 0, "installed": 0, "sent": 120 }],
  "telemetry_state": "LIVE",
  "last_update": "2026-11-29T16:00:00Z"
}]
```

### `GET /api/v1/bgp/peer-groups`

Per-peer-group prefix totals (authoritative on Junos VRFs where per-neighbor inbound counts report `0` over gNMI) plus the VRF's bound physical interface names (`network_instance_interfaces`, used to join `VRF_SCRUB` traffic deterministically).

```json
[{
  "device": "tls-edge-1",
  "network_instance": "INET",
  "peer_group": "IPV4-FRANCE-IX",
  "peer_type": "EXTERNAL",
  "peer_as": 0,
  "afi_safi": [{ "name": "IPV4_UNICAST", "received": 410424, "accepted": 410424, "installed": 90452, "sent": 120 }],
  "network_instance_interfaces": ["et-0/0/1"],
  "telemetry_state": "LIVE",
  "last_update": "2026-11-29T16:00:00Z"
}]
```

Server-side rules:
- `neighbor_address` is stripped before anything leaves the server.
- Only sessions with an outside network are drawn: external peers with a public AS number, in an Internet-facing VRF (`INET`, `DEFAULT`, `GLOBAL` or a name containing `SCRUB`). Override the VRF list with `BGP_INTERNET_VRFS`.
- Leave out customers, route monitors and the like with `BGP_EXCLUDED_GROUPS` (peer-group names, `*` matches any text) and `BGP_EXCLUDED_ASNS`. Nothing is left out by default.
- A peer group is a transit when its name contains `TRANSIT`, a private peering when it contains `PEER` or `PNI`, a scrubbing link when it (or its VRF) contains `SCRUB`, and an exchange otherwise.
- Ports are matched to a peer by its name or AS number in the port description (`Lumen 100G`, `uplink AS3356`). A leading tag settles the category: `TRANSIT: Lumen` (or `ISP:`), `IX: DE-CIX`, `PNI: Cloudflare`, optionally after one more word (`EXT:IX:DE-CIX`). When a router has tagged ports for a peer, plain mentions are ignored.
- Dual-stack `IPV4-*` / `IPV6-*` peer groups are merged into one map stub per PoP and peer/exchange; `DE-CIX-*` sub-exchanges at one PoP fold into a single `DE-CIX` stub whose click drawer lists every sub-exchange.
- DDoS scrubbing stubs (`VRF_SCRUB`) highlight with a pulsing crimson alert whenever traffic is at or above `BGP_SCRUB_ACTIVE_BPS` or inbound/outbound prefixes are non-zero; an always-visible `SCRUB ACTIVE` badge also appears on the map Layers panel even while **BGP external** is toggled off.

## World map alarms & blinking red down-link highlight

When `NETSTATEX_URL` is configured, the world map surfaces live link and external BGP issues directly in a collapsible right-hand **Alarms & Issues** panel (docked below Site Search and above Layers) and highlights down links on the map canvas:

- **Blinking red down-link highlight:** Any internal backbone/circuit arc or external BGP spoke blinks crimson with an outer halo and `⚠ DOWN` / `⚠ k/n DOWN` / `⚠ IGP DOWN` pill whenever a line goes down — specifically:
  - physical port `oper_state: "DOWN"` (when `admin_state` is not `"DOWN"`), optical `RX LOS`, or `TX fault`, or
  - confirmed IS-IS / OSPF adjacency down (`down: true`) or one-way IS-IS adjacency, or
  - non-standby external BGP stub with `0/N` established sessions.
  Blinking stays active across stale samples while down and clears automatically once both the physical port and routing layer cleanly recover. Toggling **Live bandwidth** off hides utilization colors/beads while keeping down-link and error alerts visible.
- **Admin-down suppression:** Intentionally shut interfaces (`admin_state: "DOWN"`) render with a muted `ADMIN DOWN` badge in detail drawers and do not trigger down-link blinking or optical alarms. When every monitored port on a link/stub is admin-down, routing-layer down alarms are suppressed as well.
- **Device-authoritative optical DOM alarms & optic type badges:** Optical RX/TX low and high power alarms/warnings are evaluated strictly from device-reported hardware DOM flags (Junos native `/junos/system/linecard/optics`) or the transceiver's own EEPROM thresholds (OpenConfig `/components/component/transceiver/thresholds` on Arista EOS 4.32+ and Junos, and native `Cisco-IOS-XR-controller-optics-oper` on IOS-XR 25.2.2). When a device reports neither DOM flags nor EEPROM thresholds (such as EOS 4.28), raw RX/TX dBm readings are still shown without inventing hardcoded thresholds; hardware `RX LOS` and `TX fault` flags always alarm. Transceivers without DOM support — such as copper SFPs or legacy 1G optics reporting degenerate all-zero/collapsed/inverted thresholds (e.g. `0.0 / 0.0 dBm`), contradictory per-lane low+high flags, or explicit `dom_supported: false` — have their DOM thresholds, placeholder readings, and DOM power alarms ignored cleanly (labeled `DOM unsupported` / `DOM n/a` in detail drawers and tooltips) while still honoring hardware `RX LOS` / `TX fault`. Optic type pills (e.g. `10G-SFP+-LR`, `QSFP-100G-SWDM4`, `SFP-25G-SR`, `QSFP-100G-ZR4`, `1G-SFP-1000BASE-T`) are derived from `ethernet_pmd`, automatically falling back to recognizable reach/type tokens in `vendor_part` when platforms report `ETH_UNDEFINED` (dropping `OTHER`/`UNSUPPORTED` placeholders), with the raw `vendor_part` surfaced in hover tooltips. Alarm reasons include the device's `warn / alm` thresholds inline, and both the Alarms panel and Link/BGP detail drawers render optic type pills alongside a segmented threshold gauge (red alarm / amber warning / green nominal zones with live RX/TX lane markers) whenever EEPROM thresholds are available.
- **Zoom-to-issue & Inspect:** Clicking an alarm card or **Zoom** auto-unhides required logical layers (or enables the BGP category), frames the affected link or PoP cleanly without crossing the 3D site-entry zoom threshold (`maxZoom <= 11`), and adds a focus halo. **Inspect** zooms and opens the link or BGP detail drawer with a `← Alarms` back button.
- **Missing parts are named:** `/api/telemetry/alarms`, `/circuits`, `/sites/:site/devices`, `/sites/:site/power` and `/topology/*` carry `unavailable: ["<part>", …]` when a collector endpoint (or Prometheus query) behind them failed; the field is absent when everything answered. The panel shows them, for example `⚠ Partial telemetry: device alarms, BFD unavailable`. The last good routing and BGP answer of a failing endpoint is reused for up to 60 s; with the server caches on top, the browser can see it for up to about 105 s.
- **Honest degraded states:** The panel never shows `✓ All clear` during initial loading (`Checking alarms…`) or collector outages (`⚠ Telemetry unreachable` / `⚠ Telemetry partial`).

## How rates are matched to cables

**Names.** Device names must equal the names in your source of truth (NetBox or
Infrahub) exactly, case included. Interface names are matched exactly first; if no
exact hit, a case-insensitive lookup runs, and then a collector name ending in `/1`
stands for a SoT name without the lane (e.g. the collector's `Ethernet49/1` matches
SoT's `ethernet49`). Beyond these fallbacks there is no normalisation and no
subinterface folding: report the physical port the cable lands on. A site view asks for every device at that site that appears in the collector's
device list — both racked devices and active **unracked** site devices
(`SiteDetail.unrackedDevices`, e.g. MPLS routers modeled in NetBox with a site
but no rack assignment). Unracked devices participate in live telemetry, device
facts/hardware health, global search, and the Site Logical View
(only unracked devices with at least one logical link appear on the site board,
keeping unlinked legacy inventory off the canvas).

**Direct cables only.** Each cable is coloured from the ports at its own two ends, so
at least one end must be a monitored device interface. Rates are not carried through
patch panels: a panel-to-panel cable stays uncoloured.

**Direction.** For a cable between ends A and B (either may be unmonitored):

- A→B = A's `tx_bps`, else B's `rx_bps`
- B→A = B's `tx_bps`, else A's `rx_bps`
- the cable's rate is the larger direction; its % is that rate over the smaller
  `capacity_bps` of its monitored ends
- the cable turns grey only when **every** monitored end is `STALE`

In the site diagram, a link drawn from several member cables sums each direction
over the members that are not stale, counts a port once even when a documented
cable and an observed neighbour both describe it, and turns grey only when every
monitored member is stale.

That fallback still uses rates sent alongside `STALE`, so send `null` rates once they
are no longer valid. The device panel shows each port from its own side: ↓ `rx_bps`,
↑ `tx_bps`, and % = max(rx, tx) over `capacity_bps`. net3d does not sum LAG member
speeds: an aggregate interface sent with `capacity_bps: null` shows rates but no %.

A port of a device the collector does not monitor shows the rates of the monitored port
it is cabled to, mirrored: its ↓ is that port's `tx_bps`, its ↑ that port's `rx_bps`,
and its % uses that port's `capacity_bps`. A described link (rack view) is coloured
from the leaf port alone, by the direction rule above.

**Circuits** (map arcs and room DC links) need:

1. terminations scoped to sites: that is what draws the arc between two sites;
2. at least one termination (ideally both) cabled **directly** to a monitored router
   interface. A termination cabled to a patch panel contributes no rates, because no
   collector reports the panel port, so a circuit with panels at both ends stays
   uncoloured.

net3d groups the ports cabled to each circuit by circuit ID and treats the circuit as
one cable between them, with the rules above: with a single monitored end, both
directions come from that router port. The % uses the `capacity_bps` your collector
reports for those router ports, not the circuit's commit rate: a 10G circuit on a
100G port shows its % of 100G.

Circuit rates are built only from sites whose cables net3d has already cached. Set
`PREWARM=1` so every site loads at start; otherwise arcs go live only for sites net3d
has loaded so far (for example, sites someone has opened).

## What net3d serves to the browser

### Rate endpoints

| Route | Response | Polled |
|---|---|---|
| `GET /api/telemetry/sites/:site` | `{ "devices": { "<device>": { "<interface>": { "rxBps", "txBps", "capacityBps", "stale" } } } }` | every 2 s, only while the **live** cable colouring is on or a device panel is open |
| `GET /api/telemetry/circuits` | `{ "circuits": { "<cid>": { "pct", "bps", "stale", "dirs": { "<site>": { "bps", "pct" } } } } }` | every 5 s, only while the map is visible, or in a site with **live** colouring and **DC links** shown |
| `GET /api/telemetry/sites/:site/devices/:device/descriptions` | `{ "described": true, "interfaces": { "<interface>": { "description": "<device>_<nic>" } } }` | once per leaf when a rack is opened; not polled |

`described: false` means the collector does not watch the device or reports no
description for it. Errors: `404 unknown_site` (site not loaded yet), `404
unknown_device` (not mounted at that site), `503 telemetry_unavailable`. This route
keeps the per-IP rate limit.

### Topology endpoints

| Route | Response | Failure |
|---|---|---|
| `GET /api/telemetry/topology/sites/:site` | `{ facts, nodeSids, circuits }` | 404 `unknown_site` when the site isn't cached; 503 `telemetry_unavailable` when every collector endpoint failed |
| `GET /api/telemetry/topology/backbone` | `{ facts, nodeSids, circuits }` | 200 with empty arrays when the site cache is cold; 503 as above |
| `GET /api/telemetry/bgp` | `{ stubs, scrubActiveCount, updatedAt }` | 200 with empty `stubs` when the collector has no BGP data (404); 503 `telemetry_unavailable` when collector BGP calls fail |

Topology endpoints share one upstream fetch (30 s cache) and skip the rate limit. A
partial collector failure returns what succeeded. Each scoped answer is built once
per site (and once for the backbone) and shared by every viewer for 15 s; the site
rate endpoint likewise builds once per site and shares it for 1.5 s.

### Site LLDP (cabling overlay)

`GET /api/sites/:site/lldp[?rack=<rackId>][&retry=1]` returns a whole site's LLDP in
one request: `{ "devices": { "<device>": { "<interface>": [{ "hostname", "port" }] } },
"pending": [ids], "failed": [ids], "total" }`. Devices whose collector `lldp` stream
is `LIVE` (in `/api/v1/devices`) are answered from one `GET /api/v1/lldp` call cached
30 s, with no device login. Every other device falls back to the NAPALM answer
cached for 1 h; missing ones are fetched by a single server-side sweep per site
(2 at a time through the shared NAPALM queue), however many people are looking. The
browser re-checks every 3 s while `pending` is non-empty. Devices that fail are
reported in `failed` for 10 min; `retry=1` re-dials them. A collector without
`/api/v1/lldp` (404) or a down collector simply means NAPALM for every device.

### Gating

The **Physical | Logical** switch appears when at least one capability enables it:

- **Map level**: telemetry available only. Physical draws circuit routes and opens
  sites in 3D; Logical draws the zoom-adaptive curved schematic with regional router pods,
  opens sites in the 2D diagram, and never zoom-enters a site.
- **Site level**: telemetry available (`NETSTATEX_URL` set) **or** NAPALM available
  (NetBox with the NAPALM plugin). Physical shows the 3D room; Logical shows the 2D
  diagram.
- **Rack level**: logical view is not available (always physical).

No new env var or `/api/meta` flag is needed; the existing `telemetryAvailable` and
`napalmAvailable` flags gate the feature. Editing the site diagram's rows additionally needs `LAYOUT_EDIT=1` (or `LAYOUT_PREVIEW=1` for a sandbox). It reuses the existing `layoutEditable` and `layoutPreview` flags.

### What you will see

A network with a gNMI collector typically shows:

- **IS-IS**: adjacencies and LSDB are live.
- **SR**: node SIDs and adj-SIDs appear when at least one LSDB source is `LIVE`.
- **OSPF**: live for Cisco IOS-XR routers via netstatex `/api/v1/ospf/adjacencies`, with remote endpoints resolved strictly from unambiguous physical LLDP links.

Without an LSDB source (collector has `isis_lsdb: false` for all devices), SR labels
and IS-IS metrics stay dark: enable `isis_lsdb: true` on one or two Junos route reflectors. A neighbour reached only over LLDP-less links stays
unresolved until the LSDB provides a hostname.

`pct`/`bps` describe a circuit's busier direction. `dirs` gives each direction, keyed by the
site the traffic leaves: the rate out of a site is that site's own router port tx, else the far
port's rx. A circuit seen from only one site still reports both directions once the circuit list
is loaded (`dirs` is `{}` until then).

Polling pauses in background tabs. Both routes only read what net3d has already cached
from the source of truth; they never query it. `{ "devices": {} }` means "no monitored
device at this site", and the browser stops polling that site. Errors: `GET
/api/telemetry/sites/:site` answers `404 unknown_site` when the site isn't loaded yet;
both routes answer `503 telemetry_unavailable` when the device list failed, or every
device call failed (a partial failure returns what succeeded).

Both routes skip net3d's per-IP rate limit, because every viewer polls and viewers
behind one reverse proxy share one IP. Server-side caches bound the collector load
instead:

| Cached | For | Effect |
|---|---|---|
| device list | 30 s | a device added to the collector appears within 30 s |
| one device's interfaces | 2.5 s | shared by both routes; concurrent viewers share one collector call |
| one device's descriptions | 60 s | at most one extra /interfaces call per device per minute, only while someone opens its rack |
| one device's optics | 30 s | shared across circuits, BGP, and `DevicePanel` (polled every 30 s only while a device panel is open; auto-stops on empty `{ optics: {} }`) |
| circuits response | 1 s | computed at most once per second |
| BGP map response | 5 s | aggregates collector BGP neighbors, peer-groups, and matched interface rates |

While the collector answers, however many viewers are open, it sees at most one
`/devices` call per 30 s and one `/interfaces` call per device per 2.5 s. Failed calls
are not cached: while the collector is failing, requests that arrive together still
share one call, but every later poll tries again. All live views share one logarithmic
colour scale from 0.01 % to 100 %.

## Security

- Only the net3d server talks to the collector. The browser never does, so the Content
  Security Policy needs no change.
- Make the collector reachable **only** by the net3d server: bind it to loopback on the
  same host, or run it as a Compose service with no published port. Never expose it
  publicly.
- Set `NETSTATEX_TOKEN` if your collector supports bearer auth.
- Responses carry only names, rates, utilisation, capacity and a stale flag: no device
  addresses and no raw counters. One exception: the descriptions route returns port
  descriptions of the form `<device>_<nic>` whose `<device>` is mounted at the same
  site. Every other description is dropped on the server.

## Implementations

- **NetStateX** ([`services/netstatex/`](https://github.com/hervehildenbrand/net3d/tree/main/services/netstatex)), the bundled gNMI collector
  for Arista EOS, Juniper Junos and Cisco IOS XR, implements this contract and every optional
  endpoint below. Its own API is described in [api.md](https://github.com/hervehildenbrand/net3d/blob/main/services/netstatex/docs/api.md).

## Reference simulator

[`showcase/telemetry-sim/`](https://github.com/hervehildenbrand/net3d/tree/main/showcase/telemetry-sim) is a dependency-free Node
implementation of exactly these two endpoints (plus a lightweight `/prom/api/v1/{query,query_range}`
stand-in for historical traffic graphs). The showcase runs it
(`pnpm dev:showcase-live`) to show live and historical data without real routers, and it is the
smallest example of a compatible collector.

## Traffic history (Prometheus, optional)

In addition to live gNMI bandwidth, net3d can display historical traffic graphs (`1h`, `6h`, `24h`,
`7d`, `30d` with `Last / Avg / 95th / Peak` statistics and an optional Errors & Discards overlay)
from the Prometheus that scrapes NetStateX, directly or through a Grafana datasource proxy.

### Configuration

| Variable | Meaning |
|---|---|
| `PROMETHEUS_URL` | Base URL to a Prometheus HTTP v1 API (e.g. `http://prometheus:9090` or `https://grafana.example.com/api/datasources/proxy/uid/<uid>`). Unset or blank = feature off (`historyAvailable` omitted from `/api/meta`, history routes return `404`). Independent of `NETSTATEX_URL`. |
| `PROMETHEUS_TOKEN` | Optional Bearer token sent on every Prometheus request. |
| `PROMETHEUS_TOKEN_FILE` | Optional path to a file containing the Bearer token (read once at startup, trimmed; used when `PROMETHEUS_TOKEN` is unset). |
| `PROMETHEUS_TLS_VERIFY` | Default `true`. Set to `false` for self-signed internal certificates. |
| `PROMETHEUS_TIMEOUT_MS` | Per-query upstream timeout in ms (default `15000`). |
| `PROMETHEUS_CONCURRENCY` | Max concurrent Prometheus queries shared across all viewers (default `6`; excess waits up to 10 s, then `429`). One traffic history request uses at most 4 of them at once and ends with `503` after 45 s. |

### Metrics

Devices are discovered from the metrics themselves (cached 5 min) and matched to your source
of truth by name, ignoring case. All series come from NetStateX's `/metrics`, labelled
`device` and `interface`:

| Chart | Metrics |
|---|---|
| Traffic | `network_interface_rx_bytes_total`, `network_interface_tx_bytes_total` |
| Errors & discards | `network_interface_{rx,tx}_errors_total`, `network_interface_{rx,tx}_discards_total` |
| Power | `network_device_power_watts`, `network_psu_power_watts`, and node_exporter's `node_hwmon_power_average_watt` for Linux servers |

A port name is looked up exactly first. If that finds nothing, case is ignored, `ethernet49`
also finds `Ethernet49/1`, and `Po5` finds `Port-Channel5`.

### History endpoints & UI surfaces

| Route | Purpose | Cache TTL |
|---|---|---|
| `GET /api/telemetry/history/interface` | Single port (`device`, `interface`, optional mirrored `fallbackDevice`/`fallbackInterface` for unmonitored servers) or multi-target aggregate (`target=dev:if,...`, max 12) | 30 s (`1h`) to 600 s (`30d`) |
| `GET /api/telemetry/history/circuit` | Resolves cached NetBox circuit `cids` (max 12) oriented `fromSite → toSite`, flipping the far end if the near end is unmonitored or has no data for that port, with optional `ends` fallback for LLDP-only links | 30 s (`1h`) to 600 s (`30d`) |

When `historyAvailable` is true, charts appear on:
1. **World Map WAN links** — clicking a link opens a right-hand traffic history drawer (with per-circuit selector when multiple circuits share an arc).
2. **BGP External drawer** — a Traffic History section appears below Physical Links (with aggregate/per-link switching).
3. **Device Panel & Rack Live Panel** — compact chart icons on each port/link expand an inline traffic chart (automatically mirroring the connected switch port for unmonitored servers, including through passive patch panels).

Security: the browser never sends raw PromQL; all label values are escaped server-side, responses strip scrape metadata (`instance`, `job`) and IPs, and tokens remain server-side only.

## Device Facts, LAG/LACP, BFD & Hardware Health (optional)

When the collector serves live identity, bundle health, BFD, or hardware endpoints, net3d enriches Site, Rack, Device, and WAN Map views automatically (older collectors returning `404` degrade cleanly):

| net3d Route | Collector Endpoint(s) | Cache TTL | What it powers |
|---|---|---|---|
| `GET /api/telemetry/sites/:site/devices` | `GET /api/v1/devices`, `GET /api/v1/hardware` | 15 s | Instant `Live Facts (gNMI)` & `Live Hardware (gNMI)` in `DevicePanel`, NetBox serial/model drift & `<24h` reboot pills, **3D Live Power (W)** and **3D Thermal (°C)** heatmaps, and always-visible **3D crimson hardware fault beacons** in Site & Rack scenes. |
| `GET /api/telemetry/sites/:site/devices/:device/optics` | `GET /api/v1/devices/:device/optics` | 30 s | Inline optic type pills (`SR`/`LR`/`ZR`/`DR`/`SWDM4`/etc.) and DOM power/alarms on `DevicePanel` `Port allocation` rows plus a compact `Optics (gNMI)` transceiver inventory section (including uncabled/unracked ports); fetched on demand while `DevicePanel` is open and stops polling when `{ optics: {} }`. |
| `GET /api/telemetry/circuits` | adds `GET /api/v1/bfd/sessions` + `lag`/`lacp` on `/interfaces` | 5 s | WAN map `BFD DOWN` / `BFD FLAP` badges, BFD diagnostics in `PortHealthDetails`, and degraded LAG / `OUT_SYNC` LACP port alerts. |
| `GET /api/telemetry/events` | `GET /api/v1/events` | 2 s | Compact `Recent Events` gNMI transition journal (BFD flaps/downs, LAG degradation, link state, hardware faults, reboots) in `SiteLivePanel`. |

### Privacy boundary

- Collector `facts.serial_no` and `DeviceDTO.address` (management IP) are consumed strictly server-side (`device-facts.ts`) to compute boolean `drift` flags (`serialMismatch`, `modelDrift`, `recentlyRebooted`) and are never serialized to browser responses.
- `modelDrift` compares the model the device reports with the device type name and with its part number (NetBox `part_number`), and is raised only when neither matches. A type name is free text, so a type named differently from its part number is not drift.
- Collector BFD `local_address` and `remote_address` peer IPs are stripped inside `netstatex.ts` before reaching `circuit-health.ts` or any API route.

### Hardware temperature threshold gauges & headroom ranking

When NetStateX serves per-sensor thermal metadata on `/api/v1/hardware` (`temp_sensors[]` optional additive fields `description`, `low_alarm_c`, `low_warn_c`, `high_warn_c`, `high_alarm_c`, `high_shutdown_c`), net3d projects valid thresholds (`[-40, 150]` °C, positive upper limits, monotonic ordering) and scrubs `description` through `redactIpAddresses`:

- **Platform coverage:** Populated from verified native gNMI subscriptions inside the existing `DomainHardware` stream on `arista-eos` (`eos_native:/Sysdb/environment/temperature/config/tempSensor`, `ON_CHANGE`, EOS 4.28 and 4.34) and `cisco-iosxr` (`Cisco-IOS-XR-sysadmin-fretta-envmon-ui:environment/oper/temperatures`, `SAMPLE >= 60 s`). Platforms that expose no hardware temperature threshold leaves (`juniper-junos` MX204, `juniper-junos-evo` PTX, `juniper-junos-acx` ACX5448) omit limits (`alarm_threshold_c: 0` is dropped) and render plain `°C` readings with no synthesized thresholds or gauges.
- **Compact site poll isolation:** `GET /api/telemetry/sites/:site/devices?view=summary` strips `tempSensors[]` (preserving scalar `ambientTempC`, `maxTempC`, and `tempAlarmCount`, plus `tightestTemp` = `{ label, tempC, limitC }`, the one sensor closest to its own high limit); full per-sensor thresholds and descriptions travel only on `GET /api/telemetry/sites/:site/devices/:device` and server-side `/api/telemetry/alarms`.
- **Headroom ranking & UI surfaces:** `DevicePanel` ranks sensors worst-severity and smallest margin-to-threshold (`highWarnC` / `lowWarnC` / `highAlarmC`) ahead of hotter high-limit ASICs (top 5 by default with a `show all N sensors` toggle), displays `description ?? name`, and renders segmented `[ok | warn | crit]` `TemperatureGauge` bars (`openOkFloor = 0 °C` for upper-only limits, `shutdown` limit in hover tooltips). Breaching non-stale sensors trigger device warnings/alarms and surface up to 3 `tempGauges` inside `MapAlarmsPanel` device cards (`Alarm` / `DEV` filters); stale hardware never raises temperature warnings or gauges.

### QoS, ASIC/pipeline & forwarding (opt-in)

When NetStateX enables the opt-in domains (`qos`, `pipeline`, `forwarding`), net3d reads `GET /api/v1/qos`, `GET /api/v1/pipeline`, and `GET /api/v1/forwarding` server-side (`30 s` cache TTL, piggybacked onto `/api/telemetry/sites/:site/devices`, `/api/telemetry/alarms`, and `/api/status` with zero extra browser polls):

- **Graceful opt-in degradation:** Older collectors returning `404` or collectors with those domains disabled (`[]`) degrade silently to empty maps; `DevicePanel` omits absent `QoS & Queues (gNMI)`, `ASIC / Pipeline (gNMI)`, and `Forwarding / FIB (gNMI)` sections, and `StatusPage` hides the conditional **QoS / Pipeline / Forwarding** card.
- **Privacy & IP redaction:** `route_distinguisher` values pass through `redactIpAddresses` inside `packages/server/src/netstatex.ts` so IPv4/IPv6-formatted RDs (e.g. `192.0.2.10:1586`) are scrubbed to `<redacted-addr>` before reaching browser responses, while ASN-formatted RDs (`65001:100`) stay readable; VRF descriptions are not projected to the browser.
- **Error hold (30 minutes):** the collector's error rate covers only its newest sample, so net3d remembers the RX, TX and FCS error counters it reads. A port stays flagged for 30 minutes after its last error and reports its 30-minute average, or the live rate when that is higher. The memory is per server process: it starts empty after a restart and only knows ports that were polled (WAN circuits and external peers always; other ports while a site is open).
- **Null preservation & alarm thresholds:** Missing route counts (e.g. EOS/Junos VRF-inventory-only devices) and uninitialized/stale rates stay `null` (rendered as `—`, never `0`). Non-stale device alarms trigger `crit` for PFC watchdog storm detections, active ASIC hardware errors, ASIC table utilization `>= 95%`, or `allSynced === false`, and `warn` for ASIC table utilization `>= 85%`, active QoS queue drops (`totalDroppedPps > 0`), or `fibAnomalies > 0`. Routine zero-drop queues and stale payloads never false-alarm.

### Arista fabric: BGP, OSPF, EVPN & VXLAN (opt-in)

When NetStateX enables Arista EOS fabric telemetry (`evpn`, `vxlan`, plus multi-VRF / `L2VPN_EVPN` BGP and opt-in `ospf` via `eos_native:/Shark/routing/ospf/ospfExport`), net3d reads `GET /api/v1/evpn` and `GET /api/v1/vxlan` (`404`-safe, `30 s` server cache TTL) alongside `GET /api/v1/bgp/neighbors` and `GET /api/v1/ospf/adjacencies`:

- **Browser routes & compact split:** `GET /api/telemetry/sites/:site/devices?view=summary` strips deep `vrfs[]`, `esis[]`, and `vnis[]` arrays while retaining scalar health counts (`bgp.down`, `evpn.esiDownCount`, `vxlan.operState`, `vxlan.vniDownCount`, `stale`) for `RackLivePanel` badges (`BGP!`, `EVPN!`, `VXLAN!`) and `SiteLivePanel` rack rollups (`DP!`). Opening `DevicePanel` queries `GET /api/telemetry/sites/:site/devices/:device` on demand for the full VRF/ESI/VNI tables (`BGP (gNMI)`, `EVPN (gNMI)`, `VXLAN (gNMI)`), while `GET /api/telemetry/sites/:site/fabric-index` (`30 s` cache TTL) serves the lazy inverted VRF/VNI/VLAN/ESI index for 2D Site Logical View.
- **Strict IP redaction:** Zero BGP `neighbor_address`, OSPF `neighbor_router_id` / `remote_address` / `designated_router` / `backup_designated_router`, VXLAN `source_vtep` / `remote_vteps[]`, or IPv4/IPv6-formatted route distinguishers survive into browser responses; ASN:NN route distinguishers, VNIs, VLANs, ESIs, ASNs, and counts remain readable.
- **Graceful opt-in degradation & null preservation:** Unconfigured or `404` fabric domains degrade silently to empty maps; unavailable counts (such as EOS `macCount` / `type2Routes` / `type3Routes` / `type5Routes` or VXLAN `dropPkts`) remain `null` (rendered as `—` or omitted, never faked as `0`), stale summaries never trigger `BGP!`/`EVPN!`/`VXLAN!` pills or map alarms, and empty `DevicePanel` sections and `StatusPage` `EVPN / VXLAN` UI hide automatically.


### Datacenter fabric logical views

On a site whose `fabric-index` carries EVPN/VXLAN/BGP data, the 2D Logical Site Diagram offers four **Fabric Layout** views (`Layers` menu, below the role toggles). All are derived client-side from inventory plus the redacted fabric index (`lib/fabricPlane.ts`), with no extra polling and no IPs rendered:

- **Board** (default): the rack-row diagram with a lens per plane: **Underlay** (IS-IS/OSPF links), **EVPN** (overlay sessions) and **BGP** (leaf BGP state), switching without moving the layout. **Hide non-fabric racks** drops racks with no fabric-index device (OOB, storage) and shows an `N hidden` count.
- **Split Clos**: WAN peers on top, border pods and a firewall/BGP edge rail, spines, a VXLAN overlay bus, then VTEP leafs split **L2+L3** vs **L2-only** (toggle **By Role** / **By Hall**). Switches no other section draws (OOB, storage, non-VTEP or missing from the index) sit in a collapsed drawer. Selecting a VRF traces it across both planes.
- **VRF Matrix**: KPI bar (WAN, route reflectors, VXLAN, border) and VRF-sharded border cards with 10-bucket heat strips. Clicking a shard filters the MLAG VTEP pairs below it, each with `O B V M` health bars (OSPF, BGP, VXLAN, MLAG).
- **Swimlanes**: horizontal lanes (WAN core, border edge, spine core, VXLAN rail, access racks by hall, OOB footer) with per-layer toggles, coloured as the view draws them: **IS-IS**, **OSPF**, **BGP EVPN**, **Border BGP**, **VXLAN**. Each leaf row carries its own OSPF · EVPN · VXLAN dots.

Shared pieces:

- **Border Gateway Pods**: border leafs are paired into pods by VRF overlap (Jaccard `>= 0.5`, then odd/even name partners, else a pod of one) and show VRF/VNI counts plus BGP/EVPN/OSPF session counts. A BGP-down or VNI-down fault shows at rest on the pod. Clicking a pod opens a searchable **VRF popover** (name or L3 VNI, down VRFs first, capped at 50 rows); picking a VRF highlights it.
- **Spine badges**: `EVPN RR est/total` and `OSPF up/total` per spine; an EVPN route reflector that terminates no VXLAN (no VNIs) is marked `transit only`. Stale telemetry never colours a badge.
- **Fallback to Board**: the Fabric Layout section is hidden on sites without fabric-index data (e.g. a plain PoP), which keep the standard Logical Site Diagram, and any alternate view reverts to Board while the layout is in Edit mode (`effectiveFabricViewMode`).

### Datacenter 3D Thermal Plume Heat Map

In the physical 3D **Datacenter View** (`SiteLevel`), when a live telemetry collector is available, a 1-click **Thermal** lens (`All | DC & Edge | Internal | Thermal` top-left, or the **Thermal** chip in `SiteLivePanel`) overlays a spatial thermal heat map over saved floor plans without altering Rack View (`RackLevel`):

- **Ambient (inlet) vs Chip limits:** Defaults to **Ambient (inlet)** to surface warm aisles and HVAC hot pockets instead of hot spine ASIC dies. Explicitly named inlet/intake/ambient sensors (e.g. Juniper `INLET-*`) use the median inlet reading; numeric OpenConfig sensors (e.g. Arista `TempSensor#`, `TempSensorP#/#`) fall back to the coolest valid sensor (`5–125 °C`, stale and sentinel readings ignored). A device reports no ambient when its sensors cannot stand in for intake air: "inlet"-named sensors more than `5 °C` above the device's coolest sensor are internal board sensors (e.g. Juniper PTX10001 `CB0:INLET-1`), and a single unnamed sensor (e.g. an MX204 exporting only `Routing Engine0`) is not used. Rack ambient uses the coolest fresh device intake shifted `0.25 m` toward the rack's front (cold-aisle) face (`rotationDeg`). Storage chips (`SATA`, `flash`, `SSD`, `NVMe`, `disk`, `drive`) are never used as intake air because they read several degrees below the air around them. **Chip limits** switches to each rack's tightest sensor: the one with the smallest margin to its own high warning (else high alarm) limit. Sensors without a limit count only when the device reports none at all; its hottest sensor is then judged against a generic `85 °C` and labelled `no device limit`.
- **Fixed vs Relative scale:** **ASHRAE** fixes the ramp to `18–38 °C` (`27 °C` Class A1 recommended, `32 °C` allowable max) for ambient. For chip limits the **Fixed** ramp runs from `40 °C` below the limit to the limit itself, with hot zones starting within `10 °C` of the limit. **Relative** adapts to the site's `[min, max]` with a minimum `4 °C` span clamp so uniform cool halls do not amplify noise into false hot spots.
- **Cage-bounded floor wash & 3D plumes:** Floor IDW heat washes clip strictly to each enclosing cage (`LayoutRoom`, or auto-derived per-location cages when no floor plan is saved) so unmonitored cages render a diagonal slate hatch (`No thermal sensors`) with zero heat bleed across walls. Racks at or above the warn threshold emit 3-shell translucent rising 3D plumes visible across `3/4`, `Top`, `Front`, and `Side` angles; nearby warm racks cluster into clickable **Hot Zones** in both 3D callout pins and the docked bottom-right `SiteThermalLegend`. Hot zones are named after the rack (ambient) or the device and sensor (chip limits) that cause them, never after the nearest aisle.
- **Cold corridors:** Each saved room named `Cold aisle` gets one air temperature in the legend, in both modes: the median intake reading of the racks whose centre is within `1 m` of it, with the rack count and the lowest and highest reading on hover. Aisles without any reading, and sites without a drawn cold aisle, show none.
- **Alert & Rack View isolation:** Healthy overhead trays and DC/BGP arcs dim while the Thermal lens is active, while `DOWN` and actively erroring links remain pulsing at full opacity. Drilling into a rack keeps Rack View's `colorMode` unchanged, and entering Floor-Plan Edit Mode hides the thermal overlay.

## Backbone IS-IS Link Reliability & Carrier SLA

When `NETSTATEX_URL` is configured, net3d continuously evaluates inter-site IS-IS backbone links server-side and persists compact transition logs so operators can inspect rolling `24h`, `7d`, and `30d` SLA availability, flap counts, MTTR, and carrier rollups across the fleet.

### Configuration & persistence

| Variable | Meaning |
|---|---|
| `RELIABILITY_DIR` | Optional directory for backbone link reliability transition logs and snapshots. Defaults to `<LAYOUT_DIR>/reliability`. Retains **31 days** of history (`retentionDays: 31`) with periodic compaction and atomic snapshot writes. |

### State evaluation semantics

Each backbone link (`cid:<cid>` for NetBox-backed circuits, or canonical router pair `edgeId` for IGP-only links) transitions across four states:

- **`up`**: IS-IS adjacency is confirmed UP (two-way, non-stale).
- **`down`**: IS-IS adjacency is down or one-way while the underlying physical ports are **not** administratively shut down. Only `up → down` transitions increment `flaps` (links with `>= 3` flaps in the window are flagged as flapping).
- **`maint` (`ADMIN DOWN`)**: Intentionally shut down (`admin_state: "DOWN"` on monitored end ports). Tracked separately (`maintSec`) and **excluded** from downtime, `availabilityPct`, and flap counts so planned maintenance never penalizes SLA grades.
- **`unknown`**: Collector gap (`> 90 s`), unmonitored period, or stale telemetry. Excluded from the observed denominator (`observedSec = upSec + downSec`); links with `observedSec === 0` report `availabilityPct: null` (`nodata`, rendered as `—`) instead of synthetic `100%`.

A link is also `unknown`, never `down`, while an adjacency is up on its port but the neighbour has no name yet (LLDP and the link-state database arrive later than the adjacency), or while the IS-IS endpoint cannot be read. Device states and adjacencies are judged from one snapshot. A link is no longer tracked once its circuit has left the source of truth, once one of its routers was renamed or moved there (LLDP-only links), or after 7 days without a live adjacency (LLDP-only links).

SLA grades: **four-nines** (`>= 99.99%`), **three-nines** (`>= 99.9%`), **degraded** (`>= 99.5%`), **poor** (`>= 99.0%`), **critical** (`< 99.0%`), and **nodata** (`null`). Percentages strictly below `100%` are floor-clamped to `99.99%` so an impaired link never rounds up to `100%`.

### Routes & UI surfaces

| Route | Purpose | Cache TTL |
|---|---|---|
| `GET /api/telemetry/reliability?window=24h\|7d\|30d` | Fleet summary, carrier SLA rollups, and per-link reliability metrics (with compact recent bucket preview) | 15 s (rate-limit exempt) |
| `GET /api/telemetry/reliability/link?ids=<id,...>&window=24h\|7d\|30d` | On-demand full-window bucket array (`24` / `28` / `30` buckets) and exact `down` / `maint` outage intervals for up to 12 link IDs | 15 s (rate-limit exempt) |

UI surfaces (hidden automatically when `NETSTATEX_URL` is unset):
- **World Map `Link reliability` lens** (`LogicalControls` -> `Link reliability`, mutually exclusive with `IS-IS metric`): colors backbone arcs by SLA grade, shows the reliability legend alongside the Physical route key when applicable, adds reliability badges/mini-strips to link tooltips, and switches polling to 30 s (`60 s` ambient).
- **Link Inspector (`LinkDetailPanel`)**: displays the **IS-IS Reliability** card with window chips (`24h | 7d | 30d`), headline SLA %, flap/downtime/streak/MTTR pills, separate `MAINT` badge, hoverable segmented uptime barcode, worst-first per-circuit breakdown, and synchronized `down`/`maint` outage bands overlaid on `TrafficHistoryChart`.
- **System & Telemetry Status (`StatusPage` -> `Link Reliability` tab)**: fleet KPI cards, clickable **Carrier SLA Rollup** cards, filter chips (`All`, `Below 99.99%`, `Flapping ≥3`, `Down`, `Maint`), search, sortable virtualized table (worst-first default), and 1-click **Locate →** map zoom + inspector jump.

## WAN Down Outage Tracker & Dashboard

When `NETSTATEX_URL` is configured, net3d reconciles active WAN link outages server-side across all five WAN categories — **Backbone (`backbone`)**, **Transit (`transit`)**, **IXP (`ixp`)**, **Private Peering (`pni`)**, and **DDoS Scrubbing (`scrub`)** — tracking exact UTC onset, live duration, administrative shutdowns, and recovery history across server restarts.

### Configuration & persistence

| Variable | Meaning |
|---|---|
| `OUTAGE_HISTORY_DIR` | Optional directory for the persisted `wan-outages.json` tracker file. Defaults to `<LAYOUT_DIR>/outages`. Retains up to **500** recovered records for **30 days** (`version: 1`) with atomic temp-file + rename persistence. |

**Damaged history files:** a damaged record in `wan-outages.json` or the reliability `state.json` is skipped and the rest is loaded. A file that cannot be read at all (or has an unknown version) is not overwritten. In both cases the original stays in the same folder as `<file>.bad-<time>`, and the server log has one warning naming it. Delete these copies once they are no longer needed.

### Route & UI surfaces

| Route | Purpose | Behavior |
|---|---|---|
| `GET /api/telemetry/wan-outages` | Returns `{ active, adminDown, history, summary, lastPolledAt, updatedAt }` | Background-polled every 15 s on the server and browser (rate-limit exempt; `503` on total upstream failure, `404` when telemetry is unconfigured). |

- **An outage ends only when the link is seen up** (or shut): every port named in its reasons has to be up again, not just the far end or a parallel link. When its data disappears, for example during a collector restart, the outage stays open with its first start time and reads `not observed since …` (`unobservedSince`). It closes as `NOT OBSERVED` (`resolution: "not_observed"`, not counted as recovered) after 7 days without data, or at once when its circuit is no longer active in the source of truth. An adjacency outage that its own circuit explains closes the same way, or as admin down when the circuit is shut.
- **Admin-down separation**: Intentionally shut circuits and BGP stubs appear under `adminDown` (and are labeled `→ ADMIN DOWN` when an active outage transitions into maintenance) instead of inflating active outage counts.
- **Map Alarms panel (`MapAlarmsPanel` -> `Down` view)**: pairs live down alarms with server-tracked outage durations, WAN category chips (`WAN | Transit | IX | PNI | Scrub`), a collapsible **Admin Down** section, and a 1-click **Dashboard** button.
- **WAN Down Dashboard (`WanDownDashboard`)**: full-screen modal (mutually exclusive with `StatusPage`) with **Active Down**, **Admin Down**, and **Recovered History** (`24h | 7d | 30d | All`) tabs, category/search filters, and 1-click **Zoom** / **Inspect** jump back onto the world map (inspecting a backbone outage opens `LinkDetailPanel` directly onto its IS-IS Uptime Barcode).

## System & Telemetry Status Page

The top-right **Status** pill on the world map shows live collector health (e.g. `118/120 live`, `collector down`, or `collector off`) and opens a full-screen **System & Telemetry Status** overlay:

| Route | Purpose | Cache TTL | Upstream impact |
|---|---|---|---|
| `GET /api/status/summary` | Powers the compact top-right Status pill | 15 s (`status:summary`) | Calls only `netstatex` `GET /api/v1/health` + cached SoT/Prometheus metadata — **never** scrapes `/metrics` or bulk endpoints. |
| `GET /api/status` | Full Status page (polled every 15 s while open; 3 s while a cold `/metrics` scrape is warming) | 10 s (`status:full`); `/metrics` refreshed in background every 60 s when `PREWARM=1` (SWR, never blocks UI) | Streams `${NETSTATEX_URL}/metrics` line-by-line (constant buffer, 20 s timeout, single-flight, graceful 404/503 degradation) for collector self-metrics and fleet/per-device interface & optics rollups, and reuses existing bulk telemetry caches (`devices`, `bfd`, `hardware`, `resources`, `alarms`, `ntp`, `events`, LLDP/IS-IS/OSPF summaries). BGP comes from `GET /api/v1/bgp/summary` with its own 5 s cache; a collector without that endpoint (404) is asked for the full `/api/v1/bgp/neighbors` list instead. |

### Privacy & degradation guarantees

- Both routes sit inside `apiRoutes` behind `registerAuthGuard` so LDAP sessions and `NET3D_API_TOKEN` apply identically to all other API routes.
- No device management IPs (`DeviceDTO.address`), collector `serial_no`, BGP/BFD/OSPF/NTP peer IPs, LLDP `chassis_id`, upstream URLs, or tokens are exposed; IPv4 and IPv6 addresses inside `DomainDTO.last_error` are redacted server-side to `<redacted-addr>`.
- Interface `oper_state == 0` is labeled honestly as **Not UP / Shut** (neutral slate), reserving red/amber highlights for telemetry staleness, degraded LAGs, and active errors/FCS.
- When `NETSTATEX_URL` is unset, both routes return HTTP `200` with `overall: "disabled"` while still surfacing `net3d` server runtime, NetBox/Infrahub SoT, and Prometheus status. When `/metrics` returns `404`/`503` or some endpoints are absent on older collectors, unavailable rollups return `null` instead of synthetic zeros and empty cards hide automatically.

## Modular Scaling & Future Streaming Sources (FlowSpec, BMP, sFlow)

### Lightweight collector queries & backward compatibility

net3d opts into `netstatex`'s additive, backward-compatible query parameters and summary routes so status and site views avoid transferring unused nested payloads while keeping default `/api/v1/*` JSON contracts unchanged:

- `GET /api/v1/evpn?summary=true` — omits `instances[]` while keeping counts, `vxlan_enabled`, `telemetry_state`, `last_update`, and `esis[]`. Older collectors that ignore the query parameter still work unchanged because net3d strips `instances[]`.
- `GET /api/v1/vxlan?summary=true` (Status page) — omits both `tunnels[]` and `vnis[]`; `GET /api/v1/vxlan?include_tunnels=false` (site fabric views) omits duplicated `tunnels[]` while keeping `vnis[]`. Optional `?devices=d1,d2` narrows results server-side.
- `GET /api/v1/bgp/neighbors[?devices=d1,d2&network_instance=VRF]` — filters before cloning when callers know the target routers or VRF.
- `GET /api/v1/bgp/summary` — returns per-device `BGPDeviceSummaryDTO` rollups for the Status page (`peer_count`, `established_count`, `down_count`, optional prefix/notification/queue totals, `last_update`). Against an older collector returning `404`, net3d falls back transparently to `/api/v1/bgp/neighbors`.
- `GET /api/v1/stats` — optionally exposes `runtime.heap_live_bytes`, `runtime.total_alloc_bytes` (used to derive `allocBytesPerSec`), and `telemetry.by_stream` (`updates_total`, `unmapped_total`, `prefiltered_total`, `decode_errors_total`).

### Contract boundary: in-process gNMI vs external sidecars

To keep `netstatex` predictable in CPU, heap, and GC pause behavior, new telemetry sources follow a strict placement boundary:

| Source | Placement | Reason & net3d contract |
|---|---|---|
| **FlowSpec** (bounded policy/filter rules) | In-process `netstatex` gNMI domain (`DomainFlowSpec`) | Low-cardinality, per-device control-plane state that fits existing stream isolation, silence watchdogs, declarative prefilters, and per-domain entity caps (`max_entities`). Exposed through `/api/v1/*` like existing domains. |
| **BMP** (full BGP rib/peer streams) | Separate decoupled sidecar service | High-volume asynchronous TCP route streams with independent retention, burst memory, and peering lifecycle. Exposes its own query/event API behind dedicated `net3d` server routes so a full-table churn event cannot impact gNMI collection or GC. |
| **sFlow** (sampled packet flow telemetry) | Separate decoupled sidecar service | High-rate UDP datagram ingestion, flow aggregation, and time-series windowing belong outside a control-plane state collector. Integrated behind a separate `net3d` query seam (optional env config, `404`-safe when absent, zero impact when disabled). |

All external sidecars follow the same server-side rules as `netstatex` and Prometheus: browser clients talk only to `net3d` server routes, credentials stay server-side, management/peer IPs are redacted or stripped before serialization, and missing sidecars degrade cleanly to disabled without errors.
