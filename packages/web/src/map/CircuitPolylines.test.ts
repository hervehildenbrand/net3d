import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { BackboneLinkReliability, CircuitGroup, CircuitLive } from '@net3d/shared'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Site } from '../hooks/useSites'
import { theme } from '../theme'
import { utilColor } from '../lib/liveTelemetry'
import { ArcLayer as Layer, effectiveLineStyle, isAdditiveClick, syncAlertClasses } from './CircuitPolylines'
import { circuitLines } from './arcLines'
import { MARKER_RADIUS } from './arcLabels'

// leaflet needs `window` at import and react-leaflet hooks need a MapContainer: neither exists in the node env.
const tooltipChildren: React.ReactNode[] = []
const { useMapEvents, Polyline, Tooltip, Marker, divIconMock } = vi.hoisted(() => ({
  useMapEvents: vi.fn(),
  Polyline: vi.fn((props: { children?: React.ReactNode }) => props.children ?? null),
  Tooltip: vi.fn(({ children }: { children?: React.ReactNode }) => {
    if (children) tooltipChildren.push(children)
    return null
  }),
  Marker: vi.fn((_props: Record<string, unknown>) => null),
  divIconMock: vi.fn((opts: { html?: string }) => opts),
}))
vi.mock('leaflet', () => ({ divIcon: divIconMock }))
vi.mock('react-leaflet', () => ({
  Marker,
  Pane: ({ children }: { children: React.ReactNode }) => children,
  Polyline,
  Tooltip,
  useMap: () => ({ latLngToContainerPoint: () => ({ x: 0, y: 0 }) }),
  useMapEvents,
}))

const site = (name: string, latitude: number, longitude: number) => ({ name, latitude, longitude }) as Site
const SITES = [site('AMS1', 52.37, 4.89), site('FRA1', 50.11, 8.68)]
const GROUPS: CircuitGroup[] = [
  {
    siteA: 'AMS1',
    siteZ: 'FRA1',
    count: 1,
    circuitIds: ['C1'],
    circuits: [{ id: '1', cid: 'C1', provider: null, siteA: 'AMS1', siteZ: 'FRA1', commitRate: 100_000_000, status: 'active', description: null }],
    maxCommitRate: 100_000_000,
  },
]
// the physical map's circuits through the one map layer (the CircuitPolylines wrapper is gone)
const circuitLayer = ({ sites, groups, live }: { sites: Site[]; groups: CircuitGroup[]; live: Map<string, CircuitLive> | undefined }) =>
  createElement(Layer, {
    lines: circuitLines(sites, groups),
    live,
    circles: sites.map((s) => ({ at: [s.latitude!, s.longitude!] as [number, number], r: MARKER_RADIUS })),
  })
type PolyProps = { ref?: (layer: unknown) => void; pathOptions: { color: string; opacity: number; weight: number; dashArray?: string }; positions: [number, number][]; interactive?: boolean; className?: string; eventHandlers?: { click?: () => void; mouseover?: () => void; mouseout?: () => void }; children?: unknown }
const polys = () => Polyline.mock.calls.map((c) => c[0] as PolyProps)
// visible strokes; the transparent click strips are the interactive ones
const drawn = () => polys().filter((p) => p.interactive === false)
const strips = () => polys().filter((p) => p.interactive !== false)
const pathColor = (i: number) => drawn()[i]!.pathOptions.color

beforeEach(() => {
  useMapEvents.mockClear()
  Polyline.mockClear()
  Marker.mockClear()
  divIconMock.mockClear()
})

test('test_ArcLayer_circuitLines_without_live_data_does_not_subscribe_map_events', () => {
  renderToStaticMarkup(circuitLayer({ sites: [], groups: [], live: undefined }))
  renderToStaticMarkup(circuitLayer({ sites: [], groups: [], live: new Map() }))
  expect(useMapEvents).not.toHaveBeenCalled()
})

test('test_ArcLayer_circuitLines_with_live_data_subscribes_map_events', () => {
  const live = new Map<string, CircuitLive>([['C1', { pct: 1, bps: 1e9, stale: false }]])
  renderToStaticMarkup(circuitLayer({ sites: [], groups: [], live }))
  expect(useMapEvents).toHaveBeenCalledOnce()
})

test('test_ArcLayer_circuitLines_without_live_data_draws_one_static_arc_per_link', () => {
  renderToStaticMarkup(circuitLayer({ sites: SITES, groups: GROUPS, live: undefined }))
  expect(drawn()).toHaveLength(1)
  expect(pathColor(0)).toBe(theme.map.circuit)
})

test('test_ArcLayer_eachLink_transparentClickStripCarriesTooltip', () => {
  renderToStaticMarkup(circuitLayer({ sites: SITES, groups: GROUPS, live: undefined }))
  expect(strips()).toHaveLength(1)
  const strip = strips()[0]!
  expect(strip.pathOptions).toMatchObject({ opacity: 0, weight: 14 })
  expect(strip.eventHandlers?.click).toBeTypeOf('function')
  expect(strip.positions).toEqual(drawn()[0]!.positions)
  expect(strip.children).toBeTruthy() // the hover tooltip lives on the strip
  expect(drawn()[0]!.children).toBeFalsy()
})

test('test_ArcLayer_circuitLines_with_directions_draws_two_halves_coloured_by_leaving_site', () => {
  const live = new Map<string, CircuitLive>([
    ['C1', { pct: 70, bps: 7e9, stale: false, dirs: { AMS1: { bps: 7e9, pct: 70 }, FRA1: { bps: 2e8, pct: 0.2 } } }],
  ])
  renderToStaticMarkup(circuitLayer({ sites: SITES, groups: GROUPS, live }))
  expect(drawn()).toHaveLength(2)
  expect(pathColor(0)).toBe(utilColor(70)) // AMS1 half: AMS1 → FRA1
  expect(pathColor(1)).toBe(utilColor(0.2)) // FRA1 half: FRA1 → AMS1
  const a = drawn()[0]!.positions
  const z = drawn()[1]!.positions
  expect(a.at(-1)).toEqual(z[0]) // halves meet at the midpoint
})

test('test_ArcLayer_circuitLines_link_without_telemetry_keeps_one_static_arc_when_live', () => {
  const live = new Map<string, CircuitLive>([['OTHER', { pct: 1, bps: 1e9, stale: false }]])
  renderToStaticMarkup(circuitLayer({ sites: SITES, groups: GROUPS, live }))
  expect(drawn()).toHaveLength(1)
  expect(pathColor(0)).toBe(theme.map.circuit)
})

// ─────────────────────────────────────────────────────────────────────────────
// ArcLayer tests
// ─────────────────────────────────────────────────────────────────────────────

// Re-import components after mocks - ArcLayer is new
import type { LogicalGraph, LogicalNode, LogicalLayer, LogicalEdge } from '@net3d/shared'
import { logicalLines } from './arcLines'
import { ArcLayer, EndLabels } from './CircuitPolylines'
import { divIcon } from 'leaflet'

const mkNode = (id: string, siteName: string, sid: number | null = null, tier: LogicalNode['tier'] = 'remote'): LogicalNode => ({
  id,
  name: id,
  tier,
  siteName,
  device: tier === 'remote' ? { id: `dev-${id}`, name: id, siteName, roleName: 'router', roleColor: 'cccccc' } : null,
  sid,
})

const mkEdge = (
  a: string,
  b: string,
  layers: Partial<Record<LogicalLayer, { up: number; total: number; label: string }>>,
  members: LogicalEdge['members'] = [],
): LogicalEdge => ({
  id: `${a < b ? a : b}~${a < b ? b : a}`,
  a: a < b ? a : b,
  b: a < b ? b : a,
  layers,
  members,
})

test('test_ArcLayer_dashedLine_passesDashArray', () => {
  Polyline.mockClear()
  // Build a dashed line (IS-IS down)
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', {
    physical: { up: 1, total: 1, label: '' },
    isis: { up: 0, total: 1, label: 'L2 DOWN' },
  })
  const graph: LogicalGraph = { nodes, edges: [edge] }
  const anchors = new Map<string, [number, number]>([
    ['AMS1-core-01', [52.37, 4.89]],
    ['FRA1-core-01', [50.11, 8.68]],
  ])
  const lines = logicalLines(graph, anchors, SITES, [], new Set())
  expect(lines[0]!.dashed).toBe(true)

  // Render ArcLayer
  renderToStaticMarkup(createElement(ArcLayer, { lines, live: undefined, circles: [] }))

  // Should have dashArray in pathOptions on the main stroke (halo precedes it for IS-IS DOWN)
  const mainStroke = drawn().find((p) => !p.className?.includes('link-down-blink-halo'))
  expect(mainStroke).toBeDefined()
  expect(mainStroke!.pathOptions.dashArray).toBe('6 5')
  expect(mainStroke!.className).toContain('link-down-blink-line')
})

test('test_ArcLayer_staleAdjacency_dashedButNotGrey', () => {
  Polyline.mockClear()
  // Build a line with stale adjacency label (isis up < total + 'stale' label)
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', {
    physical: { up: 1, total: 1, label: '' },
    isis: { up: 1, total: 2, label: 'L2 stale' },
  })
  const graph: LogicalGraph = { nodes, edges: [edge] }
  const anchors = new Map<string, [number, number]>([
    ['AMS1-core-01', [52.37, 4.89]],
    ['FRA1-core-01', [50.11, 8.68]],
  ])
  const lines = logicalLines(graph, anchors, SITES, [], new Set())
  // Plan default: grey = circuit telemetry stale only; stale adjacency = dashed + 'stale' row
  expect(lines[0]!.stale).toBe(false)
  expect(lines[0]!.dashed).toBe(true) // up < total
  expect(lines[0]!.rows.join(' ')).toContain('stale') // row includes stale label

  // No live data: default color (not grey)
  renderToStaticMarkup(createElement(ArcLayer, { lines, live: undefined, circles: [] }))
  const call = Polyline.mock.calls[0]![0] as { pathOptions: { color: string; dashArray?: string } }
  // Should be the default circuit color, not grey
  expect(call.pathOptions.color).toBe(theme.map.circuit)
  // Should be dashed
  expect(call.pathOptions.dashArray).toBeDefined()
})

