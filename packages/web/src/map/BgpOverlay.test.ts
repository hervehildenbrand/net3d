import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { BgpExternalStub } from '@net3d/shared'
import type { Site } from '../hooks/useSites'

const { Marker, Polyline, Pane, divIconMock } = vi.hoisted(() => ({
  Marker: vi.fn((_: Record<string, unknown>) => null),
  Polyline: vi.fn((_: Record<string, unknown>) => null),
  Pane: vi.fn(({ children }: { name: string; children?: React.ReactNode }) => children ?? null),
  divIconMock: vi.fn((opts: Record<string, unknown>) => opts),
}))

vi.mock('./leafletReact', () => ({
  Marker,
  Polyline,
  Pane,
  Tooltip: ({ children }: { children?: React.ReactNode }) => children ?? null,
  useMap: () => ({
    latLngToContainerPoint: ([lat, lng]: [number, number]) => ({ x: lng * 20, y: (60 - lat) * 20 }),
    containerPointToLatLng: ([x, y]: [number, number]) => ({ lat: 60 - y / 20, lng: x / 20 }),
  }),
  useMapEvents: () => null,
}))
vi.mock('leaflet', () => ({ divIcon: divIconMock }))

import { BgpOverlay, quantizeBgpUtilPct } from './BgpOverlay'

const SITES = [
  { id: '1', name: 'tls', latitude: 48.73, longitude: 2.08, role: 'pop', region: 'FR' },
] as Site[]

const STUBS: BgpExternalStub[] = [
  {
    id: 'tls:transit:3356',
    site: 'tls',
    category: 'transit',
    label: 'Lumen <script> · AS3356',
    asn: 3356,
    asns: [3356],
    routers: ['tls-edge-1'],
    interfaces: ['tls-edge-1:et-0/0/1'],
    ipv4: { received: 250_000, installed: 250_000, sent: 120 },
    ipv6: null,
    sessionsUp: 1,
    sessionsTotal: 1,
    stale: false,
    scrubActive: false,
    live: { rxBps: 222_000_000, txBps: 45_000_000, capacityBps: 100_000_000_000, stale: false },
    links: [
      {
        router: 'tls-edge-1',
        interface: 'et-0/0/1',
        description: 'EXT:ISP:LUMEN:100G',
        operState: 'UP',
        adminState: 'UP',
        capacityBps: 100_000_000_000,
        rxBps: 222_000_000,
        txBps: 45_000_000,
        stale: false,
      },
    ],
    exchanges: [],
    sessions: [],
  },
  {
    id: 'tls:scrub:64400',
    site: 'tls',
    category: 'scrub',
    label: 'SCRUB-NET',
    asn: 64400,
    asns: [64400],
    routers: ['tls-edge-1'],
    interfaces: ['tls-edge-1:xe-0/1/7'],
    ipv4: { received: 10, installed: 10, sent: 10 },
    ipv6: null,
    sessionsUp: 1,
    sessionsTotal: 1,
    stale: false,
    scrubActive: true,
    live: { rxBps: 5_000_000_000, txBps: 100_000_000, capacityBps: 100_000_000_000, stale: false },
    links: [
      {
        router: 'tls-edge-1',
        interface: 'xe-0/1/7',
        description: 'EXT:ISP:SCRUB-NET',
        operState: 'UP',
        adminState: 'UP',
        capacityBps: 10_000_000_000,
        rxBps: 5_000_000_000,
        txBps: 100_000_000,
        stale: false,
      },
    ],
    exchanges: [],
    sessions: [],
  },
]

