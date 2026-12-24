# Integration guide

This guide is for engineers integrating NetStateX into another project. It
covers how to consume the API, resynchronise after failures, and join the data
model across domains.

## What you get

NetStateX exposes normalised network state across five transports.

| Domain | REST | WebSocket | `/events` | Prometheus | CLI JSON |
|--------|------|-----------|-----------|------------|----------|
| interface counters and rates | `/api/v1/devices/{d}/interfaces` | `interface.*` | `interface` transitions | `network_interface_*` | `snapshot -o json` |
| LLDP neighbours | `/api/v1/devices/{d}/lldp`, `/api/v1/lldp` | `lldp.*` | `lldp` transitions | `network_lldp_neighbor_count` | `snapshot -o json ... lldp` |
| optics | `/api/v1/devices/{d}/optics`, `/api/v1/optics` | `optics.*` | `optic` transitions | `network_optic_*` | `snapshot -o json ... optics` |
| links (LLDP joined) | `/api/v1/links` | none | none | none | `snapshot -o json ... links` |
| IS-IS adjacencies | `/api/v1/isis/adjacencies` | `isis.*` | `isis` transitions | none | `snapshot -o json ... isis` |
| IS-IS topology | `/api/v1/isis/topology` | none | none | none | `snapshot -o json ... isis-nodes` or `isis-links` |

Links are derived at read time from LLDP neighbours. IS-IS topology is built
from devices configured with `isis_lsdb: true`.

## Try it without routers

`cmd/gnmifake` is a load-generating gNMI target for testing. It emits interface
counters only: eight leaves per interface (`in-octets`, `out-octets`,
`in-pkts`, `out-pkts`, `in-errors`, `out-errors`, `in-discards`,
`out-discards`). Other domains (LLDP, optics, IS-IS) sync immediately but
receive no data, so they stay connected with `last_receive: null`.

Build the fake target and the collector:

```
go build -o gnmifake ./cmd/gnmifake
go build -o netstatex ./cmd/netstatex
```

Write a configuration file, `fake-config.yaml`:

```yaml
server:
  listen: "127.0.0.1:8080"

devices:
  - name: edge-1
    address: 127.0.0.1
    port: 16060
    platform: arista-eos
    auth:
      username: admin
      password_env: FAKE_PASSWORD
    tls:
      enabled: false
```

Start the fake target and the collector:

```
./gnmifake -listen 127.0.0.1:16060 -interfaces 10 &
FAKE_PASSWORD=unused ./netstatex serve -config fake-config.yaml
```

Query the API:

```
curl http://127.0.0.1:8080/api/v1/devices
curl http://127.0.0.1:8080/api/v1/devices/edge-1/interfaces
```

The fake ignores credentials (`FAKE_PASSWORD` can be any value) and serves
counters that increment by 1,000,000 each second. With gnmifake:

- `telemetry_state` is `LIVE` for all domains.
- `rate_state` is `INITIALIZING` on the first sample, then `OK`.
- `oper_state`, `admin_state`, `capacity_bps` and `rx_utilization`/`tx_utilization` are `null` (no metadata leaves).
- LLDP, optics, IS-IS and topology are empty.

## Choosing an access pattern

| Pattern | Delivery | Coalescing | Restart behaviour | Use when |
|---------|----------|------------|-------------------|----------|
| REST polling | at-most-once, full state | none | state rebuilds from devices | simple periodic reads; scripts |
| `/events` polling | at-most-once, transitions | none | journal is lost; `gap: true` signals missed entries | pollers that cannot hold a connection |
| WebSocket | at-most-once, live updates | latest-wins per entity | reconnect and request `snapshot: true` | dashboards, live tables |
| Prometheus | pull-based, samples | none | series rebuild from state | alerting, long-term history |

REST is a snapshot at read time. `/events` is a bounded journal of state
transitions: counter samples never appear in it. WebSocket streams live updates
and can coalesce them (`min_interval_ms`). Prometheus exports counters and
gauges for scraping.

## Recipes

### Initial load, then follow `/events`

Poll `/events` to track state transitions without holding a connection open.

