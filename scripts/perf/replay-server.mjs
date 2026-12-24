#!/usr/bin/env node
/**
 * Static + CSP + gzip-5/brotli server for packages/web/dist,
 * with /api/* read-only proxy, record, and deterministic replay modes.
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DEFAULT_DIST = path.join(REPO_ROOT, 'packages/web/dist')

/** The Helmet CSP of packages/server/src/app.ts. */
export const PROD_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "font-src 'self' data:",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "img-src 'self' data: blob: https:",
  "object-src 'none'",
  "script-src 'self' blob:",
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  "worker-src 'self' blob:",
  "connect-src 'self' https:",
].join(';')

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
}

function isCompressible(mime) {
  return /^(text\/|application\/(javascript|json)|image\/svg\+xml)/.test(mime)
}

function normalizeCacheKey(urlPath) {
  const u = new URL(urlPath, 'http://localhost')
  return `${u.pathname}${u.search}`
}

function stripOptionalParams(urlPath) {
  const u = new URL(urlPath, 'http://localhost')
  u.searchParams.delete('compact')
  u.searchParams.delete('view')
  u.searchParams.delete('encoding')
  u.searchParams.delete('includeDevices')
  const qs = u.searchParams.toString()
  return qs ? `${u.pathname}?${qs}` : u.pathname
}

const LOGICAL_SUBIF_RE =
  /^(vlan|loopback|lo\d|irb|bme|vme|em\d|fxp|jsrv|dsc|esi|gre|ipip|lsi|mtun|pimd|pime|pip\d|tap|vtep|vxlan|null|cpu|pfh|fti|cb\d|lc\d|re\d|sp-)|\.[0-9]+$/i
const INLET_SENSOR_RE = /(inlet|intake|ambient|air[_\s-]?in|front[_\s-]?(air|temp))/i
const EXHAUST_SENSOR_RE = /(exhaust|outlet|rear)/i
const STANDBY_ROLES = new Set(['SECONDARY', 'BACKUP', 'STANDBY'])

function addSiteRef(refsMap, device, iface) {
  if (!device || !iface) return
  let set = refsMap.get(device)
  if (!set) {
    set = new Set()
    refsMap.set(device, set)
  }
  const low = String(iface).toLowerCase()
  set.add(low)
  const stripped = low.replace(/\/1$/, '')
  if (stripped !== low) set.add(stripped)
}

function collectRefsFromSiteJson(siteJson, refsMap) {
  for (const cable of siteJson?.cables ?? []) {
    addSiteRef(refsMap, cable?.a?.deviceName, cable?.a?.name)
    addSiteRef(refsMap, cable?.b?.deviceName, cable?.b?.name)
  }
}

function collectRefsFromTopoJson(topoJson, refsMap) {
  for (const fact of topoJson?.facts ?? []) {
    addSiteRef(refsMap, fact?.device, fact?.iface)
    addSiteRef(refsMap, fact?.remote, fact?.remoteIface)
  }
  for (const circuit of topoJson?.circuits ?? []) {
    addSiteRef(refsMap, circuit?.a?.deviceName, circuit?.a?.name)
    addSiteRef(refsMap, circuit?.b?.deviceName, circuit?.b?.name)
  }
}

function isUnhealthyLacpJs(lacp) {
  if (!lacp) return false
  return (
    (lacp.syncState != null && lacp.syncState !== 'IN_SYNC') ||
    lacp.collecting === false ||
    lacp.distributing === false
  )
}

