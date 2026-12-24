import { QueryClient, QueryObserver, QueriesObserver } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { SiteDevice, SiteRack, SiteCable } from './useSiteDetail'
import type { PortDescriptions, DescribedCable } from '@net3d/shared'
import {
  describedLeaves,
  describedTargets,
  combineDescribed,
  leafPorts,
  portDescriptionsQueryOptions,
  pickCollector,
  describedLeafQuery,
  fetchLeafInterfaces,
  descriptionsOf,
  pickNapalm,
  type LeafPorts,
} from './useDescribedCables'
import { napalmQueryKey, BusyError, UnreachableError, fetchNapalm } from './useNapalm'

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

afterEach(() => vi.unstubAllGlobals())

// Shared fixture
// R1: leaf-1 switch_leaf, leaf-2 switch_leaf, srv-01 server, Srv-02 server, db_01 server, stor-01 storage, fx-01 switch_blade, oob-01 switch_tor_oob
// R2: srv-99 server, leaf-3 switch_leaf (planned), leaf-4 Leaf, spine-1 switch_spine
// R3: srv-50 server, oob-02 switch_tor_oob

function dev(name: string, roleName: string, status = 'active'): SiteDevice {
  return {
    id: name,
    name,
    position: 1,
    face: 'front',
    roleName,
    roleColor: '',
    uHeight: 1,
    model: '',
    manufacturer: '',
    isFullDepth: false,
    status,
  }
}

function rack(name: string, devices: SiteDevice[]): SiteRack {
  return { id: name, name, uHeight: 42, location: null, devices }
}

const R1: SiteRack = rack('R1', [
  dev('leaf-1', 'switch_leaf'),
  dev('leaf-2', 'switch_leaf'),
  dev('srv-01', 'server'),
  dev('Srv-02', 'server'),
  dev('db_01', 'server'),
  dev('stor-01', 'storage'),
  dev('fx-01', 'switch_blade'),
  dev('oob-01', 'switch_tor_oob'),
])

const R2: SiteRack = rack('R2', [
  dev('srv-99', 'server'),
  dev('leaf-3', 'switch_leaf', 'planned'),
  dev('leaf-4', 'Leaf'),
  dev('spine-1', 'switch_spine'),
])

const R3: SiteRack = rack('R3', [dev('srv-50', 'server'), dev('oob-02', 'switch_tor_oob')])

const documented: SiteCable[] = [
  {
    id: 'c1',
    type: null,
    status: 'connected',
    color: '',
    a: { kind: 'device', name: 'ethernet49', deviceName: 'leaf-1', rackName: 'R1', ifaceType: null },
    b: { kind: 'device', name: 'Ethernet1', deviceName: 'spine-1', rackName: 'R2', ifaceType: null },
  },
  {
    id: 'c2',
    type: null,
    status: 'connected',
    color: '',
    a: { kind: 'device', name: 'ETH3', deviceName: 'srv-01', rackName: 'R1', ifaceType: null },
    b: { kind: 'device', name: 'Ethernet7', deviceName: 'oob-01', rackName: 'R1', ifaceType: null },
  },
  {
    id: 'c3',
    type: null,
    status: 'connected',
    color: '',
    a: { kind: 'device', name: 'PSU1', deviceName: 'srv-01', rackName: 'R1', ifaceType: null },
    b: { kind: 'device', name: 'out1', deviceName: 'pdu-a', rackName: 'R1', ifaceType: null },
  },
]

const leaf1Ports: PortDescriptions = {
  Ethernet1: { description: 'srv-01_ETH0' },
  Ethernet2: { description: '  SRV-02_eth2 ' },
  Ethernet3: { description: 'db_01_eth0' },
  Ethernet4: { description: 'srv-99.example.net_eth0' },
  Ethernet5: { description: 'stor-01_enp3s0f0' },
  Ethernet6: { description: 'srv-01_ETH0' },
}

const leaf2Ports: PortDescriptions = {
  Ethernet1: { description: 'srv-01_eth2' },
  Ethernet2: { description: 'srv-02_eth3' },
}

