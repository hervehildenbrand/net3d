# Operations Guide

This guide covers building, deploying and operating NetStateX for engineers who
run it in production or test environments.

## Build and Install

**Requirements:** Go 1.26 or later.

Build the binary with embedded version information:

```
make build        # produces ./netstatex
```

Or use Go directly:

```
go build ./cmd/netstatex
```

Install to a Go bin directory:

```
go install ./cmd/netstatex
```

Build a container image (there is no published image):

```
docker build -t netstatex .
```

The image uses `gcr.io/distroless/static-debian12:nonroot`, runs as
`nonroot:nonroot`, and has no shell.

## Run

### Binary

```
netstatex serve -config /etc/netstatex/netstatex.yaml
```

The process writes logs to stderr and runs until it receives SIGINT or SIGTERM.
SIGHUP reloads the device list without stopping the server; see
[Reload](#reload) below.

### Container

The image's default entrypoint is `netstatex serve --config /etc/netstatex/netstatex.yaml`.
Mount the configuration file and set secrets through environment variables or
mounted files.

```
docker run -d \
  -v ./netstatex.yaml:/etc/netstatex/netstatex.yaml:ro \
  -e NETSTATEX_DEVICE_PASSWORD='...' \
  -p 8080:8080 \
  netstatex
```

**The default `server.listen` is `127.0.0.1:8080`.** Inside a container, a
loopback bind is unreachable from outside. Override it in the mounted config:

```yaml
server:
  listen: "0.0.0.0:8080"
```

For password files or TLS material, mount them and reference the container paths:

```
docker run -d \
  -v ./netstatex.yaml:/etc/netstatex/netstatex.yaml:ro \
  -v ./secrets/device.password:/run/secrets/device.password:ro \
  -v ./certs:/etc/netstatex/certs:ro \
  -p 8080:8080 \
  netstatex
```

The image has no shell, so a `HEALTHCHECK` using wget or curl is not possible.
Use orchestrator HTTP probes (see [Kubernetes](#kubernetes) below).

Resource guidance: 100 devices × 100 interfaces at 1 s sampling uses
approximately 92 MiB RSS and 0.37 CPU cores. Plan 256 MiB memory and 0.5 cores
for typical deployments.

### systemd

Example unit file (adapt paths and user to your environment):

```ini
[Unit]
Description=NetStateX gNMI telemetry collector
After=network.target

[Service]
Type=simple
User=netstatex
Group=netstatex
ExecStart=/usr/local/bin/netstatex serve -config /etc/netstatex/netstatex.yaml
ExecReload=/bin/kill -HUP $MAINPID
Restart=on-failure
RestartSec=5s

# Credentials: pick one approach
# Option A: environment file
EnvironmentFile=/etc/netstatex/env

# Option B: systemd credentials (preferred)
# LoadCredential=device-password:/etc/netstatex/secrets/device.password
# Then use password_file: /run/credentials/netstatex.service/device-password

# Hardening
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadOnlyPaths=/etc/netstatex

[Install]
WantedBy=multi-user.target
```

Reload the device list without restart:

```
systemctl reload netstatex
```

### Kubernetes

#### Readiness and Liveness

`/ready` returns `503` until at least one device syncs, then latches to `200`
for the process lifetime. It is a start-up signal only: once ready, it stays
ready even if every device later goes stale. This is deliberate — removing the
collector because telemetry went stale would remove the only thing reporting the
staleness.

If no device ever syncs (unreachable, wrong credentials, wrong platform), the pod
never becomes ready: check its log and run `netstatex test-target` against the
device.

For liveness, a TCP check on the listener is enough: the process either serves
or it is gone. Do not point a probe at `/api/v1/health` when `server.auth` is on:
`/ready` is the only path exempt from the bearer token, so the probe would get
401 and the pod would be restarted in a loop.

```yaml
readinessProbe:
  httpGet:
    path: /ready
    port: 8080
  periodSeconds: 5
livenessProbe:
  tcpSocket:
    port: 8080
  initialDelaySeconds: 10
  periodSeconds: 30
```

With `server.tls` on, add `scheme: HTTPS` to the readiness probe; the kubelet
does not verify the certificate.

#### Secrets

Mount credentials as files and reference them with `password_file` or
`bearer_token_file`. Device `password_file` values can be rotated with SIGHUP;
`bearer_token_file`, `bearer_token_env`, and `password_env` are read at startup
only and require restarting the pod to rotate.

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: netstatex-secrets
type: Opaque
stringData:
  device-password: "..."
  api-token: "..."
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: netstatex
spec:
  template:
    spec:
      containers:
      - name: netstatex
        image: netstatex:latest
        ports:
        - containerPort: 8080
        volumeMounts:
        - name: config
          mountPath: /etc/netstatex
          readOnly: true
        - name: secrets
          mountPath: /run/secrets
          readOnly: true
      volumes:
      - name: config
        configMap:
          name: netstatex-config
      - name: secrets
        secret:
          secretName: netstatex-secrets
```

Then in the ConfigMap's netstatex.yaml:

```yaml
server:
  listen: "0.0.0.0:8080"
  auth:
    bearer_token_file: /run/secrets/api-token
devices:
  - name: edge-1
    # ...
    auth:
      username: netstatex
      password_file: /run/secrets/device-password
```

## Exposure

The default bind address is loopback (`127.0.0.1:8080`). To reach the API from
elsewhere, either:

1. Bind to a management address and enable `server.auth` (bearer token) and
   optionally `server.tls`, or
2. Keep the loopback bind and front it with a reverse proxy (Caddy, nginx,
   Traefik) that handles TLS termination and authentication.

See [configuration.md](configuration.md#binding-and-exposure) for the full
`server.auth` and `server.tls` reference.

## Onboarding a Device

Each platform has specific requirements. The table below summarises what the
device needs.

| Platform | Port | Encoding | TLS | Account | Filter/ACL |
|----------|------|----------|-----|---------|------------|
| Arista EOS | 6030 (default) | `json_ietf` (default) | optional | local read-only user; privilege 1 is enough | optional ACL on the gNMI transport |
| Cisco IOS XR 25.2.2 | 9339 | `proto` (required) | always on; self-signed, pin it with `ca_file` and `server_name` (`ems.cisco.com`) | local read-only user in built-in `group read-only-tg` (no custom taskgroup needed) | `aaa authorization exec default` must exist (see below) |
| Juniper Junos | the clear-text port configured (e.g. 32767) | `proto` (required) | optional | local view-only account | a term in your routing-engine filter must accept the port |
| Juniper Junos Evolved | as Junos | `proto` (required) | optional | as Junos; an auth race refuses some RPCs at connect, retried automatically | as Junos; the RE filter does not see management-port traffic |
| Juniper ACX5448 (`juniper-junos-acx`) | as Junos | `proto` (required) | optional | as Junos | as Junos; the term must come before any that discards |

**Traps to know:**

- **IOS XR 7.4.2** has a bug where gRPC SYNs are punted by the NPU and never
  reach the Linux namespace; `test-target` times out. Upgrade or raise with
  TAC.
- **IOS XR with no `aaa authorization exec default` method list** denies every
  gNMI session, whatever the account: `emsd` authorizes against the default
  list. Which method list to configure is a security decision for whoever owns
  AAA on the router.
- **IOS XR restricted accounts**: a small custom taskgroup (e.g. 7 read tasks)
  fails Subscribe with `PermissionDenied`. Use IOS XR's built-in `group read-only-tg`
  instead — it grants strictly `READ` tasks (zero write/execute/debug) and allows
  Subscribe across all seven domains (verified on N540-24Z8Q2C-M).
- **IOS XR freshly minted self-signed certificates and unsynced clocks**: when
  `grpc` is enabled on a router whose clock is ahead of UTC, `emsd` sets the
  certificate's `notBefore` to the router's clock. Pinned TLS (`ca_file`) will
  report `certificate is not yet valid` until UTC catches up to `notBefore`.
- **Junos ignores sample intervals below 2 s**; the adapter clamps silently.
- **Junos idle ports** (no traffic ever) stay `INITIALIZING` because the
  forwarding engine suppresses zero counters.
- **ACX5448** exports no physical-port counters: configure it as
  `juniper-junos-acx`, whose ports report `rate_state: UNSUPPORTED`. Only the
  RE interfaces (`em0`, `lo0`, ...) carry rates. As `juniper-junos` it would
  lose interface status on 23.4, which ignores leaf paths.
- **EOS IS-IS LSDB** is empty; `isis_lsdb: true` is rejected on this platform.

### test-target

Before adding a device to production configuration, verify connectivity with
the diagnostic command:

```
netstatex test-target -config netstatex.yaml edge-1
```

Output:

```
Connection: OK
gNMI: 0.7.0
OpenConfig interfaces: supported (3.7.2)
OpenConfig LLDP: supported (0.2.1)
Interface counters: OK (48 interfaces, 384 notifications in 1.2s)
LLDP: OK (6 neighbors, 114 notifications in 320ms)
Optics: OK (20 transceivers, 80 notifications in 450ms)
IS-IS: OK (2 adjacencies, 38 notifications in 210ms)
Device clock offset: 0s
```

**Interpreting results:**

| Line | Meaning |
|------|---------|
| `Connection: FAILED (...)` | TCP or gRPC handshake failed. Check address, port, TLS settings. |
| `Interface counters: FAILED (PermissionDenied)` | Account lacks Subscribe permission. |
| `Interface counters: OK (0 interfaces, ...)` | Device answered but no counters arrived. Check the platform (an ACX5448 needs `juniper-junos-acx`) or wait for sync. |
| `Interface counters: OK (57 interfaces, ...); port counters not supported on this platform, status only` | `juniper-junos-acx`: the ports are counted by status, because the platform exports no port counters. Expected. |
| `Device clock offset: -39m12s` | Device clock differs from collector. Rates still work; staleness uses collector time. |

Use `-o json` for scripted validation:

```
netstatex test-target -o json edge-1 | jq '.ok'
```

Exit codes: `0` all probes OK, `1` any probe failed, `2` usage error.

## Reload

Send SIGHUP to re-read the configuration file and apply changes to the device
list:

```
kill -HUP $(pidof netstatex)
# or, with systemd:
systemctl reload netstatex
```

**What SIGHUP applies:**

- A device new in the file starts streaming.
- A device removed from the file stops, leaves the store, and WebSocket clients
  receive a `device_update` with `removed: true`.
- A device whose entry changed (address, port, platform, encoding, credentials,
  TLS) restarts with fresh rate baselines and health.
- A device whose entry is identical is not touched.

**What requires a restart:**

Changes to `server`, `telemetry` (except `encoding`), `api` and `logging` are
logged with the key `needs_restart` and not applied. Example log line:

```
level=INFO msg="config reloaded" event=config_reload added=[edge-2] removed=[] changed=[] needs_restart=[logging]
```

**Exception:** `telemetry.encoding` is copied into every device that does not
set its own `encoding`, so changing it restarts those devices with the new
encoding.

**Credential rotation:**

- `password_file` is re-read on every reload. Rotate the file, then send SIGHUP.
- `bearer_token_file`, `bearer_token_env`, and `password_env` are read at
  process start only (`server` settings are not hot-reloaded on SIGHUP); restart
  the process to rotate them.

**TLS file rotation:**

Device TLS files (`ca_file`, `cert_file`, `key_file`) are compared by path, not
content. To rotate a certificate:

1. Write the new certificate to a new path, or
2. Replace the file in place and restart the process.

The server's own TLS certificate (`server.tls.cert_file`, `server.tls.key_file`)
is not reloaded on SIGHUP; restart the process to pick up a new certificate.

**Validation:**

`check-config` validates a file before you signal:

```
netstatex check-config -config /etc/netstatex/netstatex.yaml.new
```

A file that fails to parse or validate, or a device whose TLS files cannot be
read, is rejected as a whole; the running configuration is left unchanged, and
the error appears in the log.

## Monitoring

### Prometheus scrape configuration

Scrape `/metrics` like any exporter. With bearer-token authentication:

```yaml
scrape_configs:
  - job_name: netstatex
    scheme: https                    # or http
    authorization:
      credentials_file: /etc/prometheus/netstatex.token
    tls_config:
      ca_file: /etc/prometheus/netstatex-ca.pem   # if using server.tls
    static_configs:
      - targets: ["netstatex.example.net:8080"]
```

Without authentication (`server.auth` not configured):

```yaml
scrape_configs:
  - job_name: netstatex
    static_configs:
      - targets: ["127.0.0.1:8080"]
```

### Self-metrics

NetStateX exports its own health alongside network metrics. The key ones:

| Metric | Type | Meaning |
|--------|------|---------|
| `netstatex_devices_total` | gauge | Configured devices |
| `netstatex_devices_connected` | gauge | Devices with at least one LIVE domain |
| `netstatex_stale_devices` | gauge | Devices with at least one STALE domain |
| `netstatex_gnmi_reconnects_total{device}` | counter | Stream disconnections of that device (each triggers a reconnect) |
| `netstatex_telemetry_delay_seconds{device}` | gauge | How late that device's interface counters arrive; absent until its first counter sample |
| `netstatex_telemetry_updates_total` | counter | Notifications received from devices |
| `netstatex_telemetry_decode_errors_total` | counter | Values that failed to decode; should stay flat |
| `netstatex_telemetry_unmapped_total` | counter | Updates on paths NetStateX does not model; expected to grow (devices send more leaves than the semantic model uses) |
| `netstatex_telemetry_prefiltered_total` | counter | Unmapped updates dropped before decoding; also counted in the row above |
| `netstatex_websocket_clients` | gauge | Connected WebSocket clients |

Per-interface metrics (`network_interface_*`) and optics metrics
(`network_optic_*`) are documented in
[configuration.md](configuration.md#prometheus).

### Example alert rules

```yaml
groups:
- name: netstatex
  rules:
  # No devices are live
  - alert: NetStatexNoLiveDevices
    expr: netstatex_devices_connected == 0
    for: 2m
    labels:
      severity: critical
    annotations:
      summary: "No devices are live in NetStateX"

  # At least one device is stale
  - alert: NetStatexDeviceStale
    expr: netstatex_stale_devices > 0
    for: 5m
    labels:
      severity: warning
    annotations:
      summary: "{{ $value }} device(s) are stale"

  # Reconnect storm (more than 10 reconnects per minute across all devices)
  - alert: NetStatexReconnectStorm
    expr: sum(rate(netstatex_gnmi_reconnects_total[5m])) * 60 > 10
    for: 5m
    labels:
      severity: warning
    annotations:
      summary: "High reconnect rate: {{ $value | printf \"%.1f\" }}/min"

  # Decode errors are growing (should be zero in normal operation)
  - alert: NetStatexDecodeErrors
    expr: increase(netstatex_telemetry_decode_errors_total[1h]) > 0
    labels:
      severity: warning
    annotations:
      summary: "Decode errors detected in the last hour"
```

See [configuration.md](configuration.md#prometheus) for more PromQL examples.

## Logs

Configure log level and format in the configuration file:

```yaml
logging:
  level: info      # debug | info | warn | error
  format: text     # text | json
```

Logs go to stderr. The JSON format is machine-parseable; filter on the `event`
key for log aggregation:

| `event` value | Meaning |
|---------------|---------|
| `gnmi_disconnect` | A stream disconnected; includes the error |
| `gnmi_sync` | A stream completed its initial sync |
| `config_reload` | SIGHUP processed; includes `added`, `removed`, `changed`, `needs_restart` |
| `gnmi_decode_error` | Values from a stream failed to decode (level WARN); see below |
| `api_encode` | An API answer could not be encoded and became a 500 (level ERROR) |

The `gnmi decode errors` line is logged at most once per `device` and `stream` in
5 minutes (a reload that changes or removes the device resets this). `count` is
the errors in the message that triggered the line, `suppressed` the errors not
logged since the previous line, and `field`, `value_type` (the gNMI value kind,
such as `StringVal`) and `reason` describe the first error of that message.
`reason` is one of `non-finite`, `negative`, `parse-uint`, `parse-float`,
`parse-bool`, `json-container`, `type-mismatch` or `other`; no raw value or
address is ever logged.

Example JSON log line:

```json
{"time":"2026-09-26T10:00:00Z","level":"WARN","msg":"gnmi stream disconnected","event":"gnmi_disconnect","device":"edge-1","stream":"interface","error":"EOF"}
```

**Notable log patterns:**

- `needs_restart=[server telemetry]` — configuration sections that differ but
  require a restart to apply.
- `gnmi stream disconnected` at level WARN — the device dropped or timed out;
  reconnect is automatic.
- `gnmi stream synced` at level INFO — the device completed initial sync.

## Reconnect Behaviour

When a gNMI stream disconnects, NetStateX reconnects automatically with bounded
exponential backoff:

- **Initial delay:** 1 second
- **Backoff:** doubles per attempt
- **Maximum delay:** 60 seconds
- **Jitter:** 0.5–1.0× the computed delay

The backoff resets once the stream reaches sync. A stream that connects but
never syncs keeps backing off.

Monitor reconnect frequency with `netstatex_gnmi_reconnects_total`. It carries a
`device` label, so `topk(5, rate(netstatex_gnmi_reconnects_total[15m]))` names the
devices that flap; `sum(...)` gives the fleet total.

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `test-target` times out | Network path blocked, wrong port, or gRPC server not running | Check firewall, verify port, confirm device gNMI is enabled |
| `Connection: FAILED (transport: authentication handshake failed: tls: ...)` | TLS mismatch: wrong CA, expired/not-yet-valid cert (unsynced XR clock at enable time), or `server_name` mismatch | Verify `ca_file` matches the device cert, check `notBefore` vs collector UTC, and set `server_name: ems.cisco.com` on IOS XR |
| `Connection: FAILED (Unauthenticated)` | Wrong username/password | Verify credentials; on Junos, ensure the account exists locally or maps through RADIUS/TACACS+ |
| `Interface counters: FAILED (PermissionDenied)` | IOS XR account lacks Subscribe permission (e.g. custom 7-task group instead of `read-only-tg`, or missing `aaa authorization exec default`) | Assign local user to built-in `group read-only-tg` and confirm `aaa authorization exec default` is configured |
| Rate stuck `INITIALIZING` | First sample only sets baseline; Junos idle ports; IOS XR 45 s cache | Wait for two samples (2 s Junos, up to 90 s IOS XR); Junos idle ports stay `INITIALIZING` by design |
| Interface `STALE` | No telemetry arrived for `stale_after` (default 5 s) | Check device is connected (`netstatex_devices_connected`); verify stream is synced in logs |
| Interface `STALE` with a growing `delay_seconds`, device still connected | The device delivers its telemetry late: samples arrive, but each one is older than the last (seen on MX204, Junos 23.4R2) | `topk(5, netstatex_telemetry_delay_seconds)` names the devices. Ask the device for less: longer `sample_interval` on its `optics`, `hardware` and `qos` domains. A reconnect clears the backlog only for a while. `late_after: 0` stops the flagging, not the lateness |
| Large clock offset in `test-target` | Device clock not synchronised | Synchronise with NTP; rates still work (they use deltas), but `device_timestamp` is skewed |
| `/api/v1/isis/topology` empty | No LSDB sources, or sources not synced yet | Configure `isis_lsdb: true` on Junos/Evolved devices; allow 20–90 s for sync |
| XR optics missing before sync | Native XR optics stream takes ~6–20 s for initial 15-subpath sync | Wait for `event=gnmi_sync` on the `optics` stream (normal on `cisco-iosxr`) |
| API returns 401 | Bearer token missing or wrong | Set `Authorization: Bearer <token>` header; `/ready` is the only endpoint that bypasses auth |
| WebSocket closed with 1013 | Client write blocked for 10 s (slow consumer) | Increase client's read speed; use `min_interval_ms` to throttle |
| `/events` returns `gap: true` | Events between your `since` and `oldest` were evicted, or the process restarted | Re-snapshot from `/api/v1/devices/...` to resynchronise |

## Upgrade

NetStateX is a single binary with no external state. To upgrade:

1. Stop the process (SIGTERM or `systemctl stop`).
2. Replace the binary.
3. Start the process.

State is rebuilt from the devices on startup. Rate baselines and the event
journal are lost; a client using `/events` will see `gap: true` on first poll.
Interface counters and `ON_CHANGE` domains return at once. `serve` spreads the
sampled domains (`optics`, `hardware`, `qos`, ...) of the fleet over 30 s, so
those stay `UNKNOWN` on some devices for up to 30 s longer. Devices sample on a
clock that starts at the subscription: started together, the whole fleet would
deliver in one burst every 30 s and stall the API for as long as it runs. A
reload that restarts many devices spreads them the same way.

**Configuration compatibility:** unknown keys are rejected, so a configuration
written for a newer version may fail on an older binary. Review the changelog
and test with `check-config` before upgrading.

**API compatibility:** `/api/v1` is stable within the v1 path. New fields may be
added; existing fields are not renamed or removed.
