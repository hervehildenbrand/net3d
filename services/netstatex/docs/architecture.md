# Architecture

NetStateX converts vendor telemetry into normalized network state. Everything
vendor-specific stops before the state layer; everything above it is one model.

```
        Arista EOS        Juniper Junos        Cisco IOS XR
             \                 |                   /
              \________  gNMI / OpenConfig  ______/
                                |
                                v
                    +-----------------------+
                    |  gnmi.Session         |  dial, TLS, credentials,
                    |  (one per device;     |  Capabilities, 1 Subscribe RPC
                    |   1 RPC per enabled   |  per enabled domain, reconnect
                    |   domain)             |  with backoff, rawFrame hook
                    +-----------+-----------+
                                |
                  raw bytes (interface fast path) or
                  SubscribeResponse (typed / JSON_IETF)
                                |
                                v
                    +-----------------------+
                    |  semantic             |  DecodeCounterWireInto fast path
                    |  FieldSpec & root /   |  or NormalizeInto via registered
                    |  origin classifiers   |  classifiers -> slim Observation
                    +-----------+-----------+
                                |
                                v
                    +-----------------------+
                    |  state.Store          |  lazy per-domain DomainStore,
                    |  (per-device locks;   |  compact counterTable / rate,
                    |   retainedTable[K,V]) |  telemetry health, change events
                    +-----------+-----------+
                                |
             +------------------+------------------+
             v                  v                  v
          REST              WebSocket          Prometheus
       (reads state)     (spare-map hub)    (domainCollector)
```

## Boundaries

**Below `semantic`** lives everything protocol: gRPC, protobuf, paths, encodings.
**Above it** nothing knows what a YANG path looks like. A new southbound protocol
would produce `Observation` values and the rest of the system would not change.

**Platform adapters stay small.** Each adapter in `internal/platform` declares a
per-domain `domainSpec` stream table (`SupportsDomain`, `DefaultDomains`,
`Streams`), port-speed parsing, and hardware-validated lifecycle flags
(`LLDPAging`, `PerInterfaceStaleness`, `NoPortCounters`, `CounterMaxGap`,
`TransceiverPort`, `PseudoInterface`). It never gets its own collection stack.
The generic `openconfig` adapter is the default; a vendor adapter exists only
where hardware testing showed a difference.

**Raw and derived state are separate.** The store keeps the cumulative counters it
received and the rates it computed. That makes rates recomputable, testable, and
debuggable, and it lets Prometheus export both the counter and the rate.

## Modular Registries and Memory Design

NetStateX models eighteen canonical telemetry domains (`semantic.AllDomains()`):
`interface`, `lldp`, `optics`, `isis`, `lsdb`, `bgp`, `system`, `hardware`,
`bfd`, `ospf`, `alarms`, `resources`, `ntp`, `qos`, `pipeline`, `forwarding`,
`evpn`, and `vxlan`. Adding, disabling, or
removing a domain touches declarative tables rather than central `switch`
fan-outs:

- **Semantic registry (`internal/semantic`):** `FieldSpec` (`spec.go`) is the
  single source of truth for every canonical `Field`'s owning domain, value
  kind, nil-value policy, unit scaling (`Divisor`), and delete rewrite
  (`DeleteTarget`). Path classifiers register by YANG root via
  `RegisterClassifier`, and vendor models requiring cross-update state (such
  as IOS-XR native keyed/keyless sequences and NTP/optics adapters) register via
  `RegisterNotificationNormalizer`. `Observation` keeps hot paths compact by
  moving non-core identity qualifiers into an optional `Extra *Scope` pointer
  (`nil` on `interface`, `lldp`, `hardware`, `system`, `bfd`, `alarms`, and
  `ntp` paths; `Observation.Scope()` defaults `Channel` to `-1`).
