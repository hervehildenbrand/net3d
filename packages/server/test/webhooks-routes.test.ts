import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { buildApp } from '../src/app'
import { createLayoutStore } from '../src/layout-store'
import type { SoTClient } from '../src/sot/client'
import type { SiteRack } from '../src/netbox'

const fakeNetbox = (overrides: Partial<SoTClient> = {}): SoTClient =>
  ({
    getSites: async () => [],
    getCircuits: async () => [],
    getSiteRacks: async () => [],
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async () => ({}),
    getStatus: async () => ({ backend: 'netbox', version: '4.6', napalmAvailable: false }),
    ...overrides,
  }) as unknown as SoTClient

describe('POST /api/webhooks/netbox', () => {
  test('404 when no webhook secret is configured', async () => {
    const app = buildApp({ netbox: fakeNetbox() })
    const res = await app.inject({ method: 'POST', url: '/api/webhooks/netbox', payload: {} })
    expect(res.statusCode).toBe(404)
  })

  test('401 on missing or invalid signature', async () => {
    const app = buildApp({ netbox: fakeNetbox(), webhookSecret: 'sec' })
    const missing = await app.inject({
      method: 'POST',
      url: '/api/webhooks/netbox',
      payload: { model: 'site', data: { name: 'AMS1' } },
    })
    expect(missing.statusCode).toBe(401)
    const bad = await app.inject({
      method: 'POST',
      url: '/api/webhooks/netbox',
      payload: { model: 'site', data: { name: 'AMS1' } },
      headers: { 'x-hook-signature': 'nope' },
    })
    expect(bad.statusCode).toBe(401)
  })

  test('valid webhook returns 204 and force-refetches the site cache', async () => {
    let rackCalls = 0
    const netbox = fakeNetbox({
      getSites: async () => [{ id: '1', name: 'AMS1', latitude: null, longitude: null, region: null, status: 'ACTIVE', physicalAddress: null, facility: null, role: null, rackCount: null, deviceCount: null, hasActiveDevices: null }],
      getSiteRacks: async () => {
        rackCalls++
        return []
      },
    })
    const app = buildApp({ netbox, webhookSecret: 'sec' })
    await app.inject({ method: 'GET', url: '/api/sites/AMS1' })
    expect(rackCalls).toBe(1)

    const body = JSON.stringify({ event: 'updated', model: 'device', data: { site: { name: 'AMS1' } } })
    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/netbox',
      payload: body,
      headers: {
        'content-type': 'application/json',
        'x-hook-signature': createHmac('sha512', 'sec').update(body).digest('hex'),
      },
    })
    expect(res.statusCode).toBe(204)

    await app.inject({ method: 'GET', url: '/api/sites/AMS1' })
    expect(rackCalls).toBe(2) // expired entry triggered SWR background refresh
  })

  test('test_netboxWebhook_expiresSiteCache_keepsPeekAndServesStaleWhileRefreshing', async () => {
    let version = 0
    let releaseRefresh!: (racks: SiteRack[]) => void
    const netbox = fakeNetbox({
      getSites: async () => [{ id: '1', name: 'AMS1', latitude: null, longitude: null, region: null, status: 'ACTIVE', physicalAddress: null, facility: null, role: null, rackCount: null, deviceCount: null, hasActiveDevices: null }],
      getSiteRacks: async () => {
        version++
        if (version === 1) {
          return [{ id: 'r1', name: 'rack-1', uHeight: 42, location: null, devices: [{ id: 'd1', name: 'leaf-1', position: 1, face: 'FRONT', roleName: 'leaf', roleColor: '000', uHeight: 1, model: 'm', manufacturer: 'a', isFullDepth: true, status: 'active', serial: null, assetTag: null, description: null, platform: null, primaryIp: null, oobIp: null }] }]
        }
        return new Promise((resolve) => (releaseRefresh = resolve))
      },
    })
    const app = buildApp({ netbox, webhookSecret: 'sec' })
    const initial = await app.inject({ method: 'GET', url: '/api/sites/AMS1' })
    expect(initial.statusCode).toBe(200)
    expect(initial.json().racks).toHaveLength(1)

    const body = JSON.stringify({ event: 'updated', model: 'device', data: { site: { name: 'AMS1' } } })
    const wh = await app.inject({
      method: 'POST',
      url: '/api/webhooks/netbox',
      payload: body,
      headers: {
        'content-type': 'application/json',
        'x-hook-signature': createHmac('sha512', 'sec').update(body).digest('hex'),
      },
    })
    expect(wh.statusCode).toBe(204)

    // cache.peek() still sees AMS1 right after webhook (/api/sites/AMS1/lldp reads cache.peek)
    const lldp = await app.inject({ method: 'GET', url: '/api/sites/AMS1/lldp' })
    expect(lldp.statusCode).toBe(200)

    // GET /api/sites/AMS1 returns stale immediately without blocking on slow NetBox refresh
    const staleRes = await app.inject({ method: 'GET', url: '/api/sites/AMS1' })
    expect(staleRes.statusCode).toBe(200)
    expect(staleRes.json().racks).toHaveLength(1)
    expect(version).toBe(2)

    releaseRefresh([])
    await new Promise((r) => setTimeout(r, 10))
    const freshRes = await app.inject({ method: 'GET', url: '/api/sites/AMS1' })
    expect(freshRes.json().racks).toHaveLength(0)
    await app.close()
  })

  test('400 on valid signature over a non-JSON body', async () => {
    const body = 'not json'
    const app = buildApp({ netbox: fakeNetbox(), webhookSecret: 'sec' })
    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/netbox',
      payload: body,
      headers: {
        'content-type': 'application/json',
        'x-hook-signature': createHmac('sha512', 'sec').update(body).digest('hex'),
      },
    })
    expect(res.statusCode).toBe(400)
  })
})

