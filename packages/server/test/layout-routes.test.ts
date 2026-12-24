import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { SITE_LAYOUT_VERSION } from '@net3d/shared'
import { buildApp } from '../src/app'
import { createLayoutStore } from '../src/layout-store'
import type { SoTClient } from '../src/sot/client'

const fakeNetbox = (): SoTClient =>
  ({
    getSites: async () => [],
    getCircuits: async () => [],
    getSiteRacks: async () => [],
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async () => ({}),
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: true }),
  }) as unknown as SoTClient

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'net3d-layoutroutes-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const buildWith = (editable: boolean, withStore = true, preview = false, extra: Partial<Parameters<typeof buildApp>[0]> = {}) =>
  buildApp({
    netbox: fakeNetbox(),
    layoutStore: withStore ? createLayoutStore(dir) : undefined,
    layoutEditable: editable,
    layoutPreview: preview,
    ...extra,
  })

const validBody = { racks: [{ rackId: 'A1', x: 1, z: 2, rotationDeg: 90 }], rooms: [], floor: null }

describe('GET /api/layouts/:site', () => {
  test('returns 204 when the site has no saved layout', async () => {
    const res = await buildWith(true).inject({ method: 'GET', url: '/api/layouts/AMS1' })
    expect(res.statusCode).toBe(204)
    expect(res.body).toBe('')
  })

  test('returns 404 (route absent) when the layout feature is not configured', async () => {
    const res = await buildWith(false, false).inject({ method: 'GET', url: '/api/layouts/AMS1' })
    expect(res.statusCode).toBe(404)
  })
})

describe('PUT /api/layouts/:site', () => {
  test('saves the layout and stamps version + updatedAt when editing is enabled', async () => {
    const app = buildWith(true)
    const res = await app.inject({ method: 'PUT', url: '/api/layouts/AMS1', payload: validBody })
    expect(res.statusCode).toBe(200)
    const saved = res.json()
    expect(saved.version).toBe(SITE_LAYOUT_VERSION)
    expect(typeof saved.updatedAt).toBe('string')
    expect(saved.racks).toEqual(validBody.racks)

    const get = await app.inject({ method: 'GET', url: '/api/layouts/AMS1' })
    expect(get.statusCode).toBe(200)
    expect(get.json().racks).toEqual(validBody.racks)
  })

  test('returns 403 when editing is disabled', async () => {
    const res = await buildWith(false).inject({
      method: 'PUT',
      url: '/api/layouts/AMS1',
      payload: validBody,
    })
    expect(res.statusCode).toBe(403)
  })

  test('returns 400 for an invalid payload', async () => {
    const res = await buildWith(true).inject({
      method: 'PUT',
      url: '/api/layouts/AMS1',
      payload: { racks: 'nope', rooms: [], floor: null },
    })
    expect(res.statusCode).toBe(400)
  })
})

describe('DELETE /api/layouts/:site', () => {
  test('removes a saved layout when editing is enabled', async () => {
    const app = buildWith(true)
    await app.inject({ method: 'PUT', url: '/api/layouts/AMS1', payload: validBody })
    const del = await app.inject({ method: 'DELETE', url: '/api/layouts/AMS1' })
    expect(del.statusCode).toBe(200)
    const get = await app.inject({ method: 'GET', url: '/api/layouts/AMS1' })
    expect(get.statusCode).toBe(204)
    expect(get.body).toBe('')
  })

  test('returns 403 when editing is disabled', async () => {
    const res = await buildWith(false).inject({ method: 'DELETE', url: '/api/layouts/AMS1' })
    expect(res.statusCode).toBe(403)
  })
})

describe('GET /api/meta', () => {
  test('reports layoutEditable true when editing is enabled', async () => {
    const res = await buildWith(true).inject({ method: 'GET', url: '/api/meta' })
    expect(res.json().layoutEditable).toBe(true)
  })

  test('reports layoutEditable false by default', async () => {
    const res = await buildWith(false, false).inject({ method: 'GET', url: '/api/meta' })
    expect(res.json().layoutEditable).toBe(false)
    expect(res.json().layoutPreview).toBe(false)
  })

  test('reports layoutPreview true in sandbox mode (editor available, no save)', async () => {
    const res = await buildWith(false, true, true).inject({ method: 'GET', url: '/api/meta' })
    expect(res.json().layoutEditable).toBe(false)
    expect(res.json().layoutPreview).toBe(true)
  })

  test('preview mode does NOT permit writes (PUT still 403)', async () => {
    const res = await buildWith(false, true, true).inject({
      method: 'PUT',
      url: '/api/layouts/AMS1',
      payload: validBody,
    })
    expect(res.statusCode).toBe(403)
  })
})

describe('/api/layouts/AMS1 conditional writes + audit', () => {
  const put = (app: ReturnType<typeof buildWith>, headers: Record<string, string> = {}) =>
    app.inject({ method: 'PUT', url: '/api/layouts/AMS1', payload: validBody, headers })

  test('stale If-Match gets 412 with the current doc', async () => {
    const app = buildWith(true)
    const first = (await put(app)).json()
    const res = await put(app, { 'if-match': '"1999-01-01T00:00:00.000Z"' })
    expect(res.statusCode).toBe(412)
    expect(res.json()).toEqual({ error: 'conflict', current: first })
  })

  test('matching If-Match saves', async () => {
    const app = buildWith(true)
    const first = (await put(app)).json()
    const res = await put(app, { 'if-match': `"${first.updatedAt}"` })
    expect(res.statusCode).toBe(200)
  })

  test('If-None-Match: * over an existing doc gets 412; over none saves', async () => {
    const app = buildWith(true)
    expect((await put(app, { 'if-none-match': '*' })).statusCode).toBe(200)
    const res = await put(app, { 'if-none-match': '*' })
    expect(res.statusCode).toBe(412)
    expect(res.json().current).not.toBeNull()
  })

  test('no header overwrites', async () => {
    const app = buildWith(true)
    await put(app)
    expect((await put(app)).statusCode).toBe(200)
  })

  test('reset with a stale If-Match gets 412, with the right one deletes', async () => {
    const app = buildWith(true)
    const first = (await put(app)).json()
    const bad = await app.inject({ method: 'DELETE', url: '/api/layouts/AMS1', headers: { 'if-match': '"nope"' } })
    expect(bad.statusCode).toBe(412)
    const ok = await app.inject({ method: 'DELETE', url: '/api/layouts/AMS1', headers: { 'if-match': `"${first.updatedAt}"` } })
    expect(ok.statusCode).toBe(200)
  })

  test('a successful save logs who saved what', async () => {
    const lines: Array<Record<string, unknown>> = []
    const app = buildWith(true, true, false, { logger: { level: 'info', stream: { write: (line: string) => { lines.push(JSON.parse(line)) } } } })
    const res = await put(app, { 'x-forwarded-for': '10.9.9.9', 'if-none-match': '*' })
    expect(res.statusCode).toBe(200)
    expect(lines.find((l) => l.audit === 'layout_saved')).toMatchObject({
      doc: 'floor-plan', site: 'AMS1', ip: '10.9.9.9', conditional: true, updatedAt: res.json().updatedAt,
    })
  })
})
