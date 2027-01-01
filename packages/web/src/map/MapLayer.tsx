import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CircleMarker, MapContainer, Pane, Popup, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import { computeMapBounds, type BackboneLinkReliability, type BgpExternalStub, type CircuitGroup, type CircuitLive, type CircuitRoutes, type LogicalGraph, type LogicalLayer, type ReliabilityWindow } from '@net3d/shared'
import type { Site } from '../hooks/useSites'
import { useSitePrefetch } from '../hooks/useSitePrefetch'
import { useAppStore } from '../store/useAppStore'
import { BgpOverlay } from './BgpOverlay'
import { LogicalArcs } from './LogicalOverlay'
import { SiteTooltip } from './SiteTooltip'
import { MapLegend } from './MapLegend'
import { markerColorsForRole } from './markerColors'
import { cartoTileUrl } from './tileUrl'
import { logicalLines, nodeAnchors, type ArcLine, type LogicalLinesOptions } from './arcLines'
import { LOGICAL_POD_MIN_ZOOM, placeRouterPods, stackSites } from './logicalCurves'
import { SiteStackChooser } from './SiteStackChooser'

/** Below the enter threshold (14), but close enough that entry is likely. */
const PREFETCH_ZOOM = 11
/** Stable empty link selection so the memoized map panes don't re-render on every parent render. */
const NO_LINK_KEYS: readonly string[] = []

/** Strictly below DEFAULT_THRESHOLDS.mapEnterZoom (14) so zooming to an alarm never enters 3D site view. */
const SAFE_FOCUS_MAX_ZOOM = 11

export interface MapFocusRequest {
  seq: number
  bounds: [[number, number], [number, number]]
  maxZoom: number
  paddingLeft: number
  paddingRight: number
  paddingTop?: number
  paddingBottom?: number
}

/** Transparent hit-target dimensions for site circles and link click strips (enlarged on touch). */
export function mapHitSizes(isMobile: boolean): { markerHitRadius: number; lineHitWeight: number } {
  return isMobile ? { markerHitRadius: 22, lineHitWeight: 26 } : { markerHitRadius: 16, lineHitWeight: 14 }
}


const TILE_URL = cartoTileUrl(import.meta.env.VITE_CARTO_KEY)
const TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>'

/** Feeds zoom/center signals into the navigation machine (map → site threshold). */
function MapNavWatcher({ sites, logical }: { sites: Site[]; logical: boolean }) {
  const handleMapSignals = useAppStore((s) => s.handleMapSignals)
  const prefetchSite = useSitePrefetch()

  // Leaflet zooms toward the cursor, not the center — so the criterion is
  // "a site marker is visible in the (small, high-zoom) viewport",
  // picking the one nearest the center when several are.
  const report = (map: ReturnType<typeof useMap>) => {
    // Logical mode at map level: pan/zoom the backbone graph, never zoom-enter a site.
    // This is the single gatekeeper (not the store) to avoid NAPALM-only dead ends.
    if (logical) return

    const zoom = map.getZoom()
    const viewBounds = map.getBounds()
    const centerPt = map.latLngToContainerPoint(map.getCenter())
    let best: { name: string; lat: number; lng: number } | null = null
    let bestDist = Infinity
    for (const s of sites) {
      if (s.latitude === null || s.longitude === null) continue
      if (!viewBounds.contains([s.latitude, s.longitude])) continue
      const pt = map.latLngToContainerPoint([s.latitude, s.longitude])
      const d = Math.hypot(pt.x - centerPt.x, pt.y - centerPt.y)
      if (d < bestDist) {
        bestDist = d
        best = { name: s.name, lat: s.latitude, lng: s.longitude }
      }
    }
    if (best && zoom >= PREFETCH_ZOOM) prefetchSite(best.name)
    handleMapSignals(zoom, best)
  }

  const map = useMapEvents({
    zoomend: () => report(map),
    moveend: () => report(map),
  })
  return null
}

