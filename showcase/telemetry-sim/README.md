# telemetry-sim

A dependency-free Node script that stands in for a live-telemetry collector, so the
showcase's fictional routers and switches can show live data in every view. It serves the
read-only endpoints net3d reads (the contract is in [the telemetry contract](../../docs/wiki/Telemetry-Contract.md)):

- **Devices and ports:** device facts and stream states, port rates, counters and descriptions, optics
- **Topology:** LLDP neighbours, IS-IS adjacencies and link-state database (`SIM_LSDB`), OSPF
  (`SIM_OSPF`), BFD sessions
- **Routing and fabric:** BGP neighbours and peer groups, VRFs, EVPN and VXLAN
- **Health:** hardware sensors and power, CPU and memory, NTP, QoS and pipeline drops, alarms, events
- **Collector:** `/api/v1/health`, `/api/v1/stats` and `/metrics`
- **History:** a small Prometheus stand-in under `/prom` for traffic and power charts
  (set net3d's `PROMETHEUS_URL` to `http://127.0.0.1:8090/prom`)

Anything else, including an unknown device, gets `404 {"error":{"code":"NOT_FOUND"}}`.

## How it works

- **Names come from net3d itself.** It reads `GET /api/sites` and each
  `GET /api/sites/:name` from every URL in `NET3D_URLS`, so device and port names match
  the seed exactly, for NetBox or Infrahub and any seed size. Only switches and routers
  (roles `Core`, `Spine`, `Leaf`, `OOB`) and only their cabled interfaces are monitored.
- **It listens only after the first discovery finds a device.** An empty device list
  would make net3d report "nothing monitored here", and the browser would stop polling.
  Until then net3d answers 503 and the browser keeps trying.
- **It rediscovers every `REFRESH_MS`, and sooner after a failed call** (2 s, doubling
  up to 60 s). A site whose first load timed out therefore gets live data within a
  minute. Devices are only ever added, so a failed call never blanks a site.
- **Rates are a pure function of link and time:** a per-link base of 0.05–60 % of the
  port speed (taken from the interface type), a day/night swing by the site's longitude,
  and small 20–120 s wobbles. Both ends of a direct cable, and both ends of a circuit
  cabled at two sites, report mirrored rates (A's tx is Z's rx).
- About 1.5 % of devices go `STALE` (null rates) for one minute in every ten.
- **Four core routers are the network's edge:** their transit, exchange, private-peering and
  scrubbing ports are uncabled in the seed and carry a description that names the BGP peer.

Circuit arcs on the map and room-view DC links go live only where the seed cables
circuits to core-router ports.

## Failures

Circuits fail on a timetable computed from the clock (UTC), so live views, charts and the history
written by `pnpm --filter @net3d/server seed:demo-history` agree. It starts once every site has loaded.

- One circuit a day is in maintenance (both ports shut).
- One circuit in five can fail: one of those is cut for the first three of every four days, and
  another drops for 5 to 45 minutes in every six hours.
- The second circuit in the sorted list drops for one minute every half hour.
- The third circuit in the sorted list is never cut. Both its ports count 3 receive errors at each full hour,
  which net3d shows for about 30 minutes, except on the circuit's maintenance day.

## Run

```bash
pnpm dev:showcase-live   # the NetBox showcase with NETSTATEX_URL=http://127.0.0.1:8090, plus this simulator
```

To run the NetBox and the Infrahub showcase side by side, with the button to switch:

```bash
pnpm dev:showcase-dual-live   # the web app, both servers (:3001, :3002) and one simulator each (:8090, :8091)
```

One simulator per source is needed, because the two inventories are cabled differently:
Infrahub cables only some of the servers in each rack. A simulator shared between them
would serve one inventory's neighbours and rates to the other.

| Env | Default | Meaning |
|-----|---------|---------|
| `NET3D_URLS` | `http://127.0.0.1:3001` | comma list of net3d servers to discover names from |
| `HOST` | `127.0.0.1` | listen address (`0.0.0.0` inside a container) |
| `PORT` | `8090` | listen port |
| `REFRESH_MS` | `600000` | full rediscovery interval; after a failed call it retries sooner |
| `SIM_LSDB` | `1` | set to `0` to return empty `/isis/topology` (no SR, no metrics) |
| `SIM_OSPF` | `1` | set to `0` to return 404 for `/ospf/adjacencies` |
| `SIM_MONITORED` | `Core,Spine,Leaf,OOB` | comma list of role names to consider monitored |

### Production-like combination

To test the logical view with the same limitations as a production gNMI collector
(netstatex v0.2.0: no LSDB, no OSPF, only core devices monitored):

```bash
SIM_LSDB=0 SIM_OSPF=0 SIM_MONITORED=Core pnpm sim:telemetry
```

This shows IS-IS adjacencies but no SR labels, no link metrics, and no OSPF layer.
Leaf neighbours appear as unmonitored ends with their `system_name` as the node name.

## Test

```bash
node --test showcase/telemetry-sim/model.test.mjs showcase/telemetry-sim/sim.test.mjs
node --test showcase/telemetry-sim/demo-check.test.mjs
```

With net3d and the simulator running, this says which live views have no data:

```bash
node showcase/telemetry-sim/demo-check.mjs <net3d url>                         # the source behind /api
node showcase/telemetry-sim/demo-check.mjs <net3d url> --prefix /api-infrahub  # the Infrahub side of a dual setup
```

## Limits

- Showcase only: `showcase/` is outside the Docker build context, so the simulator never
  ships in the net3d image. Point production net3d at a real collector.
- No auth: it can't discover from a net3d that sets `NET3D_API_TOKEN`, and it ignores any
  bearer token sent to it.
- Leaf uplinks routed through patch panels get independent rates at each end.
- Several `NET3D_URLS` share one device list. A device + port name found in more than one
  backend uses the first URL's cabling, which is only right when the backends cable
  identically. The two showcases do not, so `pnpm dev:showcase-dual-live` runs one each.
- A device removed from the seed stays listed until the simulator restarts.
