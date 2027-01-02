import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, test, vi } from 'vitest'
import type { SitePod } from './logicalCurves'

const tooltipChildren: React.ReactNode[] = []
const { CircleMarker, Marker, Pane, Tooltip, divIconMock } = vi.hoisted(() => ({
  CircleMarker: vi.fn((props: { children?: React.ReactNode }) => props.children ?? null),
  Marker: vi.fn((props: { children?: React.ReactNode }) => props.children ?? null),
  Pane: vi.fn(({ children }: { children?: React.ReactNode; name?: string; style?: { zIndex?: number } }) => children ?? null),
  Tooltip: vi.fn(({ children }: { children?: React.ReactNode }) => {
    if (children) tooltipChildren.push(children)
    return null
  }),
  divIconMock: vi.fn((opts: { html?: string }) => opts),
}))

vi.mock('leaflet', () => ({ divIcon: divIconMock }))
vi.mock('./leafletReact', () => ({
  CircleMarker,
  Marker,
  Pane,
  Tooltip,
}))

import { RouterPodOverlay } from './RouterPodOverlay'

const SAMPLE_POD: SitePod = {
  key: 'DC1',
  primarySite: 'DC1',
  sites: ['DC1'],
  label: 'DC1',
  role: 'pop',
  center: [48.86, 2.35],
  radiusPx: 22,
  routers: [
    {
      id: 'dc1-core-1',
      siteName: 'DC1',
      shortName: 'core-1',
      roleName: 'Core Router',
      isCore: true,
      sid: 16001,
      adjacencyCount: 3,
      downCount: 0,
      at: [48.87, 2.36],
      angleRad: 0,
    },
    {
      id: 'dc1-core-2',
      siteName: 'DC1',
      shortName: 'core-2',
      roleName: 'Edge Router',
      isCore: false,
      sid: null,
      adjacencyCount: 2,
      downCount: 1,
      at: [48.85, 2.34],
      angleRad: Math.PI,
    },
  ],
}

beforeEach(() => {
  CircleMarker.mockClear()
  Marker.mockClear()
  Pane.mockClear()
  Tooltip.mockClear()
  divIconMock.mockClear()
  tooltipChildren.length = 0
})

test('test_RouterPodOverlay_emptyPods_rendersNothing', () => {
  const html = renderToStaticMarkup(
    createElement(RouterPodOverlay, {
      pods: [],
      zoom: 8,
      hoveredRouterId: null,
      pinnedRouterId: null,
      onHoverRouter: vi.fn(),
      onTogglePinRouter: vi.fn(),
      onSelectSite: vi.fn(),
    }),
  )
  expect(html).toBe('')
  expect(CircleMarker).not.toHaveBeenCalled()
  expect(Marker).not.toHaveBeenCalled()
})

test('test_RouterPodOverlay_rendersHaloSiteTagAndRouterSquaresWithLabelsAtZoom8', () => {
  renderToStaticMarkup(
    createElement(RouterPodOverlay, {
      pods: [SAMPLE_POD],
      zoom: 7,
      hoveredRouterId: null,
      pinnedRouterId: null,
      onHoverRouter: vi.fn(),
      onTogglePinRouter: vi.fn(),
      onSelectSite: vi.fn(),
    }),
  )

  expect(CircleMarker).toHaveBeenCalledTimes(1)
  // 1 non-interactive site tag + 2 interactive router squares
  expect(Marker).toHaveBeenCalledTimes(3)
  const htmlZ7 = divIconMock.mock.calls.map(([o]) => String(o.html ?? ''))
  expect(htmlZ7.some((h) => h.includes('DC1'))).toBe(true)
  expect(htmlZ7.some((h) => h.includes('core-1'))).toBe(false)
  expect(htmlZ7.some((h) => h.includes('core-2'))).toBe(false)

  // At zoom 8, router icons include compact short suffixes
  CircleMarker.mockClear()
  Marker.mockClear()
  divIconMock.mockClear()
  renderToStaticMarkup(
    createElement(RouterPodOverlay, {
      pods: [SAMPLE_POD],
      zoom: 8,
      hoveredRouterId: null,
      pinnedRouterId: null,
      onHoverRouter: vi.fn(),
      onTogglePinRouter: vi.fn(),
      onSelectSite: vi.fn(),
    }),
  )
  const htmlZ8 = divIconMock.mock.calls.map(([o]) => String(o.html ?? ''))
  expect(htmlZ8.some((h) => h.includes('core-1'))).toBe(true)
  expect(htmlZ8.some((h) => h.includes('core-2'))).toBe(true)

  // Tooltips contain router metadata and down count
  const tipsHtml = renderToStaticMarkup(createElement('div', null, ...tooltipChildren))
  expect(tipsHtml).toContain('dc1-core-1')
  expect(tipsHtml).toContain('SID 16001')
  expect(tipsHtml).toContain('3 inter-site links')
  expect(tipsHtml).toContain('1 down')
})

