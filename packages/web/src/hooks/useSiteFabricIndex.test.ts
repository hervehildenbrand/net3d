import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { SiteFabricIndex } from '@net3d/shared'
import {
  hasSiteFabricIndexData,
  isDatacenterFabricIndex,
  shouldPollSiteFabricIndex,
  siteFabricIndexQueryOptions,
  useSiteFabricIndex,
} from './useSiteFabricIndex'

afterEach(() => vi.unstubAllGlobals())

function sampleFabricIndex(overrides: Partial<SiteFabricIndex> = {}): SiteFabricIndex {
  return {
    site: 'DC1',
    updatedAt: '2026-12-08T12:00:00Z',
    vrfs: [{ name: 'PROD', l3Vni: 50001, devices: ['DC1-leaf-c1', 'DC1-leaf-c2'], bgpDownDevices: [] }],
    vnis: [{ vni: 10100, type: 'l2', vlan: '100', vrf: 'PROD', devices: ['DC1-leaf-c1', 'DC1-leaf-c2'], downDevices: [] }],
    esis: [],
    devices: {
      'DC1-leaf-c1': {
        bgp: { established: 2, total: 2, down: 0, evpnEstablished: 2, evpnTotal: 2, stale: false },
      },
    },
    ...overrides,
  }
}

describe('shouldPollSiteFabricIndex', () => {
  test('test_shouldPollSiteFabricIndex_onlyEnabledIn2dLogicalSiteViewWhenUnpausedAndSiteLoaded', () => {
    expect(shouldPollSiteFabricIndex(true, true, false, true)).toBe(true)
    expect(shouldPollSiteFabricIndex(true, true, false, false)).toBe(false)
    expect(shouldPollSiteFabricIndex(true, false, false, true)).toBe(false)
    expect(shouldPollSiteFabricIndex(false, true, false, true)).toBe(false)
    expect(shouldPollSiteFabricIndex(true, true, true, true)).toBe(false)
    expect(shouldPollSiteFabricIndex(true, true)).toBe(true)
  })
})

describe('hasSiteFabricIndexData', () => {
  test('test_hasSiteFabricIndexData_detectsEmptyVsNonEmpty', () => {
    expect(hasSiteFabricIndexData(undefined)).toBe(false)
    expect(hasSiteFabricIndexData(null)).toBe(false)
    expect(
      hasSiteFabricIndexData({ site: 'AMS1', updatedAt: '2026-12-08T12:00:00Z', vrfs: [], vnis: [], esis: [], devices: {} }),
    ).toBe(false)
    expect(hasSiteFabricIndexData(sampleFabricIndex())).toBe(true)
  })
})

describe('isDatacenterFabricIndex', () => {
  test('test_isDatacenterFabricIndex_routersWithoutVniOrVxlan_false', () => {
    // A WAN PoP: a few routers with BGP/OSPF summaries and L3VPN VRFs, but no VNI or VTEP
    const pop = sampleFabricIndex({
      vnis: [],
      devices: {
        'rt-01': { bgp: { established: 4, total: 4, down: 0, evpnEstablished: 0, evpnTotal: 0, stale: false }, ospf: { up: 2, total: 2, down: 0, stale: false } },
      },
    })
    expect(hasSiteFabricIndexData(pop)).toBe(true)
    expect(isDatacenterFabricIndex(pop)).toBe(false)
    expect(isDatacenterFabricIndex({ ...pop, vrfs: [] })).toBe(false)
    expect(isDatacenterFabricIndex(null)).toBe(false)
    expect(isDatacenterFabricIndex(undefined)).toBe(false)
  })

  test('test_isDatacenterFabricIndex_vniOrVxlanDevice_true', () => {
    expect(isDatacenterFabricIndex(sampleFabricIndex())).toBe(true)
    expect(isDatacenterFabricIndex(sampleFabricIndex({ vrfs: [] }))).toBe(true)
    const vtepOnly = sampleFabricIndex({
      vrfs: [],
      vnis: [],
      devices: {
        'lf-01': { vxlan: { interface: 'Vxlan1', operState: 'UP', l2VniCount: 0, l3VniCount: 0, vniDownCount: 0, remoteVtepCount: 0, stale: false } },
      },
    })
    expect(isDatacenterFabricIndex(vtepOnly)).toBe(true)
  })
})

