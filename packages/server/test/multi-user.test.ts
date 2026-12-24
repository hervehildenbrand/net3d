import { describe, expect, test } from 'vitest'
import { buildApp } from '../src/app'
import type { NetBoxClient } from '../src/netbox'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function fakeNetbox(napalmMs: number, onNapalm: () => void = () => {}): NetBoxClient {
  return {
    getSites: async () => [{ name: 'dc1' }, { name: 'ams1' }, { name: 'lon1' }],
    getCircuits: async () => [],
    getSiteRacks: async () => [],
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async (_id: unknown, method: string) => {
      onNapalm()
      if (napalmMs) await sleep(napalmMs)
      return { [method]: {} }
    },
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: true }),
  } as unknown as NetBoxClient
}

type App = ReturnType<typeof buildApp>

/** Runs `fn` over 0..n-1 with at most `limit` in flight (a browser's 3-wide LLDP sweep). */
async function pool(n: number, limit: number, fn: (i: number) => Promise<void>) {
  let next = 0
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (next < n) await fn(next++)
    }),
  )
}

// '/api/health' is padding: 60 entries already exceed the 300-request window, so any limited route would do.
const LIMITED = ['/api/meta', '/api/sites', '/api/circuits', '/api/sites/dc1', '/api/devices', '/api/health']

/** One user entering a site: the rate-limited calls a browser makes, plus optionally an LLDP sweep. */
async function enterSite(app: App, ip: string, tally: Map<number, number>, lldp = 0, idOffset = 0) {
  const hit = async (url: string) => {
    const r = await app.inject({ method: 'GET', url, headers: { 'x-forwarded-for': ip } })
    tally.set(r.statusCode, (tally.get(r.statusCode) ?? 0) + 1)
  }
  for (const url of LIMITED) await hit(url)
  await pool(lldp, 3, (i) => hit(`/api/devices/${idOffset + i}/napalm/get_lldp_neighbors`))
}

/** 30 users x 2 site entries each (>= 300 limited requests overall) + 176 LLDP calls on the first. */
async function thirtyUsersTwoEntries(app: App) {
  const tally = new Map<number, number>()
  await Promise.all(
    Array.from({ length: 30 }, async (_, u) => {
      const ip = `10.0.0.${u + 1}`
      await enterSite(app, ip, tally, 176, 0)
      await enterSite(app, ip, tally)
    }),
  )
  return tally
}

describe('30 simultaneous users', () => {
  test('thirty users each entering a site twice in a minute see no rate-limit rejections', async () => {
    const app = buildApp({ netbox: fakeNetbox(0) })
    const tally = await thirtyUsersTwoEntries(app)
    await app.close()
    expect(30 * 2 * LIMITED.length).toBeGreaterThan(300)
    expect([...tally.keys()]).toEqual([200])
  })

  test('the same load without trusting the proxy is throttled', async () => {
    // pre-fix behaviour: every viewer shares the proxy's loopback bucket
    const app = buildApp({ netbox: fakeNetbox(0), trustProxy: false })
    const tally = await thirtyUsersTwoEntries(app)
    await app.close()
    expect(tally.get(429) ?? 0).toBeGreaterThan(0)
  })

  // Uses a 20 ms fake NAPALM. At real latency (seconds per call, 8 slots) waiters past the 10 s queue
  // window get 429 and the client retries BusyError 3x/5 s, so this pins coalescing and
  // no-rejection under light latency, not real throughput.
  test('thirty users sweeping three cold sites: nothing is rejected and each device is dialled once', async () => {
    let calls = 0
    const app = buildApp({
      netbox: fakeNetbox(20, () => calls++),
      napalmConcurrency: 8,
      napalmWaitMs: 10_000,
    })
    const tally = new Map<number, number>()
    await Promise.all(
      Array.from({ length: 30 }, async (_, u) => {
        const site = u % 3
        const ip = `10.0.1.${u + 1}`
        await pool(40, 3, async (i) => {
          const r = await app.inject({
            method: 'GET',
            url: `/api/devices/${site * 1000 + i}/napalm/get_lldp_neighbors`,
            headers: { 'x-forwarded-for': ip },
          })
          tally.set(r.statusCode, (tally.get(r.statusCode) ?? 0) + 1)
        })
      }),
    )
    await app.close()
    expect([...tally]).toEqual([[200, 1200]])
    expect(calls).toBe(120)
  })
})