```python
import json
import time
import urllib.request
import urllib.error

API = "http://127.0.0.1:8080"

def fetch(path):
    req = urllib.request.Request(f"{API}{path}")
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.load(resp)

def load_interfaces():
    """Full snapshot from REST."""
    return {
        (i["device"], i["interface"]): i
        for i in fetch("/api/v1/devices/edge-1/interfaces")
    }

LIMIT = 100  # the server's default page size

def poll_events(since):
    """Up to LIMIT entries with a sequence above `since`, oldest first."""
    return fetch(f"/api/v1/events?since={since}&limit={LIMIT}")

# Take the cursor BEFORE the snapshot: a transition that lands in between is
# then replayed (harmless) rather than lost.
cursor = poll_events(0)["newest"]
state = load_interfaces()
print(f"Loaded {len(state)} interfaces from sequence {cursor}")

while True:
    page = poll_events(cursor)
    if page["gap"]:
        # Entries were evicted, or NetStateX restarted (sequences restart at 1).
        # Re-snapshot, then continue from the page's newest.
        print("gap: reloading full state")
        cursor = page["newest"]
        state = load_interfaces()
        continue
    for ev in page["events"]:
        print(f"seq={ev['seq']} {ev['type']} {ev['change']} {ev.get('interface', '')}")
        # apply ev to `state` here, or re-read the one entity it names
        cursor = ev["seq"]
    if len(page["events"]) < LIMIT:
        time.sleep(5)  # caught up; a full page means more is waiting
```

**Gap semantics.** `gap: true` covers both ways of missing entries: entries
after your `since` were evicted (the journal holds `api.events_buffer` entries),
or your `since` is above `newest` because the process restarted and sequences
began again at 1. Either way, re-snapshot from REST and continue from the
page's `newest`. `since=0` never reports a gap.

### WebSocket with reconnect

Subscribe to live updates with automatic resync on reconnect.

```python
import asyncio
import json
import websockets

API_WS = "ws://127.0.0.1:8080/api/v1/stream"

SUBSCRIBE = {"subscribe": {
    "devices": ["edge-1"],  # omit, or ["*"], for every device
    "metrics": ["interface.rx_bps", "interface.tx_bps", "interface.state"],
    "snapshot": True,       # current state first: this is the resync
    "min_interval_ms": 1000,
}}

async def consume():
    while True:
        try:
            async with websockets.connect(API_WS) as ws:
                await ws.send(json.dumps(SUBSCRIBE))
                async for message in ws:
                    data = json.loads(message)
                    if data["type"] == "error":
                        # a bad request (unknown metric or device): retrying won't help
                        raise SystemExit(f"{data['code']}: {data['message']}")
                    handle_update(data)
        except (websockets.ConnectionClosed, OSError) as e:
            # 1013: this client fell 10 s behind; 1001: server shutting down;
            # OSError: NetStateX not reachable yet
            print(f"disconnected ({e}); reconnecting")
        await asyncio.sleep(1)

def handle_update(data):
    msg_type = data.get("type")
    if msg_type == "subscribed":
        print(f"Subscribed to {data['metrics']}")
    elif msg_type == "interface_update":
        iface = data.get("interface")
        rx = data.get("rx_bps")
        print(f"{data['device']} {iface}: rx={rx}")
    elif msg_type == "device_update":
        if data.get("removed"):
            print(f"Device {data['device']} removed")

asyncio.run(consume())
```

**Close codes.** 1013 means the client is too slow (a write blocked for 10 s);
a client that reads nothing for 5 s more gets an abnormal closure (1006) instead.
1001 means the server is shutting down. Reconnect and subscribe with
`snapshot: true` after either. Messages carry no sequence number, so the
snapshot is the only way to resynchronise.

### Polling the IS-IS topology

`/api/v1/isis/topology` has no WebSocket or `/events` feed, so poll it. Each
read recomputes the whole topology (about 120 KB for 100 nodes);
every 30–60 s is plenty for a graph. For fast failure signals, follow `isis`
entries in `/events` or `isis.*` over WebSocket: adjacencies change there as
they happen, and the topology follows as the LSPs do.

- **Ready.** `sources` lists only sources whose LSDB has synced, so `[]` right
  after start means "not yet". Use the topology once one source is `LIVE`. A
  source's `telemetry.lsdb.synced` on its device object is false again while it
  reconnects and resyncs; its previous copy then serves until the new sync is
  complete, except while it is disconnected and another source is `LIVE`.