function compactSiteTelemetryJs(full, refsMap) {
  const outDevices = {}
  for (const [devName, ifaces] of Object.entries(full?.devices ?? {})) {
    const entries = Object.entries(ifaces ?? {})
    if (entries.length === 0) {
      outDevices[devName] = {}
      continue
    }
    const refSet = refsMap?.get(devName) ?? null
    const keptNames = new Set()
    const neededAggLower = new Set()
    let hasFreshOriginal = false
    let hasFreshKept = false

    for (const [ifName, iface] of entries) {
      if (iface.stale !== true) hasFreshOriginal = true
      const low = ifName.toLowerCase()
      const isRef = refSet !== null && (refSet.has(low) || refSet.has(low.replace(/\/1$/, '')))
      const hasErr =
        (typeof iface.rxErrorsRate === 'number' && iface.rxErrorsRate > 0) ||
        (typeof iface.txErrorsRate === 'number' && iface.txErrorsRate > 0) ||
        (typeof iface.rxDiscardsRate === 'number' && iface.rxDiscardsRate > 0) ||
        (typeof iface.txDiscardsRate === 'number' && iface.txDiscardsRate > 0)
      if (!LOGICAL_SUBIF_RE.test(ifName) || isRef || hasErr || iface.lag?.degraded === true || isUnhealthyLacpJs(iface.lacp)) {
        keptNames.add(ifName)
        if (iface.stale !== true) hasFreshKept = true
        if (iface.aggregateId) neededAggLower.add(String(iface.aggregateId).toLowerCase())
      }
    }
    if (neededAggLower.size > 0) {
      for (const [ifName, iface] of entries) {
        if (!keptNames.has(ifName) && neededAggLower.has(ifName.toLowerCase())) {
          keptNames.add(ifName)
          if (iface.stale !== true) hasFreshKept = true
        }
      }
    }
    if (hasFreshOriginal && !hasFreshKept) {
      const firstFresh = entries.find(([, iface]) => iface.stale !== true)
      if (firstFresh) keptNames.add(firstFresh[0])
    } else if (keptNames.size === 0) {
      keptNames.add(entries[0][0])
    }
    const devOut = {}
    for (const [ifName, iface] of entries) {
      if (!keptNames.has(ifName)) continue
      const out = {}
      if (typeof iface.rxBps === 'number' && Number.isFinite(iface.rxBps)) out.rxBps = Math.round(iface.rxBps)
      if (typeof iface.txBps === 'number' && Number.isFinite(iface.txBps)) out.txBps = Math.round(iface.txBps)
      if (typeof iface.capacityBps === 'number' && Number.isFinite(iface.capacityBps)) out.capacityBps = iface.capacityBps
      if (iface.stale === true) out.stale = true
      if (typeof iface.rxErrorsRate === 'number' && iface.rxErrorsRate > 0) out.rxErrorsRate = iface.rxErrorsRate
      if (typeof iface.txErrorsRate === 'number' && iface.txErrorsRate > 0) out.txErrorsRate = iface.txErrorsRate
      if (typeof iface.rxDiscardsRate === 'number' && iface.rxDiscardsRate > 0) out.rxDiscardsRate = iface.rxDiscardsRate
      if (typeof iface.txDiscardsRate === 'number' && iface.txDiscardsRate > 0) out.txDiscardsRate = iface.txDiscardsRate
      if (iface.operState != null) out.operState = iface.operState
      if (iface.adminState != null) out.adminState = iface.adminState
      if (iface.aggregateId != null) out.aggregateId = iface.aggregateId
      if (iface.lag?.degraded === true) out.lag = iface.lag
      if (isUnhealthyLacpJs(iface.lacp)) out.lacp = iface.lacp
      if (iface.source != null) out.source = iface.source
      devOut[ifName] = out
    }
    outDevices[devName] = devOut
  }
  return { devices: outDevices }
}

function isValidTempJs(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 5 && v <= 125
}

function deviceAmbientTempJs(hw) {
  if (!hw || hw.stale) return null
  const sensors = hw.tempSensors ?? []
  if (sensors.length === 0) {
    if (isValidTempJs(hw.ambientTempC) && (hw.ambientSource === 'inlet' || hw.ambientSource === 'min-sensor')) {
      return { tempC: hw.ambientTempC, source: hw.ambientSource }
    }
    return null
  }
  const valid = []
  for (const s of sensors) {
    if (isValidTempJs(s.instantC)) valid.push({ name: s.name, tempC: s.instantC })
  }
  if (valid.length === 0) return null
  let minC = valid[0].tempC
  for (let i = 1; i < valid.length; i++) if (valid[i].tempC < minC) minC = valid[i].tempC
  const named = valid.filter((s) => INLET_SENSOR_RE.test(s.name) && !EXHAUST_SENSOR_RE.test(s.name))
  if (named.length > 0) {
    const inlets = named.map((s) => s.tempC).filter((t) => t - minC <= 5).sort((a, b) => a - b)
    if (inlets.length > 0) {
      const mid = Math.floor(inlets.length / 2)
      const med = inlets.length % 2 === 1 ? inlets[mid] : (inlets[mid - 1] + inlets[mid]) / 2
      return { tempC: med, source: 'inlet' }
    }
  }
  return valid.length < 2 ? null : { tempC: minC, source: 'min-sensor' }
}

