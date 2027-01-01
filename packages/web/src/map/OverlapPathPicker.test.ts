import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, test, vi } from 'vitest'
import { splitArc } from './arcHalves'
import type { ArcLine, LatLng } from './arcLines'
import type { OverlapRowSummary } from './physicalOverlap'
import { OverlapPathPicker, handlePickerKeyDown } from './OverlapPathPicker'

// leaflet needs `window` at import and react-leaflet hooks need a MapContainer: neither exists in the node env.
const { useMapEvents, Marker, divIconMock, mapMock, portalMock, CONTAINER } = vi.hoisted(() => ({
  CONTAINER: { leafletContainer: true },
  portalMock: vi.fn((node: unknown, _container: unknown) => node),
  useMapEvents: vi.fn(),
  Marker: vi.fn((_props: Record<string, unknown>) => null),
  divIconMock: vi.fn((opts: { html?: string }) => opts),
  mapMock: {
    latLngToContainerPoint: (): { x: number; y: number } => ({ x: 100, y: 100 }),
    getSize: (): { x: number; y: number } => ({ x: 1000, y: 700 }),
    getContainer: (): unknown => null,
  },
}))
// the server renderer can't portal: render the portal's children inline and record the target
vi.mock('react-dom', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-dom')>()), createPortal: portalMock }))
vi.mock('leaflet', () => ({ divIcon: divIconMock }))
vi.mock('react-leaflet', () => ({ Marker, useMap: () => mapMock, useMapEvents }))

const P: LatLng[] = [[52.37, 4.9], [50.11, 8.68]]
const mkLine = (key: string): ArcLine => {
  const halves = splitArc(P)
  return {
    key,
    siteA: 'AMS1',
    siteZ: 'FRA1',
    title: 'AMS1 ↔ FRA1',
    positions: P,
    halves,
    paths: { whole: [P], a: [halves.a], z: [halves.z] },
    weight: 2,
    opacity: 0.6,
    circuits: [],
    cids: [],
    dashed: false,
    stale: false,
    rows: [],
    ends: [],
    metric: null,
  }
}
const row = (key: string, extra: Partial<OverlapRowSummary> = {}): OverlapRowSummary => ({
  key,
  line: mkLine(key),
  dotColor: '#123456',
  routeLabel: `AMS1 ↔ FRA1 ${key}`,
  cidLabel: null,
  statusBadge: null,
  trafficLabel: null,
  metaLabel: null,
  ...extra,
})
const ROWS = [
  row('r1', { cidLabel: 'C1', statusBadge: { label: 'DOWN', tone: 'down' } }),
  row('r2', { cidLabel: 'C2', statusBadge: { label: 'ERR', tone: 'error' }, trafficLabel: '→ 6.4 Gbps · 64%' }),
  row('r3', { cidLabel: 'C3' }),
]
const ANCHOR: LatLng = [51, 6.5]
const noop = () => {}
const render = (props: Partial<Parameters<typeof OverlapPathPicker>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(OverlapPathPicker, {
      anchor: ANCHOR,
      rows: ROWS,
      previewKey: 'r2',
      selectedKeys: new Set<string>(),
      pinned: true,
      query: '',
      onQuery: noop,
      onPreview: noop,
      onSelect: noop,
      onPin: noop,
      onPointerEnter: noop,
      onPointerLeave: noop,
      onClose: noop,
      ...props,
    }),
  )

beforeEach(() => {
  useMapEvents.mockClear()
  Marker.mockClear()
  mapMock.latLngToContainerPoint = () => ({ x: 100, y: 100 })
  mapMock.getSize = () => ({ x: 1000, y: 700 })
  mapMock.getContainer = () => CONTAINER
  portalMock.mockClear()
})

test('test_OverlapPathPicker_emptyRows_rendersNothing', () => {
  expect(render({ rows: [] })).toBe('')
  expect(Marker).not.toHaveBeenCalled()
})

test('test_OverlapPathPicker_rendersRankedRowsWithStatusBadgesTrafficAndSelectedTag', () => {
  const html = render({ selectedKeys: new Set(['r3']) })
  expect(html).toContain('3 links here')
  expect(html).toContain('role="listbox"')
  for (const k of ['r1', 'r2', 'r3']) expect(html).toContain(`AMS1 ↔ FRA1 ${k}`)
  expect(html).toContain('C1')
  expect(html).toContain('DOWN')
  expect(html).toContain('ERR')
  expect(html).toContain('→ 6.4 Gbps · 64%')
  // rows in the ranked order given
  expect(html.indexOf('FRA1 r1')).toBeLessThan(html.indexOf('FRA1 r2'))
  expect(html.indexOf('FRA1 r2')).toBeLessThan(html.indexOf('FRA1 r3'))
  const options = html.split('role="option"').slice(1)
  expect(options).toHaveLength(3)
  expect(options[1]).toContain('aria-selected="true"')
  expect(options[0]).toContain('aria-selected="false"')
  expect(options[2]).toContain('selected</span>')
  expect(options[0]).not.toContain('selected</span>')
})

test('test_OverlapPathPicker_rendersAnchorRingMarkerAndClampsInsideMapContainer', () => {
  mapMock.latLngToContainerPoint = () => ({ x: 990, y: 690 })
  const html = render()
  expect(Marker).toHaveBeenCalled()
  const markerProps = Marker.mock.calls[0]![0] as { position: LatLng; interactive?: boolean }
  expect(markerProps.position).toEqual(ANCHOR)
  expect(markerProps.interactive).toBe(false)
  const left = Number(/left:(-?[\d.]+)px/.exec(html)![1])
  const top = Number(/top:(-?[\d.]+)px/.exec(html)![1])
  expect(left).toBeGreaterThanOrEqual(0)
  expect(left).toBeLessThan(750)
  expect(top).toBeGreaterThanOrEqual(0)
  expect(top).toBeLessThan(500)
})

test('test_OverlapPathPicker_subscribesToMapMoveStartAndZoomStartToDismiss', () => {
  const onClose = vi.fn()
  render({ onClose })
  expect(useMapEvents).toHaveBeenCalled()
  const handlers = useMapEvents.mock.calls[0]![0] as { movestart: () => void; zoomstart: () => void }
  handlers.movestart()
  handlers.zoomstart()
  expect(onClose).toHaveBeenCalledTimes(2)
})

test('test_OverlapPathPicker_keyboardNavigation_cyclesPreviewSelectsOnEnterAndClosesOnEscape', () => {
  const cb = { onPreview: vi.fn(), onSelect: vi.fn(), onClose: vi.fn() }
  expect(handlePickerKeyDown('ArrowDown', ROWS, 'r1', cb)).toBe(true)
  expect(cb.onPreview).toHaveBeenLastCalledWith('r2')
  handlePickerKeyDown('ArrowDown', ROWS, 'r3', cb)
  expect(cb.onPreview).toHaveBeenLastCalledWith('r1')
  handlePickerKeyDown('ArrowUp', ROWS, 'r1', cb)
  expect(cb.onPreview).toHaveBeenLastCalledWith('r3')
  expect(handlePickerKeyDown('Enter', ROWS, 'r2', cb)).toBe(true)
  expect(cb.onSelect).toHaveBeenCalledWith(ROWS[1]!.line)
  expect(handlePickerKeyDown('Escape', ROWS, 'r2', cb)).toBe(true)
  expect(cb.onClose).toHaveBeenCalledOnce()
  expect(handlePickerKeyDown('a', ROWS, 'r2', cb)).toBe(false)
})

test('test_OverlapPathPicker_portalsIntoMapContainerNotTheTransformedPane', () => {
  // ArcLayer renders inside a react-leaflet Pane (moved by a CSS transform on pan, z-index 399):
  // container-point coordinates are only right, and the popover only on top, in the map container itself
  const html = render()
  expect(portalMock).toHaveBeenCalledOnce()
  expect(portalMock.mock.calls[0]![1]).toBe(CONTAINER)
  expect(html).toContain('role="listbox"')
})

test('test_OverlapPathPicker_header_saysLinksHereWorstFirst', () => {
  const html = render()
  expect(html).toContain('3 links here')
  expect(html).toContain('worst first')
  expect(html).not.toContain('overlapping paths')
})

test('test_OverlapPathPicker_selectedKeys_marksEverySelectedRow', () => {
  const options = render({ selectedKeys: new Set(['r1', 'r3']) }).split('role="option"').slice(1)
  expect(options[0]).toContain('selected</span>')
  expect(options[1]).not.toContain('selected</span>')
  expect(options[2]).toContain('selected</span>')
})

test('test_OverlapPathPicker_filterBox_appearsFromEightRows', () => {
  const many = Array.from({ length: 8 }, (_, i) => row(`m${i}`))
  expect(render({ rows: many })).toContain('aria-label="Filter links"')
  expect(render({ rows: many.slice(0, 7) })).not.toContain('aria-label="Filter links"')
})

test('test_OverlapPathPicker_footer_showsSelectCompareHint', () => {
  expect(render()).toContain('⇧ click compare')
})

test('test_handlePickerKeyDown_noRows_enterAndArrowsDoNothing', () => {
  const cb = { onPreview: vi.fn(), onSelect: vi.fn(), onClose: vi.fn() }
  expect(handlePickerKeyDown('Enter', [], null, cb)).toBe(false)
  expect(handlePickerKeyDown('ArrowDown', [], null, cb)).toBe(false)
  expect(cb.onSelect).not.toHaveBeenCalled()
  expect(cb.onPreview).not.toHaveBeenCalled()
})

test('test_OverlapPathPicker_query_narrowsRowsAndHeaderSaysShownOfTotal', () => {
  const many = Array.from({ length: 8 }, (_, i) => row(`m${i}`))
  const html = render({ rows: many, query: 'm3' })
  expect(html).toContain('1 of 8')
  expect(html).not.toContain('worst first')
  expect(html.split('role="option"').slice(1)).toHaveLength(1)
  expect(html).toContain('value="m3"')
})

test('test_OverlapPathPicker_queryMatchingNothing_saysNoMatch', () => {
  const many = Array.from({ length: 8 }, (_, i) => row(`m${i}`))
  const html = render({ rows: many, query: 'zzz' })
  expect(html).toContain('no match')
  expect(html).toContain('0 of 8')
  expect(html).not.toContain('role="option"')
})

test('test_OverlapPathPicker_mobileMode_clampsWithinNarrowViewport', () => {
  mapMock.getSize = () => ({ x: 320, y: 568 })
  mapMock.latLngToContainerPoint = () => ({ x: 300, y: 520 })
  const html = render({ mobile: true })
  expect(html).toContain('max-width:calc(100vw - 24px)')
  const left = Number(/left:(-?[\d.]+)px/.exec(html)![1])
  const width = Number(/width:([\d.]+)px/.exec(html)![1])
  expect(left).toBeGreaterThanOrEqual(8)
  expect(left + width).toBeLessThanOrEqual(312)
})

test('test_OverlapPathPicker_mobileTopAnchor_clearsMobileHeaderChrome', () => {
  mapMock.getSize = () => ({ x: 390, y: 844 })
  // Anchor in the upper strip where default margin=12 would place the picker under MobileTopBar/MobileControlStrip
  mapMock.latLngToContainerPoint = () => ({ x: 195, y: 40 })
  const html = render({ mobile: true })
  const top = Number(/top:(-?[\d.]+)px/.exec(html)![1])
  expect(top).toBeGreaterThanOrEqual(96)
})