describe('siteFabricIndexQueryOptions', () => {
  test('test_siteFabricIndexQueryOptions_fetchesEncodedBackendUrlAndPolls30sWhenNonEmpty', async () => {
    const body = sampleFabricIndex({ site: 'DC 1' })
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const opts = siteFabricIndexQueryOptions('infrahub', 'DC 1')
    expect(opts.queryKey).toEqual(['telemetry-fabric-index', 'infrahub', 'DC 1'])
    const data = await client.fetchQuery(opts)
    expect(fetchMock).toHaveBeenCalledWith('/api-infrahub/telemetry/sites/DC%201/fabric-index', expect.anything())
    expect(data).toEqual(body)

    const q = client.getQueryCache().find({ queryKey: opts.queryKey, exact: true })!
    const interval = opts.refetchInterval
    expect(typeof interval === 'function' ? interval(q as never) : interval).toBe(30_000)
    client.clear()
  })

  test('test_siteFabricIndexQueryOptions_returnsNullOn404AndStopsPollingOn404OrEmpty', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ site: 'AMS1', updatedAt: '2026-12-08T12:00:00Z', vrfs: [], vnis: [], esis: [], devices: {} }),
          { status: 200 },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const opts404 = siteFabricIndexQueryOptions('netbox', 'OLD1')
    const data404 = await client.fetchQuery(opts404)
    expect(data404).toBeNull()
    const q404 = client.getQueryCache().find({ queryKey: opts404.queryKey, exact: true })!
    expect(typeof opts404.refetchInterval === 'function' ? opts404.refetchInterval(q404 as never) : opts404.refetchInterval).toBe(
      false,
    )

    const optsEmpty = siteFabricIndexQueryOptions('netbox', 'AMS1')
    const dataEmpty = await client.fetchQuery(optsEmpty)
    expect(hasSiteFabricIndexData(dataEmpty)).toBe(false)
    const qEmpty = client.getQueryCache().find({ queryKey: optsEmpty.queryKey, exact: true })!
    expect(
      typeof optsEmpty.refetchInterval === 'function' ? optsEmpty.refetchInterval(qEmpty as never) : optsEmpty.refetchInterval,
    ).toBe(false)
    client.clear()
  })

  test('test_siteFabricIndexQueryOptions_httpErrorThrows', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('fail', { status: 503 })))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await expect(client.fetchQuery(siteFabricIndexQueryOptions('netbox', 'DC1'))).rejects.toThrow('HTTP 503')
    client.clear()
  })
})

describe('useSiteFabricIndex retention', () => {
  function Probe({ siteName, enabled, onResult }: { siteName: string | null; enabled: boolean; onResult: (v: SiteFabricIndex | undefined) => void }) {
    onResult(useSiteFabricIndex(siteName, enabled))
    return null
  }

  test('test_useSiteFabricIndex_retainsCachedDataWithinErrorGraceAndDropsOn3rdFailure', () => {
    const idx = sampleFabricIndex()
    const opts = siteFabricIndexQueryOptions('netbox', 'DC1')

    const makeClientWithErrors = (errorUpdateCount: number) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      client.setQueryData(opts.queryKey, idx)
      const q = client.getQueryCache().find({ queryKey: opts.queryKey, exact: true })!
      if (errorUpdateCount > 0) {
        q.setState({
          data: idx,
          dataUpdatedAt: 0,
          status: 'error',
          error: new Error('transient'),
          errorUpdateCount,
          errorUpdatedAt: Date.now(),
        })
      }
      return client
    }

    let out1: SiteFabricIndex | undefined
    const c1 = makeClientWithErrors(1)
    renderToStaticMarkup(
      createElement(QueryClientProvider, { client: c1 }, createElement(Probe, { siteName: 'DC1', enabled: true, onResult: (v) => (out1 = v) })),
    )
    expect(out1).toEqual(idx)
    c1.clear()

    let out2: SiteFabricIndex | undefined
    const c2 = makeClientWithErrors(2)
    renderToStaticMarkup(
      createElement(QueryClientProvider, { client: c2 }, createElement(Probe, { siteName: 'DC1', enabled: true, onResult: (v) => (out2 = v) })),
    )
    expect(out2).toEqual(idx)
    c2.clear()

    let out3: SiteFabricIndex | undefined
    const c3 = makeClientWithErrors(3)
    renderToStaticMarkup(
      createElement(QueryClientProvider, { client: c3 }, createElement(Probe, { siteName: 'DC1', enabled: true, onResult: (v) => (out3 = v) })),
    )
    expect(out3).toBeUndefined()
    c3.clear()

    let outDisabled: SiteFabricIndex | undefined
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const cDisabled = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: cDisabled },
        createElement(Probe, { siteName: 'DC1', enabled: false, onResult: (v) => (outDisabled = v) }),
      ),
    )
    expect(outDisabled).toBeUndefined()
    expect(fetchSpy).not.toHaveBeenCalled()
    cDisabled.clear()
  })
})
