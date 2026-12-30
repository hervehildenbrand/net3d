# Configuration

NetStateX reads one YAML file, `netstatex.yaml` by default:

```
netstatex serve -config /etc/netstatex/netstatex.yaml
netstatex check-config -config /etc/netstatex/netstatex.yaml
```

Unknown fields are rejected, so a typo fails at startup instead of being ignored.
A full example is in [examples/netstatex.yaml](../examples/netstatex.yaml).

## Schema

```yaml
server:
  listen: "127.0.0.1:8080"       # bind address of REST, WebSocket and /metrics
  tls:                           # optional: terminate TLS here instead of in a proxy
    cert_file: /etc/netstatex/api.pem
    key_file: /etc/netstatex/api-key.pem
  auth:                          # optional: require Authorization: Bearer <token>
    bearer_token_env: NETSTATEX_API_TOKEN   # or bearer_token_file; never a literal
  websocket_origins: []          # optional: extra browser origins (host patterns) allowed on /api/v1/stream
  debug_pprof: false             # optional: Go profiling under /debug/pprof/; loopback listen only

telemetry:
  interface_sample_interval: 1s  # counter sampling
  lldp_sample_interval: 30s      # LLDP sampling where ON_CHANGE is not used
  bgp_sample_interval: 30s       # BGP sampling when the bgp domain is enabled
  stale_after: 5s                # no telemetry for this interface for this long -> STALE
  late_after: 60s                # interface data arriving this late -> STALE; 0 = measure only
  lldp_removed_retention: 10m    # how long REMOVED neighbors stay visible
  encoding: json_ietf            # json_ietf | json | proto
  tcp_keepalive:                 # OS-level probes on the gNMI connections
    enabled: true
    idle: 60s                    # quiet time before the first probe
    interval: 15s                # time between probes
    count: 4                     # unanswered probes before the connection is dropped
  startup_stagger:               # spreads the first subscriptions of `serve`; 0 = off
    device_spread: 4s
    stream_step: 250ms
  domains:                       # optional fleet-wide per-domain toggles / sample intervals
    optics:
      enabled: true
      sample_interval: 60s
    bfd:
      enabled: false

logging:
  level: info                    # debug | info | warn | error
  format: text                   # text | json

api:
  rest: true
  websocket: true
  prometheus: true
  events_buffer: 1000            # state transitions kept for /api/v1/events; 0 disables

devices:
  - name: lab-arista             # identity used in the API; must be unique
    address: 192.0.2.10
    port: 6030                   # 1-65535; address:port must be unique across devices
    platform: arista-eos         # arista-eos | cisco-iosxr | juniper-junos | juniper-junos-acx | juniper-junos-evo | openconfig
    encoding: json_ietf          # optional per-device override
    nudge: 0                     # optional keep-awake gNMI Get interval (>= 100ms; 0 = off; for Junos 23.4 MX204 stalls)
    isis_lsdb: false             # legacy alias for domains.lsdb.enabled: true (juniper-junos / juniper-junos-evo only)
    bgp: false                   # legacy alias for domains.bgp.enabled: true
    domains:                     # optional per-device domain overrides (highest precedence)
      bgp:
        enabled: true
        sample_interval: 30s
    auth:
      username: netstatex
      password_env: NETSTATEX_LAB_ARISTA_PASSWORD
    tls:
      enabled: false
```

### Devices

`platform` selects the adapter. `openconfig` is the generic one and samples
everything; `arista-eos` uses ON_CHANGE for status, port speed and LLDP, which was
validated on EOS 4.34.0F. Use `openconfig` for any platform that has not been
validated yet, then add an adapter when real testing shows a difference.

`cisco-iosxr` was validated on IOS XR 25.2.2 (N540). It needs three settings that
differ from the Arista example, all of them measured rather than assumed
(see [platforms.md](platforms.md)):

```yaml
  - name: xr02
    address: 192.0.2.20
    port: 9339                 # gNMI has its own port, separate from the gRPC server port
    platform: cisco-iosxr
    encoding: proto            # required: under json_ietf XR returns opaque container blobs
    tls:
      enabled: true            # XR always uses TLS
      ca_file: xr02-cert.pem  # the router's self-signed certificate, pinned
      server_name: ems.cisco.com   # the certificate names the service, not the router
```

