#!/usr/bin/env node
/**
 * Bundle size & budget reporter for packages/web/dist (zero external deps).
 * Reports raw, gzip-5 (nginx baseline), and brotli-6 byte sizes per asset,
 * plus precompressed .br / .gz sizes on disk when present.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DEFAULT_DIST = path.join(REPO_ROOT, 'packages/web/dist')

/** Performance & stability budgets of the web client. */
export const BUDGETS = {
  entryGz5Bytes: 225 * 1024,
  entryBr6Bytes: 200 * 1024,
  coldTotalJsGz5Bytes: 225 * 1024,
  coldApiWireBytes: 250 * 1024,
  coldApiReqs: 11,
  coldUsableMs: 200,
  mapPhysicalIdleTaskPct: 3.8,
  statusIdleTaskPct: 0.8,
  statusWireKbPerMin: 45,
  site3dIdleTaskPct: 2.2,
  site3dWireKbPerMin: 2100,
  site3dBufDataKbPer32s: 500,
  diagramIdleTaskPct: 1.0,
  diagramWireKbPerMin: 1800,
  rack3dIdleFps: 8,
  rack3dDrawsPer30s: 35_000,
  soakHeapGrowthMbPer30Min: 5,
  soakWebGlBufNet: 0,
  maxFlickers: 0,
  maxCls: 0.001,
  maxLongTasks: 0,
  maxCspViolations: 0,
}