describe('describedLeaves', () => {
  test('R1 returns leaf-1, leaf-2', () => {
    const result = describedLeaves(R1, true)
    expect(result.map((d) => d.name)).toEqual(['leaf-1', 'leaf-2'])
  })

  test('R2 returns leaf-4 (planned leaf-3 not queried, role Leaf matches)', () => {
    const result = describedLeaves(R2, true)
    expect(result.map((d) => d.name)).toEqual(['leaf-4'])
  })

  test('R3 returns []', () => {
    const result = describedLeaves(R3, true)
    expect(result).toEqual([])
  })

  test('enabled false (both sources off) returns []', () => {
    const result = describedLeaves(R1, false)
    expect(result).toEqual([])
  })

  test('rack undefined returns []', () => {
    const result = describedLeaves(undefined, true)
    expect(result).toEqual([])
  })
})

describe('describedTargets', () => {
  test('keys exactly srv-01, srv-02, db_01, stor-01, srv-99, srv-50', () => {
    const targets = describedTargets([R1, R2, R3])
    const keys = Array.from(targets.keys()).sort()
    expect(keys).toEqual(['db_01', 'srv-01', 'srv-02', 'srv-50', 'srv-99', 'stor-01'])
  })

  test('get srv-02 returns { name: Srv-02, rackName: R1 }', () => {
    const targets = describedTargets([R1, R2, R3])
    expect(targets.get('srv-02')).toEqual({ name: 'Srv-02', rackName: 'R1' })
  })

  test('no key for any leaf, spine, fx or oob device', () => {
    const targets = describedTargets([R1, R2, R3])
    expect(targets.has('leaf-1')).toBe(false)
    expect(targets.has('leaf-2')).toBe(false)
    expect(targets.has('leaf-3')).toBe(false)
    expect(targets.has('leaf-4')).toBe(false)
    expect(targets.has('spine-1')).toBe(false)
    expect(targets.has('fx-01')).toBe(false)
    expect(targets.has('oob-01')).toBe(false)
    expect(targets.has('oob-02')).toBe(false)
  })
})

describe('combineDescribed', () => {
  const targets = describedTargets([R1, R2, R3])
  const leavesOfR1 = describedLeaves(R1, true)

  function mkLeafPorts(state: LeafPorts['state'], ports?: PortDescriptions): LeafPorts {
    return { state, ports, wantsNapalm: state === 'skipped' || state === 'failed' }
  }

  test('pending, pending: cables 0, total 2, ok 0, failed 0, discovering true', () => {
    const result = combineDescribed(leavesOfR1, 'R1', targets, documented, [
      mkLeafPorts('pending'),
      mkLeafPorts('pending'),
    ])
    expect(result.cables).toHaveLength(0)
    expect(result.total).toBe(2)
    expect(result.ok).toBe(0)
    expect(result.failed).toBe(0)
    expect(result.discovering).toBe(true)
  })

  test('ok, pending: cables 0 (held), total 2, ok 1, failed 0, discovering true', () => {
    const result = combineDescribed(leavesOfR1, 'R1', targets, documented, [
      mkLeafPorts('ok', leaf1Ports),
      mkLeafPorts('pending'),
    ])
    expect(result.cables).toHaveLength(0)
    expect(result.total).toBe(2)
    expect(result.ok).toBe(1)
    expect(result.failed).toBe(0)
    expect(result.discovering).toBe(true)
  })

  test('ok, ok: cables 8, total 2, ok 2, failed 0, discovering false', () => {
    const result = combineDescribed(leavesOfR1, 'R1', targets, documented, [
      mkLeafPorts('ok', leaf1Ports),
      mkLeafPorts('ok', leaf2Ports),
    ])
    expect(result.cables).toHaveLength(8)
    expect(result.total).toBe(2)
    expect(result.ok).toBe(2)
    expect(result.failed).toBe(0)
    expect(result.discovering).toBe(false)
  })

  test('ok, failed: cables 6, total 2, ok 1, failed 1, discovering false', () => {
    const result = combineDescribed(leavesOfR1, 'R1', targets, documented, [
      mkLeafPorts('ok', leaf1Ports),
      mkLeafPorts('failed'),
    ])
    expect(result.cables).toHaveLength(6)
    expect(result.total).toBe(2)
    expect(result.ok).toBe(1)
    expect(result.failed).toBe(1)
    expect(result.discovering).toBe(false)
  })

  test('failed, failed: cables 0, total 2, ok 0, failed 2, discovering false', () => {
    const result = combineDescribed(leavesOfR1, 'R1', targets, documented, [
      mkLeafPorts('failed'),
      mkLeafPorts('failed'),
    ])
    expect(result.cables).toHaveLength(0)
    expect(result.total).toBe(2)
    expect(result.ok).toBe(0)
    expect(result.failed).toBe(2)
    expect(result.discovering).toBe(false)
  })

  test('ok, skipped: cables 6, total 1, ok 1, failed 0, discovering false', () => {
    const result = combineDescribed(leavesOfR1, 'R1', targets, documented, [
      mkLeafPorts('ok', leaf1Ports),
      mkLeafPorts('skipped'),
    ])
    expect(result.cables).toHaveLength(6)
    expect(result.total).toBe(1)
    expect(result.ok).toBe(1)
    expect(result.failed).toBe(0)
    expect(result.discovering).toBe(false)
  })

  test('skipped, skipped: cables 0, total 0, ok 0, failed 0, discovering false', () => {
    const result = combineDescribed(leavesOfR1, 'R1', targets, documented, [
      mkLeafPorts('skipped'),
      mkLeafPorts('skipped'),
    ])
    expect(result.cables).toHaveLength(0)
    expect(result.total).toBe(0)
    expect(result.ok).toBe(0)
    expect(result.failed).toBe(0)
    expect(result.discovering).toBe(false)
  })

  test('R3 with empty perLeaf: cables [], total 0, ok 0, failed 0, discovering false', () => {
    const result = combineDescribed([], 'R3', targets, documented, [])
    expect(result).toEqual({ cables: [], total: 0, ok: 0, failed: 0, discovering: false })
  })
})

