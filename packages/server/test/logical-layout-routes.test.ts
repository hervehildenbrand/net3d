import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { LOGICAL_RULES_VERSION } from '@net3d/shared'
import { buildApp } from '../src/app'
import { createLogicalRulesStore } from '../src/layout-store'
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
  dir = mkdtempSync(join(tmpdir(), 'net3d-logical-layout-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const buildWith = (editable: boolean, withStore = true, extra: Partial<Parameters<typeof buildApp>[0]> = {}) =>
  buildApp({
    netbox: fakeNetbox(),
    logicalRulesStore: withStore ? createLogicalRulesStore(dir) : undefined,
    layoutEditable: editable,
    ...extra,
  })

const validBody = {
  rows: [
    { id: 'core', label: 'core' },
    { id: 'border', label: 'border leafs' },
    { id: 'spine', label: 'spines' },
  ],
  roles: { switch_border_leaf: 'border', firewall_oob: 'count' },
}

describe('GET /api/logical-layout', () => {
  test('test_getLogicalLayout_nothingSaved_204NoContent', async () => {
    const res = await buildWith(true).inject({ method: 'GET', url: '/api/logical-layout' })
    expect(res.statusCode).toBe(204)
    expect(res.body).toBe('')
  })

  test('test_getLogicalLayout_storeNotConfigured_404', async () => {
    const res = await buildWith(false, false).inject({ method: 'GET', url: '/api/logical-layout' })
    expect(res.statusCode).toBe(404)
  })
})

describe('PUT /api/logical-layout', () => {
  test('test_putLogicalLayout_editable_savesAndStampsVersionAndUpdatedAt', async () => {
    const app = buildWith(true)
    // body includes echoed version/updatedAt that must be ignored and re-stamped
    const bodyWithEchoed = { ...validBody, version: 999, updatedAt: '1999-01-01T00:00:00.000Z' }
    const res = await app.inject({
      method: 'PUT',
      url: '/api/logical-layout',
      payload: bodyWithEchoed,
    })
    expect(res.statusCode).toBe(200)
    const saved = res.json()
    // echoed version 999 must be overwritten with LOGICAL_RULES_VERSION
    expect(saved.version).toBe(LOGICAL_RULES_VERSION)
    // echoed updatedAt must be overwritten with a fresh timestamp
    expect(typeof saved.updatedAt).toBe('string')
    expect(saved.updatedAt).not.toBe('1999-01-01T00:00:00.000Z')
    expect(saved.rows).toEqual(validBody.rows)
    expect(saved.roles).toEqual(validBody.roles)
    // response matches contract: only version, updatedAt, rows, roles
    expect(saved).toEqual({
      version: LOGICAL_RULES_VERSION,
      updatedAt: expect.any(String),
      rows: validBody.rows,
      roles: validBody.roles,
    })

    // GET returns the same doc
    const get = await app.inject({ method: 'GET', url: '/api/logical-layout' })
    expect(get.statusCode).toBe(200)
    expect(get.json()).toEqual(saved)
  })

  test('test_putLogicalLayout_unknownPropertyOrExtraRowKey_400', async () => {
    const app = buildWith(true)
    // unknown top-level property
    const res1 = await app.inject({
      method: 'PUT',
      url: '/api/logical-layout',
      payload: { ...validBody, junk: 1 },
    })
    expect(res1.statusCode).toBe(400)
    expect(res1.json().error).toBe('invalid_payload')

    // extra row property
    const res2 = await app.inject({
      method: 'PUT',
      url: '/api/logical-layout',
      payload: { ...validBody, rows: [{ id: 'core', label: 'core', extra: true }, ...validBody.rows.slice(1)] },
    })
    expect(res2.statusCode).toBe(400)
    expect(res2.json().error).toBe('invalid_payload')
  })

  test('test_putLogicalLayout_readonly_403BeforeValidation', async () => {
    const res = await buildWith(false).inject({
      method: 'PUT',
      url: '/api/logical-layout',
      // invalid body but should get 403 first
      payload: { rows: 'nope' },
    })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toEqual({ error: 'layout_readonly' })
  })

  test('test_putLogicalLayout_previewMode_403', async () => {
    const res = await buildWith(false, true, { layoutPreview: true }).inject({
      method: 'PUT',
      url: '/api/logical-layout',
      payload: validBody,
    })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toEqual({ error: 'layout_readonly' })
  })

  test('test_putLogicalLayout_invalidBody_400WithDetail', async () => {
    const res = await buildWith(true).inject({
      method: 'PUT',
      url: '/api/logical-layout',
      payload: { rows: 'nope', roles: {} },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toBe('invalid_payload')
    expect(typeof res.json().detail).toBe('string')
  })

  test('test_putLogicalLayout_bodyOver64KiB_413', async () => {
    const res = await buildWith(true).inject({
      method: 'PUT',
      url: '/api/logical-layout',
      payload: { ...validBody, roles: { x: 'a'.repeat(70_000) } },
    })
    expect(res.statusCode).toBe(413)
  })

  test('test_putLogicalLayout_apiTokenSet_401WithoutBearer', async () => {
    const app = buildWith(true, true, { apiToken: 'sekret' })
    // without bearer
    const res1 = await app.inject({
      method: 'PUT',
      url: '/api/logical-layout',
      payload: validBody,
    })
    expect(res1.statusCode).toBe(401)

    // with bearer
    const res2 = await app.inject({
      method: 'PUT',
      url: '/api/logical-layout',
      payload: validBody,
      headers: { authorization: 'Bearer sekret' },
    })
    expect(res2.statusCode).toBe(200)
  })
})

describe('DELETE /api/logical-layout', () => {
  test('test_deleteLogicalLayout_editable_removesDocument', async () => {
    const app = buildWith(true)
    // first save
    await app.inject({ method: 'PUT', url: '/api/logical-layout', payload: validBody })
    // then delete
    const del = await app.inject({ method: 'DELETE', url: '/api/logical-layout' })
    expect(del.statusCode).toBe(200)
    expect(del.json()).toEqual({ deleted: true })
    // GET should return 204
    const get = await app.inject({ method: 'GET', url: '/api/logical-layout' })
    expect(get.statusCode).toBe(204)
    expect(get.body).toBe('')
  })

  test('test_deleteLogicalLayout_nothingSaved_404NoLayout', async () => {
    const res = await buildWith(true).inject({ method: 'DELETE', url: '/api/logical-layout' })
    expect(res.statusCode).toBe(404)
    expect(res.json()).toEqual({ error: 'no_layout' })
  })

  test('test_deleteLogicalLayout_readonly_403KeepsDocument', async () => {
    // seed the store directly
    const store = createLogicalRulesStore(dir)
    await store.put({
      version: LOGICAL_RULES_VERSION,
      updatedAt: new Date().toISOString(),
      rows: validBody.rows,
      roles: validBody.roles,
    })
    // try delete with readonly
    const app = buildWith(false)
    const res = await app.inject({ method: 'DELETE', url: '/api/logical-layout' })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toEqual({ error: 'layout_readonly' })
    // document still exists
    expect(store.get()).not.toBeNull()
  })
})

describe('/api/logical-layout conditional writes + audit', () => {
  const put = (app: ReturnType<typeof buildWith>, headers: Record<string, string> = {}) =>
    app.inject({ method: 'PUT', url: '/api/logical-layout', payload: validBody, headers })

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
    const bad = await app.inject({ method: 'DELETE', url: '/api/logical-layout', headers: { 'if-match': '"nope"' } })
    expect(bad.statusCode).toBe(412)
    const ok = await app.inject({ method: 'DELETE', url: '/api/logical-layout', headers: { 'if-match': `"${first.updatedAt}"` } })
    expect(ok.statusCode).toBe(200)
  })

  test('a successful save logs who saved what', async () => {
    const lines: Array<Record<string, unknown>> = []
    const app = buildWith(true, true, { logger: { level: 'info', stream: { write: (line: string) => { lines.push(JSON.parse(line)) } } } })
    const res = await put(app, { 'x-forwarded-for': '10.9.9.9', 'if-none-match': '*' })
    expect(res.statusCode).toBe(200)
    expect(lines.find((l) => l.audit === 'layout_saved')).toMatchObject({
      doc: 'logical-rules', ip: '10.9.9.9', conditional: true, updatedAt: res.json().updatedAt,
    })
  })
})
