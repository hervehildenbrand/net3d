# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - unreleased

First prepared release of net3d and the bundled NetStateX collector.

### Added

- World map (Leaflet and CARTO Positron) fitted to geocoded sites, with role-colored markers and inter-DC circuits weighted by capacity.
- Pluggable source of truth adapter for NetBox or Infrahub (`SOT_BACKEND`).
- Continuous zoom-through navigation from the world map into 3D site buildings and racks, with click shortcuts and hysteresis.
- Keyboard search for sites and devices, with partial results while inventory indexing completes.
- Context-aware built-in help and glossary on the map, site, and rack views.
- On-demand 3D loading so the initial world map starts without a WebGL context.
- Procedural site buildings with racks grouped by location, plus opt-in editable floor plans saved per site.
- Rack view with devices at real U-positions, role coloring, and side-channel cable routing.
- Documented cabling, automatic LLDP discovery through the NetBox NAPALM plugin, described server links from leaf port descriptions, and retry controls for failed devices.
- End-to-end cable tracing through NetBox patch panels, with explicit gap reporting on Infrahub.
- Live device panel with NAPALM facts, sensors, interface status, live cable coloring, and an LLDP-vs-source-of-truth audit (including wrong-port warnings when both port names can be compared).
- Graceful degradation when NAPALM is unavailable, running from documented data alone.
- Hardware specs heatmap (CPU cores, RAM, or storage) aggregated by rack and device.
- Power-chain tracing through PDUs and power feeds, plus opt-in live and historical power load from telemetry and `node_exporter`.
- Interactive role highlighting in the site and rack views.
- Disk-persistent cache keyed per backend instance and Infrahub branch, with shared concurrent loads and cache invalidation.
- Recoverable site loading with retries, explicit empty-site states, and stale-data notices during background refresh errors.
- Opt-in live updates from NetBox or Infrahub webhooks over SSE, with a 60-second visible-tab refresh fallback.
- 3D thermal view (intake air and chip limit washes, rising plumes, cold-aisle temperatures) and per-sensor gauges when telemetry is enabled.
- Physical and Logical view switch with IS-IS, OSPF, and segment routing layers on the map and a 2D core, spine, and rack diagram per site.
- Four EVPN/VXLAN fabric views: Board, Split Clos, VRF Matrix, and Swimlanes.
- BGP sessions around each site on the map, with prefixes, ports, traffic, and history.
- Backbone reliability metrics for IS-IS uptime, flaps, and repair times over 24 hours, 7 days, and 30 days.
- WAN outages and alarms panel with down, intentional-shut, and recovered states linked to the map.
- Device health view covering hardware, CPU, memory, optics, LAG, BFD, NTP, alarms, QoS, forwarding tables, BGP, EVPN, and VXLAN.
- Status page showing source health, per-device delivery, and disagreements between telemetry and the source of truth.
- Optional real fiber paths generated from carrier KMZ files.
- Optional LDAP sign-in (FreeIPA or OpenLDAP) with admin groups for layout editing.
- Release workflow that builds multi-arch (`linux/amd64`, `linux/arm64`) container images for net3d and NetStateX and creates GitHub Releases on `v*` tags.

### Collector

- Bundles NetStateX (`services/netstatex/`), a standalone, read-only gNMI/OpenConfig telemetry collector written in Go under the Apache License 2.0.
- Normalizes 18 canonical telemetry domains across 6 platform adapters (Arista EOS, Cisco IOS XR, Juniper Junos, Juniper Junos Evolved, Juniper Junos ACX, and generic OpenConfig).
- Serves REST, WebSocket, Prometheus `/metrics`, an events journal, and CLI JSON output, validated against hardware-recorded fixtures.
- Ships under the same version tag as net3d as `ghcr.io/hervehildenbrand/netstatex`, built with `VERSION`, `COMMIT`, and `DATE` metadata.

### Upgrade notes

- **Quick start binds to loopback by default.** `docker-compose.yml` now publishes net3d on `127.0.0.1` instead of all interfaces. On a remote Docker host, set `NET3D_BIND` (for example `NET3D_BIND=0.0.0.0`) only behind a TLS reverse proxy that handles authentication.
- **Container runs as non-root (`node`, uid 1000, gid 1000).** The net3d image no longer runs as `root`, includes a health check on `/api/health`, and pins its base image by digest. Before starting the new version against an existing layout volume, run a one-time ownership fix:

  ```sh
  docker compose run --rm --user root --entrypoint chown net3d -R 1000:1000 /app/packages/server/.data
  ```

  If you bind-mount host directories (`LAYOUT_DIR`, `CACHE_DIR`), run `chown -R 1000:1000` on those folders instead. If you skip this step, the server still starts and answers `/api/health`, logs `cannot write` for each unwritable folder, saving layouts returns an error, and cache and history are not kept.