/** Restores the stored map view when navigation returns to the map. */
function MapViewRestorer() {
  const map = useMap()
  const level = useAppStore((s) => s.level)
  const mapView = useAppStore((s) => s.mapView)
  const prevLevel = useRef(level)

  useEffect(() => {
    if (level === 'map' && prevLevel.current !== 'map' && mapView) {
      map.setView(mapView.center, mapView.zoom, { animate: false })
    }
    prevLevel.current = level
  }, [level, mapView, map])
  return null
}

function FitToSites({ sites }: { sites: Site[] }) {
  const map = useMap()
  const backend = useAppStore((s) => s.backend)
  const backendKey = backend ?? 'default'
  const fittedBackendRef = useRef<string | null>(null)
  const sitesRef = useRef(sites)
  sitesRef.current = sites
  const hasSites = sites.length > 0

  useEffect(() => {
    if (!hasSites || fittedBackendRef.current === backendKey) return
    fittedBackendRef.current = backendKey
    const b = computeMapBounds(sitesRef.current)
    map.fitBounds(
      [
        [b.south, b.west],
        [b.north, b.east],
      ],
      { animate: false },
    )
  }, [map, backendKey, hasSites])
  return null
}

/** Flies the map to a requested alarm/issue bounding box without crossing the site-entry zoom threshold. */
function MapFocusController({ request }: { request: MapFocusRequest | null | undefined }) {
  const map = useMap() as unknown as {
    getSize?: () => { x: number; y: number }
    flyToBounds?: (
      bounds: [[number, number], [number, number]],
      options?: {
        paddingTopLeft?: [number, number]
        paddingBottomRight?: [number, number]
        maxZoom?: number
        duration?: number
      },
    ) => void
  }
  const reqRef = useRef(request)
  reqRef.current = request

  useEffect(() => {
    const req = reqRef.current
    if (!req || typeof map.flyToBounds !== 'function') return
    let padLeft = req.paddingLeft
    let padRight = req.paddingRight
    let padTop = req.paddingTop ?? 72
    let padBottom = req.paddingBottom ?? 64
    const size = typeof map.getSize === 'function' ? map.getSize() : null
    if (size && Number.isFinite(size.x) && Number.isFinite(size.y)) {
      const maxH = Math.max(0, size.x - 120)
      const sumH = padLeft + padRight
      if (sumH > maxH && sumH > 0) {
        const scale = maxH / sumH
        padLeft = Math.floor(padLeft * scale)
        padRight = Math.floor(padRight * scale)
      }
      const maxV = Math.max(0, size.y - 80)
      const sumV = padTop + padBottom
      if (sumV > maxV && sumV > 0) {
        const scale = maxV / sumV
        padTop = Math.floor(padTop * scale)
        padBottom = Math.floor(padBottom * scale)
      }
    }
    map.flyToBounds(req.bounds, {
      paddingTopLeft: [padLeft, padTop],
      paddingBottomRight: [padRight, padBottom],
      maxZoom: Math.min(req.maxZoom, SAFE_FOCUS_MAX_ZOOM),
      duration: 0.75,
    })
  }, [map, request?.seq])

  return null
}

interface MapSceneContentProps {
  sites: Site[]
  geocoded: Site[]
  baseLines: readonly ArcLine[]
  circuitGroups: CircuitGroup[]
  circuitLive: Map<string, CircuitLive> | undefined
  liveHidden: boolean
  circuitRoutes?: CircuitRoutes
  onSiteSelect: (name: string) => void
  logical: boolean
  graph: LogicalGraph | null
  hidden: ReadonlySet<LogicalLayer | 'end'>
  metricShown: boolean
  bgpStubs: BgpExternalStub[]
  bgpVisible: boolean
  selectedBgpStubId: string | null
  focusedBgpStubId: string | null
  onSelectBgpStub?: (id: string | null) => void
  selectedLinkKeys: readonly string[]
  focusedLinkKey: string | null
  onSelectLinkKey?: (key: string | null, opts?: { additive?: boolean; overlapKeys?: readonly string[] | null }) => void
  onClearFocus?: () => void
  alarmsPanelOpen: boolean
  bgpPanelOpen: boolean
  externalHighlightedStubIds?: ReadonlySet<string>
  focusRequest: MapFocusRequest | null
  siteEdges: [string, string][]
  zoom: number
  onZoomChange: (zoom: number) => void
  reliabilityShown: boolean
  reliabilityLinks?: readonly BackboneLinkReliability[]
  reliabilityWindow?: ReliabilityWindow
  mobile: boolean
}

