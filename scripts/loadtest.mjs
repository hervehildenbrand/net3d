#!/usr/bin/env node
/**
 * Zero-dependency load-test harness for net3d.
 *
 * Usage:
 *   node scripts/loadtest.mjs --self-test
 *   node scripts/loadtest.mjs --base http://localhost:3001 --users 20 --seconds 120 --site AMS1 [--cookie <value>]
 */
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'

export function percentile(sortedMs, p) {
  if (!sortedMs.length) return 0
  const idx = Math.min(sortedMs.length - 1, Math.max(0, Math.ceil((p / 100) * sortedMs.length) - 1))
  return sortedMs[idx]
}

export function evaluateRoute(route, stats, sitePath) {
  const failures = []
  if (stats.errors > 0) failures.push(`${stats.errors} network/timeout error(s)`)
  if ((stats.statuses[429] ?? 0) > 0) failures.push(`${stats.statuses[429]} HTTP 429`)
  let fiveXx = 0
  for (const [code, count] of Object.entries(stats.statuses)) {
    if (Number(code) >= 500) fiveXx += count
  }
  if (fiveXx > 0) failures.push(`${fiveXx} HTTP 5xx`)
  const sorted = [...stats.latencies].sort((a, b) => a - b)
  const p95 = percentile(sorted, 95)
  const limitMs = route === sitePath ? 1000 : 300
  if (sorted.length > 0 && p95 >= limitMs) {
    failures.push(`p95 ${p95.toFixed(1)}ms >= ${limitMs}ms`)
  }
  return {
    count: stats.latencies.length + stats.errors,
    p50: percentile(sorted, 50),
    p95,
    p99: percentile(sorted, 99),
    statuses: stats.statuses,
    errors: stats.errors,
    failures,
  }
}

export function buildUserSpecs(users, site) {
  const encSite = encodeURIComponent(site)
  const mapPolls = [
    { path: '/api/telemetry/circuits', intervalMs: 5_000 },
    { path: '/api/telemetry/bgp', intervalMs: 10_000 },
    { path: '/api/telemetry/events?limit=200', intervalMs: 10_000 },
    { path: '/api/telemetry/topology/backbone', intervalMs: 30_000 },
  ]
  const sitePolls = [
    { path: `/api/telemetry/sites/${encSite}`, intervalMs: 2_000 },
    { path: `/api/telemetry/sites/${encSite}/devices`, intervalMs: 15_000 },
    { path: `/api/telemetry/topology/sites/${encSite}`, intervalMs: 30_000 },
  ]
  const logicalPolls = [
    { path: '/api/telemetry/topology/backbone', intervalMs: 30_000 },
    { path: '/api/telemetry/circuits', intervalMs: 5_000 },
  ]
  const mapCount = Math.round(users * 0.4)
  const siteCount = Math.round(users * 0.45)
  const specs = []
  for (let i = 0; i < users; i++) {
    if (i < mapCount) specs.push({ view: 'map', polls: mapPolls })
    else if (i < mapCount + siteCount) specs.push({ view: 'site', polls: sitePolls })
    else specs.push({ view: 'logical', polls: logicalPolls })
  }
  return specs
}

function parseArgs(argv) {
  const args = { selfTest: false, base: 'http://localhost:3001', users: 20, seconds: 120, site: 'AMS1', cookie: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--self-test') args.selfTest = true
    else if (a === '--base') args.base = argv[++i]
    else if (a === '--users') args.users = Number(argv[++i])
    else if (a === '--seconds') args.seconds = Number(argv[++i])
    else if (a === '--site') args.site = argv[++i]
    else if (a === '--cookie') args.cookie = argv[++i]
    else throw new Error(`Unknown argument: ${a}`)
  }
  return args
}

