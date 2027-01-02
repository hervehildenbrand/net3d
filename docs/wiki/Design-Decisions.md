This page records the main technical choices in net3d and its bundled collector, NetStateX,
along with why each choice was made and what it costs.

## 1. Read-only: never writes to the inventory or to devices

**Decision.** net3d only reads from NetBox and Infrahub, and NetStateX only uses read-only
gNMI RPCs (`Capabilities`, `Get`, and `Subscribe`). Neither program writes to a source of
truth or to a network device.

**Why.** A bug, a misconfiguration, or a compromised viewer should never be able to modify
production cabling, inventory records, or router configs. The only state net3d writes is
its own files: opt-in floor-plan and logical layouts (`LAYOUT_EDIT=1`, off by default),
its disk cache, and telemetry outage and reliability history.

**Trade-off.** Operators cannot push config, fix documented cables, or clear device alarms
from the UI. Layout edits only affect net3d's own files, and the API stays unauthenticated
by default unless you place it behind an authenticating proxy or turn on LDAP or a bearer
token.

## 2. Its own gNMI collector and not an existing one

**Decision.** NetStateX implements its own small collector with six platform adapters
(`openconfig`, `arista-eos`, `cisco-iosxr`, `juniper-junos`, `juniper-junos-acx`, and
`juniper-junos-evo`) instead of wrapping a general-purpose collector.

**Why.** Hardware testing turned up platform differences that change what the numbers mean:
empty OpenConfig optics on Cisco IOS XR (requiring a native fallback), a 45-second counter
cache on IOS XR, last-change timestamps and zero `mtu` on Arista EOS, a 2-second sample
floor and zero suppression on Junos, queue-stat flooding and concurrent-RPC auth races on
Junos Evolved, and missing physical port counters on ACX5448. Keeping those quirks inside
small adapters lets everything above the state layer share one clean model over REST,
WebSocket, and Prometheus.

**Trade-off.** There is an extra Go service to build, operate, and keep up to date, with
single-process in-memory state, no history database, and one shared bearer token.

## 3. One adapter seam for NetBox and Infrahub

**Decision.** All routes, caches, prewarming, and UI code talk to a single `SoTClient`
interface. Only the factory module knows that NetBox and Infrahub both exist, and a
composite wrapper lets multiple inventories appear as one behind the same interface.

**Why.** Supporting a second inventory backend (or merging several instances) does not fork
the application logic, caching rules, or frontend data model.

**Trade-off.** The core stays limited to concepts shared across the seam, and backend gaps
must be stated explicitly in the UI (for example, Infrahub has no patch-panel model).

## 4. Missing telemetry is shown as stale, never as recovered

**Decision.** When a device stream stops delivering fresh samples, NetStateX marks its
telemetry `STALE` and nulls rates while keeping the last known operational state. In net3d,
stale or null observations never mark an active outage as recovered. Uncovered outages (such
as a cold boot or unreachable collector) stay open as they are; a covered miss on one link
stays active and marked unobserved until fresh data arrives, or until a 7-day unobserved
window expires and moves it to history with `resolution: 'not_observed'` rather than as a
confirmed recovery.

**Why.** Silence from a router or collector means loss of visibility, not proof that a link
came back up or that traffic dropped to zero. Treating missing data as healthy would hide
real outages behind green status indicators.

**Trade-off.** Active outages stay listed as unobserved throughout a collector outage or
stale feed until live telemetry confirms recovery (or until a covered miss ages out after
7 days as `not_observed`), and rate fields display as blank rather than estimated values.

## 5. The rate tracker refuses to invent a rate across a reset, a gap, or a clock step

**Decision.** NetStateX computes per-counter rates only between two trustworthy samples.
The first sample sets a baseline with no rate; a counter decrease (including 32-bit wraps),
a gap beyond the allowed maximum without a held timestamp, or a backward clock step with a
changed value all re-baseline and output no rate. Samples arriving too close together fold,
and repeated `(value, timestamp)` pairs on cached-counter devices (IOS XR) fold instead of
reading as zero.

**Why.** Without those guards, counter resets, reconnects, slow caches, and clock jumps
turn into fake traffic spikes or misleading zero dips in graphs and alerts.

**Trade-off.** New interfaces, restarted collectors, and post-reset intervals show no rate
for at least one sample period, and idle Junos ports that never carry traffic remain in
`INITIALIZING` state. On last-change-timestamp devices (EOS), repeated frozen pairs mean
zero traffic and hold the baseline, so a later change averages over the whole quiet span.

## 6. Limits on concurrent device queries; viewers share discovery work

**Decision.** On the server, live NAPALM calls are capped at 8 in flight by default (extra
callers wait up to 10 seconds before receiving HTTP 429), and background LLDP sweeps run
once per site with 2 lanes regardless of how many viewers ask. In the browser, fallback
`get_interfaces` calls for undescribed leaves are capped at 2 at a time per tab and retry
busy responses after 5 seconds.

**Why.** Each NAPALM call opens a live SSH session through NetBox (roughly 25 seconds per
device on real hardware). Letting every tab query devices directly would pile up SSH
sessions and overload both NetBox and the switches.

**Trade-off.** Cold sites take longer to discover while queued, requests past the cap fail
with HTTP 429 until retried, and closing a tab does not cancel an SSH session that NetBox
has already started.

## 7. 3D in the browser, no plugin and no desktop client

**Decision.** The visualization is a standard web application built with React, Leaflet,
and Three.js (via React Three Fiber), with the 3D scene loaded only when a user opens a
site.

**Why.** Anyone with a modern browser and access to the URL can zoom from the world map
into a rack unit without installing native software or keeping desktop packages updated
across operating systems.

**Trade-off.** 3D performance depends on the user's browser and GPU support for WebGL, the
scene code is heavier than a flat dashboard (even after lazy loading), and browser security
constraints require credentials and tokens to stay server-side behind HTTP APIs.

## 8. A disk cache so a restart does not hammer the inventory

**Decision.** The server cache writes entries through atomically to disk (namespaced by
normalized backend URL, Infrahub branch, or merged-source identity, and tagged with a
cache schema version) and hydrates them back into memory on startup. Persistence errors are
swallowed so they never fail a request.

**Why.** Cold-fetching a site can take 30 to 75 seconds. Hydrating expired records lets a
restarted server answer immediately with stale data while refreshing in the background,
instead of stalling users and firing a burst of GraphQL queries at NetBox or Infrahub.

**Trade-off.** Immediately after a restart, views may briefly show data from before the
restart until background refresh finishes. The server needs writable disk space for the
cache, and changing a cached record shape requires bumping the cache version so old files
are ignored.
