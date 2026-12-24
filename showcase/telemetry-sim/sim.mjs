// Showcase-only stand-in for a live-telemetry collector: serves the two read-only endpoints net3d's
// collector client reads, for the switches and routers net3d itself serves, with rates from model.mjs.
// Stdlib only; showcase/ is outside the Docker build context, so this never reaches the net3d image.
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import {
  alarmsAt,
  backboneLinkStateAt,
  bfdSessionsFor,
  bgpFor,
  buildInventory,
  circuitRanks,
  deviceFactsAt,
  deviceMetaOf,
  eventsAt,
  evpnAt,
  forwardingAt,
  hardwareAt,
  interfacesAt,
  isCoreDevice,
  isFabricSwitch,
  isisAdjacenciesAt,
  isOobDevice,
  MONITORED_ROLES,
  ntpAt,
  occasionalErrorsAt,
  opticsAt,
  pipelineAt,
  protocolsFor,
  qosAt,
  resourcesAt,
  vxlanAt,
} from './model.mjs'

const warn = (err) => console.warn(`telemetry-sim: ${err.message}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ponytail: no NET3D_API_TOKEN support (showcase and demo leave it unset); send a bearer header here if one ever needs it
const getJson = async (url) => {
  // longer than net3d's own 120 s upstream timeout, so a cold site load is waited for, not counted as failed
  const res = await fetch(url, { signal: AbortSignal.timeout(130_000) })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res.json()
}

const decode = (segment) => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return '' // malformed %-escape: no such device (an uncaught URIError would kill the process)
  }
}

/** Every site's detail from every net3d URL, two requests in flight per URL, plus how many calls failed. */
async function discover(net3dUrls) {
  const sites = []
  let failed = 0
  const get = (url) =>
    getJson(url).catch((err) => {
      warn(err)
      failed++
      return null
    })
  for (const base of net3dUrls) {
    const list = (await get(`${base}/api/sites`)) ?? []
    let next = 0
    const worker = async () => {
      while (next < list.length) {
        const site = list[next++]
        const detail = await get(`${base}/api/sites/${encodeURIComponent(site.name)}`)
        if (detail) sites.push({ name: site.name, lon: site.longitude ?? 0, detail })
      }
    }
    await Promise.all([worker(), worker()])
  }
  return { sites, failed }
}

/**
 * Extract only the fields protocolsFor/buildInventory/deviceMetaOf need from a site's detail.
 * Drops the full SiteDetail after extraction to save memory.
 */
const extractMinimal = ({ name, lon, detail }) => ({
  name,
  lon,
  detail: {
    racks: detail.racks.map((r) => ({
      name: r.name,
      devices: r.devices.map(({ name, roleName, model, manufacturer }) => ({ name, roleName, model, manufacturer })),
    })),
    cables: detail.cables,
  },
})

const SEMANTIC_METRICS_CATALOG = [
  { name: 'interface.rx_bps', domain: 'interface', kind: 'gauge', unit: 'bps', description: 'Received bits per second, derived from in-octets' },
  { name: 'interface.tx_bps', domain: 'interface', kind: 'gauge', unit: 'bps', description: 'Transmitted bits per second, derived from out-octets' },
  { name: 'interface.oper_state', domain: 'interface', kind: 'gauge', unit: 'state', description: 'Interface operational state (1=UP, 0=not UP)' },
  { name: 'bgp.neighbor', domain: 'bgp', kind: 'object', unit: 'bgp', description: 'BGP session state, transitions, queues, and per-AFI prefixes' },
  { name: 'lldp.neighbor', domain: 'lldp', kind: 'object', unit: 'neigh', description: 'LLDP neighbor identity and unstable flag' },
  { name: 'optics.transceiver', domain: 'optics', kind: 'object', unit: 'dom', description: 'Transceiver presence, temperature, DOM alarms, and FEC' },
  { name: 'isis.adjacency', domain: 'isis', kind: 'object', unit: 'isis', description: 'IS-IS adjacency state and level' },
  { name: 'ospf.adjacency', domain: 'ospf', kind: 'object', unit: 'ospf', description: 'OSPFv2 adjacency state and area' },
  { name: 'bfd.session', domain: 'bfd', kind: 'object', unit: 'bfd', description: 'BFD session state and failure transitions' },
  { name: 'hardware.psu', domain: 'hardware', kind: 'object', unit: 'psu', description: 'PSU operational status, power draw, and faults' },
  { name: 'resources.cpu', domain: 'resources', kind: 'object', unit: '%', description: 'Device CPU and memory utilization' },
  { name: 'alarms.alarm', domain: 'alarms', kind: 'object', unit: 'alarm', description: 'Active system alarms by severity' },
  { name: 'ntp.state', domain: 'ntp', kind: 'object', unit: 'ntp', description: 'NTP sync state, stratum, and clock offset' },
  { name: 'qos.queue', domain: 'qos', kind: 'object', unit: 'packets', description: 'Output queue drops, WRED/ECN, and buffer depth' },
  { name: 'qos.pfc', domain: 'qos', kind: 'object', unit: 'packets', description: 'Per-priority PFC pause frames and watchdog storms' },
  { name: 'pipeline.drops', domain: 'pipeline', kind: 'object', unit: 'packets', description: 'Allowlisted ASIC/NPU pipeline drop and hardware error counters' },
  { name: 'pipeline.resources', domain: 'pipeline', kind: 'object', unit: '%', description: 'ASIC/NPU hardware table and memory pool utilization' },
  { name: 'forwarding.vrf', domain: 'forwarding', kind: 'object', unit: 'vrf', description: 'Network-instance VRF inventory and enabled state' },
  { name: 'forwarding.summary', domain: 'forwarding', kind: 'object', unit: 'summary', description: 'AFT sync state, route/next-hop summaries, and FIB anomalies' },
  { name: 'evpn.instance', domain: 'evpn', kind: 'object', unit: 'evpn', description: 'EVPN instance (EVI) VNI, VLAN, VRF, RD, and route-target inventory' },
  { name: 'evpn.esi', domain: 'evpn', kind: 'object', unit: 'esi', description: 'EVPN multihoming Ethernet Segment Identifier state and DF role' },
  { name: 'vxlan.tunnel', domain: 'vxlan', kind: 'object', unit: 'vxlan', description: 'VXLAN VTI tunnel oper state, source interface, and UDP port' },
  { name: 'vxlan.vni', domain: 'vxlan', kind: 'object', unit: 'vni', description: 'VXLAN L2/L3 VNI mapping state and flood list size' },
]

function buildLldpRowsFromLinks(links) {
  const out = []
  for (const l of links) {
    if (l.state === 'REMOVED') continue
    if (l.a?.device && l.a?.interface && l.b) {
      out.push({
        device: l.a.device,
        local_interface: l.a.interface,
        remote_system_name: l.b.device ?? l.b.system_name ?? null,
        remote_chassis_id: l.b.chassis_id ?? '00:00:00:00:00:00',
        remote_port_id: l.b.interface ?? l.b.port_id ?? '',
        neighbor_state: 'PRESENT',
        unstable: false,
      })
    }
    if (l.b?.device && l.b?.interface && l.a) {
      out.push({
        device: l.b.device,
        local_interface: l.b.interface,
        remote_system_name: l.a.device ?? l.a.system_name ?? null,
        remote_chassis_id: l.a.chassis_id ?? '00:00:00:00:00:00',
        remote_port_id: l.a.interface ?? l.a.port_id ?? '',
        neighbor_state: 'PRESENT',
        unstable: false,
      })
    }
  }
  return out
}

const SIM_VERSION = 'sim-0.2.0'

const escLabel = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')

/** What the pretend collector says about its own process, for /metrics and /api/v1/stats alike. */
function selfStatsAt(inv, startedAtSec, nowMs) {
  const uptimeSec = Math.max(1, Math.floor(nowMs / 1000 - startedAtSec))
  const MB = 1024 * 1024
  return {
    process: { start_time_seconds: startedAtSec, rss_bytes: 180 * MB, virtual_bytes: 512 * MB, cpu_seconds_total: uptimeSec * 0.15, open_fds: 128, max_fds: 65536 },
    runtime: {
      heap_alloc_bytes: 72 * MB,
      heap_inuse_bytes: 96 * MB,
      heap_sys_bytes: 128 * MB,
      goroutines: 64 + inv.size * 4,
      threads: 8,
      gc_count: Math.max(1, Math.floor(uptimeSec / 5)),
      gc_avg_pause_ms: 0.6,
    },
    telemetry: {
      updates_total: uptimeSec * Math.max(1, inv.size) * 25,
      decode_errors_total: 0,
      unmapped_total: uptimeSec * 4,
      prefiltered_total: uptimeSec * Math.max(1, inv.size) * 120,
      websocket_clients: 1,
      reconnects_total: 0,
    },
  }
}

/**
 * GET /api/v1/stats: the totals net3d's status page needs. Without it net3d reads all of /metrics (60 MB for
 * 2,400 devices) every minute. Computed in slices, so that other requests are answered meanwhile.
 * @param counts - rows per domain that are not counted from the inventory
 */
export async function collectorStatsAt(inv, startedAtSec, nowMs, linkStateOf, counts) {
  const by_device = {}
  const entity_counts = { interface: 0, optics: 0, ...counts }
  let n = 0
  for (const device of inv.keys()) {
    if (++n % 50 === 0) await new Promise((resolve) => setImmediate(resolve))
    const rows = interfacesAt(inv, device, nowMs, linkStateOf)
    const optics = opticsAt(inv, device, nowMs)
    const sum = (key) => rows.reduce((total, r) => total + (r[key] ?? 0), 0)
    const lags = rows.filter((r) => r.lacp) // one bundle per device
    by_device[device] = {
      if_total: rows.length,
      if_oper_up: rows.filter((r) => (r.oper_state ?? 'UP') === 'UP').length,
      if_stale: rows.filter((r) => r.telemetry_state === 'STALE').length,
      rx_bps: sum('rx_bps'),
      tx_bps: sum('tx_bps'),
      capacity_bps: sum('capacity_bps'),
      rx_pps: sum('rx_pps'),
      tx_pps: sum('tx_pps'),
      lag_total: lags.length ? 1 : 0,
      lag_degraded: lags.some((r) => r.lacp.sync_state !== 'IN_SYNC') ? 1 : 0,
      fcs_active_ports: rows.filter((r) => r.rx_fcs_errors_rate > 0).length,
      error_sum: sum('rx_errors') + sum('tx_errors'),
      discard_sum: sum('rx_discards') + sum('tx_discards'),
      optics_present: optics.length,
      optics_max_temp_c: optics.length ? Math.max(...optics.map((o) => o.temperature_c)) : null,
    }
    entity_counts.interface += rows.length
    entity_counts.optics += optics.length
  }
  return {
    version: SIM_VERSION,
    collected_at: new Date(nowMs).toISOString(),
    ...selfStatsAt(inv, startedAtSec, nowMs),
    devices: { total: inv.size, live: inv.size, stale: 0, unknown: 0 },
    entity_counts,
    by_device,
  }
}

function renderSimPromMetrics(inv, startedAtSec, nowMs, linkStateOf, ospfAdjacencies = [], { evpnEnabled = true, vxlanEnabled = true } = {}) {
  const self = selfStatsAt(inv, startedAtSec, nowMs)
  const lines = [
    `process_start_time_seconds ${startedAtSec}`,
    `process_resident_memory_bytes ${self.process.rss_bytes}`,
    `process_virtual_memory_bytes ${self.process.virtual_bytes}`,
    `process_open_fds ${self.process.open_fds}`,
    `process_max_fds ${self.process.max_fds}`,
    `process_cpu_seconds_total ${self.process.cpu_seconds_total.toFixed(3)}`,
    `go_goroutines ${self.runtime.goroutines}`,
    `go_threads ${self.runtime.threads}`,
    `go_memstats_heap_alloc_bytes ${self.runtime.heap_alloc_bytes}`,
    `go_memstats_heap_inuse_bytes ${self.runtime.heap_inuse_bytes}`,
    `go_memstats_heap_sys_bytes ${self.runtime.heap_sys_bytes}`,
    `go_gc_duration_seconds_count ${self.runtime.gc_count}`,
    `go_gc_duration_seconds_sum ${((self.runtime.gc_count * self.runtime.gc_avg_pause_ms) / 1000).toFixed(6)}`,
    `netstatex_telemetry_updates_total ${self.telemetry.updates_total}`,
    `netstatex_telemetry_decode_errors_total 0`,
    `netstatex_telemetry_unmapped_total ${self.telemetry.unmapped_total}`,
    `netstatex_telemetry_prefiltered_total ${self.telemetry.prefiltered_total}`,
    `netstatex_ws_clients 1`,
  ]
  for (const dev of inv.keys()) {
    const d = escLabel(dev)
    const ifaces = interfacesAt(inv, dev, nowMs, linkStateOf) ?? []
    for (const row of ifaces) {
      const ifn = escLabel(row.interface)
      const labels = `device="${d}",interface="${ifn}"`
      const isUp = (row.oper_state ?? 'UP').toUpperCase() === 'UP' ? 1 : 0
      const isLive = row.telemetry_state === 'STALE' ? 0 : 1
      lines.push(`network_interface_oper_state{${labels}} ${isUp}`)
      lines.push(`network_interface_telemetry_live{${labels}} ${isLive}`)
      if (typeof row.rx_bps === 'number') lines.push(`network_interface_rx_bps{${labels}} ${row.rx_bps}`)
      if (typeof row.tx_bps === 'number') lines.push(`network_interface_tx_bps{${labels}} ${row.tx_bps}`)
      if (typeof row.capacity_bps === 'number') lines.push(`network_interface_capacity_bps{${labels}} ${row.capacity_bps}`)
      if (typeof row.rx_pps === 'number') lines.push(`network_interface_rx_pps{${labels}} ${row.rx_pps}`)
      if (typeof row.tx_pps === 'number') lines.push(`network_interface_tx_pps{${labels}} ${row.tx_pps}`)
      if (typeof row.rx_fcs_errors_rate === 'number') {
        lines.push(`network_interface_rx_fcs_errors_per_second{${labels}} ${row.rx_fcs_errors_rate}`)
      }
      if (typeof row.rx_errors === 'number') lines.push(`network_interface_rx_errors_total{${labels}} ${row.rx_errors}`)
      if (typeof row.tx_errors === 'number') lines.push(`network_interface_tx_errors_total{${labels}} ${row.tx_errors}`)
    }
    const optics = opticsAt(inv, dev, nowMs) ?? []
    for (const o of optics) {
      const ifn = escLabel(o.interface)
      const labels = `device="${d}",interface="${ifn}"`
      lines.push(`network_optics_present{${labels}} ${o.present === false ? 0 : 1}`)
      if (typeof o.temperature_c === 'number') lines.push(`network_optics_temperature_celsius{${labels}} ${o.temperature_c}`)
      const channels = Array.isArray(o.channels) ? o.channels : []
      if (channels.some((c) => c.rx_los)) lines.push(`network_optics_rx_los{${labels}} 1`)
      if (channels.some((c) => c.tx_fault)) lines.push(`network_optics_tx_fault{${labels}} 1`)
    }
  }
  for (const q of qosAt(inv, nowMs)) {
    const d = escLabel(q.device)
    for (const row of q.queues) {
      const ql = `device="${d}",interface="${escLabel(row.interface)}",queue="${escLabel(row.queue)}"`
      if (typeof row.dropped_pkts === 'number') lines.push(`network_qos_queue_dropped_packets_total{${ql}} ${row.dropped_pkts}`)
      if (typeof row.dropped_pps === 'number') lines.push(`network_qos_queue_dropped_packets_per_second{${ql}} ${row.dropped_pps}`)
    }
  }
  for (const p of pipelineAt(inv, nowMs)) {
    const d = escLabel(p.device)
    for (const c of p.components) {
      const comp = escLabel(c.component)
      for (const dr of c.drops) {
        if (typeof dr.count === 'number') {
          lines.push(`network_pipeline_drops_total{device="${d}",component="${comp}",reason="${escLabel(dr.reason)}"} ${dr.count}`)
        }
      }
      for (const r of c.resources) {
        if (typeof r.utilization_pct === 'number') {
          lines.push(`network_pipeline_resource_utilization_ratio{device="${d}",component="${comp}",resource="${escLabel(r.resource)}"} ${(r.utilization_pct / 100).toFixed(4)}`)
        }
      }
    }
  }
  for (const f of forwardingAt(inv, nowMs)) {
    const d = escLabel(f.device)
    lines.push(`network_forwarding_vrf_count{device="${d}"} ${f.vrf_count}`)
    if (typeof f.fib_anomalies === 'number') lines.push(`network_forwarding_fib_anomalies{device="${d}"} ${f.fib_anomalies}`)
  }
  if (evpnEnabled) {
    for (const e of evpnAt(inv, nowMs)) {
      const d = escLabel(e.device)
      lines.push(`network_evpn_instances_total{device="${d}"} ${e.evi_count}`)
      for (const esi of e.esis) {
        lines.push(`network_evpn_esi_up{device="${d}",esi="${escLabel(esi.esi)}",interface="${escLabel(esi.interface ?? '')}"} ${esi.oper_state === 'UP' ? 1 : 0}`)
      }
    }
  }
  if (vxlanEnabled) {
    for (const v of vxlanAt(inv, nowMs)) {
      const d = escLabel(v.device)
      lines.push(`network_vxlan_interface_up{device="${d}",interface="${escLabel(v.interface)}"} ${v.oper_state === 'UP' ? 1 : 0}`)
      lines.push(`network_vxlan_vni_count{device="${d}",type="l2"} ${v.l2_vni_count}`)
      lines.push(`network_vxlan_vni_count{device="${d}",type="l3"} ${v.l3_vni_count}`)
      lines.push(`network_vxlan_remote_vteps{device="${d}"} ${v.remote_vtep_count}`)
    }
  }
  for (const a of ospfAdjacencies) {
    const d = escLabel(a.device)
    lines.push(`network_ospf_adjacency_up{device="${d}",interface="${escLabel(a.interface)}",area="${escLabel(a.area)}",neighbor_router_id="${escLabel(a.neighbor_router_id)}"} ${a.state === 'FULL' ? 1 : 0}`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * Discover until net3d yields a monitored device, then serve the collector contract. Rediscover every
 * refreshMs; after an incomplete round (any failed call) retry sooner, backing off from retryMs to 60 s,
 * so a site whose first load failed is not left without live data until the next full refresh.
 * @param opts.lsdbEnabled - if false, /isis/topology returns empty, adjacencies have null hostnames
 * @param opts.ospfEnabled - if false, /ospf/adjacencies returns 404
 * @param opts.evpnEnabled - if false, /evpn endpoints return 404
 * @param opts.vxlanEnabled - if false, /vxlan endpoints return 404
 * @param opts.monitoredRoles - Set of role names to consider monitored (default: from env or MONITORED_ROLES)
 */
export async function start({ net3dUrls, host = '127.0.0.1', port = 8090, refreshMs = 600_000, retryMs = 2_000, lsdbEnabled = true, ospfEnabled = true, evpnEnabled = true, vxlanEnabled = true, monitoredRoles = null }) {
  const startedAtSec = Math.floor(Date.now() / 1000)
  let inv = new Map()
  // Pre-stringified protocol responses (avoid re-stringifying ~16 MB on every request)
  let protocolsJson = { links: '[]', lldp: '[]', isisTopology: '{"sources":[],"nodes":[],"links":[]}', ospfAdjacencies: '[]', bgpNeighbors: '[]', bgpPeerGroups: '[]' }
  let deviceMeta = new Map()
  let rowCounts = {} // rows per protocol domain, for /api/v1/stats
  let ranks = new Map()
  const rankOf = (device, name) => ranks.get(inv.get(device)?.get(name)?.cid)
  /** The failure timetable at one instant, as interfacesAt and isisAdjacenciesAt ask for it. */
  const linkStatesAt = (tMs) => (device, name) => {
    const rank = rankOf(device, name)
    return rank === undefined ? 'up' : backboneLinkStateAt(rank, ranks.size, tMs)
  }
  let lastIsisAdjacencies = []
  let lastOspfAdjacencies = []
  // Minimal site data: only fields protocolsFor/buildInventory need (saves ~90% of memory)
  let lastGoodSites = []
  let backoff = retryMs
  /** One discovery round; resolves to the delay before the next one. */
  const refresh = async () => {
    let failed = 1
    try {
      const found = await discover(net3dUrls)
      const roles = monitoredRoles ?? MONITORED_ROLES
      // Merge site details for protocolsFor (keyed by site name), extracting only minimal fields
      const siteMap = new Map(lastGoodSites.map((s) => [s.name, s]))
      for (const s of found.sites) siteMap.set(s.name, extractMinimal(s))
      lastGoodSites = [...siteMap.values()]
      // merge, never replace: a site that failed this round keeps serving its last good devices
      // ponytail: devices are never dropped; restart the sim after reseeding a smaller fabric
      inv = new Map([...inv, ...buildInventory(found.sites, roles, lastGoodSites)])
      deviceMeta = deviceMetaOf(lastGoodSites)
      const protocols = protocolsFor(lastGoodSites, { lsdb: lsdbEnabled, ospf: ospfEnabled }, roles)
      const bgp = bgpFor(lastGoodSites, roles)
      lastIsisAdjacencies = protocols.isisAdjacencies
      lastOspfAdjacencies = ospfEnabled ? protocols.ospfAdjacencies : []
      const lldp = buildLldpRowsFromLinks(protocols.links)
      rowCounts = {
        lldp: lldp.length,
        isis: lastIsisAdjacencies.length,
        ospf: lastOspfAdjacencies.length,
        bgp: bgp.bgpNeighbors.length,
        bfd: bfdSessionsFor(lastGoodSites, 0, roles).length,
      }
      // Pre-stringify once per refresh to avoid ~16 MB stringify per request
      protocolsJson = {
        links: JSON.stringify(protocols.links),
        lldp: JSON.stringify(lldp),
        isisTopology: JSON.stringify(protocols.isisTopology),
        ospfAdjacencies: JSON.stringify(protocols.ospfAdjacencies),
        bgpNeighbors: JSON.stringify(bgp.bgpNeighbors),
        bgpPeerGroups: JSON.stringify(bgp.bgpPeerGroups),
      }
      failed = found.failed
      // Ranks need the full circuit list: a half-loaded one would fail other circuits than the timetable's
      if (!failed) ranks = circuitRanks(inv)
    } catch (err) {
      warn(err) // malformed payload: keep serving what we have
    }
    if (!failed && inv.size) {
      backoff = retryMs
      return refreshMs
    }
    const wait = backoff
    backoff = Math.min(backoff * 2, 60_000)
    console.warn(`telemetry-sim: incomplete discovery from ${net3dUrls.join(', ')} (${inv.size} devices so far), retrying in ${wait} ms`)
    return wait
  }
  // Listen only once there is something to serve: net3d turns an empty device list into "no monitored
  // device at this site", and the browser then stops polling that site.
  let wait = await refresh()
  while (!inv.size) {
    await sleep(wait)
    wait = await refresh()
  }

  const server = createServer((req, res) => {
    // ponytail: net3d only sends GET; any method gets the same answer
    const path = req.url.split('?')[0]
    if (path === '/metrics') {
      res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      res.writeHead(200)
      res.end(renderSimPromMetrics(inv, startedAtSec, Date.now(), linkStatesAt(Date.now()), lastOspfAdjacencies, { evpnEnabled, vxlanEnabled }))
      return
    }
    const devDomainMatch = /^\/api\/v1\/devices\/([^/]+)\/(interfaces|optics|alarms|resources|ntp|qos|pipeline|forwarding|evpn|vxlan)$/.exec(path)
    const devIfaceQosMatch = /^\/api\/v1\/devices\/([^/]+)\/interfaces\/([^/]+)\/qos$/.exec(path)
    res.setHeader('Content-Type', 'application/json')
    if (path === '/api/v1/health' || path === '/health') {
      res.writeHead(200)
      res.end(
        JSON.stringify({
          status: 'ok',
          version: SIM_VERSION,
          devices_total: inv.size,
          devices_live: inv.size,
          devices_stale: 0,
          devices_unknown: 0,
        }),
      )
      return
    }
    if (path === '/api/v1/stats') {
      const now = Date.now()
      const fabric = [...inv.keys()].filter(isFabricSwitch).length
      const counts = {
        ...rowCounts,
        ...Object.fromEntries(['hardware', 'resources', 'ntp', 'qos', 'pipeline', 'forwarding'].map((d) => [d, inv.size])),
        alarms: alarmsAt(inv, now).length,
        evpn: evpnEnabled ? fabric : 0,
        vxlan: vxlanEnabled ? fabric : 0,
      }
      collectorStatsAt(inv, startedAtSec, now, linkStatesAt(now), counts).then(
        (stats) => {
          res.writeHead(200)
          res.end(JSON.stringify(stats))
        },
        (err) => {
          warn(err)
          res.writeHead(500)
          res.end('{"error":{"code":"INTERNAL"}}')
        },
      )
      return
    }
    if (path === '/api/v1/metrics') {
      res.writeHead(200)
      res.end(JSON.stringify(SEMANTIC_METRICS_CATALOG))
      return
    }
    if (path === '/api/v1/lldp' || path === '/lldp') {
      res.writeHead(200)
      res.end(protocolsJson.lldp)
      return
    }
    // Pre-stringified protocol responses (avoid re-stringifying ~16 MB on every request)
    if (path === '/api/v1/links' || path === '/links') {
      res.writeHead(200)
      res.end(protocolsJson.links)
      return
    }
    if (path === '/api/v1/isis/adjacencies' || path === '/isis/adjacencies') {
      res.writeHead(200)
      res.end(JSON.stringify(isisAdjacenciesAt(lastIsisAdjacencies, Date.now(), linkStatesAt(Date.now()))))
      return
    }
    if (path === '/api/v1/isis/topology' || path === '/isis/topology') {
      res.writeHead(200)
      res.end(protocolsJson.isisTopology)
      return
    }
    if (path === '/api/v1/ospf/adjacencies' || path === '/ospf/adjacencies') {
      if (!ospfEnabled) {
        res.writeHead(404)
        res.end('{"error":{"code":"NOT_FOUND"}}')
      } else {
        res.writeHead(200)
        res.end(protocolsJson.ospfAdjacencies)
      }
      return
    }
    if (path === '/api/v1/bgp/neighbors' || path === '/bgp/neighbors') {
      res.writeHead(200)
      res.end(protocolsJson.bgpNeighbors)
      return
    }
    if (path === '/api/v1/bgp/peer-groups' || path === '/bgp/peer-groups') {
      res.writeHead(200)
      res.end(protocolsJson.bgpPeerGroups)
      return
    }
    if (path === '/prom/api/v1/query' || path === '/prom/api/v1/query_range') {
      const url = new URL(req.url, 'http://localhost')
      const q = url.searchParams.get('query') ?? ''
      if (path === '/prom/api/v1/query') {
        const now = Math.floor(Date.now() / 1000)
        const sample = (metric, value) => ({ metric, value: [now, String(value)] })
        let result = []
        if (q.startsWith('count by (device) (network_interface_rx_bytes_total)')) {
          result = [...inv.keys()].map((device) => sample({ device }, 1))
        } else if (q.startsWith('network_device_power_watts')) {
          result = hardwareAt(inv, now * 1000).map((h) => sample({ device: h.device }, h.total_power_w))
        } else if (q.startsWith('network_psu_power_watts')) {
          result = hardwareAt(inv, now * 1000).flatMap((h) =>
            h.psus.filter((p) => p.output_power_w > 0).map((p) => sample({ device: h.device, psu: p.name }, p.output_power_w)),
          )
        }
        res.writeHead(200)
        res.end(JSON.stringify({ status: 'success', data: { resultType: 'vector', result } }))
        return
      }
      const parseMatcher = (label) => {
        const reMatch = new RegExp(`${label}=~"((?:\\\\.|[^"\\\\])*)"`).exec(q)
        if (reMatch) {
          let pattern = reMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\')
          let flags = ''
          if (pattern.startsWith('(?i)')) {
            pattern = pattern.slice(4)
            flags = 'i'
          }
          try {
            const rx = new RegExp(pattern, flags)
            return (val) => rx.test(val)
          } catch {
            return () => false
          }
        }
        const eqMatch = new RegExp(`${label}="((?:\\\\.|[^"\\\\])*)"`).exec(q)
        if (eqMatch) {
          const want = eqMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').toLowerCase()
          return (val) => val.toLowerCase() === want
        }
        return null
      }
      const matchDev = parseMatcher('device')
      const matchIf = parseMatcher('interface')
      const start = Number(url.searchParams.get('start') ?? 0)
      const end = Number(url.searchParams.get('end') ?? 0)
      const step = Math.max(1, Number(url.searchParams.get('step') ?? 300))
      const result = []
      const maxSteps = 400
      const actualStep = Math.max(step, Math.ceil((end - start) / maxSteps))
      if (q.includes('network_device_power_watts') && matchDev && end >= start) {
        const values = []
        // match once, not at every step: the pattern names each device of a site
        const asked = new Map([...inv].filter(([device]) => matchDev(device)))
        for (let ts = start; ts <= end; ts += actualStep) {
          const watts = hardwareAt(asked, ts * 1000).reduce((sum, h) => sum + h.total_power_w, 0)
          if (watts > 0) values.push([ts, String(watts)])
        }
        if (values.length > 0) result.push({ metric: {}, values })
      } else if (matchDev && matchIf && end >= start) {
        const isRx = q.includes('network_interface_rx_bytes_total')
        const isTx = q.includes('network_interface_tx_bytes_total')
        // Steps of an hour always land in the minute the flapping circuit is down; look beside that minute
        const besideFlapMs = actualStep > 60 ? 90_000 : 0
        const matchedDevs = [...inv.keys()].filter(matchDev)
        for (const dev of matchedDevs) {
          const firstRows = interfacesAt(inv, dev, start * 1000)
          const matchedIfaces = firstRows.filter((r) => matchIf(r.interface)).map((r) => r.interface)
          if (matchedIfaces.length === 0) continue
          const byIface = new Map(matchedIfaces.map((ifn) => [ifn, []]))
          for (let ts = start; ts <= end; ts += actualStep) {
            const rows = interfacesAt(inv, dev, ts * 1000, linkStatesAt(ts * 1000 + besideFlapMs))
            for (const row of rows) {
              const bucket = byIface.get(row.interface)
              if (!bucket) continue
              const v = isRx ? (row.rx_bps ?? 0) : isTx ? (row.tx_bps ?? 0) : 0
              bucket.push([ts, String(v)])
            }
          }
          for (const [ifn, values] of byIface) {
            if (values.length > 0) {
              result.push({ metric: { device: dev, interface: ifn }, values })
            }
          }
        }
      }
      res.writeHead(200)
      res.end(
        JSON.stringify({
          status: 'success',
          data: { resultType: 'matrix', result },
        }),
      )
      return
    }
    // Dynamic responses (small, ok to stringify per request)
    let body
    let status = 200
    const now = Date.now()
    if (path === '/api/v1/devices') {
      body = [...inv.keys()].map((name) => {
        const isCore = isCoreDevice(name)
        const isOob = isOobDevice(name)
        const isFabric = isFabricSwitch(name)
        return {
          name,
          platform: isCore ? 'juniper-junos-evo' : 'arista-eos',
          facts: deviceFactsAt(name, now, deviceMeta.get(name)),
          telemetry: {
            interface: { state: 'LIVE' },
            lldp: { state: 'LIVE' },
            optics: { state: 'LIVE' },
            system: { state: 'LIVE' },
            hardware: { state: 'LIVE' },
            bfd: { state: 'LIVE' },
            alarms: { state: 'LIVE' },
            resources: { state: 'LIVE' },
            ntp: { state: 'LIVE' },
            qos: { state: 'LIVE' },
            pipeline: { state: 'LIVE' },
            forwarding: { state: 'LIVE' },
            ...(isCore ? { isis: { state: 'LIVE' } } : {}),
            ...(!isOob
              ? {
                  ...(ospfEnabled ? { ospf: { state: 'LIVE' } } : {}),
                  bgp: { state: 'LIVE' },
                }
              : {}),
            ...(isFabric && evpnEnabled ? { evpn: { state: 'LIVE' } } : {}),
            ...(isFabric && vxlanEnabled ? { vxlan: { state: 'LIVE' } } : {}),
          },
        }
      })
    } else if (path === '/api/v1/bfd/sessions' || path === '/bfd/sessions') {
      body = bfdSessionsFor(lastGoodSites, now, monitoredRoles ?? MONITORED_ROLES)
    } else if (path === '/api/v1/events' || path === '/events') {
      const url = new URL(req.url, 'http://localhost')
      const page = eventsAt(lastGoodSites, now, monitoredRoles ?? MONITORED_ROLES)
      const since = Number(url.searchParams.get('since') ?? 0)
      const devFilter = url.searchParams.get('device')
      const limitParam = Number(url.searchParams.get('limit') ?? 0)
      let events = page.events
      if (Number.isFinite(since) && since > 0) events = events.filter((e) => e.seq > since)
      if (devFilter) events = events.filter((e) => e.device === devFilter)
      if (Number.isFinite(limitParam) && limitParam > 0) events = events.slice(-Math.min(200, Math.floor(limitParam)))
      body = { ...page, events }
    } else if (path === '/api/v1/hardware' || path === '/hardware') {
      body = hardwareAt(inv, now)
    } else if (path === '/api/v1/optics' || path === '/optics') {
      body = [...inv.keys()].flatMap((name) => opticsAt(inv, name, now) ?? [])
    } else if (path === '/api/v1/alarms' || path === '/alarms') {
      body = alarmsAt(inv, now)
    } else if (path === '/api/v1/resources' || path === '/resources') {
      body = resourcesAt(inv, now)
    } else if (path === '/api/v1/ntp' || path === '/ntp') {
      body = ntpAt(inv, now)
    } else if (path === '/api/v1/qos' || path === '/qos') {
      const dropsOnly = new URL(req.url, 'http://localhost').searchParams.get('drops_only') === 'true'
      const all = qosAt(inv, now)
      body = dropsOnly
        ? all.map((d) => ({
            ...d,
            queues: d.queues.filter(
              (q) =>
                (q.dropped_pkts ?? 0) > 0 ||
                (q.dropped_octets ?? 0) > 0 ||
                (q.wred_dropped_pkts ?? 0) > 0 ||
                (q.ecn_marked_pkts ?? 0) > 0 ||
                (q.dropped_pps ?? 0) > 0,
            ),
            pfc: d.pfc.filter(
              (p) =>
                (p.rx_pause_pkts ?? 0) > 0 ||
                (p.tx_pause_pkts ?? 0) > 0 ||
                (p.rx_pause_pps ?? 0) > 0 ||
                (p.tx_pause_pps ?? 0) > 0 ||
                (p.watchdog_detected ?? 0) > 0 ||
                (p.watchdog_restored ?? 0) > 0,
            ),
          }))
        : all
    } else if (path === '/api/v1/pipeline' || path === '/pipeline') {
      body = pipelineAt(inv, now)
    } else if (path === '/api/v1/forwarding' || path === '/forwarding') {
      body = forwardingAt(inv, now)
    } else if (path === '/api/v1/evpn' || path === '/evpn') {
      body = evpnEnabled ? evpnAt(inv, now) : null
    } else if (path === '/api/v1/vxlan' || path === '/vxlan') {
      body = vxlanEnabled ? vxlanAt(inv, now) : null
    } else if (devIfaceQosMatch) {
      const dev = decode(devIfaceQosMatch[1])
      const iface = decode(devIfaceQosMatch[2])
      const devQos = inv.has(dev) ? qosAt(inv, now).find((q) => q.device === dev) : null
      if (!devQos) {
        body = null
      } else {
        const queues = devQos.queues.filter((q) => q.interface === iface)
        const pfc = devQos.pfc.filter((p) => p.interface === iface)
        body =
          queues.length === 0 && pfc.length === 0
            ? null
            : {
                device: dev,
                interface: iface,
                queues,
                pfc,
              }
      }
    } else if (devDomainMatch) {
      const dev = decode(devDomainMatch[1])
      const domain = devDomainMatch[2]
      if (!inv.has(dev)) {
        body = null
      } else if (domain === 'interfaces') {
        // No ranks before every site has loaded: a count of 0 now would make the real total look like new errors
        const errorsOf = (device, name) => (ranks.size ? occasionalErrorsAt(rankOf(device, name), now) : null)
        body = interfacesAt(inv, dev, now, linkStatesAt(now), errorsOf)
      } else if (domain === 'optics') {
        body = opticsAt(inv, dev, now)
      } else if (domain === 'alarms') {
        body = alarmsAt(inv, now).filter((a) => a.device === dev)
      } else if (domain === 'resources') {
        body = resourcesAt(inv, now).find((r) => r.device === dev) ?? null
      } else if (domain === 'ntp') {
        body = ntpAt(inv, now).find((n) => n.device === dev) ?? null
      } else if (domain === 'qos') {
        body = qosAt(inv, now).find((q) => q.device === dev) ?? null
      } else if (domain === 'pipeline') {
        body = pipelineAt(inv, now).find((p) => p.device === dev) ?? null
      } else if (domain === 'forwarding') {
        body = forwardingAt(inv, now).find((f) => f.device === dev) ?? null
      } else if (domain === 'evpn') {
        body = evpnEnabled ? (evpnAt(inv, now).find((e) => e.device === dev) ?? null) : null
      } else if (domain === 'vxlan') {
        body = vxlanEnabled ? (vxlanAt(inv, now).find((v) => v.device === dev) ?? null) : null
      }
    } else {
      body = null
    }
    res.writeHead(body !== null ? status : 404)
    res.end(JSON.stringify(body ?? { error: { code: 'NOT_FOUND' } }))
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve))

  let closed = false
  let timer
  const schedule = (ms) => {
    timer = setTimeout(async () => {
      const next = await refresh()
      if (!closed) schedule(next)
    }, ms)
  }
  schedule(wait)
  const close = () => {
    closed = true
    clearTimeout(timer)
    return new Promise((resolve) => server.close(resolve))
  }
  return { server, close }
}

