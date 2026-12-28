import { describe, expect, test } from 'vitest'
import { buildApp } from '../src/app'
import { createNetBoxClient, NapalmUnreachableError } from '../src/netbox'
import { NapalmMethodError } from '../src/sot/errors'
import type { NetBoxClient } from '../src/netbox'
import { isLiveQueryId } from '../src/sot/client'

function fakeNetbox(overrides: Partial<NetBoxClient> = {}): NetBoxClient {
  return {
    getSites: async () => [],
    getCircuits: async () => [],
    getSiteRacks: async () => [],
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async (_id, method) => ({ [method]: { ok: true } }),
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: true }),
    ...overrides,
  }
}

describe('createNetBoxClient napalm', () => {
  const client = (body: unknown) => createNetBoxClient('http://nb', 't', { fetch: async () => Response.json(body) })

  test('test_napalm_errorInsideOkAnswer_throwsNapalmMethodError', async () => {
    const nb = client({ get_lldp_neighbors: { error: 'Method get_lldp_neighbors failed: timed out' } })
    await expect(nb.napalm('1', 'get_lldp_neighbors')).rejects.toBeInstanceOf(NapalmMethodError)
  })

  test('test_napalm_interfaceNamedError_isStillAnAnswer', async () => {
    const body = { get_lldp_neighbors: { error: [{ hostname: 'r2', port: 'et-0' }] } }
    await expect(client(body).napalm('1', 'get_lldp_neighbors')).resolves.toEqual(body)
  })

  test('test_netboxNapalm_prefixedId_throwsUnreachableWithoutFetching', async () => {
    let fetched = 0
    const nb = createNetBoxClient('http://nb', 't', { fetch: async () => { fetched++; return Response.json({}) } })
    await expect(nb.napalm('nope:42', 'get_facts')).rejects.toBeInstanceOf(NapalmUnreachableError)
    expect(fetched).toBe(0)
  })
})

describe('isLiveQueryId', () => {
  test.each(['1', '1771', 'lab:42', 'Lab_2-x:7'])('test_isLiveQueryId_%s_isAccepted', (id) => {
    expect(isLiveQueryId(id)).toBe(true)
  })
  test.each(['', 'abc', 'lab:', ':42', 'lab:4x', 'a b:1', 'lab:1:2', '1 ', '-1', '1.5'])(
    'test_isLiveQueryId_%s_isRefused',
    (id) => {
      expect(isLiveQueryId(id)).toBe(false)
    },
  )
})

