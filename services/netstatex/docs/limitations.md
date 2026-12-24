# Limitations and drawbacks

Read this before adopting NetStateX. Each entry states a limitation, its impact for
your project, and a workaround where one exists.

## Contents

1. [Scope, by design](#scope-by-design)
2. [State and availability](#state-and-availability)
3. [API contract](#api-contract)
4. [Data semantics](#data-semantics)
5. [Platform coverage](#platform-coverage)
6. [Operations and configuration](#operations-and-configuration)
7. [Not implemented yet](#not-implemented-yet)

---

## Scope, by design

**Current state only, no history.** NetStateX stores the latest value of each
entity in memory. For historical analysis, scrape `/metrics` into Prometheus.
The events journal holds transitions (appeared, changed, disappeared), not
sampled values.

**No inference.** `/api/v1/links` joins LLDP adjacencies; `/api/v1/isis/topology`
reports what the LSDB advertises. There is no SPF computation, path calculation
or connectivity inference. Consumers that need topology analysis build it from
the raw data.

**Read-only toward devices.** Only `Capabilities`, `Get` and `Subscribe` gNMI
RPCs are used. `Set` is not implemented and never will be, so a compromised
NetStateX cannot reconfigure routers.

**Dial-in only.** NetStateX initiates connections to devices. There is no
listener for dial-out (device-initiated) telemetry. Devices behind NAT must be
reachable from the collector host.

**No webhooks or push notifications.** Clients poll `/api/v1/events` or hold a
WebSocket open. To integrate with Slack, PagerDuty or other systems, build a
polling bridge or use Prometheus Alertmanager on the scraped metrics.

**No gRPC API.** The API is REST and a JSON WebSocket stream; there is no binary
or gRPC transport.

**No client SDK.** Consumers implement HTTP and WebSocket clients directly. See
[integration.md](integration.md#clients) for Python and Go examples.

---

## State and availability

**Single process, in-memory state.** There is no clustering, replication or
failover. Process failure loses all current state. For redundancy, run two
independent instances against the same devices; each builds its own state. A
load balancer is fine for REST reads, but event pollers and WebSocket clients
must stay on one instance (see the next entry).

**A restart loses baselines and history.** On restart, rate baselines are gone
(rates start `INITIALIZING`), removed LLDP neighbours disappear, and the events
journal is cleared with sequences starting again at 1. Two instances are
independent, so their event sequences are not interchangeable and a poller must
stick to one.

**`/ready` latches.** Once any device has synced, `/ready` returns 200 for the
process lifetime, even if every device later goes stale. An orchestrator
removing the pod because telemetry failed would take away the only thing that
reports the failure. Alert on `netstatex_stale_devices` or
`netstatex_devices_connected` instead. See
[configuration.md](configuration.md#prometheus).

**A silently dead path takes up to 3 × `stale_after` to detect.** When a
device loses power, switches routing engine, or a firewall drops the flow
without a FIN or RST, the gRPC connection stays open and nothing errors. The
interface domain goes `STALE` after `stale_after` of silence; once the interface
stream has been silent for 3 × `stale_after` (15 s with the 5 s default, plus up
to one 1 s tick), NetStateX closes the connection and dials a new one. Every
domain of the device, ON_CHANGE ones included, then goes `STALE` and
resubscribes with the usual backoff. HTTP/2 keepalive stays off (servers answer
frequent pings with GOAWAY), so a stall that leaves the interface stream flowing
but freezes another stream on the same connection is not detected this way. Set
`silence_resubscribe` on that domain to have the frozen stream subscribed again
(on by default for `lsdb` only, after 30 minutes); see
[configuration.md](configuration.md#telemetry-domains).

**A gNMI message above 16 MiB fails its stream.** `Dial` sets an explicit
16 MiB `MaxCallRecvMsgSize` (`gnmi.DefaultMaxRecvMsgSize`), 4× grpc-go's 4 MiB
default, to leave headroom while keeping per-message memory bounded. A larger
`SubscribeResponse` ends the stream with `ResourceExhausted` (`received message
larger than max`), and every reconnect fails the same way: the log shows
`gnmi_disconnect` repeating with that code, and the domain never syncs. Measured
over read-only captures (sanitized extracts are in `testdata/`), the
largest single response per platform is well under that cap: IOS XR 25.2.2
166 KB (optics-oper subscribed at its root, a path NetStateX does not use;
17 KB otherwise), Junos Evolved PTX 10 KB, Junos MX 8 KB, ACX 2.3 KB, EOS 4.34
2.4 KB. Devices split large tables into many small notifications: a route
reflector's IS-IS LSDB arrives as thousands of notifications of at most 1 KB
each, and the largest IOS XR Capabilities answer is under 210 KB. Not covered:
BGP (`bgp: true`) has no stream in these captures, so the BGP neighbor stream
(such as a large peer set; NetStateX subscribes only to neighbor and peer-group
state leaves, never `/rib`) is unmeasured; a platform that sends a whole table
in one notification is also not covered.

---

## API contract

**No pagination and few filters on REST lists.** All list endpoints return
their data in one response. Only `/api/v1/events` (`since`, `device`, `limit`,
`tail`), the two QoS endpoints (`drops_only=true`), and the fleet-wide BGP
neighbor, EVPN and VXLAN lists (see [api.md](api.md#filters)) read query
parameters; any other is ignored. For large estates, use device-scoped endpoints or stream via
WebSocket. `/api/v1/isis/topology` has neither: it is one response for the whole
LSDB (about 120 KB for 100 nodes), with no per-device route.

**One shared bearer token, header only.** All API clients share the same token.
No per-user tokens, roles, rate limits or audit log. Browser WebSocket clients
cannot set the `Authorization` header, so they need a same-origin proxy that
injects it. Auth failures are logged at debug level only (path and peer, never the token). Deploy a reverse proxy (nginx, Caddy,
Traefik) for per-client tokens or rate limiting.
See [configuration.md](configuration.md#binding-and-exposure).

**No CORS headers.** Browser-based JavaScript on a different origin cannot call
the REST API directly. Deploy on the same origin or behind a CORS-enabling proxy.
Browsers do not apply that rule to WebSocket, so the stream checks `Origin`
instead: a cross-origin upgrade is refused with `403` unless the origin is listed
in `server.websocket_origins`
(see [configuration.md](configuration.md#binding-and-exposure)).

**WebSocket has no sequence or replay.** Messages carry no sequence number. On
reconnect, request `snapshot: true` to resync. Updates are coalesced per entity
with latest-wins semantics: intermediate values are dropped. A client that
blocks writes for 10 seconds is closed with code 1013, or with no close frame
(1006) if it still reads nothing 5 seconds later. Use `min_interval_ms` to
reduce message frequency.
See [api.md](api.md#websocket-stream).

**The events journal is bounded and volatile.** It holds `api.events_buffer`
entries (default 1000). Older entries are evicted. Startup records one
`appeared` entry per interface, neighbour and transceiver, so size the buffer
for the estate. The journal is lost on restart. Links are not journaled; link
changes appear as `lldp` events on the underlying adjacencies.
See [api.md](api.md#events).

**IS-IS LSDB topology is not in Prometheus.** IS-IS adjacencies are exported as
`network_isis_adjacency_up`, alongside interfaces, LLDP neighbour count, optics,
OSPF (`network_ospf_adjacency_up`), BFD, BGP, alarms, resources, NTP, QoS,
pipeline, forwarding, EVPN, VXLAN, and hardware health. The full IS-IS LSDB
topology graph (`/api/v1/isis/topology`) is REST-only because node/link/SID
attributes are too high-cardinality for Prometheus labels.

**Utilisation is percent in JSON, ratio in Prometheus.** `rx_utilization` and
`tx_utilization` in REST and WebSocket are 0–100 (0.37 means 0.37 %).
`network_interface_rx_utilization_ratio` in Prometheus is 0–1.

---

## Data semantics

### Rates

**The first sample sets a baseline.** No rate is computed until a second sample
arrives. New interfaces or interfaces after a counter reset show
`rate_state=INITIALIZING` with null rates for at least one sample interval.

**A rate is an average over the last sample interval.** It is computed from the
last two samples, so it lags by up to one interval, and bursts shorter than the
interval are averaged out.

**A counter decrease gives a null rate.** When a counter goes backwards (device
reload, counters cleared), the sample becomes the new baseline and that interval
has no rate. NetStateX never invents numbers across resets or gaps.

**A sporadic counter's rate is averaged since its last change.** Platforms that
stamp each leaf with its last change time (EOS) re-send an idle counter with a
frozen timestamp. When it next changes, the rate covers the whole quiet period,
however long: 100 errors after 30 quiet seconds read as 3.3/s for one sample,
then 0. A device clock that jumps forward during such a quiet period stretches
that one average rather than producing a gap.

**Rates are nulled while stale.** When an interface or its domain goes `STALE`,
rates are set to null.

**Utilisation is null without speed.** When the device reports no port speed,
`capacity_bps` and utilisation are null.

**Only port data is flagged as late.** `delay_seconds` and `late_after` are
measured on interface counters and act on the `interface` domain alone. A
device that falls behind may deliver its BGP, optics and other domains just as
late; they stay `LIVE`.

**Lateness is relative to the best the stream has done.** The delay is counted
from the smallest lateness seen since the stream connected, so a backlog that
already exists at that moment reads as 0 and only its growth shows. For the
same reason a router clock that jumps backwards by more than `late_after` reads
as late until the stream reconnects.

**A change of delay alone is not pushed.** `delay_seconds` travels in
`device_update` messages, which are sent on a health change. Poll REST or Prometheus to follow
the value.

### Platform quirks

**Junos idle ports stay `INITIALIZING`.** The forwarding engine sends
zero-valued counters once, then only non-zero ones. A port that never carried
traffic stays `rate_state=INITIALIZING` indefinitely. Check `oper_state=UP` to
distinguish idle from broken.

**Junos enforces a 2-second sample floor.** Junos delivers nothing for a sample
interval below 2 s, so the adapter clamps `interface_sample_interval` to 2 s. With a 1 s config shared across platforms, Junos rates
may still read `INITIALIZING` after a settle because only one 2 s sample arrived.

**IOS XR counters refresh every 45 seconds.** Physical interface counters come
from a cache. Sampling faster adds traffic without benefit. The adapter handles
duplicates correctly; no configuration is needed.

**Per-interface staleness is off on Junos.** Because of zero suppression, only
the whole interface domain can go `STALE`, not individual interfaces. On EOS,
IOS XR and `openconfig`, individual interfaces can go stale while others remain
`LIVE`. See [platforms.md](platforms.md).

**EOS reports `mtu` 0.** EOS 4.34.0F returns 0 for `state/mtu` on every
interface. MTU-based filtering does not work on EOS.

### LLDP

**MAC port-id pairs stay unconfirmed.** When both ends of an adjacency advertise
MAC addresses as `port_id` instead of interface names, the link cannot be
confirmed in `/api/v1/links`. Each side lists its adjacency unconfirmed; the
chassis ids still identify it as one physical link.

**Two LLDP agents sharing one identity show as one neighbour, held.** A NIC whose
firmware runs its own LLDP agent next to the host's operating system, both
announcing the NIC's MAC as chassis id and port id, is one neighbour to the
switch, which rewrites its entry on every frame from either. NetStateX cannot
tell the two apart either: it marks the neighbour `unstable`, shows one set of
attributes (the one with an IP management address when only one has it) and
stays silent about the flips. Which agent is shown is a heuristic, and for the
first 30 seconds or so it may be the other one. The clean fix is on the host:
disable the firmware agent, or give the two agents different ids.
See [api.md](api.md#neighbor).

### IS-IS

**One IS-IS instance per device is assumed.** Devices running multiple instances
are not supported: adjacencies and LSPs from all instances would merge.

**Topology requires `isis_lsdb` sources.** `/api/v1/isis/topology` is empty
without at least one device configured with `isis_lsdb: true`. That option is
accepted only on `juniper-junos` and `juniper-junos-evo`. Non-Junos devices can
still report adjacencies via the `isis` domain.
See [configuration.md](configuration.md#devices).

**A single LSDB source takes 30 minutes to notice its own silent stall.** If a
source stays connected but stops sending updates, its stale LSPs persist until
another source's copies supersede them or `silence_resubscribe` (default `30m`
for `lsdb`) subscribes the stream again. Configure two LSDB sources (route-reflector
style) for redundancy, and watch `telemetry.lsdb.last_receive` on the source's
device object (`GET /api/v1/devices/{name}`) for an age that keeps growing.
See [configuration.md](configuration.md#devices).

**Junos orphan leaf-lists can leave data missing.** About 30–45 leaf-lists per
sync (mostly link addresses) arrive before their parent LSP is created. They are
lost unless a second source fills them in.

**A node briefly shows no links during LSP rebuild.** After a new LSP sequence
number, the content is rebuilt from about 50 notifications. For a sub-second
window, the node appears in the topology without its links and SIDs.

**Prefix-SID label is null with a multi-block SRGB.** Label calculation works
only when the node has exactly one SRGB block and the index falls inside its
range. The raw `index` value is still available.

**`neighbor_hostname` is null before LSDB sync.** The initial `appeared` events
for IS-IS adjacencies go out before the LSDB has synced (about 20 s for 100 nodes),
so they carry a null hostname. A REST read or WebSocket snapshot after the sync
is current. `snapshot ... isis` waits only for the `isis` stream, so its
`neighbor_hostname` is usually null too.

**Journal entries carry no level.** An `isis` entry names the adjacency by
device, interface and system-id; a Level 1 and a Level 2 adjacency to the same
neighbour on one interface look alike in the journal.

**No device-to-node key.** The device object carries no system-id and interfaces
carry no IP addresses, so finding a device's own topology node takes a join
through its adjacencies (see
[integration.md](integration.md#joining-interface-lldp-neighbour-link-is-is-adjacency-and-topology)).

### Device clocks

**Clock drift can skew rates.** Rates are computed from device timestamps. A
static offset is fine, but a clock that drifts during operation may briefly
produce incorrect rates until the drift stabilises. Ensure NTP on devices.

---

## Platform coverage

See the [platforms.md](platforms.md) matrix for detailed compatibility.

**ACX5448 exports no forwarding-engine counters.** On Junos 22.4R3 and 23.4R2,
only RE-hosted interface counters are available (management, loopback); physical
port counters and optics are not exported. The `juniper-junos-acx` adapter
monitors what is there: status, speed, LLDP, IS-IS and RE interface rates. Every
physical port reports `rate_state: UNSUPPORTED`. For port traffic on an ACX5448,
poll SNMP.

**IOS XR custom minimal taskgroups cannot Subscribe.** A hand-picked subset of
read tasks (such as 7 read tasks) succeeds with Capabilities and Get but
receives `PermissionDenied` on Subscribe. Assign the local collector account to
IOS XR's built-in `group read-only-tg` instead (strictly read-only; verified
on N540-24Z8Q2C-M routers).

**IOS XR 7.4.2 cannot reach gNMI.** SYN packets are punted by the NPU and never
reach the Linux namespace where the gNMI server runs. Upgrade to 25.2.2 or later.

**IOS XR 25.2.2 OpenConfig optics is empty (native fallback used).** The
OpenConfig `/components/component/transceiver` path returns only sync on 25.2.2,
so `cisco-iosxr` falls back to 15 targeted subpaths of Cisco's native
`Cisco-IOS-XR-controller-optics-oper` model.

**IOS XR OSPF `up_since` lags and covers the default VRF only.** It comes from a
native uptime sampled every 30 s, so it is `null` for up to 30 s after an
adjacency appears or the router re-sends it. Adjacencies in other VRFs keep
`up_since: null`: their native path is not subscribed.
See [platforms.md](platforms.md).

**EOS has an empty LSDB.** `isis_lsdb: true` is rejected on EOS devices because
the OpenConfig LSDB is empty under every subscription mode (Sysdb
`publishLsdb=false`). Use Junos route reflectors for topology; EOS devices can
report adjacencies (see [platforms.md](platforms.md) for the tested versions).

**Evolved has an authentication race at startup.** `jsd` behind nginx
authenticates per RPC and refuses two of three concurrent Subscribe RPCs with
`Unauthenticated`. The engine retries automatically within seconds. No operator
action is needed. See [platforms.md](platforms.md).

**The `openconfig` generic platform is untested on hardware.** It subscribes to
the standard OpenConfig paths in SAMPLE mode (counters, status, LLDP, optics),
with LLDP aging and per-interface staleness on; no IS-IS. It is covered by unit
and engine tests against the in-process fake only. Treat it as a starting point
for an unvalidated device: run `netstatex test-target` first, and expect to need
a vendor adapter (see [development.md](development.md)).

---

## Operations and configuration

### Reload and rotation

**SIGHUP applies only the `devices` list.** Changes to `server`, `telemetry`,
`api` and `logging` are logged as `needs_restart` and not applied. Exception:
`telemetry.encoding` propagates to devices that do not set their own encoding.
See [configuration.md](configuration.md#reloading).

**API token and environment variables are read at start only.** Credentials using
`password_env`, `bearer_token_env`, or `bearer_token_file` are not reloaded on
SIGHUP and require a restart to rotate. Device `password_file` values are
re-read on SIGHUP.

**TLS files are compared by path, not content.** Replacing a certificate file in
place (same path, new content) is not detected by SIGHUP. Rotate by pointing
the config to a new path, then SIGHUP, or restart the process.

**The server certificate is not hot-reloaded.** Certificates are read once at
startup. Rotating them requires a restart; a TLS-terminating proxy in front
avoids that.

### Validation

**`check-config` does not open device TLS files.** A bad device TLS path passes
`check-config` but fails at runtime or on SIGHUP reload. Server TLS is validated
at startup. Run `netstatex serve` to verify all paths work, or check file
existence before deploying.

**Unknown configuration keys are rejected.** The YAML parser rejects any field
not in the schema. Typos fail fast. Future config fields require a matching
NetStateX version.

**At least one device is required.** An empty `devices` list fails validation at
startup.

### Container

**No container HEALTHCHECK.** The image is distroless (no shell), so a
`HEALTHCHECK` using wget or curl is impossible. Use orchestrator HTTP probes
against `/ready`. The default `server.listen` is `127.0.0.1:8080`, so a mounted
config needs `listen: 0.0.0.0:8080` for `-p` to work.
See [operations.md](operations.md#container).

### Scale

**One lock per device.** The store's mutex guards only the device map; each
device has its own lock, so different devices never contend, while every domain
of one device serialises on that device's lock. Measured at 100 devices × 100
interfaces: 92 MiB and 0.37 cores.

### CLI

**A `-filter` value cannot contain a comma.** Commas delimit AND conditions with
no escape mechanism. Use substring match (`~`) or filter in the shell.

**Time columns are not numerically comparable.** `lastupdate`, `lastseen` and
`upsince` render as relative strings and cannot use `>` or `<`. Use text filters
like `telemetry=stale` instead.

**`snapshot` sorts ascending only.** There is no reverse flag (the live table's
`r` key has no `snapshot` equivalent). For busiest-first, take `-o json` and sort
it yourself, for example `jq 'sort_by(.rx_bps) | reverse'` (null rates end last).

**Snapshot settle may still show `INITIALIZING`.** The settle is
2 × `interface_sample_interval` after sync. IOS XR (45 s cache) and Junos (2 s
floor) may show `INITIALIZING` rates despite `-wait` completing. Use a longer
`-wait` or accept that some rates may not be ready.

---

## Not implemented yet

These features are not available:

- **Capacity override** for interfaces that report no speed.
- **IS-IS from the EOS LSDB** (`database publish`).
- **NetBox inventory** as the source of the device list.