- **Changed.** There is no version or ETag. `synced_at` moves only on a full
  (re)sync and `nodes[].last_update` when an LSP updates, but a purged node
  simply disappears. The response is deterministic (sorted nodes, links and
  SIDs), so compare whole bodies, or diff node and link keys to ignore LSP
  refreshes that change only timestamps.
- **Stale.** When every source is `STALE`, the last known topology stays in
  place: its freshness is unknown.

```python
import hashlib, json, time, urllib.request

def topologies(api="http://127.0.0.1:8080", every=30):
    """Yield the topology each time it changes while a source is LIVE."""
    last = None
    while True:
        with urllib.request.urlopen(f"{api}/api/v1/isis/topology", timeout=10) as resp:
            body = resp.read()
        topo = json.loads(body)
        digest = hashlib.sha256(body).digest()
        if digest != last and any(s["telemetry_state"] == "LIVE" for s in topo["sources"]):
            last = digest
            yield topo
        time.sleep(every)
```

### Bearer token on REST, WebSocket and Prometheus

When `server.auth` is configured, every request except `/ready` requires the
token.

```
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8080/api/v1/devices
```

Prometheus scrape configuration:

```yaml
scrape_configs:
  - job_name: netstatex
    authorization:
      credentials_file: /etc/prometheus/netstatex.token
    static_configs:
      - targets: ["127.0.0.1:8080"]
```