describe('GET /api/devices/:id/napalm/:method', () => {
  test('test_napalmRoute_prefixedId_reachesClientWithWholeId', async () => {
    const calls: string[] = []
    const app = buildApp({ netbox: fakeNetbox({ napalm: async (id, method) => { calls.push(`${id}/${method}`); return {} } }) })
    const res = await app.inject({ method: 'GET', url: '/api/devices/lab:42/napalm/get_facts' })
    expect(res.statusCode).toBe(200)
    expect(calls).toEqual(['lab:42/get_facts'])
  })

  test('test_napalmRoute_malformedIds_answer400AndNeverReachTheClient', async () => {
    const calls: string[] = []
    const app = buildApp({ netbox: fakeNetbox({ napalm: async (id) => { calls.push(id); return {} } }) })
    for (const id of ['lab:', ':42', 'lab:4x', 'a%20b:1', 'lab:1:2']) {
      expect((await app.inject({ method: 'GET', url: `/api/devices/${id}/napalm/get_facts` })).statusCode).toBe(400)
    }
    expect(calls).toEqual([])
  })

  test('test_napalmRoute_inheritedMethodOrBadId_answers400AndNeverReachesNetBox', async () => {
    const calls: string[] = []
    const app = buildApp({
      netbox: fakeNetbox({ napalm: async (id, method) => { calls.push(`${id}/${method}`); return {} } }),
    })
    const codes: number[] = []
    for (const path of ['1/napalm/constructor', '1/napalm/toString', 'abc/napalm/get_facts']) {
      codes.push((await app.inject({ method: 'GET', url: `/api/devices/${path}` })).statusCode)
    }
    expect(codes).toEqual([400, 400, 400])
    expect(calls).toEqual([])
  })

  test('test_napalmRoute_methodError_answers502WithoutDeviceDetail', async () => {
    const app = buildApp({
      netbox: fakeNetbox({ napalm: async () => { throw new NapalmMethodError('failed on 192.0.2.20') } }),
    })
    const res = await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_facts' })
    expect(res.statusCode).toBe(502)
    expect(res.body).not.toContain('192.0.2.20')
  })

  test('proxies an allowlisted method', async () => {
    const app = buildApp({ netbox: fakeNetbox() })
    const res = await app.inject({ method: 'GET', url: '/api/devices/1771/napalm/get_facts' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ get_facts: { ok: true } })
  })

  test('rejects non-allowlisted methods with 400', async () => {
    const app = buildApp({ netbox: fakeNetbox() })
    const res = await app.inject({ method: 'GET', url: '/api/devices/1771/napalm/get_config' })
    expect(res.statusCode).toBe(400)
  })

  test('caches per device+method', async () => {
    let calls = 0
    const app = buildApp({
      netbox: fakeNetbox({
        napalm: async (_id, method) => {
          calls++
          return { [method]: calls }
        },
      }),
    })
    await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_facts' })
    await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_facts' })
    await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_environment' })
    await app.inject({ method: 'GET', url: '/api/devices/2/napalm/get_facts' })
    expect(calls).toBe(3)
  })

  test('maps device-unreachable to 503 with a sanitized body (no device IP)', async () => {
    const app = buildApp({
      netbox: fakeNetbox({
        napalm: async () => {
          throw new NapalmUnreachableError('cannot connect to 192.0.2.20')
        },
      }),
    })
    const res = await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_facts' })
    expect(res.statusCode).toBe(503)
    // the upstream detail carries the device IP — it must not leak to clients
    expect(res.json()).toEqual({ error: 'unreachable', detail: 'device unreachable' })
  })

  test('other upstream failures map to 502', async () => {
    const app = buildApp({
      netbox: fakeNetbox({
        napalm: async () => {
          throw new Error('boom')
        },
      }),
    })
    const res = await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_facts' })
    expect(res.statusCode).toBe(502)
  })

  function gatedApp(extra: Record<string, unknown>) {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const app = buildApp({
      netbox: fakeNetbox({
        napalm: async () => {
          await gate
          return { get_facts: {} }
        },
      }),
      ...extra,
    })
    return { app, release }
  }
  const get = (app: ReturnType<typeof buildApp>, id: number) =>
    app.inject({ method: 'GET', url: `/api/devices/${id}/napalm/get_facts` })

  test('a request over capacity waits for a free slot instead of failing', async () => {
    const { app, release } = gatedApp({ napalmConcurrency: 1 })
    const p1 = get(app, 1)
    const p2 = get(app, 2)
    await new Promise((r) => setTimeout(r, 20))
    release()
    const [r1, r2] = await Promise.all([p1, p2])
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200])
  })

  test('a request that waits longer than napalmWaitMs gets 429', async () => {
    const { app, release } = gatedApp({ napalmConcurrency: 1, napalmWaitMs: 50 })
    const p1 = get(app, 1)
    await new Promise((r) => setTimeout(r, 20))
    const res2 = await get(app, 2)
    expect(res2.statusCode).toBe(429)
    expect(res2.json()).toEqual({ error: 'napalm_busy' })
    release()
    expect((await p1).statusCode).toBe(200)
  })

  test('an unreachable device is not re-dialled for 60 s', async () => {
    let calls = 0
    const app = buildApp({
      netbox: fakeNetbox({
        napalm: async () => {
          calls++
          throw new NapalmUnreachableError('cannot connect to 10.0.0.1')
        },
      }),
    })
    const r1 = await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_facts' })
    const r2 = await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_lldp_neighbors' })
    expect([r1.statusCode, r2.statusCode]).toEqual([503, 503])
    expect(calls).toBe(1)
  })

  test('test_fetchNapalm_methodTimeout_backsOffSameMethodOnlyWithoutBlockingOthers', async () => {
    const calls: string[] = []
    const app = buildApp({
      netbox: fakeNetbox({
        napalm: async (_id, method) => {
          calls.push(method)
          if (method === 'get_environment') {
            throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
          }
          return { [method]: { ok: true } }
        },
      }),
    })
    const r1 = await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_environment' })
    const r2 = await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_environment' })
    const r3 = await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_facts' })
    const r4 = await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_lldp_neighbors' })
    expect(r1.statusCode).toBe(502)
    expect(r2.statusCode).toBe(503)
    expect(r3.statusCode).toBe(200)
    expect(r4.statusCode).toBe(200)
    // get_environment was backed off for 60 s, while get_facts and get_lldp_neighbors still ran
    expect(calls).toEqual(['get_environment', 'get_facts', 'get_lldp_neighbors'])
  })

  test('test_napalm_concurrent_duplicates_coalesce_before_admission', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let calls = 0
    const app = buildApp({
      netbox: fakeNetbox({
        napalm: async () => {
          calls++
          await gate
          return { get_facts: { ok: true } }
        },
      }),
      napalmConcurrency: 1,
    })

    const first = app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_facts' })
    const duplicate = app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_facts' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toBe(1)
    release()
    const responses = await Promise.all([first, duplicate])
    expect(responses.map((response) => response.statusCode)).toEqual([200, 200])
    expect(responses[0].json()).toEqual(responses[1].json())
    expect(calls).toBe(1)
  })
})
