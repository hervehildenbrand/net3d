import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  WAN_OUTAGES_VERSION,
  type BgpExternalStub,
  type WanOutageRecord,
  type WanOutagesResponse,
} from '@net3d/shared'
import type { ArcLine } from '../map/arcLines'
import {
  EMPTY_WAN_OUTAGES,
  resolveWanOutageMapAlarm,
  toWanOutagesState,
  wanOutagesQueryOptions,
} from './useWanOutages'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

function makeRecord(
  overrides: Partial<WanOutageRecord> & Pick<WanOutageRecord, 'id' | 'category' | 'target'>,
): WanOutageRecord {
  return {
    status: 'down',
    title: 'AMS1 ↔ FRA1',
    subtitle: 'CarrierA · 100G',
    sites: ['AMS1', 'FRA1'],
    devices: ['ams-core-1', 'fra-core-1'],
    interfaces: ['et-0/0/1'],
    cids: [],
    provider: 'CarrierA',
    asn: null,
    capacityBps: 100_000_000_000,
    reasons: ['Port DOWN'],
    startedAt: '2026-12-08T15:00:00Z',
    lastSeenAt: '2026-12-08T16:00:00Z',
    recoveredAt: null,
    durationSec: null,
    ...overrides,
  }
}

function makeArcLine(overrides: Partial<ArcLine> & { key: string; siteA: string; siteZ: string }): ArcLine {
  const pts: [number, number][] = [
    [52.37, 4.9],
    [50.11, 8.68],
  ]
  const mid: [number, number] = [51.24, 6.79]
  return {
    title: `${overrides.siteA} ↔ ${overrides.siteZ}`,
    positions: pts,
    halves: { a: pts, z: pts, mid, midIndex: 0, aLabel: pts[0]!, zLabel: pts[1]! },
    paths: { whole: [pts], a: [pts], z: [pts] },
    weight: 3,
    opacity: 0.8,
    circuits: [],
    cids: [],
    dashed: false,
    stale: false,
    rows: [],
    ends: [],
    metric: null,
    layersPresent: ['physical'],
    ...overrides,
  }
}

const SAMPLE_RESPONSE: WanOutagesResponse = {
  version: WAN_OUTAGES_VERSION,
  active: [
    makeRecord({
      id: 'circuit:CID-1',
      category: 'backbone',
      cids: ['CID-1'],
      target: { type: 'circuit', cid: 'CID-1', siteA: 'AMS1', siteZ: 'FRA1' },
    }),
  ],
  adminDown: [],
  history: [],
  summary: {
    activeTotal: 1,
    adminDownTotal: 0,
    recovered24h: 0,
    byCategory: { backbone: 1, transit: 0, ixp: 0, pni: 0, scrub: 0 },
    adminDownByCategory: { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 },
  },
  lastPolledAt: '2026-12-08T16:00:00Z',
  updatedAt: '2026-12-08T16:00:00Z',
}

afterEach(() => vi.unstubAllGlobals())