test('test_ArcLayer_splitPaths_onePolylinePerPiece', () => {
  Polyline.mockClear()
  // MEL1-MIA1 crosses the antimeridian: paths.whole has 2 pieces
  const nodes = [mkNode('MEL1-core-01', 'MEL1'), mkNode('MIA1-core-01', 'MIA1')]
  const edge = mkEdge('MEL1-core-01', 'MIA1-core-01', { physical: { up: 1, total: 1, label: '' } })
  const graph: LogicalGraph = { nodes, edges: [edge] }
  const sitesWithMelMia = [
    ...SITES,
    site('MEL1', -37.8136, 144.9631),
    site('MIA1', 25.7617, -80.1918),
  ]
  const anchors = new Map<string, [number, number]>([
    ['MEL1-core-01', [-37.8136, 144.9631]],
    ['MIA1-core-01', [25.7617, -80.1918]],
  ])
  const lines = logicalLines(graph, anchors, sitesWithMelMia, [], new Set())
  // paths.whole should have 2 pieces
  expect(lines[0]!.paths.whole.length).toBeGreaterThan(1)

  // Render without live (draws paths.whole)
  renderToStaticMarkup(createElement(ArcLayer, { lines, live: undefined, circles: [] }))

  // Should draw one polyline per piece (and one click strip per piece)
  expect(drawn()).toHaveLength(lines[0]!.paths.whole.length)
  expect(strips()).toHaveLength(lines[0]!.paths.whole.length)
})

test('test_ArcLayer_logicalLine_polylineHasLvArcClass', () => {
  Polyline.mockClear()
  // Logical line key contains ~ (router pair)
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', { physical: { up: 1, total: 1, label: '' } })
  const graph: LogicalGraph = { nodes, edges: [edge] }
  const anchors = new Map<string, [number, number]>([
    ['AMS1-core-01', [52.37, 4.89]],
    ['FRA1-core-01', [50.11, 8.68]],
  ])
  const lines = logicalLines(graph, anchors, SITES, [], new Set())
  expect(lines[0]!.key).toContain('~')

  renderToStaticMarkup(createElement(ArcLayer, { lines, live: undefined, circles: [] }))

  // Polyline should have className 'lv-arc' for logical lines
  const call = Polyline.mock.calls[0]![0] as { className?: string }
  expect(call.className).toBe('lv-arc')
})

test('test_ArcLayer_physicalLine_polylineHasNoLvArcClass', () => {
  Polyline.mockClear()
  // Physical line key uses | not ~
  renderToStaticMarkup(circuitLayer({ sites: SITES, groups: GROUPS, live: undefined }))

  // Polyline should NOT have className 'lv-arc' for physical lines
  const call = Polyline.mock.calls[0]![0] as { className?: string }
  expect(call.className).toBeUndefined()
})

test('test_ArcTooltip_logicalLineWithRows_rendersRowsInTooltip', () => {
  tooltipChildren.length = 0
  Polyline.mockClear()
  Tooltip.mockClear()

  // Build a logical line with rows
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', {
    physical: { up: 1, total: 1, label: '' },
    isis: { up: 2, total: 2, label: 'L2 UP' },
    sr: { up: 1, total: 1, label: 'adj-SID 24001/24002' },
  })
  const graph: LogicalGraph = { nodes, edges: [edge] }
  const anchors = new Map<string, [number, number]>([
    ['AMS1-core-01', [52.37, 4.89]],
    ['FRA1-core-01', [50.11, 8.68]],
  ])
  const lines = logicalLines(graph, anchors, SITES, [], new Set())
  expect(lines[0]!.rows).toHaveLength(3)

  // Render ArcLayer
  renderToStaticMarkup(createElement(ArcLayer, { lines, live: undefined, circles: [] }))

  // Tooltip should have been called with children containing the rows
  expect(tooltipChildren.length).toBeGreaterThan(0)
  const tooltipHtml = renderToStaticMarkup(createElement('div', null, tooltipChildren[0]))
  expect(tooltipHtml).toContain('Physical 1/1')
  expect(tooltipHtml).toContain('IS-IS 2/2')
  expect(tooltipHtml).toContain('L2 UP')
  expect(tooltipHtml).toContain('SR 1/1')
  expect(tooltipHtml).toContain('adj-SID 24001/24002')
})

test('test_ArcLayer_logicalLineTooltip_usesTooltipPane', () => {
  Polyline.mockClear()
  Tooltip.mockClear()

  // Build a logical line (key contains ~)
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', { physical: { up: 1, total: 1, label: '' } })
  const graph: LogicalGraph = { nodes, edges: [edge] }
  const anchors = new Map<string, [number, number]>([
    ['AMS1-core-01', [52.37, 4.89]],
    ['FRA1-core-01', [50.11, 8.68]],
  ])
  const lines = logicalLines(graph, anchors, SITES, [], new Set())
  expect(lines[0]!.key).toContain('~')

  renderToStaticMarkup(createElement(ArcLayer, { lines, live: undefined, circles: [] }))

  // Logical tooltip should use 'tooltipPane' to render above beads
  const tooltipCall = Tooltip.mock.calls[0]![0] as { pane?: string }
  expect(tooltipCall.pane).toBe('tooltipPane')
})

test('test_ArcLayer_siteArcTooltip_usesTooltipPaneAboveBeads', () => {
  Polyline.mockClear()
  Tooltip.mockClear()

  // site arcs share the one map with router lines: their tooltip must clear the rate beads too
  renderToStaticMarkup(circuitLayer({ sites: SITES, groups: GROUPS, live: undefined }))

  const tooltipCall = Tooltip.mock.calls[0]![0] as { pane?: string }
  expect(tooltipCall.pane).toBe('tooltipPane')
})

// ─────────────────────────────────────────────────────────────────────────────
// Router + interface names on both ends
// ─────────────────────────────────────────────────────────────────────────────

const ANCHORS = new Map<string, [number, number]>([
  ['AMS1-core-01', [52.37, 4.89]],
  ['FRA1-core-01', [50.11, 8.68]],
])
const portPair = (id: string, ifA: string, ifZ: string) => ({
  id,
  a: { deviceName: 'AMS1-core-01', name: ifA },
  b: { deviceName: 'FRA1-core-01', name: ifZ },
})
const tooltipHtmlOf = (lines: ReturnType<typeof logicalLines>) => {
  tooltipChildren.length = 0
  renderToStaticMarkup(createElement(ArcLayer, { lines, live: undefined, circles: [] }))
  return renderToStaticMarkup(createElement('div', null, tooltipChildren[0]))
}

test('test_ArcTooltip_circuitWithEnds_rendersPortsUnderRow', () => {
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', { physical: { up: 1, total: 1, label: '' } }, [portPair('C1', 'et-0/0/3', 'et-0/0/5')])
  const html = tooltipHtmlOf(logicalLines({ nodes, edges: [edge] }, ANCHORS, SITES, GROUPS, new Set()))
  expect(html).toContain('C1')
  expect(html).toContain('AMS1-core-01 et-0/0/3 ↔ FRA1-core-01 et-0/0/5')
  // the ports follow their circuit row
  expect(html.indexOf('C1')).toBeLessThan(html.indexOf('AMS1-core-01 et-0/0/3'))
})

test('test_ArcTooltip_lldpOnlyEnd_rendersPortRow', () => {
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const edge = mkEdge(
    'AMS1-core-01',
    'FRA1-core-01',
    { physical: { up: 1, total: 1, label: '' }, isis: { up: 2, total: 2, label: 'L2 UP' } },
    [portPair('lldp:AMS1-core-01:et-0/0/4', 'et-0/0/4', 'et-0/0/4')],
  )
  const html = tooltipHtmlOf(logicalLines({ nodes, edges: [edge] }, ANCHORS, SITES, [], new Set()))
  expect(html).toContain('AMS1-core-01 et-0/0/4 ↔ FRA1-core-01 et-0/0/4')
  expect(html).not.toContain('lldp:')
})

test('test_ArcTooltip_unknownFarEnd_questionMark', () => {
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', { physical: { up: 1, total: 1, label: '' } }, [
    { id: 'C1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/3' }, b: null },
  ])
  const html = tooltipHtmlOf(logicalLines({ nodes, edges: [edge] }, ANCHORS, SITES, GROUPS, new Set()))
  expect(html).toContain('AMS1-core-01 et-0/0/3 ↔ ?')
})

test('test_EndLabels_line_oneEscapedLabelPerSide', () => {
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', { physical: { up: 1, total: 1, label: '' } }, [portPair('C1', 'et-0/0/3', '<b>x')])
  const [line] = logicalLines({ nodes, edges: [edge] }, ANCHORS, SITES, GROUPS, new Set())
  vi.mocked(divIcon).mockClear()
  renderToStaticMarkup(createElement(EndLabels, { line: line! }))
  const html = vi.mocked(divIcon).mock.calls.map((c) => String(c[0]?.html))
  expect(html).toHaveLength(2)
  expect(html[0]).toContain('AMS1-core-01 et-0/0/3')
  expect(html[1]).toContain('FRA1-core-01 &lt;b&gt;x')
})

test('test_EndLabels_lineWithoutEnds_rendersNothing', () => {
  const [line] = logicalLines(null, new Map(), SITES, GROUPS, new Set())
  vi.mocked(divIcon).mockClear()
  renderToStaticMarkup(createElement(EndLabels, { line: line! }))
  expect(divIcon).not.toHaveBeenCalled()
})

// ─────────────────────────────────────────────────────────────────────────────
// IS-IS metric labels
// ─────────────────────────────────────────────────────────────────────────────

const metricLines = () => {
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const edge = { ...mkEdge('AMS1-core-01', 'FRA1-core-01', { isis: { up: 1, total: 1, label: 'L2 UP' } }), isisMetric: { a: 1, b: 10 } }
  return logicalLines({ nodes, edges: [edge] }, ANCHORS, SITES, [], new Set())
}