const HIT_CIRCLE_OPTIONS = { stroke: false, fill: true, fillOpacity: 0 } as const
const dotPathOptionsCache = new Map<string, { color: string; weight: number; fillColor: string; fillOpacity: number }>()
const multiRingPathOptionsCache = new Map<string, { color: string; weight: number; dashArray: string; fill: false; opacity: number }>()

function cachedDotOptions(role: Site['role']) {
  const mc = markerColorsForRole(role)
  const key = `${mc.color}|${mc.fill}`
  let opts = dotPathOptionsCache.get(key)
  if (!opts) {
    opts = { color: mc.color, weight: 2, fillColor: mc.fill, fillOpacity: 0.85 }
    dotPathOptionsCache.set(key, opts)
  }
  return opts
}

function cachedMultiRingOptions(role: Site['role']) {
  const mc = markerColorsForRole(role)
  let opts = multiRingPathOptionsCache.get(mc.color)
  if (!opts) {
    opts = { color: mc.color, weight: 1.5, dashArray: '3 2.5', fill: false, opacity: 0.7 }
    multiRingPathOptionsCache.set(mc.color, opts)
  }
  return opts
}

/** Memoized site markers pane: stable center tuples, cached pathOptions, and ref-backed handlers stop 5s poll DOM churn. */
const SiteMarkersPane = memo(function SiteMarkersPane({
  visibleSites,
  showWideMultiRings,
  multiRouterSiteNames,
  prefetchSite,
  setMapView,
  onSiteSelect,
  zoom,
  mobile = false,
}: {
  visibleSites: Site[]
  zoom: number
  showWideMultiRings: boolean
  multiRouterSiteNames: ReadonlySet<string> | undefined
  prefetchSite: (name: string) => void
  setMapView: (view: { center: [number, number]; zoom: number }) => void
  onSiteSelect: (name: string) => void
  mobile?: boolean
}) {
  const { markerHitRadius } = mapHitSizes(mobile)
  const map = useMap()
  const actionRef = useRef({ prefetchSite, setMapView, onSiteSelect, map })
  actionRef.current = { prefetchSite, setMapView, onSiteSelect, map }

  const entries = useMemo(
    () =>
      visibleSites.map((s) => {
        const center: [number, number] = [s.latitude!, s.longitude!]
        return {
          site: s,
          center,
          dotOptions: cachedDotOptions(s.role),
          ringOptions: cachedMultiRingOptions(s.role),
          eventHandlers: {
            mouseover: () => actionRef.current.prefetchSite(s.name),
            click: () => {
              const a = actionRef.current
              a.setMapView({ center, zoom: 13 })
              a.onSiteSelect(s.name)
            },
          },
        }
      }),
    [visibleSites],
  )

  // One hit circle per group of overlapping dots; a stack of 2+ opens a pick-a-site list instead of zooming.
  const stacks = useMemo(
    () =>
      stackSites(visibleSites, zoom).map((group) => {
        const names = group.map((s) => s.name)
        const onChoose = (name: string) => {
          const a = actionRef.current
          a.map.closePopup()
          const s = group.find((g) => g.name === name)!
          a.setMapView({ center: [s.latitude!, s.longitude!], zoom: 13 })
          a.onSiteSelect(name)
        }
        return { group, names, onChoose }
      }),
    [visibleSites, zoom],
  )
  // Prefetch only the site the pointer is on, never the whole stack (SWR herd).
  const onStackHover = useCallback((name: string) => actionRef.current.prefetchSite(name), [])
  const entryByName = useMemo(() => new Map(entries.map((e) => [e.site.name, e])), [entries])

  return (
    <Pane name="sites" style={{ zIndex: 401 }}>
      {showWideMultiRings &&
        entries.map(({ site: s, center, ringOptions }) => {
          if (!multiRouterSiteNames?.has(s.name)) return null
          return (
            <CircleMarker
              key={`multi-ring-${s.id ?? s.name}`}
              center={center}
              radius={10.5}
              interactive={false}
              pathOptions={ringOptions}
            />
          )
        })}
      {entries.map(({ site: s, center, dotOptions }) => (
        <CircleMarker
          key={s.id ?? `dot-${s.name}`}
          // Visual dot only — the transparent hit circle below carries interaction.
          center={center}
          radius={7}
          interactive={false}
          pathOptions={dotOptions}
        />
      ))}
      {stacks.map(({ group, names, onChoose }) => {
        const { site: s, center, eventHandlers } = entryByName.get(names[0]!)!
        if (group.length === 1) {
          return (
            // Enlarged transparent click target: easy to hit, painted above the dot.
            <CircleMarker
              key={`hit-${s.id ?? s.name}`}
              center={center}
              radius={markerHitRadius}
              pathOptions={HIT_CIRCLE_OPTIONS}
              eventHandlers={eventHandlers}
            >
              <Tooltip direction="top" offset={[0, -6]}>
                <SiteTooltip site={s} />
              </Tooltip>
            </CircleMarker>
          )
        }
        return (
          <CircleMarker key={`stack-${names.join('|')}`} center={center} radius={markerHitRadius} pathOptions={HIT_CIRCLE_OPTIONS}>
            <Tooltip direction="top" offset={[0, -6]}>
              <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11 }}>
                {`${names.length} sites here: ${names.join(', ')}`}
                <br />
                click to choose
              </div>
            </Tooltip>
            {/* Explicit pane: inside the "sites" pane (z 401) the marker-pane pills (z 600) cover the list. */}
            <Popup pane="popupPane">
              <SiteStackChooser names={names} onChoose={onChoose} onHover={onStackHover} mobile={mobile} />
            </Popup>
          </CircleMarker>
        )
      })}
    </Pane>
  )
})

