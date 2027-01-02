import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, test, vi } from 'vitest'
import type { LogicalGraph, LogicalLayer, LogicalNode } from '@net3d/shared'
import type { Site } from '../hooks/useSites'

interface TrackedEffect {
  deps: readonly unknown[] | undefined
  cleanup: (() => void) | void
}

const {
  CircleMarker,
  MapContainer,
  Marker,
  Pane,
  Polygon,
  Polyline,
  Popup,
  closePopup,
  prefetchSiteMock,
  setMapViewMock,
  passThrough,
  useMapMock,
  effectControl,
  storeState,
} = vi.hoisted(() => {
  const storeState: { backend: string; level: string; mapView: unknown } = {
    backend: 'netbox',
    level: 'map',
    mapView: null,
  }
  const effectControl: {
    active: boolean
    stateActive: boolean
    cursor: number
    stateCursor: number
    states: unknown[]
    records: TrackedEffect[]
    pending: Array<{ idx: number; fn: () => (() => void) | void; deps: readonly unknown[] | undefined }>
  } = {
    active: false,
    stateActive: false,
    cursor: 0,
    stateCursor: 0,
    states: [],
    records: [],
    pending: [],
  }
  return {
    CircleMarker: vi.fn((_: Record<string, unknown>) => null),
    MapContainer: vi.fn(({ children }: { children?: React.ReactNode }) => children ?? null),
    Marker: vi.fn((_: Record<string, unknown>) => null),
    Pane: vi.fn(({ children }: { children?: React.ReactNode; name?: string; style?: Record<string, unknown> }) => children ?? null),
    Polygon: vi.fn((_: Record<string, unknown>) => null),
    Polyline: vi.fn((_: Record<string, unknown>) => null),
    Popup: vi.fn(({ children }: { children?: React.ReactNode }) => children ?? null),
    closePopup: vi.fn(),
    prefetchSiteMock: vi.fn(),
    setMapViewMock: vi.fn(),
    passThrough: ({ children }: { children?: React.ReactNode }) => children ?? null,
    useMapMock: vi.fn((): Record<string, unknown> => ({
      getZoom: () => 6,
      latLngToContainerPoint: () => ({ x: 0, y: 0 }),
      closePopup: vi.fn(),
    })),
    effectControl,
    storeState,
  }
})

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!effectControl.stateActive) return actual.useState(initial)
      const idx = effectControl.stateCursor++
      if (idx >= effectControl.states.length) {
        effectControl.states.push(typeof initial === 'function' ? (initial as () => unknown)() : initial)
      }
      const setState = (next: unknown) => {
        effectControl.states[idx] =
          typeof next === 'function' ? (next as (prev: unknown) => unknown)(effectControl.states[idx]) : next
      }
      return [effectControl.states[idx], setState]
    },
    useEffect: (fn: () => (() => void) | void, deps?: readonly unknown[]) => {
      if (effectControl.active) {
        const idx = effectControl.cursor++
        const prev = effectControl.records[idx]
        const changed =
          !prev ||
          !deps ||
          !prev.deps ||
          deps.length !== prev.deps.length ||
          deps.some((d, i) => !Object.is(d, prev.deps![i]))
        if (changed) {
          effectControl.pending.push({ idx, fn, deps })
        }
      }
      return actual.useEffect(fn, deps)
    },
  }
})

vi.mock('./leafletReact', () => ({
  CircleMarker,
  Marker,
  MapContainer,
  Pane,
  Polygon,
  Polyline,
  Popup,
  TileLayer: () => null,
  Tooltip: () => null,
  useMap: useMapMock,
  useMapEvents: () => null,
}))
vi.mock('leaflet', () => ({ divIcon: (opts: Record<string, unknown>) => opts }))
const { PickerMock } = vi.hoisted(() => ({ PickerMock: vi.fn((_: Record<string, unknown>) => null) }))
vi.mock('./OverlapPathPicker', () => ({ OverlapPathPicker: PickerMock }))
vi.mock('../store/useAppStore', () => ({
  useAppStore: (sel: (s: Record<string, unknown>) => unknown) =>
    sel({
      setMapView: setMapViewMock,
      handleMapSignals: vi.fn(),
      level: storeState.level,
      mapView: storeState.mapView,
      backend: storeState.backend,
    }),
}))
vi.mock('../hooks/useSitePrefetch', () => ({ useSitePrefetch: () => prefetchSiteMock }))

import { areMapLayerPropsEqual, mapHitSizes, MapLayer } from './MapLayer'

function flushEffects() {
  for (const p of effectControl.pending) {
    const prev = effectControl.records[p.idx]
    if (prev && typeof prev.cleanup === 'function') prev.cleanup()
    const cleanup = p.fn()
    effectControl.records[p.idx] = { deps: p.deps, cleanup }
  }
  effectControl.pending = []
}

function unmountEffects() {
  for (const rec of effectControl.records) {
    if (typeof rec.cleanup === 'function') rec.cleanup()
  }
  effectControl.records = []
  effectControl.pending = []
  effectControl.cursor = 0
  effectControl.stateActive = false
  effectControl.stateCursor = 0
  effectControl.states = []
}

