import { describe, expect, test } from 'vitest'
import {
  parseNetBoxMajor,
  siteRacksQuery,
  siteUnrackedDevicesQuery,
  siteCablesQuery,
  circuitsQuery,
  sitePowerQuery,
} from '../src/graphql-dialect'
import { createNetBoxClient } from '../src/netbox'

describe('parseNetBoxMajor', () => {
  test('reads 3 from a 3.7.x version', () => {
    expect(parseNetBoxMajor('3.7.8')).toBe(3)
  })

  test('reads 4 from a 4.x version', () => {
    expect(parseNetBoxMajor('4.2.1')).toBe(4)
  })

  test('treats a 4.0 beta as 4', () => {
    expect(parseNetBoxMajor('4.0.0-beta1')).toBe(4)
  })

  test('defaults to 3 when the version is null/empty (safe for the existing instance)', () => {
    expect(parseNetBoxMajor(null)).toBe(3)
    expect(parseNetBoxMajor(undefined)).toBe(3)
    expect(parseNetBoxMajor('')).toBe(3)
  })

  test('clamps unknown future majors to 4 (strawberry dialect)', () => {
    expect(parseNetBoxMajor('5.1.0')).toBe(4)
  })
})

describe('siteRacksQuery', () => {
  test('v3 uses the graphene positional filter', () => {
    expect(siteRacksQuery('dc1', 3)).toContain('rack_list(site: "dc1")')
  })

  test('v4 uses the strawberry filters argument', () => {
    expect(siteRacksQuery('dc1', 4)).toContain('rack_list(filters: {site: {name: {exact: "dc1"}}})')
  })

  test('field selection is identical across dialects', () => {
    for (const v of [3, 4] as const) {
      const q = siteRacksQuery('dc1', v)
      expect(q).toContain('u_height')
      expect(q).toContain('is_full_depth')
      expect(q).toContain('role { name color }')
    }
  })

  test('selects device status and device_type custom_fields (hardware specs)', () => {
    for (const v of [3, 4] as const) {
      const q = siteRacksQuery('dc1', v)
      expect(q).toContain('status')
      expect(q).toContain('custom_fields')
    }
  })
})

describe('siteUnrackedDevicesQuery', () => {
  test('test_deviceQueries_v3AndV4_selectTheDeviceTypePartNumber', () => {
    for (const v of [3, 4] as const) {
      expect(siteRacksQuery('dc1', v)).toMatch(/device_type \{[^}]*\bpart_number\b/)
      expect(siteUnrackedDevicesQuery('dc1', v)).toMatch(/device_type \{[^}]*\bpart_number\b/)
    }
  })

  test('test_siteUnrackedDevicesQuery_v3AndV4_selectsRackAndDeviceFields', () => {
    expect(siteUnrackedDevicesQuery('bru', 3)).toContain('device_list(site: "bru")')
    expect(siteUnrackedDevicesQuery('bru', 4)).toContain('device_list(filters: {site: {name: {exact: "bru"}}})')
    for (const v of [3, 4] as const) {
      const q = siteUnrackedDevicesQuery('bru', v)
      expect(q).toContain('rack { id }')
      expect(q).toContain('role { name color }')
      expect(q).toContain('device_type')
      expect(q).toContain('serial')
      expect(q).toContain('platform { name }')
    }
  })

  test('test_siteUnrackedDevicesQuery_v4Pagination_emitsOffsetLimitAndV3IgnoresIt', () => {
    const q4 = siteUnrackedDevicesQuery('bru', 4, { offset: 1000, limit: 1000 })
    expect(q4).toContain('pagination: {offset: 1000, limit: 1000}')
    expect(q4).toContain('filters: {site: {name: {exact: "bru"}}}')
    expect(siteUnrackedDevicesQuery('bru', 3, { offset: 0, limit: 1000 })).toBe(
      siteUnrackedDevicesQuery('bru', 3),
    )
  })
})

