import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import {
  circleMarker,
  map as createMap,
  marker,
  polyline,
  tileLayer,
  type CircleMarker as LeafletCircleMarker,
  type CircleMarkerOptions,
  type DivIcon,
  type Evented,
  type Icon,
  type LatLngExpression,
  type Layer,
  type LeafletEventHandlerFn,
  type LeafletEventHandlerFnMap,
  type Map as LeafletMap,
  type MapOptions,
  type Marker as LeafletMarker,
  type PathOptions,
  type Polyline as LeafletPolyline,
  type PopupOptions,
  type TileLayer as LeafletTileLayer,
  type TileLayerOptions,
  type TooltipOptions,
} from 'leaflet'

interface LeafletContextValue {
  map: LeafletMap
  pane?: string
  layer?: Layer
  registerPaneTeardown?: (fn: () => void) => () => void
}

interface LeafletMapInternal extends LeafletMap {
  _paneRenderers?: Record<string, Layer | undefined>
  _panes?: Record<string, HTMLElement | undefined>
}

const LeafletContext = createContext<LeafletContextValue | null>(null)

function useLeafletContext(caller: string): LeafletContextValue {
  const ctx = useContext(LeafletContext)
  if (!ctx) {
    throw new Error(`${caller} must be used inside a <MapContainer>`)
  }
  return ctx
}

function compactDefined<T extends object>(obj: T): Partial<T> {
  const out: Partial<T> = {}
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      ;(out as Record<string, unknown>)[key] = value
    }
  }
  return out
}

function splitClasses(value: string | undefined): string[] {
  return value ? value.split(/\s+/).filter(Boolean) : []
}

function syncClassList(
  el: Pick<Element, 'classList'>,
  prevClassName: string | undefined,
  nextClassName: string | undefined,
): void {
  const prev = new Set(splitClasses(prevClassName))
  const next = new Set(splitClasses(nextClassName))
  for (const cls of prev) {
    if (!next.has(cls)) el.classList.remove(cls)
  }
  for (const cls of next) {
    if (!prev.has(cls)) el.classList.add(cls)
  }
}

function syncStyle(
  el: HTMLElement,
  prevStyle: CSSProperties | undefined,
  nextStyle: CSSProperties | undefined,
): void {
  const styleObj = el.style as unknown as Record<string, string>
  const prev = (prevStyle ?? {}) as Record<string, unknown>
  const next = (nextStyle ?? {}) as Record<string, unknown>
  for (const key of Object.keys(prev)) {
    if (!(key in next)) {
      styleObj[key] = ''
    }
  }
  for (const [key, value] of Object.entries(next)) {
    styleObj[key] = value == null ? '' : String(value)
  }
}

function readLatLng(expr: LatLngExpression): readonly [number, number] | null {
  if (Array.isArray(expr)) {
    return [Number(expr[0]), Number(expr[1])]
  }
  if (typeof expr === 'object' && expr !== null && 'lat' in expr && 'lng' in expr) {
    return [Number(expr.lat), Number(expr.lng)]
  }
  return null
}

function latLngChanged(prev: LatLngExpression, next: LatLngExpression): boolean {
  if (Object.is(prev, next)) return false
  const a = readLatLng(prev)
  const b = readLatLng(next)
  if (!a || !b) return true
  return a[0] !== b[0] || a[1] !== b[1]
}

function useRefBinding<T>(ref: Ref<T> | undefined, instance: T | null): void {
  useLayoutEffect(() => {
    if (!instance || !ref) return
    if (typeof ref === 'function') {
      const cleanup = ref(instance)
      return () => {
        if (typeof cleanup === 'function') {
          cleanup()
        } else {
          ref(null)
        }
      }
    }
    ref.current = instance
    return () => {
      ref.current = null
    }
  }, [ref, instance])
}

function useEventHandlers(
  target: Evented | null,
  handlers: LeafletEventHandlerFnMap | undefined,
): void {
  const handlersRef = useRef<LeafletEventHandlerFnMap | undefined>(handlers)
  handlersRef.current = handlers
  const eventKeys = handlers
    ? Object.keys(handlers)
        .filter((k) => handlers[k as keyof LeafletEventHandlerFnMap] !== undefined)
        .sort()
        .join('\0')
    : ''

  useLayoutEffect(() => {
    if (!target || !eventKeys) return
    const names = eventKeys.split('\0')
    const bound = names.map((name) => {
      const listener: LeafletEventHandlerFn = (event) => {
        const current = handlersRef.current?.[name as keyof LeafletEventHandlerFnMap]
        if (typeof current === 'function') {
          ;(current as LeafletEventHandlerFn)(event)
        }
      }
      target.on(name, listener)
      return [name, listener] as const
    })
    return () => {
      for (const [name, listener] of bound) {
        target.off(name, listener)
      }
    }
  }, [target, eventKeys])
}