beforeEach(() => {
  CircleMarker.mockClear()
  MapContainer.mockClear()
  Marker.mockClear()
  Pane.mockClear()
  Polygon.mockClear()
  Polyline.mockClear()
  Popup.mockClear()
  closePopup.mockClear()
  prefetchSiteMock.mockClear()
  setMapViewMock.mockClear()
  useMapMock.mockReset()
  useMapMock.mockImplementation(() => ({
    getZoom: () => 6,
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
    closePopup,
  }))
  effectControl.active = false
  effectControl.stateActive = false
  effectControl.cursor = 0
  effectControl.stateCursor = 0
  effectControl.states = []
  effectControl.records = []
  effectControl.pending = []
  storeState.backend = 'netbox'
  storeState.level = 'map'
  storeState.mapView = null
})

const router = (id: string, siteName: string): LogicalNode => ({
  id,
  name: id,
  tier: 'remote',
  siteName,
  device: { id: `dev-${id}`, name: id, siteName, roleName: 'router', roleColor: 'cccccc' },
  sid: null,
})

test('test_MapLayer_logicalMode_sitesArePlainDotsWithoutRouterIcons', () => {
  const sites = [
    { name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' },
    { name: 'FRA1', latitude: 50.11, longitude: 8.68, role: 'pop' },
  ] as Site[]
  const graph: LogicalGraph = {
    nodes: [router('AMS1-core-01', 'AMS1'), router('AMS1-core-02', 'AMS1'), router('FRA1-core-01', 'FRA1')],
    edges: [],
  }

  renderToStaticMarkup(
    createElement(MapLayer, {
      sites,
      circuitGroups: [],
      circuitLive: undefined,
      onSiteSelect: vi.fn(),
      logical: true,
      graph,
      hidden: new Set<LogicalLayer | 'end'>(),
    }),
  )

  // No router-stack icon (with its hostname label) is drawn for any site.
  expect(Marker).not.toHaveBeenCalled()
  // Every site gets the same visual dot as the physical map.
  const dots = CircleMarker.mock.calls.map(([p]) => p).filter((p) => p.interactive === false)
  expect(dots.map((p) => p.center)).toEqual([
    [52.37, 4.89],
    [50.11, 8.68],
  ])
})

test('test_MapLayer_physicalModeWithGraph_drawsBackboneLayersAlongRoutes', () => {
  // one merged map: the Physical | Logical switch no longer changes what the map draws
  Polyline.mockClear()
  const sites = [
    { name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' },
    { name: 'FRA1', latitude: 50.11, longitude: 8.68, role: 'pop' },
  ] as Site[]
  const graph: LogicalGraph = {
    nodes: [router('AMS1-core-01', 'AMS1'), router('FRA1-core-01', 'FRA1')],
    edges: [{
      id: 'AMS1-core-01~FRA1-core-01',
      a: 'AMS1-core-01',
      b: 'FRA1-core-01',
      layers: { isis: { up: 0, total: 1, label: 'L2 DOWN' } },
      members: [{ id: 'C1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/0' } }],
    }],
  }
  const route: [number, number][] = [[52.37, 4.89], [51.5, 6.5], [50.11, 8.68]]

  renderToStaticMarkup(
    createElement(MapLayer, {
      sites,
      circuitGroups: [],
      circuitLive: undefined,
      circuitRoutes: { C1: route },
      onSiteSelect: vi.fn(),
      logical: false,
      graph,
      hidden: new Set<LogicalLayer | 'end'>(),
    }),
  )

  const drawn = Polyline.mock.calls.map(([p]) => p as { positions: [number, number][]; className?: string; interactive?: boolean; pathOptions: { dashArray?: string } })
    .filter((p) => p.interactive === false)
  // Down IS-IS adjacency draws a blinking red halo plus the dashed backbone stroke along the fiber
  expect(drawn.some((p) => p.className?.includes('link-down-blink-halo'))).toBe(true)
  const mainStroke = drawn.filter((p) => !p.className?.includes('link-down-blink-halo'))
  expect(mainStroke).toHaveLength(1)
  expect(mainStroke[0]!.className).toContain('lv-arc') // a backbone line, with its IS-IS state
  expect(mainStroke[0]!.className).toContain('link-down-blink-line')
  expect(mainStroke[0]!.pathOptions.dashArray).toBeDefined() // adjacency down
  expect(mainStroke[0]!.positions.map(([lat]) => lat)).toEqual([52.37, 51.5, 50.11]) // along the fiber
})

test('test_MapFocusController_fliesToBoundsWithSafeMaxZoomAndPadding', () => {
  const flyToBounds = vi.fn()
  const mapObj = {
    getZoom: () => 6,
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
    fitBounds: vi.fn(),
    setView: vi.fn(),
    flyToBounds,
  }
  useMapMock.mockImplementation(() => mapObj)
  effectControl.active = true

  const sites = [
    { id: '1', name: 'DC1', latitude: 48.86, longitude: 2.35, role: 'pop' },
    { id: '2', name: 'FRA2', latitude: 50.11, longitude: 8.68, role: 'pop' },
  ] as Site[]

  const renderFocus = (focusRequest: { seq: number; bounds: [[number, number], [number, number]]; maxZoom: number; paddingLeft: number; paddingRight: number } | null) => {
    effectControl.cursor = 0
    renderToStaticMarkup(
      createElement(MapLayer, {
        sites,
        circuitGroups: [],
        circuitLive: undefined,
        onSiteSelect: vi.fn(),
        logical: false,
        graph: null,
        hidden: new Set<LogicalLayer | 'end'>(),
        focusRequest,
      }),
    )
    flushEffects()
  }

  renderFocus({
    seq: 1,
    bounds: [
      [48.8, 2.3],
      [50.1, 8.6],
    ],
    maxZoom: 11,
    paddingLeft: 240,
    paddingRight: 356,
  })
  expect(flyToBounds).toHaveBeenCalledTimes(1)
  expect(flyToBounds).toHaveBeenLastCalledWith(
    [
      [48.8, 2.3],
      [50.1, 8.6],
    ],
    {
      paddingTopLeft: [240, 72],
      paddingBottomRight: [356, 64],
      maxZoom: 11,
      duration: 0.75,
    },
  )

  // Incrementing seq with same bounds re-triggers flyToBounds
  renderFocus({
    seq: 2,
    bounds: [
      [48.8, 2.3],
      [50.1, 8.6],
    ],
    maxZoom: 11,
    paddingLeft: 240,
    paddingRight: 356,
  })
  expect(flyToBounds).toHaveBeenCalledTimes(2)

  // Excessive maxZoom is clamped to 11 (< mapEnterZoom 14)
  renderFocus({
    seq: 3,
    bounds: [
      [48.86, 2.35],
      [48.86, 2.35],
    ],
    maxZoom: 16,
    paddingLeft: 60,
    paddingRight: 356,
  })
  expect(flyToBounds).toHaveBeenCalledTimes(3)
  expect(flyToBounds.mock.calls[2]![1].maxZoom).toBe(11)

  unmountEffects()
})

test('test_MapFocusController_narrowViewport_clampsPaddingToPreventNaNZoom', () => {
  const flyToBounds = vi.fn()
  useMapMock.mockReturnValue({
    getZoom: () => 6,
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
    getSize: () => ({ x: 520, y: 360 }),
    fitBounds: vi.fn(),
    flyToBounds,
  })
  effectControl.active = true
  effectControl.cursor = 0
  effectControl.records = []
  effectControl.pending = []

  const sites = [
    { id: '1', name: 'DC1', latitude: 48.86, longitude: 2.35, role: 'pop' },
    { id: '2', name: 'FRA2', latitude: 50.11, longitude: 8.68, role: 'pop' },
  ] as Site[]

  renderToStaticMarkup(
    createElement(MapLayer, {
      sites,
      circuitGroups: [],
      circuitLive: undefined,
      onSiteSelect: vi.fn(),
      logical: false,
      graph: null,
      hidden: new Set<LogicalLayer | 'end'>(),
      focusRequest: {
        seq: 1,
        bounds: [
          [48.8, 2.3],
          [50.1, 8.6],
        ],
        maxZoom: 11,
        paddingLeft: 236,
        paddingRight: 466,
      },
    }),
  )
  flushEffects()

  expect(flyToBounds).toHaveBeenCalledTimes(1)
  const opts = flyToBounds.mock.calls[0]![1] as {
    paddingTopLeft: [number, number]
    paddingBottomRight: [number, number]
  }
  expect(opts.paddingTopLeft[0] + opts.paddingBottomRight[0]).toBeLessThanOrEqual(400)
  expect(opts.paddingTopLeft[1] + opts.paddingBottomRight[1]).toBeLessThanOrEqual(280)

  unmountEffects()
})

test('test_MapLayer_logicalModeWideZoom_addsLogicalClassAndDrawsMultiRouterRingWithoutKmz', () => {
  useMapMock.mockImplementation(() => ({
    getZoom: () => 6,
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
  }))
  const sites = [
    { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' },
    { id: '2', name: 'FRA1', latitude: 50.11, longitude: 8.68, role: 'pop' },
  ] as Site[]
  const graph: LogicalGraph = {
    nodes: [router('AMS1-core-01', 'AMS1'), router('AMS1-core-02', 'AMS1'), router('FRA1-core-01', 'FRA1')],
    edges: [
      {
        id: 'AMS1-core-01~FRA1-core-01',
        a: 'AMS1-core-01',
        b: 'FRA1-core-01',
        layers: { physical: { up: 1, total: 1, label: '' } },
        members: [{ id: 'C1', a: { deviceName: 'AMS1-core-01', name: 'et-0/0/0' }, b: { deviceName: 'FRA1-core-01', name: 'et-0/0/0' } }],
      },
      {
        id: 'AMS1-core-02~FRA1-core-01',
        a: 'AMS1-core-02',
        b: 'FRA1-core-01',
        layers: { physical: { up: 1, total: 1, label: '' } },
        members: [],
      },
    ],
  }
  const kmzRoute: [number, number][] = [[52.37, 4.89], [51.5, 6.5], [50.11, 8.68]]

  renderToStaticMarkup(
    createElement(MapLayer, {
      sites,
      circuitGroups: [],
      circuitLive: undefined,
      circuitRoutes: { C1: kmzRoute },
      onSiteSelect: vi.fn(),
      logical: true,
      graph,
      hidden: new Set<LogicalLayer | 'end'>(),
    }),
  )

  const containerProps = MapContainer.mock.calls[0]![0] as { className?: string }
  expect(containerProps.className).toBe('map-logical-mode')

  // Curves ignore the 3-point KMZ detour
  const drawn = Polyline.mock.calls
    .map(([p]) => p as { positions: [number, number][]; interactive?: boolean })
    .filter((p) => p.interactive === false)
  expect(drawn).toHaveLength(2)
  expect(drawn.every((p) => p.positions.length > 10)).toBe(true)

  // Wide zoom: zero router pod markers, but AMS1 gets a dashed multi-router ring
  expect(Marker).not.toHaveBeenCalled()
  const rings = CircleMarker.mock.calls
    .map(([p]) => p as { center: [number, number]; radius: number; interactive?: boolean; pathOptions?: { dashArray?: string } })
    .filter((p) => p.interactive === false && Boolean(p.pathOptions?.dashArray))
  expect(rings).toHaveLength(1)
  expect(rings[0]!.center).toEqual([52.37, 4.89])
})

test('test_MapLayer_logicalModeRegionalZoom_suppressesPoddedPlainDotAndMountsRouterPods', () => {
  useMapMock.mockImplementation(() => ({
    getZoom: () => 8,
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
  }))
  const sites = [
    { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' },
    { id: '2', name: 'FRA1', latitude: 50.11, longitude: 8.68, role: 'pop' },
  ] as Site[]
  const graph: LogicalGraph = {
    nodes: [router('AMS1-core-01', 'AMS1'), router('AMS1-core-02', 'AMS1'), router('FRA1-core-01', 'FRA1')],
    edges: [
      { id: 'AMS1-core-01~FRA1-core-01', a: 'AMS1-core-01', b: 'FRA1-core-01', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
      { id: 'AMS1-core-02~FRA1-core-01', a: 'AMS1-core-02', b: 'FRA1-core-01', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
    ],
  }

  renderToStaticMarkup(
    createElement(MapLayer, {
      sites,
      circuitGroups: [],
      circuitLive: undefined,
      onSiteSelect: vi.fn(),
      logical: true,
      graph,
      hidden: new Set<LogicalLayer | 'end'>(),
    }),
  )

  // AMS1's plain radius-7 dot is suppressed; FRA1 (1 router) keeps its plain radius-7 dot
  const plainDots = CircleMarker.mock.calls
    .map(([p]) => p as { center: [number, number]; radius: number; interactive?: boolean })
    .filter((p) => p.interactive === false && p.radius === 7)
  expect(plainDots.map((d) => d.center)).toEqual([[50.11, 8.68]])

  // AMS1 renders as pod halo + router markers
  expect(Marker.mock.calls.length).toBeGreaterThanOrEqual(3)
})

test('test_MapLayer_physicalMode_unchangedWithKmzRoutes', () => {
  const sites = [
    { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' },
    { id: '2', name: 'FRA1', latitude: 50.11, longitude: 8.68, role: 'pop' },
  ] as Site[]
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
  const route: [number, number][] = [[52.37, 4.89], [51.5, 6.5], [50.11, 8.68]]

  renderToStaticMarkup(
    createElement(MapLayer, {
      sites,
      circuitGroups: [],
      circuitLive: undefined,
      circuitRoutes: { C1: route },
      onSiteSelect: vi.fn(),
      logical: false,
      graph,
      hidden: new Set<LogicalLayer | 'end'>(),
    }),
  )

  const containerProps = MapContainer.mock.calls[0]![0] as { className?: string }
  expect(containerProps.className).toBeUndefined()
  const drawn = Polyline.mock.calls
    .map(([p]) => p as { positions: [number, number][]; interactive?: boolean })
    .filter((p) => p.interactive === false)
  expect(drawn[0]!.positions.map(([lat]) => lat)).toEqual([52.37, 51.5, 50.11])
})

test('test_MapLayer_logicalModeToggle_updatesContainerClassAndSyncsFitToSitesZoom', () => {
  const classes = new Set<string>()
  const fakeContainer = {
    classList: {
      toggle: (name: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name)
          else classes.add(name)
        } else if (force) {
          classes.add(name)
        } else {
          classes.delete(name)
        }
      },
      remove: (name: string) => classes.delete(name),
      contains: (name: string) => classes.has(name),
    },
    style: { cursor: '' },
  }
  let currentZoom = 3
  const fitBounds = vi.fn(() => {
    // Simulate Leaflet changing zoom during FitToSites before parent listeners mount
    currentZoom = 8
  })
  const mapObj = {
    getZoom: () => currentZoom,
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
    fitBounds,
    setView: vi.fn(),
    getContainer: () => fakeContainer,
  }
  useMapMock.mockImplementation(() => mapObj)
  effectControl.active = true

  const sites = [
    { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' },
    { id: '2', name: 'FRA1', latitude: 50.11, longitude: 8.68, role: 'pop' },
  ] as Site[]
  const renderWithLogical = (logical: boolean) => {
    effectControl.cursor = 0
    const html = renderToStaticMarkup(
      createElement(MapLayer, {
        sites,
        circuitGroups: [],
        circuitLive: undefined,
        onSiteSelect: vi.fn(),
        logical,
        graph: null,
        hidden: new Set<LogicalLayer | 'end'>(),
      }),
    )
    flushEffects()
    return html
  }

  // Initial mount in Physical mode: class absent, FitToSites updates zoom to 8
  renderWithLogical(false)
  expect(fakeContainer.classList.contains('map-logical-mode')).toBe(false)
  expect(fitBounds).toHaveBeenCalledTimes(1)

  // Toggle to Logical mode on an already-mounted MapContainer: class added to Leaflet container DOM
  renderWithLogical(true)
  expect(fakeContainer.classList.contains('map-logical-mode')).toBe(true)

  // Toggle back to Physical mode: class removed
  renderWithLogical(false)
  expect(fakeContainer.classList.contains('map-logical-mode')).toBe(false)

  // Unmount in Logical mode: class cleaned up
  renderWithLogical(true)
  expect(fakeContainer.classList.contains('map-logical-mode')).toBe(true)
  unmountEffects()
  expect(fakeContainer.classList.contains('map-logical-mode')).toBe(false)
})

test('test_fitToSites_backgroundSitesRefetch_doesNotRefitMap', () => {
  const fitBounds = vi.fn()
  const mapObj = {
    getZoom: () => 6,
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
    fitBounds,
    setView: vi.fn(),
  }
  useMapMock.mockImplementation(() => mapObj)
  effectControl.active = true

  const renderSites = (sites: Site[]) => {
    effectControl.cursor = 0
    renderToStaticMarkup(
      createElement(MapLayer, {
        sites,
        circuitGroups: [],
        circuitLive: undefined,
        onSiteSelect: vi.fn(),
        logical: false,
        graph: null,
        hidden: new Set<LogicalLayer | 'end'>(),
      }),
    )
    flushEffects()
  }

  // Initial render with empty sites does not fit
  renderSites([])
  expect(fitBounds).toHaveBeenCalledTimes(0)

  // First non-empty sites fits once
  renderSites([
    { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' } as Site,
    { id: '2', name: 'FRA1', latitude: 50.11, longitude: 8.68, role: 'pop' } as Site,
  ])
  expect(fitBounds).toHaveBeenCalledTimes(1)

  // Background 60s refresh returns a brand-new sites array reference: must NOT refit the map
  renderSites([
    { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' } as Site,
    { id: '2', name: 'FRA1', latitude: 50.11, longitude: 8.68, role: 'pop' } as Site,
  ])
  expect(fitBounds).toHaveBeenCalledTimes(1)
  unmountEffects()
})

test('test_fitToSites_backendSwitch_refitsMapOnce', () => {
  const fitBounds = vi.fn()
  const mapObj = {
    getZoom: () => 6,
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
    fitBounds,
    setView: vi.fn(),
  }
  useMapMock.mockImplementation(() => mapObj)
  effectControl.active = true

  const renderSites = (sites: Site[]) => {
    effectControl.cursor = 0
    renderToStaticMarkup(
      createElement(MapLayer, {
        sites,
        circuitGroups: [],
        circuitLive: undefined,
        onSiteSelect: vi.fn(),
        logical: false,
        graph: null,
        hidden: new Set<LogicalLayer | 'end'>(),
      }),
    )
    flushEffects()
  }

  const netboxSites = [
    { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' } as Site,
  ]
  renderSites(netboxSites)
  expect(fitBounds).toHaveBeenCalledTimes(1)

  // Switch backend -> refits once for the new backend
  storeState.backend = 'infrahub'
  renderSites([
    { id: '2', name: 'DC1', latitude: 48.86, longitude: 2.35, role: 'pop' } as Site,
  ])
  expect(fitBounds).toHaveBeenCalledTimes(2)

  // Background refresh on the new backend does NOT refit again
  renderSites([
    { id: '2', name: 'DC1', latitude: 48.86, longitude: 2.35, role: 'pop' } as Site,
  ])
  expect(fitBounds).toHaveBeenCalledTimes(2)
  unmountEffects()
})

test('test_mapLayerMemo_whileHidden_skipsReconciliationOnTelemetryPoll', () => {
  const sites = [{ id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' }] as Site[]
  const baseProps = {
    sites,
    circuitGroups: [],
    circuitLive: new Map(),
    onSiteSelect: vi.fn(),
    logical: false,
    graph: null,
    hidden: new Set<LogicalLayer | 'end'>(),
    mapHidden: true,
  }
  const updatedPollProps = {
    ...baseProps,
    circuitLive: new Map([['cid-1', { pct: 42, bps: 10e9, stale: false }]]),
  }
  // Both renders occluded -> comparator returns true (skips React reconciliation completely)
  expect(areMapLayerPropsEqual(baseProps, updatedPollProps)).toBe(true)

  // Becoming visible -> comparator returns false so latest props render immediately
  expect(areMapLayerPropsEqual(baseProps, { ...updatedPollProps, mapHidden: false })).toBe(false)

  // Visible telemetry poll -> comparator returns false so map updates normally
  expect(
    areMapLayerPropsEqual(
      { ...baseProps, mapHidden: false },
      { ...updatedPollProps, mapHidden: false },
    ),
  ).toBe(false)
})

test('test_MapLegend_reliabilityModeRendersReliabilityLegendInsteadOfUtilLegend', () => {
  const sites = [
    { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' },
    { id: '2', name: 'FRA1', latitude: 50.11, longitude: 8.68, role: 'pop' },
  ] as Site[]
  const live = new Map([['C1', { pct: 12, bps: 12e9, stale: false }]])

  const normalHtml = renderToStaticMarkup(
    createElement(MapLayer, {
      sites,
      circuitGroups: [],
      circuitLive: live,
      onSiteSelect: vi.fn(),
      logical: false,
      graph: null,
      hidden: new Set<LogicalLayer | 'end'>(),
      reliabilityShown: false,
    }),
  )
  expect(normalHtml).toContain('0.01')
  expect(normalHtml).toContain('100 %')
  expect(normalHtml).not.toContain('≥99.99%')

  const reliabilityHtml = renderToStaticMarkup(
    createElement(MapLayer, {
      sites,
      circuitGroups: [],
      circuitLive: live,
      onSiteSelect: vi.fn(),
      logical: false,
      graph: null,
      hidden: new Set<LogicalLayer | 'end'>(),
      reliabilityShown: true,
      reliabilityWindow: '30d',
    }),
  )
  expect(reliabilityHtml).toContain('30d')
  expect(reliabilityHtml).toContain('≥99.99%')
  expect(reliabilityHtml).toContain('≥99.9%')
  expect(reliabilityHtml).toContain('≥99.5%')
  expect(reliabilityHtml).toContain('≥99.0%')
  expect(reliabilityHtml).toContain('&lt;99.0%')
  expect(reliabilityHtml).toContain('dashed = ≥3 flaps')
  expect(reliabilityHtml).toContain('grey = no IS-IS')
  expect(reliabilityHtml).not.toContain('0.01')
  expect(reliabilityHtml).not.toContain('100 %')
  expect(reliabilityHtml).not.toContain('each half: traffic leaving its site')
})

test('test_mapLayer_logicalWithoutGraph_ignoresCircuitRoutesAndHidesPodLegend', () => {
  useMapMock.mockImplementation(() => ({
    getZoom: () => 9,
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
    fitBounds: vi.fn(),
    setView: vi.fn(),
  }))
  effectControl.active = true
  effectControl.stateActive = true

  const sites = [
    { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' },
    { id: '2', name: 'FRA1', latitude: 50.11, longitude: 8.68, role: 'pop' },
  ] as Site[]
  const circuitGroups = [
    {
      siteA: 'AMS1',
      siteZ: 'FRA1',
      count: 1,
      circuitIds: ['1'],
      circuits: [
        {
          id: '1',
          cid: 'C1',
          provider: 'Telia',
          siteA: 'AMS1',
          siteZ: 'FRA1',
          commitRate: 100000000,
          status: 'active',
          description: null,
        },
      ],
      maxCommitRate: 100000000,
    },
  ]
  const kmzRoute: [number, number][] = [
    [52.37, 4.89],
    [51.99, 6.77],
    [50.11, 8.68],
  ]

  const renderAtZoom9 = () => {
    effectControl.cursor = 0
    effectControl.stateCursor = 0
    const html = renderToStaticMarkup(
      createElement(MapLayer, {
        sites,
        circuitGroups,
        circuitLive: undefined,
        circuitRoutes: { C1: kmzRoute },
        onSiteSelect: vi.fn(),
        logical: true,
        graph: null,
        hidden: new Set<LogicalLayer | 'end'>(),
      }),
    )
    flushEffects()
    return html
  }

  // First render syncs zoom=9 via MapSceneContent useEffect -> setZoom(9); second render reflects zoom=9 in MapLegend
  renderAtZoom9()
  Polyline.mockClear()
  const html = renderAtZoom9()

  const drawnPositions = Polyline.mock.calls
    .map(([p]) => (p as { positions?: [number, number][] }).positions ?? [])
  expect(drawnPositions.length).toBeGreaterThan(0)
  for (const pts of drawnPositions) {
    expect(pts.some(([lat, lng]) => lat === 51.99 && lng === 6.77)).toBe(false)
  }
  expect(html).not.toContain('Router node (core / edge)')

  unmountEffects()
})

test('test_MapLayer_physicalMode_forwardsOverlapKeysFromOnSelectLinkKey', () => {
  const sites = [
    { id: '1', name: 'AMS1', latitude: 52.37, longitude: 4.89, role: 'pop' },
    { id: '2', name: 'FRA1', latitude: 50.11, longitude: 8.68, role: 'pop' },
  ] as Site[]
  const member = (id: string, i: number) => ({ id, a: { deviceName: `AMS1-core-0${i}`, name: 'et-0/0/0' }, b: { deviceName: `FRA1-core-0${i}`, name: 'et-0/0/0' } })
  const graph: LogicalGraph = {
    nodes: [router('AMS1-core-01', 'AMS1'), router('FRA1-core-01', 'FRA1'), router('AMS1-core-02', 'AMS1'), router('FRA1-core-02', 'FRA1')],
    edges: [1, 2].map((i) => ({
      id: `AMS1-core-0${i}~FRA1-core-0${i}`,
      a: `AMS1-core-0${i}`,
      b: `FRA1-core-0${i}`,
      layers: { physical: { up: 1, total: 1, label: '' } },
      members: [member(`C${i}`, i)],
    })),
  }
  const route: [number, number][] = [[52.37, 4.89], [51.5, 6.5], [50.11, 8.68]]
  const onSelectLinkKey = vi.fn()
  const el = createElement(MapLayer, {
    sites,
    circuitGroups: [],
    circuitLive: undefined,
    circuitRoutes: { C1: route, C2: route },
    onSiteSelect: vi.fn(),
    onSelectLinkKey,
    logical: false,
    graph,
    hidden: new Set<LogicalLayer | 'end'>(),
  })
  effectControl.states = []
  effectControl.stateActive = true
  try {
    const rerender = () => {
      effectControl.stateCursor = 0
      Polyline.mockClear()
      PickerMock.mockClear()
      renderToStaticMarkup(el)
    }
    rerender()
    const strips = Polyline.mock.calls
      .map(([p]) => p as { interactive?: boolean; eventHandlers?: { click?: (e: unknown) => void } })
      .filter((p) => p.interactive !== false && p.eventHandlers?.click)
    expect(strips).toHaveLength(2)
    strips[0]!.eventHandlers!.click!({ latlng: { lat: 51.5, lng: 6.5 }, target: {} })
    expect(onSelectLinkKey).not.toHaveBeenCalled()
    rerender()
    const picker = PickerMock.mock.calls.at(-1)![0] as { rows: { key: string; line: unknown }[]; onSelect: (l: unknown) => void }
    const keys = picker.rows.map((r) => r.key)
    expect(keys).toEqual(['AMS1-core-01~FRA1-core-01#C1', 'AMS1-core-02~FRA1-core-02#C2'])
    picker.onSelect(picker.rows[1]!.line)
    expect(onSelectLinkKey).toHaveBeenCalledWith('AMS1-core-02~FRA1-core-02#C2', { overlapKeys: keys })
  } finally {
    effectControl.stateActive = false
    effectControl.states = []
  }
})

test('test_MapLayer_mapContainer_boxZoomDisabledSoShiftClickTogglesLinks', () => {
  MapContainer.mockClear()
  renderToStaticMarkup(
    createElement(MapLayer, {
      sites: [],
      circuitGroups: [],
      circuitLive: undefined,
      onSiteSelect: vi.fn(),
      logical: false,
      graph: null,
      hidden: new Set<LogicalLayer | 'end'>(),
    }),
  )
  // Leaflet box-zoom starts on Shift+mousedown and the first mousemove, then swallows the link click
  const containerProps = MapContainer.mock.calls[0]![0] as { boxZoom?: boolean }
  expect(containerProps.boxZoom).toBe(false)
})

const stackedSites = [
  { id: '1', name: 'ORY', latitude: 48.8566, longitude: 2.3522, role: 'pop' },
  { id: '2', name: 'DC1', latitude: 48.8566, longitude: 2.3522, role: 'pop' },
] as Site[]

function renderStacked(extra: Record<string, unknown> = {}) {
  const onSiteSelect = vi.fn()
  renderToStaticMarkup(
    createElement(MapLayer, {
      sites: stackedSites,
      circuitGroups: [],
      circuitLive: undefined,
      onSiteSelect,
      logical: false,
      graph: null,
      hidden: new Set<LogicalLayer | 'end'>(),
      ...extra,
    }),
  )
  const hitCircles = CircleMarker.mock.calls.map(([p]) => p).filter((p) => p.interactive !== false)
  // The CircleMarker mock renders nothing, so read the Popup element and its chooser child from the hit circles' children.
  type El = { type: unknown; props: { children?: unknown } }
  const chooser = hitCircles
    .flatMap((p) => [p.children].flat() as El[])
    .filter((el) => el?.type === Popup)
    .map((el) => (el.props.children as { props: { names: string[]; onChoose: (name: string) => void; onHover?: (name: string) => void } }).props)
  return { onSiteSelect, hitCircles, chooser }
}

test('test_MapLayer_stackedSites_clickOpensChooserAndChoiceOpensSite', () => {
  const { onSiteSelect, hitCircles, chooser } = renderStacked()

  expect(hitCircles).toHaveLength(1)
  expect((hitCircles[0]!.eventHandlers as { click?: unknown } | undefined)?.click).toBeUndefined()
  expect(chooser).toHaveLength(1)
  expect(chooser[0]!.names).toEqual(['ORY', 'DC1'])

  chooser[0]!.onChoose('DC1')
  expect(closePopup).toHaveBeenCalledTimes(1)
  expect(onSiteSelect).toHaveBeenCalledWith('DC1')
  expect(setMapViewMock).toHaveBeenCalledWith({ center: [48.8566, 2.3522], zoom: 13 })
})

test('test_MapLayer_stackedSites_chooserPopup_rendersInPopupPane', () => {
  const { hitCircles } = renderStacked()

  // Inside <Pane name="sites"> the popup would inherit that pane and sit under the marker-pane pills.
  const popups = hitCircles.flatMap((p) => [p.children].flat() as Array<{ type: unknown; props: Record<string, unknown> }>).filter((el) => el?.type === Popup)
  expect(popups).toHaveLength(1)
  expect(popups[0]!.props.pane).toBe('popupPane')
})

test('test_MapLayer_stackedSites_chooserHover_prefetchesThatSiteOnly', () => {
  const { chooser } = renderStacked()

  expect(prefetchSiteMock).not.toHaveBeenCalled()
  chooser[0]!.onHover?.('ORY')
  expect(prefetchSiteMock).toHaveBeenCalledTimes(1)
  expect(prefetchSiteMock).toHaveBeenCalledWith('ORY')
})

test('test_MapLayer_logicalPodZoom_absorbedSiteNotInAnyStack', () => {
  useMapMock.mockImplementation(() => ({
    getZoom: () => 8,
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
    closePopup,
  }))
  const sites = [...stackedSites, { id: '3', name: 'AMS', latitude: 52.3, longitude: 4.9, role: 'pop' }] as Site[]
  const graph: LogicalGraph = {
    nodes: [router('ory-core-1', 'ORY'), router('ory-pe-1', 'ORY'), router('ams-core-1', 'AMS')],
    edges: [
      { id: 'ory-core-1~ams-core-1', a: 'ory-core-1', b: 'ams-core-1', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
      { id: 'ory-pe-1~ams-core-1', a: 'ory-pe-1', b: 'ams-core-1', layers: { isis: { up: 1, total: 1, label: 'L2 UP' } }, members: [] },
    ],
  }
  const { hitCircles, chooser } = renderStacked({ sites, logical: true, graph })

  // DC1 belongs to ORY's pod tag: it has no site hit circle and no stack list.
  const siteHits = hitCircles.filter((p) => p.radius === 16)
  expect(siteHits.map((p) => p.center)).toEqual([[52.3, 4.9]])
  expect(chooser).toHaveLength(0)
})

test('test_MapLayer_physicalWithGraph_reusesPreparedRoutesAndOnlyExplainsShownPatterns', async () => {
  const { circuitLines } = await import('./arcLines')
  const sites = [{ name: 'A', latitude: 0, longitude: 1 }, { name: 'Z', latitude: 0, longitude: 4 }] as Site[]
  const c = { id: '1', cid: 'C1', siteA: 'A', siteZ: 'Z', provider: null, status: 'active', description: null, commitRate: null }
  const lines = circuitLines(sites, [{ siteA: 'A', siteZ: 'Z', count: 1, circuits: [c], circuitIds: ['C1'], maxCommitRate: null }],
    { C1: [[0, 1], [1, 2], [1, 3], [0, 4]] },
    { sources: { C1: { pointCount: 4, inferred: [{ start: 1, end: 2, kind: 'gap' }], ambiguous: false } } })
  Polyline.mockClear()
  const html = renderToStaticMarkup(createElement(MapLayer, {
    sites, circuitGroups: [], circuitLive: undefined, logical: false, graph: { nodes: [], edges: [] },
    arcLines: lines, onSiteSelect: vi.fn(), hidden: new Set<LogicalLayer | 'end'>(), reliabilityShown: true,
  }))
  expect(html).toContain('Inferred')
  expect(html).toContain('KMZ path')
  expect(html).not.toContain('No KMZ path')
  expect(html).not.toContain('Source detail unavailable')
  expect(Polyline.mock.calls.filter(([p]) => p.interactive === false).map(([p]) => p.positions)).toEqual([
    [[0, 1], [1, 2]], [[1, 2], [1, 3]], [[1, 3], [0, 4]],
  ])
})

test('test_mapHitSizes_mobileVsDesktop_enlargesTouchTargets', () => {
  expect(mapHitSizes(true)).toEqual({ markerHitRadius: 22, lineHitWeight: 26 })
  expect(mapHitSizes(false)).toEqual({ markerHitRadius: 16, lineHitWeight: 14 })
})