test('test_ArcLayer_metricShown_labelsMetricsWithoutLiveData', () => {
  vi.mocked(divIcon).mockClear()
  renderToStaticMarkup(createElement(ArcLayer, { lines: metricLines(), live: undefined, circles: [], metric: true }))
  const html = vi.mocked(divIcon).mock.calls.map((c) => String(c[0]?.html))
  expect(html.some((h) => />(1|10)</.test(h))).toBe(true)
  expect(html.join()).not.toMatch(/bps/)
})

test('test_ArcLayer_metricOff_noLabelsWithoutLiveData', () => {
  vi.mocked(divIcon).mockClear()
  renderToStaticMarkup(createElement(ArcLayer, { lines: metricLines(), live: undefined, circles: [] }))
  expect(divIcon).not.toHaveBeenCalled()
})

test('test_ArcTooltip_rendersIsisUptimeAsymmetricWarningOpticsAndHealthAlerts', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-08-25T12:00:00Z'))
  try {
    const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
    const edge: LogicalEdge = {
      ...mkEdge(
        'AMS1-core-01',
        'FRA1-core-01',
        { physical: { up: 1, total: 1, label: '' }, isis: { up: 1, total: 1, label: 'L2 UP' } },
        [portPair('C1', 'et-0/0/1', 'et-0/0/0')],
      ),
      isisMetric: { a: 10, b: 100 },
      isisUpSince: '2026-08-19T22:06:06Z',
      isisOneWay: true,
      lldpUnconfirmed: true,
    }
    const lines = logicalLines({ nodes, edges: [edge] }, ANCHORS, SITES, GROUPS, new Set())
    const live = new Map<string, CircuitLive>([
      [
        'C1',
        {
          pct: 10,
          bps: 10_000_000_000,
          stale: false,
          dirs: { AMS1: { bps: 10_000_000_000, pct: 10 }, FRA1: { bps: 5_000_000_000, pct: 5 } },
          health: {
            severity: 'warn',
            mtuMismatch: true,
            alerts: ['MTU mismatch (1514 vs 9216)'],
            ends: [
              {
                site: 'AMS1',
                device: 'AMS1-core-01',
                iface: 'et-0/0/1',
                operState: 'UP',
                capacityBps: 100_000_000_000,
                rxBps: 5_000_000_000,
                txBps: 10_000_000_000,
                stale: false,
                rxPps: 500_000,
                txPps: 900_000,
                avgRxPktBytes: 1250,
                avgTxPktBytes: 1388,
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
                  rxMinDbm: -2.1,
                  rxMaxDbm: -1.4,
                  txMinDbm: 0.4,
                  txMaxDbm: 0.9,
                  rxLos: false,
                  txFault: false,
                  severity: 'ok',
                },
              },
            ],
          },
        },
      ],
    ])
    tooltipChildren.length = 0
    renderToStaticMarkup(createElement(ArcLayer, { lines, live, circles: [] }))
    const html = renderToStaticMarkup(createElement('div', null, ...tooltipChildren))
    expect(html).toContain('19 Aug 22:06')
    expect(html).toContain('Asymmetric IS-IS metric')
    expect(html).toContain('One-way IS-IS')
    expect(html).toContain('LLDP unconfirmed')
    expect(html).toContain('100GBASE-LR4')
    expect(html).toContain('MTU mismatch (1514 vs 9216)')
  } finally {
    vi.useRealTimers()
  }
})

test('test_ArcLayer_activeErrorRate_rendersPulsingHaloOrangeStrokeAndClickableErrorBadge', () => {
  const onSelectLine = vi.fn()
  const live = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: 1,
        bps: 1_000_000_000,
        stale: false,
        dirs: { AMS1: { bps: 1_000_000_000, pct: 1 }, FRA1: { bps: 500_000_000, pct: 0.5 } },
        health: {
          severity: 'crit',
          mtuMismatch: false,
          alerts: ['AMS1-core-01:et-0/0/1 Active errors (13/s)'],
          ends: [
            {
              site: 'AMS1',
              device: 'AMS1-core-01',
              iface: 'et-0/0/1',
              operState: 'UP',
              capacityBps: 100_000_000_000,
              rxBps: 500_000_000,
              txBps: 1_000_000_000,
              stale: false,
              rxPps: 100_000,
              txPps: 200_000,
              avgRxPktBytes: 625,
              avgTxPktBytes: 625,
              rxErrors: 4200,
              txErrors: 0,
              rxDiscards: 0,
              txDiscards: 0,
              rxErrorsRate: 12.6,
              txErrorsRate: 0,
              rxDiscardsRate: 0,
              txDiscardsRate: 0,
              carrierTransitions: 1,
              mtu: 9216,
              optic: null,
            },
          ],
        },
      },
    ],
  ])
  renderToStaticMarkup(
    createElement(Layer, {
      lines: circuitLines(SITES, GROUPS),
      live,
      circles: SITES.map((s) => ({ at: [s.latitude!, s.longitude!] as [number, number], r: MARKER_RADIUS })),
      onSelectLine,
    }),
  )
  const halo = drawn().find((p) => p.className?.includes('link-error-pulse-halo'))
  expect(halo).toBeDefined()
  expect(halo!.pathOptions.color).toBe('#f97316')
  expect(halo!.pathOptions.weight).toBeGreaterThanOrEqual(10)

  const mainStrokes = drawn().filter((p) => !p.className?.includes('link-error-pulse-halo'))
  expect(mainStrokes.length).toBeGreaterThan(0)
  expect(mainStrokes.every((p) => p.pathOptions.color === '#ea580c')).toBe(true)
  expect(mainStrokes.every((p) => p.className?.includes('link-error-pulse-line'))).toBe(true)
  expect(mainStrokes.every((p) => p.pathOptions.weight >= 4.5)).toBe(true)

  const errMarkerCall = Marker.mock.calls.find((c) => (c[0] as { pane?: string }).pane === 'linkErrors')
  expect(errMarkerCall).toBeDefined()
  const iconHtml = ((errMarkerCall![0] as { icon?: { html?: string } }).icon?.html) ?? ''
  expect(iconHtml).toContain('link-error-pulse-pill')
  expect(iconHtml).toContain('13 err/s')

  const clickHandler = (errMarkerCall![0] as { eventHandlers?: { click?: (e: unknown) => void } }).eventHandlers?.click
  clickHandler?.({ originalEvent: { stopPropagation: vi.fn() } })
  expect(onSelectLine).toHaveBeenCalledTimes(1)

  // Tooltip for non-down critical active errors uses dark orange (#c2410c), NOT crimson (#b91c1c)
  const lastTooltip = Tooltip.mock.calls.at(-1)?.[0]
  const tooltipHtml = renderToStaticMarkup(createElement('div', null, lastTooltip?.children as React.ReactNode))
  expect(tooltipHtml).toContain('color:#c2410c')
  expect(tooltipHtml).not.toContain('color:#b91c1c')
})

test('test_ArcLayer_critOpticAlarmOnUpCircuit_rendersBreathingOrangeStrokeHaloAndRxLowPill', () => {
  const opticLive = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: 12,
        bps: 12e9,
        stale: false,
        dirs: { AMS1: { bps: 12e9, pct: 12 }, FRA1: { bps: 6e9, pct: 6 } },
        health: {
          severity: 'crit',
          mtuMismatch: false,
          alerts: ['AMS1-core-01:et-0/0/1 RX low alarm'],
          ends: [
            {
              site: 'AMS1',
              device: 'AMS1-core-01',
              iface: 'et-0/0/1',
              operState: 'UP',
              adminState: 'UP',
              capacityBps: 100e9,
              rxBps: 6e9,
              txBps: 12e9,
              stale: false,
              rxPps: 100_000,
              txPps: 200_000,
              avgRxPktBytes: 600,
              avgTxPktBytes: 600,
              rxErrors: 0,
              txErrors: 0,
              rxDiscards: 0,
              txDiscards: 0,
              rxErrorsRate: 0,
              txErrorsRate: 0,
              rxDiscardsRate: 0,
              txDiscardsRate: 0,
              carrierTransitions: 0,
              mtu: 9216,
              optic: {
                pmd: '100GBASE-LR4',
                vendorPart: null,
                lanes: 4,
                rxMinDbm: -14.5,
                rxMaxDbm: -13.9,
                txMinDbm: -1.0,
                txMaxDbm: -0.8,
                rxLos: false,
                txFault: false,
                alarms: ['rx-low-alarm'],
                severity: 'crit',
              },
            },
          ],
        },
      },
    ],
  ])

  renderToStaticMarkup(circuitLayer({ sites: SITES, groups: GROUPS, live: opticLive }))
  const halo = drawn().find((p) => p.className?.includes('link-error-pulse-halo'))
  expect(halo).toBeDefined()
  expect(halo!.pathOptions.color).toBe('#f97316')

  const mainStrokes = drawn().filter((p) => !p.className?.includes('link-error-pulse-halo'))
  expect(mainStrokes.every((p) => p.pathOptions.color === '#ea580c')).toBe(true)
  expect(mainStrokes.every((p) => p.className?.includes('link-error-pulse-line'))).toBe(true)

  const errMarkerCall = Marker.mock.calls.find((c) => (c[0] as { pane?: string }).pane === 'linkErrors')
  expect(errMarkerCall).toBeDefined()
  const iconHtml = ((errMarkerCall![0] as { icon?: { html?: string } }).icon?.html) ?? ''
  expect(iconHtml).toContain('link-error-pulse-pill')
  expect(iconHtml).toContain('RX LOW')
})