describe('portDescriptionsQueryOptions', () => {
  test('key is [port-descriptions, backend, siteName, leafName]', () => {
    const options = portDescriptionsQueryOptions('netbox', 'site-a', 'leaf-1')
    expect(options.queryKey).toEqual(['port-descriptions', 'netbox', 'site-a', 'leaf-1'])
  })

  test('fetch URL /api/telemetry/sites/site-a/devices/leaf-1/descriptions', async () => {
    const fetchMock = vi.fn(async () =>
      response({ described: true, interfaces: { Ethernet1: { description: 'srv-01_ETH0' } } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await client.fetchQuery(portDescriptionsQueryOptions('netbox', 'site-a', 'leaf-1'))
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/telemetry/sites/site-a/devices/leaf-1/descriptions',
      expect.anything(),
    )
    client.clear()
  })

  test('infrahub backend with encoded URL', async () => {
    const fetchMock = vi.fn(async () => response({ described: true, interfaces: {} }))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await client.fetchQuery(portDescriptionsQueryOptions('infrahub', 'a b', 'leaf/1'))
    expect(fetchMock).toHaveBeenCalledWith(
      '/api-infrahub/telemetry/sites/a%20b/devices/leaf%2F1/descriptions',
      expect.anything(),
    )
    client.clear()
  })

  test('body described: true returns interfaces', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({ described: true, interfaces: { Ethernet1: { description: 'srv-01_ETH0' } } }),
      ),
    )
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const data = await client.fetchQuery(portDescriptionsQueryOptions('netbox', 'site-a', 'leaf-1'))
    expect(data).toEqual({ Ethernet1: { description: 'srv-01_ETH0' } })
    client.clear()
  })

  test('body described: false returns null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ described: false, interfaces: {} })))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const data = await client.fetchQuery(portDescriptionsQueryOptions('netbox', 'site-a', 'leaf-1'))
    expect(data).toBe(null)
    client.clear()
  })

  test('HTTP 503 rejects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({}, 503)))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await expect(
      client.fetchQuery(portDescriptionsQueryOptions('netbox', 'site-a', 'leaf-1')),
    ).rejects.toThrow('HTTP 503')
    client.clear()
  })
})

