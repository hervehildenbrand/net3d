import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  computeSeriesStats,
  type BgpExternalHistoryResponse,
  type BgpExternalStub,
  type BgpLinkInfo,
  type TrafficPoint,
} from '@net3d/shared'
import { appendLiveBgpSample } from '../hooks/useBgpExternalHistory'
import { BgpExternalPanel, type BgpExternalPanelProps } from './BgpExternalPanel'

const G = 1_000_000_000

afterEach(() => vi.unstubAllGlobals())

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
    sessionsUp: 2,
    sessionsTotal: 2,
    stale: false,
    scrubActive: false,
    live: null,
    links: [],
    exchanges: [],
    sessions: [],
    ...overrides,
  }
}

function makeHealth(rxPps: number) {
  return {
    rxPps,
    txPps: Math.round(rxPps / 4),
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

const SAMPLE_STUBS: BgpExternalStub[] = [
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
        health: makeHealth(10_000_000),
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
        health: makeHealth(5_000_000),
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
        interface: 'xe-0/1/7',
        rxBps: 42 * G,
        txBps: 42 * G,
        capacityBps: 100 * G,
      }),
    ],
  }),
]

function makeSampleHistory(overrides: Partial<BgpExternalHistoryResponse> = {}): BgpExternalHistoryResponse {
  const totalPts: TrafficPoint[] = [
    [1700000000, 80 * G, 12 * G],
    [1700000060, 90 * G, 15 * G],
  ]
  const transitPts: TrafficPoint[] = [
    [1700000000, 55 * G, 8 * G],
    [1700000060, 60 * G, 10 * G],
  ]
  const ixpPts: TrafficPoint[] = [
    [1700000000, 25 * G, 4 * G],
    [1700000060, 30 * G, 5 * G],
  ]
  const bucket = (pts: TrafficPoint[]) => ({
    points: pts,
    rxStats: computeSeriesStats(pts.map((p) => p[1])),
    txStats: computeSeriesStats(pts.map((p) => p[2])),
  })
  return {
    available: true,
    range: '1h',
    stepSec: 60,
    source: 'netstatex',
    matchedLinks: 3,
    totalLinks: 4,
    total: bucket(totalPts),
    byCategory: {
      transit: bucket(transitPts),
      ixp: bucket(ixpPts),
      pni: bucket([]),
      scrub: bucket([]),
    },
    stubs: [
      {
        stubId: 'ams:transit:1299',
        site: 'ams',
        label: 'Arelion · AS1299',
        category: 'transit',
        asn: 1299,
        ...bucket(transitPts),
      },
      {
        stubId: 'fra2:ixp:DE-CIX',
        site: 'fra2',
        label: 'DE-CIX',
        category: 'ixp',
        asn: null,
        ...bucket(ixpPts),
      },
    ],
    ...overrides,
  }
}

function renderPanel(props: Partial<BgpExternalPanelProps> = {}): string {
  const full: BgpExternalPanelProps = {
    stubs: SAMPLE_STUBS,
    liveSamples: [],
    historyAvailable: true,
    open: true,
    onToggleOpen: () => {},
    onHoverStubs: () => {},
    onSelectStub: () => {},
    historyOverride: { data: makeSampleHistory() },
    ...props,
  }
  return renderToStaticMarkup(createElement(BgpExternalPanel, full))
}

