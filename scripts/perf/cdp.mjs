/**
 * Zero-dependency Chrome DevTools Protocol (CDP) client & page instrumentation
 * for Node 24+ (uses built-in WebSocket + child_process).
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'google-chrome',
  'chromium',
].filter(Boolean)

export function findChromeBinary() {
  for (const candidate of CHROME_CANDIDATES) {
    if (candidate.startsWith('/')) {
      if (fs.existsSync(candidate)) return candidate
    } else {
      return candidate
    }
  }
  throw new Error('Chrome binary not found; set CHROME_PATH')
}

/**
 * Pure flicker detector: given periodic snapshots `{ ts: number, keys: string[] }[]`,
 * counts items that disappeared for at least `minGapMs` and later reappeared.
 */
export function detectFlickerEvents(samples, minGapMs = 200) {
  const present = new Set()
  /** @type {Map<string, number>} */
  const disappearedAt = new Map()
  let count = 0
  let worstGapMs = 0
  /** @type {Record<string, number>} */
  const byCategory = {}
  /** @type {{ key: string; gapMs: number; vanishedAt: number; reappearedAt: number }[]} */
  const events = []

  for (const sample of samples) {
    const next = new Set(sample.keys)
    for (const key of present) {
      if (!next.has(key) && !disappearedAt.has(key)) {
        disappearedAt.set(key, sample.ts)
      }
    }
    for (const key of next) {
      const goneSince = disappearedAt.get(key)
      if (goneSince !== undefined) {
        const gapMs = sample.ts - goneSince
        disappearedAt.delete(key)
        if (gapMs >= minGapMs) {
          count++
          if (gapMs > worstGapMs) worstGapMs = gapMs
          const cat = key.includes(':') ? key.slice(0, key.indexOf(':')) : 'other'
          byCategory[cat] = (byCategory[cat] ?? 0) + 1
          events.push({ key, gapMs, vanishedAt: goneSince, reappearedAt: sample.ts })
        }
      }
    }
    present.clear()
    for (const k of next) present.add(k)
  }

  return { count, worstGapMs, byCategory, events }
}

/**
 * Script injected via Page.addScriptToEvaluateOnNewDocument before app code executes.
 * Tracks WebGL buffers/VAOs/textures/draws, rAF rate, CLS, LongTasks, FCP, CSP violations,
 * DOM mutations, and periodic stability token samples.
 */