describe('wanOutagesQueryOptions', () => {
  test('test_wanOutagesQueryOptions_pollsEvery15sHandles404And503AndBackendPrefix', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(SAMPLE_RESPONSE))
      .mockResolvedValueOnce(jsonResponse({ error: 'not_found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ error: 'unavailable' }, 503))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const activeOpts = wanOutagesQueryOptions('infrahub', false)
    const pausedOpts = wanOutagesQueryOptions('infrahub', true)
    expect(activeOpts.queryKey).toEqual(['wan-outages', 'infrahub'])
    expect(pausedOpts.queryKey).toEqual(activeOpts.queryKey)
    expect(activeOpts.refetchInterval).toBe(15_000)
    expect(pausedOpts.refetchInterval).toBe(false)
    expect(activeOpts.refetchIntervalInBackground).toBe(false)
    expect(activeOpts.retry).toBe(false)

    const data = await client.fetchQuery(activeOpts)
    expect(data).toEqual(SAMPLE_RESPONSE)
    expect(fetchMock).toHaveBeenCalledWith('/api-infrahub/telemetry/wan-outages', expect.anything())

    const empty = await client.fetchQuery(wanOutagesQueryOptions('netbox'))
    expect(empty).toEqual(EMPTY_WAN_OUTAGES)
    expect(fetchMock).toHaveBeenCalledWith('/api/telemetry/wan-outages', expect.anything())

    await expect(client.fetchQuery(wanOutagesQueryOptions('netbox'))).rejects.toThrow('HTTP 503')
    client.clear()
  })
})

describe('toWanOutagesState', () => {
  test('test_toWanOutagesState_retainsDataOnTransientErrorAndClearsOtherwise', () => {
    expect(toWanOutagesState(undefined, true, false)).toEqual({
      data: EMPTY_WAN_OUTAGES,
      isLoading: true,
      isError: false,
    })

    expect(toWanOutagesState(SAMPLE_RESPONSE, false, false)).toEqual({
      data: SAMPLE_RESPONSE,
      isLoading: false,
      isError: false,
    })

    // Within grace window: retain cached data while flagging error
    expect(toWanOutagesState(SAMPLE_RESPONSE, false, true, true)).toEqual({
      data: SAMPLE_RESPONSE,
      isLoading: false,
      isError: true,
    })

    // Outside grace window: clear to EMPTY_WAN_OUTAGES
    expect(toWanOutagesState(SAMPLE_RESPONSE, false, true, false)).toEqual({
      data: EMPTY_WAN_OUTAGES,
      isLoading: false,
      isError: true,
    })
  })
})

describe('resolveWanOutageMapAlarm', () => {
  test('test_resolveWanOutageMapAlarm_resolvesCircuitIgpAndBgpTargets', () => {
    const lineA = makeArcLine({
      key: 'AMS1|FRA1#CID-1',
      siteA: 'AMS1',
      siteZ: 'FRA1',
      cids: ['CID-1'],
      layersPresent: ['physical'],
    })
    const lineB = makeArcLine({
      key: 'ams-core-1~fra-core-1',
      siteA: 'AMS1',
      siteZ: 'FRA1',
      cids: ['CID-2'],
      edgeNodes: ['ams-core-1', 'fra-core-1'],
      layersPresent: ['physical', 'isis'],
    })
    const lineLonPar = makeArcLine({
      key: 'LON1|DC1',
      siteA: 'LON1',
      siteZ: 'DC1',
      cids: [],
      layersPresent: ['physical'],
    })
    const lines = [lineA, lineB, lineLonPar]

    const sites = [
      { name: 'AMS1', latitude: 52.37, longitude: 4.9 },
      { name: 'FRA1', latitude: 50.11, longitude: 8.68 },
      { name: 'TLS', latitude: 48.85, longitude: 2.35 },
      { name: 'NOCOORD', latitude: null, longitude: null },
    ]

    const liveStub: BgpExternalStub = {
      id: 'TLS:transit:3356',
      site: 'TLS',
      category: 'transit',
      label: 'Lumen · AS3356',
      asn: 3356,
      asns: [3356],
      routers: ['tls-edge-1'],
      interfaces: ['tls-edge-1:et-0/0/1'],
      ipv4: { received: 0, installed: 0, sent: 0 },
      ipv6: { received: 0, installed: 0, sent: 0 },
      sessionsUp: 0,
      sessionsTotal: 2,
      stale: false,
      scrubActive: false,
      live: null,
      links: [],
      exchanges: [],
      sessions: [],
    }

    // 1. Circuit target matches exact CID before site pair
    const cidAlarm = resolveWanOutageMapAlarm(
      makeRecord({
        id: 'circuit:CID-2',
        category: 'backbone',
        cids: ['CID-2'],
        target: { type: 'circuit', cid: 'CID-2', siteA: 'AMS1', siteZ: 'FRA1' },
      }),
      lines,
      [liveStub],
      sites,
    )
    expect(cidAlarm).not.toBeNull()
    expect(cidAlarm!.id).toBe('link:ams-core-1~fra-core-1')
    expect(cidAlarm!.isDown).toBe(true)
    expect(cidAlarm!.target).toMatchObject({
      type: 'link',
      linkKey: 'ams-core-1~fra-core-1',
      siteA: 'AMS1',
      siteZ: 'FRA1',
      cids: ['CID-2'],
    })

    // 2. Circuit target falls back to site pair (reversed order) when CID not found
    const cidFallback = resolveWanOutageMapAlarm(
      makeRecord({
        id: 'circuit:CID-OLD',
        category: 'backbone',
        status: 'recovered',
        target: { type: 'circuit', cid: 'CID-OLD', siteA: 'DC1', siteZ: 'LON1' },
      }),
      lines,
      [liveStub],
      sites,
    )
    expect(cidFallback).not.toBeNull()
    expect(cidFallback!.id).toBe('link:LON1|DC1')
    expect(cidFallback!.isDown).toBe(false)
    expect(cidFallback!.target).toMatchObject({
      type: 'link',
      linkKey: 'LON1|DC1',
    })

    // 3. IGP target matches edgeNodes in reversed order with requiredLayers: ['isis', 'ospf']
    const igpAlarm = resolveWanOutageMapAlarm(
      makeRecord({
        id: 'igp:ams-core-1~fra-core-1',
        category: 'backbone',
        target: {
          type: 'igp',
          deviceA: 'fra-core-1',
          deviceB: 'ams-core-1',
          siteA: 'FRA1',
          siteZ: 'AMS1',
        },
      }),
      lines,
      [liveStub],
      sites,
    )
    expect(igpAlarm).not.toBeNull()
    expect(igpAlarm!.id).toBe('link:ams-core-1~fra-core-1')
    expect(igpAlarm!.target).toMatchObject({
      type: 'link',
      linkKey: 'ams-core-1~fra-core-1',
      requiredLayers: ['isis', 'ospf'],
      edgeNodes: ['ams-core-1', 'fra-core-1'],
    })

    // 4. IGP target falls back to site pair with requiredLayers: ['isis', 'ospf']
    const igpFallback = resolveWanOutageMapAlarm(
      makeRecord({
        id: 'igp:lon-r1~par-r1',
        category: 'backbone',
        target: {
          type: 'igp',
          deviceA: 'lon-r1',
          deviceB: 'par-r1',
          siteA: 'LON1',
          siteZ: 'DC1',
        },
      }),
      lines,
      [liveStub],
      sites,
    )
    expect(igpFallback).not.toBeNull()
    expect(igpFallback!.id).toBe('link:LON1|DC1')
    expect(igpFallback!.target).toMatchObject({
      type: 'link',
      linkKey: 'LON1|DC1',
      requiredLayers: ['isis', 'ospf'],
    })

    // 5. BGP live stub resolves with site coords
    const bgpLive = resolveWanOutageMapAlarm(
      makeRecord({
        id: 'bgp:TLS:transit:3356',
        category: 'transit',
        target: { type: 'bgp', stubId: 'TLS:transit:3356', site: 'TLS', category: 'transit' },
      }),
      lines,
      [liveStub],
      sites,
    )
    expect(bgpLive).not.toBeNull()
    expect(bgpLive!.id).toBe('bgp:TLS:transit:3356')
    expect(bgpLive!.target).toEqual({
      type: 'bgp',
      stubId: 'TLS:transit:3356',
      site: 'TLS',
      category: 'transit',
      latLng: [48.85, 2.35],
    })

    // 6. Historical BGP outage still resolves PoP coords + stubId/category when stub is absent
    const bgpHistorical = resolveWanOutageMapAlarm(
      makeRecord({
        id: 'bgp:AMS1:ixp:AMS-IX',
        category: 'ixp',
        status: 'recovered',
        target: { type: 'bgp', stubId: 'AMS1:ixp:AMS-IX', site: 'AMS1', category: 'ixp' },
      }),
      lines,
      [], // stub no longer present
      sites,
    )
    expect(bgpHistorical).not.toBeNull()
    expect(bgpHistorical!.id).toBe('bgp:AMS1:ixp:AMS-IX')
    expect(bgpHistorical!.isDown).toBe(false)
    expect(bgpHistorical!.target).toEqual({
      type: 'bgp',
      stubId: 'AMS1:ixp:AMS-IX',
      site: 'AMS1',
      category: 'ixp',
      latLng: [52.37, 4.9],
    })

    // 7. Unresolvable targets return null
    expect(
      resolveWanOutageMapAlarm(
        makeRecord({
          id: 'circuit:UNKNOWN',
          category: 'backbone',
          target: { type: 'circuit', cid: 'UNKNOWN', siteA: 'ZZ1', siteZ: 'ZZ2' },
        }),
        lines,
        [],
        sites,
      ),
    ).toBeNull()

    expect(
      resolveWanOutageMapAlarm(
        makeRecord({
          id: 'bgp:NOCOORD:pni:1234',
          category: 'pni',
          target: { type: 'bgp', stubId: 'NOCOORD:pni:1234', site: 'NOCOORD', category: 'pni' },
        }),
        lines,
        [],
        sites,
      ),
    ).toBeNull()
  })
})