test('test_ArcLayer_historicalErrorsWithZeroRate_keepsNormalHeatmapNoHalo', () => {
  const live = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: 1,
        bps: 1_000_000_000,
        stale: false,
        dirs: { AMS1: { bps: 1_000_000_000, pct: 1 }, FRA1: { bps: 500_000_000, pct: 0.5 } },
        health: {
          severity: 'ok',
          mtuMismatch: false,
          alerts: [],
          ends: [
            {
              site: 'AMS1',
              device: 'AMS1-core-01',
              iface: 'et-0/0/1',
              operState: 'UP',
              capacityBps: 100e9,
              rxBps: 500e6,
              txBps: 1e9,
              stale: false,
              rxPps: 100_000,
              txPps: 200_000,
              avgRxPktBytes: 625,
              avgTxPktBytes: 625,
              rxErrors: 950_000,
              txErrors: 0,
              rxDiscards: 0,
              txDiscards: 0,
              rxErrorsRate: 0,
              txErrorsRate: 0,
              rxDiscardsRate: 0,
              txDiscardsRate: 0,
              carrierTransitions: 1,
              mtu: 9216,
              optic: null,
            },
          ],
        },
      },
    ],
  ])
  renderToStaticMarkup(circuitLayer({ sites: SITES, groups: GROUPS, live }))
  expect(drawn().some((p) => p.className?.includes('link-error-pulse-halo'))).toBe(false)
  expect(Marker.mock.calls.some((c) => (c[0] as { pane?: string }).pane === 'linkErrors')).toBe(false)
  expect(pathColor(0)).toBe(utilColor(1))
})

test('test_ArcLayer_dimmed_dropsOpacityAndHidesArcLabels', () => {
  const live = new Map<string, CircuitLive>([
    ['C1', { pct: 70, bps: 7e9, stale: false, dirs: { AMS1: { bps: 7e9, pct: 70 }, FRA1: { bps: 2e8, pct: 0.2 } } }],
  ])
  renderToStaticMarkup(
    createElement(Layer, {
      lines: circuitLines(SITES, GROUPS),
      live,
      circles: SITES.map((s) => ({ at: [s.latitude!, s.longitude!] as [number, number], r: MARKER_RADIUS })),
      dimmed: true,
    }),
  )
  expect(drawn().every((p) => p.pathOptions.opacity === 0.14)).toBe(true)
  expect(Marker).not.toHaveBeenCalled()
})

test('test_ArcLayer_downCircuit_rendersBlinkingRedHaloStrokeAndDownPill', () => {
  const onSelectLine = vi.fn()
  const downLive = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: null,
        bps: null,
        stale: false,
        dirs: {},
        health: {
          severity: 'crit',
          mtuMismatch: false,
          alerts: ['AMS1-core-01:et-0/0/1 Port DOWN'],
          ends: [
            {
              site: 'AMS1',
              device: 'AMS1-core-01',
              iface: 'et-0/0/1',
              operState: 'DOWN',
              adminState: 'UP',
              capacityBps: 100e9,
              rxBps: null,
              txBps: null,
              stale: false,
              rxPps: null,
              txPps: null,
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
            },
          ],
        },
      },
    ],
  ])
  renderToStaticMarkup(
    createElement(Layer, {
      lines: circuitLines(SITES, GROUPS),
      live: downLive,
      circles: SITES.map((s) => ({ at: [s.latitude!, s.longitude!] as [number, number], r: MARKER_RADIUS })),
      onSelectLine,
    }),
  )
  const halo = drawn().find((p) => p.className?.includes('link-down-blink-halo'))
  expect(halo).toBeDefined()
  expect(halo!.pathOptions.color).toBe('#dc2626')
  expect(halo!.pathOptions.weight).toBeGreaterThanOrEqual(12)

  const mainStroke = drawn().find((p) => p.className?.includes('link-down-blink-line'))
  expect(mainStroke).toBeDefined()
  expect(mainStroke!.pathOptions.color).toBe('#dc2626')
  expect(mainStroke!.pathOptions.weight).toBeGreaterThanOrEqual(5)

  const downMarkerCall = Marker.mock.calls.find((c) => (c[0] as { pane?: string }).pane === 'linkErrors')
  expect(downMarkerCall).toBeDefined()
  const iconHtml = ((downMarkerCall![0] as { icon?: { html?: string } }).icon?.html) ?? ''
  expect(iconHtml).toContain('link-down-blink-pill')
  expect(iconHtml).toContain('DOWN')
})

test('test_ArcLayer_liveHidden_suppressesBandwidthColorsAndBeadsButKeepsDownBlink', () => {
  const twoGroups = [
    ...GROUPS,
    {
      siteA: 'AMS1',
      siteZ: 'DC1',
      count: 1,
      circuitIds: ['2'],
      maxCommitRate: 100_000_000,
      circuits: [{ id: '2', cid: 'C2', provider: 'Telia', siteA: 'AMS1', siteZ: 'DC1', commitRate: 100_000_000, status: 'active', description: null }],
    },
  ]
  const sites3 = [...SITES, { name: 'DC1', latitude: 48.86, longitude: 2.35 } as Site]
  const live = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: null,
        bps: null,
        stale: false,
        dirs: {},
        health: {
          severity: 'crit',
          mtuMismatch: false,
          alerts: ['AMS1-core-01:et-0/0/1 Port DOWN'],
          ends: [
            {
              site: 'AMS1', device: 'AMS1-core-01', iface: 'et-0/0/1',
              operState: 'DOWN', adminState: 'UP', capacityBps: 100e9,
              rxBps: null, txBps: null, stale: false,
              rxPps: null, txPps: null, avgRxPktBytes: null, avgTxPktBytes: null,
              rxErrors: null, txErrors: null, rxDiscards: null, txDiscards: null,
              rxErrorsRate: null, txErrorsRate: null, rxDiscardsRate: null, txDiscardsRate: null,
              carrierTransitions: null, mtu: null, optic: null,
            },
          ],
        },
      },
    ],
    [
      'C2',
      {
        pct: 70,
        bps: 70e9,
        stale: false,
        dirs: { AMS1: { bps: 70e9, pct: 70 }, DC1: { bps: 5e9, pct: 5 } },
      },
    ],
  ])

  renderToStaticMarkup(
    createElement(Layer, {
      lines: circuitLines(sites3, twoGroups),
      live,
      liveHidden: true,
      circles: sites3.map((s) => ({ at: [s.latitude!, s.longitude!] as [number, number], r: MARKER_RADIUS })),
    }),
  )

  // Healthy link uses static theme color and emits no arcLabels beads
  expect(drawn().some((p) => p.pathOptions.color === theme.map.circuit)).toBe(true)
  expect(Marker.mock.calls.some((c) => (c[0] as { pane?: string }).pane === 'arcLabels')).toBe(false)
  // Down link STILL blinks red + shows DOWN pill
  expect(drawn().some((p) => p.className?.includes('link-down-blink-halo'))).toBe(true)
  expect(drawn().some((p) => p.className?.includes('link-down-blink-line'))).toBe(true)
  expect(Marker.mock.calls.some((c) => (c[0] as { pane?: string }).pane === 'linkErrors')).toBe(true)
})

test('test_ArcLayer_downLinkRecovers_removesBlinkAndRestoresNormalColor', () => {
  const recoveredLive = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: 10,
        bps: 10e9,
        stale: false,
        dirs: { AMS1: { bps: 10e9, pct: 10 }, FRA1: { bps: 5e9, pct: 5 } },
        health: {
          severity: 'ok',
          mtuMismatch: false,
          alerts: [],
          ends: [
            {
              site: 'AMS1', device: 'AMS1-core-01', iface: 'et-0/0/1',
              operState: 'UP', adminState: 'UP', capacityBps: 100e9,
              rxBps: 5e9, txBps: 10e9, stale: false,
              rxPps: 100_000, txPps: 200_000, avgRxPktBytes: 625, avgTxPktBytes: 625,
              rxErrors: 0, txErrors: 0, rxDiscards: 0, txDiscards: 0,
              rxErrorsRate: 0, txErrorsRate: 0, rxDiscardsRate: 0, txDiscardsRate: 0,
              carrierTransitions: 2, mtu: 9216, optic: null,
            },
          ],
        },
      },
    ],
  ])
  renderToStaticMarkup(circuitLayer({ sites: SITES, groups: GROUPS, live: recoveredLive }))
  expect(drawn().some((p) => p.className?.includes('link-down-blink'))).toBe(false)
  expect(Marker.mock.calls.some((c) => (c[0] as { pane?: string }).pane === 'linkErrors')).toBe(false)
  expect(pathColor(0)).toBe(utilColor(10))
})

test('test_ArcLayer_focusedKey_elevatesFocusedArcWithoutFadingDownLinks', () => {
  const twoGroups = [
    ...GROUPS,
    {
      siteA: 'AMS1',
      siteZ: 'DC1',
      count: 1,
      circuitIds: ['2'],
      maxCommitRate: 100_000_000,
      circuits: [{ id: '2', cid: 'C2', provider: 'Telia', siteA: 'AMS1', siteZ: 'DC1', commitRate: 100_000_000, status: 'active', description: null }],
    },
  ]
  const sites3 = [...SITES, { name: 'DC1', latitude: 48.86, longitude: 2.35 } as Site]
  const lines = circuitLines(sites3, twoGroups)
  const downLive = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: null, bps: null, stale: false, dirs: {},
        health: {
          severity: 'crit', mtuMismatch: false, alerts: ['Port DOWN'],
          ends: [{
            site: 'AMS1', device: 'AMS1-core-01', iface: 'et-0/0/1',
            operState: 'DOWN', adminState: 'UP', capacityBps: 100e9,
            rxBps: null, txBps: null, stale: false,
            rxPps: null, txPps: null, avgRxPktBytes: null, avgTxPktBytes: null,
            rxErrors: null, txErrors: null, rxDiscards: null, txDiscards: null,
            rxErrorsRate: null, txErrorsRate: null, rxDiscardsRate: null, txDiscardsRate: null,
            carrierTransitions: null, mtu: null, optic: null,
          }],
        },
      },
    ],
  ])

  renderToStaticMarkup(
    createElement(Layer, {
      lines,
      live: downLive,
      focusedKey: lines[1]!.key,
      circles: sites3.map((s) => ({ at: [s.latitude!, s.longitude!] as [number, number], r: MARKER_RADIUS })),
    }),
  )
  const downStroke = drawn().find((p) => p.className?.includes('link-down-blink-line'))!
  expect(downStroke.pathOptions.opacity).toBeGreaterThanOrEqual(0.92)
  expect(drawn().some((p) => p.className?.includes('link-focus-halo'))).toBe(true)
})

