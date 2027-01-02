import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { LogicalGraph, LogicalLayer, LogicalNode } from '@net3d/shared'
import type { Site } from '../hooks/useSites'

const { Polyline, Marker, CircleMarker, hookHarness } = vi.hoisted(() => {
  const hookHarness = {
    active: false,
    stateCursor: 0,
    states: [] as unknown[],
    effectCursor: 0,
    effectDeps: [] as (readonly unknown[] | undefined)[],
    pendingEffects: [] as (() => void)[],
    reset() {
      this.active = false
      this.stateCursor = 0
      this.states = []
      this.effectCursor = 0
      this.effectDeps = []
      this.pendingEffects = []
    },
    flushEffects() {
      const fns = this.pendingEffects
      this.pendingEffects = []
      for (const fn of fns) fn()
    },
  }
  return {
    Polyline: vi.fn((_: Record<string, unknown>) => null),
    Marker: vi.fn((_: Record<string, unknown>) => null),
    CircleMarker: vi.fn((_: Record<string, unknown>) => null),
    hookHarness,
  }
})

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!hookHarness.active) return actual.useState(initial)
      const idx = hookHarness.stateCursor++
      if (idx >= hookHarness.states.length) {
        hookHarness.states.push(typeof initial === 'function' ? (initial as () => unknown)() : initial)
      }
      const setState = (next: unknown) => {
        hookHarness.states[idx] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(hookHarness.states[idx]) : next
      }
      return [hookHarness.states[idx], setState]
    },
    useEffect: (fn: () => void, deps?: readonly unknown[]) => {
      if (hookHarness.active) {
        const idx = hookHarness.effectCursor++
        const prev = hookHarness.effectDeps[idx]
        const changed = !prev || !deps || prev.length !== deps.length || deps.some((d, i) => !Object.is(d, prev[i]))
        if (changed) {
          hookHarness.effectDeps[idx] = deps
          hookHarness.pendingEffects.push(fn)
        }
      }
      return actual.useEffect(fn, deps)
    },
  }
})

const { divIcon } = vi.hoisted(() => ({ divIcon: vi.fn((opts: { html?: string }) => opts) }))
vi.mock('leaflet', () => ({ divIcon }))
vi.mock('./leafletReact', () => ({
  CircleMarker,
  Marker,
  Pane: ({ children }: { children?: React.ReactNode }) => children ?? null,
  Polyline,
  Tooltip: () => null,
  // a real-ish projection: labels must clear the site dots, which all sit at (0,0) otherwise
  useMap: () => ({ getZoom: () => 5, latLngToContainerPoint: ([lat, lng]: [number, number]) => ({ x: lng * 100, y: -lat * 100 }) }),
  useMapEvents: () => null,
}))

import { LogicalArcs } from './LogicalOverlay'

const SITES = [
  { name: 'AMS1', latitude: 52.37, longitude: 4.89 },
  { name: 'FRA1', latitude: 50.11, longitude: 8.68 },
] as Site[]

const router = (id: string, siteName: string): LogicalNode => ({
  id,
  name: id,
  tier: 'remote',
  siteName,
  device: { id: `dev-${id}`, name: id, siteName, roleName: 'router', roleColor: 'cccccc' },
  sid: null,
})

test('test_LogicalArcs_routerEdge_arcRunsBetweenSiteCentres', () => {
  const graph: LogicalGraph = {
    nodes: [router('AMS1-core-01', 'AMS1'), router('FRA1-core-01', 'FRA1')],
    edges: [
      {
        id: 'AMS1-core-01~FRA1-core-01',
        a: 'AMS1-core-01',
        b: 'FRA1-core-01',
        layers: { physical: { up: 1, total: 1, label: '' } },
        members: [],
      },
    ],
  }

  renderToStaticMarkup(
    createElement(LogicalArcs, {
      graph,
      sites: SITES,
      groups: [],
      circuitLive: undefined,
      hidden: new Set<LogicalLayer | 'end'>(),
    }),
  )

  const positions = Polyline.mock.calls[0]![0].positions as [number, number][]
  expect(positions[0]).toEqual([52.37, 4.89])
  expect(positions.at(-1)![0]).toBeCloseTo(50.11, 9)
  expect(positions.at(-1)![1]).toBeCloseTo(8.68, 9)
})

