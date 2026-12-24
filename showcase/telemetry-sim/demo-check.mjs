// Ask a running net3d (fed by this simulator) for the data behind each live view and say which have none.
// Usage: node showcase/telemetry-sim/demo-check.mjs <net3d url> [--seeded] [--prefix /api-infrahub]
// --seeded: also expect the 30 days of link history written by the server's seed:demo-history script.
// --prefix: where this source's API is served (default /api). With /api-infrahub, also expect Infrahub behind it.
const [base = '', ...flags] = process.argv.slice(2)
const prefixAt = flags.indexOf('--prefix')
const prefix = prefixAt < 0 ? '/api' : (flags[prefixAt + 1] ?? '')
if (!/^https?:\/\//.test(base) || !/^\/[\w-]+$/.test(prefix)) {
  console.error('usage: node demo-check.mjs <net3d url> [--seeded] [--prefix /api-infrahub]')
  process.exit(2)
}
const seeded = flags.includes('--seeded')

const get = async (path) => {
  const url = base.replace(/\/+$/, '') + path.replace(/^\/api/, prefix)
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}
const site = '/api/telemetry/sites/AMS1'
const router = `${site}/devices/AMS1-core-01`
const layers = (body) => new Set(body.facts.map((f) => f.layer))

/** [name, path, body => [passed, what was seen]] */
const checks = [
  ['meta', '/api/meta', (b) => [b.telemetryAvailable && b.historyAvailable, `telemetry ${b.telemetryAvailable}, history ${b.historyAvailable}`]],
  ['status', '/api/status/summary', (b) => [b.collector.reachable && b.collector.devicesLive > 0, `reachable ${b.collector.reachable}, ${b.collector.devicesLive} live devices`]],
  ['circuits', '/api/telemetry/circuits', (b) => {
    const n = Object.keys(b.circuits).length
    return [n >= 50, `${n} circuits`]
  }],
  ['backbone', '/api/telemetry/topology/backbone', (b) => [layers(b).has('isis') && layers(b).has('sr'), `layers ${[...layers(b)]}`]],
  ['fabric', `${site}/fabric-index`, (b) => [b.vrfs.length >= 2 && b.vnis.length >= 1, `${b.vrfs.length} VRFs, ${b.vnis.length} VNIs`]],
  ['site-topology', '/api/telemetry/topology/sites/AMS1', (b) => [layers(b).has('ospf'), `layers ${[...layers(b)]}`]],
  ['lldp', '/api/sites/AMS1/lldp', (b) => [b.total > 0, `total ${b.total}`]],
  ['health', `${site}/devices`, (b) => {
    const all = Object.values(b.devices)
    const bare = all.filter((d) => !d.hardware?.tempSensors?.length).length
    return [all.length > 0 && bare === 0, `${bare} of ${all.length} devices without a temperature sensor`]
  }],
  ['model-drift', `${site}/devices`, (b) => {
    const all = Object.values(b.devices)
    const drifted = all.filter((d) => d.facts?.drift?.modelDrift).length
    return [all.length > 0 && drifted < 0.03 * all.length, `${drifted} of ${all.length} devices flagged`]
  }],
  ['optics', `${router}/optics`, (b) => {
    const n = Object.values(b.optics).filter((o) => o.thresholds).length
    return [n > 0, `${n} optics with thresholds`]
  }],
  ['descriptions', `${router}/descriptions`, (b) => [b.described === true, `described ${b.described}`]],
  ['bgp', '/api/telemetry/bgp', (b) => {
    const blind = b.stubs.filter((s) => !s.links.length || !s.live).map((s) => s.id)
    return [b.stubs.length >= 12 && !blind.length, `${b.stubs.length} peers, ${blind.length} without a link or traffic ${blind.slice(0, 3)}`]
  }],
  ['bgp-history', '/api/telemetry/history/bgp-external?range=30d', (b) => [b.available && b.totalLinks > 0 && b.matchedLinks === b.totalLinks, `available ${b.available}, ${b.matchedLinks} of ${b.totalLinks} links`]],
  ['alarms', '/api/telemetry/alarms', (b) => {
    const crit = b.alarms.filter((a) => a.severity === 'crit').length
    return [crit >= 1 && b.alarms.length < 120, `${b.alarms.length} alarmed devices, ${crit} critical`]
  }],
  ['reliability', '/api/telemetry/reliability', (b) => [b.fleet.linkCount >= 50 && b.fleet.maintLinks >= 1, `${b.fleet.linkCount} links, ${b.fleet.maintLinks} in maintenance`]],
  ['outages', '/api/telemetry/wan-outages', (b) => [b.active.length + b.adminDown.length >= 1, `${b.active.length} active, ${b.adminDown.length} admin down`]],
  ['iface-history', '/api/telemetry/history/interface?device=AMS1-core-01&interface=et-0/0/0&range=30d', (b) => [b.available && b.points.length >= 100, `available ${b.available}, ${b.points.length} points`]],
  ['power', `${site}/power`, (b) => [b.totalPowerW > 0, `${b.totalPowerW} W`]],
  ['power-history', '/api/telemetry/history/power?scope=site&site=AMS1&range=24h', (b) => [b.available === true, `available ${b.available}`]],
]
if (prefix === '/api-infrahub') {
  checks.push(['source', '/api/meta', (b) => [b.backend === 'infrahub', `backend ${b.backend}`]])
}
if (seeded) {
  checks.push(['reliability-history', '/api/telemetry/reliability', (b) => {
    const blank = b.links.filter((l) => l.unknownSec >= 86_400).length
    const below = b.links.filter((l) => l.grade !== 'four-nines').length
    return [b.links.length > 0 && !blank && below >= 1, `${blank} of ${b.links.length} links with a blank day or more, ${below} below four nines`]
  }])
}

let failed = 0
for (const [name, path, judge] of checks) {
  let passed = false
  let seen
  try {
    ;[passed, seen] = judge(await get(path))
  } catch (err) {
    seen = err.message
  }
  if (!passed) failed++
  console.log(passed ? `PASS ${name}` : `FAIL ${name}: ${seen}`)
}
console.log(failed ? `DEMO_CHECK_FAIL: ${failed} of ${checks.length}` : `DEMO_CHECK_PASS: ${checks.length} checks`)
process.exitCode = failed ? 1 : 0