test('test_ArcLayer_nonDomOpticTooltip_showsDomNaAndPrefersEndWithLiveDom', () => {
  tooltipChildren.length = 0
  const baseEnd = {
    site: 'AMS1',
    device: 'rtr-pe-sof05',
    iface: 'GigabitEthernet0/0/0/6',
    operState: 'UP',
    adminState: 'UP',
    capacityBps: 1e9,
    rxBps: 1e6,
    txBps: 1e6,
    stale: false,
    rxPps: null,
    txPps: null,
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
  }
  const nonDomLive = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: 1,
        bps: 1e6,
        stale: false,
        dirs: {},
        health: {
          severity: 'ok',
          mtuMismatch: false,
          alerts: [],
          ends: [
            {
              ...baseEnd,
              optic: {
                pmd: '1G-SFP',
                vendorPart: null,
                lanes: 1,
                rxMinDbm: null,
                rxMaxDbm: null,
                txMinDbm: null,
                txMaxDbm: null,
                rxLos: false,
                txFault: false,
                domSupported: false,
                thresholds: null,
                alarms: [],
                severity: 'ok',
              },
            },
          ],
        },
      },
    ],
  ])
  renderToStaticMarkup(circuitLayer({ sites: SITES, groups: GROUPS, live: nonDomLive }))
  const nonDomTip = renderToStaticMarkup(createElement('div', null, ...tooltipChildren))
  expect(nonDomTip).toContain('1G-SFP')
  expect(nonDomTip).toContain('DOM n/a')
  expect(nonDomTip).not.toContain('RX —')

  // When a second end has real DOM power, tooltip prefers that end over the non-DOM end
  tooltipChildren.length = 0
  const mixedLive = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: 1,
        bps: 1e6,
        stale: false,
        dirs: {},
        health: {
          severity: 'ok',
          mtuMismatch: false,
          alerts: [],
          ends: [
            nonDomLive.get('C1')!.health!.ends[0]!,
            {
              ...baseEnd,
              site: 'FRA1',
              device: 'fra1-core-1',
              iface: 'et-0/0/1',
              optic: {
                pmd: '1000BASE-LX',
                vendorPart: null,
                lanes: 1,
                rxMinDbm: -4.2,
                rxMaxDbm: -4.2,
                txMinDbm: -1.5,
                txMaxDbm: -1.5,
                rxLos: false,
                txFault: false,
                thresholds: null,
                alarms: [],
                severity: 'ok',
              },
            },
          ],
        },
      },
    ],
  ])
  renderToStaticMarkup(circuitLayer({ sites: SITES, groups: GROUPS, live: mixedLive }))
  const mixedTip = renderToStaticMarkup(createElement('div', null, ...tooltipChildren))
  expect(mixedTip).toContain('RX -4.2 dBm')
})

test('test_effectiveLineStyle_hoverSpotlightOff_matchesSelectionStyle', () => {
  const line = { key: 'A~B', weight: 3, opacity: 0.75 }
  expect(effectiveLineStyle(line, { selected: null, hovered: 'X~Y', highlightedKeys: null, hoverSpotlight: false }))
    .toEqual({ weight: 3, opacity: 0.75 })
})

test('test_effectiveLineStyle_hoverSpotlightOn_emphasizesHoveredAndFadesOthersWithDownFloor', () => {
  const line = { key: 'A~B', weight: 3, opacity: 0.75 }
  expect(effectiveLineStyle(line, { selected: null, hovered: 'A~B', highlightedKeys: null, hoverSpotlight: true }))
    .toEqual({ weight: 5, opacity: 1 })
  expect(effectiveLineStyle(line, { selected: null, hovered: 'X~Y', highlightedKeys: null, hoverSpotlight: true }))
    .toEqual({ weight: 3, opacity: 0.18 })
  // Active down link stays visibly elevated even when hovering another link
  expect(effectiveLineStyle(line, { selected: null, hovered: 'X~Y', highlightedKeys: null, hoverSpotlight: true, isDown: true }))
    .toEqual({ weight: 3, opacity: 0.35 })
})

test('test_effectiveLineStyle_openStack_keepsStackAndSelectedLinksAndDimsTheRest', () => {
  const line = { key: 'A~B', weight: 2, opacity: 0.6 }
  const base = { hovered: null, highlightedKeys: null, hoverSpotlight: true }
  const stack = new Set(['A~B'])
  // in the stack: base style, also when another link is selected
  expect(effectiveLineStyle(line, { ...base, selected: null, stack })).toEqual({ weight: 2, opacity: 0.6 })
  expect(effectiveLineStyle(line, { ...base, selected: new Set(['X~Y']), stack })).toEqual({ weight: 2, opacity: 0.6 })
  // outside the stack: dimmed, with the floor for a down link
  expect(effectiveLineStyle(line, { ...base, selected: null, stack: new Set(['X~Y']) })).toEqual({ weight: 2, opacity: 0.18 })
  expect(effectiveLineStyle(line, { ...base, selected: null, stack: new Set(['X~Y']), isDown: true }).opacity).toBe(0.35)
  // a selected link keeps its selection style whether or not it is in the stack
  const selected = new Set(['A~B'])
  expect(effectiveLineStyle(line, { ...base, selected, stack })).toEqual(effectiveLineStyle(line, { ...base, selected }))
  expect(effectiveLineStyle(line, { ...base, selected, stack: new Set(['X~Y']) })).toEqual(effectiveLineStyle(line, { ...base, selected }))
  // a previewed row still wins
  expect(effectiveLineStyle(line, { ...base, selected: null, stack, preview: 'X~Y' }).opacity).toBe(0.15)
})

test('test_effectiveLineStyle_highlightedKeys_spotlightsRouterIncidentLinksAndRespectsSelected', () => {
  const line = { key: 'A~B', weight: 2.5, opacity: 0.6 }
  const incident = new Set(['A~B', 'A~C'])
  expect(effectiveLineStyle(line, { selected: null, hovered: null, highlightedKeys: incident, hoverSpotlight: true }))
    .toEqual({ weight: 4.5, opacity: 1 })
  expect(effectiveLineStyle({ key: 'X~Y', weight: 2.5, opacity: 0.6 }, { selected: null, hovered: null, highlightedKeys: incident, hoverSpotlight: true }))
    .toEqual({ weight: 2.5, opacity: 0.16 })
  // Explicit click selection overrides router hover spotlight
  expect(effectiveLineStyle(line, { selected: new Set(['X~Y']), hovered: null, highlightedKeys: incident, hoverSpotlight: true }))
    .toEqual({ weight: 2.5, opacity: 0.15 })
})

test('test_ArcLayer_hoverSpotlight_attachesMouseoverMouseoutToClickStrip', () => {
  renderToStaticMarkup(createElement(Layer, {
    lines: circuitLines(SITES, GROUPS),
    live: undefined,
    circles: [],
    hoverSpotlight: true,
  }))
  const strip = strips()[0]!
  expect(strip.eventHandlers?.mouseover).toBeTypeOf('function')
  expect(strip.eventHandlers?.mouseout).toBeTypeOf('function')
})

test('test_ArcLayer_highlightedKeys_dimsNonMatchingDownLinkToFloorAndClearsOnMapClick', () => {
  const nodes = [mkNode('AMS1-core-01', 'AMS1'), mkNode('FRA1-core-01', 'FRA1')]
  const edge = mkEdge('AMS1-core-01', 'FRA1-core-01', {
    isis: { up: 0, total: 1, down: 1, label: 'L2 DOWN' },
  } as Partial<Record<LogicalLayer, { up: number; total: number; label: string }>>)
  const lines = logicalLines({ nodes, edges: [edge] }, ANCHORS, SITES, [], new Set())
  const onClearFocus = vi.fn()

  renderToStaticMarkup(createElement(Layer, {
    lines,
    live: undefined,
    circles: [],
    hoverSpotlight: true,
    highlightedKeys: new Set(['OTHER~LINK']),
    onClearFocus,
  }))

  const haloStroke = drawn().find((p) => p.pathOptions.weight === 14)!
  expect(haloStroke.pathOptions.opacity).toBe(0.2)
  expect(haloStroke.className).toBeUndefined()
  const mainStroke = drawn().find((p) => p.className?.includes('lv-arc'))!
  expect(mainStroke.pathOptions.opacity).toBe(0.35)
  // Dimmed down link must drop the CSS blink class so @keyframes doesn't override stroke-opacity back to 1
  expect(mainStroke.className ?? '').not.toContain('link-down-blink-line')
  expect(useMapEvents).toHaveBeenCalled()
  const clickHandler = (useMapEvents.mock.calls.at(-1)?.[0] as { click?: () => void })?.click
  clickHandler?.()
  expect(onClearFocus).toHaveBeenCalledTimes(1)
})

test('test_syncAlertClasses_togglesBlinkAndPulseClassesOnLeafletPathElement', () => {
  const classes = new Set<string>(['lv-arc', 'link-error-pulse-line', 'link-down-blink-halo'])
  const fakeLayer = {
    getElement: () => ({
      classList: {
        toggle: (cls: string, force?: boolean) => {
          if (force) classes.add(cls)
          else classes.delete(cls)
        },
      },
    }),
  }

  // Spotlight dimming disables pulse/blink classes in place because Leaflet setStyle ignores className
  syncAlertClasses(fakeLayer, { downLine: false, errorLine: false, downHalo: false, errorHalo: false })
  expect([...classes]).toEqual(['lv-arc'])

  // Restoring spotlight re-enables only the active alert class
  syncAlertClasses(fakeLayer, { downLine: true, errorLine: false, downHalo: false, errorHalo: false })
  expect(classes.has('link-down-blink-line')).toBe(true)
  expect(classes.has('link-error-pulse-line')).toBe(false)

  // Safe no-op when Leaflet layer is null (unmount) or Canvas renderer has no DOM element
  expect(() => syncAlertClasses(null, { downLine: true })).not.toThrow()
  expect(() => syncAlertClasses({}, { downLine: true })).not.toThrow()
})

