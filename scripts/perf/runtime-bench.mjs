#!/usr/bin/env node
/**
 * Runtime, stability-probe, WebGL resource, cold-load, and forced-GC soak benchmark
 * against a production build of the web client, with a recorded or read-only proxied API (zero external deps).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { detectFlickerEvents, launchChrome, navigateToView, resolveViews, waitForCondition } from './cdp.mjs'
import { buildBundleReport, evaluateBudgets } from './bundle-report.mjs'
import { startReplayServer } from './replay-server.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function median(arr) {
  if (!arr.length) return 0
  const s = [...arr].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

function percentile(arr, p) {
  if (!arr.length) return 0
  const s = [...arr].sort((a, b) => a - b)
  const idx = Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)
  return s[Math.max(0, idx)]
}

function metricsMap(metricsList) {
  const m = {}
  for (const { name, value } of metricsList || []) m[name] = value
  return m
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function attachNetworkTracker(cdp) {
  const inflight = new Map()
  let completed = []

  const offReq = cdp.on('Network.requestWillBeSent', (p) => {
    inflight.set(p.requestId, {
      url: p.request.url,
      type: p.type,
      initiatorType: p.initiator?.type || 'other',
      startTime: p.timestamp,
      encodedBytes: 0,
      decodedBytes: 0,
      status: 0,
    })
  })
  const offResp = cdp.on('Network.responseReceived', (p) => {
    const rec = inflight.get(p.requestId)
    if (rec) {
      rec.status = p.response.status
      rec.mimeType = p.response.mimeType
      rec.fromDiskCache = Boolean(p.response.fromDiskCache)
    }
  })
  const offFin = cdp.on('Network.loadingFinished', (p) => {
    const rec = inflight.get(p.requestId)
    if (rec) {
      rec.encodedBytes = p.encodedDataLength || 0
      completed.push(rec)
      inflight.delete(p.requestId)
    }
  })
  const offData = cdp.on('Network.dataReceived', (p) => {
    const rec = inflight.get(p.requestId)
    if (rec) rec.decodedBytes += p.dataLength || 0
  })

  return {
    reset() {
      completed = []
    },
    snapshot() {
      return completed.slice()
    },
    detach() {
      offReq()
      offResp()
      offFin()
      offData()
    },
  }
}

async function runColdLoad(baseUrl, runs = 5) {
  const results = []
  for (let i = 0; i < runs; i++) {
    const { cdp, close } = await launchChrome({ width: 1440, height: 900, injectHook: true })
    try {
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
      const net = attachNetworkTracker(cdp)
      const loadavgBefore = os.loadavg()[0]
      const m0 = metricsMap((await cdp.send('Performance.getMetrics')).metrics)
      const t0 = performance.now()
      await cdp.send('Page.navigate', { url: baseUrl })
      await waitForCondition(
        cdp,
        `document.querySelector('.leaflet-container') && /\\d+ sites/.test(document.body.textContent || '') && document.querySelectorAll('.leaflet-pane svg path').length > 0`,
        25_000,
        25,
      )
      const usableMs = Math.round(performance.now() - t0)
      // Wait 2.5s extra to catch any idle-preloaded chunks & post-load initial API burst
      await sleep(2500)
      const m1 = metricsMap((await cdp.send('Performance.getMetrics')).metrics)
      const perf = await cdp.eval(`window.__net3dPerf.read()`)
      const navTiming = await cdp.eval(`(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        return nav ? { dclMs: nav.domContentLoadedEventEnd, loadMs: nav.loadEventEnd } : { dclMs: 0, loadMs: 0 };
      })()`)
      const reqs = net.snapshot()
      net.detach()

      const jsReqs = reqs.filter((r) => /\.js(\?|$)/.test(r.url) && r.url.startsWith(baseUrl))
      const blockingJsReqs = jsReqs.filter((r) => /\/assets\/index-/.test(r.url))
      const apiReqs = reqs.filter((r) => r.url.startsWith(`${baseUrl}/api/`))

      results.push({
        run: i + 1,
        loadavg1m: Number(loadavgBefore.toFixed(2)),
        usableMs,
        fcpMs: perf.fcpMs != null ? Math.round(perf.fcpMs) : null,
        dclMs: Math.round(navTiming.dclMs || 0),
        taskMs: Math.round(((m1.TaskDuration || 0) - (m0.TaskDuration || 0)) * 1000),
        scriptMs: Math.round(((m1.ScriptDuration || 0) - (m0.ScriptDuration || 0)) * 1000),
        styleMs: Math.round(((m1.RecalcStyleDuration || 0) - (m0.RecalcStyleDuration || 0)) * 1000),
        layoutMs: Math.round(((m1.LayoutDuration || 0) - (m0.LayoutDuration || 0)) * 1000),
        longTasks: perf.longTasks,
        tbtMs: Math.round(perf.tbt),
        heapMb: Number(((m1.JSHeapUsedSize || 0) / (1024 * 1024)).toFixed(2)),
        blockingJsWireBytes: blockingJsReqs.reduce((s, r) => s + r.encodedBytes, 0),
        totalJsWireBytes: jsReqs.reduce((s, r) => s + r.encodedBytes, 0),
        totalJsDecodedBytes: jsReqs.reduce((s, r) => s + r.decodedBytes, 0),
        apiReqCount: apiReqs.length,
        apiWireBytes: apiReqs.reduce((s, r) => s + r.encodedBytes, 0),
        apiDecodedBytes: apiReqs.reduce((s, r) => s + r.decodedBytes, 0),
        cspViolations: perf.cspViolations.length,
        errors: perf.errors.length,
      })
    } finally {
      await close()
    }
  }

  return {
    runs: results,
    usableMsMedian: Math.round(median(results.map((r) => r.usableMs))),
    usableMsRange: [Math.min(...results.map((r) => r.usableMs)), Math.max(...results.map((r) => r.usableMs))],
    fcpMsMedian: Math.round(median(results.map((r) => r.fcpMs ?? 0))),
    taskMsMedian: Math.round(median(results.map((r) => r.taskMs))),
    scriptMsMedian: Math.round(median(results.map((r) => r.scriptMs))),
    styleMsMedian: Math.round(median(results.map((r) => r.styleMs))),
    layoutMsMedian: Math.round(median(results.map((r) => r.layoutMs))),
    longTasksMedian: Math.round(median(results.map((r) => r.longTasks))),
    heapMbMedian: Number(median(results.map((r) => r.heapMb)).toFixed(2)),
    blockingJsWireBytesMedian: Math.round(median(results.map((r) => r.blockingJsWireBytes))),
    totalJsWireBytesMedian: Math.round(median(results.map((r) => r.totalJsWireBytes))),
    totalJsDecodedBytesMedian: Math.round(median(results.map((r) => r.totalJsDecodedBytes))),
    apiReqsMedian: Math.round(median(results.map((r) => r.apiReqCount))),
    apiWireBytesMedian: Math.round(median(results.map((r) => r.apiWireBytes))),
    apiDecodedBytesMedian: Math.round(median(results.map((r) => r.apiDecodedBytes))),
    cspViolationsMax: Math.max(...results.map((r) => r.cspViolations)),
    loadavgRange: [
      Math.min(...results.map((r) => r.loadavg1m)),
      Math.max(...results.map((r) => r.loadavg1m)),
    ],
  }
}

async function runSteadyView(baseUrl, view, windowSecOverride) {
  const windowSec = windowSecOverride ?? view.defaultWindowSec
  const { cdp, close } = await launchChrome({ width: 1440, height: 900, injectHook: true })
  try {
    const net = attachNetworkTracker(cdp)
    await navigateToView(cdp, baseUrl, view.id, { settleMs: 2500 })

    // Reset counters and start stability probe
    net.reset()
    await cdp.eval(`window.__net3dPerf.resetWindow(); window.__net3dPerf.startProbe();`)
    const loadavg1m = Number(os.loadavg()[0].toFixed(2))
    const mStart = metricsMap((await cdp.send('Performance.getMetrics')).metrics)
    let prevTask = mStart.TaskDuration || 0
    const per2sTaskMs = []

    const ticks = Math.max(1, Math.round(windowSec / 2))
    const actualStart = performance.now()
    for (let t = 0; t < ticks; t++) {
      await sleep(2000)
      const mNow = metricsMap((await cdp.send('Performance.getMetrics')).metrics)
      const curTask = mNow.TaskDuration || 0
      per2sTaskMs.push((curTask - prevTask) * 1000)
      prevTask = curTask
    }
    const elapsedSec = (performance.now() - actualStart) / 1000
    const mEnd = metricsMap((await cdp.send('Performance.getMetrics')).metrics)
    await cdp.eval(`window.__net3dPerf.stopProbe()`)
    const perf = await cdp.eval(`window.__net3dPerf.read()`)
    const reqs = net.snapshot().filter((r) => r.url.startsWith(`${baseUrl}/api/`))
    net.detach()

    const taskMsTotal = ((mEnd.TaskDuration || 0) - (mStart.TaskDuration || 0)) * 1000
    const scriptMsTotal = ((mEnd.ScriptDuration || 0) - (mStart.ScriptDuration || 0)) * 1000
    const styleMsTotal = ((mEnd.RecalcStyleDuration || 0) - (mStart.RecalcStyleDuration || 0)) * 1000
    const flickers = detectFlickerEvents(perf.probeSamples || [], 200)
    const wireBytes = reqs.reduce((s, r) => s + r.encodedBytes, 0)
    const decBytes = reqs.reduce((s, r) => s + r.decodedBytes, 0)
    const perMinScale = 60 / elapsedSec

    return {
      view: view.name,
      windowSec: Number(elapsedSec.toFixed(1)),
      loadavg1m,
      taskPct: Number(((taskMsTotal / (elapsedSec * 1000)) * 100).toFixed(2)),
      per2sMedMs: Math.round(median(per2sTaskMs)),
      per2sP95Ms: Math.round(percentile(per2sTaskMs, 95)),
      scriptMs: Math.round(scriptMsTotal),
      styleMs: Math.round(styleMsTotal),
      longTasks: perf.longTasks,
      rafFps: Number((perf.rafCount / elapsedSec).toFixed(2)),
      webglFps: Number((perf.webgl.framesWithDraws / elapsedSec).toFixed(2)),
      draws: perf.webgl.draws,
      bufCreate: perf.webgl.bufCreate,
      bufDelete: perf.webgl.bufDelete,
      bufNet: perf.webgl.bufNet,
      bufDataKb: Number((perf.webgl.bufDataBytes / 1024).toFixed(1)),
      vaoCreate: perf.webgl.vaoCreate,
      vaoDelete: perf.webgl.vaoDelete,
      cssAnims: perf.cssAnims.totalRunning,
      cssAnimsVisible: perf.cssAnims.visibleRunning,
      cssAnimsHidden: perf.cssAnims.hiddenRunning,
      reqPerMin: Number((reqs.length * perMinScale).toFixed(1)),
      wireKbPerMin: Number(((wireBytes / 1024) * perMinScale).toFixed(1)),
      decKbPerMin: Number(((decBytes / 1024) * perMinScale).toFixed(1)),
      cls: Number(perf.cls.toFixed(4)),
      clsShifts: perf.clsShifts,
      domMut: perf.domMut,
      flickers: flickers.count,
      worstGapMs: Math.round(flickers.worstGapMs),
      flickerByCategory: flickers.byCategory,
      cspViolations: perf.cspViolations.length,
      errors: perf.errors.length,
    }
  } finally {
    await close()
  }
}

async function runSoak(baseUrl, view, soakSec = 180) {
  const { cdp, close } = await launchChrome({ width: 1440, height: 900, injectHook: true })
  try {
    await navigateToView(cdp, baseUrl, view.id, { settleMs: 3000 })
    await cdp.eval(`window.__net3dPerf.resetWindow()`)

    const samples = []
    const stepSec = 30
    const steps = Math.max(1, Math.round(soakSec / stepSec))

    const sampleNow = async (elapsedSec) => {
      await cdp.send('HeapProfiler.collectGarbage')
      await sleep(150)
      const m = metricsMap((await cdp.send('Performance.getMetrics')).metrics)
      const perf = await cdp.eval(`window.__net3dPerf.read()`)
      samples.push({
        tSec: elapsedSec,
        heapMb: Number(((m.JSHeapUsedSize || 0) / (1024 * 1024)).toFixed(2)),
        nodes: m.Nodes || 0,
        listeners: m.JSEventListeners || 0,
        bufCreate: perf.webgl.bufCreate,
        bufDelete: perf.webgl.bufDelete,
        bufNet: perf.webgl.bufNet,
        bufDataKb: Number((perf.webgl.bufDataBytes / 1024).toFixed(1)),
        cspViolations: perf.cspViolations.length,
      })
    }

    await sampleNow(0)
    for (let s = 1; s <= steps; s++) {
      await sleep(stepSec * 1000)
      await sampleNow(s * stepSec)
    }

    const first = samples[0]
    const last = samples[samples.length - 1]
    const minutes = Math.max(0.5, last.tSec / 60)
    const heapSlopeMbPerMin = Number(((last.heapMb - first.heapMb) / minutes).toFixed(3))

    return {
      view: view.name,
      soakSec,
      heapStartMb: first.heapMb,
      heapEndMb: last.heapMb,
      heapSlopeMbPerMin,
      nodesStart: first.nodes,
      nodesEnd: last.nodes,
      listenersStart: first.listeners,
      listenersEnd: last.listeners,
      bufCreate: last.bufCreate,
      bufDelete: last.bufDelete,
      bufNet: last.bufNet,
      bufDataKb: last.bufDataKb,
      cspViolations: last.cspViolations,
      samples,
    }
  } finally {
    await close()
  }
}

function currentCommit() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return 'unknown'
  }
}

async function main() {
  const args = process.argv.slice(2)
  let doCold = false
  let coldRuns = 5
  let viewsSpec = null
  let windowSec = null
  let soakSec = 0
  let soakViewsSpec = 'map,site'
  let apiUpstream = 'http://127.0.0.1:18189'
  let port = 18190
  let jsonOut = null
  let distDir = undefined
  let externalServer = false
  let gzipOnly = false

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--cold') doCold = true
    else if (args[i] === '--cold-runs' && args[i + 1]) coldRuns = Number(args[++i])
    else if (args[i] === '--views' && args[i + 1]) viewsSpec = args[++i]
    else if (args[i] === '--window-sec' && args[i + 1]) windowSec = Number(args[++i])
    else if (args[i] === '--soak-sec' && args[i + 1]) soakSec = Number(args[++i])
    else if (args[i] === '--soak-views' && args[i + 1]) soakViewsSpec = args[++i]
    else if (args[i] === '--api' && args[i + 1]) apiUpstream = args[++i]
    else if (args[i] === '--port' && args[i + 1]) port = Number(args[++i])
    else if (args[i] === '--dist' && args[i + 1]) distDir = path.resolve(args[++i])
    else if (args[i] === '--json' && args[i + 1]) jsonOut = path.resolve(args[++i])
    else if (args[i] === '--external-server') externalServer = true
    else if (args[i] === '--gzip-only') gzipOnly = true
  }

  if (!doCold && !viewsSpec && soakSec <= 0) {
    doCold = true
    viewsSpec = 'all'
  }

  let srv = null
  const baseUrl = `http://127.0.0.1:${port}`
  if (!externalServer) {
    srv = await startReplayServer({ distDir, port, apiUpstream, gzipOnly })
  }

  const out = {
    commit: currentCommit(),
    timestamp: new Date().toISOString(),
    loadavgStart: os.loadavg().map((n) => Number(n.toFixed(2))),
    bundle: buildBundleReport(distDir),
    cold: null,
    views: {},
    soak: {},
    violations: [],
  }

  try {
    if (doCold) {
      console.log(`\n[bench] Running ${coldRuns}x Cold First Load against ${baseUrl}...`)
      out.cold = await runColdLoad(baseUrl, coldRuns)
      console.log(
        `  Cold median: usable=${out.cold.usableMsMedian}ms (${out.cold.usableMsRange.join('–')}ms), FCP=${out.cold.fcpMsMedian}ms, task=${out.cold.taskMsMedian}ms, script=${out.cold.scriptMsMedian}ms, longTasks=${out.cold.longTasksMedian}, heap=${out.cold.heapMbMedian}MB, blockingJS=${(out.cold.blockingJsWireBytesMedian / 1024).toFixed(1)}kB, totalJS=${(out.cold.totalJsWireBytesMedian / 1024).toFixed(1)}kB, API=${(out.cold.apiWireBytesMedian / 1024).toFixed(1)}kB (${out.cold.apiReqsMedian} reqs), CSP=${out.cold.cspViolationsMax}, loadavg=${out.cold.loadavgRange.join('–')}`,
      )
    }

    if (viewsSpec) {
      const views = resolveViews(viewsSpec)
      console.log(`\n[bench] Running steady-state probe across ${views.length} view(s)...`)
      console.log('| View | Task % (med/p95) | Scr/Sty | rAF/GL fps (draws, buf net, kB) | Anims | Req/m (wire/dec kB/m) | CLS | Mut | Flickers (gap) | CSP |')
      console.log('|---|---:|---:|---|---:|---|---:|---:|---|---:|')
      for (const view of views) {
        const res = await runSteadyView(baseUrl, view, windowSec)
        out.views[view.name] = res
        console.log(
          `| ${res.view} (${res.windowSec}s, ${res.loadavg1m}) | ${res.taskPct}% (${res.per2sMedMs}/${res.per2sP95Ms}ms) | ${res.scriptMs}/${res.styleMs}ms | ${res.rafFps}/${res.webglFps} (${res.draws}, +${res.bufCreate}/-${res.bufDelete}=${res.bufNet}, ${res.bufDataKb}kB) | ${res.cssAnims} (${res.cssAnimsHidden}h) | ${res.reqPerMin} (${res.wireKbPerMin}/${res.decKbPerMin}) | ${res.cls} (${res.clsShifts}) | ${res.domMut} | ${res.flickers} (${res.worstGapMs}ms) | ${res.cspViolations} |`,
        )
      }
    }

    if (soakSec > 0) {
      const soakViews = resolveViews(soakViewsSpec)
      console.log(`\n[bench] Running ${soakSec}s forced-GC soak on ${soakViews.map((v) => v.name).join(', ')}...`)
      for (const view of soakViews) {
        const res = await runSoak(baseUrl, view, soakSec)
        out.soak[view.name] = res
        console.log(
          `  Soak ${res.view} (${soakSec}s): heap ${res.heapStartMb}→${res.heapEndMb} MB (${res.heapSlopeMbPerMin} MB/min), nodes ${res.nodesStart}→${res.nodesEnd}, listeners ${res.listenersStart}→${res.listenersEnd}, buf +${res.bufCreate}/-${res.bufDelete} net=${res.bufNet}, bufData=${res.bufDataKb}kB, CSP=${res.cspViolations}`,
        )
      }
    }

    out.violations = evaluateBudgets(out)
    if (jsonOut) {
      fs.mkdirSync(path.dirname(jsonOut), { recursive: true })
      fs.writeFileSync(jsonOut, JSON.stringify(out, null, 2))
      console.log(`\nSaved runtime benchmark JSON to ${jsonOut}`)
    }
  } finally {
    if (srv) await srv.close()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main()
}