function attachLayerWithTeardown<T extends Layer>(
  map: LeafletMap,
  instance: T,
  paneTeardown: ((fn: () => void) => () => void) | undefined,
  setLayer: (layer: T | null) => void,
): () => void {
  instance.addTo(map)
  let removed = false
  const teardown = () => {
    if (removed) return
    removed = true
    if (map.hasLayer(instance)) {
      map.removeLayer(instance)
    }
  }
  const unregister = paneTeardown?.(teardown)
  setLayer(instance)
  return () => {
    setLayer(null)
    unregister?.()
    teardown()
  }
}

interface BoundOverlayConfig<TOptions extends object, TBound> {
  caller: string
  pane: string | undefined
  options: TOptions
  bind: (layer: Layer, el: HTMLDivElement, opts: Partial<TOptions>) => void
  getBound: (layer: Layer) => TBound | undefined
  unbind: (layer: Layer) => void
  onBind?: (options: TOptions) => void
}

function useBoundOverlay<TOptions extends object, TBound>({
  caller,
  pane,
  options,
  bind,
  getBound,
  unbind,
  onBind,
}: BoundOverlayConfig<TOptions, TBound>): { layer: Layer; container: HTMLDivElement | null } {
  const { layer } = useLeafletContext(caller)
  if (!layer) {
    throw new Error(`${caller} must be rendered inside a Leaflet layer`)
  }
  const optionsRef = useRef(options)
  optionsRef.current = options
  const bindRef = useRef({ bind, getBound, unbind, onBind })
  bindRef.current = { bind, getBound, unbind, onBind }
  const [container, setContainer] = useState<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    const el = document.createElement('div')
    // Leave `pane` unset unless explicitly provided so Leaflet uses its default overlay pane.
    const opts = compactDefined({
      ...optionsRef.current,
      ...(pane !== undefined ? { pane } : {}),
    })
    bindRef.current.bind(layer, el, opts)
    const bound = bindRef.current.getBound(layer)
    bindRef.current.onBind?.(optionsRef.current)
    setContainer(el)
    return () => {
      setContainer(null)
      if (bound && bindRef.current.getBound(layer) === bound) {
        bindRef.current.unbind(layer)
      }
    }
  }, [layer, pane])

  return { layer, container }
}

export interface MapContainerProps extends MapOptions {
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

/** Creates a Leaflet map inside a container div and shares it with descendants via context. */
export function MapContainer({ className, style, children, ...options }: MapContainerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const initialOptionsRef = useRef<MapOptions>(options)
  const prevClassRef = useRef<string | undefined>(undefined)
  const [mapInstance, setMapInstance] = useState<LeafletMap | null>(null)

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    const instance = createMap(el, compactDefined(initialOptionsRef.current))
    setMapInstance(instance)
    return () => {
      setMapInstance(null)
      instance.remove()
    }
  }, [])

  // Sync only caller-owned class tokens so Leaflet's own classes stay intact.
  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    syncClassList(el, prevClassRef.current, className)
    prevClassRef.current = className
  }, [className])

  const contextValue = useMemo<LeafletContextValue | null>(
    () => (mapInstance ? { map: mapInstance } : null),
    [mapInstance],
  )

  return (
    <div ref={containerRef} style={style}>
      {contextValue ? (
        <LeafletContext.Provider value={contextValue}>{children}</LeafletContext.Provider>
      ) : null}
    </div>
  )
}

/** Returns the current Leaflet map instance from context. */
export function useMap(): LeafletMap {
  return useLeafletContext('useMap').map
}

/** Attaches Leaflet map event listeners using ref-backed dispatch so inline objects do not churn. */
export function useMapEvents(handlers: LeafletEventHandlerFnMap): LeafletMap {
  const map = useMap()
  useEventHandlers(map, handlers)
  return map
}

export interface TileLayerProps extends TileLayerOptions {
  url: string
}

