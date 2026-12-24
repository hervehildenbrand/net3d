# Development

## Requirements

Go 1.26 or newer, and golangci-lint v2.15.0 or newer (`brew install golangci-lint`) for
`make lint`; older releases cannot type-check go1.27.4.
`go` switches to the exact release in the `toolchain` line of `go.mod`; CI and the
Dockerfile builder use that same release (a test keeps the Dockerfile in step).
Docker only for the container image. No hardware is needed: the test suite runs
entirely against an in-memory gNMI target.

## Everyday commands

```
make check    # gofmt + go vet + golangci-lint + go test -race
make lint     # golangci-lint on its own
make cover    # coverage, fails below 80%
make build    # ./netstatex with version information
make vuln     # govulncheck under the pinned toolchain (needs network)
go test -race ./internal/state/ -run TestLLDP -v
```

`.golangci.yml` keeps the linter's defaults and adds one exclusion: `fmt.Fprint*`,
because a CLI cannot report that it failed to write to its own stdout. Every other
deliberately discarded error is written `_ = f()` at the call site, so that it reads
as a decision rather than an oversight. The config also lifts the default caps on
repeated findings, which would otherwise let a clean run mean "no more than three
of these" rather than "none".

## Package layout

| Package | Responsibility |
|---------|----------------|
| `internal/config` | YAML schema, defaults, `telemetry.domains` / `devices[].domains` resolution & validation, secret resolution |
| `internal/gnmi` | dial, TLS, credentials, Capabilities, Subscribe streams (`rawFrame` / `SkipPrefilter`), bounded `scratch` pool, reconnection, value decoding |
| `internal/gnmi/gnmitest` | scriptable in-memory gNMI target for tests |
| `internal/semantic` | canonical `Domain` / `Field` registry, `FieldSpec`, YANG root/origin classifiers, fast-path counter wire decoder, normalization into slim `Observation` |
| `internal/platform` | per-vendor adapters: per-domain `domainSpec` stream tables, speed parsing, lifecycle flags |
| `internal/rate` | counter-to-rate semantics (baselines, resets, gaps, clock anomalies) |
| `internal/state` | lazy per-domain `DomainStore` registry, `retainedTable[K, V]`, compact `counterTable`, telemetry health, joins (`Links`, `Topology`), change events |
| `internal/engine` | composition root: sessions, `DeviceStreams`, bounded `obsPool`, staleness/redial ticker, hot-reload, counters |
| `internal/api` | REST, spare-map WebSocket hub (`snapshotDomain`), descriptor-table Prometheus collector (`domainCollector`), event journal, wire DTOs |
| `internal/cli` | subcommands (`serve`, `check-config`, `capabilities`, descriptor-driven `test-target`, `subscribe`, `snapshot`) |

Dependencies point one way: `api` and `cli` depend on `engine` and `state`, which
depend on `semantic`, `rate` and `gnmi`. Nothing below `semantic` knows about
OpenConfig paths, and nothing above it knows about gNMI.

## Adding or Removing a gNMI Component

Each telemetry component maps to one canonical `semantic.Domain` and one gNMI
`Subscribe` RPC per enabled device. Declarative registries keep all touchpoints
explicit and avoid central `switch` fan-out. Use `internal/semantic/ospf.go` and
`internal/state/ospf.go` as a minimal reference implementation.

### Adding a component (5-step checklist)

1. **`internal/semantic/<dom>.go` + `FieldSpec`** (`fields.go`, `spec.go`, `registry.go`)
   - Add `Domain<Dom> Domain = "<dom>"` and append it to `allDomains` in
     `internal/semantic/fields.go` (`AllDomains()` and `ValidDomain()` feed
     config validation, canonical stream order, and state dispatch automatically).
   - Add canonical `Field` constants in `fields.go` (and any non-core identity
     keys to `Scope` only if `(Device, Interface, NeighborKey)` are insufficient).
   - Declare each field's `FieldSpec{Domain, Kind, AllowEmptyNil, Divisor, DeleteTarget}`
     in `internal/semantic/spec.go` (`Divisor` optionally scales floating-point
     values at normalization, e.g., converting NTP milliseconds or nanoseconds
     to seconds).
   - Implement `internal/semantic/<dom>.go` with a `ClassifierFunc` registered
     in `init()` via `RegisterClassifier("<yang-root>", fn)` — or
     `RegisterNotificationNormalizer(origin, root, fn)` if the vendor model
     needs cross-update state within a notification.
   - Add public metric names to `Metrics` in `internal/semantic/registry.go` if
     consumers should subscribe to them over WebSocket or discover them at
     `/api/v1/metrics`.
   - Add unit and capture tests in `internal/semantic/<dom>_test.go`.