test('test_arcLayer_alertStateTransition_keepsFragmentKeyStable', async () => {
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const src = readFileSync(resolve(__dirname, 'CircuitPolylines.tsx'), 'utf8')
  // ArcLayer must use stable <Fragment key={l.key}> rather than dynamic :selected/:focused/:down/:err keys
  // so clicking a link or transitioning alert state never unmounts polylines or closes ArcTooltip.
  expect(src).toContain('<Fragment key={l.key}>')
  expect(src).not.toContain('`${l.key}:selected`')
  expect(src).not.toContain('`${l.key}:down`')
})

// ─────────────────────────────────────────────────────────────────────────────
// Link Reliability lens & tooltip mini-strip
// ─────────────────────────────────────────────────────────────────────────────

function mkReliabilityLink(overrides: Partial<BackboneLinkReliability> = {}): BackboneLinkReliability {
  return {
    id: 'C1',
    cid: 'C1',
    edgeId: 'AMS1-core-01~FRA1-core-01',
    siteA: 'AMS1',
    siteZ: 'FRA1',
    provider: 'Telia',
    capacityBps: 100_000_000_000,
    ends: [
      { device: 'AMS1-core-01', port: 'et-0/0/1', site: 'AMS1' },
      { device: 'FRA1-core-01', port: 'et-0/0/1', site: 'FRA1' },
    ],
    currentState: 'up',
    availabilityPct: 99.995,
    grade: 'four-nines',
    observedSec: 86_400,
    upSec: 86_396,
    downSec: 4,
    maintSec: 0,
    unknownSec: 0,
    flaps: 0,
    mttrSec: 4,
    upSince: '2026-12-07T00:00:00Z',
    lastTransitionAt: '2026-12-07T00:00:00Z',
    ...overrides,
  }
}

test('test_ArcLayer_logicalReliabilityModeColorsByNinesGradeAndDashesWhenFlapping', () => {
  const sites3 = [...SITES, site('DC1', 48.86, 2.35), site('LON1', 51.51, -0.13)]
  const groups3: CircuitGroup[] = [
    ...GROUPS,
    {
      siteA: 'AMS1',
      siteZ: 'DC1',
      count: 1,
      circuitIds: ['C2'],
      maxCommitRate: 100_000_000,
      circuits: [{ id: '2', cid: 'C2', provider: 'Telia', siteA: 'AMS1', siteZ: 'DC1', commitRate: 100_000_000, status: 'active', description: null }],
    },
    {
      siteA: 'FRA1',
      siteZ: 'LON1',
      count: 1,
      circuitIds: ['C3'],
      maxCommitRate: 100_000_000,
      circuits: [{ id: '3', cid: 'C3', provider: 'Zayo', siteA: 'FRA1', siteZ: 'LON1', commitRate: 100_000_000, status: 'active', description: null }],
    },
  ]
  const live = new Map<string, CircuitLive>([
    ['C1', { pct: 50, bps: 50e9, stale: false, dirs: { AMS1: { bps: 50e9, pct: 50 }, FRA1: { bps: 10e9, pct: 10 } } }],
    ['C2', { pct: 20, bps: 20e9, stale: false, dirs: { AMS1: { bps: 20e9, pct: 20 }, DC1: { bps: 5e9, pct: 5 } } }],
  ])
  const reliabilityLinks: BackboneLinkReliability[] = [
    mkReliabilityLink({ id: 'C1', cid: 'C1', availabilityPct: 99.72, grade: 'degraded', flaps: 4 }),
    mkReliabilityLink({ id: 'C2', cid: 'C2', edgeId: 'AMS1-core-01~DC1-core-01', siteZ: 'DC1', availabilityPct: 98.4, grade: 'critical', flaps: 1 }),
    // C3 intentionally unmatched -> theme.reliability.noData
  ]

  // Pass circles: [] so the node-env zero-projection mock doesn't collide pills with markers at (0, 0).
  renderToStaticMarkup(
    createElement(Layer, {
      lines: circuitLines(sites3, groups3, {}, { useRoutes: false }),
      live,
      circles: [],
      reliabilityShown: true,
      reliabilityLinks,
      reliabilityWindow: '7d',
    }),
  )

  // Critical link (C2) gets a soft non-blinking critical halo
  const critHalos = drawn().filter((p) => p.className?.includes('link-reliability-critical-halo'))
  expect(critHalos).toHaveLength(1)
  expect(critHalos[0]!.pathOptions.color).toBe(theme.reliability.critical)

  // Whole-stroke polylines (not split into two halves): 3 links -> 3 main strokes
  const mainStrokes = drawn().filter((p) => !p.className?.includes('link-reliability-critical-halo'))
  expect(mainStrokes).toHaveLength(3)

  // C1: degraded amber-gold + dashed because flaps (4) >= FLAPPING_THRESHOLD (3)
  const degradedStroke = mainStrokes.find((p) => p.pathOptions.color === theme.reliability.degraded)
  expect(degradedStroke).toBeDefined()
  expect(degradedStroke!.pathOptions.dashArray).toBe('6 5')

  // C2: critical red + solid because flaps (1) < 3
  const criticalStroke = mainStrokes.find((p) => p.pathOptions.color === theme.reliability.critical)
  expect(criticalStroke).toBeDefined()
  expect(criticalStroke!.pathOptions.dashArray).toBeUndefined()

  // C3: unmatched -> grey noData + solid
  const noDataStroke = mainStrokes.find((p) => p.pathOptions.color === theme.reliability.noData)
  expect(noDataStroke).toBeDefined()
  expect(noDataStroke!.pathOptions.dashArray).toBeUndefined()

  // Directional arrows must be hidden while reliabilityShown is true; single centered pill placed
  // (constant-origin map mock places 1 non-overlapping pill, picking worst-reliability C2 first)
  const arcLabelHtmls = Marker.mock.calls
    .filter((c) => (c[0] as { pane?: string }).pane === 'arcLabels')
    .map((c) => String((c[0] as { icon?: { html?: string } }).icon?.html ?? ''))
  expect(arcLabelHtmls).toHaveLength(1)
  expect(arcLabelHtmls.some((h) => h.includes('<svg'))).toBe(false)
  expect(arcLabelHtmls[0]).toContain('98.40% · 1f')

  // Single-arc render confirms flapping pill formatting + centered midpoint placement
  Marker.mockClear()
  const singleLines = circuitLines(SITES, GROUPS)
  renderToStaticMarkup(
    createElement(Layer, {
      lines: singleLines,
      live,
      circles: [],
      reliabilityShown: true,
      reliabilityLinks: [reliabilityLinks[0]!],
      reliabilityWindow: '7d',
    }),
  )
  const singleLabelCalls = Marker.mock.calls.filter((c) => (c[0] as { pane?: string }).pane === 'arcLabels')
  expect(singleLabelCalls).toHaveLength(1)
  expect((singleLabelCalls[0]![0] as { position?: [number, number] }).position).toEqual(singleLines[0]!.halves.mid)
  expect(String((singleLabelCalls[0]![0] as { icon?: { html?: string } }).icon?.html ?? '')).toContain('99.72% · 4f')
})

test('test_ArcLayer_reliabilityModeKeepsActiveDownPrecedence', () => {
  const sites3 = [...SITES, site('DC1', 48.86, 2.35)]
  const groups2: CircuitGroup[] = [
    ...GROUPS,
    {
      siteA: 'AMS1',
      siteZ: 'DC1',
      count: 1,
      circuitIds: ['C2'],
      maxCommitRate: 100_000_000,
      circuits: [{ id: '2', cid: 'C2', provider: 'Telia', siteA: 'AMS1', siteZ: 'DC1', commitRate: 100_000_000, status: 'active', description: null }],
    },
  ]
  const downLive = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: null,
        bps: null,
        stale: false,
        dirs: {},
        health: {
          severity: 'crit',
          mtuMismatch: false,
          alerts: ['AMS1-core-01:et-0/0/1 Port DOWN'],
          ends: [
            {
              site: 'AMS1',
              device: 'AMS1-core-01',
              iface: 'et-0/0/1',
              operState: 'DOWN',
              adminState: 'UP',
              capacityBps: 100e9,
              rxBps: null,
              txBps: null,
              stale: false,
              rxPps: null,
              txPps: null,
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
            },
          ],
        },
      },
    ],
  ])
  // Both C1 (DOWN) and C2 (UP) have four-nines (99.99%) historical reliability:
  // C2 must render green four-nines, while C1 MUST keep blinking crimson DOWN priority.
  const reliabilityLinks: BackboneLinkReliability[] = [
    mkReliabilityLink({ id: 'C1', cid: 'C1', availabilityPct: 99.99, grade: 'four-nines', flaps: 0 }),
    mkReliabilityLink({ id: 'C2', cid: 'C2', edgeId: 'AMS1-core-01~DC1-core-01', siteZ: 'DC1', availabilityPct: 99.99, grade: 'four-nines', flaps: 0 }),
  ]

  renderToStaticMarkup(
    createElement(Layer, {
      lines: circuitLines(sites3, groups2),
      live: downLive,
      circles: [],
      reliabilityShown: true,
      reliabilityLinks,
      reliabilityWindow: '24h',
    }),
  )

  // Sibling UP four-nines link uses green reliability stroke
  expect(drawn().some((p) => p.pathOptions.color === theme.reliability.fourNines)).toBe(true)

  // Active DOWN link keeps blinking crimson halo, blinking crimson stroke, and DOWN pill
  const downHalo = drawn().find((p) => p.className?.includes('link-down-blink-halo'))
  expect(downHalo).toBeDefined()
  expect(downHalo!.pathOptions.color).toBe(theme.alert.down)

  const downStroke = drawn().find((p) => p.className?.includes('link-down-blink-line'))
  expect(downStroke).toBeDefined()
  expect(downStroke!.pathOptions.color).toBe(theme.alert.down)
  expect(downStroke!.pathOptions.color).not.toBe(theme.reliability.fourNines)

  const downMarker = Marker.mock.calls.find((c) => (c[0] as { pane?: string }).pane === 'linkErrors')
  expect(downMarker).toBeDefined()
  const downHtml = String((downMarker![0] as { icon?: { html?: string } }).icon?.html ?? '')
  expect(downHtml).toContain('link-down-blink-pill')
  expect(downHtml).toContain('DOWN')
})

