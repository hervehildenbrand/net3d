import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import React, { act, createRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type L from 'leaflet'

// ── Minimal fake DOM for react-dom/client + createPortal in Node ────────────

type FakeListener = (event: unknown) => void

class FakeClassList {
  private set = new Set<string>()
  constructor(private readonly el: FakeElement) {}
  private sync() {
    this.el._className = [...this.set].join(' ')
  }
  load(value: string) {
    this.set = new Set(value.split(/\s+/).filter(Boolean))
    this.sync()
  }
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t)
    this.sync()
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t)
    this.sync()
  }
  toggle(token: string, force?: boolean) {
    const shouldAdd = force ?? !this.set.has(token)
    if (shouldAdd) this.set.add(token)
    else this.set.delete(token)
    this.sync()
    return shouldAdd
  }
  contains(token: string) {
    return this.set.has(token)
  }
}

class FakeNode {
  nodeType: number
  nodeName: string
  parentNode: FakeNode | null = null
  childNodes: FakeNode[] = []
  listeners = new Map<string, Set<FakeListener>>()
  ownerDocument: FakeDocument
  constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = ownerDocument
  }
  addEventListener(type: string, listener: FakeListener) {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }
  removeEventListener(type: string, listener: FakeListener) {
    this.listeners.get(type)?.delete(listener)
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null
  }
  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
  }
  appendChild<T extends FakeNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }
  insertBefore<T extends FakeNode>(child: T, ref: FakeNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    const idx = ref ? this.childNodes.indexOf(ref) : -1
    if (idx >= 0) this.childNodes.splice(idx, 0, child)
    else this.childNodes.push(child)
    return child
  }
  removeChild<T extends FakeNode>(child: T): T {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }
  remove() {
    this.parentNode?.removeChild(this)
  }
  contains(other: FakeNode | null): boolean {
    let cur = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(value: string) {
    this.childNodes = value ? [this.ownerDocument.createTextNode(value)] : []
    for (const c of this.childNodes) c.parentNode = this
  }
}

class FakeText extends FakeNode {
  data: string
  constructor(data: string, ownerDocument: FakeDocument) {
    super(3, '#text', ownerDocument)
    this.data = data
  }
  get nodeValue(): string {
    return this.data
  }
  set nodeValue(value: string) {
    this.data = value
  }
  override get textContent(): string {
    return this.data
  }
  override set textContent(value: string) {
    this.data = value
  }
}

class FakeElement extends FakeNode {
  tagName: string
  _className = ''
  classList: FakeClassList
  style: Record<string, string> = {}
  attributes: Record<string, string> = {}
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  constructor(tagName: string, ownerDocument: FakeDocument, namespaceURI?: string) {
    super(1, tagName.toUpperCase(), ownerDocument)
    this.tagName = tagName.toUpperCase()
    if (namespaceURI) this.namespaceURI = namespaceURI
    this.classList = new FakeClassList(this)
  }
  get className(): string {
    return this._className
  }
  set className(value: string) {
    this.classList.load(value)
  }
  setAttribute(name: string, value: string) {
    const str = String(value)
    this.attributes[name] = str
    if (name === 'class') this.className = str
  }
  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name]! : null
  }
  removeAttribute(name: string) {
    delete this.attributes[name]
    if (name === 'class') this.className = ''
  }
}

class FakeDocument extends FakeNode {
  body: FakeElement
  documentElement: FakeElement
  activeElement: FakeElement | null = null
  defaultView: Record<string, unknown> = {}
  constructor() {
    super(9, '#document', null as unknown as FakeDocument)
    this.ownerDocument = this
    this.documentElement = new FakeElement('html', this)
    this.body = new FakeElement('body', this)
    this.documentElement.appendChild(this.body)
    this.appendChild(this.documentElement)
  }
  createElement(tag: string) {
    return new FakeElement(tag, this)
  }
  createElementNS(ns: string, tag: string) {
    return new FakeElement(tag, this, ns)
  }
  createTextNode(text: string) {
    return new FakeText(text, this)
  }
  createEvent() {
    return { initEvent() {} }
  }
}

// ── Leaflet mock tracking every call and listener ───────────────────────────

type EventHandler = (event?: unknown) => void

class MockEvented {
  _handlers = new Map<string, Set<EventHandler>>()
  on = vi.fn((event: string, fn: EventHandler) => {
    let set = this._handlers.get(event)
    if (!set) {
      set = new Set()
      this._handlers.set(event, set)
    }
    set.add(fn)
    return this
  })
  off = vi.fn((event: string, fn?: EventHandler) => {
    if (!fn) this._handlers.delete(event)
    else this._handlers.get(event)?.delete(fn)
    return this
  })
  fire(event: string, payload?: unknown) {
    for (const fn of [...(this._handlers.get(event) ?? [])]) fn(payload)
  }
  listenerCount(event: string): number {
    return this._handlers.get(event)?.size ?? 0
  }
}

