# net3d

**Zoom from the world map into a rack unit.** net3d turns your network source of truth —
[NetBox](https://netbox.dev) or [Infrahub](https://opsmill.com) — into an explorable
visualization: a real-tile world map of your sites, 3D buildings with your racks, devices
at their true U-positions, connected by one continuous mouse-wheel journey.

> ### 🌐 [Live demo → net3d.routingstate.com](https://net3d.routingstate.com)
> Explore it in your browser: the bundled showcase fabric, no setup required.

<p align="center">
  <img src="docs/images/world.png" alt="World map of sites with inter-DC circuit arcs" width="32%" />
  <img src="docs/images/building.png" alt="3D site building with rows of racks" width="32%" />
  <img src="docs/images/rack.png" alt="Rack view: devices at true U-positions with cabling and power overlay" width="32%" />
</p>
<p align="center"><sub>World map → site building → rack, one continuous zoom (shown on the bundled <a href="showcase/">showcase</a> data).</sub></p>

## Features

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
- 📡 **Live telemetry** (opt-in): start the bundled [NetStateX](services/netstatex/)
  collector and Prometheus with one Compose profile and see real rx/tx rates on cables,
  circuits and ports, with traffic and error history from 1 hour to 30 days. Any other
  collector that speaks the [documented contract](docs/telemetry.md) works too.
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
  draws each circuit along its cable instead of an arc. See "Real fiber paths" below.
- 🔐 **LDAP sign-in** (optional): FreeIPA or OpenLDAP accounts, with admin groups for
  editing. See [SECURITY.md](SECURITY.md).

## Requirements

- **Node.js ≥ 22** and [pnpm](https://pnpm.io) 11 (via `corepack enable`). Node 22 is
  required by pnpm 11; Node 20 will fail to install.
- A backend — **either**:
  - a **NetBox** instance, tested against **3.7.x and 4.x**, reachable over HTTP(S),
    with the **GraphQL API enabled** (NetBox's default) and a **read-only API token**; **or**
  - an **Infrahub** instance (set `SOT_BACKEND=infrahub`), reachable over HTTP(S) with an
    API token. NAPALM-backed live features are NetBox-only and hide automatically on Infrahub.
- Optional, for live data (NetBox only): [netbox-napalm-plugin](https://github.com/netbox-community/netbox-napalm-plugin)
  configured with platform → NAPALM driver mappings and device credentials.

No NetBox handy? Stand one up in minutes with
[netbox-docker](https://github.com/netbox-community/netbox-docker) and load the
[demo data](https://github.com/netbox-community/netbox-demo-data), or use the bundled
[`showcase/`](showcase/) stack.

## Quickstart (development)

```sh
cp .env.example .env     # set NETBOX_URL + NETBOX_TOKEN (NETBOX_TLS_VERIFY=false for internal CAs)
pnpm install
pnpm dev                 # API proxy on :3001, app on http://localhost:5173
pnpm test                # vitest across all packages
pnpm test:coverage       # full source report; 80% gate on TypeScript logic
```

CI runs coverage, typechecking, and the production build. Cache coordination and
the shared LLDP queue enforce 100% coverage; the full report also includes TSX
components, which are outside the 80% core-logic gate.

The API token never reaches the browser: a small Fastify proxy holds it, queries
NetBox GraphQL, normalizes the data, and caches responses.

### Try the demo (no NetBox needed)

**Zero setup:** a hosted instance of this showcase is live at
**[net3d.routingstate.com](https://net3d.routingstate.com)**.

To run it locally instead, the bundled [`showcase/`](showcase/) stack stands up a local
NetBox 4.x seeded with a fictional 20-site fabric. **Requires Docker (Compose v2) and
Python 3.** Full details in [`showcase/README.md`](showcase/README.md); the short path:

```sh
cd showcase && ./setup.sh        # clones netbox-docker, boots local NetBox on :8088 (~2–4 min first run)
# then create the demo API token: copy the command from showcase/README.md ("API token")
cd seed && python3 -m venv .venv && ./.venv/bin/pip install -r requirements.txt
./.venv/bin/python seed.py        # seeds the fabric (~10–20 min)
cd ../.. && pnpm install && pnpm dev:showcase   # app on http://localhost:5173
```

Run `pnpm dev:showcase-live` instead of `pnpm dev:showcase` to also see the optional live
telemetry views, fed by a bundled traffic simulator instead of real routers (see
[`showcase/README.md`](showcase/README.md#5-live-telemetry-optional)).

## Connecting your NetBox

1. **Mint a token.** In NetBox, open your profile → **API Tokens** → **Add a token**.
   A read-only token is enough; you can untick *Write enabled*. Copy the key into
   `NETBOX_TOKEN` and set `NETBOX_URL` to the instance base URL (e.g.
   `https://netbox.example.com`, no trailing `/api`).
2. **Start the server.** On boot it verifies the connection and prints one of:
   - `✓ Connected to NetBox 4.0.5 at https://netbox.example.com, NAPALM available`
   - `✗ Cannot reach NetBox …` followed by a specific hint, then exits. The hint
     distinguishes a bad token, an unresolvable host, a refused connection, an
     untrusted TLS certificate, and a disabled GraphQL API.

   (Set `SKIP_NETBOX_CHECK=1` — or the backend-agnostic `SKIP_SOT_CHECK=1` — to boot
   without the preflight, e.g. when the backend isn't up yet.)

### Using Infrahub instead

net3d reads from [Infrahub](https://opsmill.com) through the same adapter; switch backends
with a few env vars (no code change):

```sh
SOT_BACKEND=infrahub
INFRAHUB_URL=https://infrahub.example.com   # base URL, no trailing /graphql
INFRAHUB_TOKEN=…                             # Infrahub API token
INFRAHUB_BRANCH=main                         # optional, defaults to "main"
```

The server's boot preflight then reports the Infrahub connection instead of NetBox.
NAPALM/LLDP live features stay hidden (they have no Infrahub equivalent), and the
patch-panel cable trace shows a "not available on this backend" note (Infrahub has no
front/rear-port model); everything else — map, sites, racks, cabling, specs heatmap,
power chains — works identically. A local
Infrahub demo stack lives in [`showcase/infrahub/`](showcase/infrahub/); run it with
`pnpm dev:showcase-infrahub`.

### Several inventories in one view

One net3d process can read a list of inventories and show them as one network: one world
map, one sites menu, one search. Each entry is NetBox or Infrahub. Set one variable, a
JSON array on one line:

```sh
SOT_SOURCES_JSON='[{"key":"main","backend":"netbox","url":"https://netbox.example.com","token":"…"},{"key":"lab","backend":"infrahub","url":"https://infrahub.example.com","token":"…","branch":"main","tlsVerify":false,"sites":["LAB1","LAB2"]}]'
```

- **Order matters.** The first entry is the main inventory. When the list is set,
  `SOT_BACKEND` and the single-inventory variables are ignored.
- **`key`** is a short name of your choice (letters, digits, `-`, `_`), shown as a small
  tag next to each site. A few words the app uses itself are refused (`site`, `device`,
  `circuit`, …); the start-up message says so. `tlsVerify` defaults to `true`, `branch`
  (Infrahub) to `main`, and `"enabled": false` skips an entry.
- **Record ids.** Records of the main inventory keep their ids, so its saved floor plans
  stay valid. Ids of every later inventory carry its key in front (`lab:42`).
- **Same site name twice.** The earlier inventory wins. The later site is left out and
  the log says so once.
- **`sites`** (optional) takes only the named sites from an inventory. Without it, all
  its sites are taken. Names are matched exactly, upper and lower case included.
- **Circuits.** An inventory's circuit between two sites that other inventories provide
  is left to them. When two inventories hold the same circuit id between the same two
  sites, the earlier inventory's copy is shown.
- **Start-up and outages.** The app starts when at least one inventory answers. One that
  stops answering keeps its sites on the map with their last known data, and within a few
  minutes its tag turns amber. Changing the list starts a fresh disk cache.
- **Docker.** The bundled `docker-compose.yml` hands the container only the variables it
  lists; add `SOT_SOURCES_JSON` there to use the list with Docker.
- **Abilities follow the open site.** Live device queries and the patch-panel cable trace
  are offered only when the inventory behind the open site supports them.
- Webhooks are unchanged: one shared `WEBHOOK_SECRET` for all inventories.

**The same device name in two inventories.** The telemetry collector knows each device
name once, so each name has one owner site, and only the owner shows live data, history
and alarms:

1. the device whose recorded address (primary or out-of-band) is the one the collector
   polls;
2. otherwise the device of the earlier inventory.

A device of a later inventory also gets no live data when its recorded address
contradicts the collector's, even if its name is unique. This protects the permanent
link and outage history. The owner rule also applies inside one inventory, when two of
its sites hold a device of the same name. Known limits:

- A device that shares its name with a device of an earlier inventory is shown in its own
  site, rack and site diagram, but not on views that join sites by device name (the world
  logical map, backbone links, link history).
- Right after a start with an empty cache, a later inventory's site can load before the
  site that holds the true owner. When the collector reports a host name instead of an
  IP address, the later site is treated as the owner until the other site is loaded.
- The recent-events list has no site: an event for a shared name belongs to the owner.
- A wrong address recorded in a later inventory hides that device's live data until the
  address is corrected.

Not covered: live data for the second of two same-named devices (the collector refuses a
name twice), and a circuit recorded half in one inventory and half in another.

To try it with both local showcases up and seeded: `pnpm dev:showcase-merged` (two sites
come from the Infrahub demo, the rest from the NetBox demo).

### NetBox and Infrahub side by side

Instead of one merged view, you can offer two inventories behind a switch. Run two
processes, one per source, and let your reverse proxy send `/api-infrahub/` to the second
one with the prefix rewritten to `/api/`:

```nginx
location /api-infrahub/ {
    rewrite ^/api-infrahub/(.*)$ /api/$1 break;
    proxy_pass http://127.0.0.1:8081;   # the net3d process with SOT_BACKEND=infrahub
    proxy_http_version 1.1;
    proxy_set_header Host              $host;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

The first process keeps serving the web page and `/api/`. The **NetBox / Infrahub** button
then appears by itself at the top right of the map: the page asks `/api-infrahub/meta` and
shows the button only when a net3d reading from Infrahub answers. Installs with one source
never see it.

- With LDAP sign-in, give both processes the same `SESSION_SECRET` and the same LDAP
  settings, so the session from the first is accepted by the second. Keep them identical:
  if the second process refuses a user the first one accepts, its answer clears the
  session cookie and the visitor is signed out.
- Saved floor plans and diagram rules live on the first process only.
- With live telemetry, each process needs its own collector when the two inventories are
  cabled differently.

To try it locally with both showcases seeded: `pnpm dev:showcase-dual-live`.

## Running in production / self-hosting

Two supported ways to run net3d against your own NetBox. Both serve the built UI and
the API from a single Fastify process.

### Docker (one command)

```sh
cp .env.example .env          # set NETBOX_URL + NETBOX_TOKEN
docker compose up --build     # then open http://localhost:8080
```

- Change the published port with `NET3D_PORT` (e.g. `NET3D_PORT=9000 docker compose up`).
- Pre-warm caches for snappier first loads with `PREWARM=1` in `.env`.
- Topology requests time out after 120 seconds by default. Override this for either
  backend with a positive integer `TOPOLOGY_TIMEOUT_MS` value in milliseconds.
- World-map tiles: CARTO requires a (free) API key for its basemaps — without one the
  map shows an "API KEY REQUIRED" watermark. Get a key at
  [carto.com/basemaps/apikey](https://carto.com/basemaps/apikey) and set
  `VITE_CARTO_KEY` in `.env` before building. It's baked into the UI bundle at build
  time (client-side by design, not a secret) and works for `pnpm dev` too.
- If NetBox runs on your **host** (e.g. the showcase on `localhost:8088`), point the
  container at it via `NETBOX_URL=http://host.docker.internal:8088`.

### Manual (Node)

```sh
pnpm install
pnpm build                                   # → packages/web/dist
WEB_DIST="$PWD/packages/web/dist" \
  NETBOX_URL=https://netbox.example.com \
  NETBOX_TOKEN=… HOST=0.0.0.0 PORT=8080 \
  pnpm start                                 # serves UI + API on :8080
```

`pnpm start` runs the Fastify server; with `WEB_DIST` set it also serves the built UI.
Put it behind your own TLS / reverse proxy.

### Layout editing (optional)

Two things can be edited in-app and saved on the server. Both are off by default and both are switched on by the same variable:

```sh
LAYOUT_EDIT=1                       # show the "Edit layout" buttons and allow saving
LAYOUT_DIR=/var/lib/net3d/layouts   # storage dir (default: packages/server/.data/net3d-layouts)
```

- **Floor plans** (Physical view, site level): drag and rotate racks, draw rooms and the floor outline. Saved per site as `<LAYOUT_DIR>/<site>.json`.
- **Logical layout** (Logical view, site level): choose where each device role is drawn: on a row of the site diagram, in its rack's tile, or folded into its rack's device count; add, rename, reorder and remove rows. These are **role rules for every site**: moving one device moves every device with the same role name, at all sites. Saved as one file, `<LAYOUT_DIR>/logical/rules.json`, shared by all users. A role without a saved rule keeps its built-in row; "reset to default" deletes the file.

`LAYOUT_PREVIEW=1` (with `LAYOUT_EDIT` off) opens both editors as a sandbox: changes stay in the browser tab and nothing is saved, which suits a public demo. Saved layouts are applied in every mode, including with both variables off.

**Storage.** The files are plain JSON and the server reads them on every request, so restoring a backup or deleting a file takes effect without a restart. Keep `LAYOUT_DIR` on a persistent volume and include it in your backups. The stock `docker-compose.yml` passes `LAYOUT_EDIT` and `LAYOUT_PREVIEW` through and keeps the files in the `net3d-layouts` volume, mounted at the server's default layout directory, so under Docker you set `LAYOUT_EDIT=1` in `.env` and leave `LAYOUT_DIR` unset.

**Who can save.** Without LDAP sign-in net3d has no user accounts: with `LAYOUT_EDIT=1`, anyone who can reach the app can save or delete layouts, and the logical layout changes the diagram of every site for every user. With LDAP sign-in, only members of the admin groups can. Saves are conditional: if someone else saved since you opened the editor, your save is refused with `412` and the editor offers "Discard mine, show theirs" or "Overwrite with mine". Every layout write is audit-logged with the client IP. Other open browsers pick up a logical-layout change when their tab becomes visible again (after being hidden or minimised) or they open a site diagram (checked at most once a minute), or on reload. Floor plans update on re-entering the site after a minute or on reload.

**Behind a read-only reverse proxy.** A proxy that only lets `GET` through answers a save with `405`. Allow `PUT` and `DELETE` on the two layout routes only:

```nginx
# A server-level `if ($request_method ...) { return 405; }` runs before location
# matching and cannot be relaxed per location, so the method check lives in the
# locations.
location / {
    if ($request_method !~ ^(GET|HEAD)$) { return 405; }
    proxy_pass http://127.0.0.1:8080;
    # ... your proxy_set_header and auth lines ...
}

# Floor plans (/api/layouts/<site>) and the logical layout (/api/logical-layout).
location ~ ^/api/(layouts/.+|logical-layout)$ {
    if ($request_method !~ ^(GET|HEAD|PUT|DELETE)$) { return 405; }
    # without LDAP sign-in net3d has no user accounts: put your own rule for who may write here, e.g.
    # limit_except GET { allow 10.0.0.0/8; deny all; }
    proxy_pass http://127.0.0.1:8080;   # no URI part: keeps %2F in site names intact
    # ... the same proxy_set_header and auth lines as above ...
}
```

**Limits of this first version:**

- Device count is set from the panel only (not a drop target).
- A role absent from the site in view and without a saved rule is not listed.
- No preview of other sites before saving (visit them in the same edit session).
- Last save wins; no undo.

### Live updates (optional)

Without SSE, the browser refreshes active topology queries every 60 seconds while
the tab is visible; upstream cache TTLs still apply. To reflect SoT changes in
near-real-time, set a shared secret and register a webhook:

```sh
WEBHOOK_SECRET=<random string>   # enables POST /api/webhooks/{netbox,infrahub} + GET /api/events
```

Then point your backend at the receiver (net3d verifies the HMAC signature on every
delivery, so the endpoint is safe to expose alongside the API):

- **NetBox 4.x**: create a *Webhook* (URL `https://<net3d-host>/api/webhooks/netbox`,
  secret = `WEBHOOK_SECRET`) plus *Event Rules* for create/update/delete on sites,
  devices, racks, cables, power panels and power feeds — or run the idempotent
  [`showcase/seed/register_webhooks.py`](showcase/seed/register_webhooks.py) against
  your instance (`NETBOX_URL`/`NETBOX_TOKEN`/`WEBHOOK_SECRET`/`WEBHOOK_CALLBACK` env vars).
- **NetBox 3.7**: a single *Webhook* object carries the content types and events; same
  URL and secret.
- **Infrahub**: standard webhooks, one per event type × node kind — run
  [`showcase/infrahub/register_webhooks.py`](showcase/infrahub/register_webhooks.py).

The browser subscribes to `GET /api/events` (SSE) and refetches exactly what changed:
NetBox events invalidate per site, Infrahub events invalidate everything (its payloads
carry no site linkage). Broadcasts are debounced ~1 s so bulk imports coalesce instead
of stampeding clients. The status indicator shows `live`, `reconnecting`, or
`polling`. Reconnection refreshes affected caches to recover missed events. When
`WEBHOOK_SECRET` is unset, the webhook/SSE routes are disabled and the browser uses
the visible-tab refresh fallback instead.

### Live telemetry (optional)

The repository ships a complete telemetry stack: **NetStateX**, a read-only gNMI collector
for Arista EOS, Juniper Junos and Cisco IOS XR ([services/netstatex/](services/netstatex/)),
and a stock **Prometheus** that keeps its history.

```sh
cp collector.example.yaml collector.yaml    # list your devices, named as in NetBox/Infrahub
mkdir -p collector-certs                    # put the CA of their gNMI certificates here: ca.pem
```

Add to `.env`:

```sh
NETSTATEX_URL=http://netstatex:8080
PROMETHEUS_URL=http://prometheus:9090
NETSTATEX_DEVICE_PASSWORD=…                 # the read-only gNMI account in collector.yaml
```

Then start everything:

```sh
docker compose --profile telemetry up --build
```

- `collector.yaml` and `collector-certs/` are git-ignored and never copied into an image.
  The collector's user must be able to read them (`chmod 644`); passwords stay in `.env`.
- The collector and Prometheus publish no port: only net3d can reach them.
- Names are the join key. A device must have the same name in `collector.yaml` as in your
  source of truth, and its interfaces must be documented under their real names.
- Check a device first:
  `docker compose --profile telemetry run --rm netstatex test-target -config /etc/netstatex/netstatex.yaml <device>`.
- Prometheus keeps 15 days. For the full 30-day charts set `PROMETHEUS_RETENTION=30d`.
- Per platform, how to enable gNMI and what each one delivers:
  [platforms.md](services/netstatex/docs/platforms.md) and
  [operations.md](services/netstatex/docs/operations.md).

**Another collector or Prometheus.** `NETSTATEX_URL` accepts any collector that serves the
contract in [docs/telemetry.md](docs/telemetry.md) (`NETSTATEX_TOKEN` adds a bearer token).
`PROMETHEUS_URL` accepts any Prometheus that scrapes NetStateX, also through a Grafana data
source proxy.

`GET /api/meta` reports `telemetryAvailable: true` only when `NETSTATEX_URL` is set;
otherwise the telemetry routes don't exist and nothing polls. The browser never talks to the
collector, and device addresses and raw counters never reach it.

**Map and room views**: the Leaflet map shows inter-site circuits as arcs whose colour
reflects the busiest member circuit (by % utilisation). Each live arc displays an
always-on Gbps label (busiest arcs labelled first, labels repositioned on zoom/pan).
Hovering an arc shows per-circuit rates and a live total. In the room view, DC links
radiating toward peer sites show live utilisation the same way when the Layers panel
has "DC links" visible and cable colouring set to "live". All live views share a
logarithmic colour scale (0.01 · 0.1 · 1 · 10 · 100 %) so low-utilisation links remain
visually distinct. The map polls `GET /api/telemetry/circuits` every 5 s while visible
(foreground only). Circuits go live when their terminations are cabled directly to
router interfaces — see
[docs/telemetry.md](docs/telemetry.md#how-rates-are-matched-to-cables).

**Diagnostics and device health** (a collector that lacks one of these endpoints just
leaves that part out):

- **Link, optic & BGP diagnostics**: link and BGP cards surface FCS/CRC errors, pause
  frame rates, unicast/multicast/broadcast PPS, negotiated BFD timers, LACP errors/sync
  transitions, optic DOM temperature/voltage/FEC counters and live `CDR LOL` / `FAULT`
  flags (cumulative FEC uncorrectable counts stay informational and do not trigger false
  link alarms), plus BGP hold timers, notification counts/error codes, and non-zero
  message queues.
- **Device, rack & site health**: `GET /api/telemetry/sites/:site/devices` piggybacks
  clock skew, last config change, PSU currents, chassis/module HA state, active alarms,
  CPU/memory utilisation, and NTP status onto the existing 15 s site poll with partial
  failure tolerance. EOS 4.28 null memory usage renders as `usage n/a` (never misusing
  `reserved_bytes`), and config-only Junos NTP (`synchronized: null`) renders a neutral
  `CONFIGURED` state with zero false warnings. Active faults surface in the device
  panel, site/rack live panels, recent events journal, and 3D rack fault indicators.
- **World map fleet alarms**: `GET /api/telemetry/alarms` (15 s poll on the world map)
  aggregates severe per-device faults (`CRITICAL`/`MAJOR` alarms, hardware/HA faults,
  CPU/memory ≥ 85 %, unsynchronized NTP, clock skew ≥ 60 s) into the map Alarms panel
  under a `Devices` filter ranked strictly below link outages, excluding `MINOR`-only
  chassis noise from the global view while keeping all severities visible in site, rack,
  and device views.
- **Privacy boundary**: the server strips device management IPs, raw collector serials,
  BGP/BFD peer IPs, and NTP server IPs (including `/api/v1/events` `ntp` `system_peer`
  transitions) before responses reach the browser.

### Power (optional)

With `PROMETHEUS_URL` set, net3d reads the power draw of each device from two metric
families, and adds it up per rack, room and site:

| Devices | Metrics | Comes from |
|---|---|---|
| Switches and routers | `network_device_power_watts`, `network_psu_power_watts` | NetStateX |
| Linux servers | `node_hwmon_power_average_watt` | node_exporter; see the commented job in `prometheus.example.yml` |

- `GET /api/telemetry/sites/:site/power` (60 s cache): watts now, per device, rack and site.
- `GET /api/telemetry/history/power`: `1h` to `30d` for a `site`, `rack` or `device`, with
  `min`/`avg`/`p95`/`max`.

A device without a reading is not counted, so a total covers the measured devices only.

### Real fiber paths (optional)

Carriers often deliver the path of a circuit as a KMZ or KML file (Google Earth). A script in
this repository turns such files into the one file net3d reads. It needs Python 3.9 or newer
and no packages.

1. Collect the paths in one file: in Google Earth, put them in a folder and choose
   *Save Place As…*. Each circuit's folder or line needs its **circuit ID from NetBox or
   Infrahub in its name**; case and punctuation do not matter.
2. With net3d running, convert it:

   ```sh
   python3 scripts/kmz-routes/kmz_routes.py cables.kmz --net3d http://localhost:8080
   ```

   This writes `routes/routes.json` and prints a report: the routes with their length, the
   circuits without one and why, and the folders no circuit uses. Read it: a length far above
   the direct distance, or a `CHECK` mark, deserves a look. If your net3d has an API token,
   set `NET3D_API_TOKEN` first.
3. Set `CIRCUIT_ROUTES_FILE=/data/routes/routes.json` in `.env` and run `docker compose up -d`
   (without Docker: the file's own path). The file is read at startup, so after converting
   again use `docker compose restart net3d`.

The script follows the drawn lines from one site to the other. It bridges cuts of up to 2 km
and connects cable ends up to 30 km from a site; the map marks both as *inferred*.

**Corrections.** `--folder "My network"` searches for IDs only inside that folder. For the
rest, pass `--overrides fixes.json`; every key is optional:

```json
{
  "circuits": { "C-12": ["Carrier A", "North route"], "ACME-12345": null },
  "exclude": ["old route"],
  "gap_km": { "C-12": 10 },
  "end_km": { "C-12": 60 }
}
```

- `circuits`: the folder to use for a circuit, as the last names of its path, or `null` for no
  route. IDs under 6 letters and digits always need this: they would match by accident.
- `exclude`: skip lines in any folder whose name contains one of these words.
- `gap_km`, `end_km`: other limits for one circuit.

**Without a KMZ**, write the file yourself, points in order along the cable as
`[latitude, longitude]`:

```json
{ "routes": { "ACME-12345": [[50.11, 8.68], [50.35, 7.59], [50.94, 6.96]] } }
```

**Keep these files private.** Carriers often forbid passing them on. Git ignores `*.kmz`,
`*.kml` and everything in `routes/`, and no image contains them. But everyone who can open
net3d can see the paths and download them, unless LDAP sign-in is on: then only admins and
`PHYSICAL_MAP_USERS` can.

### Security

net3d never writes to your source of truth or to devices, and its API is **unauthenticated by default**. It binds to `127.0.0.1` and is meant to sit **behind a TLS reverse proxy that handles authentication** in production. Exposed without one, anyone who can reach it can read all NetBox data the server fetches (devices, IPs, topology, power, live NAPALM).

- Set `HOST=0.0.0.0` only when a proxy is in front of it.
- Optional `NET3D_API_TOKEN`: when set, every `/api/*` route (except `/api/health`)
  requires `Authorization: Bearer <token>`. A browser can't hold a secret, so use it
  for API clients or have the proxy inject the header after authenticating the user;
  leave it unset for the open read-only demo. Webhook routes are exempt (they carry
  their own HMAC auth), as is the `/api/events` stream (EventSource can't send
  headers; it only ever emits "something at site X changed" pings).
- `NETBOX_TLS_VERIFY=false` relaxes certificate checks **only** for NetBox calls.
- `LDAP_URL` and its companions turn on sign-in for the whole app; see
  [SECURITY.md](SECURITY.md).
- `LAYOUT_EDIT=1` adds the only write path: layout files under `LAYOUT_DIR`. Without LDAP
  sign-in anyone who can reach the app can save, and the logical layout applies to every
  site: restrict `PUT`/`DELETE` at the proxy.

See [SECURITY.md](SECURITY.md) for the full model and how to report vulnerabilities.

## Optional enrichments

net3d runs on core NetBox data alone. These unlock extra detail when present, and are
silently ignored when not:

- **Device-type custom fields** `cpu_model` (text), `cpu_cores` (integer), `ram_gb`
  (integer), `storage_tb` (integer) → a hardware-specs section in the device panel and
  the per-rack **specs heatmap**.
- **Site tags** `compute` or `pop` → a role badge and marker color on the map.
- **netbox-napalm-plugin** → live facts/environment/interfaces and LLDP cabling
  discovery. Without it those features simply hide.

## Architecture

```
packages/
├── shared/   pure, fully-tested logic: map bounds & geodesics, rack layout,
│             device U-transforms, cable paths, zoom-navigation state machine,
│             LLDP↔cable diffing
├── server/   Fastify proxy: a pluggable source-of-truth seam (sot/ → NetBox or
│             Infrahub client behind one SoTClient interface), connection preflight,
│             GraphQL queries, polymorphic cable-termination normalization, TTL +
│             disk-persistent caches, NAPALM method allowlist + load shedding,
│             optional static UI hosting
└── web/      Vite + React 19 + react-leaflet 5 + react-three-fiber 9 + zustand
services/
└── netstatex/  the gNMI telemetry collector (Go), a separate program with its own
                image, tests and licence; net3d talks to it over HTTP only
```

### Good to know

- **NetBox 3.7 ↔ 4.x differences are handled automatically**: the server detects the
  version at runtime and switches GraphQL dialect (filter syntax, enum casing,
  pagination, polymorphic terminations).
- **NAPALM calls are live SSH sessions** opened by NetBox (~25 s per device on real
  hardware). net3d bounds concurrency: in the browser at most 3 LLDP calls and 2
  leaf-interface calls run at a time, next to the 3 calls of an open device panel; the
  server sheds anything beyond 8 in flight with 429. A shed leaf-interface call is
  retried (3 times, 5 s apart); other shed calls are not. Unreachable devices count as
  failed discovery and can be retried. Leaving a site cancels queued browser requests;
  this does not guarantee that an SSH operation already started by NetBox is cancelled.
- **Device search indexes loaded sites**, rather than querying every device on each
  keystroke. With `PREWARM=1`, incomplete results refresh every 15 seconds while the
  tab is visible. Without prewarming, coverage stays partial until more sites are
  loaded; switching backends resets the displayed index coverage.
- **LLDP hostnames are matched to SoT device names** by stripping the domain and,
  when needed, a site/pod prefix (`site1-pod1-lf901.example.net` matches device
  `lf901`), so discovered links resolve even when naming conventions differ.
- Sites without latitude/longitude don't appear on the map but stay reachable through
  the search box.

## Troubleshooting

| Symptom | Likely cause & fix |
|---------|--------------------|
| Server exits at boot with `✗ …` | Follow the printed hint (token, URL, TLS, or GraphQL). |
| Map loads, then a red `⚠ Can't reach NetBox` | The proxy reached NetBox but a query failed; check the server logs. |
| `✗ … TLS certificate is not trusted` | Internal/self-signed CA: set `NETBOX_TLS_VERIFY=false`. |
| `✗ … GraphQL returned HTTP 4xx` | Enable the GraphQL API in NetBox (it is on by default). |
| `pnpm install` fails with `node:sqlite` | You're on Node < 22; pnpm 11 needs Node 22+. |
| Site view is empty or sparse | NetBox has no rack positions/faces there; devices without a U-position aren't drawn. |
| No live device data / no LLDP links | The NAPALM plugin isn't installed (optional). |
| A site is missing from the map | It has no latitude/longitude; reach it via the search box. |
| Map tiles say `API KEY REQUIRED` | Set `VITE_CARTO_KEY` in `.env` (free key: [carto.com/basemaps/apikey](https://carto.com/basemaps/apikey)) and rebuild/restart; force-refresh, tiles are cached. |
| Site loading fails | Use **Retry**; check the proxy/backend connection if the error persists. A failed background refresh keeps the last available topology visible. |
| Device search misses inventory | Check indexed-site coverage; enable `PREWARM=1` or visit the missing site's detail view. |
| LLDP discovery is incomplete | Check the failed-device count and use **Retry failed**; verify NAPALM reachability for those devices. |
| NetBox edits take minutes to appear | The 60-second browser fallback still observes upstream cache TTLs; set `WEBHOOK_SECRET` and register a webhook for prompt invalidation (see *Live updates*). |
| The logical editor says `save failed: HTTP 405` (the floor-plan editor shows only `save failed`) | A reverse proxy only allows GET. Allow PUT/DELETE on `/api/layouts/*` and `/api/logical-layout` (see *Layout editing*). |
| The logical editor says `save failed: HTTP 403: layout_readonly` (the floor-plan editor shows only `save failed`) | `LAYOUT_EDIT` is off on the instance behind `/api` (or was switched off after the page loaded). Set `LAYOUT_EDIT=1` and restart; reload the page. |
| No "Edit layout" button | `LAYOUT_EDIT` (or `LAYOUT_PREVIEW`) is not set on the instance behind `/api`. |
| A hand-edited `logical/rules.json` is ignored | `GET /api/logical-layout` answers 404 for a file that is not valid JSON, has another `version`, or fails validation. It reads as nothing saved, and the next save from anyone overwrites it. Fix or delete it (keep a copy first). |

## License

net3d is under the [MIT](LICENSE) licence. The bundled NetStateX collector in
[`services/netstatex/`](services/netstatex/) is under the
[Apache License 2.0](services/netstatex/LICENSE).