test('test_LogicalArcs_routedCircuit_followsFiberRoute', () => {
  Polyline.mockClear()
  const graph: LogicalGraph = {
    nodes: [router('AMS1-core-01', 'AMS1'), router('FRA1-core-01', 'FRA1')],
    edges: [{
      id: 'AMS1-core-01~FRA1-core-01',
      a: 'AMS1-core-01',
      b: 'FRA1-core-01',
      layers: { physical: { up: 1, total: 1, label: '' } },
      members: [{ id: 'C1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/0' } }],
    }],
  }
  renderToStaticMarkup(
    createElement(LogicalArcs, {
      graph,
      sites: SITES,
      groups: [],
      circuitLive: undefined,
      hidden: new Set<LogicalLayer | 'end'>(),
      routes: { C1: [[52.37, 4.89], [51.5, 6.5], [50.11, 8.68]] },
    }),
  )
  const drawn = Polyline.mock.calls.map(([p]) => p as { positions: [number, number][]; interactive?: boolean }).filter((p) => p.interactive === false)
  expect(drawn.map((p) => p.positions.map(([lat]) => lat))).toEqual([[52.37, 51.5, 50.11]])
})

test('test_LogicalArcs_metric_labelsLinksWithIsisMetric', () => {
  divIcon.mockClear()
  const graph: LogicalGraph = {
    nodes: [router('AMS1-core-01', 'AMS1'), router('FRA1-core-01', 'FRA1')],
    edges: [{
      id: 'AMS1-core-01~FRA1-core-01',
      a: 'AMS1-core-01',
      b: 'FRA1-core-01',
      layers: { isis: { up: 1, total: 1, label: 'L2 UP' } },
      members: [],
      isisMetric: { a: 1000, b: 1000 },
    }],
  }
  renderToStaticMarkup(
    createElement(LogicalArcs, { graph, sites: SITES, groups: [], circuitLive: undefined, hidden: new Set<LogicalLayer | 'end'>(), metric: true }),
  )
  expect(divIcon.mock.calls.some(([o]) => String(o.html).includes('>1000<'))).toBe(true)
})

const PARALLEL_GRAPH: LogicalGraph = {
  nodes: [
    router('AMS1-core-01', 'AMS1'),
    router('AMS1-core-02', 'AMS1'),
    router('FRA1-core-01', 'FRA1'),
    router('FRA1-core-02', 'FRA1'),
  ],
  edges: [
    {
      id: 'AMS1-core-01~FRA1-core-01',
      a: 'AMS1-core-01',
      b: 'FRA1-core-01',
      layers: { physical: { up: 1, total: 1, label: '' }, isis: { up: 1, total: 1, label: 'L2 UP' } },
      members: [{ id: 'C1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/0' } }],
    },
    {
      id: 'AMS1-core-02~FRA1-core-02',
      a: 'AMS1-core-02',
      b: 'FRA1-core-02',
      layers: { physical: { up: 1, total: 1, label: '' }, isis: { up: 1, total: 1, label: 'L2 UP' } },
      members: [{ id: 'C2', a: { deviceName: 'AMS1-core-02', name: 'et-0/0/1' }, b: { deviceName: 'FRA1-core-02', name: 'et-0/0/1' } }],
    },
  ],
}

test('test_LogicalArcs_logicalModeWideZoom_ignoresKmzRoutesAndFansParallelRouterEdges', () => {
  Polyline.mockClear()
  Marker.mockClear()
  CircleMarker.mockClear()

  renderToStaticMarkup(
    createElement(LogicalArcs, {
      graph: PARALLEL_GRAPH,
      sites: SITES,
      groups: [],
      circuitLive: undefined,
      hidden: new Set<LogicalLayer | 'end'>(),
      routes: { C1: [[52.37, 4.89], [51.5, 6.5], [50.11, 8.68]] },
      logicalMode: true,
      zoom: 5,
    }),
  )

  const drawn = Polyline.mock.calls
    .map(([p]) => p as { positions: [number, number][]; interactive?: boolean })
    .filter((p) => p.interactive === false)
  expect(drawn).toHaveLength(2)
  // Curved Bézier (29 points), NOT the 3-point KMZ detour
  expect(drawn[0]!.positions.length).toBeGreaterThan(10)
  expect(drawn[1]!.positions.length).toBeGreaterThan(10)
  // Distinct fanned midpoints
  const mid0 = drawn[0]!.positions[Math.floor(drawn[0]!.positions.length / 2)]!
  const mid1 = drawn[1]!.positions[Math.floor(drawn[1]!.positions.length / 2)]!
  expect(Math.hypot(mid0[0] - mid1[0], mid0[1] - mid1[1])).toBeGreaterThan(0.05)
  // Zero router pod markers at z5
  expect(Marker).not.toHaveBeenCalled()
})

