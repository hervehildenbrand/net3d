import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { buildApp } from '../src/app'
import type { NetBoxClient } from '../src/netbox'

function fakeNetbox(): NetBoxClient {
  return {
    getSites: async () => [],
    getCircuits: async () => [],
    getSiteRacks: async () => [],
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async (_id, method) => ({ [method]: {} }),
    getStatus: async () => ({ backend: 'netbox', version: '4.0.5', napalmAvailable: false }),
  }
}

let dist: string
const INDEX_HTML = '<!doctype html><title>net3d</title><body>SPA SHELL</body>'
const ASSET_JS = 'export const msg = "hello immutable brotli world";\n'.repeat(40)

beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), 'net3d-static-assets-'))
  writeFileSync(join(dist, 'index.html'), INDEX_HTML)
  writeFileSync(join(dist, 'index.html.br'), zlib.brotliCompressSync(Buffer.from(INDEX_HTML)))
  writeFileSync(join(dist, 'index.html.gz'), zlib.gzipSync(Buffer.from(INDEX_HTML)))
  mkdirSync(join(dist, 'assets'))
  writeFileSync(join(dist, 'assets', 'index-abc123.js'), ASSET_JS)
  writeFileSync(join(dist, 'assets', 'index-abc123.js.br'), zlib.brotliCompressSync(Buffer.from(ASSET_JS)))
  writeFileSync(join(dist, 'assets', 'index-abc123.js.gz'), zlib.gzipSync(Buffer.from(ASSET_JS)))
})

afterAll(() => rmSync(dist, { recursive: true, force: true }))

describe('static assets caching & precompression', () => {
  test('test_staticAssets_hashedJsAsset_returnsImmutableCacheControlAndVaryAcceptEncoding', async () => {
    const app = buildApp({ netbox: fakeNetbox(), webDist: dist })
    const res = await app.inject({
      method: 'GET',
      url: '/assets/index-abc123.js',
      headers: { 'accept-encoding': 'identity' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(String(res.headers['vary'] ?? '').toLowerCase()).toContain('accept-encoding')
    expect(res.headers['content-encoding']).toBeUndefined()
  })

  test('test_staticAssets_acceptEncodingBr_servesPrecompressedBrotliWithout404OnRawRoute', async () => {
    const app = buildApp({ netbox: fakeNetbox(), webDist: dist })

    const brRes = await app.inject({
      method: 'GET',
      url: '/assets/index-abc123.js',
      headers: { 'accept-encoding': 'gzip, deflate, br' },
    })
    expect(brRes.statusCode).toBe(200)
    expect(brRes.headers['content-encoding']).toBe('br')
    expect(brRes.headers['content-type']).toMatch(/javascript/)
    expect(brRes.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(String(brRes.headers['vary'] ?? '').toLowerCase()).toContain('accept-encoding')
    expect(zlib.brotliDecompressSync(brRes.rawPayload).toString('utf8')).toBe(ASSET_JS)

    // Raw .br / .gz files must not be exposed as direct routes (globIgnore)
    const rawBr = await app.inject({ method: 'GET', url: '/assets/index-abc123.js.br' })
    expect(rawBr.statusCode).toBe(404)
    const rawGz = await app.inject({ method: 'GET', url: '/assets/index-abc123.js.gz' })
    expect(rawGz.statusCode).toBe(404)
  })

  test('test_staticAssets_indexHtml_returnsNoCache', async () => {
    const app = buildApp({ netbox: fakeNetbox(), webDist: dist })

    const rootRes = await app.inject({
      method: 'GET',
      url: '/',
      headers: { 'accept-encoding': 'br' },
    })
    expect(rootRes.statusCode).toBe(200)
    expect(rootRes.headers['cache-control']).toBe('no-cache')
    expect(String(rootRes.headers['vary'] ?? '').toLowerCase()).toContain('accept-encoding')

    const spaRes = await app.inject({
      method: 'GET',
      url: '/site/ams1',
      headers: { 'accept-encoding': 'identity' },
    })
    expect(spaRes.statusCode).toBe(200)
    expect(spaRes.headers['cache-control']).toBe('no-cache')
  })

  test('test_staticAssets_missingAssetPath_returns404NotSpaHtml', async () => {
    const app = buildApp({ netbox: fakeNetbox(), webDist: dist })
    const res = await app.inject({ method: 'GET', url: '/assets/stale-hash.js' })
    expect(res.statusCode).toBe(404)
    expect(res.body).not.toContain('SPA SHELL')
  })
})
