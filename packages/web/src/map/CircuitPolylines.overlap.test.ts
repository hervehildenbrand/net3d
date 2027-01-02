import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { splitArc } from './arcHalves'
import type { ArcLine, LatLng } from './arcLines'

// ArcLayer state (open picker, preview) needs a re-render between events: a tiny useState harness keeps it.
const { hookHarness, Polyline, Marker, PickerMock, useMapEvents, mapMock } = vi.hoisted(() => {
  const hookHarness = {
    active: false,
    stateCursor: 0,
    states: [] as unknown[],
    pendingEffects: [] as (() => void)[],
    reset() {
      this.active = true
      this.stateCursor = 0
      this.states = []
      this.pendingEffects = []
    },
    flushEffects() {
      const fns = this.pendingEffects
      this.pendingEffects = []
      for (const fn of fns) fn()
    },
  }
  return {
    hookHarness,
    Polyline: vi.fn((p: { children?: unknown }) => (p.children ?? null) as never),
    Marker: vi.fn((_: Record<string, unknown>) => null),
    PickerMock: vi.fn((_: Record<string, unknown>) => null),
    useMapEvents: vi.fn(),
    mapMock: {
      getZoom: () => 6,
      latLngToContainerPoint: () => ({ x: 100, y: 100 }),
      getSize: () => ({ x: 1000, y: 700 }),
      dragging: undefined as { moving: () => boolean } | undefined,
      getPane: undefined as (() => { className: string }) | undefined,
    },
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
      if (hookHarness.active) hookHarness.pendingEffects.push(fn)
      return actual.useEffect(fn, deps)
    },
  }
})
vi.mock('leaflet', () => ({ divIcon: (opts: Record<string, unknown>) => opts }))
vi.mock('./leafletReact', () => ({
  Marker,
  Pane: ({ children }: { children?: unknown }) => children ?? null,
  Polyline,
  Tooltip: ({ children }: { children?: unknown }) => children ?? null,
  useMap: () => mapMock,
  useMapEvents,
}))
vi.mock('./OverlapPathPicker', () => ({ OverlapPathPicker: PickerMock }))

import { ArcLayer } from './CircuitPolylines'

function mkLine(key: string, positions: LatLng[], extra: Partial<ArcLine> = {}): ArcLine {
  const halves = splitArc(positions)
  return {
    key,
    siteA: 'AMS1',
    siteZ: 'FRA1',
    title: `AMS1 ↔ FRA1 — ${key}`,
    positions,
    halves,
    paths: { whole: [positions], a: [halves.a], z: [halves.z] },
    weight: 2,
    opacity: 0.6,
    circuits: [],
    cids: [],
    dashed: false,
    stale: false,
    rows: [],
    ends: [],
    metric: null,
    ...extra,
  }
}

// L1 and L2 cross at [51, 6.5]; L3 is alone
const L1 = mkLine('L1', [[52, 6.5], [51, 6.5], [50, 6.5]], { ends: [{ id: 'C1', a: 'AMS1-core-01 et-0/0/1', z: 'FRA1-core-01 et-0/0/1' }] })
const L2 = mkLine('L2', [[51, 5.5], [51, 6.5], [51, 7.5]], {
  cids: ['C2'],
  ends: [{ id: 'C2', a: 'AMS1-core-02 et-0/0/2', z: 'FRA1-core-02 et-0/0/2' }],
})
const L3 = mkLine('L3', [[45, 0], [44, 1]])
const CROSS = { lat: 51, lng: 6.5 }
/** On L1 only. */
const LONE = { lat: 51.5, lng: 6.5 }
/** A fake hit strip with a bound, closed tooltip. */
const tip = () => ({ closeTooltip: vi.fn(), openTooltip: vi.fn(), isTooltipOpen: () => false })
/** A pointer event on the L1/L2 crossing, `x` px along the screen. */
const at = (x: number) => ({ latlng: CROSS, containerPoint: { x, y: 100 }, target: tip() })
/** A click on empty map: the latest map-level click handler. */
const mapClick = () =>
  useMapEvents.mock.calls.map((c) => (c[0] as { click?: () => void }).click).filter(Boolean).at(-1)!()

