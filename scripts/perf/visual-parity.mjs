#!/usr/bin/env node
/**
 * Deterministic visual-parity recorder & pixel-exact PNG differ (zero external deps).
 * Uses Node built-in zlib to decode/encode PNGs and compare RGBA buffers pixel by pixel.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { launchChrome, navigateToView, resolveViews, waitForWebGLIdle } from './cdp.mjs'
import { startReplayServer } from './replay-server.mjs'

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

// Standard IEEE 802.3 CRC32 table for PNG chunk checksums
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    tbl[n] = c >>> 0
  }
  return tbl
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function makeChunk(type, data) {
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

/** Encode an 8-bit RGBA buffer into a valid PNG buffer. */
export function encodePng(width, height, rgba) {
  if (rgba.length !== width * height * 4) {
    throw new Error(`Expected ${width * height * 4} RGBA bytes, got ${rgba.length}`)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  const stride = width * 4
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const idat = zlib.deflateSync(raw, { level: 6 })
  return Buffer.concat([PNG_SIG, makeChunk('IHDR', ihdr), makeChunk('IDAT', idat), makeChunk('IEND', Buffer.alloc(0))])
}

function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

/** Decode an 8-bit RGB or RGBA non-interlaced PNG buffer into `{ width, height, rgba }`. */
export function decodePng(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Invalid PNG signature')
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idatChunks = []

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buf.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || data[12] !== 0) {
        throw new Error(`Unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType} interlace=${data[12]}`)
      }
    } else if (type === 'IDAT') {
      idatChunks.push(data)
    } else if (type === 'IEND') {
      break
    }
  }

  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks))
  const reconstructed = Buffer.alloc(height * stride)

  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)]
    const srcRow = y * (stride + 1) + 1
    const dstRow = y * stride
    for (let x = 0; x < stride; x++) {
      const rawByte = inflated[srcRow + x]
      const a = x >= bpp ? reconstructed[dstRow + x - bpp] : 0
      const b = y > 0 ? reconstructed[dstRow - stride + x] : 0
      const c = x >= bpp && y > 0 ? reconstructed[dstRow - stride + x - bpp] : 0
      let val
      if (filter === 0) val = rawByte
      else if (filter === 1) val = (rawByte + a) & 0xff
      else if (filter === 2) val = (rawByte + b) & 0xff
      else if (filter === 3) val = (rawByte + ((a + b) >>> 1)) & 0xff
      else if (filter === 4) val = (rawByte + paethPredictor(a, b, c)) & 0xff
      else throw new Error(`Unknown PNG filter ${filter}`)
      reconstructed[dstRow + x] = val
    }
  }

  if (bpp === 4) return { width, height, rgba: reconstructed }
  const rgba = Buffer.alloc(width * height * 4)
  for (let i = 0, j = 0; i < reconstructed.length; i += 3, j += 4) {
    rgba[j] = reconstructed[i]
    rgba[j + 1] = reconstructed[i + 1]
    rgba[j + 2] = reconstructed[i + 2]
    rgba[j + 3] = 255
  }
  return { width, height, rgba }
}

/**
 * Pixel-exact RGBA comparison of two PNG buffers.
 * Optionally generates a visual diff PNG buffer when `createDiffPng` is true.
 */
export function diffPngBuffers(aBuf, bBuf, { createDiffPng = false } = {}) {
  const a = decodePng(aBuf)
  const b = decodePng(bBuf)
  if (a.width !== b.width || a.height !== b.height) {
    return {
      width: a.width,
      height: a.height,
      diffPixels: Math.max(a.width * a.height, b.width * b.height),
      maxChannelDelta: 255,
      diffPng: null,
    }
  }
  const totalPixels = a.width * a.height
  let diffPixels = 0
  let maxChannelDelta = 0
  const diffRgba = createDiffPng ? Buffer.alloc(totalPixels * 4) : null

  for (let p = 0; p < totalPixels; p++) {
    const i = p * 4
    const dr = Math.abs(a.rgba[i] - b.rgba[i])
    const dg = Math.abs(a.rgba[i + 1] - b.rgba[i + 1])
    const db = Math.abs(a.rgba[i + 2] - b.rgba[i + 2])
    const da = Math.abs(a.rgba[i + 3] - b.rgba[i + 3])
    const m = Math.max(dr, dg, db, da)
    if (m > 0) {
      diffPixels++
      if (m > maxChannelDelta) maxChannelDelta = m
      if (diffRgba) {
        diffRgba[i] = 255
        diffRgba[i + 1] = 0
        diffRgba[i + 2] = 128
        diffRgba[i + 3] = 255
      }
    } else if (diffRgba) {
      diffRgba[i] = a.rgba[i] >> 2
      diffRgba[i + 1] = a.rgba[i + 1] >> 2
      diffRgba[i + 2] = a.rgba[i + 2] >> 2
      diffRgba[i + 3] = 255
    }
  }

  return {
    width: a.width,
    height: a.height,
    diffPixels,
    maxChannelDelta,
    diffPng: diffRgba && diffPixels > 0 ? encodePng(a.width, a.height, diffRgba) : null,
  }
}