function runSelfTest() {
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10)
  assert.equal(percentile([5], 50), 5)
  assert.equal(percentile([], 95), 0)
  const sitePath = '/api/telemetry/sites/AMS1'
  const ok = evaluateRoute(sitePath, { latencies: [50, 200, 900], statuses: { 200: 3 }, errors: 0 }, sitePath)
  assert.deepEqual(ok.failures, [])
  const fail429 = evaluateRoute('/api/sites', { latencies: [10], statuses: { 429: 1 }, errors: 0 }, sitePath)
  assert.equal(fail429.failures.length, 1)
  const failSlow = evaluateRoute('/api/sites', { latencies: [350], statuses: { 200: 1 }, errors: 0 }, sitePath)
  assert.equal(failSlow.failures.length, 1)
  assert.equal(buildUserSpecs(20, 'AMS1').length, 20)
  console.log('self-test ok')
}

async function runLoadTest(args) {
  const base = args.base.replace(/\/+$/, '')
  const durationMs = Math.max(1_000, args.seconds * 1_000)
  const encSite = encodeURIComponent(args.site)
  const siteTelemetryPath = `/api/telemetry/sites/${encSite}`
  const burstPaths = [
    '/api/meta',
    '/api/sites',
    '/api/circuits',
    '/api/devices',
    `/api/sites/${encSite}`,
    `/api/sites/${encSite}/lldp`,
  ]
  const headers = args.cookie ? { Cookie: `net3d_session=${args.cookie}` } : {}
  const stats = new Map()
  const timers = new Set()
  const inflight = new Set()
  let stopping = false

  function record(path, ms, status, isError) {
    let entry = stats.get(path)
    if (!entry) {
      entry = { latencies: [], statuses: {}, errors: 0 }
      stats.set(path, entry)
    }
    if (isError) {
      entry.errors++
    } else {
      entry.latencies.push(ms)
      entry.statuses[status] = (entry.statuses[status] ?? 0) + 1
    }
  }

  function hit(path) {
    if (stopping) return
    const t0 = performance.now()
    const p = fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(30_000) })
      .then(async (res) => {
        await res.arrayBuffer()
        record(path, performance.now() - t0, res.status, false)
      })
      .catch(() => {
        record(path, performance.now() - t0, 0, true)
      })
      .finally(() => inflight.delete(p))
    inflight.add(p)
  }

  const staggerWindowMs = Math.min(10_000, Math.floor(durationMs / 2))
  const users = buildUserSpecs(args.users, args.site)
  users.forEach((spec, idx) => {
    const startDelay = users.length > 1 ? Math.floor((idx / (users.length - 1)) * staggerWindowMs) : 0
    const startTimer = setTimeout(() => {
      timers.delete(startTimer)
      if (stopping) return
      for (const path of burstPaths) hit(path)
      for (const poll of spec.polls) {
        hit(poll.path)
        const iv = setInterval(() => hit(poll.path), poll.intervalMs)
        timers.add(iv)
      }
    }, startDelay)
    timers.add(startTimer)
  })

  await new Promise((resolve) => setTimeout(resolve, durationMs))
  stopping = true
  for (const t of timers) {
    clearTimeout(t)
    clearInterval(t)
  }
  await Promise.allSettled([...inflight])

  const routes = [...stats.keys()].sort()
  const header = `${'Route'.padEnd(38)} ${'Reqs'.padStart(6)} ${'p50'.padStart(7)} ${'p95'.padStart(7)} ${'p99'.padStart(7)}  Statuses`
  console.log(`\nnet3d load test: ${args.users} users, ${args.seconds}s, site=${args.site}, base=${base}`)
  console.log(header)
  console.log('-'.repeat(header.length + 12))
  let failed = false
  for (const route of routes) {
    const res = evaluateRoute(route, stats.get(route), siteTelemetryPath)
    const statusText = Object.entries(res.statuses)
      .map(([k, v]) => `${k}:${v}`)
      .concat(res.errors ? [`err:${res.errors}`] : [])
      .join(' ')
    console.log(
      `${route.padEnd(38)} ${String(res.count).padStart(6)} ${res.p50.toFixed(0).padStart(6)}ms ${res.p95.toFixed(0).padStart(6)}ms ${res.p99.toFixed(0).padStart(6)}ms  ${statusText}`,
    )
    if (res.failures.length) {
      failed = true
      console.error(`  FAIL ${route}: ${res.failures.join(', ')}`)
    }
  }
  process.exitCode = failed ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2))
  if (args.selfTest) runSelfTest()
  else await runLoadTest(args)
}