export const PERF_HOOK_SCRIPT = `(() => {
  if (window.__net3dPerf) return;

  const state = {
    webgl: {
      bufCreate: 0,
      bufDelete: 0,
      bufDataBytes: 0,
      vaoCreate: 0,
      vaoDelete: 0,
      texCreate: 0,
      texDelete: 0,
      draws: 0,
      framesWithDraws: 0,
      _drewThisFrame: false,
    },
    rafCount: 0,
    cls: 0,
    clsShifts: 0,
    longTasks: 0,
    tbt: 0,
    fcpMs: null,
    cspViolations: [],
    errors: [],
    domMut: 0,
    probeActive: false,
    probeSamples: [],
    _mutObserver: null,
    _sampleTimer: null,
  };

  function wrapGlProto(proto) {
    if (!proto || proto.__net3dWrapped) return;
    proto.__net3dWrapped = true;

    const wrap = (name, hook) => {
      const orig = proto[name];
      if (typeof orig !== 'function') return;
      proto[name] = function (...args) {
        hook.apply(this, args);
        return orig.apply(this, args);
      };
    };

    wrap('createBuffer', () => { state.webgl.bufCreate++; });
    wrap('deleteBuffer', (b) => { if (b) state.webgl.bufDelete++; });
    wrap('bufferData', (_target, dataOrSize) => {
      if (typeof dataOrSize === 'number') state.webgl.bufDataBytes += dataOrSize;
      else if (dataOrSize && typeof dataOrSize.byteLength === 'number') state.webgl.bufDataBytes += dataOrSize.byteLength;
    });
    wrap('bufferSubData', (_target, _offset, data) => {
      if (data && typeof data.byteLength === 'number') state.webgl.bufDataBytes += data.byteLength;
    });
    wrap('createVertexArray', () => { state.webgl.vaoCreate++; });
    wrap('deleteVertexArray', (v) => { if (v) state.webgl.vaoDelete++; });
    wrap('createTexture', () => { state.webgl.texCreate++; });
    wrap('deleteTexture', (t) => { if (t) state.webgl.texDelete++; });
    for (const drawFn of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
      wrap(drawFn, () => {
        state.webgl.draws++;
        if (!state.webgl._drewThisFrame) {
          state.webgl._drewThisFrame = true;
          state.webgl.framesWithDraws++;
        }
      });
    }
  }

  try { wrapGlProto(window.WebGLRenderingContext && window.WebGLRenderingContext.prototype); } catch {}
  try { wrapGlProto(window.WebGL2RenderingContext && window.WebGL2RenderingContext.prototype); } catch {}

  const origRaf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = function (cb) {
    return origRaf((ts) => {
      state.rafCount++;
      state.webgl._drewThisFrame = false;
      return cb(ts);
    });
  };

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) {
          state.cls += entry.value;
          state.clsShifts++;
        }
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch {}

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        state.longTasks++;
        if (entry.duration > 50) state.tbt += entry.duration - 50;
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch {}

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name === 'first-contentful-paint' && state.fcpMs === null) {
          state.fcpMs = entry.startTime;
        }
      }
    }).observe({ type: 'paint', buffered: true });
  } catch {}

  document.addEventListener('securitypolicyviolation', (e) => {
    state.cspViolations.push({
      directive: e.violatedDirective,
      effectiveDirective: e.effectiveDirective,
      blockedURI: e.blockedURI,
      sourceFile: e.sourceFile,
    });
  });

  window.addEventListener('error', (e) => {
    state.errors.push(String(e.message || e.error || 'error'));
  });
  window.addEventListener('unhandledrejection', (e) => {
    state.errors.push(String(e.reason || 'unhandledrejection'));
  });

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function collectStabilityKeys() {
    const keys = [];
    // 1. Map Alarms rows (only if visible)
    const alarmsPanel = document.querySelector('[aria-label="Map alarms"]');
    if (alarmsPanel && isElementVisible(alarmsPanel)) {
      const inspectBtns = alarmsPanel.querySelectorAll('button');
      for (const btn of inspectBtns) {
        if (btn.textContent && btn.textContent.trim() === 'Inspect') {
          const row = btn.closest('div')?.parentElement;
          const label = (row?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
          if (label) keys.push('alarm:' + label);
        }
      }
    }
    // 2. Leaflet arc labels, bgp pills, link error badges (even if hidden map leaks DOM churn, track prefix)
    const mapRoot = document.querySelector('.leaflet-container');
    if (mapRoot) {
      const hiddenMap = window.getComputedStyle(mapRoot).visibility === 'hidden' || !!mapRoot.closest('.net3d-map-hidden');
      const prefix = hiddenMap ? 'hiddenMap:' : '';
      const markers = mapRoot.querySelectorAll('.leaflet-marker-icon');
      for (const m of markers) {
        const txt = (m.textContent || '').replace(/\\s+/g, ' ').trim();
        if (!txt) continue;
        if (m.closest('.leaflet-arc-labels-pane') || /bps|Gbps|Mbps|kbps/.test(txt)) {
          // Track label presence by its stable anchor or text pattern
          const rect = m.getBoundingClientRect();
          const gx = Math.round(rect.left / 20);
          const gy = Math.round(rect.top / 20);
          keys.push(prefix + 'arcLabel:' + gx + ',' + gy);
        } else if (m.closest('.leaflet-bgp-pills-pane') || /AS\\d+|Transit|Peering|Scrub/.test(txt)) {
          keys.push(prefix + 'bgpPill:' + txt.slice(0, 32));
        } else if (txt.includes('DOWN') || txt.includes('ERR') || txt.includes('BFD')) {
          keys.push(prefix + 'linkErr:' + txt.slice(0, 32));
        }
      }
    }
    // 3. LinkDetailPanel badges (100G / BFD UP / BFD DOWN)
    for (const el of document.querySelectorAll('aside, [role="complementary"]')) {
      if (!isElementVisible(el)) continue;
      const aria = el.getAttribute('aria-label') || '';
      const txt = el.textContent || '';
      if (/BFD UP|BFD DOWN|100G|400G|10G/.test(txt) && !aria.includes('Map alarms')) {
        for (const tok of ['100G', '400G', 'BFD UP', 'BFD DOWN']) {
          if (txt.includes(tok)) keys.push('linkDetail:' + tok);
        }
      }
      // 4. SiteLivePanel corridors
      if (aria === 'Site live operations panel') {
        for (const btn of el.querySelectorAll('button')) {
          const t = (btn.textContent || '').replace(/\\s+/g, ' ').trim();
          if (t.includes('↔') || t.includes('→')) {
            const pair = t.split(/\\d/)[0].trim().slice(0, 48);
            if (pair) keys.push('corridor:' + pair);
          }
        }
      }
      // 5. RackLivePanel links
      if (/Rack/i.test(aria) || txt.includes('Rack links') || txt.includes('Outgoing trunks')) {
        for (const row of el.querySelectorAll('button[aria-label^="Traffic history for "]')) {
          keys.push('rackLink:' + row.getAttribute('aria-label'));
        }
      }
      // 6. DevicePanel optics rows
      if (txt.includes('Optics (gNMI)')) {
        const matches = txt.match(/Ethernet\\d+(?:\\/\\d+)*/g) || [];
        const unique = new Set(matches);
        for (const m of unique) keys.push('optic:' + m);
      }
    }
    return Array.from(new Set(keys));
  }

  function countCssAnims() {
    try {
      const anims = document.getAnimations();
      let totalRunning = 0;
      let visibleRunning = 0;
      let hiddenRunning = 0;
      for (const a of anims) {
        if (a.playState !== 'running') continue;
        totalRunning++;
        const target = a.effect && a.effect.target;
        if (target && target instanceof Element) {
          const st = window.getComputedStyle(target);
          if (st.visibility === 'hidden' || target.closest('.net3d-map-hidden')) hiddenRunning++;
          else visibleRunning++;
        } else {
          visibleRunning++;
        }
      }
      return { totalRunning, visibleRunning, hiddenRunning };
    } catch {
      return { totalRunning: 0, visibleRunning: 0, hiddenRunning: 0 };
    }
  }

  window.__net3dPerf = {
    resetWindow() {
      state.webgl.bufCreate = 0;
      state.webgl.bufDelete = 0;
      state.webgl.bufDataBytes = 0;
      state.webgl.vaoCreate = 0;
      state.webgl.vaoDelete = 0;
      state.webgl.texCreate = 0;
      state.webgl.texDelete = 0;
      state.webgl.draws = 0;
      state.webgl.framesWithDraws = 0;
      state.rafCount = 0;
      state.cls = 0;
      state.clsShifts = 0;
      state.longTasks = 0;
      state.tbt = 0;
      state.domMut = 0;
      state.probeSamples = [];
    },
    startProbe() {
      this.stopProbe();
      state.probeActive = true;
      state.domMut = 0;
      state.probeSamples = [];
      state._mutObserver = new MutationObserver((muts) => {
        state.domMut += muts.length;
      });
      if (document.body) {
        state._mutObserver.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
        });
      }
      const tick = () => {
        if (!state.probeActive) return;
        state.probeSamples.push({ ts: performance.now(), keys: collectStabilityKeys() });
      };
      tick();
      state._sampleTimer = setInterval(tick, 250);
    },
    stopProbe() {
      state.probeActive = false;
      if (state._mutObserver) {
        state._mutObserver.disconnect();
        state._mutObserver = null;
      }
      if (state._sampleTimer) {
        clearInterval(state._sampleTimer);
        state._sampleTimer = null;
      }
    },
    read() {
      return {
        webgl: {
          bufCreate: state.webgl.bufCreate,
          bufDelete: state.webgl.bufDelete,
          bufNet: state.webgl.bufCreate - state.webgl.bufDelete,
          bufDataBytes: state.webgl.bufDataBytes,
          vaoCreate: state.webgl.vaoCreate,
          vaoDelete: state.webgl.vaoDelete,
          texCreate: state.webgl.texCreate,
          texDelete: state.webgl.texDelete,
          draws: state.webgl.draws,
          framesWithDraws: state.webgl.framesWithDraws,
        },
        rafCount: state.rafCount,
        cls: state.cls,
        clsShifts: state.clsShifts,
        longTasks: state.longTasks,
        tbt: state.tbt,
        fcpMs: state.fcpMs,
        cspViolations: state.cspViolations.slice(),
        errors: state.errors.slice(),
        domMut: state.domMut,
        cssAnims: countCssAnims(),
        probeSamples: state.probeSamples.slice(),
      };
    },
  };
})();`

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.nextId = 1
    /** @type {Map<number, { resolve: Function; reject: Function; method: string }>} */
    this.pending = new Map()
    /** @type {Map<string, Set<Function>>} */
    this.listeners = new Map()
    this.ws = null
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl)
      this.ws = ws
      ws.addEventListener('open', () => resolve(), { once: true })
      ws.addEventListener('error', (e) => reject(new Error(`CDP WebSocket error: ${e.message || 'failed'}`)), { once: true })
      ws.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data))
        if (msg.id !== undefined) {
          const p = this.pending.get(msg.id)
          if (p) {
            this.pending.delete(msg.id)
            if (msg.error) p.reject(new Error(`CDP ${p.method} failed: ${msg.error.message}`))
            else p.resolve(msg.result)
          }
        } else if (msg.method) {
          const set = this.listeners.get(msg.method)
          if (set) {
            for (const fn of set) fn(msg.params)
          }
        }
      })
      ws.addEventListener('close', () => {
        for (const p of this.pending.values()) p.reject(new Error('CDP socket closed'))
        this.pending.clear()
      })
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event).add(fn)
    return () => this.listeners.get(event)?.delete(fn)
  }

  async eval(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      throw new Error(`Page eval error: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`)
    }
    return res.result?.value
  }

  close() {
    try {
      this.ws?.close()
    } catch {}
  }
}