test('test_ArcTooltip_rendersInlineReliabilitySummaryAndMiniBarsWhenAvailable', () => {
  tooltipChildren.length = 0
  Tooltip.mockClear()
  const reliabilityLinks: BackboneLinkReliability[] = [
    mkReliabilityLink({
      id: 'C1',
      cid: 'C1',
      availabilityPct: 99.82,
      grade: 'degraded',
      flaps: 3,
      recentBuckets: [
        { startSec: 1000, endSec: 2000, status: 'up', availabilityPct: 100, upSec: 1000, downSec: 0, maintSec: 0, unknownSec: 0, flaps: 0 },
        { startSec: 2000, endSec: 3000, status: 'degraded', availabilityPct: 99.6, upSec: 996, downSec: 4, maintSec: 0, unknownSec: 0, flaps: 1 },
        { startSec: 3000, endSec: 4000, status: 'down', availabilityPct: 50, upSec: 500, downSec: 500, maintSec: 0, unknownSec: 0, flaps: 2 },
        { startSec: 4000, endSec: 5000, status: 'maint', availabilityPct: null, upSec: 0, downSec: 0, maintSec: 1000, unknownSec: 0, flaps: 0 },
        { startSec: 5000, endSec: 6000, status: 'unknown', availabilityPct: null, upSec: 0, downSec: 0, maintSec: 0, unknownSec: 1000, flaps: 0 },
      ],
    }),
  ]

  renderToStaticMarkup(
    createElement(Layer, {
      lines: circuitLines(SITES, GROUPS),
      live: undefined,
      circles: [],
      reliabilityLinks,
      reliabilityWindow: '30d',
    }),
  )

  expect(tooltipChildren.length).toBeGreaterThan(0)
  const html = renderToStaticMarkup(createElement('div', null, tooltipChildren[0]))
  expect(html).toContain('30d')
  expect(html).toContain('99.82%')
  expect(html).toContain('3 flaps')
  expect(html).toContain('data-bucket-status="up"')
  expect(html).toContain('data-bucket-status="degraded"')
  expect(html).toContain('data-bucket-status="down"')
  expect(html).toContain('data-bucket-status="maint"')
  expect(html).toContain('data-bucket-status="unknown"')
  expect(html).toContain(theme.reliability.fourNines)
  expect(html).toContain(theme.reliability.critical)

  // Without reliabilityLinks, tooltip omits the reliability strip
  tooltipChildren.length = 0
  renderToStaticMarkup(
    createElement(Layer, {
      lines: circuitLines(SITES, GROUPS),
      live: undefined,
      circles: [],
    }),
  )
  const plainHtml = renderToStaticMarkup(createElement('div', null, tooltipChildren[0]))
  expect(plainHtml).not.toContain('data-reliability-strip')
})

test('test_ArcLayer_logicalReliabilityFlappingToSolid_passesExplicitUndefinedDashArrayKey', () => {
  const lines = circuitLines(SITES, GROUPS, {}, { useRoutes: false })

  // First render: 30d window with >= 3 flaps -> dashed stroke
  renderToStaticMarkup(
    createElement(Layer, {
      lines,
      live: undefined,
      circles: [],
      reliabilityShown: true,
      reliabilityLinks: [mkReliabilityLink({ id: 'C1', cid: 'C1', availabilityPct: 99.7, grade: 'degraded', flaps: 4 })],
      reliabilityWindow: '30d',
    }),
  )
  const dashedOpts = drawn()[0]!.pathOptions
  expect(dashedOpts.dashArray).toBe('6 5')

  // Simulate Leaflet's L.Util.setOptions state held on the mounted Polyline instance
  const leafletOptions: Record<string, unknown> = { ...dashedOpts }

  // Second render: switch to 24h window with 0 flaps -> solid stroke must include dashArray: undefined
  Polyline.mockClear()
  renderToStaticMarkup(
    createElement(Layer, {
      lines,
      live: undefined,
      circles: [],
      reliabilityShown: true,
      reliabilityLinks: [mkReliabilityLink({ id: 'C1', cid: 'C1', availabilityPct: 100, grade: 'four-nines', flaps: 0 })],
      reliabilityWindow: '24h',
    }),
  )
  const solidOpts = drawn()[0]!.pathOptions
  expect(Object.hasOwn(solidOpts, 'dashArray')).toBe(true)
  expect(solidOpts.dashArray).toBeUndefined()

  // Applying setStyle(solidOpts) via Leaflet setOptions clears the prior dashArray
  for (const [k, v] of Object.entries(solidOpts)) leafletOptions[k] = v
  expect(leafletOptions.dashArray).toBeUndefined()
})

test('test_ArcLayer_erroringLinkEnteringReliabilityMode_clearsStaleErrorPulseClass', () => {
  const errorLive = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: 5,
        bps: 5e9,
        stale: false,
        dirs: {},
        health: {
          severity: 'crit',
          mtuMismatch: false,
          alerts: ['AMS1-core-01:et-0/0/1 Active errors (13/s)'],
          ends: [
            {
              site: 'AMS1',
              device: 'AMS1-core-01',
              iface: 'et-0/0/1',
              operState: 'UP',
              capacityBps: 100e9,
              rxBps: 2e9,
              txBps: 5e9,
              stale: false,
              rxPps: 100_000,
              txPps: 200_000,
              avgRxPktBytes: 625,
              avgTxPktBytes: 625,
              rxErrors: 4200,
              txErrors: 0,
              rxDiscards: 0,
              txDiscards: 0,
              rxErrorsRate: 12.6,
              txErrorsRate: 0,
              rxDiscardsRate: 0,
              txDiscardsRate: 0,
              carrierTransitions: 1,
              mtu: 9216,
              optic: null,
            },
          ],
        },
      },
    ],
  ])

  renderToStaticMarkup(
    createElement(Layer, {
      lines: circuitLines(SITES, GROUPS),
      live: errorLive,
      liveHidden: true,
      circles: [],
      reliabilityShown: true,
      reliabilityLinks: [mkReliabilityLink({ id: 'C1', cid: 'C1', availabilityPct: 99.99, grade: 'four-nines', flaps: 0 })],
      reliabilityWindow: '7d',
    }),
  )

  const stroke = drawn()[0]!
  expect(stroke.pathOptions.color).toBe(theme.reliability.fourNines)
  expect(stroke.ref).toBeTypeOf('function')

  // Mounted Leaflet SVG path previously had link-error-pulse-line before reliabilityShown toggled on
  const classes = new Set<string>(['link-error-pulse-line'])
  stroke.ref?.({
    getElement: () => ({
      classList: {
        toggle: (cls: string, force?: boolean) => {
          if (force) classes.add(cls)
          else classes.delete(cls)
        },
      },
    }),
  })
  expect(classes.has('link-error-pulse-line')).toBe(false)
})

test('test_ArcLayer_reliabilityModeWithErrorsAndFocus_suppressesNonDownAlertBadgeAndOrangeFocusHalo', () => {
  const errorLive = new Map<string, CircuitLive>([
    [
      'C1',
      {
        pct: 5,
        bps: 5e9,
        stale: false,
        dirs: {},
        health: {
          severity: 'crit',
          mtuMismatch: false,
          alerts: ['AMS1-core-01:et-0/0/1 Active errors (13/s)'],
          ends: [
            {
              site: 'AMS1',
              device: 'AMS1-core-01',
              iface: 'et-0/0/1',
              operState: 'UP',
              capacityBps: 100e9,
              rxBps: 2e9,
              txBps: 5e9,
              stale: false,
              rxPps: 100_000,
              txPps: 200_000,
              avgRxPktBytes: 625,
              avgTxPktBytes: 625,
              rxErrors: 4200,
              txErrors: 0,
              rxDiscards: 0,
              txDiscards: 0,
              rxErrorsRate: 12.6,
              txErrorsRate: 0,
              rxDiscardsRate: 0,
              txDiscardsRate: 0,
              carrierTransitions: 1,
              mtu: 9216,
              optic: null,
            },
          ],
        },
      },
    ],
  ])

  const lines = circuitLines(SITES, GROUPS)
  renderToStaticMarkup(
    createElement(Layer, {
      lines,
      live: errorLive,
      liveHidden: true,
      circles: [],
      focusedKey: lines[0]!.key,
      reliabilityShown: true,
      reliabilityLinks: [mkReliabilityLink({ id: 'C1', cid: 'C1', availabilityPct: 99.99, grade: 'four-nines', flaps: 0 })],
      reliabilityWindow: '7d',
    }),
  )

  // Focus halo uses neutral cyan (#0891b2), NOT orange ERROR_COLOR
  const focusHalo = drawn().find((p) => p.className === 'link-focus-halo')
  expect(focusHalo).toBeDefined()
  expect(focusHalo!.pathOptions.color).toBe('#0891b2')

  // Non-down ⚠ alert badge is suppressed in reliability mode (no overlap with centered reliability pill)
  const htmlMarkers = divIconMock.mock.calls.map((c) => c[0]?.html ?? '')
  expect(htmlMarkers.some((h) => h.includes('⚠'))).toBe(false)
})

// ─────────────────────────────────────────────────────────────────────────────
// Multi-link selection
// ─────────────────────────────────────────────────────────────────────────────