/** Inner map scene bound to Leaflet's `zoomend` (never `moveend`) for zoom-adaptive Logical geometry. */
function MapSceneContent({
  sites,
  geocoded,
  baseLines,
  circuitGroups,
  circuitLive,
  liveHidden,
  circuitRoutes,
  onSiteSelect,
  logical,
  graph,
  hidden,
  metricShown,
  bgpStubs,
  bgpVisible,
  selectedBgpStubId,
  focusedBgpStubId,
  onSelectBgpStub,
  selectedLinkKeys,
  focusedLinkKey,
  onSelectLinkKey,
  onClearFocus,
  alarmsPanelOpen,
  bgpPanelOpen,
  externalHighlightedStubIds,
  focusRequest,
  siteEdges,
  zoom,
  onZoomChange,
  reliabilityShown,
  reliabilityLinks,
  reliabilityWindow,
  mobile,
}: MapSceneContentProps) {
  const setMapView = useAppStore((s) => s.setMapView)
  const prefetchSite = useSitePrefetch()
  const map = useMap() as ReturnType<typeof useMap> & { getContainer?: () => HTMLElement | null }
  const zoomEvents = useMemo(
    () => ({
      zoomend: () => {
        if (typeof map.getZoom === 'function') onZoomChange(map.getZoom())
      },
    }),
    [map, onZoomChange],
  )
  useMapEvents(zoomEvents)
  const effectiveZoom = typeof map.getZoom === 'function' ? map.getZoom() : zoom

  // Toggle `.map-logical-mode` directly on Leaflet's container DOM because react-leaflet's
  // MapContainer freezes its `className` prop on initial mount.
  useEffect(() => {
    const container = typeof map.getContainer === 'function' ? map.getContainer() : null
    if (!container) return
    container.classList.toggle('map-logical-mode', logical)
    return () => {
      container.classList.remove('map-logical-mode')
    }
  }, [map, logical])

  // Sync zoom after child <FitToSites> runs `fitBounds(..., { animate: false })` (child effects
  // execute before parent effects, so the initial fitBounds `zoomend` fires before listeners mount).
  useEffect(() => {
    if (typeof map.getZoom !== 'function') return
    const current = map.getZoom()
    if (current !== zoom) onZoomChange(current)
  }, [map, sites, zoom, onZoomChange])

  const podLayout = useMemo(
    () => (logical ? placeRouterPods(graph, sites, baseLines, effectiveZoom) : undefined),
    [logical, graph, sites, baseLines, effectiveZoom],
  )

  const visibleSites = useMemo(
    () => (podLayout && podLayout.podSiteNames.size > 0 ? geocoded.filter((s) => !podLayout.podSiteNames.has(s.name)) : geocoded),
    [geocoded, podLayout],
  )
  const showWideMultiRings = logical && effectiveZoom < LOGICAL_POD_MIN_ZOOM && Boolean(podLayout && podLayout.multiRouterSiteNames.size > 0)

  const handlePodSiteSelect = (siteName: string) => {
    const site = sites.find((s) => s.name === siteName)
    if (site && site.latitude !== null && site.longitude !== null) {
      setMapView({ center: [site.latitude, site.longitude], zoom: Math.min(effectiveZoom, 13) })
    }
    onSiteSelect(siteName)
  }

  return (
    <>
      <TileLayer url={TILE_URL} attribution={TILE_ATTRIBUTION} noWrap />
      <FitToSites sites={sites} />
      <MapNavWatcher sites={sites} logical={logical} />
      <MapViewRestorer />
      <MapFocusController request={focusRequest} />
      {/* Links sit in a lower pane so site markers (upper pane) win the click. */}
      <Pane name="circuits" style={{ zIndex: 399 }}>
        <LogicalArcs
          graph={graph}
          sites={sites}
          groups={circuitGroups}
          circuitLive={circuitLive}
          liveHidden={liveHidden}
          hidden={hidden}
          routes={logical ? undefined : circuitRoutes}
          metric={metricShown}
          selectedKeys={selectedLinkKeys}
          focusedKey={focusedLinkKey}
          onSelectLine={(line, opts) => onSelectLinkKey?.(line?.key ?? null, opts)}
          onClearFocus={onClearFocus}
          logicalMode={logical}
          zoom={effectiveZoom}
          precomputedBaseLines={baseLines}
          precomputedPods={podLayout}
          onSelectSite={handlePodSiteSelect}
          onPrefetchSite={prefetchSite}
          reliabilityShown={reliabilityShown}
          reliabilityLinks={reliabilityLinks}
          reliabilityWindow={reliabilityWindow}
          mobile={mobile}
        />
      </Pane>
      <SiteMarkersPane
        visibleSites={visibleSites}
        zoom={effectiveZoom}
        showWideMultiRings={showWideMultiRings}
        multiRouterSiteNames={podLayout?.multiRouterSiteNames}
        prefetchSite={prefetchSite}
        setMapView={setMapView}
        onSiteSelect={onSiteSelect}
        mobile={mobile}
      />
      {/* Mount vector overlays unconditionally so their Leaflet <Pane> L.SVG renderers never unmount & leak listeners on toggle. */}
      <BgpOverlay
        visible={bgpVisible}
        stubs={bgpStubs}
        sites={sites}
        edges={siteEdges}
        selectedStubId={selectedBgpStubId}
        focusedStubId={focusedBgpStubId}
        externalHighlightedStubIds={externalHighlightedStubIds}
        alarmsPanelOpen={alarmsPanelOpen}
        bgpPanelOpen={bgpPanelOpen}
        siteCircles={logical && podLayout && podLayout.pods.length > 0 ? podLayout.clearanceCircles : undefined}
        onSelectStub={onSelectBgpStub ?? (() => {})}
        onClearFocus={onClearFocus}
      />
    </>
  )
}