export async function launchChrome({ width = 1440, height = 900, injectHook = true } = {}) {
  const chromeBin = findChromeBinary()
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'net3d-cdp-'))

  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--window-size=${width},${height}`,
    '--force-device-scale-factor=1',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--mute-audio',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ]

  const child = spawn(chromeBin, args, { stdio: ['ignore', 'ignore', 'pipe'] })

  const browserWsUrl = await new Promise((resolve, reject) => {
    let stderr = ''
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for Chrome DevTools:\n${stderr}`)), 15_000)
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
      const m = stderr.match(/DevTools listening on (ws:\/\/\S+)/)
      if (m) {
        clearTimeout(timer)
        resolve(m[1])
      }
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Chrome exited prematurely (${code}):\n${stderr}`))
    })
  })

  // Discover page target via /json/list
  const parsed = new URL(browserWsUrl)
  const listRes = await fetch(`http://${parsed.host}/json/list`)
  const targets = await listRes.json()
  let pageTarget = targets.find((t) => t.type === 'page')
  if (!pageTarget) {
    const newRes = await fetch(`http://${parsed.host}/json/new?about:blank`, { method: 'PUT' })
    pageTarget = await newRes.json()
  }

  const cdp = new CdpSession(pageTarget.webSocketDebuggerUrl)
  await cdp.connect()

  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Network.enable')
  await cdp.send('Performance.enable')
  await cdp.send('HeapProfiler.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  })

  if (injectHook) {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PERF_HOOK_SCRIPT })
  }

  async function close() {
    cdp.close()
    try {
      child.kill('SIGTERM')
    } catch {}
    await new Promise((r) => setTimeout(r, 200))
    try {
      if (child.exitCode === null) child.kill('SIGKILL')
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true })
    } catch {}
  }

  return { cdp, close, host: parsed.host }
}