test('test_RouterPodOverlay_routerClick_togglesPinAndHaloClick_opensSite', () => {
  const onTogglePinRouter = vi.fn()
  const onSelectSite = vi.fn()
  const onHoverRouter = vi.fn()
  const stopPropagation = vi.fn()

  renderToStaticMarkup(
    createElement(RouterPodOverlay, {
      pods: [SAMPLE_POD],
      zoom: 8,
      hoveredRouterId: null,
      pinnedRouterId: null,
      onHoverRouter,
      onTogglePinRouter,
      onSelectSite,
    }),
  )

  const routerMarkers = Marker.mock.calls
    .map(([p]) => p as { icon?: { html?: string }; eventHandlers?: { click?: (e: unknown) => void; mouseover?: () => void; mouseout?: () => void } })
    .filter((p) => String(p.icon?.html ?? '').includes('router-pod-btn'))
  expect(routerMarkers).toHaveLength(2)

  routerMarkers[0]!.eventHandlers?.mouseover?.()
  expect(onHoverRouter).toHaveBeenCalledWith('dc1-core-1')
  routerMarkers[0]!.eventHandlers?.mouseout?.()
  expect(onHoverRouter).toHaveBeenCalledWith(null)

  routerMarkers[0]!.eventHandlers?.click?.({ originalEvent: { stopPropagation } })
  expect(stopPropagation).toHaveBeenCalledTimes(1)
  expect(onTogglePinRouter).toHaveBeenCalledWith('dc1-core-1')
  expect(onSelectSite).not.toHaveBeenCalled()

  // Clicking the site tag pill above the pod opens the site cleanly above all circuit strips
  const siteTagMarker = Marker.mock.calls
    .map(([p]) => p as { icon?: { html?: string }; eventHandlers?: { click?: (e: unknown) => void } })
    .find((p) => String(p.icon?.html ?? '').includes('router-pod-tag'))
  expect(siteTagMarker).toBeDefined()
  siteTagMarker!.eventHandlers?.click?.({ originalEvent: { stopPropagation } })
  expect(onSelectSite).toHaveBeenCalledWith('DC1')

  const halo = CircleMarker.mock.calls[0]![0] as { eventHandlers?: { click?: () => void } }
  halo.eventHandlers?.click?.()
  expect(onSelectSite).toHaveBeenCalledTimes(2)
})

test('test_RouterPodOverlay_denseMegaPod_hidesCrowdedLabelsAtZ8AndShowsOutwardAtZ9', () => {
  const megaPod: SitePod = {
    ...SAMPLE_POD,
    routers: Array.from({ length: 10 }, (_, i) => ({
      id: `dc1-r${i + 1}`,
      siteName: 'DC1',
      shortName: `r${i + 1}`,
      roleName: 'Core Router',
      isCore: true,
      sid: null,
      adjacencyCount: 2,
      downCount: 0,
      at: [48.86 + i * 0.001, 2.35],
      angleRad: (i * Math.PI * 2) / 10,
    })),
  }

  renderToStaticMarkup(
    createElement(RouterPodOverlay, {
      pods: [megaPod],
      zoom: 8,
      hoveredRouterId: null,
      pinnedRouterId: null,
      onHoverRouter: vi.fn(),
      onTogglePinRouter: vi.fn(),
      onSelectSite: vi.fn(),
    }),
  )
  const htmlZ8 = divIconMock.mock.calls.map(([o]) => String(o.html ?? ''))
  expect(htmlZ8.some((h) => h.includes('>r1<'))).toBe(false)

  divIconMock.mockClear()
  renderToStaticMarkup(
    createElement(RouterPodOverlay, {
      pods: [megaPod],
      zoom: 9,
      hoveredRouterId: null,
      pinnedRouterId: null,
      onHoverRouter: vi.fn(),
      onTogglePinRouter: vi.fn(),
      onSelectSite: vi.fn(),
    }),
  )
  const htmlZ9 = divIconMock.mock.calls.map(([o]) => String(o.html ?? ''))
  expect(htmlZ9.some((h) => h.includes('>r1<'))).toBe(true)
  // East router (angle 0) aligns outward right (translate(0%,-50%)); west router (angle π) aligns left (-100%,-50%)
  const eastIcon = htmlZ9.find((h) => h.includes('>r1<'))!
  const westIcon = htmlZ9.find((h) => h.includes('>r6<'))!
  expect(eastIcon).toContain('translate(0%,-50%)')
  expect(westIcon).toContain('translate(-100%,-50%)')
})