2. **`internal/platform/platform.go` stream spec**
   - Add a stream builder returning
     `gnmi.Stream{Name: string(semantic.Domain<Dom>), Subscriptions: ...}`
     (honoring the `every time.Duration` override on `SAMPLE` streams and
     applying `clampJunos` on Junos adapters where relevant).
   - Register `{defaultOn: true|false, build: ...}` in each supporting
     adapter's `domainSpec` map (`genericStreams`, `eosStreams`, `iosxrStreams`,
     `junosStreams`, `junosEvoStreams`, `junosACXStreams`).
     `SupportsDomain`, `DefaultDomains`, `Streams`, and `internal/config` domain
     validation pick up the new entries automatically.

3. **`internal/state/<dom>.go` `DomainStore` / `retainedTable`** (`domain.go`, `types.go`)
   - Define the domain's public state snapshot struct(s), `EventKind`, and
     `Event` payload field (if emitted to WebSocket/journal) in
     `internal/state/types.go`.
   - Implement `DomainStore` (`Apply`, `Reconcile`, `Tick`) in
     `internal/state/<dom>.go`. For keyed protocol entities that stay hidden
     until a state leaf arrives, transition to `REMOVED` on delete/reconcile,
     and purge after retention, reuse the generic `retainedTable[K, V]` in
     `internal/state/retained.go`.
   - Register the store constructor in `domainFactory` in
     `internal/state/domain.go`. Devices with the domain disabled keep
     `dev.stores[dom] == nil` and allocate zero maps.
   - Expose nil-safe read methods on `Store` (returning an empty slice when
     `domainStoreOf` returns `nil`) and add unit + race tests in
     `internal/state/<dom>_test.go`.

4. **`internal/api` DTO / REST / WS / Prom entry** (`dto.go`, `rest.go`, `ws.go`, `prom.go`, `events.go`)
   - Add wire DTO struct(s) and conversion helpers in `internal/api/dto.go`.
   - Register read-only `GET` endpoints in `NewREST` (`internal/api/rest.go`).
   - If streamed over WebSocket: wire the new `EventKind` and domain into
     `eventDomain`, `snapshotDomain`, `entityKey`, `eventMapCap`, and
     `encodeEvent` in `internal/api/ws.go` (and `internal/api/events.go` if
     state transitions belong in `/api/v1/events`).
   - If exported to Prometheus: add `new<Dom>Collector(store)` returning a
     `domainCollector` and append it to `Collector.domains` in `NewCollector`
     (`internal/api/prom.go`) so `Describe` and `Collect` stay in lockstep.

5. **`internal/cli/diag.go` probe spec**
   - Append one `probeSpec{domain, label, noun, ocModel, countEntity}` entry to
     `probeSpecs` in `internal/cli/diag.go` (all 13 canonical domains, including
     `alarms`, `resources`, and `ntp`, have entries there). `test-target`
     discovers enabled streams via `Engine.DeviceStreams` and automatically
     renders Capabilities model status, entity counts, and JSON output for the
     new domain.
   - Optionally add a live/snapshot table view in `internal/cli/live.go` if
     operators should inspect it from the terminal.

### Removing or disabling a component

- **Operational disable (no code change):** set `enabled: false` under
  `telemetry.domains.<dom>` (fleet-wide) or `devices[].domains.<dom>`
  (per-device) and reload with `SIGHUP`. The engine stops that Subscribe RPC and
  leaves the device's `DomainStore` unallocated (`nil`).