- **Wire prefiltering and counter fast path (`internal/gnmi`, `internal/semantic`,
  `internal/engine`):** On the `interface` stream, `gnmi.Session` passes raw
  wire frames (`rawFrame`) to `RawHandler.OnRawResponse`, where
  `semantic.DecodeCounterWireInto` decodes the 17 common typed interface
  counters (`state/counters/*` and `ethernet/state/counters/{in,out}-mac-pause-frames`)
  directly into pooled `Observation` slices without `proto.Unmarshal`. Any
  delete, JSON value, or unexpected wire form falls back strictly to
  `semantic.DropUnmodelled` + `proto.Unmarshal` + `semantic.NormalizeInto`.
  All non-interface streams set `gnmi.Stream.SkipPrefilter = true` to bypass
  wire scanning and raw fast-path hooks completely. Both the codec scratch pool
  (`maxPooledScratchCap = 64 KiB`) and the engine's `obsPool`
  (`maxPooledObsCap = 256`) drop oversized buffers after bursts so high-water
  allocations are never pinned in `sync.Pool`.
- **Lazy per-domain state (`internal/state`):** `DomainStore` (`domain.go`)
  encapsulates `Apply`, `Reconcile`, and `Tick` per domain. `AddDevice` invokes
  `domainFactory` only for domains enabled on that device; disabled domains
  remain `nil` with zero map allocations and nil-safe reads across all `Store`
  accessors. Keyed protocol and alert tables with hidden-until-state and
  removed/cleared-retention lifecycles (`isis`, `bfd`, `ospf`, `alarms`) share
  the generic `retainedTable[K, V]` (`retained.go`). Interface rate tracking
  uses a lazily allocated `counterTable` (`[17]counterSlot` plus a `uint32`
  `active` bitmask in `counters.go`), allocated on the first counter leaf and
  cleared back to `nil` when no counters remain active, so counterless
  interfaces pay only one pointer. Feature-heavy joins (`opticsOf` port
  resolution on Junos/IOS-XR and `Store.Links` LLDP reverse matching) build
  one-shot local per-read reverse indices with zero persistent invalidation
  state.
- **API fan-out and scraping (`internal/api`, `internal/cli`):** When both REST
  event journaling and WebSocket are disabled, `serve` wires a `nil` sink so
  `Store.Apply` skips event snapshot construction. The WebSocket hub (`ws.go`)
  tracks subscribed domains in `subscription.domains`, snapshots via the
  `snapshotDomain` table, projects interface fields via precomputed
  `[]ifaceProjection`, and detaches each client's latest-wins `pending` map in
  O(1) under `c.mu` by swapping in a `spare` map, then encodes and clears the
  detached map outside `c.mu` (dropping burst maps above
  `maxSparePending = 4096`). The Prometheus collector (`prom.go`) drives both
  `Describe` and `Collect` from one `[]domainCollector` table.

## Concurrency

One goroutine per device and enabled semantic domain receives responses and runs
normalization, rate computation, and the state update synchronously. Each
enabled domain gets its own gNMI `Subscribe` RPC on the device's shared gRPC
connection, so a platform rejecting or stalling an optional model cannot take
interface counters down. There is no internal queue: gRPC flow control is the
backpressure, and the bounded work per notification keeps it honest. Goroutines
are bounded by devices times enabled domains (typically 6–10 per device by default,
and up to 18 when opt-in domains such as `bgp`, `lsdb`, `ospf`, `alarms`, `qos`,
`pipeline`, `forwarding`, `evpn`, or `vxlan` are
enabled via `domains:` overrides), plus one keep-awake `Get` goroutine per device
with `nudge` enabled, two per WebSocket client, and one staleness/redial ticker.