XR serves physical interface counters from a cache that refreshes roughly every
45 seconds, so its rates update at that cadence no matter how small
`interface_sample_interval` is. The adapter handles this; nothing needs tuning.
Sampling faster than the cache only adds traffic. The `cisco-iosxr` adapter also
drops the `Null0` pseudo interface, streams native `Cisco-IOS-XR-controller-optics-oper`
DOM/thresholds, rolls up split PSU/fan `SENSOR` components onto their parent
hardware entries, and subscribes to OSPFv2 adjacencies and BFD over `ON_CHANGE`.
On the router, assign the dedicated local user to IOS XR's built-in
`group read-only-tg` (strictly read-only; no custom taskgroup needed). If a
router's unsynced clock runs ahead of UTC when `grpc` is first enabled, its
freshly minted self-signed certificate's `notBefore` will be in the future until
UTC catches up.

`juniper-junos` was validated on Junos 23.4R2-S4.11 (MX204). Three facts matter
(see [platforms.md](platforms.md)):
the gNMI port is whatever the device configures, the account must exist locally or
map to a local template account through RADIUS or TACACS+, and the routing-engine
filter must accept the port.

```yaml
  - name: pe1
    address: 192.0.2.5
    port: 32767                # from `system services extension-service request-response grpc clear-text port`
    platform: juniper-junos
    encoding: proto            # required: Junos refuses json_ietf on Subscribe
    auth: { username: netstatex, password_file: /etc/netstatex/pe1.password }
    tls: { enabled: false }    # clear-text listener; restrict who can reach it on the device
```

Junos honours no sample interval below 2 s, so the adapter clamps
`interface_sample_interval` to 2 s on this platform; the rate tracker reads
2 s samples on a 1 s configuration correctly. A port that has never carried a
byte stays `INITIALIZING`: the forwarding engine sends a zero-valued counter once
and then only non-zero ones. Junos also exports its internal pseudo devices as
interfaces (`dsc`, `esi`, `fti0-7`, `lsi`, `pip0`, `vtep`, ...); both Junos
adapters name them and the engine drops them, so they never appear in a table,
the REST API, the WebSocket stream or the metrics.

`nudge` (per-device duration; `0` or omitted = off; values below `100ms` are
rejected; hot-reloadable via `SIGHUP`) sends one sequential authenticated gNMI
`Get` (`PROTO`, `/system/state/hostname`) per interval while at least one stream
is connected. It exists for MX204 routers on Junos 23.4 where low-RTT (≤ 1 ms)
gRPC delivery stalls into ~2.9 s quiet gaps and builds up lag;
`5s` is the measured rate that holds delay under 2 s at ~2–3 % RE CPU. Because
Junos runs AAA on every unary gNMI call, use an account that the first method of
`authentication-order` accepts on nudged devices, so the router does not log a
rejected login on every call.