type PolyProps = {
  positions: LatLng[]
  interactive?: boolean
  pathOptions: { weight: number; opacity: number }
  eventHandlers?: Record<string, (e?: unknown) => void>
}
type PickerProps = {
  rows: { key: string }[]
  previewKey: string | null
  pinned: boolean
  query: string
  onQuery: (q: string) => void
  selectedKeys: ReadonlySet<string>
  onPreview: (k: string | null) => void
  onSelect: (l: ArcLine, ev?: unknown) => void
  onPin: () => void
  onPointerEnter: () => void
  onPointerLeave: () => void
  onClose: () => void
}
const polys = () => Polyline.mock.calls.map((c) => c[0] as unknown as PolyProps)
const strip = (l: ArcLine) => polys().find((p) => p.interactive !== false && p.positions === l.paths.whole[0])!
const stroke = (l: ArcLine) => polys().find((p) => p.interactive === false && p.positions === l.paths.whole[0])!
const lastPicker = () => PickerMock.mock.calls.at(-1)?.[0] as unknown as PickerProps | undefined

let props: Parameters<typeof ArcLayer>[0]
const render = (over: Partial<Parameters<typeof ArcLayer>[0]> = {}) => {
  hookHarness.stateCursor = 0
  Polyline.mockClear()
  Marker.mockClear()
  PickerMock.mockClear()
  props = { ...props, ...over }
  return renderToStaticMarkup(createElement(ArcLayer, props))
}

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

beforeEach(() => {
  // fake for the whole file: no real timer may outlive a test and write into the next one's state
  vi.useFakeTimers()
  mapMock.dragging = undefined
  mapMock.getPane = undefined
  hookHarness.reset()
  useMapEvents.mockClear()
  props = { lines: [L1, L2, L3], live: undefined, circles: [], overlapPicker: true, onSelectLine: vi.fn() }
})

test('test_ArcLayer_overlapPickerSingleHitClick_selectsDirectlyWithoutOpeningPicker', () => {
  render()
  strip(L3).eventHandlers!.click!({ latlng: { lat: 44.5, lng: 0.5 }, target: {} })
  expect(props.onSelectLine).toHaveBeenCalledWith(L3)
  render()
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_overlapPickerMultiHitClick_opensPickerAndLivePreviewsThenSelectsWithOverlapKeys', () => {
  render()
  const closeTooltip = vi.fn()
  strip(L1).eventHandlers!.click!({ latlng: CROSS, target: { closeTooltip } })
  expect(props.onSelectLine).not.toHaveBeenCalled()
  expect(closeTooltip).toHaveBeenCalled()

  render()
  expect(lastPicker()!.rows.map((r) => r.key)).toEqual(['L1', 'L2'])
  expect(lastPicker()!.previewKey).toBeNull()

  lastPicker()!.onPreview('L2')
  render()
  expect(stroke(L2).pathOptions).toMatchObject({ weight: L2.weight + 3, opacity: 1 })
  expect(stroke(L1).pathOptions.opacity).toBe(0.15)
  const endHtml = Marker.mock.calls.map((c) => String((c[0] as { icon?: { html?: string } }).icon?.html ?? '')).join('\n')
  expect(endHtml).toContain('AMS1-core-02 et-0/0/2')

  lastPicker()!.onSelect(L2)
  expect(props.onSelectLine).toHaveBeenCalledWith(L2, { overlapKeys: ['L1', 'L2'] })
  render()
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_overlapPickerAlertBadgeClick_stillSelectsAlarmedLinkDirectly', () => {
  const down = mkLine('L1', L1.positions, { igpDown: true })
  render({ lines: [down, L2, L3] })
  const badge = Marker.mock.calls
    .map((c) => c[0] as { eventHandlers?: { click?: (e: unknown) => void } })
    .find((p) => p.eventHandlers?.click)
  expect(badge).toBeDefined()
  badge!.eventHandlers!.click!({ originalEvent: { stopPropagation: vi.fn() } })
  expect(props.onSelectLine).toHaveBeenCalledWith(down)
  render()
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_overlapPickerDimmedOrDisabled_closesOpenPicker', () => {
  for (const off of [{ dimmed: true }, { overlapPicker: false }]) {
    hookHarness.reset()
    render({ dimmed: false, overlapPicker: true })
    strip(L1).eventHandlers!.click!({ latlng: CROSS, target: {} })
    render()
    expect(PickerMock).toHaveBeenCalled()
    render(off)
    expect(PickerMock).not.toHaveBeenCalled()
    hookHarness.flushEffects()
    render({ dimmed: false, overlapPicker: true })
    expect(PickerMock).not.toHaveBeenCalled()
  }
})