function deviceHaFaultCountJs(hw) {
  if (!hw || hw.stale) return 0
  const mods = hw.modules
  if (mods && mods.length > 0) {
    let controllers = 0
    let hasRedundant = false
    for (const m of mods) {
      const role = m.redundantRole?.trim().toUpperCase()
      if (role && STANDBY_ROLES.has(role)) { hasRedundant = true; break }
      if (m.type?.trim().toUpperCase() === 'CONTROLLER_CARD' && ++controllers >= 2) { hasRedundant = true; break }
    }
    let count = 0
    for (const m of mods) {
      const notReady = hasRedundant && m.switchoverReady === false && (Boolean(m.redundantRole?.trim()) || m.type?.trim().toUpperCase() === 'CONTROLLER_CARD')
      if (m.equipmentMismatch === true || notReady) count++
    }
    return count
  }
  if (typeof hw.haFaultCount === 'number' && Number.isFinite(hw.haFaultCount) && hw.haFaultCount >= 0) return hw.haFaultCount
  return typeof hw.equipmentMismatchCount === 'number' && Number.isFinite(hw.equipmentMismatchCount) && hw.equipmentMismatchCount > 0
    ? hw.equipmentMismatchCount
    : 0
}

function summarizeSiteDeviceHealthJs(full) {
  const outDevices = {}
  for (const [devName, info] of Object.entries(full?.devices ?? {})) {
    const out = {}
    if (info.facts) out.facts = info.facts
    if (info.alarms) out.alarms = info.alarms
    if (info.ntp) out.ntp = info.ntp
    if (info.stale !== undefined) out.stale = info.stale
    if (info.hardware) {
      const hw = info.hardware
      const amb = deviceAmbientTempJs(hw)
      const haFaults = deviceHaFaultCountJs(hw)
      let maxTempC = hw.maxTempC
      if (!isValidTempJs(maxTempC)) {
        for (const s of hw.tempSensors ?? []) {
          if (isValidTempJs(s.instantC)) maxTempC = maxTempC === null ? s.instantC : Math.max(maxTempC, s.instantC)
        }
      }
      const hwOut = {
        totalPowerW: hw.totalPowerW,
        powerCapacityW: hw.powerCapacityW,
        maxTempC,
        psuFaultCount: hw.psuFaultCount,
        fanFaultCount: hw.fanFaultCount,
        tempAlarmCount: hw.tempAlarmCount,
        stale: hw.stale,
      }
      if (hw.equipmentMismatchCount !== undefined) hwOut.equipmentMismatchCount = hw.equipmentMismatchCount
      if (amb !== null) {
        hwOut.ambientTempC = amb.tempC
        hwOut.ambientSource = amb.source
      }
      if (haFaults > 0) hwOut.haFaultCount = haFaults
      out.hardware = hwOut
    }
    if (info.resources) {
      out.resources = { cpuTotalPct: info.resources.cpuTotalPct, memory: info.resources.memory, stale: info.resources.stale }
    }
    if (info.qos) {
      const q = info.qos
      let dropPps = q.totalDroppedPps
      if (!q.stale && !(typeof dropPps === 'number' && Number.isFinite(dropPps) && dropPps > 0)) {
        let sum = 0
        for (const qq of q.queues ?? []) {
          if (typeof qq.droppedPps === 'number' && Number.isFinite(qq.droppedPps) && qq.droppedPps > 0) sum += qq.droppedPps
        }
        if (sum > 0) dropPps = sum
      }
      const pfcWd =
        typeof q.pfcWatchdogDetectedCount === 'number'
          ? q.pfcWatchdogDetectedCount
          : (q.pfc ?? []).reduce((s, p) => s + (typeof p.watchdogDetected === 'number' && p.watchdogDetected > 0 ? p.watchdogDetected : 0), 0)
      const qosOut = {
        totalDroppedPkts: q.totalDroppedPkts,
        totalDroppedPps: dropPps,
        queuesWithDrops: q.queuesWithDrops,
        interfacesWithDrops: q.interfacesWithDrops,
        stale: q.stale,
      }
      if (q.queuesTotal !== undefined) qosOut.queuesTotal = q.queuesTotal
      if (pfcWd > 0) qosOut.pfcWatchdogDetectedCount = pfcWd
      out.qos = qosOut
    }
    if (info.pipeline) {
      const p = info.pipeline
      const hasHwErr =
        !p.stale &&
        (p.hasHardwareErrors === true ||
          (typeof p.totalErrorRate === 'number' && Number.isFinite(p.totalErrorRate) && p.totalErrorRate > 0) ||
          (p.components ?? []).some((c) =>
            (c.errors ?? []).some(
              (e) =>
                (typeof e.count === 'number' && Number.isFinite(e.count) && e.count > 0) ||
                (typeof e.ratePerSec === 'number' && Number.isFinite(e.ratePerSec) && e.ratePerSec > 0),
            ),
          ))
      const pipeOut = {
        totalDropRate: p.totalDropRate,
        totalErrorRate: p.totalErrorRate,
        maxResourceUtilizationPct: p.maxResourceUtilizationPct,
        stale: p.stale,
      }
      if (hasHwErr) pipeOut.hasHardwareErrors = true
      out.pipeline = pipeOut
    }
    if (info.forwarding) {
      const f = info.forwarding
      out.forwarding = {
        vrfCount: f.vrfCount,
        totalIpv4Entries: f.totalIpv4Entries,
        totalIpv6Entries: f.totalIpv6Entries,
        totalMplsEntries: f.totalMplsEntries,
        totalNextHops: f.totalNextHops,
        allSynced: f.allSynced,
        fibAnomalies: f.fibAnomalies,
        stale: f.stale,
      }
    }
    outDevices[devName] = out
  }
  return { devices: outDevices }
}