test('test_LogicalArcs_logicalModeRegionalZoom_expandsRouterPodsAndReanchorsCurves', () => {
  Polyline.mockClear()
  Marker.mockClear()
  CircleMarker.mockClear()

  renderToStaticMarkup(
    createElement(LogicalArcs, {
      graph: PARALLEL_GRAPH,
      sites: SITES,
      groups: [],
      circuitLive: undefined,
      hidden: new Set<LogicalLayer | 'end'>(),
      logicalMode: true,
      zoom: 8,
      onSelectSite: vi.fn(),
    }),
  )

  const drawn = Polyline.mock.calls
    .map(([p]) => p as { positions: [number, number][]; interactive?: boolean })
    .filter((p) => p.interactive === false)
  expect(drawn).toHaveLength(2)
  // Endpoints anchored to expanded router pod nodes rather than site centre [52.37, 4.89]
  const start0 = drawn[0]!.positions[0]!
  const start1 = drawn[1]!.positions[0]!
  expect(Math.hypot(start0[0] - 52.37, start0[1] - 4.89)).toBeGreaterThan(0.001)
  expect(Math.hypot(start0[0] - start1[0], start0[1] - start1[1])).toBeGreaterThan(0.001)
  // RouterPodOverlay renders pod halos + site tags + router squares
  expect(CircleMarker).toHaveBeenCalledTimes(2)
  expect(Marker.mock.calls.length).toBeGreaterThanOrEqual(6)
})

test('test_LogicalArcs_zoomOutAndBackIn_clearsStaleRouterHoverAndPinSpotlight', () => {
  hookHarness.reset()
  hookHarness.active = true
  const renderAtZoom = (zoom: number) => {
    Polyline.mockClear()
    Marker.mockClear()
    CircleMarker.mockClear()
    hookHarness.stateCursor = 0
    hookHarness.effectCursor = 0
    renderToStaticMarkup(
      createElement(LogicalArcs, {
        graph: PARALLEL_GRAPH,
        sites: SITES,
        groups: [],
        circuitLive: undefined,
        hidden: new Set<LogicalLayer | 'end'>(),
        logicalMode: true,
        zoom,
        onSelectSite: vi.fn(),
      }),
    )
    hookHarness.flushEffects()
  }

  // 1. At z8, hover and pin a router (simulating mouseover + click)
  renderAtZoom(8)
  const routerMarker = Marker.mock.calls
    .map(([p]) => p as { icon?: { html?: string }; eventHandlers?: { mouseover?: () => void; click?: (e: unknown) => void } })
    .find((p) => String(p.icon?.html ?? '').includes('router-pod-btn'))
  expect(routerMarker).toBeDefined()
  routerMarker!.eventHandlers?.mouseover?.()
  routerMarker!.eventHandlers?.click?.({ originalEvent: { stopPropagation: vi.fn() } })

  // Verify spotlight is active while at z8 (non-incident parallel link dimmed to 0.16)
  renderAtZoom(8)
  const z8Opacities = Polyline.mock.calls
    .map(([p]) => p as { interactive?: boolean; pathOptions: { opacity: number } })
    .filter((p) => p.interactive === false)
    .map((p) => p.pathOptions.opacity)
  expect(z8Opacities).toContain(0.16)

  // 2. Zoom out to z6 (RouterPodOverlay unmounts without mouseout firing), then zoom back in to z8
  renderAtZoom(6)
  renderAtZoom(8)

  const afterOpacities = Polyline.mock.calls
    .map(([p]) => p as { interactive?: boolean; pathOptions: { opacity: number } })
    .filter((p) => p.interactive === false)
    .map((p) => p.pathOptions.opacity)
  // Stale router hover/pin MUST be cleared so neither link is stuck dimmed
  expect(afterOpacities).not.toContain(0.16)
  hookHarness.reset()
})

test('test_LogicalArcs_modifierClick_forwardsAdditiveOpts', () => {
  Polyline.mockClear()
  const onSelectLine = vi.fn()
  renderToStaticMarkup(
    createElement(LogicalArcs, {
      graph: PARALLEL_GRAPH,
      sites: SITES,
      groups: [],
      circuitLive: undefined,
      hidden: new Set<LogicalLayer | 'end'>(),
      selectedKeys: ['AMS1-core-01~FRA1-core-01'],
      onSelectLine,
    }),
  )
  const strips = Polyline.mock.calls
    .map(([p]) => p as { interactive?: boolean; eventHandlers?: { click?: (e: unknown) => void } })
    .filter((p) => p.interactive !== false)
  expect(strips).toHaveLength(2)
  strips[1]!.eventHandlers!.click!({ originalEvent: { shiftKey: true, metaKey: false, ctrlKey: false } })
  expect(onSelectLine).toHaveBeenCalledWith(expect.objectContaining({ key: 'AMS1-core-02~FRA1-core-02' }), { additive: true })
})