/** Mounts a Leaflet tile layer and updates url, opacity, and zIndex in place. */
export function TileLayer({ url, pane, opacity, zIndex, ...rest }: TileLayerProps) {
  const ctx = useLeafletContext('TileLayer')
  const { map, pane: ctxPane, registerPaneTeardown } = ctx
  const effectivePane = pane ?? ctxPane
  const paneTeardown = effectivePane === ctxPane ? registerPaneTeardown : undefined
  const latestUrlRef = useRef(url)
  const latestOptionsRef = useRef<TileLayerOptions>({ ...rest, opacity, zIndex })
  latestUrlRef.current = url
  latestOptionsRef.current = { ...rest, opacity, zIndex }
  const prevUrlRef = useRef(url)
  const prevOpacityRef = useRef(opacity)
  const prevZIndexRef = useRef(zIndex)
  const [layer, setLayer] = useState<LeafletTileLayer | null>(null)

  useLayoutEffect(() => {
    const startUrl = latestUrlRef.current
    const startOptions = latestOptionsRef.current
    const opts = compactDefined({
      ...startOptions,
      ...(effectivePane !== undefined ? { pane: effectivePane } : {}),
    })
    const instance = tileLayer(startUrl, opts)
    prevUrlRef.current = startUrl
    prevOpacityRef.current = startOptions.opacity
    prevZIndexRef.current = startOptions.zIndex
    return attachLayerWithTeardown(map, instance, paneTeardown, setLayer)
  }, [map, effectivePane, paneTeardown])

  useLayoutEffect(() => {
    if (!layer || url === prevUrlRef.current) return
    layer.setUrl(url)
    prevUrlRef.current = url
  }, [layer, url])

  useLayoutEffect(() => {
    if (!layer || opacity === prevOpacityRef.current) return
    if (opacity !== undefined) layer.setOpacity(opacity)
    prevOpacityRef.current = opacity
  }, [layer, opacity])

  useLayoutEffect(() => {
    if (!layer || zIndex === prevZIndexRef.current) return
    if (zIndex !== undefined) layer.setZIndex(zIndex)
    prevZIndexRef.current = zIndex
  }, [layer, zIndex])

  return null
}

export interface PaneProps {
  name: string
  pane?: string
  style?: CSSProperties
  className?: string
  children?: ReactNode
}

/**
 * Ensures a Leaflet pane exists, applies style and class updates in place, and removes any
 * pane-bound renderer when a pane created by this component unmounts.
 */
export function Pane({ name, pane, style, className, children }: PaneProps) {
  const ctx = useLeafletContext('Pane')
  const { map, pane: ctxPane, registerPaneTeardown: registerParentTeardown } = ctx
  const parentPane = pane ?? ctxPane
  const parentTeardown = parentPane === ctxPane ? registerParentTeardown : undefined
  const paneElRef = useRef<HTMLElement | null>(null)
  const styleRef = useRef<CSSProperties | undefined>(style)
  const classNameRef = useRef<string | undefined>(className)
  const prevStyleRef = useRef<CSSProperties | undefined>(undefined)
  const prevClassRef = useRef<string | undefined>(undefined)
  const childTeardownsRef = useRef(new Set<() => void>())
  const [readyPane, setReadyPane] = useState<string | null>(null)

  styleRef.current = style
  classNameRef.current = className

  const registerPaneTeardown = useCallback((fn: () => void) => {
    const teardowns = childTeardownsRef.current
    teardowns.add(fn)
    return () => {
      teardowns.delete(fn)
    }
  }, [])

  useLayoutEffect(() => {
    const existing = map.getPane(name)
    const created = !existing
    const parentEl = parentPane ? map.getPane(parentPane) : undefined
    const el = existing ?? map.createPane(name, parentEl)
    paneElRef.current = el

    syncStyle(el, undefined, styleRef.current)
    prevStyleRef.current = styleRef.current
    syncClassList(el, undefined, classNameRef.current)
    prevClassRef.current = classNameRef.current

    const teardowns = childTeardownsRef.current
    let removed = false
    // Tear down descendant layers before removing the pane renderer and DOM element because
    // React runs parent useLayoutEffect cleanups before child cleanups.
    const teardown = () => {
      if (removed) return
      removed = true
      for (const fn of [...teardowns]) {
        fn()
      }
      teardowns.clear()
      if (!created) {
        syncStyle(el, prevStyleRef.current, undefined)
        syncClassList(el, prevClassRef.current, undefined)
      } else {
        const internal = map as LeafletMapInternal
        const renderer = internal._paneRenderers?.[name]
        if (renderer) {
          if (map.hasLayer(renderer)) {
            map.removeLayer(renderer)
          }
          delete internal._paneRenderers?.[name]
        }
        el.remove()
        if (internal._panes && Object.prototype.hasOwnProperty.call(internal._panes, name)) {
          delete internal._panes[name]
        }
      }
    }
    const unregister = parentTeardown?.(teardown)
    setReadyPane(name)

    return () => {
      setReadyPane(null)
      unregister?.()
      teardown()
      prevStyleRef.current = undefined
      prevClassRef.current = undefined
      paneElRef.current = null
    }
  }, [map, name, parentPane, parentTeardown])

  useLayoutEffect(() => {
    const el = paneElRef.current
    if (!el || readyPane !== name) return
    if (style !== prevStyleRef.current) {
      syncStyle(el, prevStyleRef.current, style)
      prevStyleRef.current = style
    }
    if (className !== prevClassRef.current) {
      syncClassList(el, prevClassRef.current, className)
      prevClassRef.current = className
    }
  }, [readyPane, name, style, className])

  const contextValue = useMemo<LeafletContextValue | null>(
    () => (readyPane === name ? { map, pane: name, registerPaneTeardown } : null),
    [map, readyPane, name, registerPaneTeardown],
  )

  return contextValue ? (
    <LeafletContext.Provider value={contextValue}>{children}</LeafletContext.Provider>
  ) : null
}