// Constant deterministic 256x256 blank map tile (#eef2f6) so external CARTO tile CDN latency never causes parity noise.
const DETERMINISTIC_TILE_PNG_BASE64 = (() => {
  const rgba = Buffer.alloc(256 * 256 * 4)
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 238
    rgba[i + 1] = 242
    rgba[i + 2] = 246
    rgba[i + 3] = 255
  }
  return encodePng(256, 256, rgba).toString('base64')
})()

const FREEZE_STYLE_JS = `(() => {
  let st = document.getElementById('__net3d_parity_freeze');
  if (!st) {
    st = document.createElement('style');
    st.id = '__net3d_parity_freeze';
    st.textContent = '*, *::before, *::after { animation-delay: 0s !important; animation-play-state: paused !important; transition-duration: 0s !important; transition-delay: 0s !important; caret-color: transparent !important; }';
    document.head.appendChild(st);
  }
  for (const anim of document.getAnimations()) {
    try { anim.currentTime = 0; anim.pause(); } catch {}
  }
  // Snap sub-pixel 0.001px CameraControls rest jitter on drei <Html> translate3d overlays to integer CSS pixels.
  for (const el of document.querySelectorAll('div')) {
    const tf = el.style.transform;
    if (tf && tf.includes('translate3d(') && tf.includes('scale(1)')) {
      el.style.transform = tf.replace(/translate3d\\(([\\d.-]+)px,\\s*([\\d.-]+)px,\\s*([\\d.-]+)px\\)/, (_m, x, y, z) =>
        'translate3d(' + Math.round(Number(x)) + 'px, ' + Math.round(Number(y)) + 'px, ' + Math.round(Number(z)) + 'px)'
      );
    }
  }
})()`

const PARITY_INIT_SCRIPT = `(() => {
  const FIXED_EPOCH = 1796688000000; // 2026-12-08T00:00:00.000Z
  const OrigDate = window.Date;
  class ParityDate extends OrigDate {
    constructor(...args) {
      if (args.length === 0) super(FIXED_EPOCH);
      else super(...args);
    }
    static now() { return FIXED_EPOCH; }
  }
  window.Date = ParityDate;

  const injectFreezeCss = () => {
    if (document.getElementById('__net3d_parity_freeze')) return;
    const st = document.createElement('style');
    st.id = '__net3d_parity_freeze';
    st.textContent = '*, *::before, *::after { animation-delay: 0s !important; animation-play-state: paused !important; transition-duration: 0s !important; transition-delay: 0s !important; caret-color: transparent !important; }';
    (document.head || document.documentElement).appendChild(st);
  };
  if (document.head) injectFreezeCss();
  else document.addEventListener('DOMContentLoaded', injectFreezeCss, { once: true });
})();`

async function installTileStub(cdp) {
  await cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: '*basemaps.cartocdn.com*', requestStage: 'Request' }],
  })
  cdp.on('Fetch.requestPaused', (params) => {
    void cdp.send('Fetch.fulfillRequest', {
      requestId: params.requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'image/png' },
        { name: 'Access-Control-Allow-Origin', value: '*' },
      ],
      body: DETERMINISTIC_TILE_PNG_BASE64,
    }).catch(() => {})
  })
}