class MockLayer extends MockEvented {
  _map: MockMap | null = null
  _el: FakeElement
  _tooltip: {
    content: FakeElement
    options: Record<string, unknown>
    setOpacity: ReturnType<typeof vi.fn>
  } | null = null
  _popup: {
    content: FakeElement
    options: Record<string, unknown>
  } | null = null
  options: Record<string, unknown>
  constructor(options: Record<string, unknown> = {}) {
    super()
    this.options = options
    this._el = fakeDoc.createElement('div')
    if (typeof options.className === 'string') this._el.className = options.className
  }
  addTo = vi.fn((map: MockMap) => {
    map._layers.add(this)
    this._map = map
    return this
  })
  getElement = vi.fn(() => this._el)
  bindTooltip = vi.fn((content: FakeElement, options: Record<string, unknown> = {}) => {
    this._tooltip = { content, options, setOpacity: vi.fn() }
    return this
  })
  getTooltip = vi.fn(() => this._tooltip)
  unbindTooltip = vi.fn(() => {
    this._tooltip = null
    return this
  })
  bindPopup = vi.fn((content: FakeElement, options: Record<string, unknown> = {}) => {
    this._popup = { content, options }
    return this
  })
  getPopup = vi.fn(() => this._popup)
  closePopup = vi.fn(() => this)
  unbindPopup = vi.fn(() => {
    this._popup = null
    return this
  })
}

class MockTileLayer extends MockLayer {
  url: string
  setUrl = vi.fn((url: string) => {
    this.url = url
    return this
  })
  setOpacity = vi.fn()
  setZIndex = vi.fn()
  constructor(url: string, options: Record<string, unknown> = {}) {
    super(options)
    this.url = url
  }
}

class MockCircleMarker extends MockLayer {
  latlng: unknown
  setLatLng = vi.fn((latlng: unknown) => {
    this.latlng = latlng
    return this
  })
  setRadius = vi.fn((radius: number) => {
    this.options.radius = radius
    return this
  })
  setStyle = vi.fn((style: Record<string, unknown>) => {
    this.options = { ...this.options, ...style }
    return this
  })
  constructor(latlng: unknown, options: Record<string, unknown> = {}) {
    super(options)
    this.latlng = latlng
  }
}

class MockMarker extends MockLayer {
  latlng: unknown
  setLatLng = vi.fn((latlng: unknown) => {
    this.latlng = latlng
    return this
  })
  setIcon = vi.fn((icon: unknown) => {
    this.options.icon = icon
    return this
  })
  setOpacity = vi.fn((opacity: number) => {
    this.options.opacity = opacity
    return this
  })
  setZIndexOffset = vi.fn((offset: number) => {
    this.options.zIndexOffset = offset
    return this
  })
  constructor(latlng: unknown, options: Record<string, unknown> = {}) {
    super(options)
    this.latlng = latlng
  }
}

class MockPolyline extends MockLayer {
  latlngs: unknown
  setLatLngs = vi.fn((latlngs: unknown) => {
    this.latlngs = latlngs
    return this
  })
  setStyle = vi.fn((style: Record<string, unknown>) => {
    this.options = { ...this.options, ...style }
    return this
  })
  constructor(latlngs: unknown, options: Record<string, unknown> = {}) {
    super(options)
    this.latlngs = latlngs
  }
}

class MockMap extends MockEvented {
  container: FakeElement
  options: Record<string, unknown>
  _layers = new Set<MockLayer>()
  _panes: Record<string, FakeElement | undefined> = {}
  _paneRenderers: Record<string, MockLayer | undefined> = {}
  constructor(container: FakeElement, options: Record<string, unknown> = {}) {
    super()
    this.container = container
    this.options = options
    container.classList.add('leaflet-container')
    const mapPane = fakeDoc.createElement('div')
    mapPane.className = 'leaflet-pane leaflet-map-pane'
    container.appendChild(mapPane)
    this._panes.mapPane = mapPane
  }
  getContainer = vi.fn(() => this.container)
  getPane = vi.fn((name: string) => this._panes[name])
  createPane = vi.fn((name: string, container?: FakeElement) => {
    const el = fakeDoc.createElement('div')
    el.className = `leaflet-pane leaflet-${name.replace('Pane', '')}-pane`
    ;(container ?? this._panes.mapPane!).appendChild(el)
    this._panes[name] = el
    return el
  })
  hasLayer = vi.fn((layer: MockLayer) => this._layers.has(layer))
  removeLayer = vi.fn((layer: MockLayer) => {
    this._layers.delete(layer)
    layer._map = null
    return this
  })
  remove = vi.fn(() => {
    this._layers.clear()
    this._panes = {}
  })
}

const mockState = vi.hoisted(() => ({
  maps: [] as MockMap[],
  tileLayers: [] as MockTileLayer[],
  circleMarkers: [] as MockCircleMarker[],
  markers: [] as MockMarker[],
  polylines: [] as MockPolyline[],
}))