export async function waitForWebGLIdle(cdp, quietMs = 600, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  let lastFrames = -1
  let quietSince = Date.now()
  while (Date.now() < deadline) {
    const frames = await cdp.eval(`window.__net3dPerf ? window.__net3dPerf.read().webgl.framesWithDraws : 0`)
    if (frames !== lastFrames) {
      lastFrames = frames
      quietSince = Date.now()
    } else if (Date.now() - quietSince >= quietMs) {
      return true
    }
    await sleep(150)
  }
  return false
}

export async function waitForCondition(cdp, predicateJs, timeoutMs = 20_000, pollMs = 150) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const ok = await cdp.eval(`Boolean(${predicateJs})`)
    if (ok) return true
    await new Promise((r) => setTimeout(r, pollMs))
  }
  return false
}

export const VIEW_DEFS = [
  { id: 'map', name: '1_Map_Physical', defaultWindowSec: 32 },
  { id: 'map-logical', name: '2_Map_Logical', defaultWindowSec: 32 },
  { id: 'inspect', name: '3_Map_AlarmInspect', defaultWindowSec: 32 },
  { id: 'status', name: '4_Status_Page', defaultWindowSec: 32 },
  { id: 'site', name: '5_Site_3D_ams1', defaultWindowSec: 32 },
  { id: 'site-thermal', name: '6_Site_3D_Thermal', defaultWindowSec: 20 },
  { id: 'site-power', name: '7_Site_3D_Power', defaultWindowSec: 20 },
  { id: 'diagram', name: '8_Site_2D_Diagram', defaultWindowSec: 32 },
  { id: 'rack', name: '9_Rack_3D_DevicePanel', defaultWindowSec: 30 },
  { id: 'rack-live', name: '10_Rack_3D_RackLive', defaultWindowSec: 28 },
  { id: 'bgp', name: '11_Map_BGP_Detail', defaultWindowSec: 24 },
]