test('test_ArcLayer_overlapPickerRowsVanishToOne_closesPicker', () => {
  render()
  strip(L1).eventHandlers!.click!({ latlng: CROSS, target: {} })
  render()
  expect(PickerMock).toHaveBeenCalled()
  // a refetch drops L2: a one-row "stack" must not stay open (or swallow the next map click)
  render({ lines: [L1, L3] })
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_overlapPickerModifierClick_togglesClickedLinkWithoutPicker', () => {
  render({ selectedKeys: ['L3'] })
  strip(L3).eventHandlers!.click!({ latlng: { lat: 44.5, lng: 0.5 }, target: {}, originalEvent: { shiftKey: true, metaKey: false, ctrlKey: false } })
  expect(props.onSelectLine).toHaveBeenCalledWith(L3, { additive: true })
  render()
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_hoverElevation_raisesStrokeButNotHitStripUnderPointer', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!({ latlng: { lat: 51.5, lng: 6.5 } })
  render()
  // Chrome sends no mouseout to a path re-appended under the pointer: its tooltip would never close
  const hit = { bringToFront: vi.fn(), getElement: () => ({ matches: (sel: string) => sel === ':hover' }) }
  const line = { bringToFront: vi.fn(), getElement: () => ({ matches: () => false }) }
  ;(strip(L1) as unknown as { ref: (layer: unknown) => void }).ref(hit)
  ;(stroke(L1) as unknown as { ref: (layer: unknown) => void }).ref(line)
  hookHarness.flushEffects()
  expect(line.bringToFront).toHaveBeenCalled()
  expect(hit.bringToFront).not.toHaveBeenCalled()
})

test('test_ArcLayer_stackHover_closesTooltipAndSpotlightsNothing', () => {
  render({ hoverSpotlight: true })
  const idle = [L1, L2, L3].map((l) => ({ ...stroke(l).pathOptions })) // style with nothing hovered
  const t = tip()
  strip(L1).eventHandlers!.mouseover!({ latlng: CROSS, target: t })
  expect(t.closeTooltip).toHaveBeenCalled()
  expect(t.openTooltip).not.toHaveBeenCalled()
  const html = render()
  expect(html).not.toContain('overlapping path')
  expect([L1, L2, L3].map((l) => ({ ...stroke(l).pathOptions }))).toEqual(idle)
})

test('test_ArcLayer_loneHover_opensTooltipAndSpotlightsAsBefore', () => {
  render({ hoverSpotlight: true })
  const t = tip()
  strip(L1).eventHandlers!.mouseover!({ latlng: LONE, target: t })
  expect(t.openTooltip).toHaveBeenCalledWith(LONE)
  expect(t.closeTooltip).not.toHaveBeenCalled()
  render()
  expect(stroke(L3).pathOptions.opacity).toBeLessThan(L3.opacity)
  expect(stroke(L1).pathOptions.opacity).toBeGreaterThanOrEqual(L1.opacity)
})

test('test_ArcLayer_slideFromLoneToStackAndBack_tooltipFollows', () => {
  render({ hoverSpotlight: true })
  const t = tip()
  const h = strip(L1).eventHandlers!
  h.mouseover!({ latlng: LONE, target: t })
  h.mousemove!({ latlng: CROSS, target: t })
  expect(t.closeTooltip).toHaveBeenCalledTimes(1)
  h.mousemove!({ latlng: LONE, target: t })
  expect(t.openTooltip).toHaveBeenCalledTimes(2)
})