`isis_lsdb: true` subscribes to the whole IS-IS link-state database and feeds
`/api/v1/isis/topology` (see [api.md](api.md#is-is-topology)); it rejects on any
platform but `juniper-junos` and `juniper-junos-evo` (EOS 4.34 exports an empty
OpenConfig LSDB). Configure two route-reflector-style sources — the LSDB is the
same database everywhere in the area, and a second source recovers most of the
leaves the first one drops as orphans. A disconnected source no longer
contributes to the topology while another source is `LIVE`. A source that
stays connected but silently stalls (its stream never disconnects, so it
stays `LIVE`) keeps serving its last LSDB as current until the stream is
subscribed again after 30 minutes of silence (`silence_resubscribe`, see
[Telemetry domains](#telemetry-domains)); until then its stale LSPs are
superseded only as the other source's sequence numbers keep advancing past
them, per LSP — an LSP purged while it was the only stalling source lingers,
and its node's `sources` then names only that stale source. A single
configured source has no second copy to fall back on at all.

`juniper-junos-evo` is the same adapter for Junos Evolved, validated on 24.4R2-S4.11
(PTX10001-36MR): it subscribes to the nine counter leaves instead of the counters
container, because under Evolved the container also carries per-queue statistics
that the collector discards (82 % of the stream on a 36-port box). Same port,
account, filter, encoding and floor rules as above. Evolved refuses two of the
three Subscribe RPCs the engine opens at once on one connection; the engine
retries them within seconds at start-up, and after an outage the losing stream
waits for its backoff before re-syncing.

`juniper-junos-acx` is for the ACX5448, validated on 23.4R2-S8.7. Its forwarding
engine exports no port counters and no optics over gNMI, and 23.4 ignores leaf
paths. The adapter therefore takes status, speed, description, MTU and type from
the `state` and `ethernet/state` containers. It keeps the counters sample, which
only the routing-engine interfaces (`em0`, `lo0`, `bme0`, ...) answer: their 2 s
samples give `em0` real rates and keep the interface domain `LIVE`. Every physical
port reports `rate_state: UNSUPPORTED`. There is no `optics` domain, and
`isis_lsdb` is rejected. Same port, account, filter and encoding as `juniper-junos`:

```yaml
  - name: pe2
    address: 192.0.2.7
    port: 32767
    platform: juniper-junos-acx
    encoding: proto
    auth: { username: netstatex, password_file: /etc/netstatex/pe2.password }
    tls: { enabled: false }
```

`stale_after` should be several times `interface_sample_interval`; the default 5 s
tolerates four missed one-second samples.

`late_after` catches a device that keeps sending but falls behind: its samples
still arrive, so `stale_after` never fires, yet they describe the past. The
delay is in `delay_seconds` on the device's `interface` domain and in
`netstatex_telemetry_delay_seconds`. Past `late_after` the interface domain goes
`STALE`; it returns to `LIVE` once the delay is under half of it. The default is
`60s`. `0` switches the flag off and keeps the measurement; a negative value is
rejected. Changing it needs a restart.

`tcp_keepalive` makes the operating system probe an idle gNMI connection, so a
dead path surfaces as a stream error. With the defaults that takes about two
minutes (60 s idle, then 4 probes 15 s apart). `enabled: false` turns the probes
off. `idle: 0s`, `interval: 0s` or `count: 0` selects Go's own default (15 s,
15 s and 9 probes); negative values are rejected. HTTP/2 keepalive stays off.

`startup_stagger` avoids a burst of logins when many devices start together, at
startup or after a reload. `device_spread` spreads the devices' interface streams
evenly over that time; `stream_step` is the gap between the interface stream and
each following `ON_CHANGE` stream of the same device, and the least a sampled
stream waits after it. `0` turns either one off, negative values are rejected.
Reconnects are not staggered, nor are the one-shot commands (`snapshot`,
`subscribe`).

Changing `tcp_keepalive` or `startup_stagger` needs a restart.

### Telemetry domains

Each enabled semantic domain runs as its own gNMI `Subscribe` RPC and allocates
its per-device state lazily; disabled domains open no stream and allocate no
store maps. The eighteen canonical domain names are:

`interface`, `lldp`, `optics`, `isis`, `lsdb`, `bgp`, `system`, `hardware`,
`bfd`, `ospf`, `alarms`, `resources`, `ntp`, `qos`, `pipeline`, `forwarding`,
`evpn`, `vxlan`.

Under both `telemetry.domains` (fleet defaults) and `devices[].domains`
(per-device overrides), each entry accepts these optional keys:

| Field | Meaning |
|-------|---------|
| `enabled` | `true` or `false`; omitted inherits the lower layer or platform default |
| `sample_interval` | positive Go duration (e.g. `30s`, `1m`) overriding the sampling interval on `SAMPLE` streams; `ON_CHANGE`-only streams ignore it (Junos adapters still clamp to their 2 s floor) |
| `silence_resubscribe` | Go duration; a synced stream that delivers nothing for this long is cancelled and subscribed again, without touching the device's other streams. Default `30m` for `lsdb`, off for every other domain; `0` turns it off. Set it well above the longest normal quiet time: a healthy `ON_CHANGE` stream can be silent for hours |
| `max_entities` | `hardware` and `qos` only: the most entries kept per device (components; queues plus PFC entries). Existing entries keep updating. New entries beyond the limit are ignored, except that EOS native power supply feeds can add up to 16 extra components per device to keep alarms visible. Default `0`, unlimited |
| `drops_only_store` | `qos` only: `true` keeps a queue only once it reports a non-zero drop, WRED or ECN counter. Default `false` |
| `store_all_components` | `hardware` only: `true` also keeps components the API does not show (ports, transceivers, storage, optics and fan sensor mirrors). Default `false` |

Settings layer from lowest to highest precedence:

1. **Platform adapter defaults** (table below).
2. **Fleet-wide `telemetry.domains.<domain>`** — automatically skipped on devices
   whose platform does not support that domain, so one global block works across
   heterogeneous fleets.
3. **Per-device legacy aliases** — `isis_lsdb: true` enables `lsdb`, and
   `bgp: true` enables `bgp`. Both remain fully supported for backward
   compatibility.
4. **Per-device `devices[].domains.<domain>`** — overrides both fleet defaults
   and legacy aliases for that device.

Supported and default-on domains by platform (validated directly against the
platform adapter registry):

| Platform | Enabled by default | Opt-in (`default: false`) |
|----------|--------------------|---------------------------|
| `openconfig` | `interface`, `lldp`, `optics`, `system`, `hardware`, `bfd`, `alarms`, `resources`, `ntp` | `bgp`, `qos`, `pipeline`, `forwarding` |
| `arista-eos` | `interface`, `lldp`, `optics`, `isis`, `system`, `hardware`, `bfd`, `resources`, `ntp` | `bgp`, `ospf`, `alarms` (EOS 4.34+), `qos`, `pipeline`, `forwarding`, `evpn`, `vxlan` |
| `cisco-iosxr` | `interface`, `lldp`, `optics`, `system`, `hardware`, `bfd`, `ospf`, `alarms`, `resources`, `ntp` | `isis`, `bgp`, `qos`, `pipeline`, `forwarding` |
| `juniper-junos` | `interface`, `lldp`, `optics`, `isis`, `system`, `hardware`, `bfd`, `alarms`, `resources`, `ntp` | `lsdb`, `bgp`, `ospf`, `qos`, `pipeline`, `forwarding` |
| `juniper-junos-evo` | `interface`, `lldp`, `optics`, `isis`, `system`, `hardware`, `bfd`, `alarms`, `resources`, `ntp` | `lsdb`, `bgp`, `ospf`, `qos`, `pipeline`, `forwarding` |
| `juniper-junos-acx` | `interface`, `lldp`, `isis`, `system`, `resources`, `ntp` | `forwarding` |

Validation rules enforced by `check-config`, startup, and `SIGHUP` reload:

- Unknown domain names in either `telemetry.domains` or `devices[].domains` are
  rejected.
- `sample_interval` must be positive (`> 0`) whenever set.
- `silence_resubscribe` and `max_entities` must not be negative.
- `max_entities`, `drops_only_store` and `store_all_components` are rejected on
  any domain other than those listed above.
- Under `devices[].domains`, setting `enabled: true` or any other key
  (`silence_resubscribe` and `max_entities` only above `0`) on a domain the
  device's platform does not support is rejected. Setting
  `enabled: false` on an unsupported domain is permitted so shared device
  templates can explicitly disable a domain everywhere.
- Contradictory legacy aliases are rejected: `isis_lsdb: true` cannot be combined
  with `domains.lsdb.enabled: false`, and `bgp: true` cannot be combined with
  `domains.bgp.enabled: false`.
- Every device must resolve to at least one enabled domain.

### Secrets

Never put a password in the file. Use exactly one of:

| Field | Meaning |
|-------|---------|
| `password_env` | name of an environment variable holding the password |
| `password_file` | path to a file containing the password (trailing newline stripped) |
| `password` | literal, for throwaway labs only |

```
read -s -p 'gNMI password: ' NETSTATEX_LAB_ARISTA_PASSWORD; echo; export NETSTATEX_LAB_ARISTA_PASSWORD
netstatex serve -config netstatex.yaml
```

### TLS

```yaml
    tls:
      enabled: true
      ca_file: /etc/netstatex/ca.pem      # verify the device certificate
      cert_file: /etc/netstatex/client.pem  # optional client certificate
      key_file: /etc/netstatex/client-key.pem
      server_name: switch1.example.net    # override the verified name
      skip_verify: false                  # labs only; disables verification
```

TLS 1.2 is the minimum. `enabled: true` requires `ca_file` unless `skip_verify` is
set. NetStateX never performs gNMI `Set`: read-only access is sufficient.

### Binding and exposure

The default bind address is loopback. In a container, set `server.listen: "0.0.0.0:8080"`
to allow `-p` port mapping to reach the API. To reach the API from elsewhere, bind to a
management address and turn on `server.tls` and `server.auth`, or keep a proxy
(Caddy, nginx, Traefik) in front. With `server.auth` set, every request but `/ready`
needs the token, `/metrics` included:

```
curl -s -H "Authorization: Bearer $NETSTATEX_API_TOKEN" https://netstatex.example.net:8080/api/v1/devices
```

Any random string works as the token; `openssl rand -hex 32` is enough.

`server.debug_pprof: true` (default `false`) serves Go's profiling pages under
`/debug/pprof/` on the API listener, for example
`go tool pprof http://127.0.0.1:8080/debug/pprof/heap`. Profiles expose process
internals, so the setting is accepted only when `server.listen` is a loopback
host (`127.0.0.1`, `::1` or `localhost`); any other host, an empty one included,
fails at startup and in `check-config`. With `server.auth` set the pages need the
token too. Changing it needs a restart.

Prometheus:

```yaml
scrape_configs:
  - job_name: netstatex
    scheme: https
    authorization:
      credentials_file: /etc/prometheus/netstatex.token
    tls_config:
      ca_file: /etc/prometheus/netstatex-ca.pem
    static_configs:
      - targets: ["netstatex.example.net:8080"]
```

WebSocket clients send the same header on the upgrade request. A browser cannot set
it, so browser clients keep needing a proxy that injects it. TLS 1.2 is the minimum;
the certificate and key are read at startup, so rotating them needs a restart.

Browsers do not apply the same-origin policy to WebSocket, so the upgrade checks
`Origin` itself. A request without `Origin` (curl, scripts, non-browser clients) is
accepted. A browser request is accepted only when its `Origin` host matches the
request's `Host` header, or matches a pattern in `server.websocket_origins`
(`dash.example.net`, `*.example.net`, `dash.example.net:3000`: the origin's host and
port, matched as in Go's `path.Match`, case-insensitive; a malformed pattern fails at startup);
anything else gets `403`. A proxy that forwards the browser's `Host` (Caddy does by
default; nginx needs `proxy_set_header Host $host;`) works without configuration.
A proxy that rewrites `Host` needs its public origin listed:

```yaml
server:
  websocket_origins: ["dash.example.net"]
```

## Reloading

`kill -HUP <pid>` makes `serve` re-read the file and apply the `devices` list
together with `telemetry.domains`; SIGHUP means reload here, not exit, so a
`serve` started in a foreground terminal keeps running after that terminal is
closed:

- a device that is new in the file starts streaming;
- a device that is gone stops, leaves the store, and WebSocket clients receive `{"type":"device_update","device":"...","removed":true}`;
- a device whose entry changed in any way (address, port, platform, encoding, credentials, TLS, legacy `isis_lsdb`/`bgp` flags, `devices[].domains`, or effective domains/intervals inherited from `telemetry.domains`) is stopped and started again with fresh rate baselines, fresh domain stores, and fresh health;
- a device whose resolved configuration and effective domains are identical is not touched.

Changes to `server`, `api`, `logging`, and the non-domain `telemetry` settings (`interface_sample_interval`, `lldp_sample_interval`, `bgp_sample_interval`, `stale_after`, `late_after`, `lldp_removed_retention`, `encoding`, `tcp_keepalive`, `startup_stagger`) are reported in the log as needing a restart and are not applied, with two exceptions: `telemetry.domains` is hot-reloaded for every device whose effective domain settings changed (without restarting unaffected devices), and `telemetry.encoding` is copied into every device that does not set its own `encoding`, so changing it restarts those devices with the new encoding. Both server TLS and device TLS files are compared by path, not content, so replacing a CA, client certificate or server certificate in place is not picked up by SIGHUP; rotate an in-place certificate with a restart, or point the config at the new file's path instead. A file that fails to parse or validate, or a device whose TLS files cannot be read, is rejected as a whole and the running set is left as it was; the error is in the log. The `check-config` command validates a file before you signal.

Prefer `password_file` over `password_env` for credentials that rotate: a running process cannot see a changed environment variable, but `password_file` is re-read on every reload.

## Prometheus

`/metrics` is served when `api.prometheus` is true. Scrape it like any exporter:

```yaml
scrape_configs:
  - job_name: netstatex
    static_configs:
      - targets: ["127.0.0.1:8080"]
```

One scrape is served at a time. A scrape that arrives while another is in
flight gets `503 Service Unavailable`; Prometheus retries at its next interval.
A scrape holds every series in memory until it is written (about 285 MB for
500,000 series), so overlapping scrapes would multiply that.

Series exported per interface (labels `device`, `interface`):

| Metric | Type | Meaning |
|--------|------|---------|
| `network_interface_rx_bits_per_second` / `tx` | gauge | derived rate; absent while initializing or stale |
| `network_interface_rx_packets_per_second` / `tx` | gauge | derived packet rate |
| `network_interface_rx_utilization_ratio` / `tx` | gauge | 0..1 fraction of capacity (REST/WebSocket serve this as a 0–100 percentage) |
| `network_interface_capacity_bits_per_second` | gauge | interface capacity, absent when unknown |
| `network_interface_oper_state` | gauge | 1 when UP |
| `network_interface_telemetry_live` | gauge | 1 while telemetry is LIVE |
| `network_interface_rx_bytes_total` / `tx`, `_packets_total`, `_errors_total`, `_discards_total` | counter | raw device counters for `rate()` |
| `network_interface_rx_fcs_errors_total` / `_per_second` | counter / gauge | FCS errors and derived rate |
| `network_interface_{rx,tx}_{unicast,multicast,broadcast,pause}_packets_total` / `_per_second` | counter / gauge | packet breakdown counters and derived packet/s rates |
| `network_interface_carrier_transitions_total` | counter | link up/down transitions; `increase()` over a window counts flaps |
| `network_interface_info` | gauge | always 1; carries `description` and `type` labels for `group_left` joins |
| `network_interface_lag_member_count`, `network_interface_lag_active_members` | gauge | LAG bundles only: configured and healthy active members |
| `network_interface_lag_min_links` | gauge | LAG bundles only: configured minimum active links, absent until reported |
| `network_interface_lag_degraded` | gauge | LAG bundles only: 1 when degraded, see [api.md](api.md#lag-bundles-and-members) |
| `network_lldp_neighbor_count` | gauge | neighbors present on a local interface |
| `network_optic_present` | gauge | whether a transceiver is present in the port (1); not reported at all otherwise |
| `network_optic_temperature_celsius`, `network_optic_supply_voltage_volts` | gauge | port-level transceiver DOM temperature (°C) and supply voltage (V) |
| `network_optic_fec_corrected_bits_total`, `network_optic_fec_uncorrectable_blocks_total` | counter | port-level cumulative transceiver FEC counts |
| `network_optic_rx_power_dbm`, `network_optic_tx_power_dbm` | gauge | received / transmitted optical power per lane, dBm (labels `device`, `interface`, `channel`; single-lane modules use `channel="0"`) |
| `network_optic_laser_bias_ma` | gauge | laser bias current per lane, mA (labels `device`, `interface`, `channel`) |
| `network_optic_rx_los`, `network_optic_tx_fault`, `network_optic_rx_cdr_lol` | gauge | loss of signal, TX fault, and RX CDR loss of lock on the lane, 1 or 0 (labels `device`, `interface`, `channel`) |
| `network_optic_{rx,tx}_{low,high}_{alarm,warn}` | gauge | per-lane RX/TX optical threshold alarm and warning flags, 1 or 0 (labels `device`, `interface`, `channel`) |
| `network_isis_adjacency_up` | gauge | whether the IS-IS adjacency is `UP` (1) or not (0) (labels `device`, `interface`, `level`, `system_id`) |
| `network_ospf_adjacency_up` | gauge | whether the OSPFv2 adjacency is `FULL` or `TWO_WAY` (1) or not (0) (labels `device`, `interface`, `area`, `neighbor_router_id`) |
| `network_bfd_session_up`, `network_bfd_failure_transitions_total` | gauge / counter | BFD session state (1 when `UP`) and cumulative failure transitions (labels `device`, `interface`, `discriminator`) |
| `network_bgp_neighbor_state`, `_transitions_total`, `_notifications_{received,sent}_total`, `_queue_{input,output}` | gauge / counter | BGP neighbor session health (`1` when `ESTABLISHED`) and message/queue stats (labels `device`, `network_instance`, `neighbor`, `peer_as`, `peer_group`) |
| `network_bgp_{neighbor,peer_group}_prefixes_{received,accepted,installed,sent}` | gauge | BGP prefix counts per AFI/SAFI (`device`, `network_instance`, `neighbor` or `peer_group`, `afi_safi`) |
| `network_device_power_watts` | gauge | live total device power draw in watts (`device`) |
| `network_psu_power_watts`, `network_psu_{input,output}_current_amps`, `network_psu_healthy` | gauge | per-PSU power draw, input/output current, and health (`device`, `psu`) |
| `network_fan_speed_rpm`, `network_fan_healthy` | gauge | per-fan rotational speed and health (`device`, `fan`) |
| `network_temperature_celsius`, `network_temperature_alarm` | gauge | hardware temperature reading (°C) and alarm state (`device`, `sensor`) |
| `network_hardware_switchover_ready`, `_equipment_mismatch`, `_last_switchover_timestamp_seconds`, `_last_reboot_timestamp_seconds`, `network_component_memory_{available,utilized}_bytes` | gauge | module HA readiness, mismatch, switchover/reboot timestamps, and component memory (`device`, `component`) |
| `network_device_alarms_active` | gauge | count of currently `ACTIVE` alarms by `device` and bounded `severity` (`CRITICAL`, `MAJOR`, `MINOR`, `WARNING`, `UNKNOWN`) |
| `network_device_cpu_utilization_ratio`, `network_component_cpu_utilization_ratio` | gauge | device aggregate (`device`) and component (`device`, `component`) CPU utilization as 0..1 ratio |
| `network_device_memory_{total,used,free}_bytes`, `network_device_memory_utilization_ratio` | gauge | device memory bytes and 0..1 utilization ratio (`device`) |
| `network_ntp_synchronized`, `network_ntp_stratum`, `network_ntp_offset_seconds` | gauge | device NTP synchronization state (1/0), stratum, and clock offset in seconds (`device`) |
| `network_ntp_server_stratum`, `network_ntp_server_offset_seconds`, `network_ntp_server_reachable` | gauge | per-server NTP stratum, offset in seconds, and reachability (1/0) (`device`, `server`) |
| `network_qos_queue_dropped_packets_total`, `_bytes_total`, `_wred_dropped_packets_total`, `_ecn_marked_packets_total` | counter | cumulative per-queue output drops, dropped bytes, WRED drops, and ECN marks (`device`, `interface`, `queue`) |
| `network_qos_queue_dropped_packets_per_second`, `network_qos_queue_max_length_bytes` | gauge | current output queue drop rate (pkt/s) and max buffer depth in bytes (`device`, `interface`, `queue`) |
| `network_qos_pfc_{rx,tx}_pause_packets_total`, `network_qos_pfc_watchdog_detected_total` | counter | per-priority PFC pause frames and PFC watchdog storm detections (`device`, `interface`, `priority`) |
| `network_pipeline_{drops,errors}_total`, `network_pipeline_{drops,errors}_per_second` | counter / gauge | allowlisted ASIC/NPU pipeline drop and hardware error counts and rates (`device`, `component`, `reason`) |
| `network_pipeline_resource_{used,max}`, `network_pipeline_resource_utilization_ratio` | gauge | ASIC/NPU hardware table or memory pool usage, capacity, and 0..1 ratio (`device`, `component`, `resource`) |
| `network_forwarding_vrf_count`, `network_forwarding_fib_anomalies` | gauge | active VRF count and FIB/CEF anomaly count (`device`) |
| `network_forwarding_aft_synced`, `network_forwarding_nexthops`, `network_forwarding_nexthop_groups` | gauge | per-VRF AFT sync state (1/0), next-hop count, and next-hop group count (`device`, `network_instance`) |
| `network_forwarding_routes` | gauge | per-VRF forwarding entry count by `afi` (`ipv4_unicast`, `ipv6_unicast`, `mpls`, `mac`) (`device`, `network_instance`, `afi`) |
| `network_evpn_instances_total`, `network_evpn_mac_entries_total`, `network_evpn_routes_total`, `network_evpn_esi_up` | gauge | active EVPN instances (`device`), MAC entries (`device`), routes by `route_type` (`type2`, `type3`, `type5`), and ESI operational status (`device`, `esi`, `interface`) |
| `network_vxlan_interface_up`, `network_vxlan_vni_count`, `network_vxlan_remote_vteps` | gauge | VXLAN VTI operational state (`device`, `interface`), deduplicated active VNIs by `type` (`l2`, `l3`), and distinct remote VTEP count (`device`); zero per-VTEP IP or per-VNI labels |

A missing series means the value is unknown, not zero. LLDP neighbor identities
and alarm IDs/text are not exported as labels (use REST or WebSocket for them to
keep cardinality bounded); `network_ospf_adjacency_up` uses bounded `area` and
`neighbor_router_id` labels, and `network_device_alarms_active` buckets `severity`
into the five canonical severity names.
`network_interface_info` is emitted for every interface, with empty `description`/`type`
labels when unknown; because Prometheus labels identify the series, a description change
retires the old series and creates a new one, so this metric churns with configuration changes.

Per device, once its [facts](api.md#device) are known: `netstatex_device_info`
(always 1; labels `device`, `platform`, `hostname`, `software_version`, `vendor`,
`model`, `hardware_version`), `netstatex_device_boot_time_seconds` (Unix seconds,
label `device`), `netstatex_device_last_config_timestamp_seconds` (Unix seconds,
label `device`), and `netstatex_device_clock_skew_seconds` (device clock minus
receive time in seconds, label `device`).

NetStateX's own health:

| Metric | Meaning |
|--------|---------|
| `netstatex_devices_total`, `netstatex_devices_connected`, `netstatex_stale_devices` | device counts |
| `netstatex_telemetry_updates_total` | notifications received |
| `netstatex_telemetry_decode_errors_total` | values that failed to decode; should stay flat |
| `netstatex_telemetry_unmapped_total` | updates on paths NetStateX does not model. Expected to grow: a device sends more counters than the semantic model uses (EOS sends sixteen interface counters, eight are mapped). It is a coverage indicator, not an error. |
| `netstatex_telemetry_prefiltered_total` | the part of the unmapped updates dropped before decoding (unmodelled interface counters). It grows wherever devices send unmodelled interface counters (EOS, IOS XR, Junos MX); devices that send none (Junos Evolved, ACX) add nothing to it. |
| `netstatex_gnmi_reconnects_total{device}` | stream disconnections, per device |
| `netstatex_telemetry_delay_seconds{device}` | how late the device's interface counters arrive; no series until the first counter sample. See `telemetry.late_after` |
| `netstatex_websocket_clients` | connected stream clients |

Standard Go process and runtime metrics are exported as well.

Example queries:

```promql
topk(10, network_interface_rx_utilization_ratio)
rate(network_interface_rx_bytes_total[5m]) * 8
sum by (device) (network_interface_telemetry_live == 0)
network_interface_rx_bits_per_second * on (device, interface) group_left (description) network_interface_info
min by (device, interface) (network_optic_rx_power_dbm) < -12
```

### Grafana

NetStateX ships these queries rather than a dashboard JSON: no dashboard has been
tested against a running Grafana. The queries
above are the part a dashboard would wrap, and they are covered by the collector
tests. Build the panels you need on top of them — utilization from the ratio
series, error rate from `rate()` over the `_errors_total` counters, and telemetry
health from `network_interface_telemetry_live` and `netstatex_stale_devices`.