vi.mock('leaflet', () => {
  const api = {
    map: vi.fn((el: FakeElement, options?: Record<string, unknown>) => {
      const m = new MockMap(el, options)
      mockState.maps.push(m)
      return m
    }),
    tileLayer: vi.fn((url: string, options?: Record<string, unknown>) => {
      const l = new MockTileLayer(url, options)
      mockState.tileLayers.push(l)
      return l
    }),
    circleMarker: vi.fn((latlng: unknown, options?: Record<string, unknown>) => {
      const l = new MockCircleMarker(latlng, options)
      mockState.circleMarkers.push(l)
      return l
    }),
    marker: vi.fn((latlng: unknown, options?: Record<string, unknown>) => {
      const l = new MockMarker(latlng, options)
      mockState.markers.push(l)
      return l
    }),
    polyline: vi.fn((latlngs: unknown, options?: Record<string, unknown>) => {
      const l = new MockPolyline(latlngs, options)
      mockState.polylines.push(l)
      return l
    }),
  }
  return { default: api, ...api }
})

import {
  CircleMarker,
  MapContainer,
  Marker,
  Pane,
  Polyline,
  Popup,
  TileLayer,
  Tooltip,
  useMap,
  useMapEvents,
} from './leafletReact'

let fakeDoc: FakeDocument
let host: FakeElement
let root: Root

beforeEach(() => {
  mockState.maps.length = 0
  mockState.tileLayers.length = 0
  mockState.circleMarkers.length = 0
  mockState.markers.length = 0
  mockState.polylines.length = 0

  fakeDoc = new FakeDocument()
  host = fakeDoc.createElement('div')
  fakeDoc.body.appendChild(host)
  const fakeWindow = {
    document: fakeDoc,
    navigator: globalThis.navigator,
    HTMLElement: FakeElement,
    HTMLIFrameElement: class {},
    SVGElement: FakeElement,
    Element: FakeElement,
    Node: FakeNode,
    Text: FakeText,
  }
  fakeDoc.defaultView = fakeWindow
  vi.stubGlobal('window', fakeWindow)
  vi.stubGlobal('document', fakeDoc)
  vi.stubGlobal('HTMLElement', FakeElement)
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('Node', FakeNode)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  root = createRoot(host as unknown as HTMLElement)
})

afterEach(() => {
  if (root) {
    act(() => {
      root.unmount()
    })
  }
  vi.unstubAllGlobals()
})

function render(node: React.ReactNode) {
  act(() => {
    root.render(node)
  })
}