test('test_ArcLayer_tooltipOpenedByLeafletOnStack_isClosedAtOnce', () => {
  render({ hoverSpotlight: true })
  const t = tip()
  const h = strip(L1).eventHandlers!
  h.tooltipopen!({ target: t }) // Leaflet's listener ran first: nothing is allowed yet
  expect(t.closeTooltip).toHaveBeenCalledTimes(1)
  h.mouseover!({ latlng: LONE, target: t })
  h.tooltipopen!({ target: t }) // lone link: allowed
  expect(t.closeTooltip).toHaveBeenCalledTimes(1)
})

test('test_ArcLayer_loneHoverOnStripWithoutTooltip_doesNotAskLeafletWhetherItIsOpen', () => {
  // Leaflet's isTooltipOpen() throws on a layer with no tooltip bound (second piece of a date-line link)
  render({ hoverSpotlight: true })
  const bare = { ...tip(), getTooltip: () => undefined, isTooltipOpen: vi.fn(() => { throw new TypeError('no tooltip') }) }
  expect(() => strip(L1).eventHandlers!.mouseover!({ latlng: LONE, target: bare })).not.toThrow()
  expect(bare.openTooltip).not.toHaveBeenCalled()
})

test('test_ArcLayer_hoverWithoutLatlng_behavesAsLoneAndDoesNotThrow', () => {
  render({ hoverSpotlight: true })
  expect(() => strip(L1).eventHandlers!.mouseover!({})).not.toThrow()
  render()
  expect(PickerMock).not.toHaveBeenCalled()
  expect(stroke(L3).pathOptions.opacity).toBeLessThan(L3.opacity) // spotlit as a lone link is today
})

test('test_ArcLayer_stackClick_pinsListWithNoRowPreviewed', () => {
  render()
  strip(L1).eventHandlers!.click!({ latlng: CROSS, target: tip() })
  render()
  expect(lastPicker()).toMatchObject({ pinned: true, previewKey: null })
  expect(lastPicker()!.rows.map((r) => r.key)).toEqual(['L1', 'L2'])
  expect(props.onSelectLine).not.toHaveBeenCalled()
})

test('test_ArcLayer_stackModifierClick_pinsListAndTogglesNothing', () => {
  render({ selectedKeys: ['L3'] })
  strip(L1).eventHandlers!.click!({ latlng: CROSS, target: tip(), originalEvent: { shiftKey: true, metaKey: false, ctrlKey: false } })
  expect(props.onSelectLine).not.toHaveBeenCalled()
  render()
  expect(lastPicker()).toMatchObject({ pinned: true })
})

test('test_ArcLayer_listRowModifierSelect_togglesAndKeepsListOpen', () => {
  render({ selectedKeys: ['L1'] })
  strip(L1).eventHandlers!.click!({ latlng: CROSS, target: tip() })
  render()
  expect([...lastPicker()!.selectedKeys]).toEqual(['L1'])
  lastPicker()!.onSelect(L2, { shiftKey: true, metaKey: false, ctrlKey: false })
  expect(props.onSelectLine).toHaveBeenCalledWith(L2, { additive: true })
  render()
  expect(lastPicker()).toMatchObject({ pinned: true })
})

test('test_ArcLayer_restOnStack_opensUnpinnedListAfterDelay', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100))
  vi.advanceTimersByTime(119); render()
  expect(PickerMock).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1); render()
  expect(lastPicker()).toMatchObject({ pinned: false, previewKey: null })
  expect(lastPicker()!.rows.map((r) => r.key)).toEqual(['L1', 'L2'])
})