WebSocket: send the header on the upgrade request. Browsers cannot set it on a
`WebSocket`, so a browser client needs a same-origin proxy that injects it.
The upgrade refuses a browser `Origin` that does not match the request `Host`, so
the proxy must forward the browser's `Host` or the origin must be listed in
`server.websocket_origins` ([configuration.md](configuration.md#binding-and-exposure)).

```python
# pip install websockets (14 or later; older releases call the argument extra_headers)
async with websockets.connect(API_WS, additional_headers={"Authorization": f"Bearer {TOKEN}"}) as ws:
    ...
```

### Joining interface, LLDP neighbour, link, IS-IS adjacency and topology

The data model has no explicit foreign keys. Join by:

1. **Interface** is keyed by `(device, interface)`.
2. **LLDP neighbour** is keyed by `(device, local_interface, neighbor_id)` where `neighbor_id` is `chassis_id|port_id`.
3. **Link** joins neighbours by chassis ID (case-insensitive, separators ignored). `confirmed: true` when both ends see each other.
4. **IS-IS adjacency** is keyed by `(device, interface, level, system_id)`.
5. **IS-IS topology node** is keyed by `(level, system_id)`. The `hostname` is what the LSDB advertises.
6. **IS-IS topology link** is keyed by `(level, a.system_id, b.system_id)` where `a.system_id < b.system_id`.

```
interface           LLDP neighbour        link              IS-IS adjacency       topology
(device,            (device,              (a.chassis_id,    (device,              (level,
 interface)          local_interface,      b.chassis_id)     interface,            system_id)
     |               neighbor_id)              |             level,
     |                    |                    |             system_id)
     +-----> local_interface -----> joins by chassis_id          |
                                                                  +-----> hostname from LSDB
```

A topology node's `hostname` is the same as an adjacency's `neighbor_hostname`,
looked up by `system_id` from the LSDB.

**Device to topology node.** The device object carries no system-id and
interfaces carry no IP addresses, so a device's own node is found through its
adjacencies. For an adjacency `(device X, interface I, level L, system_id Y,
neighbor_ipv4 N)`, the level-L link with an end `Y` whose `addresses` holds `N`
has X's node at its other end, and I is X's interface on that link. Try each
of X's adjacencies until one matches: parallel links between two nodes are one
topology link that keeps one address per end, so the address test fails for
all but at most one of them (21 of 22 adjacencies matched in a September 2026
capture from the reference backbone). Once X's system-id is known, every
adjacency from X to Y maps to the link `(L, min(X, Y), max(X, Y))`; its
`adj_sids` list the SIDs of all the parallel links without saying which
interface each belongs to.

Comparing the device's `facts.hostname` (from the `system` domain) with the
nodes' `hostname` is a quick first try, not a key: either can be null, and one
may be an FQDN where the other is not. The same goes for the configured device
`name` and the LLDP `system_name`.

## Data model

### Entities and keys

| Entity | Key | Notes |
|--------|-----|-------|
| Interface | `(device, interface)` | interface names are device-reported, percent-encode slashes |
| LLDP neighbour | `(device, local_interface, neighbor_id)` | `neighbor_id` = `chassis_id|port_id` |
| Link | derived | joins neighbours by chassis ID |
| Optic | `(device, interface)` | interface resolved from component name |
| IS-IS adjacency | `(device, interface, level, system_id)` | |
| IS-IS node | `(level, system_id)` | merged across LSP fragments |
| IS-IS link | `(level, a.system_id, b.system_id)` | `a.system_id < b.system_id` |

### Units

| Field | Unit | Notes |
|-------|------|-------|
| `rx_bps`, `tx_bps`, `capacity_bps` | bits per second | |
| `rx_utilization`, `tx_utilization` | percent (0-100) | `null` when `capacity_bps` is unknown |
| `rx_power_dbm`, `tx_power_dbm` | dBm | -30.0 means no light |
| `laser_bias_ma` | mA | |
| `mtu` | bytes | EOS 4.34.0F reports 0 |
| `metric` (IS-IS) | unitless cost | |
| all timestamps | RFC 3339 | collector clock for `last_update`; device clock for `device_timestamp`. REST fields are UTC (`Z`); `/events` entries carry the collector's local offset (`+02:00`, say): parse the offset, do not assume `Z` |

**Prometheus exception.** `network_interface_rx_utilization_ratio` and
`tx_utilization_ratio` are 0-1, not percent.

### Null semantics

Null means unknown: no sample yet, telemetry stale, or unsupported by the
platform. Zero means the device reported zero.

Pointer fields in the JSON are `null` when not reported. Empty arrays (`[]`)
mean no entries. Empty strings are converted to `null` for optional text
fields (`description`, `remote_system_name`).

For the complete field reference, see [api.md](api.md#interface) and the
[enumerations](api.md#enumerations) section.

## Stability

The `/api/v1` contract: field names are stable, new fields may be added,
existing ones are not renamed or removed. See
[api.md](api.md#errors) for the error envelope and codes. No OpenAPI or JSON
Schema is published: [api.md](api.md) is the reference, so ignore fields you do
not know rather than reject them.

Error responses have the shape:

```json
{"error": {"code": "DEVICE_NOT_FOUND", "message": "device \"foo\" does not exist"}}
```

| HTTP | Code | Meaning |
|------|------|---------|
| 400 | `INVALID_REQUEST` | malformed `since`, `limit`, or other parameter |
| 401 | `UNAUTHORIZED` | bearer token missing or wrong |
| 404 | `DEVICE_NOT_FOUND` | device not in configuration |
| 404 | `INTERFACE_NOT_FOUND` | interface not on the device |
| 404 | `OPTIC_NOT_FOUND` | no transceiver in that port |
| 404 | `NOT_FOUND` | bad path, or `/events` disabled (`api.events_buffer: 0`) |
| 405 | `INVALID_REQUEST` | the API is read-only |

## Clients

### Python events poller (stdlib)

See [Initial load, then follow /events](#initial-load-then-follow-events) above.

### Python WebSocket consumer (websockets)

See [WebSocket with reconnect](#websocket-with-reconnect) above.

### Go REST and events poller (stdlib)

```go
package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

const api = "http://127.0.0.1:8080"

type EventsPage struct {
	Events []struct {
		Seq    uint64 `json:"seq"`
		Type   string `json:"type"`
		Device string `json:"device"`
		Change string `json:"change"`
	} `json:"events"`
	Oldest uint64 `json:"oldest"`
	Newest uint64 `json:"newest"`
	Gap    bool   `json:"gap"`
}

func fetchEvents(since uint64) (EventsPage, error) {
	resp, err := http.Get(fmt.Sprintf("%s/api/v1/events?since=%d&limit=100", api, since))
	if err != nil {
		return EventsPage{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK { // 401 without the token, 404 when events are disabled
		return EventsPage{}, fmt.Errorf("events: %s", resp.Status)
	}
	var page EventsPage
	err = json.NewDecoder(resp.Body).Decode(&page)
	return page, err
}

func main() {
	var cursor uint64
	if page, err := fetchEvents(0); err == nil {
		cursor = page.Newest // then snapshot from REST, as in the Python recipe
	}
	for {
		page, err := fetchEvents(cursor)
		if err != nil {
			fmt.Println("error:", err)
			time.Sleep(5 * time.Second)
			continue
		}
		if page.Gap {
			fmt.Println("gap: re-snapshot from REST")
			cursor = page.Newest
			continue
		}
		for _, ev := range page.Events {
			fmt.Printf("seq=%d type=%s change=%s\n", ev.Seq, ev.Type, ev.Change)
			cursor = ev.Seq
		}
		if len(page.Events) < 100 {
			time.Sleep(5 * time.Second)
		}
	}
}
```

Go's standard library has no WebSocket client. For the stream, use
`github.com/coder/websocket`, the library NetStateX itself serves it with; the
subscribe message and the resync rule are the same as in the Python recipe.

## CLI JSON for scripts

`snapshot -o json` prints exactly what REST serves: `interface` the objects of
`/api/v1/devices/{device}/interfaces`, `lldp`, `optics` and `links` those of
`/api/v1/lldp`, `/api/v1/optics` and `/api/v1/links`, `isis` those of
`/api/v1/isis/adjacencies`, and `isis-nodes` / `isis-links` the `nodes` and
`links` arrays of `/api/v1/isis/topology`. The `isis` view does not wait for the
LSDB, so its `neighbor_hostname` is usually null; read
`/api/v1/isis/adjacencies` from a running `serve` for hostnames.
`test-target -o json` prints a
connectivity probe of its own: `connection`, `gnmi_version`, `models`,
`streams` (per domain: `ok`, entity and notification counts, or the error),
`clock_offset_seconds` (when the device timestamps its notifications) and an
overall `ok`. `-filter` works with `-o json`; its
syntax is in [development.md](development.md#the-live-table).

```bash
# Interface snapshot
netstatex snapshot -o json edge-1 interface > interfaces.json

# LLDP neighbours
netstatex snapshot -o json edge-1 lldp > lldp.json

# IS-IS adjacencies
netstatex snapshot -o json edge-1 isis > isis.json

# IS-IS topology nodes
netstatex snapshot -o json -wait 90s edge-1 isis-nodes > nodes.json

# Device connectivity check
netstatex test-target -o json edge-1 > probe.json
```

**Exit codes:**

| Code | Meaning |
|------|---------|
| 0 | success |
| 1 | partial sync (some domains not live within `-wait`) or probe failure |
| 2 | usage error |

Logs go to stderr; JSON goes to stdout. The `-wait` flag defaults to 30 s; for
LSDB sync, use 90 s or more. `snapshot` waits for sync plus two sample intervals,
so on Junos (2 s floor) and IOS XR (45 s counter cache) some rates can still be
`INITIALIZING` in the output: treat a null rate as unknown, not zero. A
`rate_state` of `UNSUPPORTED` (every physical port of a `juniper-junos-acx` device)
means the rate will never arrive: the platform exports no counters for that
port. Do not wait for it or alert on it.

## Testing your integration

`cmd/gnmifake` is the only fake target shipped. It serves interface counters
(eight per interface) at a configurable interval:
- `-listen`: gNMI address (default `127.0.0.1:16060`)
- `-interfaces`: interfaces per subscription (default 100)
- `-interval`: sample interval (default 1 s)

It does not emulate:
- `oper_state`, `admin_state`, or any metadata leaves
- LLDP neighbours
- optics
- IS-IS adjacencies or LSDB

Use it for testing rate derivation, event polling, and WebSocket integration.
`test-target` against it connects but reports `OpenConfig interfaces: not
advertised` and 0 interfaces: the fake answers streaming subscriptions only.
For LLDP, optics, or IS-IS, you need a real device or a more complete gNMI
simulator.

The internal `gnmitest` package (`internal/gnmi/gnmitest`) provides a
scriptable in-process gNMI target for unit tests. It is not importable outside
the repo.