describe('leafletReact', () => {
  test('test_mapContainer_mountAndUnmount_forwardsOptionsPreservesLeafletClassesAndRemovesMap', () => {
    let seenMap: L.Map | null = null
    function Child() {
      seenMap = useMap()
      return null
    }

    render(
      React.createElement(
        MapContainer,
        {
          center: [30, 0],
          zoom: 3,
          minZoom: 2,
          maxZoom: 18,
          maxBounds: [
            [-85, -180],
            [85, 180],
          ],
          maxBoundsViscosity: 1.0,
          worldCopyJump: true,
          zoomControl: false,
          attributionControl: false,
          preferCanvas: true,
          boxZoom: false,
          className: 'map-logical-mode',
          style: { width: '100%', height: '100%' },
        },
        React.createElement(Child),
      ),
    )

    expect(mockState.maps).toHaveLength(1)
    const map = mockState.maps[0]!
    expect(seenMap).toBe(map)
    expect(map.options).toMatchObject({
      center: [30, 0],
      zoom: 3,
      minZoom: 2,
      maxZoom: 18,
      maxBounds: [
        [-85, -180],
        [85, 180],
      ],
      maxBoundsViscosity: 1.0,
      worldCopyJump: true,
      zoomControl: false,
      attributionControl: false,
      preferCanvas: true,
      boxZoom: false,
    })
    expect(map.container.classList.contains('leaflet-container')).toBe(true)
    expect(map.container.classList.contains('map-logical-mode')).toBe(true)

    render(
      React.createElement(MapContainer, {
        center: [40, 10],
        zoom: 5,
        className: 'map-alt',
      }),
    )
    expect(mockState.maps).toHaveLength(1)
    expect(map.container.classList.contains('leaflet-container')).toBe(true)
    expect(map.container.classList.contains('map-logical-mode')).toBe(false)
    expect(map.container.classList.contains('map-alt')).toBe(true)

    act(() => {
      root.unmount()
    })
    expect(map.remove).toHaveBeenCalledTimes(1)
    root = createRoot(host as unknown as HTMLElement)
  })

  test('test_useMap_outsideMapContainer_throwsClearError', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    function Bad() {
      useMap()
      return null
    }
    expect(() => render(React.createElement(Bad))).toThrow(/MapContainer/)
    errSpy.mockRestore()
  })

  test('test_useMapEvents_inlineHandlerSwapAndKeyChange_avoidsChurnAndCleansUp', () => {
    const calls: string[] = []
    let returnedMap: L.Map | null = null
    let setVersion!: (v: number) => void
    let setWithClick!: (on: boolean) => void

    function Watcher() {
      const [version, _setVersion] = useState(1)
      const [withClick, _setWithClick] = useState(false)
      setVersion = _setVersion
      setWithClick = _setWithClick
      returnedMap = useMapEvents(
        withClick
          ? {
              zoomend: () => calls.push(`zoom-${version}`),
              click: () => calls.push(`click-${version}`),
            }
          : {
              zoomend: () => calls.push(`zoom-${version}`),
            },
      )
      return null
    }

    render(React.createElement(MapContainer, null, React.createElement(Watcher)))
    const map = mockState.maps[0]!
    expect(returnedMap).toBe(map)
    expect(map.on).toHaveBeenCalledTimes(1)
    expect(map.off).toHaveBeenCalledTimes(0)

    map.fire('zoomend')
    expect(calls).toEqual(['zoom-1'])

    act(() => setVersion(2))
    expect(map.on).toHaveBeenCalledTimes(1)
    expect(map.off).toHaveBeenCalledTimes(0)
    map.fire('zoomend')
    expect(calls).toEqual(['zoom-1', 'zoom-2'])

    act(() => setWithClick(true))
    expect(map.listenerCount('click')).toBe(1)
    expect(map.listenerCount('zoomend')).toBe(1)
    map.fire('click')
    expect(calls).toEqual(['zoom-1', 'zoom-2', 'click-2'])

    act(() => setWithClick(false))
    expect(map.listenerCount('click')).toBe(0)
    expect(map.listenerCount('zoomend')).toBe(1)

    render(React.createElement(MapContainer, null))
    expect(map.listenerCount('zoomend')).toBe(0)
  })

  test('test_tileLayer_urlAndOptionUpdates_updatesInPlaceAndRemovesOnUnmount', () => {
    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(TileLayer, { url: 'https://tiles/{z}/{x}/{y}.png', attribution: 'OSM', noWrap: true }),
      ),
    )
    const map = mockState.maps[0]!
    expect(mockState.tileLayers).toHaveLength(1)
    const tile = mockState.tileLayers[0]!
    expect(tile.url).toBe('https://tiles/{z}/{x}/{y}.png')
    expect(tile.options).toMatchObject({ attribution: 'OSM', noWrap: true })

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(TileLayer, {
          url: 'https://alt/{z}/{x}/{y}.png',
          attribution: 'OSM',
          noWrap: true,
          opacity: 0.6,
          zIndex: 4,
        }),
      ),
    )
    expect(mockState.tileLayers).toHaveLength(1)
    expect(tile.setUrl).toHaveBeenCalledWith('https://alt/{z}/{x}/{y}.png')
    expect(tile.setOpacity).toHaveBeenCalledWith(0.6)
    expect(tile.setZIndex).toHaveBeenCalledWith(4)

    render(React.createElement(MapContainer, null))
    expect(map.removeLayer).toHaveBeenCalledWith(tile)
  })

  test('test_pane_nestingZIndexStyleUpdatesAndRendererCleanup_worksWithoutLeaks', () => {
    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          Pane,
          { name: 'circuits', style: { zIndex: 399 }, className: 'first-cls' },
          React.createElement(Pane, { name: 'arcLabels', style: { zIndex: 400 } }),
          React.createElement(Pane, { name: 'endLabels', pane: 'mapPane', style: { zIndex: 402 } }),
        ),
      ),
    )
    const map = mockState.maps[0]!
    const circuits = map.getPane('circuits')!
    const arcLabels = map.getPane('arcLabels')!
    const endLabels = map.getPane('endLabels')!

    expect(circuits.style.zIndex).toBe('399')
    expect(circuits.classList.contains('leaflet-pane')).toBe(true)
    expect(circuits.classList.contains('first-cls')).toBe(true)
    expect(arcLabels.parentNode).toBe(circuits)
    expect(arcLabels.style.zIndex).toBe('400')
    expect(endLabels.parentNode).toBe(map.getPane('mapPane'))
    expect(endLabels.style.zIndex).toBe('402')

    // Simulate a Leaflet SVG renderer attached to the `circuits` pane.
    const fakeRenderer = new MockLayer()
    fakeRenderer.addTo(map)
    map._paneRenderers.circuits = fakeRenderer

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(Pane, { name: 'circuits', style: { opacity: '0.5' }, className: 'second-cls' }),
      ),
    )
    expect(circuits.style.zIndex).toBe('')
    expect(circuits.style.opacity).toBe('0.5')
    expect(circuits.classList.contains('first-cls')).toBe(false)
    expect(circuits.classList.contains('second-cls')).toBe(true)
    expect(map.removeLayer).not.toHaveBeenCalledWith(fakeRenderer)

    render(React.createElement(MapContainer, null))
    expect(map.removeLayer).toHaveBeenCalledWith(fakeRenderer)
    expect(map._paneRenderers.circuits).toBeUndefined()
    expect(map.getPane('circuits')).toBeUndefined()
    expect(circuits.parentNode).toBeNull()
    expect(map.getPane('mapPane')).toBeDefined()
  })

  test('test_pane_existingBuiltInPane_isNotRemovedOnUnmount', () => {
    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(Pane, { name: 'mapPane', className: 'custom-map-pane' }),
      ),
    )
    const map = mockState.maps[0]!
    const mapPane = map.getPane('mapPane')!
    expect(mapPane.classList.contains('custom-map-pane')).toBe(true)

    render(React.createElement(MapContainer, null))
    expect(map.getPane('mapPane')).toBe(mapPane)
    expect(mapPane.parentNode).toBe(map.container)
    expect(mapPane.classList.contains('custom-map-pane')).toBe(false)
  })

  test('test_circleMarker_updatesInPlaceForwardsRefAndInheritsPane', () => {
    const markerRef = createRef<L.CircleMarker>()
    const pathOpts1 = { color: '#111', weight: 2 }
    const pathOpts2 = { color: '#222', weight: 3 }
    const log: string[] = []

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          Pane,
          { name: 'sites', style: { zIndex: 401 } },
          React.createElement(CircleMarker, {
            ref: markerRef,
            center: [10, 20],
            radius: 7,
            interactive: false,
            bubblingMouseEvents: false,
            pathOptions: pathOpts1,
            eventHandlers: { click: () => log.push('v1') },
          }),
        ),
      ),
    )
    const map = mockState.maps[0]!
    expect(mockState.circleMarkers).toHaveLength(1)
    const cm = mockState.circleMarkers[0]!
    expect(markerRef.current).toBe(cm)
    expect(cm.options).toMatchObject({
      pane: 'sites',
      radius: 7,
      interactive: false,
      bubblingMouseEvents: false,
      color: '#111',
      weight: 2,
    })

    // Re-render with fresh tuple having identical coords and same pathOptions ref.
    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          Pane,
          { name: 'sites', style: { zIndex: 401 } },
          React.createElement(CircleMarker, {
            ref: markerRef,
            center: [10, 20],
            radius: 7,
            interactive: false,
            bubblingMouseEvents: false,
            pathOptions: pathOpts1,
            eventHandlers: { click: () => log.push('v2') },
          }),
        ),
      ),
    )
    expect(cm.setLatLng).not.toHaveBeenCalled()
    expect(cm.setStyle).not.toHaveBeenCalled()
    expect(cm.on).toHaveBeenCalledTimes(1)
    cm.fire('click')
    expect(log).toEqual(['v2'])

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          Pane,
          { name: 'sites', style: { zIndex: 401 } },
          React.createElement(CircleMarker, {
            ref: markerRef,
            center: [11, 21],
            radius: 10,
            interactive: false,
            bubblingMouseEvents: false,
            pathOptions: pathOpts2,
            eventHandlers: { click: () => log.push('v3') },
          }),
        ),
      ),
    )
    expect(mockState.circleMarkers).toHaveLength(1)
    expect(cm.setLatLng).toHaveBeenCalledWith([11, 21])
    expect(cm.setRadius).toHaveBeenCalledWith(10)
    expect(cm.setStyle).toHaveBeenCalledWith(pathOpts2)

    render(React.createElement(MapContainer, null))
    expect(markerRef.current).toBeNull()
    expect(map.removeLayer).toHaveBeenCalledWith(cm)
  })

  test('test_marker_forwardsRefSkipsUnchangedIconAndUpdatesOptions', () => {
    const markerRef = createRef<L.Marker>()
    const icon1 = { html: '<b>a</b>' } as unknown as L.DivIcon
    const icon2 = { html: '<b>b</b>' } as unknown as L.DivIcon
    const clicks: string[] = []

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(Marker, {
          ref: markerRef,
          position: [48.8, 2.3],
          icon: icon1,
          pane: 'routerPods',
          interactive: true,
          opacity: 0.9,
          zIndexOffset: 10,
          eventHandlers: { click: () => clicks.push('first') },
        }),
      ),
    )
    const map = mockState.maps[0]!
    const m = mockState.markers[0]!
    expect(markerRef.current).toBe(m)
    expect(markerRef.current?.getElement()).toBe(m._el)
    expect(m.options).toMatchObject({ pane: 'routerPods', icon: icon1, interactive: true, opacity: 0.9, zIndexOffset: 10 })

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(Marker, {
          ref: markerRef,
          position: [48.8, 2.3],
          icon: icon1,
          pane: 'routerPods',
          interactive: true,
          opacity: 0.9,
          zIndexOffset: 10,
          eventHandlers: { click: () => clicks.push('second') },
        }),
      ),
    )
    expect(m.setIcon).not.toHaveBeenCalled()
    expect(m.setLatLng).not.toHaveBeenCalled()
    m.fire('click')
    expect(clicks).toEqual(['second'])

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(Marker, {
          ref: markerRef,
          position: [51.5, -0.1],
          icon: icon2,
          pane: 'routerPods',
          interactive: true,
          opacity: 0.5,
          zIndexOffset: 25,
        }),
      ),
    )
    expect(mockState.markers).toHaveLength(1)
    expect(m.setIcon).toHaveBeenCalledWith(icon2)
    expect(m.setLatLng).toHaveBeenCalledWith([51.5, -0.1])
    expect(m.setOpacity).toHaveBeenCalledWith(0.5)
    expect(m.setZIndexOffset).toHaveBeenCalledWith(25)
    expect(m.listenerCount('click')).toBe(0)

    render(React.createElement(MapContainer, null))
    expect(markerRef.current).toBeNull()
    expect(map.removeLayer).toHaveBeenCalledWith(m)
  })

  test('test_polyline_updatesWithoutRecreationPreservesExternalClassesAndHandlesInlineCallbackRef', () => {
    const pos1: [number, number][] = [
      [0, 0],
      [1, 1],
    ]
    const pos2: [number, number][] = [
      [0, 0],
      [2, 2],
    ]
    const opts1 = { color: '#000', weight: 2, dashArray: '4 4' }
    const opts2 = { color: '#f00', weight: 4, dashArray: undefined }
    const refCalls: (L.Polyline | null)[] = []
    const events: string[] = []

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(Polyline, {
          ref: (l) => {
            refCalls.push(l)
          },
          positions: pos1,
          pathOptions: opts1,
          className: 'lv-arc',
          bubblingMouseEvents: false,
          eventHandlers: {
            tooltipopen: () => events.push('tip-open'),
          },
        }),
      ),
    )
    const map = mockState.maps[0]!
    expect(mockState.polylines).toHaveLength(1)
    const poly = mockState.polylines[0]!
    expect(refCalls).toEqual([poly])
    expect(poly.options).toMatchObject({ color: '#000', weight: 2, dashArray: '4 4', bubblingMouseEvents: false })

    // Simulate external alert class toggled directly by CircuitPolylines.syncAlertClasses.
    poly._el.classList.add('link-down-blink-line')

    // Inline callback ref changes every render: must NOT recreate the polyline.
    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(Polyline, {
          ref: (l) => {
            refCalls.push(l)
          },
          positions: pos1,
          pathOptions: opts1,
          className: 'lv-arc',
          bubblingMouseEvents: false,
          eventHandlers: {
            tooltipopen: () => events.push('tip-open-2'),
          },
        }),
      ),
    )
    expect(mockState.polylines).toHaveLength(1)
    expect(refCalls).toEqual([poly, null, poly])
    expect(poly.setLatLngs).not.toHaveBeenCalled()
    expect(poly.setStyle).not.toHaveBeenCalled()
    expect(poly._el.classList.contains('link-down-blink-line')).toBe(true)
    poly.fire('tooltipopen')
    expect(events).toEqual(['tip-open-2'])

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(Polyline, {
          positions: pos2,
          pathOptions: opts2,
          className: 'lv-arc-active',
          bubblingMouseEvents: false,
        }),
      ),
    )
    expect(mockState.polylines).toHaveLength(1)
    expect(refCalls).toEqual([poly, null, poly, null])
    expect(poly.setLatLngs).toHaveBeenCalledWith(pos2)
    // dashArray: undefined must be preserved so Leaflet clears stroke-dasharray.
    expect(poly.setStyle).toHaveBeenCalledWith(opts2)
    expect('dashArray' in poly.setStyle.mock.calls[0]![0]).toBe(true)
    expect(poly._el.classList.contains('lv-arc')).toBe(false)
    expect(poly._el.classList.contains('lv-arc-active')).toBe(true)
    expect(poly._el.classList.contains('link-down-blink-line')).toBe(true)

    render(React.createElement(MapContainer, null))
    expect(map.removeLayer).toHaveBeenCalledWith(poly)
    expect(refCalls).toEqual([poly, null, poly, null])
  })

  test('test_pane_unmountWithChildLayers_removesChildrenBeforeRendererAndPane', () => {
    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          Pane,
          { name: 'circuits', style: { zIndex: 399 } },
          React.createElement(Polyline, {
            positions: [
              [0, 0],
              [1, 1],
            ],
          }),
          React.createElement(CircleMarker, { center: [0, 0], radius: 5 }),
        ),
      ),
    )

    const map = mockState.maps[0]!
    const paneEl = map.getPane('circuits')!
    const poly = mockState.polylines[0]!
    const circle = mockState.circleMarkers[0]!
    const fakeRenderer = new MockLayer()
    fakeRenderer.addTo(map)
    map._paneRenderers.circuits = fakeRenderer

    const order: string[] = []
    const origRemoveLayer = map.removeLayer.getMockImplementation()!
    map.removeLayer.mockImplementation((layer: MockLayer) => {
      if (layer === poly) order.push('polyline')
      else if (layer === circle) order.push('circle')
      else if (layer === fakeRenderer) order.push('renderer')
      else order.push('other')
      return origRemoveLayer(layer)
    })
    const origPaneRemove = paneEl.remove.bind(paneEl)
    paneEl.remove = () => {
      order.push('pane-dom')
      origPaneRemove()
    }

    render(React.createElement(MapContainer, null))

    expect(order.indexOf('polyline')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('circle')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('renderer')).toBeGreaterThan(order.indexOf('polyline'))
    expect(order.indexOf('renderer')).toBeGreaterThan(order.indexOf('circle'))
    expect(order.indexOf('pane-dom')).toBeGreaterThan(order.indexOf('renderer'))
    expect(order.filter((x) => x === 'polyline')).toHaveLength(1)
    expect(order.filter((x) => x === 'circle')).toHaveLength(1)
    expect(order.filter((x) => x === 'renderer')).toHaveLength(1)
    expect(map._paneRenderers.circuits).toBeUndefined()
    expect(map.getPane('circuits')).toBeUndefined()
  })

  test('test_mapContainer_unmountWithCreatedPaneAndChildren_cleansUpSafely', () => {
    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          Pane,
          { name: 'circuits', style: { zIndex: 399 } },
          React.createElement(Polyline, {
            positions: [
              [0, 0],
              [1, 1],
            ],
          }),
          React.createElement(CircleMarker, { center: [0, 0], radius: 5 }),
        ),
      ),
    )

    const map = mockState.maps[0]!
    const paneEl = map.getPane('circuits')!
    const fakeRenderer = new MockLayer()
    fakeRenderer.addTo(map)
    map._paneRenderers.circuits = fakeRenderer

    act(() => {
      root.unmount()
    })

    expect(map.remove).toHaveBeenCalledTimes(1)
    expect(map.removeLayer).not.toHaveBeenCalled()
    expect(map._paneRenderers.circuits).toBeUndefined()
    expect(paneEl.parentNode).toBeNull()
    root = createRoot(host as unknown as HTMLElement)
  })

  test('test_marker_callbackRefCleanupFunction_invokesCleanupInsteadOfNull', () => {
    const refCalls: (L.Marker | null)[] = []
    const cleanup = vi.fn()
    const callbackRef = (instance: L.Marker | null) => {
      refCalls.push(instance)
      return cleanup
    }

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(Marker, { ref: callbackRef, position: [10, 20] }),
      ),
    )
    const m = mockState.markers[0]!
    expect(refCalls).toEqual([m])
    expect(cleanup).not.toHaveBeenCalled()

    // Unmount: React 19 invokes the returned cleanup instead of calling ref(null).
    render(React.createElement(MapContainer, null))
    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(refCalls).toEqual([m])
  })

  test('test_tooltipAndPopup_portalContentUpdatesWithoutRebindingAndRespectsDefaultPane', () => {
    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          Pane,
          { name: 'sites', style: { zIndex: 401 } },
          React.createElement(
            CircleMarker,
            { center: [0, 0], radius: 6 },
            React.createElement(
              Tooltip,
              { direction: 'top', offset: [0, -6], sticky: true, opacity: 0.9 },
              React.createElement('span', null, 'Paris v1'),
            ),
            React.createElement(
              Popup,
              { pane: 'popupPane', className: 'stack-popup', maxWidth: 280, minWidth: 120 },
              React.createElement('div', null, 'Choose A'),
            ),
          ),
        ),
      ),
    )

    const cm = mockState.circleMarkers[0]!
    expect(cm.bindTooltip).toHaveBeenCalledTimes(1)
    expect(cm.bindPopup).toHaveBeenCalledTimes(1)

    const tooltipEl = cm._tooltip!.content
    const popupEl = cm._popup!.content
    expect(cm._tooltip!.options).toEqual({ direction: 'top', offset: [0, -6], sticky: true, opacity: 0.9 })
    expect('pane' in cm._tooltip!.options).toBe(false)
    expect(tooltipEl.textContent).toBe('Paris v1')

    expect(cm._popup!.options).toEqual({ pane: 'popupPane', className: 'stack-popup', maxWidth: 280, minWidth: 120 })
    expect(popupEl.textContent).toBe('Choose A')

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          Pane,
          { name: 'sites', style: { zIndex: 401 } },
          React.createElement(
            CircleMarker,
            { center: [0, 0], radius: 6 },
            React.createElement(
              Tooltip,
              { direction: 'top', offset: [0, -6], sticky: true, opacity: 0.4 },
              React.createElement('span', null, 'Paris v2'),
            ),
            React.createElement(
              Popup,
              { pane: 'popupPane', className: 'stack-popup', maxWidth: 280, minWidth: 120 },
              React.createElement('div', null, 'Choose B'),
            ),
          ),
        ),
      ),
    )

    expect(cm.bindTooltip).toHaveBeenCalledTimes(1)
    expect(cm.bindPopup).toHaveBeenCalledTimes(1)
    expect(tooltipEl.textContent).toBe('Paris v2')
    expect(cm._tooltip!.setOpacity).toHaveBeenCalledWith(0.4)
    expect(popupEl.textContent).toBe('Choose B')

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          Pane,
          { name: 'sites', style: { zIndex: 401 } },
          React.createElement(CircleMarker, { center: [0, 0], radius: 6 }),
        ),
      ),
    )
    expect(cm.unbindTooltip).toHaveBeenCalledTimes(1)
    expect(cm.unbindPopup).toHaveBeenCalledTimes(1)
  })

  test('test_popup_unmount_callsClosePopupBeforeUnbindPopup', () => {
    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          CircleMarker,
          { center: [0, 0], radius: 6 },
          React.createElement(Popup, null, React.createElement('div', null, 'Details')),
        ),
      ),
    )

    const cm = mockState.circleMarkers[0]!
    const calls: string[] = []
    cm.closePopup.mockImplementation(() => {
      calls.push('closePopup')
      return cm
    })
    cm.unbindPopup.mockImplementation(() => {
      calls.push('unbindPopup')
      cm._popup = null
      return cm
    })

    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(CircleMarker, { center: [0, 0], radius: 6 }),
      ),
    )

    expect(calls).toEqual(['closePopup', 'unbindPopup'])
  })

  test('test_pane_childrenPinnedToAnotherPane_notTornDownByAncestorPane', () => {
    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          Pane,
          { name: 'circuits', style: { zIndex: 399 } },
          React.createElement(Pane, { name: 'endLabels', pane: 'mapPane', style: { zIndex: 402 } }),
          React.createElement(Marker, { position: [1, 2], pane: 'routerPods' }),
          React.createElement(CircleMarker, { center: [0, 0], radius: 5 }),
        ),
      ),
    )

    const map = mockState.maps[0]!
    const endLabelsPane = map.getPane('endLabels')!
    const pinnedMarker = mockState.markers[0]!
    const inheritedCircle = mockState.circleMarkers[0]!

    // Reparent the ancestor pane so its useLayoutEffect teardown runs while children stay mounted.
    render(
      React.createElement(
        MapContainer,
        null,
        React.createElement(
          Pane,
          { name: 'circuits', pane: 'mapPane', style: { zIndex: 399 } },
          React.createElement(Pane, { name: 'endLabels', pane: 'mapPane', style: { zIndex: 402 } }),
          React.createElement(Marker, { position: [1, 2], pane: 'routerPods' }),
          React.createElement(CircleMarker, { center: [0, 0], radius: 5 }),
        ),
      ),
    )

    expect(map.getPane('endLabels') === endLabelsPane).toBe(true)
    expect(endLabelsPane.parentNode === map.getPane('mapPane')).toBe(true)
    expect(map.removeLayer).not.toHaveBeenCalledWith(pinnedMarker)
    expect(map.hasLayer(pinnedMarker)).toBe(true)
    expect(map.removeLayer).toHaveBeenCalledWith(inheritedCircle)
  })

  test('test_marker_paneChangeAndStrictMode_preservesLatestPropsWithoutLeaking', () => {
    const icon1 = { html: '<b>1</b>' } as unknown as L.DivIcon
    const icon2 = { html: '<b>2</b>' } as unknown as L.DivIcon

    render(
      React.createElement(
        React.StrictMode,
        null,
        React.createElement(
          MapContainer,
          null,
          React.createElement(Marker, { position: [1, 2], icon: icon1, pane: 'paneA' }),
        ),
      ),
    )
    // StrictMode runs setup -> cleanup -> setup: first map removed, second map live.
    expect(mockState.maps).toHaveLength(2)
    expect(mockState.maps[0]!.remove).toHaveBeenCalledTimes(1)
    expect(mockState.maps[1]!.remove).not.toHaveBeenCalled()
    expect(mockState.markers).toHaveLength(2)
    const activeMap = mockState.maps[1]!
    expect(activeMap.hasLayer(mockState.markers[1]!)).toBe(true)

    // Update position & icon, then switch pane: recreated marker must keep latest props.
    render(
      React.createElement(
        React.StrictMode,
        null,
        React.createElement(
          MapContainer,
          null,
          React.createElement(Marker, { position: [3, 4], icon: icon2, pane: 'paneB' }),
        ),
      ),
    )
    const recreated = mockState.markers.at(-1)!
    expect(recreated.latlng).toEqual([3, 4])
    expect(recreated.options).toMatchObject({ icon: icon2, pane: 'paneB' })
  })
})