test('test_ArcLayer_sweepAcrossStack_opensNothing', () => {
  render({ hoverSpotlight: true })
  const h = strip(L1).eventHandlers!
  h.mouseover!(at(100)); vi.advanceTimersByTime(100)
  h.mousemove!(at(104)); vi.advanceTimersByTime(100); render()
  expect(PickerMock).not.toHaveBeenCalled() // the move restarted the delay
  h.mouseout!(); vi.advanceTimersByTime(1000); render()
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_openList_isFrozenAndQuietWhileTravellingToIt', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  strip(L1).eventHandlers!.mouseout!()
  const t = tip()
  strip(L3).eventHandlers!.mouseover!({ latlng: { lat: 44.5, lng: 0.5 }, containerPoint: { x: 300, y: 300 }, target: t })
  expect(t.openTooltip).not.toHaveBeenCalled()
  lastPicker()!.onPointerEnter()
  vi.advanceTimersByTime(5000); render()
  expect(lastPicker()!.rows.map((r) => r.key)).toEqual(['L1', 'L2'])
  expect(stroke(L3).pathOptions.opacity).toBeLessThan(L3.opacity)
})

test('test_ArcLayer_openList_closesAfterGraceOffStackAndList', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  strip(L1).eventHandlers!.mouseout!()
  vi.advanceTimersByTime(299); render()
  expect(PickerMock).toHaveBeenCalled()
  vi.advanceTimersByTime(1); render()
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_openList_leftForListThenLeftAgain_closesAfterGrace', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  strip(L1).eventHandlers!.mouseout!()
  lastPicker()!.onPointerEnter(); vi.advanceTimersByTime(1000)
  lastPicker()!.onPointerLeave(); vi.advanceTimersByTime(299); render()
  expect(PickerMock).toHaveBeenCalled()
  vi.advanceTimersByTime(1); render()
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_openList_staysWithinRadius_thenReopensFartherAlong', () => {
  render({ hoverSpotlight: true })
  const h = strip(L1).eventHandlers!
  h.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  h.mousemove!(at(130)); vi.advanceTimersByTime(1000); render()
  expect(PickerMock).toHaveBeenCalled() // 30 px: still its own stack
  h.mousemove!(at(150)); vi.advanceTimersByTime(300); render()
  expect(PickerMock).not.toHaveBeenCalled() // 50 px: let go after the grace
  vi.advanceTimersByTime(120); render()
  expect(lastPicker()).toMatchObject({ pinned: false }) // and a fresh list where the pointer rests
})

test('test_ArcLayer_graceEndsWithPointerOnLoneLink_showsThatLinksTooltip', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  strip(L1).eventHandlers!.mouseout!()
  const t = tip()
  strip(L3).eventHandlers!.mouseover!({ latlng: { lat: 44.5, lng: 0.5 }, containerPoint: { x: 300, y: 300 }, target: t })
  vi.advanceTimersByTime(299); render()
  expect(PickerMock).toHaveBeenCalled()
  expect(t.openTooltip).not.toHaveBeenCalled() // quiet while the list is open
  vi.advanceTimersByTime(1); render()
  expect(PickerMock).not.toHaveBeenCalled()
  expect(t.openTooltip).toHaveBeenCalledTimes(1) // the normal hover rules apply again where the pointer is
  expect(stroke(L1).pathOptions.opacity).toBeLessThan(L1.opacity)
})

test('test_ArcLayer_listOpenNoPreview_dimsOnlyLinksOutsideTheStack', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  expect(stroke(L1).pathOptions.opacity).toBeGreaterThanOrEqual(L1.opacity)
  expect(stroke(L2).pathOptions.opacity).toBeGreaterThanOrEqual(L2.opacity)
  expect(stroke(L3).pathOptions.opacity).toBeLessThan(L3.opacity)
})

test('test_ArcLayer_filterFocusOnHoverList_pinsIt', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  lastPicker()!.onPin(); render()
  expect(lastPicker()).toMatchObject({ pinned: true })
})