function walkFiles(dir, base = dir) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, base))
    } else if (entry.isFile()) {
      const rel = path.relative(base, full).replace(/\\/g, '/')
      if (rel.endsWith('.br') || rel.endsWith('.gz') || rel.endsWith('.map')) continue
      out.push({ full, rel })
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

function currentCommit(cwd = REPO_ROOT) {
  try {
    return execSync('git rev-parse --short HEAD', { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return 'unknown'
  }
}

export function buildBundleReport(distDir = DEFAULT_DIST) {
  const files = walkFiles(distDir)
  /** @type {Record<string, { rawBytes: number; gz5Bytes: number; br6Bytes: number; diskBrBytes: number | null; diskGzBytes: number | null; moduleCount: number; groups: [string, number][] }>} */
  const assets = {}
  let totalRaw = 0
  let totalGz5 = 0
  let totalBr6 = 0

  for (const { full, rel } of files) {
    const buf = fs.readFileSync(full)
    const rawBytes = buf.length
    const gz5Bytes = zlib.gzipSync(buf, { level: 5 }).length
    const br6Bytes = zlib.brotliCompressSync(buf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 },
    }).length
    const brPath = `${full}.br`
    const gzPath = `${full}.gz`
    const diskBrBytes = fs.existsSync(brPath) ? fs.statSync(brPath).size : null
    const diskGzBytes = fs.existsSync(gzPath) ? fs.statSync(gzPath).size : null

    assets[rel] = {
      rawBytes,
      gz5Bytes,
      br6Bytes,
      diskBrBytes,
      diskGzBytes,
      moduleCount: 0,
      groups: [],
    }
    totalRaw += rawBytes
    totalGz5 += gz5Bytes
    totalBr6 += br6Bytes
  }

  return {
    commit: currentCommit(),
    timestamp: new Date().toISOString(),
    distDir,
    assets,
    totals: { rawBytes: totalRaw, gz5Bytes: totalGz5, br6Bytes: totalBr6 },
  }
}

export function findEntryJsAsset(assets) {
  const keys = Object.keys(assets)
  return keys.find((k) => /^assets\/index-[^/]+\.js$/.test(k)) ?? keys.find((k) => k.endsWith('.js')) ?? null
}

/**
 * Evaluate bundle, cold load, steady-state views, and soak results against BUDGETS.
 * Returns a list of violations `{ metric, actual, budget }`.
 */
export function evaluateBudgets({ bundle, cold, views, soak } = {}, budgets = BUDGETS) {
  /** @type {{ metric: string; actual: number; budget: number }[]} */
  const violations = []
  const checkMax = (metric, actual, budget) => {
    if (typeof actual === 'number' && Number.isFinite(actual) && actual > budget) {
      violations.push({ metric, actual, budget })
    }
  }

  if (bundle?.assets) {
    const entryKey = findEntryJsAsset(bundle.assets)
    if (entryKey) {
      const entry = bundle.assets[entryKey]
      checkMax('entryGz5Bytes', entry.gz5Bytes, budgets.entryGz5Bytes)
      checkMax('entryBr6Bytes', entry.br6Bytes, budgets.entryBr6Bytes)
    }
  }

  if (cold) {
    checkMax('cold.usableMs', cold.usableMsMedian, budgets.coldUsableMs)
    checkMax('cold.totalJsWireBytes', cold.totalJsWireBytesMedian, budgets.coldTotalJsGz5Bytes)
    checkMax('cold.apiWireBytes', cold.apiWireBytesMedian, budgets.coldApiWireBytes)
    checkMax('cold.apiReqs', cold.apiReqsMedian, budgets.coldApiReqs)
    checkMax('cold.cspViolations', cold.cspViolationsMax, budgets.maxCspViolations)
  }

  if (views) {
    for (const [name, v] of Object.entries(views)) {
      if (!v) continue
      checkMax(`${name}.flickers`, v.flickers, budgets.maxFlickers)
      checkMax(`${name}.cls`, v.cls, budgets.maxCls)
      checkMax(`${name}.cspViolations`, v.cspViolations, budgets.maxCspViolations)
      checkMax(`${name}.longTasks`, v.longTasks, budgets.maxLongTasks)
    }
    if (views['1_Map_Physical']) {
      checkMax('1_Map_Physical.taskPct', views['1_Map_Physical'].taskPct, budgets.mapPhysicalIdleTaskPct)
    }
    if (views['4_Status_Page']) {
      checkMax('4_Status_Page.taskPct', views['4_Status_Page'].taskPct, budgets.statusIdleTaskPct)
      checkMax('4_Status_Page.wireKbPerMin', views['4_Status_Page'].wireKbPerMin, budgets.statusWireKbPerMin)
    }
    if (views['5_Site_3D_ams1']) {
      checkMax('5_Site_3D_ams1.taskPct', views['5_Site_3D_ams1'].taskPct, budgets.site3dIdleTaskPct)
      checkMax('5_Site_3D_ams1.wireKbPerMin', views['5_Site_3D_ams1'].wireKbPerMin, budgets.site3dWireKbPerMin)
      checkMax('5_Site_3D_ams1.bufDataKb', views['5_Site_3D_ams1'].bufDataKb, budgets.site3dBufDataKbPer32s)
    }
    if (views['8_Site_2D_Diagram']) {
      checkMax('8_Site_2D_Diagram.taskPct', views['8_Site_2D_Diagram'].taskPct, budgets.diagramIdleTaskPct)
      checkMax('8_Site_2D_Diagram.wireKbPerMin', views['8_Site_2D_Diagram'].wireKbPerMin, budgets.diagramWireKbPerMin)
    }
    if (views['9_Rack_3D_DevicePanel']) {
      checkMax('9_Rack_3D_DevicePanel.rafFps', views['9_Rack_3D_DevicePanel'].rafFps, budgets.rack3dIdleFps)
      checkMax('9_Rack_3D_DevicePanel.draws', views['9_Rack_3D_DevicePanel'].draws, budgets.rack3dDrawsPer30s)
    }
    if (views['10_Rack_3D_RackLive']) {
      checkMax('10_Rack_3D_RackLive.rafFps', views['10_Rack_3D_RackLive'].rafFps, budgets.rack3dIdleFps)
      checkMax('10_Rack_3D_RackLive.draws', views['10_Rack_3D_RackLive'].draws, budgets.rack3dDrawsPer30s)
    }
  }

  if (soak) {
    for (const [name, s] of Object.entries(soak)) {
      if (!s) continue
      checkMax(`${name}.bufNet`, s.bufNet, budgets.soakWebGlBufNet)
      checkMax(`${name}.heapGrowth30MinMb`, s.heapSlopeMbPerMin != null ? s.heapSlopeMbPerMin * 30 : 0, budgets.soakHeapGrowthMbPer30Min)
    }
  }

  return violations
}

function fmtKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} kB`
}

function main() {
  const args = process.argv.slice(2)
  let distDir = DEFAULT_DIST
  let jsonOut = null
  let checkStrict = false

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dist' && args[i + 1]) distDir = path.resolve(args[++i])
    else if (args[i] === '--json' && args[i + 1]) jsonOut = path.resolve(args[++i])
    else if (args[i] === '--check') checkStrict = true
  }

  if (!fs.existsSync(distDir)) {
    console.error(`dist directory not found: ${distDir} (run pnpm --filter @net3d/web build first)`)
    process.exit(1)
  }

  const report = buildBundleReport(distDir)
  const violations = evaluateBudgets({ bundle: report })

  console.log(`\nBundle Report (${report.commit}) — ${distDir}`)
  console.log('| Asset | Raw | gzip-5 | brotli-6 | disk .br | disk .gz |')
  console.log('|---|---:|---:|---:|---:|---:|')
  for (const [rel, info] of Object.entries(report.assets)) {
    console.log(
      `| ${rel} | ${info.rawBytes.toLocaleString()} B (${fmtKb(info.rawBytes)}) | ${info.gz5Bytes.toLocaleString()} B (${fmtKb(info.gz5Bytes)}) | ${info.br6Bytes.toLocaleString()} B (${fmtKb(info.br6Bytes)}) | ${info.diskBrBytes != null ? fmtKb(info.diskBrBytes) : '—'} | ${info.diskGzBytes != null ? fmtKb(info.diskGzBytes) : '—'} |`,
    )
  }
  console.log(
    `| **TOTAL** | **${report.totals.rawBytes.toLocaleString()} B (${fmtKb(report.totals.rawBytes)})** | **${report.totals.gz5Bytes.toLocaleString()} B (${fmtKb(report.totals.gz5Bytes)})** | **${report.totals.br6Bytes.toLocaleString()} B (${fmtKb(report.totals.br6Bytes)})** | | |`,
  )

  const entryKey = findEntryJsAsset(report.assets)
  if (entryKey) {
    const e = report.assets[entryKey]
    console.log(
      `\nEntry chunk (${entryKey}): gz5=${fmtKb(e.gz5Bytes)} (budget <= ${fmtKb(BUDGETS.entryGz5Bytes)}), br6=${fmtKb(e.br6Bytes)} (budget <= ${fmtKb(BUDGETS.entryBr6Bytes)})`,
    )
  }

  if (jsonOut) {
    fs.mkdirSync(path.dirname(jsonOut), { recursive: true })
    fs.writeFileSync(jsonOut, JSON.stringify({ ...report, violations }, null, 2))
    console.log(`Saved bundle report JSON to ${jsonOut}`)
  }

  if (violations.length > 0) {
    console.log(`\nBudget violations (${violations.length}):`)
    for (const v of violations) {
      console.log(`  - ${v.metric}: ${v.actual} > ${v.budget}`)
    }
    if (checkStrict) process.exit(2)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
