- 🗺 **World map** (Leaflet + CARTO Positron) auto-fitted to your geocoded sites: clickable
  site markers colored by role (with a legend), and inter-DC circuits drawn as geodesic
  lines weighted by circuit capacity.
- 🔀 **Pluggable source of truth**: read from **NetBox or Infrahub** through one adapter
  seam (`SOT_BACKEND`); the visualization is identical either way.
- 🔍 **Zoom-through navigation**: scroll into a site on the map and you crossfade into
  its 3D building; keep scrolling toward a rack and you're inside it; scroll out to
  retrace every step. Clicks work as shortcuts; hysteresis prevents level flapping.
- ⌨️ **Keyboard search**: find sites and devices with Arrow keys, Enter, and Escape.
  Device search shows how much of your inventory has been indexed, keeps partial
  results available, and updates as more sites warm in the background.
- ❓ **Built-in help**: a Help button on the map, datacenter and rack views opens a
  plain-language guide to that view, plus a short glossary of networking terms. It only
  describes the features your deployment has switched on.
- 🪶 **Load 3D only when needed**: the initial map starts without a WebGL context;
  hovering a site preloads the scene for entry. Initial JavaScript is about 66%
  smaller than before this change (154 kB versus 454 kB gzip).
- 🏢 **Procedural site view**: racks laid out in rows per NetBox location inside a
  glass building (NetBox stores no rack coordinates, so the floor plan is schematic).
- 📐 **Editable floor plan** (opt-in): drag and rotate racks, draw rooms and the floor
  outline to match your real datacenter; layouts are saved server-side per site and
  survive restarts. Off by default so a deployment stays a read-only viewer.
- 🗄 **Rack view**: devices at their real U-positions, sized by device-type height,
  colored by NetBox role color; documented cables routed down the side channel.
- 🔌 **Cabling, documented and discovered**: solid lines are NetBox cables (all
  termination types: interfaces, front/rear ports, console, power, circuits). Entering
  a site auto-discovers **LLDP neighbors via the NetBox NAPALM plugin** for every
  network-role device (switch/leaf/spine/router/firewall; the app never contacts
  devices directly), and entering a rack covers that rack's remaining devices. Links
  missing from NetBox render as dashed cyan cables — an undocumented fabric still
  shows up — and documented cables always win per link. Discovery reports successful,
  failed, and pending devices; **Retry failed** repeats only unsuccessful requests.
  Opening a rack also reads the port descriptions of its active leaves: from the
  telemetry collector when it reports them, otherwise through NAPALM `get_interfaces`
  (two at a time, kept one hour in the browser). A physical leaf port whose description
  is `<device>_<nic>` and names a non-network device of the site is drawn as a dotted
  cyan *described* link to that NIC, unless either end is already cabled in the source
  of truth. Described links exist in the rack view and the device panel only. The
  showcase and the public demo never show them: the simulator sends no descriptions
  and the demo has no NAPALM.
- 🔎 **Cable trace through patch panels** (NetBox): click any connected port — on a
  switch, a server, or a patch panel itself — and the full end-to-end path lights up
  in 3D, following NetBox's front↔rear port pass-throughs across racks. The device
  panel draws the route hop by hop (panels included), with keyboard-accessible
  buttons to follow the cable rack to rack, and the traced run glows on the overhead
  tray in the site view. Infrahub has no patch-panel model, so that backend states the gap
  explicitly — the contrast is part of the demo.
- 📟 **Live device panel**: NAPALM facts, environment sensors, interface up/down
  states (auto-refresh), live green/red cable coloring, and an LLDP-vs-NetBox audit.
- 🪶 **Graceful degradation**: without the NAPALM plugin, all live features hide and
  the app runs on documented data alone.
- 📊 **Specs heatmap**: color racks and devices by hardware density — CPU cores, RAM, or
  storage from device-type fields — aggregated per rack so dense compute stands out.
- ⚡ **Power-chain tracing**: follow a device's feed back through PDUs and power feeds to
  its source, with the whole chain highlighted in the rack.
- 🔋 **Live & historical power load** (opt-in): with the bundled telemetry stack, a
  **Power** lens in the site view shows the measured kW per rack and room, the rack view
  shows watts per device, and trends over 1 hour to 30 days open for a device, a rack or
  the whole site. Network devices report through NetStateX; Linux servers through
  node_exporter's power sensors.
- 🎨 **Role highlighting**: an interactive role legend in the site and rack views toggles
  emphasis per device role.
- 💾 **Disk-persistent cache**: the proxy's cache is keyed per backend instance and
  Infrahub branch and survives restarts, so a restart doesn't re-warm from cold.
  Concurrent loads share one upstream request; invalidation prevents older requests
  from replacing newer data.
- 🔄 **Recoverable site loading**: failed loads offer **Retry**, empty sites are
  identified explicitly, and background refresh failures keep existing topology
  visible with a stale-data notice.
- ⚡ **Live updates** (opt-in): point a NetBox or Infrahub webhook at net3d and edits in
  your source of truth appear in the 3D view within a second or two — the server busts
  its cache and pushes an invalidation to every open browser over SSE. Connection
  status is visible, reconnecting catches up on missed changes, and a 60-second
  visible-tab refresh provides a fallback when SSE is unavailable or disconnected.
- 📡 **Live telemetry** (opt-in): start the bundled [NetStateX](https://github.com/hervehildenbrand/net3d/tree/main/services/netstatex)
  collector and Prometheus with one Compose profile and see real rx/tx rates on cables,
  circuits and ports, with traffic and error history from 1 hour to 30 days. Any other
  collector that speaks the [documented contract](Telemetry-Contract.md) works too.
- 🌡 **3D thermal view** (with telemetry): heat washes and rising plumes over the warm racks
  of a room, by intake air or by how close each chip is to its own limit, plus the air
  temperature of each cold aisle. The device panel shows a gauge per sensor.
- 🔀 **Logical view** (with telemetry or NAPALM): a **Physical | Logical** switch draws the
  control plane instead of the building. On the map: routers and their adjacencies, with
  layers for physical, IS-IS, OSPF and segment routing. In a site: a 2D diagram of core,
  spines and racks. With layout editing enabled you choose the row of each device role.
- 🧬 **Four fabric views** (EVPN/VXLAN sites): **Board**, **Split Clos**, **VRF Matrix** and
  **Swimlanes** show underlay, overlay and border state; pick a VRF to follow it.
- 🌍 **BGP on the map** (with telemetry): transit, exchange, private peering and DDoS
  scrubbing sessions around each site, with prefixes, ports, traffic and history.
- 📈 **Backbone reliability** (with telemetry): IS-IS uptime per link and per carrier over
  24 hours, 7 and 30 days, with flaps and repair times.
- 🚨 **WAN outages and alarms** (with telemetry): what is down, since when, what was shut on
  purpose and what recovered; one click goes to the link on the map.
- 🩺 **Device health** (with telemetry): hardware, CPU and memory, optics, LAG, BFD, NTP,
  alarms, QoS, forwarding tables, BGP, EVPN and VXLAN state per device.
- 🧭 **Status page**: the health of every data source, what each device delivers, and what
  the collector and the source of truth disagree on.
- 🛣 **Real fiber paths** (optional): turn your carriers' KMZ files into routes, and the map
  draws each circuit along its cable instead of an arc. See [Fiber Paths](Fiber-Paths.md).
- 🔐 **LDAP sign-in** (optional): FreeIPA or OpenLDAP accounts, with admin groups for
  editing. See [SECURITY.md](https://github.com/hervehildenbrand/net3d/blob/main/SECURITY.md).