const MULTI = ['01', '02', '03'] as const
const multiLines = () => {
  const nodes = MULTI.flatMap((n) => [mkNode(`AMS1-core-${n}`, 'AMS1'), mkNode(`FRA1-core-${n}`, 'FRA1')])
  const edges = MULTI.map((n, i) =>
    mkEdge(`AMS1-core-${n}`, `FRA1-core-${n}`, { physical: { up: 1, total: 1, label: '' } }, [
      { id: `C${i + 1}`, a: { deviceName: `AMS1-core-${n}`, name: `et-0/0/${i}` }, b: { deviceName: `FRA1-core-${n}`, name: `xe-9/9/${i}` } },
    ]),
  )
  const anchors = new Map<string, [number, number]>(
    MULTI.flatMap((n, i) => [
      [`AMS1-core-${n}`, [52.37 - i * 0.3, 4.89 + i * 0.2]],
      [`FRA1-core-${n}`, [50.11 + i * 0.3, 8.68 - i * 0.2]],
    ] as [string, [number, number]][]),
  )
  const lines = logicalLines({ nodes, edges }, anchors, SITES, [], new Set())
  expect(lines).toHaveLength(3)
  return lines
}
type ClickStrip = { eventHandlers?: { click?: (e: { originalEvent?: Partial<MouseEvent> }) => void } }
const clickStrip = (i: number, mods: Partial<MouseEvent> = {}) =>
  (strips()[i] as ClickStrip).eventHandlers!.click!({ originalEvent: { shiftKey: false, metaKey: false, ctrlKey: false, ...mods } })

test('test_isAdditiveClick_modifiers_true', () => {
  expect(isAdditiveClick({ shiftKey: true, metaKey: false, ctrlKey: false })).toBe(true)
  expect(isAdditiveClick({ shiftKey: false, metaKey: true, ctrlKey: false })).toBe(true)
  expect(isAdditiveClick({ shiftKey: false, metaKey: false, ctrlKey: true })).toBe(true)
  expect(isAdditiveClick({ shiftKey: false, metaKey: false, ctrlKey: false })).toBe(false)
  expect(isAdditiveClick(undefined)).toBe(false)
})

test('test_ArcLayer_severalSelected_emphasizesEachAndFadesRest', () => {
  const lines = multiLines()
  renderToStaticMarkup(createElement(Layer, { lines, live: undefined, circles: [], selectedKeys: [lines[0]!.key, lines[2]!.key] }))
  const d = drawn()
  expect(d).toHaveLength(3)
  expect(d[0]!.pathOptions).toMatchObject({ weight: lines[0]!.weight + 3, opacity: 1 })
  expect(d[1]!.pathOptions).toMatchObject({ weight: lines[1]!.weight, opacity: 0.15 })
  expect(d[2]!.pathOptions).toMatchObject({ weight: lines[2]!.weight + 3, opacity: 1 })
})

test('test_ArcLayer_modifierClick_reportsAdditive', () => {
  const lines = multiLines()
  const onSelectLine = vi.fn()
  renderToStaticMarkup(createElement(Layer, { lines, live: undefined, circles: [], selectedKeys: [lines[1]!.key], onSelectLine }))
  clickStrip(0, { shiftKey: true })
  expect(onSelectLine).toHaveBeenLastCalledWith(lines[0], { additive: true })
  // modifier-click on an already selected line still reports additive (the owner toggles it off)
  clickStrip(1, { metaKey: true })
  expect(onSelectLine).toHaveBeenLastCalledWith(lines[1], { additive: true })
})

test('test_ArcLayer_plainClickOnOnlySelected_clears', () => {
  const lines = multiLines()
  const onSelectLine = vi.fn()
  renderToStaticMarkup(createElement(Layer, { lines, live: undefined, circles: [], selectedKeys: [lines[0]!.key], onSelectLine }))
  clickStrip(0)
  expect(onSelectLine).toHaveBeenCalledTimes(1)
  expect(onSelectLine).toHaveBeenCalledWith(null)
})

test('test_ArcLayer_plainClickWithSeveralSelected_narrowsToClicked', () => {
  const lines = multiLines()
  const onSelectLine = vi.fn()
  renderToStaticMarkup(
    createElement(Layer, { lines, live: undefined, circles: [], selectedKeys: [lines[0]!.key, lines[1]!.key], onSelectLine }),
  )
  clickStrip(0)
  expect(onSelectLine).toHaveBeenCalledWith(lines[0])
})

test('test_ArcLayer_selectedKeyMissingFromLines_doesNotFadeMap', () => {
  const lines = multiLines()
  renderToStaticMarkup(createElement(Layer, { lines, live: undefined, circles: [], selectedKeys: ['gone'] }))
  const d = drawn()
  expect(d.map((p) => p.pathOptions.opacity)).toEqual(lines.map((l) => l.opacity))
  expect(d.map((p) => p.pathOptions.weight)).toEqual(lines.map((l) => l.weight))
})

test('test_ArcLayer_endLabels_onlyWithExactlyOneSelected', () => {
  const lines = multiLines()
  vi.mocked(divIcon).mockClear()
  renderToStaticMarkup(createElement(Layer, { lines, live: undefined, circles: [], selectedKeys: [lines[0]!.key] }))
  expect(vi.mocked(divIcon).mock.calls.map((c) => String(c[0]?.html)).join()).toContain('AMS1-core-01 et-0/0/0')
  vi.mocked(divIcon).mockClear()
  renderToStaticMarkup(createElement(Layer, { lines, live: undefined, circles: [], selectedKeys: [lines[0]!.key, lines[1]!.key] }))
  expect(divIcon).not.toHaveBeenCalled()
})

test('test_effectiveLineStyle_previewOverridesSelectedAndDimsOthers', () => {
  const state = { selected: new Set(['C1']), hovered: null, highlightedKeys: null, hoverSpotlight: false, preview: 'C2' }
  expect(effectiveLineStyle({ key: 'C2', weight: 3, opacity: 0.6 }, state)).toEqual({ weight: 6, opacity: 1 })
  expect(effectiveLineStyle({ key: 'C1', weight: 3, opacity: 0.6 }, state)).toEqual({ weight: 3, opacity: 0.15 })
  expect(effectiveLineStyle({ key: 'C1', weight: 3, opacity: 0.6 }, { ...state, isDown: true })).toEqual({ weight: 3, opacity: 0.35 })
})

const gapLine = () => circuitLines(SITES, GROUPS, { C1: [[52.37, 4.89], [52, 5], [51, 7], [50.11, 8.68]] },
  { sources: { C1: { pointCount: 4, inferred: [{ start: 1, end: 2, kind: 'gap' }], ambiguous: false } } })[0]!

const directionalLive = new Map<string, CircuitLive>([
  ['C1', { pct: 70, bps: 7e9, stale: false, dirs: { AMS1: { bps: 7e9, pct: 70 }, FRA1: { bps: 2e8, pct: 0.2 } } }],
])

test('test_ArcLayer_physicalGap_colorsTheRightHalvesAndRetainsOneHitStrip', () => {
  const line = gapLine()
  renderToStaticMarkup(createElement(ArcLayer, { lines: [line], live: directionalLive, circles: [] }))
  expect(drawn().map(p => [p.pathOptions.color, p.pathOptions.dashArray])).toEqual([
    [utilColor(70), undefined], [utilColor(70), '12 7'], [utilColor(0.2), undefined],
  ])
  expect(strips().map(p => p.positions)).toEqual(line.paths.whole)
})

test.each(['flapping', 'partial', 'stale', 'down'])('test_ArcLayer_%s_outerDashesCannotFillInferredCenter', (state) => {
  const reliabilityShown = state === 'flapping'
  const line = { ...gapLine(), dashed: !reliabilityShown, stale: state === 'stale', igpDown: state === 'down' }
  renderToStaticMarkup(createElement(ArcLayer, { lines: [line], live: directionalLive, circles: [], reliabilityShown,
    reliabilityLinks: [mkReliabilityLink({ grade: 'degraded', availabilityPct: 99.72, flaps: 3 })] }))
  const strokes = drawn().filter(p => !p.className?.includes('halo'))
  const [outer, separator, a, gap, z] = strokes.map(p => p.pathOptions)
  expect(strokes).toHaveLength(5)
  expect(outer).toMatchObject({ dashArray: '6 5', lineCap: 'butt' })
  expect(outer!.weight).toBeGreaterThan(separator!.weight)
  expect(separator!.weight).toBeGreaterThan(gap!.weight)
  expect(separator).toMatchObject({ color: theme.map.background, opacity: 1, dashArray: undefined })
  expect(gap!.dashArray).toBe('12 7')
  expect(a!.dashArray).toBeUndefined()
  expect(z!.dashArray).toBeUndefined()
  if (state === 'down') {
    expect(strokes[3]!.className).toContain('link-down-blink-line')
    expect(gap!.color).toBe(theme.alert.down)
  } else if (state === 'stale') expect(gap!.color).toBe(theme.heatmap.noData)
  else if (reliabilityShown) expect([a!.color, gap!.color, z!.color]).toEqual(Array(3).fill(theme.reliability.degraded))
  else expect(gap!.color).toBe(utilColor(70))
  expect(strips().map(p => p.positions)).toEqual(line.paths.whole)
})

test('test_ArcLayer_unknownPendingError_areDashDotAndOnlyConfirmedFallbackIsDotted', () => {
  const line = gapLine()
  for (const kind of ['unknown', 'pending', 'error', 'fallback'] as const) {
    Polyline.mockClear()
    renderToStaticMarkup(createElement(ArcLayer, { lines: [{ ...line, coverage: { kind } }], live: undefined, circles: [] }))
    expect(drawn()[0]!.pathOptions).toMatchObject({
      dashArray: kind === 'fallback' ? '0.1 11' : '8 10 0.1 10', lineCap: 'round',
    })
  }
})

test('test_ArcLayer_selectedInferredOverSolid_keepsGapsReadableWithoutHealthDashes', () => {
  const line = gapLine()
  const under = { ...line, key: 'other', coverage: undefined }
  renderToStaticMarkup(createElement(ArcLayer, { lines: [under, line], selectedKeys: [line.key], live: undefined, circles: [] }))
  const strokes = drawn()
  expect(strokes.map(p => p.pathOptions.dashArray)).toEqual([undefined, undefined, undefined, '12 7', undefined])
  expect(strokes[1]!.pathOptions).toMatchObject({ color: theme.map.background, opacity: 1 })
  expect(strokes[1]!.pathOptions.weight).toBeGreaterThan(strokes[0]!.pathOptions.weight)
  expect(strips()).toHaveLength(2)
})