export interface MapLayerProps {
  sites: Site[]
  circuitGroups: CircuitGroup[]
  circuitLive: Map<string, CircuitLive> | undefined
  /** When true, hide bandwidth utilization heat/beads while keeping down-link & error highlights active. */
  liveHidden?: boolean
  circuitRoutes?: CircuitRoutes
  routeOptions?: Omit<LogicalLinesOptions, 'useRoutes'>
  onSiteSelect: (name: string) => void
  /** Logical mode at map level: zooming in never enters a site. */
  logical: boolean
  /** Backbone graph (null without telemetry: the map then draws circuits only). */
  graph: LogicalGraph | null
  /** Hidden logical layers. */
  hidden: ReadonlySet<LogicalLayer | 'end'>
  /** When true, the map is occluded behind a site/rack scene or StatusPage and freezes prop updates. */
  mapHidden?: boolean
  /** Link labels show the IS-IS metric instead of the live rate. */
  metricShown?: boolean
  /** Filtered BGP external stubs for Model A radial overlay. */
  bgpStubs?: BgpExternalStub[]
  /** Whether the BGP external overlay is toggled on. */
  bgpVisible?: boolean
  selectedBgpStubId?: string | null
  focusedBgpStubId?: string | null
  onSelectBgpStub?: (id: string | null) => void
  selectedLinkKeys?: readonly string[]
  focusedLinkKey?: string | null
  onSelectLinkKey?: (key: string | null, opts?: { additive?: boolean; overlapKeys?: readonly string[] | null }) => void
  onClearFocus?: () => void
  /** Whether the docked right-hand Alarms panel is expanded (feeds BGP label keep-out). */
  alarmsPanelOpen?: boolean
  /** Whether the docked right-hand External Traffic panel is expanded (feeds BGP label keep-out). */
  bgpPanelOpen?: boolean
  /** BGP stub IDs hovered inside the External Traffic panel to spotlight on the map. */
  externalHighlightedStubIds?: ReadonlySet<string>
  /** Precomputed arc lines shared with the overlay and legend. */
  arcLines?: readonly ArcLine[]
  /** Imperative zoom-to-issue fly request. */
  focusRequest?: MapFocusRequest | null
  /** Color whole arcs by historical IS-IS reliability grade and swap MapLegend to ReliabilityLegend. */
  reliabilityShown?: boolean
  /** Backbone link reliability entries for World Map lens & tooltip mini-strips. */
  reliabilityLinks?: readonly BackboneLinkReliability[]
  /** Active rolling window for reliability lens & legend. */
  reliabilityWindow?: ReliabilityWindow
  /** Mobile viewport (< 768 px): enlarged tap targets, tap-only overlap list, externalized legend. */
  mobile?: boolean
}