test('test_ArcLayer_clickOnHoverList_pinsItWithoutReRanking', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  expect(lastPicker()).toMatchObject({ pinned: false })
  strip(L2).eventHandlers!.click!(at(100)); render()
  expect(lastPicker()).toMatchObject({ pinned: true })
  expect(lastPicker()!.rows.map((r) => r.key)).toEqual(['L1', 'L2'])
  strip(L1).eventHandlers!.mouseout!(); vi.advanceTimersByTime(5000); render()
  expect(PickerMock).toHaveBeenCalled() // pinned lists have no grace timer
})

test('test_ArcLayer_featureSwitchedOffWithOpenTimerPending_opensNothing', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100))
  render({ dimmed: true }); hookHarness.flushEffects()
  vi.advanceTimersByTime(1000); render({ dimmed: false })
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_pollWhileHoverListOpen_refreshesRowsAndClosesWhenOneIsLeft', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  render({ live: new Map() }) // a poll: same links
  expect(lastPicker()!.rows.map((r) => r.key)).toEqual(['L1', 'L2'])
  render({ lines: [L1, L3] }) // L2 gone
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_emptyMapClick_closesHoverListAndStillClearsSelection', () => {
  render({ hoverSpotlight: true, selectedKeys: ['L3'] })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  expect(lastPicker()).toMatchObject({ pinned: false })
  mapClick()
  expect(props.onSelectLine).toHaveBeenCalledWith(null)
  render()
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_emptyMapClick_pinnedListOnlyClosesAndKeepsSelection', () => {
  render({ selectedKeys: ['L3'] })
  strip(L1).eventHandlers!.click!(at(100)); render()
  mapClick()
  expect(props.onSelectLine).not.toHaveBeenCalled()
  render()
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_moveWithoutContainerPoint_keepsOpenListOpen', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  strip(L1).eventHandlers!.mousemove!({ latlng: CROSS, target: tip() })
  vi.advanceTimersByTime(1000); render()
  expect(PickerMock).toHaveBeenCalled()
})

test('test_ArcLayer_eventWithoutAnyPositionWhileListOpen_neitherThrowsNorClosesIt', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  expect(() => strip(L3).eventHandlers!.mouseover!({})).not.toThrow()
  vi.advanceTimersByTime(1000); render()
  expect(PickerMock).toHaveBeenCalled()
})

test('test_ArcLayer_restWhileMapIsDragged_opensNothing', () => {
  // during a drag the map moves with the pointer: the strip stays under it and "rests" without the operator resting
  render({ hoverSpotlight: true })
  mapMock.dragging = { moving: () => true }
  strip(L1).eventHandlers!.mousemove!(at(100)); vi.advanceTimersByTime(1000); render()
  expect(PickerMock).not.toHaveBeenCalled()
})

test('test_ArcLayer_clickOnAnotherStackOfAListedLink_opensItsListThere', () => {
  // L1 is in the open list, but this click is on a different stack farther along it
  const L4 = mkLine('L4', [[50.3, 5.5], [50.3, 6.5], [50.3, 7.5]])
  render({ lines: [L1, L2, L3, L4] })
  strip(L1).eventHandlers!.click!(at(100)); render()
  expect(lastPicker()!.rows.map((r) => r.key)).toEqual(['L1', 'L2'])
  lastPicker()!.onPreview('L2')
  strip(L1).eventHandlers!.click!({ latlng: { lat: 50.3, lng: 6.5 }, containerPoint: { x: 100, y: 160 }, target: tip() }); render()
  expect(lastPicker()).toMatchObject({ pinned: true, previewKey: null })
  expect(lastPicker()!.rows.map((r) => r.key)).toEqual(['L1', 'L4'])
})

test('test_ArcLayer_rowChosenOverAnotherStack_noListUntilThePointerReallyMoves', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  lastPicker()!.onPointerEnter()
  lastPicker()!.onSelect(L2); render()
  // the list is gone, and the browser tells the strip underneath that the still pointer is on it
  strip(L1).eventHandlers!.mouseover!({ ...at(130), type: 'mouseover' }); vi.advanceTimersByTime(1000); render()
  expect(PickerMock).not.toHaveBeenCalled()
  strip(L1).eventHandlers!.mousemove!({ ...at(131), type: 'mousemove' }); vi.advanceTimersByTime(120); render()
  expect(lastPicker()).toMatchObject({ pinned: false })
})