describe('leafPorts', () => {
  const X: PortDescriptions = { Ethernet1: { description: 'srv-01_ETH0' } }
  const Y: PortDescriptions = { Ethernet2: { description: 'srv-02_eth0' } }

  // Case 1: collector.data is an object -> ok, ports: collector.data, wantsNapalm: false
  test('case 1: collector data object, napalm undefined -> ok, uses collector', () => {
    const result = leafPorts({ data: X, isError: false }, undefined)
    expect(result).toEqual({ ports: X, state: 'ok', wantsNapalm: false })
  })

  // Case 2: collector.data object even with isError true (stale data) -> ok, uses collector
  test('case 2: collector data object with isError true -> ok, uses collector', () => {
    const result = leafPorts({ data: X, isError: true }, { data: Y, isError: false })
    expect(result).toEqual({ ports: X, state: 'ok', wantsNapalm: false })
  })

  // Case 3: collector defined, data undefined, not isError -> pending, no wantsNapalm
  test('case 3: collector pending -> pending, wantsNapalm false', () => {
    const result = leafPorts({ data: undefined, isError: false }, { data: Y, isError: false })
    expect(result).toEqual({ state: 'pending', wantsNapalm: false })
  })

  // Case 4: collector.data is null, napalm undefined -> skipped, wantsNapalm true
  test('case 4: collector null, napalm undefined -> skipped, wantsNapalm true', () => {
    const result = leafPorts({ data: null, isError: false }, undefined)
    expect(result).toEqual({ state: 'skipped', wantsNapalm: true })
  })

  // Case 5: collector.data is null, napalm pending -> pending, wantsNapalm true
  test('case 5: collector null, napalm pending -> pending, wantsNapalm true', () => {
    const result = leafPorts({ data: null, isError: false }, { data: undefined, isError: false })
    expect(result).toEqual({ state: 'pending', wantsNapalm: true })
  })

  // Case 6: collector.data is null, napalm has data -> ok, uses napalm
  test('case 6: collector null, napalm data -> ok, uses napalm', () => {
    const result = leafPorts({ data: null, isError: false }, { data: Y, isError: false })
    expect(result).toEqual({ ports: Y, state: 'ok', wantsNapalm: true })
  })

  // Case 7: collector.data is null, napalm isError -> failed, wantsNapalm true
  test('case 7: collector null, napalm error -> failed, wantsNapalm true', () => {
    const result = leafPorts({ data: null, isError: false }, { data: undefined, isError: true })
    expect(result).toEqual({ state: 'failed', wantsNapalm: true })
  })

  // Case 8: collector error no data, napalm undefined -> failed, wantsNapalm true
  test('case 8: collector error, napalm undefined -> failed, wantsNapalm true', () => {
    const result = leafPorts({ data: undefined, isError: true }, undefined)
    expect(result).toEqual({ state: 'failed', wantsNapalm: true })
  })

  // Case 9: collector error, napalm has data -> ok, uses napalm
  test('case 9: collector error, napalm data -> ok, uses napalm', () => {
    const result = leafPorts({ data: undefined, isError: true }, { data: Y, isError: false })
    expect(result).toEqual({ ports: Y, state: 'ok', wantsNapalm: true })
  })

  // Case 10: collector undefined, napalm has data -> ok, uses napalm
  test('case 10: collector undefined, napalm data -> ok, uses napalm', () => {
    const result = leafPorts(undefined, { data: Y, isError: false })
    expect(result).toEqual({ ports: Y, state: 'ok', wantsNapalm: true })
  })

  // Case 11: collector undefined, napalm pending -> pending, wantsNapalm true
  test('case 11: collector undefined, napalm pending -> pending, wantsNapalm true', () => {
    const result = leafPorts(undefined, { data: undefined, isError: false })
    expect(result).toEqual({ state: 'pending', wantsNapalm: true })
  })
})

describe('pickCollector', () => {
  test('extracts data and isError from results', () => {
    const results = [
      { data: { Ethernet1: { description: 'srv-01_ETH0' } } as PortDescriptions | null, isError: false },
      { data: null as PortDescriptions | null, isError: true },
    ] as Array<{ data: PortDescriptions | null | undefined; isError: boolean }>
    const picked = pickCollector(results)
    expect(picked).toEqual([
      { data: { Ethernet1: { description: 'srv-01_ETH0' } }, isError: false },
      { data: null, isError: true },
    ])
  })
})

// ──────────────────────────────────────────────────────────────────────────────
// NAPALM fallback tests
// ──────────────────────────────────────────────────────────────────────────────

describe('napalmQueryKey', () => {
  test('returns [napalm, backend, deviceId, method]', () => {
    expect(napalmQueryKey('netbox', '7', 'get_interfaces')).toEqual(['napalm', 'netbox', '7', 'get_interfaces'])
  })
})

