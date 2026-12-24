import { describe, expect, test } from 'vitest'
import type { BgpExternalStub, BgpLinkInfo } from '../src/bgp'
import { avgPacketBytes } from '../src/linkhealth'
import {
  EXTERNAL_TRAFFIC_CATEGORIES,
  bgpProviderKey,
  bgpProviderLabel,
  rankBgpUpstreams,
  summarizeBgpExternalTraffic,
} from '../src/bgpexternal'

const G = 1_000_000_000

function makeLink(overrides: Partial<BgpLinkInfo> & Pick<BgpLinkInfo, 'router' | 'interface'>): BgpLinkInfo {
  return {
    description: null,
    operState: 'UP',
    adminState: 'UP',
    capacityBps: 100 * G,
    rxBps: null,
    txBps: null,
    stale: false,
    health: null,
    ...overrides,
  }
}

function makeStub(overrides: Partial<BgpExternalStub> & Pick<BgpExternalStub, 'id' | 'site' | 'category' | 'label'>): BgpExternalStub {
  return {
    asn: null,
    asns: [],
    routers: [],
    interfaces: [],
    ipv4: null,
    ipv6: null,
    sessionsUp: 1,
    sessionsTotal: 1,
    stale: false,
    scrubActive: false,
    live: null,
    links: [],
    exchanges: [],
    sessions: [],
    ...overrides,
  }
}

function makeHealth(rxPps: number | null, txPps: number | null = null) {
  return {
    rxPps,
    txPps,
    avgRxPktBytes: null,
    avgTxPktBytes: null,
    rxErrors: null,
    txErrors: null,
    rxDiscards: null,
    txDiscards: null,
    rxErrorsRate: null,
    txErrorsRate: null,
    rxDiscardsRate: null,
    txDiscardsRate: null,
    carrierTransitions: null,
    mtu: null,
    optic: null,
  }
}