export interface CircleMarkerProps {
  center: LatLngExpression
  radius?: number
  pathOptions?: PathOptions
  interactive?: boolean
  bubblingMouseEvents?: boolean
  pane?: string
  className?: string
  eventHandlers?: LeafletEventHandlerFnMap
  children?: ReactNode
  ref?: Ref<LeafletCircleMarker>
}

/** Mounts a Leaflet CircleMarker and updates geometry, style, and handlers in place. */
export function CircleMarker({
  center,
  radius,
  pathOptions,
  interactive,
  bubblingMouseEvents,
  pane,
  className,
  eventHandlers,
  children,
  ref,
}: CircleMarkerProps) {
  const ctx = useLeafletContext('CircleMarker')
  const { map, pane: ctxPane, registerPaneTeardown } = ctx
  const effectivePane = pane ?? ctxPane
  const paneTeardown = effectivePane === ctxPane ? registerPaneTeardown : undefined
  const latestCenterRef = useRef(center)
  const latestRadiusRef = useRef(radius)
  const latestPathOptionsRef = useRef(pathOptions)
  const latestClassRef = useRef(className)
  latestCenterRef.current = center
  latestRadiusRef.current = radius
  latestPathOptionsRef.current = pathOptions
  latestClassRef.current = className
  const prevCenterRef = useRef(center)
  const prevRadiusRef = useRef(radius)
  const prevPathOptionsRef = useRef(pathOptions)
  const prevClassRef = useRef(className)
  const [layer, setLayer] = useState<LeafletCircleMarker | null>(null)

  useLayoutEffect(() => {
    const startCenter = latestCenterRef.current
    const startRadius = latestRadiusRef.current
    const startPathOptions = latestPathOptionsRef.current
    const startClass = latestClassRef.current
    const opts: CircleMarkerOptions = {
      ...startPathOptions,
      ...compactDefined({
        radius: startRadius,
        interactive,
        bubblingMouseEvents,
        pane: effectivePane,
        className: startClass,
      }),
    }
    const instance = circleMarker(startCenter, opts)
    prevCenterRef.current = startCenter
    prevRadiusRef.current = startRadius
    prevPathOptionsRef.current = startPathOptions
    prevClassRef.current = startClass
    return attachLayerWithTeardown(map, instance, paneTeardown, setLayer)
  }, [map, effectivePane, interactive, bubblingMouseEvents, paneTeardown])

  useLayoutEffect(() => {
    if (!layer || !latLngChanged(prevCenterRef.current, center)) return
    layer.setLatLng(center)
    prevCenterRef.current = center
  }, [layer, center])

  useLayoutEffect(() => {
    if (!layer || radius === prevRadiusRef.current) return
    if (radius !== undefined) layer.setRadius(radius)
    prevRadiusRef.current = radius
  }, [layer, radius])

  useLayoutEffect(() => {
    if (!layer || pathOptions === prevPathOptionsRef.current) return
    if (pathOptions) layer.setStyle(pathOptions)
    prevPathOptionsRef.current = pathOptions
  }, [layer, pathOptions])

  useLayoutEffect(() => {
    if (!layer || className === prevClassRef.current) return
    const el = layer.getElement?.()
    if (el?.classList) syncClassList(el, prevClassRef.current, className)
    prevClassRef.current = className
  }, [layer, className])

  useEventHandlers(layer, eventHandlers)
  useRefBinding(ref, layer)

  const contextValue = useMemo<LeafletContextValue | null>(
    () => (layer ? { map, pane: effectivePane, layer } : null),
    [map, effectivePane, layer],
  )

  return contextValue ? (
    <LeafletContext.Provider value={contextValue}>{children}</LeafletContext.Provider>
  ) : null
}