describe('describedLeafQuery', () => {
  test('queryKey equals napalmQueryKey', () => {
    const query = describedLeafQuery('netbox', '7')
    expect(query.queryKey).toEqual(napalmQueryKey('netbox', '7', 'get_interfaces'))
    expect(query.queryKey).toEqual(['napalm', 'netbox', '7', 'get_interfaces'])
  })

  test('seeded cache returns data without fetch', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const key = napalmQueryKey('netbox', '7', 'get_interfaces')
    const seededData = { Ethernet1: { description: 'srv-01_ETH0', is_up: true } }
    client.setQueryData(key, seededData)

    const observer = new QueryObserver(client, describedLeafQuery('netbox', '7'))
    // Get current result immediately since data is already seeded
    const result = observer.getCurrentResult()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.data).toBe(seededData)
    client.clear()
  })
})

describe('fetchNapalm error handling', () => {
  test('HTTP 429 rejects with BusyError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({}, 429)))
    await expect(
      fetchNapalm('netbox', 'dev-1', 'get_interfaces', new AbortController().signal),
    ).rejects.toBeInstanceOf(BusyError)
    vi.unstubAllGlobals()
  })

  test('HTTP 503 still rejects with UnreachableError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({}, 503)))
    await expect(
      fetchNapalm('netbox', 'dev-1', 'get_interfaces', new AbortController().signal),
    ).rejects.toBeInstanceOf(UnreachableError)
    vi.unstubAllGlobals()
  })

  test('HTTP 500 rejects with Error that is not BusyError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({}, 500)))
    await expect(
      fetchNapalm('netbox', 'dev-1', 'get_interfaces', new AbortController().signal),
    ).rejects.toSatisfy((e: Error) => e instanceof Error && !(e instanceof BusyError))
    vi.unstubAllGlobals()
  })
})

