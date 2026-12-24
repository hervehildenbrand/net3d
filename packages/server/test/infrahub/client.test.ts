import { describe, expect, test, vi } from 'vitest'
import { createInfrahubClient } from '../../src/infrahub/client'
import { VERSION_QUERY } from '../../src/infrahub/queries'

const v = <T>(value: T) => ({ value })
const one = <T>(node: T | null) => ({ node })

/** A client whose GraphQL endpoint answers with `respond(query)`; `queries` records what was asked. */
function clientAnswering(respond: (query: string) => unknown) {
  const queries: string[] = []
  const fetchDouble = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body)) as { query: string }
    queries.push(query)
    return Response.json(respond(query))
  })
  const client = createInfrahubClient('http://infrahub.test', 'test-key', { fetch: fetchDouble as typeof fetch })
  return { client, fetchDouble, queries }
}

describe('infrahub client getStatus', () => {
  test('test_getStatus_infrahubInfo_returnsVersion', async () => {
    const { client, fetchDouble, queries } = clientAnswering(() => ({ data: { InfrahubInfo: { version: '1.9.8' } } }))
    expect(await client.getStatus()).toEqual({ backend: 'infrahub', version: '1.9.8', napalmAvailable: false })
    expect(queries).toEqual([VERSION_QUERY])
    expect(fetchDouble.mock.calls[0]?.[0]).toBe('http://infrahub.test/graphql/main')
  })

  test('test_getStatus_versionQueryUnknown_versionNullAndNoThrow', async () => {
    // An older Infrahub without the InfrahubInfo query answers with a GraphQL error.
    const { client, queries } = clientAnswering(() => ({ errors: [{ message: "Cannot query field 'InfrahubInfo' on type 'Query'." }] }))
    expect(await client.getStatus()).toEqual({ backend: 'infrahub', version: null, napalmAvailable: false })
    expect(queries).toEqual([VERSION_QUERY])
  })
})

describe('infrahub client getSiteUnrackedDevices', () => {
  const rawDevice = {
    id: 'd9', name: v('AMS1-core-99'), position: v(null), face: v(null),
    status: v('Active'), serial: v('SER9'), asset_tag: v(null), description: v(null),
    primary_ip: v('10.0.0.9/32'), oob_ip: v(null),
    role: one({ name: v('Core Router'), color: v('#9c27b0') }),
    platform: one({ name: v('junos') }),
    device_type: one({
      model: v('MX204'), u_height: v(1), is_full_depth: v(true),
      cpu_model: v(null), cpu_cores: v(null), ram_gb: v(null), storage_tb: v(null), power_draw_w: v(null),
      manufacturer: one({ name: v('Juniper') }),
    }),
  }

  test('test_getSiteUnrackedDevices_site_returnsNormalizedDevices', async () => {
    const { client, queries } = clientAnswering(() => ({ data: { DcimDevice: { edges: [{ node: rawDevice }] } } }))
    const devices = await client.getSiteUnrackedDevices!('AMS1')
    expect(queries).toHaveLength(1)
    expect(queries[0]).toContain('site__name__value: "AMS1"')
    expect(queries[0]).toContain('rack__isnull: true')
    expect(devices).toHaveLength(1)
    expect(devices[0]).toMatchObject({
      id: 'd9', name: 'AMS1-core-99', position: null, face: null, status: 'active',
      roleName: 'Core Router', roleColor: '9c27b0', model: 'MX204', manufacturer: 'Juniper',
      platform: 'junos', primaryIp: '10.0.0.9/32',
    })
  })

  test('test_getSiteUnrackedDevices_badSiteName_rejectsWithoutRequest', async () => {
    const { client, fetchDouble } = clientAnswering(() => ({ data: { DcimDevice: { edges: [] } } }))
    await expect(client.getSiteUnrackedDevices!('a"b')).rejects.toThrow(/invalid site name/)
    expect(fetchDouble).not.toHaveBeenCalled()
  })
})