- **Permanent code removal:** delete the five touchpoints in reverse order
  (`cli/diag.go` `probeSpecs` → `api` DTO/REST/WS/Prom entries → `state/<dom>.go`
  and `domainFactory` → `platform/platform.go` `domainSpec` entries →
  `semantic/<dom>.go`, `FieldSpec`, `Metrics`, and `allDomains`), then verify
  with `make check && make cover && make build`.

## Testing

The fake target replays scripted `SubscribeResponse` sequences over an in-memory
connection:

```go
srv := gnmitest.New(t)
srv.OnSubscribe = func(ctx context.Context, req *gnmi.SubscribeRequest, send gnmitest.Sender) error {
    send(gnmitest.Update(ts, gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters", "in-octets"), gnmitest.Uint(1000)))
    send(gnmitest.Sync())
    return status.Error(codes.Unavailable, "drop")   // exercise reconnection
}
```

Normalization tests read sanitized captures from real hardware in
`testdata/eos-4.34.0F/`. To add captures:

```
gnmic -a <device>:6030 -u <user> --insecure -e json_ietf --format protojson \
  subscribe --path '/interfaces/interface/state/counters' \
  --mode stream --stream-mode sample --sample-interval 1s > capture.protojson
```

IS-IS and LSDB captures:

```
gnmic -a <device>:32767 -u <user> --insecure -e proto --format protojson \
  subscribe --path '/network-instances/network-instance/protocols/protocol/isis' \
  --mode stream --stream-mode on_change > isis.protojson
```

Sanitize hostnames, MAC addresses and management addresses before committing.
IS-IS/SR captures additionally carry system-ids and area addresses: map each to a
placeholder one to one, and grep for the originals before `git add`. Junos also
puts the host name in `registeredExt.msg`, Base64-encoded, on every message.

## Scale

The size target is 100 devices by 100 interfaces at one-second sampling in
under one core and under 500 MB. It is measured two ways, because the obvious way
gives a misleading memory figure.

### Out of process — the number that counts

`scripts/scale-rss.sh` builds `cmd/gnmifake`, a load-generating gNMI target that
serves one notification per interface per second with eight counter leaves each
(the shape EOS produces), and runs `netstatex serve` against it as an ordinary
process with each of the hundred devices on its own fake port (the configuration
rejects two devices on one address and port). NetStateX is then
measured from outside with `ps`, so the figures contain nothing but NetStateX.

```
DEVICES=100 INTERFACES=100 WINDOW=60 scripts/scale-rss.sh
```

Measured on an Apple M-series laptop, EOS adapter, 60 s window:

| | Observed | Target |
|---|---|---|
| Peak RSS (`ps`) | **92 MiB** | under 500 MB |
| RSS at end (process's own `process_resident_memory_bytes`) | 92 MiB | — |
| CPU | 22.2 s over 60 s = **0.37 cores** | under one core |
| Throughput | 620,200 updates, 0 decode errors | keep up |
| Coverage | 10,000 of 10,000 interfaces with a live rx rate | — |

Both targets hold with room to spare. The external and self-reported RSS agree, so
neither measurement is hiding anything from the other.

### In process — correctness, and a lesson about measuring

`TestScale` drives the same load through the in-memory fake, one `gnmitest` server
per device. It is gated behind `NETSTATEX_SCALE=1` to stay out of `make test` and
CI, and must run without `-race`.

```
NETSTATEX_SCALE=1 go test -run TestScale ./internal/engine -v -timeout 5m
```

It asserts correctness only — every interface materialized with a rate, zero decode
errors, zero unmapped — and logs CPU and memory without asserting them. Its memory
figure is **not** NetStateX's: peak RSS read 624 MiB, and a heap profile
(`-memprofile`, then `go tool pprof -inuse_space -top`) put 202 MiB of the live heap
in `bufconn.newPipe`, the hundred in-memory listeners of the harness itself, with
the rest of the peak being GC headroom over the generator's and the engine's
combined allocation churn. That is the gap between 624 MiB and the 92 MiB above,
and it is why the out-of-process run exists. Use the in-process test to check the
engine still keeps up after a change; use the script when the number has to mean
something.

## Working against real hardware

```
read -s -p 'gNMI password: ' NETSTATEX_LAB_ARISTA_PASSWORD; echo; export NETSTATEX_LAB_ARISTA_PASSWORD
./netstatex test-target -config examples/netstatex.yaml lab-arista
./netstatex subscribe -config examples/netstatex.yaml lab-arista interface
./netstatex subscribe -config examples/netstatex.yaml -sort rx all
./netstatex serve -config examples/netstatex.yaml
```

`test-target` is the fastest way to tell whether a new platform will work: it
reports the connection, the gNMI version, which OpenConfig models are advertised,
whether each domain stream enabled for the device (via `Engine.DeviceStreams` and
`probeSpecs`) returns entities, and the device clock offset.

## The live table

`subscribe [flags] <device>[,<device>...]|all [interface|lldp|optics|links|isis|isis-nodes|isis-links|ospf|bfd]`.
Flags come before the device list, because Go stops parsing them at the first
positional argument. A repeated name is collapsed, so one router never gets two
sessions.

`-sort` names a column by its header, lower-cased and without spaces: `device`,
`interface`, `description`, `neighbor`, `type`, `mtu`, `flaps`, `state`,
`telemetry`, `rx`, `tx`, `rx%`, `tx%`, `rates`, `lastupdate`; for `lldp`,
`device`, `local`, `neighbor`, `remoteport`, `chassisid`, `state`, `telemetry`,
`lastseen`; for `optics`, `device`, `interface`, `form`, `vendor`, `part`,
`rxdbm`, `txdbm`, `los`, `telemetry`, `lastupdate`; for `links`, `device`,
`interface`, `remotedevice`, `remoteinterface`, `remotesystem`, `state`,
`confirmed`, `lastseen`; for `isis`, `device`, `interface`, `level`,
`neighbor`, `neighboripv4`, `state`, `telemetry`, `upsince`, `lastupdate`; for
`isis-nodes`, `hostname`, `systemid`, `routerid`, `nodesid`, `label`, `srgb`,
`algorithms`, `sources`; for `isis-links`, `a`, `b`, `ametric`, `bmetric`,
`aadj-sids`, `badj-sids`, `two-way`; for `ospf`, `device`, `vrf`, `interface`, `area`,
`neighbor`, `state`, `changes`, `telemetry`, `lastupdate`; for `bfd`, `device`,
`interface`, `disc`, `state`, `localdiag`, `flaps`, `lastfailure`, `protocols`,
`telemetry`. Unknown values sort last whichever way
the column runs. Omitted, `-sort` defaults to the table's first column
(`device` for most tables, `hostname` for `isis-nodes`, `a` for `isis-links`).
Sorting is ascending, so `-sort rx` puts the quietest port first; in the live
table `r` reverses it, and `snapshot` has no reverse.

`-filter` takes comma-separated `<column><op><value>` conditions, over the same
column names, and keeps the rows that match all of them. The operators fall into
two families. `=`, `!=` and `~` compare what the table shows, case-insensitively,
so `state=up` finds `UP`, `interface~eth` matches a substring, and `rx=-` finds
the ports that have reported nothing yet. `>`, `>=`, `<` and `<=` read what the
device reported, and are allowed only on numeric columns: `rx`, `tx`, `rx%`, `tx%`,
`mtu` and `flaps` for interfaces; `rxdbm` and `txdbm` for optics; `level` for isis;
`ametric` and `bmetric` for isis-links; `changes` for ospf; `flaps` for bfd. Every other column, the timestamps included,
holds no number to compare, and the question behind `lastupdate>5s` is really
`telemetry=stale`.
The `k`, `M` and `G` suffixes multiply on every numeric column, so `mtu>9k` means
9000; for `rx` and `tx` a bare number is bits per second, and for `mtu` and `flaps`
it is a plain count. Percentages are 0 to 100 and may carry a trailing sign. A value
may not contain a comma.

Repeat `-filter` for alternatives: `-filter 'state!=up' -filter 'rx%>=90'` keeps
what is down or nearly full. Commas are *and*, repetition is *or*.

A row whose value is unknown never matches a comparison, so `rx>0` hides the
ports that have not reported a rate, while sorting on the same column keeps them
at the bottom. That is deliberate: an unknown rate is not zero. Use `rx=-` to see
them.

```
netstatex subscribe -filter 'state!=up' all              # only what is not up
netstatex subscribe -filter 'device~xr02,rx%>=70' all   # one site, busy ports
netstatex subscribe -filter 'flaps>0' all                 # ports that have flapped
netstatex subscribe -filter 'rx>100M' -sort rx all        # the top talkers
```

The interface table opens on the ports that are UP: every other state, the
unknown `-` of a port that has not reported one included, is hidden until `d`
shows it. `-down` starts with them shown, which is how a pipe, with no keyboard,
gets the whole table. The hide is the `state=up` condition compiled by the same
parser, and it applies to the interface table only. It narrows `-filter` rather
than yielding to it, so `-filter 'device~xr02'` still opens on that site's UP
ports. A `-filter` that constrains `state` is the exception: like `-down`, it
starts with every state shown, so `-filter 'state!=up'` lists what is not up on
its own.

On a terminal, `s` and `S` move the sort column, `r` reverses it and `q` quits;
`f` suspends the filter and restores it, so the whole table is one keystroke away
without losing the expression, `p` keeps only the rows the colours flag: a
link down, a neighbour gone, telemetry stale, rates still warming up, or a port
past 70 percent, and `d` shows the ports that are not UP. They all compose, so a
device filter with `p` gives one site's problems, and neither `f` nor `p` brings
back a hidden port. While any of them is on, the footer says how much of the
table is showing.
The terminal goes into raw mode, so Ctrl-C arrives as a keystroke and quits the
same way. Colour marks the exceptions only, and is off when `NO_COLOR` is set. Rows that
do not fit are withheld with a count, and cells are truncated at the right edge,
so the header and the footer never scroll away.

None of that reaches a pipe or a file: redirected output is the same plain,
unclipped table it has always been. A pipe is filtered, since that is what was asked
for, but it says nothing about what it hid.

## Scripting

`snapshot` is `subscribe` for scripts: it waits until the domains the
requested output depends on are live for every selected device (an interface
snapshot needs lldp too, for its NEIGHBOR cell; lldp, links and optics need
only themselves) and rates have had two intervals to form (bounded by
`-wait`, 30 s by default), prints once, and exits. It takes the same domains
(`interface` (default), `lldp`, `optics`, `links`, `isis`, `isis-nodes`, `isis-links`, `ospf`, `bfd`)
and, unlike the live table, hides no port: filter with `-filter`. `-o json` prints the REST `Interface`, `Neighbor`,
`Optic`, `Link`, IS-IS adjacency, OSPFv2 adjacency or BFD session objects, exactly the wire form `/api/v1/devices/{device}/interfaces`,
`/api/v1/lldp`, `/api/v1/optics`, `/api/v1/links`, `/api/v1/isis/adjacencies`, `/api/v1/ospf/adjacencies` and `/api/v1/bfd/sessions` serve
respectively, or for `isis-nodes` and `isis-links` the `nodes` and `links` arrays of
`/api/v1/isis/topology`,
filtered by the same `-filter` flags and in device-then-name order;
`-sort` applies to the table only. A device missing one of the domains its
output needs makes the exit code 1, naming the device and the domain on
stderr; the partial answer is still printed.

A longer `-wait` does not help a slow platform, since the settle period starts
at sync rather than at the deadline, so a device with a slow counter refresh
(IOS XR's 45 s cycle) still shows `INITIALIZING` rates in a snapshot. Junos
samples counters no faster than every 2 s, so with a 1 s interface interval
the settle covers only one Junos sample and some rates may still read
`INITIALIZING` too.

```
netstatex snapshot -o json all | jq '.[] | select(.oper_state != "UP") | {device, interface, oper_state}'
netstatex test-target -o json xr02 | jq .streams
```

## A note on clocks

Device timestamps are used only for the interval between two samples of the same
counter. Staleness and `last_update` use the collector's clock. A switch without
NTP can run tens of minutes behind, which is exactly why the distinction exists.