describe('BgpOverlay', () => {
  beforeEach(() => {
    Marker.mockClear()
    Polyline.mockClear()
    Pane.mockClear()
    divIconMock.mockClear()
  })

  test('test_BgpOverlay_hidden_renders_nothing', () => {
    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: false,
        stubs: STUBS,
        sites: SITES,
        edges: [],
        selectedStubId: null,
        onSelectStub: vi.fn(),
      }),
    )
    expect(Polyline).not.toHaveBeenCalled()
    expect(Marker).not.toHaveBeenCalled()
  })

  test('test_BgpOverlay_visible_draws_spokes_pills_pulsing_scrub_and_escapes_html', () => {
    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: true,
        stubs: STUBS,
        sites: SITES,
        edges: [],
        selectedStubId: null,
        onSelectStub: vi.fn(),
      }),
    )

    // 1 transit line + 1 active scrub orange halo + 1 active scrub main line
    expect(Polyline).toHaveBeenCalledTimes(3)
    expect(Marker).toHaveBeenCalledTimes(2)

    const paneNames = Pane.mock.calls.map(([p]) => p.name)
    expect(paneNames).toEqual(['bgp-lines', 'bgp-pills', 'bgp-alert'])

    const polyClasses = Polyline.mock.calls.map(([p]) => p.className)
    expect(polyClasses).toContain('bgp-scrub-pulse-line')
    expect(polyClasses).toContain('link-error-pulse-halo')
    const scrubLine = Polyline.mock.calls.find(([p]) => p.className === 'bgp-scrub-pulse-line')![0]
    expect((scrubLine.pathOptions as { color: string }).color).toBe('#ea580c')

    const htmlIcons = divIconMock.mock.calls.map(([opts]) => String(opts.html))
    expect(htmlIcons.some((h) => h.includes('bgp-scrub-pulse-pill'))).toBe(true)
    expect(htmlIcons.some((h) => h.includes('↓222M ↑45M · 100G'))).toBe(true)
    expect(htmlIcons.some((h) => h.includes('et-0/0/1'))).toBe(true)
    expect(htmlIcons.some((h) => h.includes('&lt;script&gt;'))).toBe(true)
    expect(htmlIcons.some((h) => h.includes('<script>'))).toBe(false)
    // Opacity must live on the Leaflet Marker prop, not baked into divIcon HTML (otherwise hover re-creates DOM)
    expect(htmlIcons.every((h) => !h.includes('opacity:'))).toBe(true)
    expect(Marker.mock.calls.every(([p]) => typeof p.opacity === 'number')).toBe(true)
  })

  test('test_BgpOverlay_pills_renderTextLabelsWithoutImages', () => {
    const unknown: BgpExternalStub = { ...STUBS[0]!, id: 'tls:transit:64500', asn: 64500, asns: [64500], label: 'AS64500' }
    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: true,
        stubs: [...STUBS, unknown],
        sites: SITES,
        edges: [],
        selectedStubId: null,
        onSelectStub: vi.fn(),
      }),
    )
    const pills = divIconMock.mock.calls.map(([opts]) => String(opts.html))
    expect(pills).toHaveLength(3)
    expect(pills.some((h) => h.includes('AS3356'))).toBe(true)
    expect(pills.some((h) => h.includes('<img'))).toBe(false)
  })

  test('test_BgpOverlay_flags_link_health_warning_on_pill_and_tooltip', () => {
    const degradedStub: BgpExternalStub = {
      ...STUBS[0]!,
      links: [
        {
          ...STUBS[0]!.links[0]!,
          health: {
            rxPps: 50_000,
            txPps: 100_000,
            avgRxPktBytes: 555,
            avgTxPktBytes: 56,
            rxErrors: 0,
            txErrors: 0,
            rxDiscards: 0,
            txDiscards: 0,
            rxErrorsRate: 0,
            txErrorsRate: 0,
            rxDiscardsRate: 0,
            txDiscardsRate: 0,
            carrierTransitions: 1,
            mtu: 1514,
            optic: {
              pmd: '100GBASE-LR4',
              vendorPart: null,
              lanes: 4,
              rxMinDbm: -12.99,
              rxMaxDbm: -12.18,
              txMinDbm: 0.2,
              txMaxDbm: 0.7,
              rxLos: false,
              txFault: false,
              severity: 'warn',
            },
          },
        },
      ],
    }

    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: true,
        stubs: [degradedStub],
        sites: SITES,
        edges: [],
        selectedStubId: null,
        onSelectStub: vi.fn(),
      }),
    )

    const pillHtml = String(divIconMock.mock.calls[0]?.[0]?.html ?? '')
    expect(pillHtml).toContain('⚠')
  })

  test('test_BgpOverlay_activeErrorRate_rendersPulsingOrangeHaloSpokeAndInlineErrBadge', () => {
    const errStub: BgpExternalStub = {
      ...STUBS[0]!,
      links: [
        {
          ...STUBS[0]!.links[0]!,
          health: {
            rxPps: 50_000,
            txPps: 100_000,
            avgRxPktBytes: 555,
            avgTxPktBytes: 56,
            rxErrors: 500,
            txErrors: 0,
            rxDiscards: 0,
            txDiscards: 0,
            rxErrorsRate: 5.0,
            txErrorsRate: 0,
            rxDiscardsRate: 0,
            txDiscardsRate: 0,
            carrierTransitions: 1,
            mtu: 1514,
            optic: null,
          },
        },
      ],
    }

    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: true,
        stubs: [errStub],
        sites: SITES,
        edges: [],
        selectedStubId: null,
        onSelectStub: vi.fn(),
      }),
    )

    const polyClasses = Polyline.mock.calls.map(([p]) => p.className)
    expect(polyClasses).toContain('link-error-pulse-halo')
    expect(polyClasses).toContain('link-error-pulse-line')
    const errHalo = Polyline.mock.calls.find(([p]) => p.className === 'link-error-pulse-halo')![0]
    expect((errHalo.pathOptions as { color: string }).color).toBe('#f97316')

    const pillHtml = String(divIconMock.mock.calls[0]?.[0]?.html ?? '')
    expect(pillHtml).toContain('link-error-pulse-pill')
    expect(pillHtml).toContain('5.0 err/s')
  })

  test('test_BgpOverlay_bfdDownAndCritOptic_rendersOrangePulseAndBadges', () => {
    const critStub: BgpExternalStub = {
      ...STUBS[0]!,
      links: [
        {
          ...STUBS[0]!.links[0]!,
          health: {
            rxPps: 50_000,
            txPps: 100_000,
            avgRxPktBytes: 555,
            avgTxPktBytes: 56,
            rxErrors: 0,
            txErrors: 0,
            rxDiscards: 0,
            txDiscards: 0,
            rxErrorsRate: 0,
            txErrorsRate: 0,
            rxDiscardsRate: 0,
            txDiscardsRate: 0,
            carrierTransitions: 0,
            mtu: 1514,
            optic: {
              pmd: '100GBASE-LR4',
              vendorPart: null,
              lanes: 4,
              rxMinDbm: -14.2,
              rxMaxDbm: -13.9,
              txMinDbm: -1.0,
              txMaxDbm: -0.9,
              rxLos: false,
              txFault: false,
              alarms: ['rx-low-alarm'],
              severity: 'crit',
            },
            bfd: { state: 'DOWN', localDiag: null, failureTransitions: 2, lastFailureTime: null, protocols: ['BGP'], stale: false },
          },
        },
      ],
    }

    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: true,
        stubs: [critStub],
        sites: SITES,
        edges: [],
        selectedStubId: null,
        onSelectStub: vi.fn(),
      }),
    )

    const polyClasses = Polyline.mock.calls.map(([p]) => p.className)
    expect(polyClasses).toContain('link-error-pulse-halo')
    expect(polyClasses).toContain('link-error-pulse-line')
    const pillHtml = String(divIconMock.mock.calls[0]?.[0]?.html ?? '')
    expect(pillHtml).toContain('link-error-pulse-pill')
    expect(pillHtml).toContain('BFD DOWN')
    expect(pillHtml).toContain('RX LOW')
  })

  test('test_BgpOverlay_downStub_rendersBlinkingRedHaloLineAndDownPill', () => {
    const downStub: BgpExternalStub = {
      id: 'tls:transit:3356',
      site: 'tls',
      category: 'transit',
      label: 'Lumen · AS3356',
      asn: 3356,
      asns: [3356],
      routers: ['tls-edge-1'],
      interfaces: ['tls-edge-1:et-0/0/1'],
      ipv4: null,
      ipv6: null,
      sessionsUp: 0,
      sessionsTotal: 2,
      stale: false,
      scrubActive: false,
      live: { rxBps: 0, txBps: 0, capacityBps: 100e9, stale: false },
      links: [
        {
          router: 'tls-edge-1',
          interface: 'et-0/0/1',
          description: 'EXT:ISP:LUMEN',
          operState: 'DOWN',
          adminState: 'UP',
          capacityBps: 100e9,
          rxBps: 0,
          txBps: 0,
          stale: false,
        },
      ],
      exchanges: [],
      sessions: [],
    }

    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: true,
        stubs: [downStub],
        sites: SITES,
        edges: [],
        selectedStubId: null,
        onSelectStub: vi.fn(),
      }),
    )

    const polyClasses = Polyline.mock.calls.map(([p]) => p.className)
    expect(polyClasses).toContain('link-down-blink-halo')
    expect(polyClasses).toContain('link-down-blink-line')

    const pillHtml = String(divIconMock.mock.calls[0]?.[0]?.html ?? '')
    expect(pillHtml).toContain('link-down-blink-pill')
    expect(pillHtml).toContain('DOWN')
    const tooltipHtml = renderToStaticMarkup(Marker.mock.calls[0]![0].children as React.ReactElement)
    expect(tooltipHtml).toContain('color:#b91c1c')
  })

  test('test_BgpOverlay_adminDownStub_doesNotBlinkRed', () => {
    const adminDownStub: BgpExternalStub = {
      id: 'tls:transit:3356',
      site: 'tls',
      category: 'transit',
      label: 'Lumen · AS3356',
      asn: 3356,
      asns: [3356],
      routers: ['tls-edge-1'],
      interfaces: ['tls-edge-1:et-0/0/1'],
      ipv4: null,
      ipv6: null,
      sessionsUp: 0,
      sessionsTotal: 2,
      stale: false,
      scrubActive: false,
      live: null,
      links: [
        {
          router: 'tls-edge-1',
          interface: 'et-0/0/1',
          description: 'EXT:ISP:LUMEN',
          operState: 'DOWN',
          adminState: 'DOWN',
          capacityBps: 100e9,
          rxBps: 0,
          txBps: 0,
          stale: false,
        },
      ],
      exchanges: [],
      sessions: [],
    }

    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: true,
        stubs: [adminDownStub],
        sites: SITES,
        edges: [],
        selectedStubId: null,
        onSelectStub: vi.fn(),
      }),
    )

    expect(Polyline).toHaveBeenCalled()
    const polyClasses = Polyline.mock.calls.map(([p]) => String(p.className ?? ''))
    expect(polyClasses.some((c) => c.includes('link-down-blink') || c.includes('link-error-pulse'))).toBe(false)
    const pillHtml = String(divIconMock.mock.calls[0]?.[0]?.html ?? '')
    expect(pillHtml).not.toContain('link-down-blink-pill')
    const tooltipHtml = renderToStaticMarkup(Marker.mock.calls[0]![0].children as React.ReactElement)
    expect(tooltipHtml).toContain('ADMIN DOWN')
    expect(tooltipHtml).not.toContain('color:#dc2626')
  })

  test('test_BgpOverlay_siteCircles_shiftsBgpPillClearOfExpandedRouterPod', () => {
    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: true,
        stubs: [STUBS[0]!],
        sites: SITES,
        edges: [],
        selectedStubId: null,
        onSelectStub: vi.fn(),
      }),
    )
    const defaultPos = Marker.mock.calls[0]![0].position as [number, number]

    Marker.mockClear()
    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: true,
        stubs: [STUBS[0]!],
        sites: SITES,
        edges: [],
        selectedStubId: null,
        siteCircles: [{ at: defaultPos, r: 36 }],
        onSelectStub: vi.fn(),
      }),
    )
    const shiftedPos = Marker.mock.calls[0]![0].position as [number, number]
    expect(Math.hypot(shiftedPos[0] - defaultPos[0], shiftedPos[1] - defaultPos[1])).toBeGreaterThan(0.1)
  })

  test('test_quantizeBgpUtilPct_minorFloatJitter_stabilizesVisualKey', () => {
    expect(quantizeBgpUtilPct(null)).toBeNull()
    expect(quantizeBgpUtilPct(12.34)).toBe(12.3)
    expect(quantizeBgpUtilPct(12.349)).toBe(12.3)
    expect(quantizeBgpUtilPct(12.41)).toBe(12.4)
  })

  test('test_BgpOverlay_externalHighlightedStubIds_highlightsMatchAndDimsOthers', () => {
    const ixpStub: BgpExternalStub = {
      ...STUBS[0]!,
      id: 'tls:ixp:FRANCE-IX',
      category: 'ixp',
      label: 'France-IX',
      asn: null,
      asns: [51706],
      interfaces: ['tls-edge-2:et-0/0/1'],
    }
    const transitStub: BgpExternalStub = {
      ...STUBS[0]!,
      label: 'Lumen · AS3356',
    }

    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: true,
        stubs: [transitStub, ixpStub],
        sites: SITES,
        edges: [],
        selectedStubId: null,
        externalHighlightedStubIds: new Set(['tls:transit:3356']),
        onSelectStub: vi.fn(),
      }),
    )

    const matchedMarker = Marker.mock.calls.find(([p]) =>
      String((p.icon as { html?: string } | undefined)?.html ?? '').includes('Lumen'),
    )
    const dimmedMarker = Marker.mock.calls.find(([p]) =>
      String((p.icon as { html?: string } | undefined)?.html ?? '').includes('France-IX'),
    )
    expect(matchedMarker?.[0]?.opacity).toBe(1)
    expect(Number(dimmedMarker?.[0]?.opacity)).toBeLessThan(0.5)
  })

  test('test_BgpOverlay_externalHighlightedStubIds_absentFromVisibleStubs_doesNotDimVisiblePills', () => {
    renderToStaticMarkup(
      createElement(BgpOverlay, {
        visible: true,
        stubs: [STUBS[0]!],
        sites: SITES,
        edges: [],
        selectedStubId: null,
        // Hovered stub belongs to a hidden map category (absent from `stubs`)
        externalHighlightedStubIds: new Set(['fra2:ixp:DE-CIX']),
        onSelectStub: vi.fn(),
      }),
    )

    expect(Marker).toHaveBeenCalledTimes(1)
    expect(Marker.mock.calls[0]![0].opacity).toBe(1)
  })
})