describe('describedLeafQuery retry behavior', () => {
  test('429 then 200: 2 fetch calls, data present', async () => {
    let callCount = 0
    const fetchMock = vi.fn(async () => {
      callCount++
      if (callCount === 1) return response({}, 429)
      return response({ get_interfaces: { Ethernet1: { description: 'srv-01_ETH0' } } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const result = await client.fetchQuery({
      ...describedLeafQuery('netbox', '7'),
      retryDelay: 0,
      retry: (count, error) => error instanceof BusyError && count < 3,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ Ethernet1: { description: 'srv-01_ETH0' } })
    client.clear()
    vi.unstubAllGlobals()
  })

  test('429 always: 4 fetch calls, isLoadingError true', async () => {
    const fetchMock = vi.fn(async () => response({}, 429))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const observer = new QueryObserver(client, {
      ...describedLeafQuery('netbox', '7'),
      retryDelay: 0,
    })
    const result = await new Promise<{ isLoadingError: boolean }>((resolve) => {
      const unsubscribe = observer.subscribe((r) => {
        if (!r.isFetching) {
          unsubscribe()
          resolve(r)
        }
      })
    })

    expect(fetchMock).toHaveBeenCalledTimes(4) // initial + 3 retries
    expect(result.isLoadingError).toBe(true)
    client.clear()
    vi.unstubAllGlobals()
  })

  test('503: 1 fetch call, isLoadingError true', async () => {
    const fetchMock = vi.fn(async () => response({}, 503))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const observer = new QueryObserver(client, {
      ...describedLeafQuery('netbox', '7'),
      retryDelay: 0,
    })
    const result = await new Promise<{ isLoadingError: boolean }>((resolve) => {
      const unsubscribe = observer.subscribe((r) => {
        if (!r.isFetching) {
          unsubscribe()
          resolve(r)
        }
      })
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.isLoadingError).toBe(true)
    client.clear()
    vi.unstubAllGlobals()
  })
})

describe('leaving mid-fetch', () => {
  test('unsubscribe before fetch resolves keeps cache entry', async () => {
    let resolveDeferred: (v: Response) => void
    const deferred = new Promise<Response>((r) => { resolveDeferred = r })
    vi.stubGlobal('fetch', vi.fn(() => deferred))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const key = napalmQueryKey('netbox', '7', 'get_interfaces')

    const observer = new QueryObserver(client, describedLeafQuery('netbox', '7'))
    const unsubscribe = observer.subscribe(() => {})

    // unsubscribe before resolve
    unsubscribe()

    // now resolve the fetch
    resolveDeferred!(response({ get_interfaces: { Ethernet1: { description: 'test' } } }))
    await new Promise((r) => setTimeout(r, 10))

    expect(client.getQueryData(key)).toEqual({ Ethernet1: { description: 'test' } })
    client.clear()
    vi.unstubAllGlobals()
  })
})

describe('fetchLeafInterfaces queue', () => {
  test('three concurrent calls: fetch called 2 times, after one resolves 3 times', async () => {
    let resolvers: Array<(v: Response) => void> = []
    const fetchMock = vi.fn(() => new Promise<Response>((r) => { resolvers.push(r) }))
    vi.stubGlobal('fetch', fetchMock)

    const p1 = fetchLeafInterfaces('netbox', '1')
    const p2 = fetchLeafInterfaces('netbox', '2')
    const p3 = fetchLeafInterfaces('netbox', '3')

    // slots are 2, so only 2 fetches should be in flight
    await new Promise((r) => setTimeout(r, 10))
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // resolve one
    resolvers[0]!(response({ get_interfaces: { Ethernet1: { description: 'a' } } }))
    await new Promise((r) => setTimeout(r, 10))
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // resolve remaining
    resolvers[1]!(response({ get_interfaces: { Ethernet2: { description: 'b' } } }))
    resolvers[2]!(response({ get_interfaces: { Ethernet3: { description: 'c' } } }))

    await Promise.all([p1, p2, p3])
    vi.unstubAllGlobals()
  })
})

describe('descriptionsOf', () => {
  test('keeps only description field', () => {
    const ifaces = { Ethernet1: { description: 'srv-01_ETH0', is_up: true, last_flapped: 5 } }
    expect(descriptionsOf(ifaces)).toEqual({ Ethernet1: { description: 'srv-01_ETH0' } })
  })
})

describe('pickNapalm identity across polls', () => {
  test('refetch with same descriptions keeps same reference', async () => {
    let callCount = 0
    const fetchMock = vi.fn(async () => {
      callCount++
      return response({
        get_interfaces: {
          Ethernet1: { description: 'srv-01_ETH0', is_up: true, last_flapped: callCount },
        },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const queries = [describedLeafQuery('netbox', '7'), describedLeafQuery('netbox', '8')]
    const observerCalls: unknown[][] = []

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const qo = new QueriesObserver(client, queries as any)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    qo.setQueries(queries as any, { combine: pickNapalm as any })
    qo.subscribe((result) => {
      observerCalls.push(result)
    })

    // Wait for initial fetch
    await new Promise((r) => setTimeout(r, 50))
    const initial = observerCalls[observerCalls.length - 1]
    const callsBefore = observerCalls.length

    // Refetch leaf 7 (same descriptions, different last_flapped)
    const refetchObserver = new QueryObserver(client, describedLeafQuery('netbox', '7'))
    refetchObserver.subscribe(() => {})
    await client.refetchQueries({ queryKey: napalmQueryKey('netbox', '7', 'get_interfaces') })
    await new Promise((r) => setTimeout(r, 50))

    const after = observerCalls[observerCalls.length - 1]

    // Same reference because descriptionsOf strips last_flapped, and replaceEqualDeep compares
    expect(after).toBe(initial)
    expect(observerCalls.length).toBe(callsBefore) // no new notification

    client.clear()
    vi.unstubAllGlobals()
  })

  test('refetch with changed description produces new array', async () => {
    let callCount = 0
    const fetchMock = vi.fn(async () => {
      callCount++
      return response({
        get_interfaces: {
          Ethernet1: { description: callCount === 1 ? 'srv-01_ETH0' : 'srv-02_eth0' },
        },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const queries = [describedLeafQuery('netbox', '7')]
    const observerCalls: unknown[][] = []

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const qo = new QueriesObserver(client, queries as any)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    qo.setQueries(queries as any, { combine: pickNapalm as any })
    qo.subscribe((result) => {
      observerCalls.push(result)
    })

    await new Promise((r) => setTimeout(r, 50))
    const initial = observerCalls[observerCalls.length - 1]

    // Refetch with changed description
    await client.refetchQueries({ queryKey: napalmQueryKey('netbox', '7', 'get_interfaces') })
    await new Promise((r) => setTimeout(r, 50))

    const after = observerCalls[observerCalls.length - 1]
    expect(after).not.toBe(initial)

    client.clear()
    vi.unstubAllGlobals()
  })
})