/** Freeze MapLayer reconciliation while both prev & next renders are occluded behind Site/Rack/StatusPage. */
export function areMapLayerPropsEqual(prev: MapLayerProps, next: MapLayerProps): boolean {
  if (prev.mapHidden && next.mapHidden) return true
  if (prev.mapHidden !== next.mapHidden) return false
  const keys = Object.keys(next) as (keyof MapLayerProps)[]
  if (keys.length !== Object.keys(prev).length) return false
  for (const k of keys) {
    if (!Object.is(prev[k], next[k])) return false
  }
  return true
}

function MapLayerImpl({
  sites,
  circuitGroups,
  circuitLive,
  liveHidden = false,
  circuitRoutes,
  routeOptions,
  onSiteSelect,
  logical,
  graph,
  hidden,
  metricShown = false,
  bgpStubs = [],
  bgpVisible = false,
  selectedBgpStubId = null,
  focusedBgpStubId = null,
  onSelectBgpStub,
  selectedLinkKeys = NO_LINK_KEYS,
  focusedLinkKey = null,
  onSelectLinkKey,
  onClearFocus,
  alarmsPanelOpen = false,
  bgpPanelOpen = false,
  externalHighlightedStubIds,
  focusRequest = null,
  arcLines,
  reliabilityShown = false,
  reliabilityLinks,
  reliabilityWindow,
  mobile = false,
}: MapLayerProps) {
  const [zoom, setZoom] = useState(3)
  const geocoded = useMemo(() => sites.filter((s) => s.latitude !== null && s.longitude !== null), [sites])

  // Share the oriented App lines across the overlay and its key, also for standalone MapLayer.
  const baseLines = useMemo(
    () => arcLines ?? logicalLines(graph, nodeAnchors(graph, sites), sites, circuitGroups, hidden,
      logical ? undefined : circuitRoutes, { ...routeOptions, useRoutes: !logical }),
    [arcLines, graph, sites, circuitGroups, hidden, logical, circuitRoutes, routeOptions],
  )

  // Inter-site pairs drawn as backbone/circuit arcs so BGP stubs fan into open sectors.
  const siteEdges = useMemo<[string, string][]>(() => {
    const pairs: [string, string][] = circuitGroups.map((g) => [g.siteA, g.siteZ])
    if (graph) {
      const nodeSite = new Map<string, string>()
      for (const n of graph.nodes) {
        if (n.siteName) nodeSite.set(n.id, n.siteName)
      }
      for (const e of graph.edges) {
        const a = nodeSite.get(e.a)
        const b = nodeSite.get(e.b)
        if (a && b && a !== b) pairs.push([a, b])
      }
    }
    return pairs
  }, [circuitGroups, graph])

  return (
    <>
    <MapContainer
      className={logical ? 'map-logical-mode' : undefined}
      style={{ width: '100%', height: '100%', background: '#f4f6f8' }}
      center={[30, 0]}
      zoom={3}
      zoomControl={false}
      // Shift-click toggles links; Leaflet box-zoom would start on Shift+drag jitter and swallow the click
      boxZoom={false}
      maxBounds={[[-85, -180], [85, 180]]}
      maxBoundsViscosity={1.0}
    >
      <MapSceneContent
        sites={sites}
        geocoded={geocoded}
        baseLines={baseLines}
        circuitGroups={circuitGroups}
        circuitLive={circuitLive}
        liveHidden={liveHidden}
        circuitRoutes={circuitRoutes}
        onSiteSelect={onSiteSelect}
        logical={logical}
        graph={graph}
        hidden={hidden}
        metricShown={metricShown}
        bgpStubs={bgpStubs}
        bgpVisible={bgpVisible}
        selectedBgpStubId={selectedBgpStubId}
        focusedBgpStubId={focusedBgpStubId}
        onSelectBgpStub={onSelectBgpStub}
        selectedLinkKeys={selectedLinkKeys}
        focusedLinkKey={focusedLinkKey}
        onSelectLinkKey={onSelectLinkKey}
        onClearFocus={onClearFocus}
        alarmsPanelOpen={alarmsPanelOpen}
        bgpPanelOpen={bgpPanelOpen}
        externalHighlightedStubIds={externalHighlightedStubIds}
        focusRequest={focusRequest}
        siteEdges={siteEdges}
        zoom={zoom}
        onZoomChange={setZoom}
        reliabilityShown={reliabilityShown}
        reliabilityLinks={reliabilityLinks}
        reliabilityWindow={reliabilityWindow}
        mobile={mobile}
      />
    </MapContainer>
    {!mobile && (
      <MapLegend
        live={!!circuitLive?.size && !liveHidden}
        hasAlerts={!!circuitLive?.size}
        logical={!!graph}
        physical={!logical}
        lines={baseLines}
        logicalPods={logical && Boolean(graph) && zoom >= LOGICAL_POD_MIN_ZOOM}
        bgp={bgpVisible}
        reliabilityShown={reliabilityShown}
        reliabilityWindow={reliabilityWindow}
      />
    )}
    </>
  )
}

export const MapLayer = memo(MapLayerImpl, areMapLayerPropsEqual)