const STACK_ROUTE: [number, number][] = [[52.37, 4.89], [51.5, 6.5], [50.11, 8.68]]
const physicalGraph = (): LogicalGraph => ({
  nodes: [1, 2, 3].flatMap((i) => [router(`AMS1-core-0${i}`, 'AMS1'), router(`FRA1-core-0${i}`, 'FRA1')]),
  edges: [1, 2, 3].map((i) => ({
    id: `AMS1-core-0${i}~FRA1-core-0${i}`,
    a: `AMS1-core-0${i}`,
    b: `FRA1-core-0${i}`,
    layers: { physical: { up: 1, total: 1, label: '' } },
    members: i === 3 ? [{ id: 'C1', a: { deviceName: 'AMS1-core-03', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-03', name: 'et-0/0/0' } }] : [],
  })),
})
const physicalArcs = (over: Record<string, unknown> = {}) => {
  Polyline.mockClear()
  renderToStaticMarkup(
    createElement(LogicalArcs, {
      graph: physicalGraph(),
      sites: SITES,
      groups: [],
      circuitLive: undefined,
      hidden: new Set<LogicalLayer | 'end'>(),
      routes: { C1: STACK_ROUTE },
      zoom: 6,
      ...over,
    }),
  )
  return Polyline.mock.calls.map(([p]) => p as { positions: [number, number][]; interactive?: boolean; eventHandlers?: Record<string, unknown> })
}

test('test_LogicalArcs_physicalMode_fansParallelUnroutedArcsAndKeepsKmzRouteExact', () => {
  const drawn = physicalArcs({ logicalMode: false }).filter((p) => p.interactive === false)
  const routed = drawn.filter((p) => p.positions.length === 3)
  const arcs = drawn.filter((p) => p.positions.length > 3)
  expect(routed).toHaveLength(1)
  expect(routed[0]!.positions.map(([lat]) => lat)).toEqual([52.37, 51.5, 50.11])
  expect(arcs).toHaveLength(2)
  const [m1, m2] = arcs.map((p) => p.positions[Math.floor(p.positions.length / 2)]!)
  expect(Math.hypot(m1![0] - m2![0], m1![1] - m2![1])).toBeGreaterThan(0.05)
})

test('test_LogicalArcs_physicalMode_enablesHoverSpotlightAndOverlapPicker', () => {
  const strips = (over: Record<string, unknown>) => physicalArcs(over).filter((p) => p.interactive !== false)
  for (const s of strips({ logicalMode: false })) {
    expect(Object.keys(s.eventHandlers!).sort()).toEqual(['click', 'mousemove', 'mouseout', 'mouseover', 'tooltipopen'])
  }
  for (const s of strips({ logicalMode: true })) {
    expect(s.eventHandlers!.mousemove).toBeUndefined()
    expect(s.eventHandlers!.tooltipopen).toBeUndefined()
  }
})

test('test_LogicalArcs_standalonePhysicalRespectsRouteMetadataAndZoom_logicalIgnoresIt', () => {
  const groups = [{ siteA: 'AMS1', siteZ: 'FRA1', count: 1, circuitIds: ['C1'], maxCommitRate: null,
    circuits: [{ id: '1', cid: 'C1', provider: null, siteA: 'AMS1', siteZ: 'FRA1', commitRate: null, status: 'active', description: null }] }]
  for (const [logicalMode, zoom] of [[false, 3], [false, 12], [true, 3]] as const) {
    Polyline.mockClear()
    renderToStaticMarkup(createElement(LogicalArcs, {
      graph: null, sites: SITES, groups, circuitLive: undefined, hidden: new Set<LogicalLayer | 'end'>(),
      routes: { C1: [[52.37, 4.89], [52, 5], [51, 7], [50.11, 8.68]] },
      routeOptions: { routeStatus: 'success', sources: {
        C1: { pointCount: 4, inferred: [{ start: 1, end: 2, kind: 'gap' }], ambiguous: false },
      } },
      zoom, logicalMode,
    }))
    expect(Polyline.mock.calls.filter(([p]) => p.interactive === false)
      .map(([p]) => (p.pathOptions as { dashArray?: string }).dashArray))
      .toEqual(logicalMode ? [undefined] : [undefined, '12 7', undefined])
  }
})