// `node showcase/telemetry-sim/sim.mjs` (pnpm sim:telemetry), configured by env — see README.md
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.on('SIGTERM', () => process.exit(0)) // as a container's PID 1, node would otherwise ignore SIGTERM
  const { NET3D_URLS = 'http://127.0.0.1:3001', HOST = '127.0.0.1', PORT = '8090', REFRESH_MS = '600000', SIM_LSDB, SIM_OSPF, SIM_EVPN, SIM_VXLAN, SIM_MONITORED } = process.env
  const net3dUrls = NET3D_URLS.split(',').map((u) => u.trim().replace(/\/+$/, '')).filter(Boolean)
  const lsdbEnabled = SIM_LSDB !== '0'
  const ospfEnabled = SIM_OSPF !== '0'
  const evpnEnabled = SIM_EVPN !== '0'
  const vxlanEnabled = SIM_VXLAN !== '0'
  const monitoredRoles = SIM_MONITORED ? new Set(SIM_MONITORED.split(',').map((r) => r.trim()).filter(Boolean)) : null
  await start({ net3dUrls, host: HOST, port: Number(PORT), refreshMs: Number(REFRESH_MS), lsdbEnabled, ospfEnabled, evpnEnabled, vxlanEnabled, monitoredRoles })
  console.log(`telemetry-sim: serving http://${HOST}:${PORT}/api/v1 for ${net3dUrls.join(', ')}`)
}