test('test_ArcLayer_listClosedByOperator_noListUntilThePointerReallyMoves', () => {
  // the close button, Escape, a pan or a zoom: all arrive as onClose
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  lastPicker()!.onClose(); render()
  strip(L1).eventHandlers!.mouseover!({ ...at(100), type: 'mouseover' }); vi.advanceTimersByTime(1000); render()
  expect(PickerMock).not.toHaveBeenCalled()
  strip(L1).eventHandlers!.mousemove!({ ...at(101), type: 'mousemove' }); vi.advanceTimersByTime(120); render()
  expect(lastPicker()).toMatchObject({ pinned: false })
})

test('test_ArcLayer_filterText_keptWhenPinnedAndClearedForAnotherList', () => {
  const L4 = mkLine('L4', [[50.3, 5.5], [50.3, 6.5], [50.3, 7.5]])
  render({ hoverSpotlight: true, lines: [L1, L2, L3, L4] })
  strip(L1).eventHandlers!.mouseover!(at(100)); vi.advanceTimersByTime(120); render()
  expect(lastPicker()!.query).toBe('')
  lastPicker()!.onQuery('fra'); lastPicker()!.onPin(); render()
  expect(lastPicker()).toMatchObject({ pinned: true, query: 'fra' })
  strip(L1).eventHandlers!.click!({ latlng: { lat: 50.3, lng: 6.5 }, containerPoint: { x: 100, y: 160 }, target: tip() }); render()
  expect(lastPicker()!.rows.map((r) => r.key)).toEqual(['L1', 'L4'])
  expect(lastPicker()!.query).toBe('')
})

test('test_ArcLayer_restWhileMapAnimatesPanOrZoom_opensNothing', () => {
  // a wheel-zoom or the glide after a flick: the map moves under a still pointer
  for (const cls of ['leaflet-zoom-anim', 'leaflet-pan-anim']) {
    hookHarness.reset()
    render({ hoverSpotlight: true })
    mapMock.getPane = () => ({ className: `leaflet-pane leaflet-map-pane ${cls}` })
    strip(L1).eventHandlers!.mousemove!(at(100)); vi.advanceTimersByTime(1000); render()
    expect(PickerMock).not.toHaveBeenCalled()
  }
})

test('test_ArcLayer_linkVanishesDuringTheRestDelay_opensNoListEvenWhenItReturns', () => {
  render({ hoverSpotlight: true })
  strip(L1).eventHandlers!.mouseover!(at(100))
  render({ lines: [L1, L3] }) // a refetch drops L2 before the delay is over
  vi.advanceTimersByTime(120); render()
  expect(PickerMock).not.toHaveBeenCalled()
  render({ lines: [L1, L2, L3] })
  expect(PickerMock).not.toHaveBeenCalled() // no list out of nowhere, with no pointer near
})

test('test_ArcLayer_physicalGapAndHealth_preserveOverlapSelectionAtBothZooms', () => {
  const routed = mkLine(L1.key, L1.positions, {
    dashed: true, routed: true, cids: ['C1'],
    coverage: { kind: 'source', documentedKm: 111, inferredKm: 111,
      source: { pointCount: 3, inferred: [{ start: 1, end: 2, kind: 'gap' }], ambiguous: false } },
  })
  render({ lines: [routed, L2], zoom: 3 })
  expect(polys().filter(p => p.interactive !== false)).toHaveLength(2)
  expect(polys().filter(p => p.positions.length === 2)).toHaveLength(2)
  strip(routed).eventHandlers!.click!({ latlng: CROSS, target: tip() })
  render({ zoom: 12 })
  const picker = lastPicker()!
  expect(picker.rows.map(row => row.key).sort()).toEqual(['L1', 'L2'])
  picker.onSelect(routed)
  expect(props.onSelectLine).toHaveBeenCalledWith(routed, { overlapKeys: picker.rows.map(row => row.key) })
})