export async function startReplayServer({
  port = 18190,
  distDir = DEFAULT_DIST,
  apiUpstream = 'http://127.0.0.1:18189',
  recordDir = null,
  replayDir = null,
  gzipOnly = false,
  apiTransform = null,
} = {}) {
  /** @type {Map<string, { status: number; contentType: string; bodyBase64: string; rawBuf?: Buffer; gzBuf?: Buffer }>} */
  const cache = new Map()
  /** @type {Map<string, { rawBuf: Buffer; gzBuf?: Buffer }>} */
  const transformedCache = new Map()
  /** @type {Map<string, Map<string, Set<string>>>} */
  const siteRefsBySlug = new Map()
  let cacheDirty = false

  function getOrBuildSiteRefs(siteSlug) {
    let refs = siteRefsBySlug.get(siteSlug)
    if (!refs) {
      refs = new Map()
      const siteEntry = cache.get(`/api/sites/${siteSlug}`)
      if (siteEntry) {
        try {
          collectRefsFromSiteJson(JSON.parse((siteEntry.rawBuf ?? Buffer.from(siteEntry.bodyBase64, 'base64')).toString('utf8')), refs)
        } catch {}
      }
      const topoEntry = cache.get(`/api/telemetry/topology/sites/${siteSlug}`)
      if (topoEntry) {
        try {
          collectRefsFromTopoJson(JSON.parse((topoEntry.rawBuf ?? Buffer.from(topoEntry.bodyBase64, 'base64')).toString('utf8')), refs)
        } catch {}
      }
      if (refs.size > 0) siteRefsBySlug.set(siteSlug, refs)
    }
    return refs
  }

function encodePolyline5Signed(value) {
  let v = value < 0 ? ~(value << 1) : value << 1
  let out = ''
  while (v >= 0x20) {
    out += String.fromCharCode((0x20 | (v & 0x1f)) + 63)
    v >>>= 5
  }
  out += String.fromCharCode(v + 63)
  return out
}

function encodePolyline5Js(coords) {
  let lastLat = 0
  let lastLng = 0
  let out = ''
  for (let i = 0; i < coords.length; i++) {
    const [lat, lng] = coords[i]
    const iLat = Math.round(lat * 1e5)
    const iLng = Math.round(lng * 1e5)
    out += encodePolyline5Signed(iLat - lastLat)
    out += encodePolyline5Signed(iLng - lastLng)
    lastLat = iLat
    lastLng = iLng
  }
  return out
}

function hasBuiltinTransform(urlPath) {
  const u = new URL(urlPath, 'http://localhost')
  return (
    u.searchParams.get('compact') === '1' ||
    u.searchParams.get('compact') === 'true' ||
    u.searchParams.get('view') === 'summary' ||
    u.searchParams.get('encoding') === 'polyline5' ||
    u.searchParams.get('includeDevices') === '0' ||
    u.searchParams.get('includeDevices') === 'false'
  )
}

function builtinApiTransform(urlPath, rawBuf, getOrBuildSiteRefs) {
  const u = new URL(urlPath, 'http://localhost')
  const compactMatch = u.pathname.match(/^\/api\/telemetry\/sites\/([^/]+)$/)
  if (compactMatch && (u.searchParams.get('compact') === '1' || u.searchParams.get('compact') === 'true')) {
    const parsed = JSON.parse(rawBuf.toString('utf8'))
    return Buffer.from(JSON.stringify(compactSiteTelemetryJs(parsed, getOrBuildSiteRefs(compactMatch[1]))))
  }
  const devSummaryMatch = u.pathname.match(/^\/api\/telemetry\/sites\/([^/]+)\/devices$/)
  if (devSummaryMatch && u.searchParams.get('view') === 'summary') {
    const parsed = JSON.parse(rawBuf.toString('utf8'))
    return Buffer.from(JSON.stringify(summarizeSiteDeviceHealthJs(parsed)))
  }
  if (u.pathname === '/api/circuit-routes' && u.searchParams.get('encoding') === 'polyline5') {
    const parsed = JSON.parse(rawBuf.toString('utf8'))
    if (parsed.encoding === 'polyline5') return rawBuf
    const routes = {}
    for (const [cid, coords] of Object.entries(parsed?.routes ?? {})) {
      routes[cid] = typeof coords === 'string' ? coords : encodePolyline5Js(coords)
    }
    return Buffer.from(JSON.stringify({ encoding: 'polyline5', routes }))
  }
  if (u.pathname === '/api/devices' && (u.searchParams.get('compact') === '1' || u.searchParams.get('compact') === 'true')) {
    const parsed = JSON.parse(rawBuf.toString('utf8'))
    if (Array.isArray(parsed)) {
      return Buffer.from(JSON.stringify(parsed.map(({ position: _p, status: _s, ...rest }) => rest)))
    }
  }
  if (u.pathname === '/api/status') {
    const parsed = JSON.parse(rawBuf.toString('utf8'))
    const deviceCount = typeof parsed.deviceCount === 'number' ? parsed.deviceCount : (parsed.devices?.length ?? 0)
    if (u.searchParams.get('includeDevices') === '0' || u.searchParams.get('includeDevices') === 'false') {
      return Buffer.from(JSON.stringify({ ...parsed, deviceCount, devices: [] }))
    }
    if (u.searchParams.get('compact') === '1' || u.searchParams.get('compact') === 'true') {
      const compactDevices = (parsed.devices ?? []).map((d) => {
        const { ifStale: _s, memoryPct: _m, ntpSynced: _n, clockSkewMs: _c, domains, ...rest } = d
        const activeDomains = {}
        for (const [k, dm] of Object.entries(domains ?? {})) {
          if (dm.lastError || String(dm.state || '').toUpperCase() !== 'LIVE') activeDomains[k] = dm
        }
        return { ...rest, domains: activeDomains }
      })
      return Buffer.from(JSON.stringify({ ...parsed, deviceCount, devices: compactDevices }))
    }
  }
  return rawBuf
}

  const cacheFile = replayDir
    ? path.join(replayDir, 'api-cache.json')
    : recordDir
      ? path.join(recordDir, 'api-cache.json')
      : null

  if (replayDir && cacheFile && fs.existsSync(cacheFile)) {
    const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
    for (const [k, v] of Object.entries(raw)) {
      const rawBuf = Buffer.from(v.bodyBase64, 'base64')
      const gzBuf = rawBuf.length > 256 && isCompressible(v.contentType) ? zlib.gzipSync(rawBuf, { level: 5 }) : undefined
      cache.set(k, { ...v, rawBuf, gzBuf })
    }
    const routesEntry = cache.get('/api/circuit-routes')
    if (routesEntry?.rawBuf) {
      const outBuf = builtinApiTransform('/api/circuit-routes?encoding=polyline5', routesEntry.rawBuf, getOrBuildSiteRefs)
      transformedCache.set('/api/circuit-routes?encoding=polyline5', {
        rawBuf: outBuf,
        gzBuf: outBuf.length > 256 ? zlib.gzipSync(outBuf, { level: 5 }) : undefined,
      })
    }
  }

  function flushRecordCache() {
    if (!recordDir || !cacheFile || !cacheDirty) return
    fs.mkdirSync(recordDir, { recursive: true })
    const obj = Object.fromEntries(cache.entries())
    fs.writeFileSync(cacheFile, JSON.stringify(obj))
    cacheDirty = false
  }

  function sendJsonOrBuffer(req, res, status, contentType, rawBuf, extraHeaders = {}) {
    const acceptEnc = String(req.headers['accept-encoding'] || '')
    const headers = {
      'content-type': contentType,
      'cache-control': 'no-store',
      'content-security-policy': PROD_CSP,
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'SAMEORIGIN',
      ...extraHeaders,
    }
    let payload = rawBuf
    if (rawBuf.length > 256 && isCompressible(contentType) && acceptEnc.includes('gzip')) {
      payload = zlib.gzipSync(rawBuf, { level: 5 })
      headers['content-encoding'] = 'gzip'
      headers['vary'] = 'Accept-Encoding'
    }
    headers['content-length'] = String(payload.length)
    res.writeHead(status, headers)
    res.end(payload)
  }

  async function handleApi(req, res) {
    const method = req.method || 'GET'
    const urlPath = req.url || '/'

    // Read-only safety guard: nothing but reads ever reaches the upstream
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(403, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'read_only_proxy' }))
      return
    }

    const key = normalizeCacheKey(urlPath)
    const fallbackKey = stripOptionalParams(urlPath)

    if (replayDir) {
      // Deterministic arrival order in replay mode eliminates network-race SVG z-order / CameraRig double-fly variance:
      // tier 0 (0ms): auth, meta, sites, circuits, layouts, circuit-routes, devices
      // tier 1 (25ms): site detail (/api/sites/:site), status
      // tier 2 (60ms): telemetry & lldp feeds
      const replayDelayMs = urlPath.startsWith('/api/telemetry/') || urlPath.includes('/lldp')
        ? 60
        : /^\/api\/sites\/[^/?]+/.test(urlPath) || urlPath.startsWith('/api/status')
          ? 25
          : 0
      if (replayDelayMs > 0) {
        await new Promise((r) => setTimeout(r, replayDelayMs))
      }
      let entry = cache.get(key) ?? cache.get(fallbackKey)
      // Support single-device detail endpoint /api/telemetry/sites/:site/devices/:dev (exact path, not /optics)
      const singleDevMatch = !entry && urlPath.match(/^\/api\/telemetry\/sites\/([^/?]+)\/devices\/([^/?]+)(?:\?|$)/)
      if (singleDevMatch) {
        const siteSlug = singleDevMatch[1]
        const devName = decodeURIComponent(singleDevMatch[2])
        const siteDevsEntry = cache.get(`/api/telemetry/sites/${siteSlug}/devices`)
        if (siteDevsEntry) {
          const parsed = JSON.parse(Buffer.from(siteDevsEntry.bodyBase64, 'base64').toString('utf8'))
          const dev = parsed?.devices?.[devName] ?? null
          const slice = Buffer.from(JSON.stringify({ site: parsed.site, collectedAt: parsed.collectedAt, device: dev }))
          sendJsonOrBuffer(req, res, dev ? 200 : 404, 'application/json; charset=utf-8', slice)
          return
        }
      }
      if (!entry) {
        // Fallback for unrecorded telemetry history / optics queries during parity
        sendJsonOrBuffer(req, res, 404, 'application/json; charset=utf-8', Buffer.from(JSON.stringify({ error: 'not_in_replay_cache', url: urlPath })))
        return
      }
      let rawBuf = entry.rawBuf ?? Buffer.from(entry.bodyBase64, 'base64')
      const needsTransform = Boolean(apiTransform) || hasBuiltinTransform(urlPath)
      if (needsTransform && entry.contentType.includes('json')) {
        let tc = !apiTransform ? transformedCache.get(key) : undefined
        if (!tc) {
          const outBuf = apiTransform
            ? await apiTransform(urlPath, rawBuf, cache)
            : builtinApiTransform(urlPath, rawBuf, getOrBuildSiteRefs)
          const gzBuf = outBuf.length > 256 ? zlib.gzipSync(outBuf, { level: 5 }) : undefined
          tc = { rawBuf: outBuf, gzBuf }
          if (!apiTransform) transformedCache.set(key, tc)
        }
        if (tc.gzBuf && String(req.headers['accept-encoding'] || '').includes('gzip')) {
          res.writeHead(entry.status, {
            'content-type': entry.contentType,
            'cache-control': 'no-store',
            'content-security-policy': PROD_CSP,
            'x-content-type-options': 'nosniff',
            'x-frame-options': 'SAMEORIGIN',
            'content-encoding': 'gzip',
            'vary': 'Accept-Encoding',
            'content-length': String(tc.gzBuf.length),
          })
          res.end(tc.gzBuf)
        } else {
          sendJsonOrBuffer(req, res, entry.status, entry.contentType, tc.rawBuf)
        }
      } else if (entry.gzBuf && String(req.headers['accept-encoding'] || '').includes('gzip')) {
        res.writeHead(entry.status, {
          'content-type': entry.contentType,
          'cache-control': 'no-store',
          'content-security-policy': PROD_CSP,
          'x-content-type-options': 'nosniff',
          'x-frame-options': 'SAMEORIGIN',
          'content-encoding': 'gzip',
          'vary': 'Accept-Encoding',
          'content-length': String(entry.gzBuf.length),
        })
        res.end(entry.gzBuf)
      } else {
        sendJsonOrBuffer(req, res, entry.status, entry.contentType, rawBuf)
      }
      return
    }

    // Live proxy mode (optionally recording)
    const chunks = []
    for await (const ch of req) chunks.push(ch)
    const reqBody = chunks.length > 0 ? Buffer.concat(chunks) : undefined

    // If querying single-device telemetry route that an older upstream does not serve, fetch site devices
    const singleDevMatch = urlPath.match(/^\/api\/telemetry\/sites\/([^/?]+)\/devices\/([^/?]+)(?:\?|$)/)
    let upstreamUrl = `${apiUpstream}${urlPath}`
    if (singleDevMatch) {
      upstreamUrl = `${apiUpstream}/api/telemetry/sites/${singleDevMatch[1]}/devices`
    }

    try {
      const upstreamRes = await fetch(upstreamUrl, {
        method,
        headers: {
          accept: String(req.headers.accept || '*/*'),
          'accept-encoding': 'identity',
          ...(req.headers['content-type'] ? { 'content-type': String(req.headers['content-type']) } : {}),
        },
        body: method === 'POST' ? reqBody : undefined,
      })
      let rawBuf = Buffer.from(await upstreamRes.arrayBuffer())
      let status = upstreamRes.status
      const contentType = upstreamRes.headers.get('content-type') || 'application/octet-stream'

      if (singleDevMatch && status === 200 && contentType.includes('json')) {
        const devName = decodeURIComponent(singleDevMatch[2])
        const parsed = JSON.parse(rawBuf.toString('utf8'))
        const dev = parsed?.devices?.[devName] ?? null
        rawBuf = Buffer.from(JSON.stringify({ site: parsed.site, collectedAt: parsed.collectedAt, device: dev }))
        if (!dev) status = 404
      }

      if (status === 200 && contentType.includes('json')) {
        const siteMatch = fallbackKey.match(/^\/api\/sites\/([^/?]+)$/)
        const topoMatch = fallbackKey.match(/^\/api\/telemetry\/topology\/sites\/([^/?]+)$/)
        if (siteMatch) {
          try {
            const refs = siteRefsBySlug.get(siteMatch[1]) ?? new Map()
            collectRefsFromSiteJson(JSON.parse(rawBuf.toString('utf8')), refs)
            siteRefsBySlug.set(siteMatch[1], refs)
          } catch {}
        } else if (topoMatch) {
          try {
            const refs = siteRefsBySlug.get(topoMatch[1]) ?? new Map()
            collectRefsFromTopoJson(JSON.parse(rawBuf.toString('utf8')), refs)
            siteRefsBySlug.set(topoMatch[1], refs)
          } catch {}
        }
      }

      if (recordDir && method === 'GET' && status === 200) {
        if (!cache.has(fallbackKey)) {
          cache.set(fallbackKey, { status, contentType, bodyBase64: rawBuf.toString('base64') })
          cacheDirty = true
        }
      }

      if (status === 200 && contentType.includes('json')) {
        if (apiTransform) rawBuf = await apiTransform(urlPath, rawBuf, cache)
        else if (hasBuiltinTransform(urlPath)) rawBuf = builtinApiTransform(urlPath, rawBuf, getOrBuildSiteRefs)
      }

      sendJsonOrBuffer(req, res, status, contentType, rawBuf)
    } catch (err) {
      sendJsonOrBuffer(
        req,
        res,
        502,
        'application/json; charset=utf-8',
        Buffer.from(JSON.stringify({ error: 'upstream_failed', message: String(err) })),
      )
    }
  }

  function handleStatic(req, res) {
    const u = new URL(req.url || '/', 'http://localhost')
    let reqPath = decodeURIComponent(u.pathname)
    if (reqPath === '/') reqPath = '/index.html'

    // Reject path traversal and raw .br/.gz requests (as the server's globIgnore does)
    const resolved = path.resolve(distDir, '.' + reqPath)
    if (!resolved.startsWith(path.resolve(distDir)) || resolved.endsWith('.br') || resolved.endsWith('.gz')) {
      res.writeHead(404)
      res.end('Not Found')
      return
    }

    let filePath = resolved
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA fallback for non-asset routes
      if (reqPath.startsWith('/assets/')) {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      filePath = path.join(distDir, 'index.html')
    }

    const ext = path.extname(filePath).toLowerCase()
    const mime = MIME_TYPES[ext] || 'application/octet-stream'
    const acceptEnc = String(req.headers['accept-encoding'] || '')
    const isAsset = reqPath.startsWith('/assets/')
    const hasPrecompressed = fs.existsSync(`${filePath}.br`) || fs.existsSync(`${filePath}.gz`)

    const headers = {
      'content-type': mime,
      'content-security-policy': PROD_CSP,
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'SAMEORIGIN',
      'cache-control': isAsset
        ? hasPrecompressed
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=0'
        : hasPrecompressed
          ? 'no-cache'
          : 'public, max-age=0',
    }

    let body
    if (!gzipOnly && acceptEnc.includes('br') && fs.existsSync(`${filePath}.br`)) {
      body = fs.readFileSync(`${filePath}.br`)
      headers['content-encoding'] = 'br'
      headers['vary'] = 'Accept-Encoding'
    } else if (acceptEnc.includes('gzip') && fs.existsSync(`${filePath}.gz`)) {
      body = fs.readFileSync(`${filePath}.gz`)
      headers['content-encoding'] = 'gzip'
      headers['vary'] = 'Accept-Encoding'
    } else {
      const raw = fs.readFileSync(filePath)
      if (raw.length > 256 && isCompressible(mime) && acceptEnc.includes('gzip')) {
        body = zlib.gzipSync(raw, { level: 5 })
        headers['content-encoding'] = 'gzip'
        headers['vary'] = 'Accept-Encoding'
      } else {
        body = raw
      }
    }

    headers['content-length'] = String(body.length)
    res.writeHead(200, headers)
    if (req.method === 'HEAD') res.end()
    else res.end(body)
  }

  const server = http.createServer((req, res) => {
    const urlPath = req.url || '/'
    if (urlPath.startsWith('/api/') || urlPath === '/api') {
      void handleApi(req, res)
    } else {
      handleStatic(req, res)
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve())
  })

  const addr = server.address()
  const actualPort = typeof addr === 'object' && addr ? addr.port : port

  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    flushRecordCache,
    cache,
    async close() {
      flushRecordCache()
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

async function main() {
  const args = process.argv.slice(2)
  let port = 18190
  let distDir = DEFAULT_DIST
  let apiUpstream = 'http://127.0.0.1:18189'
  let recordDir = null
  let replayDir = null
  let gzipOnly = false

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) port = Number(args[++i])
    else if (args[i] === '--dist' && args[i + 1]) distDir = path.resolve(args[++i])
    else if (args[i] === '--api' && args[i + 1]) apiUpstream = args[++i]
    else if (args[i] === '--record' && args[i + 1]) recordDir = path.resolve(args[++i])
    else if (args[i] === '--replay' && args[i + 1]) replayDir = path.resolve(args[++i])
    else if (args[i] === '--gzip-only') gzipOnly = true
  }

  const srv = await startReplayServer({ port, distDir, apiUpstream, recordDir, replayDir, gzipOnly })
  console.log(`✓ net3d perf static+CSP server listening on ${srv.url} (dist=${distDir}, ${replayDir ? `replay=${replayDir}` : `api=${apiUpstream}`})`)
  const onStop = async () => {
    await srv.close()
    process.exit(0)
  }
  process.on('SIGINT', onStop)
  process.on('SIGTERM', onStop)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main()
}