describe('components/BgpExternalPanel', () => {
  test('test_BgpExternalPanel_collapsed_rendersCompactLiveCounterPillAndScrubBadge', () => {
    const html = renderPanel({ open: false })
    expect(html).toContain('EXT')
    expect(html).toContain('90')
    expect(html).toContain('SCRUB')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('UPSTREAMS BY INBOUND')
    expect(html).not.toContain('<svg')
  })

  test('test_BgpExternalPanel_expanded_rendersGlobalCounterPpsAndCategoryChips', () => {
    const html = renderPanel({ open: true })
    expect(html).toContain('EXTERNAL TRAFFIC')
    expect(html).toContain('INBOUND (RX)')
    expect(html).toContain('OUTBOUND (TX)')
    expect(html).toContain('90 Gbps')
    expect(html).toContain('15 Gbps')
    expect(html).toContain('15.0 Mpps')
    expect(html).toContain('750 B')
    expect(html).toContain('>All<')
    expect(html).toContain('Transit')
    expect(html).toContain('>IX')
    // 0 PNI stubs in SAMPLE_STUBS → PNI chip omitted
    expect(html).not.toContain('>PNI')
  })

  test('test_BgpExternalPanel_activeScrub_rendersScrubAlertBanner', () => {
    const html = renderPanel({ open: true })
    expect(html).toContain('SCRUB ACTIVE')
    expect(html).toContain('SCRUB-NET')
    expect(html).toContain('42G')
    expect(html).not.toContain('42.0G')
  })

  test('test_BgpExternalPanel_historyAvailable_rendersStackedSvgAndCoverageNote', () => {
    const html = renderPanel({
      open: true,
      historyAvailable: true,
      historyOverride: { data: makeSampleHistory({ matchedLinks: 3, totalLinks: 4 }) },
    })
    for (const label of ['Live', '1h', '6h', '24h', '7d', '30d']) {
      expect(html).toContain(`>${label}<`)
    }
    expect(html).toContain('By Upstream')
    expect(html).toContain('Transit / IX')
    expect(html).toContain('In / Out')
    expect(html).toContain('<svg')
    expect(html).toContain('<path')
    expect(html).toContain('3/4 ports')
  })

  test('test_BgpExternalPanel_noPrometheus_defaultsToLiveAndOmitsPromRanges', () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    let samples = appendLiveBgpSample([], SAMPLE_STUBS, '2026-12-12T10:00:00Z')
    samples = appendLiveBgpSample(samples, SAMPLE_STUBS, '2026-12-12T10:00:10Z')
    samples = appendLiveBgpSample(samples, SAMPLE_STUBS, '2026-12-12T10:00:20Z')

    const html = renderPanel({
      open: true,
      historyAvailable: false,
      liveSamples: samples,
      historyOverride: undefined,
    })

    expect(html).toContain('>Live<')
    expect(html).not.toContain('>24h<')
    expect(html).not.toContain('>30d<')
    expect(html).toContain('<svg')
    expect(html).toContain('<path')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test('test_BgpExternalPanel_providerGrouping_rendersProviderRowAndPoPCount', () => {
    const multiPopStubs: BgpExternalStub[] = [
      ...SAMPLE_STUBS,
      makeStub({
        id: 'fra2:transit:1299',
        site: 'fra2',
        category: 'transit',
        label: 'Arelion · AS1299',
        asn: 1299,
        links: [
          makeLink({
            router: 'fra2-edge-1',
            interface: 'et-0/0/1',
            rxBps: 25 * G,
            txBps: 4 * G,
          }),
        ],
      }),
    ]
    const html = renderPanel({
      open: true,
      stubs: multiPopStubs,
      initialGroupBy: 'provider',
    })
    expect(html).toContain('Arelion · AS1299')
    expect(html).toContain('2 PoPs')
    expect(html).toContain('>PoP<')
    expect(html).toContain('>Provider<')
  })

  test('test_BgpExternalPanel_inOutMode_rendersRxAndTxLinesAndStats', () => {
    const html = renderPanel({
      open: true,
      initialChartMode: 'inout',
    })
    expect(html).toContain('<svg')
    expect(html).toContain('<path')
    expect(html).toContain('↓ In')
    expect(html).toContain('↑ Out')
    expect(html).toContain('90 Gbps')
    expect(html).toContain('15 Gbps')
  })

  test('test_BgpExternalPanel_chart_rendersReadoutSlotAfterSvgToPreventHoverShift', () => {
    const html = renderPanel({ open: true })
    const svgEnd = html.indexOf('</svg>')
    const hintIdx = html.indexOf('Hover graph for breakdown')
    expect(svgEnd).toBeGreaterThan(0)
    expect(hintIdx).toBeGreaterThan(svgEnd)
  })

  test('test_BgpExternalPanel_moreThan5Upstreams_colorsOtherRowsSlateAndZeroShareBarZeroWidth', () => {
    const rates = [60, 50, 40, 30, 20, 10, 0]
    const stubs: BgpExternalStub[] = rates.map((r, i) =>
      makeStub({
        id: `ams:transit:${1000 + i}`,
        site: 'ams',
        category: 'transit',
        label: `Prov${i} · AS${1000 + i}`,
        asn: 1000 + i,
        links: [
          makeLink({
            router: `ams-edge-${i + 1}`,
            interface: 'et-0/0/1',
            rxBps: r * G,
            txBps: 1 * G,
          }),
        ],
      }),
    )
    const history = makeSampleHistory({
      matchedLinks: 7,
      totalLinks: 7,
      stubs: rates.map((r, i) => ({
        stubId: `ams:transit:${1000 + i}`,
        site: 'ams',
        label: `Prov${i} · AS${1000 + i}`,
        category: 'transit' as const,
        asn: 1000 + i,
        points: [
          [1700000000, r * G, 1 * G],
          [1700000060, r * G, 1 * G],
        ],
        rxStats: computeSeriesStats([r * G, r * G]),
        txStats: computeSeriesStats([1 * G, 1 * G]),
      })),
    })

    const html = renderPanel({
      open: true,
      stubs,
      historyOverride: { data: history },
    })

    // Rank 6 (Prov5) is in Other → must use slate #94a3b8, not transit purple #7c3aed
    const prov5Idx = html.indexOf('Prov5 · AS1005')
    expect(prov5Idx).toBeGreaterThan(0)
    const beforeProv5 = html.slice(Math.max(0, prov5Idx - 220), prov5Idx)
    expect(beforeProv5).toContain('#94a3b8')
    expect(beforeProv5).not.toContain('#7c3aed')

    // Rank 7 (Prov6) has 0 bps (0% share) → bar width must be 0%, not 2%
    const prov6Idx = html.indexOf('Prov6 · AS1006')
    expect(prov6Idx).toBeGreaterThan(0)
    const afterProv6 = html.slice(prov6Idx, prov6Idx + 700)
    expect(afterProv6).toContain('width:0%')
  })
})
