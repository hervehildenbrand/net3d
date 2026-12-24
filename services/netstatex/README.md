# NetStateX

**One network state API. Any vendor.**

NetStateX turns gNMI/OpenConfig telemetry into normalized, real-time network state
and serves it over REST, WebSocket and Prometheus.

Instead of asking your application to understand this:

```
/interfaces/interface[name=Ethernet1]/state/counters/in-octets  ->  918273645123
```

ask NetStateX for this:

```
interface.rx_bps
rx_power_dbm
```

NetStateX handles the telemetry protocol, vendor differences, cumulative counters,
rate calculation, counter resets, reconnections and stale state.

## Status

**Pre-alpha.** `main` carries the full capability set (tagged `v0.2.0`) plus
interface, optics, routing, hardware, QoS, pipeline, forwarding and EVPN/VXLAN
telemetry across 18 canonical domains.
Capabilities: interface counters and rates (unicast/multicast/broadcast, pause,
FCS errors, discards, errors), LLDP neighbours, optics (power, temperature,
voltage, FEC, thresholds, lane alarms), links (LLDP joined), IS-IS adjacencies
and LSDB topology, OSPFv2 adjacencies, BFD sessions (with timers), BGP
neighbors/peer-groups (with message stats & queues), LAG/LACP (with error
counters & sync state), system facts (including `last_config_change` and
`clock_skew_seconds`), hardware health (PSU watts/currents/capacity/faults, fan
RPM/faults, chassis temperatures/alarms, modules/HA/memory), active alarms, CPU
and memory resources, NTP state/servers, and opt-in data-plane/forwarding/overlay
domains (`qos` output queues/PFC, `pipeline` ASIC/NPU drops/errors/table
utilization, `forwarding` VRF/AFT/FIB summaries, `evpn` EVI/ESI/VNI/route
counts, and `vxlan` VTI tunnel/deduplicated VNI/remote-VTEP state). Transports:
REST (including `/api/v1/alarms`, `/api/v1/resources`, `/api/v1/ntp`,
`/api/v1/qos`, `/api/v1/pipeline`, `/api/v1/forwarding`, `/api/v1/evpn`,
`/api/v1/vxlan`), WebSocket, Prometheus `/metrics`, an events journal and CLI JSON output.
Platforms tested on hardware: Arista EOS 4.34.0F / 4.34.5M, Cisco IOS XR 25.2.2
(N540-24Z8Q2C-M), Juniper Junos 23.4R2 (MX204, and ACX5448
without port counters) and Junos Evolved 24.4R2 (PTX10001-36MR), across six
platform adapters (`openconfig`, `arista-eos` with EOS 4.28/4.34 support,
`cisco-iosxr`, `juniper-junos`, `juniper-junos-evo`, `juniper-junos-acx`).

See [docs/platforms.md](docs/platforms.md) for the compatibility matrix and
[docs/architecture.md](docs/architecture.md) for the design.

## Limitations at a glance

Before adopting, know that NetStateX:

- stores **current state only** — use Prometheus for history
  ([scope](docs/limitations.md#scope-by-design))
- is a **single process with in-memory state** — no HA or clustering
  ([state and availability](docs/limitations.md#state-and-availability))
- offers **one shared bearer token** — no per-client auth, roles or rate limits
  ([API contract](docs/limitations.md#api-contract))
- **never writes to devices** — read-only gNMI, no `Set`
  ([scope](docs/limitations.md#scope-by-design))
- **requires Junos or Evolved for IS-IS topology** — other platforms can report
  adjacencies, not the LSDB
  ([IS-IS](docs/limitations.md#is-is))
- has **no container HEALTHCHECK** — use orchestrator HTTP probes
  ([container](docs/limitations.md#container))

The full list is in [docs/limitations.md](docs/limitations.md).

## Quick start

No router at hand? [docs/integration.md](docs/integration.md#try-it-without-routers)
runs NetStateX against the bundled fake gNMI target in a few commands.

Write `netstatex.yaml`:

```yaml
server:
  listen: "127.0.0.1:8080"
devices:
  - name: lab-arista
    address: 10.0.0.1
    port: 6030
    platform: arista-eos
    auth:
      username: netstatex
      password_env: NETSTATEX_PASSWORD
    tls:
      enabled: false
```

Then, with the device password exported as `NETSTATEX_PASSWORD`:

```
netstatex check-config -config netstatex.yaml            # validate before starting
netstatex test-target -config netstatex.yaml lab-arista  # can NetStateX use this device?
netstatex test-target -o json lab-arista                 # the probe as JSON
netstatex subscribe -config netstatex.yaml lab-arista    # live table, until q or Ctrl-C
netstatex subscribe -config netstatex.yaml -sort rx all  # every device by rx, ascending; r reverses
netstatex subscribe -filter 'state!=up' all              # only the ports that are not up
netstatex subscribe all optics                           # transceivers, live
netstatex subscribe all links                            # LLDP adjacencies, live
netstatex subscribe all isis                             # IS-IS adjacencies, live
netstatex subscribe all ospf                             # OSPFv2 adjacencies, live
netstatex snapshot -o json -filter 'state!=up' all       # one JSON document for a script, then exit
netstatex snapshot all optics                            # every transceiver, once
netstatex serve -config netstatex.yaml
pkill -HUP -f 'netstatex serve'                          # apply an edited device list
```

The domain argument to `subscribe` and `snapshot` is one of: `interface`
(default), `lldp`, `optics`, `links`, `isis`, `isis-nodes`, `isis-links`, `ospf`, `bfd`
(while `test-target`, REST, and Prometheus also cover `hardware`, `system`,
`bgp`, `alarms`, `resources`, `ntp`, `qos`, `pipeline`, `forwarding`, `evpn`,
and `vxlan`; WebSocket covers all of those except `bgp`, `lsdb`, and `system`,
which are REST and Prometheus only — `system` facts travel on `device_update`).

`-filter` accepts a comma-separated list of conditions, all of which must match
(AND). Repeat `-filter` to keep a row when any of the filters matches (OR).

`-config` defaults to `netstatex.yaml`, so it can be omitted when the file is in
the working directory. A [runnable example](examples/netstatex.yaml) with two
devices ships in `examples/`.

`subscribe` takes one device, a comma-separated list, or `all`. The interface
table shows each port's description, LLDP neighbour, type, MTU and flap count
alongside its state and rates. It opens on the ports that are UP, and `-down`
starts with every port shown. On a terminal the table redraws in place: `s` and
`S` move the sort column, `r` reverses it, `f` suspends the filter, `p` keeps
only the rows that need attention, `d` shows the hidden ports, `q` quits, and
the footer lists those keys. Piped or redirected output is plain text with no
colour, no keys and no clipping.

Then:

```
$ curl -s localhost:8080/api/v1/devices/lab-arista/interfaces/Management1
{
  "device": "lab-arista",
  "interface": "Management1",
  "oper_state": "UP",
  "telemetry_state": "LIVE",
  "rate_state": "OK",
  "capacity_bps": 1000000000,
  "rx_bps": 3700000, "tx_bps": 1200000,
  "rx_utilization": 0.37, "tx_utilization": 0.12,
  "last_update": "2026-09-02T00:00:01.01Z"
}

$ curl -s localhost:8080/api/v1/lldp
# (abbreviated; see docs/api.md#neighbor for the full shape)
[{"device":"lab-arista","local_interface":"Management1",
  "neighbor_id":"00:00:5e:00:53:5c|Ethernet1/21",
  "remote_system_name":"oob-switch01","remote_port_id":"Ethernet1/21",
  "neighbor_state":"PRESENT","telemetry_state":"LIVE"}]

$ curl -s 'localhost:8080/api/v1/events?since=0'
{"events":[{"seq":1,"timestamp":"2026-09-02T00:00:01Z","type":"interface","device":"lab-arista","interface":"Management1","change":"appeared","field":"oper_state","to":"UP"}],"oldest":1,"newest":1,"gap":false}
```

Diagnostics, without knowing a single telemetry path:

```
$ netstatex test-target lab-arista
Connection: OK
gNMI: 0.7.0
OpenConfig interfaces: supported (3.7.2)
OpenConfig LLDP: supported (0.2.1)
Interface counters: OK (57 interfaces, 288 notifications in 13ms)
LLDP: OK (1 neighbors, 20 notifications in 6ms)
IS-IS: OK (0 adjacencies, 1 notifications in 4ms)
Device clock offset: -38m56s
```

Live updates for a visualization or automation consumer:

```python
async with websockets.connect("ws://localhost:8080/api/v1/stream") as ws:
    await ws.send(json.dumps({"subscribe": {"metrics": ["interface.rx_bps", "lldp.neighbor"]}}))
    async for message in ws:
        print(json.loads(message))
```

And a Prometheus scrape of `/metrics`, no dashboard of our own required.

## Docker

The image has no shell and the default `server.listen` is `127.0.0.1:8080`. For
`-p` port mapping to work, the mounted configuration must bind to all interfaces:

```yaml
# netstatex.yaml for container use
server:
  listen: "0.0.0.0:8080"
devices:
  - name: edge-1
    # ... same as above
```

Then run:

```
docker run --rm -p 8080:8080 \
  -e NETSTATEX_PASSWORD \
  -v ./netstatex.yaml:/etc/netstatex/netstatex.yaml:ro \
  netstatex:latest
```

To reach the API beyond loopback, turn on `server.auth` and `server.tls`; see
[docs/configuration.md](docs/configuration.md#binding-and-exposure).

## What it is not

Not an NMS. No dashboards, no configuration push, no alerting workflows, no
history database. `/api/v1/links` joins LLDP facts across the devices it
monitors; `/api/v1/isis/topology` reports what the IS-IS LSDB advertises, with
no inference of its own. NetStateX reports live facts; consumers decide what
they mean. It never writes to a device: gNMI `Set` is not implemented.

## Design in one paragraph

Vendor complexity stops before the state layer. A thin gNMI client per device
feeds a normalizer that maps OpenConfig paths to canonical fields, a rate processor
that refuses to invent numbers across resets and gaps, and an in-memory store that
tracks telemetry health separately from operational state. REST reads that store,
the WebSocket hub streams its changes with per-entity coalescing, and Prometheus
reads it at scrape time. See [docs/architecture.md](docs/architecture.md).

## Documentation

### Who should read what

| Goal | Start here |
|------|------------|
| Integrating NetStateX into another project | [docs/integration.md](docs/integration.md) |
| Deploying or operating NetStateX | [docs/operations.md](docs/operations.md) |
| Understanding the trade-offs before adopting | [docs/limitations.md](docs/limitations.md) |
| REST, WebSocket and events reference | [docs/api.md](docs/api.md) |
| Configuration file and Prometheus metrics | [docs/configuration.md](docs/configuration.md) |
| Platform compatibility and testing status | [docs/platforms.md](docs/platforms.md) |
| Architecture and internals | [docs/architecture.md](docs/architecture.md) |
| Building, testing and contributing | [docs/development.md](docs/development.md), [CONTRIBUTING.md](CONTRIBUTING.md) |
| Security model and reporting | [SECURITY.md](SECURITY.md) |

## License

Apache-2.0. See [LICENSE](LICENSE).
