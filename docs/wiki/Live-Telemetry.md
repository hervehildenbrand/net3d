The repository ships a complete telemetry stack: **NetStateX**, a read-only gNMI collector
for Arista EOS, Juniper Junos and Cisco IOS XR ([services/netstatex/](https://github.com/hervehildenbrand/net3d/tree/main/services/netstatex)),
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
  [platforms.md](https://github.com/hervehildenbrand/net3d/blob/main/services/netstatex/docs/platforms.md) and
  [operations.md](https://github.com/hervehildenbrand/net3d/blob/main/services/netstatex/docs/operations.md).

**Another collector or Prometheus.** `NETSTATEX_URL` accepts any collector that serves the
contract in [the telemetry contract](Telemetry-Contract.md) (`NETSTATEX_TOKEN` adds a bearer token).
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
[the telemetry contract](Telemetry-Contract.md#how-rates-are-matched-to-cables).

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

## Power (optional)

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