export interface MarkerProps {
  position: LatLngExpression
  icon?: Icon | DivIcon
  pane?: string
  interactive?: boolean
  opacity?: number
  zIndexOffset?: number
  eventHandlers?: LeafletEventHandlerFnMap
  children?: ReactNode
  ref?: Ref<LeafletMarker>
}

/** Mounts a Leaflet Marker, forwarding ref and skipping setIcon when the icon reference is unchanged. */
export function Marker({
  position,
  icon,
  pane,
  interactive,
  opacity,
  zIndexOffset,
  eventHandlers,
  children,
  ref,
}: MarkerProps) {
  const ctx = useLeafletContext('Marker')
  const { map, pane: ctxPane, registerPaneTeardown } = ctx
  const effectivePane = pane ?? ctxPane
  const paneTeardown = effectivePane === ctxPane ? registerPaneTeardown : undefined
  const latestPosRef = useRef(position)
  const latestIconRef = useRef(icon)
  const latestOpacityRef = useRef(opacity)
  const latestZIndexOffsetRef = useRef(zIndexOffset)
  latestPosRef.current = position
  latestIconRef.current = icon
  latestOpacityRef.current = opacity
  latestZIndexOffsetRef.current = zIndexOffset
  const prevPosRef = useRef(position)
  const prevIconRef = useRef(icon)
  const prevOpacityRef = useRef(opacity)
  const prevZIndexOffsetRef = useRef(zIndexOffset)
  const [layer, setLayer] = useState<LeafletMarker | null>(null)

  useLayoutEffect(() => {
    const startPos = latestPosRef.current
    const startIcon = latestIconRef.current
    const startOpacity = latestOpacityRef.current
    const startZIndexOffset = latestZIndexOffsetRef.current
    const opts = compactDefined({
      icon: startIcon,
      pane: effectivePane,
      interactive,
      opacity: startOpacity,
      zIndexOffset: startZIndexOffset,
    })
    const instance = marker(startPos, opts)
    prevPosRef.current = startPos
    prevIconRef.current = startIcon
    prevOpacityRef.current = startOpacity
    prevZIndexOffsetRef.current = startZIndexOffset
    return attachLayerWithTeardown(map, instance, paneTeardown, setLayer)
  }, [map, effectivePane, interactive, paneTeardown])

  useLayoutEffect(() => {
    if (!layer || !latLngChanged(prevPosRef.current, position)) return
    layer.setLatLng(position)
    prevPosRef.current = position
  }, [layer, position])

  useLayoutEffect(() => {
    if (!layer || icon === prevIconRef.current) return
    if (icon !== undefined) layer.setIcon(icon)
    prevIconRef.current = icon
  }, [layer, icon])

  useLayoutEffect(() => {
    if (!layer || opacity === prevOpacityRef.current) return
    layer.setOpacity(opacity ?? 1)
    prevOpacityRef.current = opacity
  }, [layer, opacity])

  useLayoutEffect(() => {
    if (!layer || zIndexOffset === prevZIndexOffsetRef.current) return
    layer.setZIndexOffset(zIndexOffset ?? 0)
    prevZIndexOffsetRef.current = zIndexOffset
  }, [layer, zIndexOffset])

  useEventHandlers(layer, eventHandlers)
  useRefBinding(ref, layer)

  const contextValue = useMemo<LeafletContextValue | null>(
    () => (layer ? { map, pane: effectivePane, layer } : null),
    [map, effectivePane, layer],
  )

  return contextValue ? (
    <LeafletContext.Provider value={contextValue}>{children}</LeafletContext.Provider>
  ) : null
}

export interface PolylineProps {
  positions: LatLngExpression[] | LatLngExpression[][]
  pathOptions?: PathOptions
  interactive?: boolean
  bubblingMouseEvents?: boolean
  pane?: string
  className?: string
  eventHandlers?: LeafletEventHandlerFnMap
  children?: ReactNode
  ref?: Ref<LeafletPolyline>
}