`serve` staggers the sampled streams across devices (`engine.WithSampleSpread`):
device *i* of *n* waits *i/n* of 30 s, or of the stream's own interval when that
is shorter, before its first `Subscribe`. Interface and `ON_CHANGE` streams follow
the much shorter `telemetry.startup_stagger` (see
[configuration.md](configuration.md#devices)). Reconnects are not delayed: their
backoff is already jittered. `snapshot`
and `subscribe` do not stagger.

The store's mutex guards only the map of devices, and is released before any
device is touched. Each device has its own lock, plus a publish lock held while
that device's events go out, so streams from different devices never contend;
the domains of one device serialise on its lock. Lock order: store, then device
(in name order when several are needed), then the device's publish lock. On
each ticker sweep, `Engine.redialSilent` checks `Store.DomainConnected` and uses
an atomic compare-and-swap on the device's last-heard timestamp so silent-stream
detection allocates nothing while preserving reconnect ordering.

A slow API consumer can never slow collection. The WebSocket hub keeps one
latest-wins pending message per entity per client, swaps the pending map in O(1)
under the client lock and encodes outside it, so publishing is O(clients) and
never blocks, and a stalled reader is disconnected rather than tolerated.

## Time

Two clocks, two jobs:

- **Device time** is used only as a delta between two samples of the same counter.
  A device whose clock is wrong still produces correct rates.
- **Collector time** drives staleness, `last_update` and LLDP `first_seen`/`last_seen`.

Without NTP, even two identical switches can run tens of minutes behind and drift
apart from each other. That is why comparing a device timestamp to wall time is
never done.

Rates are refused rather than guessed. A first sample only establishes a baseline;
a counter that decreased is a reset; a gap longer than `stale_after` re-baselines;
a timestamp that moved backwards while the value changed re-baselines. A counter
reset or a reconnection can therefore never produce a traffic spike.

Some platforms stamp each leaf with its last change time, so an idle counter
arrives every second with a frozen timestamp. That is zero traffic, not an invalid
sample, and it is treated as such. Such a repeat also shows the baseline is the
counter's last change rather than its last sighting, so when the counter next
changes, even more than `stale_after` later, the rate spans the time since that
change instead of re-baselining: a sporadic error or a quiet port still gets a
rate. Only a same-timestamp repeat counts: one stamped earlier is a clock step.
A real gap or a reconnection cannot ride on this. The store also measures each
counter's own arrival gap in collector time (never against device time) and
re-baselines a counter that was not received for longer than `stale_after`, even
while other counters keep the interface live; a dropped stream drops every
baseline.
Cached-counter devices (IOS XR) fold their repeats instead and keep the gap rule.

## Telemetry health

Operational state and telemetry state are different things. A gNMI stream dropping
does not make interfaces go DOWN; it makes their telemetry STALE while their last
known operational state stands.

Each device has one health state per enabled semantic domain, and a device lists
only the domains it actually streams. Only `interface` goes stale by arrival
timer (`stale_after` and optional `PerInterfaceStaleness`). All other enabled
domains, including `ON_CHANGE` streams (`lldp`, `isis`, `lsdb`, `bfd`, `ospf`, `evpn`,
`vxlan`, and `alarms` on vendor adapters) as well as low-rate `SAMPLE` streams (`optics`,
`bgp`, `system`, `hardware`, `resources`, `ntp`, `qos`, `pipeline`,
`forwarding`, and `alarms` on `openconfig`),
go `STALE` only when their own stream drops, because an `ON_CHANGE` stream
can be legitimately silent for hours and a device with no neighbors,
adjacencies, sessions, or active alarms sends nothing at all. When a rate-bearing
domain (`interface`, `qos`, or `pipeline`) goes stale every rate baseline for
that domain is dropped,
so the first sample after recovery starts a fresh baseline.

After a reconnection, each enabled `DomainStore.Reconcile` runs on `sync_response`:
entities not re-announced by the time `sync_response` arrives are removed.
Without that step, anything that disappeared during an outage would linger
forever under `ON_CHANGE`.

## LLDP identity

A neighbour is identified by local interface, chassis ID and port ID: protocol-level
identifiers that survive restarts. The OpenConfig neighbour list key is a
device-generated index that can be reassigned, so it is kept only to resolve
deletes and retired aliases are evicted whenever an existing neighbour is
re-keyed or removed. System names are optional and not unique, so they are never
identity.

A neighbour becomes visible once both chassis ID and port ID are known, which matters
because devices deliver leaves in separate notifications. Incomplete pending entries
that never receive both identity leaves expire on tick (`lldpPendingTTL`, at least
one minute). Other optional fields (`system_name`, `chassis_id_type`,
`port_id_type`, descriptions) may arrive in subsequent notifications and are
attached to the neighbour once it becomes visible. Removed neighbours are retained
briefly so consumers can observe the transition before they are purged.