// Default parity view set covers Map Physical, Map Logical, LinkDetail, StatusPage, Site 3D, Thermal, Power, 2D Diagram, Rack DevicePanel, RackLive, BGP Detail, TraceToolbar.
const DEFAULT_PARITY_VIEWS = 'map,map-logical,inspect,status,site,site-thermal,site-power,diagram,rack,rack-live,bgp'

async function captureViews({ baseUrl, views, freezeClock = true }) {
  const { cdp, close } = await launchChrome({ width: 1440, height: 900, injectHook: true })
  const results = {}
  try {
    if (freezeClock) {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PARITY_INIT_SCRIPT })
    }
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    })
    await installTileStub(cdp)

    for (const view of views) {
      console.log(`  -> navigating ${view.name}...`)
      const is3d = ['site', 'site-thermal', 'site-power', 'rack', 'rack-live'].includes(view.id)
      await navigateToView(cdp, baseUrl, view.id, { settleMs: is3d ? 2000 : 1500 })
      if (is3d) {
        // Under prefers-reduced-motion: reduce, WebGL frames stop completely once CameraControls fly finishes.
        await waitForWebGLIdle(cdp, 1500, 15_000)
        const draws = await cdp.eval(`window.__net3dPerf ? window.__net3dPerf.read().webgl.draws : 0`)
        if (draws === 0) throw new Error(`View ${view.name} rendered 0 WebGL draw calls!`)
      }
      // Freeze all CSS animations/transitions at t=0, blur focus, and let layout settle
      await cdp.eval(FREEZE_STYLE_JS)
      await cdp.eval(`if (document.activeElement && document.activeElement.blur) document.activeElement.blur()`)
      await cdp.eval(`new Promise((r) => setTimeout(r, 150))`)
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const crashed = await cdp.eval(`(document.body.textContent || '').includes('net3d crashed:')`)
      if (crashed) {
        const msg = await cdp.eval(`(document.body.textContent || '').slice(0, 300)`)
        throw new Error(`View ${view.name} crashed: ${msg}`)
      }
      const perf = await cdp.eval(`window.__net3dPerf ? window.__net3dPerf.read() : { cspViolations: [], errors: [] }`)
      results[view.name] = {
        png: Buffer.from(shot.data, 'base64'),
        cspViolations: perf.cspViolations || [],
        errors: perf.errors || [],
      }
      console.log(`     captured ${view.name} (${(results[view.name].png.length / 1024).toFixed(1)} kB)`)
    }
  } finally {
    await close()
  }
  return results
}