/** Mounts a Leaflet Polyline and updates coordinates, styles, classes, and handlers without recreation. */
export function Polyline({
  positions,
  pathOptions,
  interactive,
  bubblingMouseEvents,
  pane,
  className,
  eventHandlers,
  children,
  ref,
}: PolylineProps) {
  const ctx = useLeafletContext('Polyline')
  const { map, pane: ctxPane, registerPaneTeardown } = ctx
  const effectivePane = pane ?? ctxPane
  const paneTeardown = effectivePane === ctxPane ? registerPaneTeardown : undefined
  const latestPositionsRef = useRef(positions)
  const latestPathOptionsRef = useRef(pathOptions)
  const latestClassRef = useRef(className)
  latestPositionsRef.current = positions
  latestPathOptionsRef.current = pathOptions
  latestClassRef.current = className
  const prevPositionsRef = useRef(positions)
  const prevPathOptionsRef = useRef(pathOptions)
  const prevClassRef = useRef(className)
  const [layer, setLayer] = useState<LeafletPolyline | null>(null)

  useLayoutEffect(() => {
    const startPositions = latestPositionsRef.current
    const startPathOptions = latestPathOptionsRef.current
    const startClass = latestClassRef.current
    const opts = {
      ...startPathOptions,
      ...compactDefined({
        interactive,
        bubblingMouseEvents,
        pane: effectivePane,
        className: startClass,
      }),
    }
    const instance = polyline(startPositions, opts)
    prevPositionsRef.current = startPositions
    prevPathOptionsRef.current = startPathOptions
    prevClassRef.current = startClass
    return attachLayerWithTeardown(map, instance, paneTeardown, setLayer)
  }, [map, effectivePane, interactive, bubblingMouseEvents, paneTeardown])

  useLayoutEffect(() => {
    if (!layer || positions === prevPositionsRef.current) return
    layer.setLatLngs(positions)
    prevPositionsRef.current = positions
  }, [layer, positions])

  useLayoutEffect(() => {
    if (!layer || pathOptions === prevPathOptionsRef.current) return
    // Pass pathOptions untouched so explicit keys like `dashArray: undefined` clear prior SVG attributes.
    if (pathOptions) layer.setStyle(pathOptions)
    prevPathOptionsRef.current = pathOptions
  }, [layer, pathOptions])

  useLayoutEffect(() => {
    if (!layer || className === prevClassRef.current) return
    const el = layer.getElement?.()
    if (el?.classList) syncClassList(el, prevClassRef.current, className)
    prevClassRef.current = className
  }, [layer, className])

  useEventHandlers(layer, eventHandlers)
  useRefBinding(ref, layer)

  const contextValue = useMemo<LeafletContextValue | null>(
    () => (layer ? { map, pane: effectivePane, layer } : null),
    [map, effectivePane, layer],
  )

  return contextValue ? (
    <LeafletContext.Provider value={contextValue}>{children}</LeafletContext.Provider>
  ) : null
}

export interface TooltipProps extends TooltipOptions {
  children?: ReactNode
}

/** Binds a detached DOM node as the parent layer's tooltip and portals React children into it. */
export function Tooltip({ children, pane, opacity, ...rest }: TooltipProps) {
  const prevOpacityRef = useRef(opacity)
  const { layer, container } = useBoundOverlay({
    caller: 'Tooltip',
    pane,
    options: { ...rest, opacity } as TooltipOptions,
    bind: (target, el, opts) => target.bindTooltip(el, opts),
    getBound: (target) => target.getTooltip?.(),
    unbind: (target) => target.unbindTooltip(),
    onBind: (opts) => {
      prevOpacityRef.current = opts.opacity
    },
  })

  useLayoutEffect(() => {
    if (opacity === prevOpacityRef.current) return
    if (opacity !== undefined) layer.getTooltip?.()?.setOpacity?.(opacity)
    prevOpacityRef.current = opacity
  }, [layer, opacity])

  return container ? createPortal(children, container) : null
}

export interface PopupProps extends PopupOptions {
  children?: ReactNode
}

/** Binds a detached DOM node as the parent layer's popup and portals React children into it. */
export function Popup({ children, pane, ...rest }: PopupProps) {
  const { container } = useBoundOverlay({
    caller: 'Popup',
    pane,
    options: rest as PopupOptions,
    bind: (target, el, opts) => target.bindPopup(el, opts),
    getBound: (target) => target.getPopup?.(),
    unbind: (target) => {
      target.closePopup?.()
      target.unbindPopup()
    },
  })

  return container ? createPortal(children, container) : null
}
