import { describe, expect, test } from 'vitest'
import type { SoTClient } from '../src/sot/client'
import { buildApp } from '../src/app'
import { trustProxyFromEnv } from '../src/trust-proxy'

describe('trustProxyFromEnv', () => {
  test.each([undefined, ''])('test_trustProxyFromEnv_unset_%s_keepsDefault', (value) => {
    expect(trustProxyFromEnv(value)).toBeUndefined()
  })

  test.each(['uniquelocal', '10.0.0.5', '172.18.0.0/16, loopback'])('test_trustProxyFromEnv_%s_isPassedOn', (value) => {
    expect(trustProxyFromEnv(value)).toBe(value)
  })

  // fastify >= 5.12.1 trusts nobody for a number, so all visitors would silently share one rate limit
  test.each(['0', '1', ' 2 '])('test_trustProxyFromEnv_hopCount_%s_refusesToStart', (value) => {
    expect(() => trustProxyFromEnv(value)).toThrow(/TRUST_PROXY.*uniquelocal/)
  })
})

describe('client address behind a proxy in another container', () => {
  const secondVisitor = async (trustProxy: string, proxy: string) => {
    const app = buildApp({
      netbox: { getSites: async () => [] } as unknown as SoTClient,
      rateLimitMax: 1,
      trustProxy: trustProxyFromEnv(trustProxy),
    })
    const hit = (client: string) =>
      app.inject({ method: 'GET', url: '/api/sites/x', remoteAddress: proxy, headers: { 'x-forwarded-for': client } })
    await hit('203.0.113.1')
    const res = await hit('203.0.113.2')
    await app.close()
    return res.statusCode
  }

  test('test_buildApp_uniquelocalProxy_countsVisitorsSeparately', async () => {
    expect(await secondVisitor('uniquelocal', '172.18.0.2')).not.toBe(429)
  })

  test('test_buildApp_directPublicClient_cannotFakeItsAddress', async () => {
    expect(await secondVisitor('uniquelocal', '198.51.100.7')).toBe(429)
  })
})

test('test_buildApp_startsWithoutDeprecationWarnings', async () => {
  const warnings: Error[] = []
  const collect = (w: Error) => warnings.push(w)
  process.on('warning', collect)
  await buildApp({ netbox: { getSites: async () => [] } as unknown as SoTClient }).close()
  await new Promise((r) => setImmediate(r))
  process.off('warning', collect)
  expect(warnings.filter((w) => w.name.includes('Deprecation')).map((w) => w.message)).toEqual([])
})