async function main() {
  const args = process.argv.slice(2)
  let recordDir = null
  let rebaselineDir = null
  let compareDir = null
  let diffDir = null
  let jsonOut = null
  let apiUpstream = 'http://127.0.0.1:18189'
  let port = 18190
  let viewsSpec = DEFAULT_PARITY_VIEWS
  let distDir = undefined
  let strict = false

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--record' && args[i + 1]) recordDir = path.resolve(args[++i])
    else if (args[i] === '--rebaseline' && args[i + 1]) rebaselineDir = path.resolve(args[++i])
    else if (args[i] === '--compare' && args[i + 1]) compareDir = path.resolve(args[++i])
    else if (args[i] === '--diff-dir' && args[i + 1]) diffDir = path.resolve(args[++i])
    else if (args[i] === '--dist' && args[i + 1]) distDir = path.resolve(args[++i])
    else if (args[i] === '--json' && args[i + 1]) jsonOut = path.resolve(args[++i])
    else if (args[i] === '--api' && args[i + 1]) apiUpstream = args[++i]
    else if (args[i] === '--port' && args[i + 1]) port = Number(args[++i])
    else if (args[i] === '--views' && args[i + 1]) viewsSpec = args[++i]
    else if (args[i] === '--strict') strict = true
  }

  if (!recordDir && !rebaselineDir && !compareDir) {
    console.error('Usage: visual-parity.mjs --record <dir> | --rebaseline <dir> | --compare <dir> [--views ...] [--api ...] [--port 18190]')
    process.exit(1)
  }

  const views = resolveViews(viewsSpec)

  if (recordDir || rebaselineDir) {
    const targetDir = recordDir || rebaselineDir
    fs.mkdirSync(path.join(targetDir, 'screenshots'), { recursive: true })
    if (recordDir) {
      console.log(`[parity] Pass 1/2: recording live API snapshots from ${apiUpstream} into ${targetDir}...`)
      const recSrv = await startReplayServer({ distDir, port, apiUpstream, recordDir: targetDir })
      try {
        await captureViews({ baseUrl: recSrv.url, views })
        recSrv.flushRecordCache()
      } finally {
        await recSrv.close()
      }
    }

    console.log(`[parity] Pass 2/2: capturing canonical baseline PNGs from deterministic replay...`)
    const repSrv = await startReplayServer({ distDir, port, replayDir: targetDir })
    let shots
    try {
      shots = await captureViews({ baseUrl: repSrv.url, views })
    } finally {
      await repSrv.close()
    }

    let totalCsp = 0
    for (const [name, data] of Object.entries(shots)) {
      fs.writeFileSync(path.join(targetDir, 'screenshots', `${name}.png`), data.png)
      totalCsp += data.cspViolations.length
      console.log(`  recorded ${name}: ${(data.png.length / 1024).toFixed(1)} kB, csp=${data.cspViolations.length}, errors=${data.errors.length}`)
    }
    fs.writeFileSync(
      path.join(targetDir, 'manifest.json'),
      JSON.stringify({ recordedAt: new Date().toISOString(), views: views.map((v) => v.name) }, null, 2),
    )
    if (totalCsp > 0) {
      console.error(`[parity] FAIL: ${totalCsp} CSP violations during record!`)
      process.exit(2)
    }
    console.log(`✓ Parity baseline recorded to ${targetDir}`)
    return
  }

  if (compareDir) {
    console.log(`[parity] Comparing current dist against baseline ${compareDir}...`)
    const repSrv = await startReplayServer({ distDir, port, replayDir: compareDir })
    let shots
    try {
      shots = await captureViews({ baseUrl: repSrv.url, views })
    } finally {
      await repSrv.close()
    }

    const report = []
    let totalCsp = 0
    let totalDiffViews = 0
    const outDiffDir = diffDir || path.join(compareDir, 'diffs')

    console.log('\n| View | Diff Pixels | Max Channel Delta | CSP Violations | Status |')
    console.log('|---|---:|---:|---:|---|')
    for (const view of views) {
      const basePngPath = path.join(compareDir, 'screenshots', `${view.name}.png`)
      if (!fs.existsSync(basePngPath)) {
        console.log(`| ${view.name} | — | — | ${shots[view.name].cspViolations.length} | MISSING BASELINE |`)
        continue
      }
      const basePng = fs.readFileSync(basePngPath)
      const cur = shots[view.name]
      const diff = diffPngBuffers(basePng, cur.png, { createDiffPng: true })
      totalCsp += cur.cspViolations.length
      if (diff.diffPixels > 0) {
        totalDiffViews++
        fs.mkdirSync(outDiffDir, { recursive: true })
        fs.writeFileSync(path.join(outDiffDir, `${view.name}-diff.png`), diff.diffPng)
        fs.writeFileSync(path.join(outDiffDir, `${view.name}-actual.png`), cur.png)
      }
      const status = cur.cspViolations.length > 0 ? 'CSP FAIL' : diff.diffPixels === 0 ? 'IDENTICAL' : 'DIFF'
      console.log(`| ${view.name} | ${diff.diffPixels} | ${diff.maxChannelDelta} | ${cur.cspViolations.length} | ${status} |`)
      report.push({
        view: view.name,
        width: diff.width,
        height: diff.height,
        diffPixels: diff.diffPixels,
        maxChannelDelta: diff.maxChannelDelta,
        cspViolations: cur.cspViolations.length,
        errors: cur.errors.length,
      })
    }

    if (jsonOut) {
      fs.mkdirSync(path.dirname(jsonOut), { recursive: true })
      fs.writeFileSync(jsonOut, JSON.stringify({ comparedAt: new Date().toISOString(), baseline: compareDir, results: report }, null, 2))
    }

    if (totalCsp > 0) {
      console.error(`\n[parity] FAIL: ${totalCsp} CSP violations detected!`)
      process.exit(2)
    }
    if (strict && totalDiffViews > 0) {
      console.error(`\n[parity] FAIL: ${totalDiffViews} view(s) had pixel diffs (saved to ${outDiffDir})`)
      process.exit(1)
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main()
}