describe('POST /api/webhooks/infrahub', () => {
  test('valid standard-webhooks signature returns 204', async () => {
    const app = buildApp({ netbox: fakeNetbox(), webhookSecret: 'sec' })
    const body = JSON.stringify({ event: 'infrahub.node.updated', data: { kind: 'DcimDevice' } })
    const id = 'msg_1'
    const ts = '1730000000'
    const sig = 'v1,' + createHmac('sha256', 'sec').update(`${id}.${ts}.${body}`).digest('base64')
    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/infrahub',
      payload: body,
      headers: {
        'content-type': 'application/json',
        'webhook-id': id,
        'webhook-timestamp': ts,
        'webhook-signature': sig,
      },
    })
    expect(res.statusCode).toBe(204)
  })

  test('401 without standard-webhooks headers', async () => {
    const app = buildApp({ netbox: fakeNetbox(), webhookSecret: 'sec' })
    const res = await app.inject({ method: 'POST', url: '/api/webhooks/infrahub', payload: {} })
    expect(res.statusCode).toBe(401)
  })
})

describe('raw-body parser encapsulation', () => {
  let dir: string
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  test('other JSON routes still get parsed bodies when webhooks are enabled', async () => {
    dir = mkdtempSync(join(tmpdir(), 'net3d-webhookenc-'))
    const app = buildApp({
      netbox: fakeNetbox(),
      webhookSecret: 'sec',
      layoutStore: createLayoutStore(dir),
      layoutEditable: true,
    })
    const res = await app.inject({
      method: 'PUT',
      url: '/api/layouts/AMS1',
      payload: { racks: [{ rackId: 'A1', x: 1, z: 2, rotationDeg: 90 }], rooms: [], floor: null },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().racks[0].rackId).toBe('A1')
  })
})

describe('GET /api/events', () => {
  test('404 when webhooks are disabled', async () => {
    const app = buildApp({ netbox: fakeNetbox() })
    const res = await app.inject({ method: 'GET', url: '/api/events' })
    expect(res.statusCode).toBe(404)
  })

  test('streams SSE headers when enabled', async () => {
    const app = buildApp({ netbox: fakeNetbox(), webhookSecret: 'sec' })
    const res = await app.inject({ method: 'GET', url: '/api/events', payloadAsStream: true })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('text/event-stream')
    expect(res.headers['x-accel-buffering']).toBe('no')
    res.stream().destroy() // never-ending stream — don't await the body
  })
})

describe('bearer auth exemption', () => {
  test('webhook route uses HMAC auth, not the bearer token', async () => {
    const body = JSON.stringify({ event: 'updated', model: 'site', data: { name: 'AMS1' } })
    const app = buildApp({ netbox: fakeNetbox(), webhookSecret: 'sec', apiToken: 'bearer-tok' })
    const res = await app.inject({
      method: 'POST',
      url: '/api/webhooks/netbox',
      payload: body,
      headers: {
        'content-type': 'application/json',
        'x-hook-signature': createHmac('sha512', 'sec').update(body).digest('hex'),
      },
    })
    expect(res.statusCode).toBe(204)
  })

  test('SSE route is reachable without the bearer token', async () => {
    const app = buildApp({ netbox: fakeNetbox(), webhookSecret: 'sec', apiToken: 'bearer-tok' })
    const res = await app.inject({ method: 'GET', url: '/api/events', payloadAsStream: true })
    expect(res.statusCode).toBe(200)
    res.stream().destroy()
  })
})

describe('live update after a NetBox change', () => {
  const site = (name: string) => ({
    id: name, name, latitude: null, longitude: null, region: null, status: 'ACTIVE', physicalAddress: null, facility: null,
    role: null, rackCount: null, deviceCount: null, hasActiveDevices: null,
  })
  const rack = (name: string): SiteRack => ({ id: name, name, uHeight: 42, location: null, devices: [] })
  const apps: ReturnType<typeof buildApp>[] = []
  afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(apps.splice(0).map((a) => a.close()))
  })

  /** A listening app with one browser on /api/events; `events` fills as broadcasts arrive. */
  async function setup(overrides: Partial<SoTClient> = {}) {
    const getSiteRacks = vi.fn(async (_site: string) => [rack('old')])
    const netbox = fakeNetbox({ getSites: async () => ['AMS1', 'FRA1', 'LHR1'].map(site), getSiteRacks, ...overrides })
    const app = buildApp({ netbox, webhookSecret: 'sec' })
    apps.push(app)
    const base = await app.listen({ port: 0, host: '127.0.0.1' })
    const events: { scope: string; site?: string }[] = []
    const stream = await fetch(`${base}/api/events`)
    void (async () => {
      for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream())) {
        for (const line of chunk.split('\n')) if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
      }
    })().catch(() => {})
    const rackName = async (name = 'AMS1') =>
      (await app.inject({ method: 'GET', url: `/api/sites/${name}` })).json().racks[0].name
    const webhook = async (payload: object) => {
      const body = JSON.stringify(payload)
      const signature = createHmac('sha512', 'sec').update(body).digest('hex')
      const headers = { 'content-type': 'application/json', 'x-hook-signature': signature }
      const res = await app.inject({ method: 'POST', url: '/api/webhooks/netbox', payload: body, headers })
      expect(res.statusCode).toBe(204)
    }
    const changed = { model: 'device', data: { site: { name: 'AMS1' } } }
    const broadcast = () => vi.waitFor(() => expect(events.length).toBeGreaterThan(0), { timeout: 4_000 })
    return { base, getSiteRacks, rackName, webhook, changed, events, broadcast }
  }

  test('test_webhook_refetchAfterBroadcast_returnsTheNewData', async () => {
    const t = await setup()
    expect(await t.rackName()).toBe('old')
    t.getSiteRacks.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 50))
      return [rack('new')]
    })
    await t.webhook(t.changed)
    await t.broadcast()
    expect(t.events).toEqual([{ type: 'invalidate', scope: 'site', site: 'AMS1' }])
    expect(await t.rackName()).toBe('new')
  })

  test('test_webhook_refreshFails_stillBroadcasts', async () => {
    const t = await setup()
    await t.rackName()
    t.getSiteRacks.mockRejectedValue(new Error('NetBox down'))
    await t.webhook(t.changed)
    await t.broadcast()
    expect(await t.rackName()).toBe('old')
  })

  test('test_webhook_netboxHangs_broadcastsAtTheLimit', async () => {
    const t = await setup()
    await t.rackName()
    t.getSiteRacks.mockImplementation(() => new Promise(() => {}))
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const limits: number[] = []
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      limits.push(ms)
      return timeout(50)
    })
    await t.webhook(t.changed)
    await t.broadcast()
    expect(limits).toEqual([60_000])
  })

  test('test_webhook_manySitesAtOnce_loadsTheSharedListsOnce', async () => {
    const getSites = vi.fn(async () => ['AMS1', 'FRA1', 'LHR1'].map(site))
    const getCircuits = vi.fn(async () => [])
    const t = await setup({ getSites, getCircuits })
    for (const name of ['AMS1', 'FRA1', 'LHR1']) await t.rackName(name)
    await (await fetch(`${t.base}/api/circuits`)).json()
    for (const mock of [getSites, getCircuits, t.getSiteRacks]) mock.mockClear()
    t.getSiteRacks.mockImplementation(async () => [rack('new')])
    for (const name of ['AMS1', 'FRA1', 'LHR1']) await t.webhook({ model: 'device', data: { site: { name } } })
    await vi.waitFor(() => expect(t.events).toHaveLength(3), { timeout: 4_000 })
    expect([getSites, getCircuits, t.getSiteRacks].map((m) => m.mock.calls.length)).toEqual([1, 1, 3])
    // a later change is a new reason to load them again
    await t.webhook(t.changed)
    await vi.waitFor(() => expect(t.events).toHaveLength(4), { timeout: 4_000 })
    expect([getSites, getCircuits, t.getSiteRacks].map((m) => m.mock.calls.length)).toEqual([2, 2, 4])
  })

  test('test_webhook_everythingChanged_refreshesLoadedSitesTwoAtATime', async () => {
    const t = await setup()
    await t.rackName('AMS1')
    await t.rackName('FRA1')
    let running = 0
    let most = 0
    const asked: string[] = []
    const slow = async <T>(value: T): Promise<T> => {
      most = Math.max(most, ++running)
      await new Promise((r) => setTimeout(r, 20))
      running--
      return value
    }
    t.getSiteRacks.mockImplementation(async (name) => {
      asked.push(name)
      return slow([rack('new')])
    })
    await t.webhook({ model: 'devicetype', data: {} })
    await t.broadcast()
    expect(t.events).toEqual([{ type: 'invalidate', scope: 'all' }])
    expect(asked.sort()).toEqual(['AMS1', 'FRA1']) // LHR1 was never opened
    expect(most).toBeLessThanOrEqual(2)
    expect([await t.rackName('AMS1'), await t.rackName('FRA1')]).toEqual(['new', 'new'])
  })
})