test('test_RouterPodOverlay_haloPaneBelowCircuitsAndSquaresArePointers', () => {
  renderToStaticMarkup(
    createElement(RouterPodOverlay, {
      pods: [SAMPLE_POD],
      zoom: 8,
      hoveredRouterId: 'dc1-core-1',
      pinnedRouterId: null,
      onHoverRouter: vi.fn(),
      onTogglePinRouter: vi.fn(),
      onSelectSite: vi.fn(),
    }),
  )

  const halosPane = Pane.mock.calls.map(([p]) => p).find((p) => p.name === 'routerPodHalos')
  const podsPane = Pane.mock.calls.map(([p]) => p).find((p) => p.name === 'routerPods')
  // Halo must sit below circuits (zIndex 399) so metro cross-connects stay visible & clickable
  expect(halosPane?.style?.zIndex).toBeLessThan(399)
  // Router squares stay above circuits (399) and arcLabels (400)
  expect(podsPane?.style?.zIndex).toBeGreaterThan(401)
  // No redundant CircleMarker hover ring alongside CSS :hover
  expect(CircleMarker).toHaveBeenCalledTimes(1)
  const routerIcons = divIconMock.mock.calls.map(([o]) => String(o.html ?? '')).filter((h) => h.includes('router-pod-btn'))
  expect(routerIcons.length).toBe(2)
  expect(routerIcons.every((h) => h.includes('cursor:pointer'))).toBe(true)
})

const SHARED_POD: SitePod = { ...SAMPLE_POD, key: 'ORY', primarySite: 'ORY', sites: ['DC1', 'ORY'], label: 'DC1 / ORY' }

function renderSharedPodTag(props: { onSelectSite: (s: string) => void }) {
  renderToStaticMarkup(
    createElement(RouterPodOverlay, {
      pods: [SHARED_POD],
      zoom: 8,
      hoveredRouterId: null,
      pinnedRouterId: null,
      onHoverRouter: vi.fn(),
      onTogglePinRouter: vi.fn(),
      ...props,
    }),
  )
  return Marker.mock.calls
    .map(([p]) => p as { icon?: { html?: string }; eventHandlers?: { click?: (e: unknown) => void } })
    .find((p) => String(p.icon?.html ?? '').includes('router-pod-tag'))!
}

const clickOn = (name: string | null) => ({
  originalEvent: {
    stopPropagation: vi.fn(),
    target: name === null ? undefined : { closest: () => ({ getAttribute: () => name }) },
  },
})

test('test_RouterPodOverlay_sharedPodTag_clickedNameOpensThatSite', () => {
  const onSelectSite = vi.fn()
  const tag = renderSharedPodTag({ onSelectSite })
  expect(tag.icon?.html).toContain('data-site="DC1"')
  expect(tag.icon?.html).toContain('data-site="ORY"')

  tag.eventHandlers?.click?.(clickOn('DC1'))
  expect(onSelectSite).toHaveBeenLastCalledWith('DC1')
  tag.eventHandlers?.click?.(clickOn(null))
  expect(onSelectSite).toHaveBeenLastCalledWith('ORY')

  const tipsHtml = renderToStaticMarkup(createElement('div', null, ...tooltipChildren))
  expect(tipsHtml).toContain('click a name to open that site')
})