export function resolveViews(spec) {
  if (!spec || spec === 'all') return VIEW_DEFS
  const wanted = new Set(spec.split(',').map((s) => s.trim()).filter(Boolean))
  const matched = VIEW_DEFS.filter((v) => wanted.has(v.id) || wanted.has(v.name))
  if (matched.length === 0) {
    throw new Error(`Unknown views "${spec}". Valid: ${VIEW_DEFS.map((v) => v.id).join(', ')}`)
  }
  return matched
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function selectComboboxOption(cdp, inputAriaLabel, query, matchText, listboxAriaLabel) {
  const ok = await cdp.eval(`(() => {
    const input = document.querySelector('input[aria-label=${JSON.stringify(inputAriaLabel)}]');
    if (!input) return false;
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(query)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`)
  if (!ok) throw new Error(`Combobox input "${inputAriaLabel}" not found`)
  const listed = await waitForCondition(
    cdp,
    `document.querySelectorAll('[role="listbox"][aria-label=${JSON.stringify(listboxAriaLabel)}] [role="option"]').length > 0`,
    12_000,
  )
  if (!listed) throw new Error(`No options appeared for "${inputAriaLabel}" query "${query}"`)
  const clicked = await cdp.eval(`(() => {
    const opts = Array.from(document.querySelectorAll('[role="listbox"][aria-label=${JSON.stringify(listboxAriaLabel)}] [role="option"]'));
    const target = opts.find((o) => (o.textContent || '').toLowerCase().includes(${JSON.stringify(matchText.toLowerCase())})) || opts[0];
    if (!target) return false;
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return true;
  })()`)
  if (!clicked) throw new Error(`Could not select option "${matchText}" in "${listboxAriaLabel}"`)
}

async function clickButtonByText(cdp, text, scopeSelector = 'body') {
  return cdp.eval(`(() => {
    const root = document.querySelector(${JSON.stringify(scopeSelector)}) || document;
    const btns = Array.from(root.querySelectorAll('button'));
    const exact = btns.find((b) => (b.textContent || '').trim() === ${JSON.stringify(text)});
    const partial = exact || btns.find((b) => (b.textContent || '').trim().includes(${JSON.stringify(text)}));
    if (!partial) return false;
    partial.click();
    return true;
  })()`)
}

/**
 * Navigates from a fresh page load of baseUrl directly to the requested viewId
 * and waits for its primary content + WebGL/Leaflet settle.
 */
export async function navigateToView(cdp, baseUrl, viewId, { settleMs = 2500 } = {}) {
  await cdp.send('Page.navigate', { url: baseUrl })
  const mapReady = await waitForCondition(
    cdp,
    `document.querySelector('.leaflet-container') && /\\d+ sites/.test(document.body.textContent || '')`,
    25_000,
  )
  if (!mapReady) throw new Error(`Map failed to load at ${baseUrl}`)
  // Wait for circuits, routes, backbone, and live telemetry overlays to finish initial fetch so map state is deterministic
  await waitForCondition(
    cdp,
    `(() => {
      if (document.querySelectorAll('.leaflet-pane svg path').length === 0) return false;
      const res = performance.getEntriesByType('resource');
      const done = (p) => res.some((r) => r.name.includes(p) && r.responseEnd > 0);
      return done('/api/circuit-routes') && done('/api/telemetry/circuits') && done('/api/telemetry/topology/backbone') && done('/api/telemetry/bgp');
    })()`,
    15_000,
  )

  if (viewId === 'map') {
    await sleep(settleMs)
    return
  }

  if (viewId === 'map-logical') {
    await waitForCondition(cdp, `document.querySelector('[aria-label="view mode"]')`, 10_000)
    await clickButtonByText(cdp, 'Logical', '[aria-label="view mode"]')
    await waitForCondition(cdp, `document.querySelector('.map-logical-mode')`, 10_000)
    await sleep(settleMs)
    return
  }

  if (viewId === 'inspect') {
    await waitForCondition(
      cdp,
      `document.querySelector('[aria-label="Map alarms"], [aria-label="Expand map alarms"]')`,
      15_000,
    )
    await cdp.eval(`(() => {
      const expand = document.querySelector('[aria-label="Expand map alarms"]');
      if (expand) expand.click();
    })()`)
    const opened = await waitForCondition(
      cdp,
      `Array.from(document.querySelectorAll('[aria-label="Map alarms"] button')).some((b) => b.textContent.trim() === 'Inspect')`,
      15_000,
    )
    if (opened) {
      await cdp.eval(`(() => {
        const panel = document.querySelector('[aria-label="Map alarms"]');
        const btns = Array.from(panel.querySelectorAll('button')).filter((b) => b.textContent.trim() === 'Inspect');
        // Prefer a non-BGP, non-device link alarm so LinkDetailPanel opens
        const linkBtn = btns.find((b) => {
          const rowTxt = (b.closest('div')?.parentElement?.textContent || '');
          return !rowTxt.includes('BGP') && (rowTxt.includes('↔') || rowTxt.includes('LINK') || rowTxt.includes('BFD') || rowTxt.includes('ERR'));
        }) || btns[0];
        if (linkBtn) linkBtn.click();
      })()`)
      await waitForCondition(cdp, `!document.querySelector('[aria-label="Map alarms"]')`, 8_000)
    }
    await sleep(settleMs)
    return
  }

  if (viewId === 'status') {
    await waitForCondition(cdp, `document.querySelector('[aria-label^="System and telemetry status"]')`, 10_000)
    await cdp.eval(`document.querySelector('[aria-label^="System and telemetry status"]').click()`)
    await waitForCondition(cdp, `document.querySelector('[aria-label="System and Telemetry Status"]')`, 10_000)
    await sleep(settleMs)
    return
  }

  if (viewId === 'bgp') {
    await waitForCondition(cdp, `document.querySelector('[aria-label="view mode"]')`, 10_000)
    await clickButtonByText(cdp, 'Logical', '[aria-label="view mode"]')
    await waitForCondition(cdp, `document.querySelector('.map-logical-mode')`, 10_000)
    // Enable BGP external toggle
    await waitForCondition(cdp, `(document.body.textContent || '').includes('BGP external')`, 10_000)
    await cdp.eval(`(() => {
      const spans = Array.from(document.querySelectorAll('span'));
      const bgpSpan = spans.find((s) => s.textContent.trim() === 'BGP external');
      const btn = bgpSpan?.closest('button, label') || bgpSpan?.parentElement;
      if (btn) btn.click();
    })()`)
    const hasPills = await waitForCondition(
      cdp,
      `document.querySelectorAll('.leaflet-bgp-pills-pane .leaflet-marker-icon, .leaflet-marker-pane .leaflet-marker-icon').length > 0`,
      15_000,
    )
    if (hasPills) {
      await sleep(800)
      await cdp.eval(`(() => {
        const markers = Array.from(document.querySelectorAll('.leaflet-marker-icon'));
        const bgp = markers.find((m) => m.closest('.leaflet-bgp-pills-pane') || /AS\\d+|Transit|Peering|IX|Scrub/i.test(m.textContent || ''));
        if (bgp) bgp.click();
      })()`)
    }
    await sleep(settleMs)
    return
  }

  if (viewId === 'site' || viewId === 'site-thermal' || viewId === 'site-power' || viewId === 'diagram') {
    await selectComboboxOption(cdp, 'Find site', 'AMS1', 'AMS1', 'Sites')
    await waitForCondition(cdp, `document.querySelector('[aria-label="Site camera presets"]')`, 25_000)
    await waitForCondition(cdp, `document.querySelector('canvas') && document.querySelector('canvas').width > 100`, 15_000)
    await sleep(Math.max(settleMs, 2500))

    if (viewId === 'site-thermal') {
      await clickButtonByText(cdp, 'Thermal', '[aria-label="Site traffic lens"]')
      await sleep(settleMs)
    } else if (viewId === 'site-power') {
      await clickButtonByText(cdp, 'Power', '[aria-label="Site traffic lens"]')
      await sleep(settleMs)
    } else if (viewId === 'diagram') {
      await clickButtonByText(cdp, 'Logical', '[aria-label="view mode"]')
      await waitForCondition(cdp, `document.querySelector('svg g')`, 15_000)
      await sleep(settleMs)
    }
    return
  }

  if (viewId === 'rack' || viewId === 'rack-live') {
    // Wait for device index to finish loading before searching
    await waitForCondition(
      cdp,
      `(() => {
        const inp = document.querySelector('input[aria-label="Find device"]');
        return inp && !/loading/.test(inp.placeholder || '');
      })()`,
      20_000,
    )
    await selectComboboxOption(cdp, 'Find device', 'AMS1-spine-01', 'AMS1-spine-01', 'Devices')
    await waitForCondition(cdp, `document.querySelector('[aria-label="Cabinet camera presets"]')`, 25_000)
    await waitForCondition(cdp, `(document.body.textContent || '').includes('Port allocation')`, 15_000)
    await sleep(Math.max(settleMs, 2500))

    if (viewId === 'rack-live') {
      await cdp.eval(`(() => {
        const btn = document.querySelector('button[title="Back to rack live overview"]')
          || Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === '✕');
        if (btn) btn.click();
      })()`)
      await waitForCondition(
        cdp,
        `!(document.body.textContent || '').includes('Port allocation')`,
        10_000,
      )
      await sleep(settleMs)
    }
    return
  }

  throw new Error(`Unhandled viewId: ${viewId}`)
}