describe('shared/bgpexternal', () => {
  test('test_summarizeBgpExternalTraffic_aggregatesTransitIxpPni_andIsolatesScrub', () => {
    expect(EXTERNAL_TRAFFIC_CATEGORIES).toEqual(['transit', 'ixp', 'pni'])

    const stubs: BgpExternalStub[] = [
      makeStub({
        id: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        links: [
          makeLink({
            router: 'ams-edge-1',
            interface: 'et-0/0/1',
            rxBps: 60 * G,
            txBps: 10 * G,
            capacityBps: 100 * G,
            health: makeHealth(10_000_000, 2_000_000),
          }),
        ],
      }),
      makeStub({
        id: 'fra2:ixp:DE-CIX',
        site: 'fra2',
        category: 'ixp',
        label: 'DE-CIX',
        links: [
          makeLink({
            router: 'fra2-edge-1',
            interface: 'et-0/0/2',
            rxBps: 30 * G,
            txBps: 5 * G,
            capacityBps: 100 * G,
            health: makeHealth(5_000_000, 1_000_000),
          }),
        ],
      }),
      makeStub({
        id: 'par:pni:13335',
        site: 'par',
        category: 'pni',
        label: 'Cloudflare · AS13335',
        asn: 13335,
        links: [
          makeLink({
            router: 'par-edge-1',
            interface: 'xe-0/0/3',
            rxBps: 10 * G,
            txBps: 2 * G,
            capacityBps: 10 * G,
          }),
        ],
      }),
      makeStub({
        id: 'tls:scrub:64400',
        site: 'tls',
        category: 'scrub',
        label: 'SCRUB-NET',
        asn: 64400,
        scrubActive: true,
        links: [
          makeLink({
            router: 'tls-edge-1',
            interface: 'et-0/0/4',
            rxBps: 40 * G,
            txBps: 40 * G,
            capacityBps: 100 * G,
          }),
        ],
      }),
    ]

    const summary = summarizeBgpExternalTraffic(stubs)

    expect(summary.total.rxBps).toBe(100 * G)
    expect(summary.total.txBps).toBe(17 * G)
    expect(summary.total.capacityBps).toBe(210 * G)
    expect(summary.total.rxPps).toBe(15_000_000)
    expect(summary.total.txPps).toBe(3_000_000)
    // Only Transit (60G, 10M pps) + IXP (30G, 5M pps) report PPS → 90G / (8 * 15M) = 750 B
    expect(summary.total.avgRxPktBytes).toBe(avgPacketBytes(90 * G, 15_000_000))
    expect(summary.total.utilPct).toBeCloseTo((100 / 210) * 100, 5)
    expect(summary.total.linksTotal).toBe(3)
    expect(summary.total.linksWithRate).toBe(3)
    expect(summary.total.staleLinks).toBe(0)
    expect(summary.total.allStale).toBe(false)

    expect(summary.byCategory.transit.rxBps).toBe(60 * G)
    expect(summary.byCategory.ixp.rxBps).toBe(30 * G)
    expect(summary.byCategory.pni.rxBps).toBe(10 * G)
    expect(summary.categoryStubCounts).toEqual({ transit: 1, ixp: 1, pni: 1 })

    expect(summary.scrub.activeCount).toBe(1)
    expect(summary.scrub.rxBps).toBe(40 * G)
    expect(summary.scrub.txBps).toBe(40 * G)
    expect(summary.scrub.activeStubs).toEqual([
      { id: 'tls:scrub:64400', site: 'tls', label: 'SCRUB-NET', peakBps: 40 * G },
    ])
  })

  test('test_summarizeBgpExternalTraffic_duplicatePhysicalInterface_countsPortOnce', () => {
    const stubs: BgpExternalStub[] = [
      makeStub({
        id: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        links: [
          makeLink({
            router: 'ams-edge-1',
            interface: 'et-0/0/1',
            rxBps: 45 * G,
            txBps: 5 * G,
            capacityBps: 100 * G,
          }),
        ],
      }),
      makeStub({
        id: 'ams:pni:13335',
        site: 'ams',
        category: 'pni',
        label: 'Cloudflare · AS13335',
        asn: 13335,
        links: [
          makeLink({
            router: 'AMS-EDGE-1',
            interface: 'ET-0/0/1',
            rxBps: 45 * G,
            txBps: 5 * G,
            capacityBps: 100 * G,
          }),
        ],
      }),
    ]

    const summary = summarizeBgpExternalTraffic(stubs)

    expect(summary.total.rxBps).toBe(45 * G)
    expect(summary.total.txBps).toBe(5 * G)
    expect(summary.total.capacityBps).toBe(100 * G)
    expect(summary.total.linksTotal).toBe(1)
    expect(summary.total.linksWithRate).toBe(1)
  })

  test('test_summarizeBgpExternalTraffic_staleLinks_retainedWithStaleFlags', () => {
    const staleStub = makeStub({
      id: 'ams:transit:1299',
      site: 'ams',
      category: 'transit',
      label: 'Arelion · AS1299',
      asn: 1299,
      stale: true,
      links: [
        makeLink({
          router: 'ams-edge-1',
          interface: 'et-0/0/1',
          rxBps: 50 * G,
          txBps: 4 * G,
          stale: true,
        }),
      ],
    })
    const freshStub = makeStub({
      id: 'fra2:transit:3356',
      site: 'fra2',
      category: 'transit',
      label: 'Lumen · AS3356',
      asn: 3356,
      links: [
        makeLink({
          router: 'fra2-edge-1',
          interface: 'et-0/0/2',
          rxBps: 20 * G,
          txBps: 3 * G,
          stale: false,
        }),
      ],
    })

    const mixed = summarizeBgpExternalTraffic([staleStub, freshStub])
    expect(mixed.total.rxBps).toBe(70 * G)
    expect(mixed.total.staleLinks).toBe(1)
    expect(mixed.total.allStale).toBe(false)

    const allStale = summarizeBgpExternalTraffic([staleStub])
    expect(allStale.total.rxBps).toBe(50 * G)
    expect(allStale.total.staleLinks).toBe(1)
    expect(allStale.total.allStale).toBe(true)
  })

  test('test_summarizeBgpExternalTraffic_stubWithoutLinks_fallsBackToStubLive', () => {
    const stubs: BgpExternalStub[] = [
      makeStub({
        id: 'mad:ixp:ESPANIX',
        site: 'mad',
        category: 'ixp',
        label: 'ESPANIX',
        links: [],
        live: { rxBps: 5 * G, txBps: 1 * G, capacityBps: 10 * G, stale: false },
      }),
    ]

    const summary = summarizeBgpExternalTraffic(stubs)

    expect(summary.total.rxBps).toBe(5 * G)
    expect(summary.total.txBps).toBe(1 * G)
    expect(summary.total.capacityBps).toBe(10 * G)
    expect(summary.total.linksTotal).toBe(1)
    expect(summary.total.linksWithRate).toBe(1)
    expect(summary.total.utilPct).toBeCloseTo(50, 5)
  })

  test('test_rankBgpUpstreams_popMode_sortsByInboundDescAndComputesSharePct', () => {
    const stubs: BgpExternalStub[] = [
      makeStub({
        id: 'fra2:ixp:DE-CIX',
        site: 'fra2',
        category: 'ixp',
        label: 'DE-CIX',
        links: [makeLink({ router: 'fra2-edge-1', interface: 'et-0/0/1', rxBps: 20 * G, txBps: 2 * G })],
      }),
      makeStub({
        id: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        links: [makeLink({ router: 'ams-edge-1', interface: 'et-0/0/1', rxBps: 80 * G, txBps: 8 * G })],
      }),
      makeStub({
        id: 'lon:transit:2914',
        site: 'lon',
        category: 'transit',
        label: 'NTT · AS2914',
        asn: 2914,
        sessionsUp: 0,
        sessionsTotal: 2,
        links: [makeLink({ router: 'lon-edge-1', interface: 'et-0/0/1', rxBps: null, txBps: null })],
      }),
      makeStub({
        id: 'tls:scrub:64400',
        site: 'tls',
        category: 'scrub',
        label: 'SCRUB-NET',
        asn: 64400,
        scrubActive: true,
        links: [makeLink({ router: 'tls-edge-1', interface: 'et-0/0/9', rxBps: 90 * G, txBps: 90 * G })],
      }),
    ]

    const rows = rankBgpUpstreams(stubs, { groupBy: 'pop' })

    expect(rows.map((r) => r.primaryStubId)).toEqual([
      'ams:transit:1299',
      'fra2:ixp:DE-CIX',
      'lon:transit:2914',
    ])
    expect(rows[0]!.sharePct).toBeCloseTo(80, 5)
    expect(rows[1]!.sharePct).toBeCloseTo(20, 5)
    expect(rows[2]!.sharePct).toBeNull()
    expect(rows[2]!.isDown).toBe(true)
    expect(rows.find((r) => r.primaryStubId === 'tls:scrub:64400')).toBeUndefined()
  })

  test('test_rankBgpUpstreams_providerMode_groupsMultiPopTransitAndDeduplicatesPorts', () => {
    const stubs: BgpExternalStub[] = [
      makeStub({
        id: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        links: [
          makeLink({ router: 'ams-edge-1', interface: 'et-0/0/1', rxBps: 40 * G, txBps: 4 * G }),
          makeLink({ router: 'shared-rt-1', interface: 'et-0/0/9', rxBps: 10 * G, txBps: 1 * G }),
        ],
      }),
      makeStub({
        id: 'fra2:transit:1299',
        site: 'fra2',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        links: [
          makeLink({ router: 'fra2-edge-1', interface: 'et-0/0/1', rxBps: 30 * G, txBps: 3 * G }),
          // Duplicate port also present on ams stub must be counted once in provider total (40+30+10=80G, not 90G)
          makeLink({ router: 'SHARED-RT-1', interface: 'ET-0/0/9', rxBps: 10 * G, txBps: 1 * G }),
        ],
      }),
      makeStub({
        id: 'fra2:ixp:DE-CIX',
        site: 'fra2',
        category: 'ixp',
        label: 'DE-CIX',
        links: [
          makeLink({ router: 'fra2-edge-1', interface: 'et-0/0/2', rxBps: 20 * G, txBps: 4 * G }),
        ],
      }),
    ]

    expect(bgpProviderKey(stubs[0]!)).toBe('transit:as1299')
    expect(bgpProviderLabel(stubs[0]!)).toBe('Arelion · AS1299')
    expect(bgpProviderKey(stubs[2]!)).toBe('ixp:de-cix')

    const rows = rankBgpUpstreams(stubs, { groupBy: 'provider' })

    expect(rows).toHaveLength(2)
    expect(rows[0]!.label).toBe('Arelion · AS1299')
    expect(rows[0]!.rxBps).toBe(80 * G)
    expect(rows[0]!.sharePct).toBeCloseTo(80, 5)
    expect(rows[0]!.sites).toEqual(['ams', 'fra2'])
    expect(rows[0]!.primaryStubId).toBe('ams:transit:1299')
    expect(rows[0]!.stubIds).toEqual(['ams:transit:1299', 'fra2:transit:1299'])
    expect(rows[0]!.subRows).toHaveLength(2)
    expect(rows[0]!.subRows![0]!.primaryStubId).toBe('ams:transit:1299')
    expect(rows[0]!.subRows![1]!.primaryStubId).toBe('fra2:transit:1299')
    expect(rows[1]!.subRows).toBeUndefined()
  })

  test('test_rankBgpUpstreams_categoryFilter_scopesRowsAndRecomputesSharePct', () => {
    const stubs: BgpExternalStub[] = [
      makeStub({
        id: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        links: [makeLink({ router: 'ams-edge-1', interface: 'et-0/0/1', rxBps: 90 * G, txBps: 5 * G })],
      }),
      makeStub({
        id: 'fra2:ixp:DE-CIX',
        site: 'fra2',
        category: 'ixp',
        label: 'DE-CIX',
        links: [makeLink({ router: 'fra2-edge-1', interface: 'et-0/0/1', rxBps: 30 * G, txBps: 2 * G })],
      }),
      makeStub({
        id: 'ams:ixp:AMS-IX',
        site: 'ams',
        category: 'ixp',
        label: 'AMS-IX',
        links: [makeLink({ router: 'ams-edge-1', interface: 'et-0/0/2', rxBps: 10 * G, txBps: 1 * G })],
      }),
    ]

    const rows = rankBgpUpstreams(stubs, { filter: 'ixp', groupBy: 'pop' })

    expect(rows.map((r) => r.primaryStubId)).toEqual(['fra2:ixp:DE-CIX', 'ams:ixp:AMS-IX'])
    expect(rows[0]!.sharePct).toBeCloseTo(75, 5)
    expect(rows[1]!.sharePct).toBeCloseTo(25, 5)
  })

  test('test_summarizeBgpExternalTraffic_portsWithAndWithoutPps_computesAvgPktBytesFromPpsPortsOnly', () => {
    const stubs: BgpExternalStub[] = [
      makeStub({
        id: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        links: [
          makeLink({
            router: 'ams-edge-1',
            interface: 'et-0/0/1',
            rxBps: 1 * G,
            txBps: 0.1 * G,
            health: makeHealth(1_000_000, 100_000), // 125 B SYN flood
          }),
        ],
      }),
      makeStub({
        id: 'fra2:transit:3356',
        site: 'fra2',
        category: 'transit',
        label: 'Lumen · AS3356',
        asn: 3356,
        links: [
          // Port with bps but no PPS
          makeLink({
            router: 'fra2-acx-1',
            interface: 'et-0/0/2',
            rxBps: 40 * G,
            txBps: 5 * G,
            health: null,
          }),
        ],
      }),
    ]

    const summary = summarizeBgpExternalTraffic(stubs)
    expect(summary.total.rxBps).toBe(41 * G)
    expect(summary.total.rxPps).toBe(1_000_000)
    // Must compute 1G / (8 * 1M) = 125 B, NOT 41G / (8 * 1M) = 5125 B
    expect(summary.total.avgRxPktBytes).toBe(125)
  })
})