describe('siteCablesQuery', () => {
  test('v3 uses the graphene positional filter', () => {
    expect(siteCablesQuery('dc1', 3)).toContain('cable_list(site: "dc1")')
  })

  test('v4 filters cables via the termination site, with DISTINCT to dedupe', () => {
    // CableFilter has no direct site field; matching on terminations returns a row
    // per matching termination (two for an intra-site cable) and caps at 1000, so
    // DISTINCT is required to get unique cables.
    expect(siteCablesQuery('dc1', 4)).toContain(
      'cable_list(filters: {terminations: {site: {name: {exact: "dc1"}}}, DISTINCT: true})',
    )
  })

  test('v4 emits an offset pagination clause when a page is given (1000-row cap)', () => {
    const q = siteCablesQuery('dc1', 4, { offset: 2000, limit: 1000 })
    expect(q).toContain('pagination: {offset: 2000, limit: 1000}')
    expect(q).toContain('DISTINCT: true')
  })

  test('v3 ignores pagination (graphene returns all rows)', () => {
    expect(siteCablesQuery('dc1', 3, { offset: 0, limit: 1000 })).toBe(siteCablesQuery('dc1', 3))
  })

  test('field selection includes both termination sides across dialects', () => {
    for (const v of [3, 4] as const) {
      const q = siteCablesQuery('dc1', v)
      expect(q).toContain('a_terminations')
      expect(q).toContain('b_terminations')
      expect(q).toContain('CircuitTerminationType')
    }
  })

  test('v3 selects the flat front-port rear_port (graphene FK)', () => {
    const q = siteCablesQuery('dc1', 3)
    expect(q).toContain('... on FrontPortType { name device { name rack { name } } rear_port { name } }')
    expect(q).not.toContain('mappings')
  })

  test('v4 selects the front-port mappings list (NetBox 4.6 PortMappingType)', () => {
    // 4.6 dropped FrontPort.rear_port for a multi-position mappings relation;
    // selecting the flat field is a GraphQL validation error there
    const q = siteCablesQuery('dc1', 4)
    expect(q).toContain('... on FrontPortType { name device { name rack { name } } mappings { rear_port { name } } }')
  })

  test('circuit termination fragment never selects site (dropped for 4.x compat)', () => {
    // cables.ts only needs circuit.cid; CircuitTerminationType has no site field in 4.x
    for (const v of [3, 4] as const) {
      expect(siteCablesQuery('dc1', v)).not.toContain('CircuitTerminationType { circuit { cid } site')
    }
  })
})

describe('sitePowerQuery', () => {
  test('v3 uses the graphene positional filter for panels', () => {
    expect(sitePowerQuery('dc1', 3)).toContain('power_panel_list(site: "dc1")')
  })

  test('v4 filters panels by site and feeds via their panel site', () => {
    const q = sitePowerQuery('dc1', 4)
    expect(q).toContain('power_panel_list(filters: {site: {name: {exact: "dc1"}}})')
    expect(q).toContain('power_feed_list(filters: {power_panel: {site: {name: {exact: "dc1"}}}})')
  })

  test('selects the feed electrical + relation fields across dialects', () => {
    for (const v of [3, 4] as const) {
      const q = sitePowerQuery('dc1', v)
      expect(q).toContain('voltage')
      expect(q).toContain('amperage')
      expect(q).toContain('phase')
      expect(q).toContain('max_utilization')
      expect(q).toContain('power_panel { name }')
      expect(q).toContain('rack { name }')
    }
  })
})

describe('circuitsQuery', () => {
  test('v3 reads the site directly off the termination', () => {
    expect(circuitsQuery(3)).toContain('terminations { term_side site { name } }')
  })

  test('v4 reads the site through the termination scope', () => {
    const q = circuitsQuery(4)
    expect(q).toContain('termination { __typename ... on SiteType { name } }')
  })

  test('both select cid and provider', () => {
    for (const v of [3, 4] as const) {
      expect(circuitsQuery(v)).toContain('cid')
      expect(circuitsQuery(v)).toContain('provider { name }')
    }
  })

  test('both select the circuit detail fields (speed, status, description)', () => {
    for (const v of [3, 4] as const) {
      const q = circuitsQuery(v)
      expect(q).toContain('commit_rate')
      expect(q).toContain('status')
      expect(q).toContain('description')
    }
  })
})

describe('NetBox version check', () => {
  /** A NetBox 4 whose /api/status/ answers come from `status`; records the GraphQL queries it gets. */
  function netbox4(status: () => Response) {
    const queries: string[] = []
    let statusCalls = 0
    const client = createNetBoxClient('http://nb', 't', {
      fetch: async (url, init) => {
        if (String(url).endsWith('/api/status/')) {
          statusCalls++
          return status()
        }
        queries.push(String(init?.body))
        return Response.json({ data: { rack_list: [] } })
      },
    })
    return { client, queries, statusCalls: () => statusCalls }
  }
  const V4 = () => Response.json({ 'netbox-version': '4.6.0' })

  test.each([
    ['unreachable', () => { throw new Error('connect ECONNREFUSED') }],
    ['answer500', () => new Response('', { status: 500 })],
    ['answerWithoutVersion', () => Response.json({})],
  ])('test_netboxMajor_firstCheck_%s_isNotRemembered', async (_name, failing: () => Response) => {
    let status = failing
    const { client, queries } = netbox4(() => status())
    await client.getSiteRacks('AMS1')
    expect(queries[0]).not.toContain('filters:') // a NetBox 3 is assumed while the version is not known
    status = V4
    await client.getSiteRacks('AMS1')
    expect(queries[1]).toContain('filters:')
  })

  test('test_netboxMajor_success_isAskedOnce', async () => {
    const { client, queries, statusCalls } = netbox4(V4)
    await Promise.all([client.getSiteRacks('AMS1'), client.getSiteRacks('FRA1')])
    await client.getSiteRacks('LHR1')
    expect(statusCalls()).toBe(1)
    expect(queries.every((q) => q.includes('filters:'))).toBe(true)
  })
})
