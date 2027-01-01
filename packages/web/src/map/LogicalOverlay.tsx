import { useCallback, useEffect, useMemo, useState } from 'react'
import type { BackboneLinkReliability, CircuitGroup, CircuitLive, CircuitRoutes, LogicalGraph, LogicalLayer, ReliabilityWindow } from '@net3d/shared'
import type { Site } from '../hooks/useSites'
import { logicalLines, nodeAnchors, type ArcLine, type LatLng, type LogicalLinesOptions } from './arcLines'
import { ArcLayer } from './CircuitPolylines'
import { MARKER_RADIUS } from './arcLabels'
import {
  LOGICAL_POD_MIN_ZOOM,
  curveLogicalLines,
  placeRouterPods,
  type RouterPodsResult,
} from './logicalCurves'
import { RouterPodOverlay } from './RouterPodOverlay'
import { fanUnroutedPhysicalLines } from './physicalOverlap'

interface LogicalArcsProps {
  graph: LogicalGraph | null
  sites: Site[]
  groups: CircuitGroup[]
  circuitLive: Map<string, CircuitLive> | undefined
  /** When true, hide bandwidth heat colors/beads while keeping down-link & error highlights active. */
  liveHidden?: boolean
  hidden: ReadonlySet<LogicalLayer | 'end'>
  /** Real fiber paths by cid; routed circuits follow them instead of the arc (Physical mode only). */
  routes?: CircuitRoutes
  routeOptions?: Omit<LogicalLinesOptions, 'useRoutes'>
  /** Link labels show the IS-IS metric instead of the live rate. */
  metric?: boolean
  selectedKeys?: readonly string[]
  focusedKey?: string | null
  onSelectLine?: (line: ArcLine | null, opts?: { additive?: boolean; overlapKeys?: readonly string[] }) => void
  onClearFocus?: () => void
  /** When true, render curved schematic topology arcs and zoom-adaptive router pods. */
  logicalMode?: boolean
  /** Current map zoom level (used for Mercator pixel-consistent curves and pod bloom). */
  zoom?: number
  /** Optional precomputed base lines from parent (avoids duplicate graph pass). */
  precomputedBaseLines?: readonly ArcLine[]
  /** Optional precomputed router pod layout from parent (avoids duplicate pod layout pass). */
  precomputedPods?: RouterPodsResult
  onSelectSite?: (siteName: string) => void
  onPrefetchSite?: (siteName: string) => void
  /** Color whole arcs by historical IS-IS reliability grade and show centered SLA pills. */
  reliabilityShown?: boolean
  /** Backbone link reliability entries for matching arcs and tooltip mini-strips. */
  reliabilityLinks?: readonly BackboneLinkReliability[]
  /** Active rolling window for reliability lens & tooltip labels. */
  reliabilityWindow?: ReliabilityWindow
  /** Mobile viewport (< 768 px): enlarged hit strip and tap-only overlap picker. */
  mobile?: boolean
}

/** The world map's links: real fiber routes in Physical mode, zoom-adaptive curved schematic in Logical mode. */
export function LogicalArcs({
  graph,
  sites,
  groups,
  circuitLive,
  liveHidden = false,
  hidden,
  routes,
  routeOptions,
  metric,
  selectedKeys,
  focusedKey,
  onSelectLine,
  onClearFocus,
  logicalMode = false,
  zoom = 6,
  precomputedBaseLines,
  precomputedPods,
  onSelectSite,
  onPrefetchSite,
  reliabilityShown = false,
  reliabilityLinks,
  reliabilityWindow,
  mobile = false,
}: LogicalArcsProps) {
  const [hoveredRouterId, setHoveredRouterId] = useState<string | null>(null)
  const [pinnedRouterId, setPinnedRouterId] = useState<string | null>(null)

  const computedBaseLines = useMemo(
    () =>
      precomputedBaseLines ??
      logicalLines(
        graph,
        nodeAnchors(graph, sites),
        sites,
        groups,
        hidden,
        logicalMode ? undefined : routes,
        { ...routeOptions, useRoutes: !logicalMode },
      ),
    [precomputedBaseLines, graph, sites, groups, hidden, routes, routeOptions, logicalMode],
  )

  const defaultCircles = useMemo(
    () =>
      sites
        .filter((s) => s.latitude !== null && s.longitude !== null)
        .map((s) => ({ at: [s.latitude!, s.longitude!] as LatLng, r: MARKER_RADIUS })),
    [sites],
  )

  const podLayout = useMemo(() => {
    if (!logicalMode) return null
    return precomputedPods ?? placeRouterPods(graph, sites, computedBaseLines, zoom)
  }, [logicalMode, precomputedPods, graph, sites, computedBaseLines, zoom])

  const renderedLines = useMemo(() => {
    if (!logicalMode) return fanUnroutedPhysicalLines(computedBaseLines, zoom)
    return curveLogicalLines(computedBaseLines, sites, zoom, {
      routerAnchors: podLayout?.routerAnchors,
      expandedEndpoints: Boolean(podLayout && podLayout.pods.length > 0),
    })
  }, [logicalMode, computedBaseLines, sites, zoom, podLayout])

  const podsActive = logicalMode && zoom >= LOGICAL_POD_MIN_ZOOM && Boolean(podLayout && podLayout.pods.length > 0)
  // Reset router hover/pin state when pods unmount (zoom-out < 7 or Physical switch) so
  // zooming back in never re-applies a stale dimmed spotlight from a missed mouseout.
  useEffect(() => {
    if (!podsActive) {
      setHoveredRouterId(null)
      setPinnedRouterId(null)
    }
  }, [podsActive])
  const activeHoveredRouter =
    podsActive && hoveredRouterId && podLayout!.routerAnchors.has(hoveredRouterId) ? hoveredRouterId : null
  const activePinnedRouter =
    podsActive && pinnedRouterId && podLayout!.routerAnchors.has(pinnedRouterId) ? pinnedRouterId : null
  const activeRouter = activeHoveredRouter ?? activePinnedRouter

  const highlightedKeys = useMemo<ReadonlySet<string> | null>(() => {
    if (!activeRouter) return null
    const keys = new Set<string>()
    for (const l of renderedLines) {
      if (l.edgeNodes?.[0] === activeRouter || l.edgeNodes?.[1] === activeRouter) {
        keys.add(l.key)
      }
    }
    return keys
  }, [activeRouter, renderedLines])

  const handleTogglePinRouter = useCallback(
    (id: string) => {
      if (selectedKeys?.length) onSelectLine?.(null)
      setPinnedRouterId((cur) => (cur === id ? null : id))
    },
    [selectedKeys, onSelectLine],
  )

  const handleSelectLine = useCallback(
    (line: ArcLine | null, opts?: { additive?: boolean; overlapKeys?: readonly string[] }) => {
      if (line) setPinnedRouterId(null)
      if (!line) onSelectLine?.(null)
      else if (opts) onSelectLine?.(line, opts)
      else onSelectLine?.(line)
    },
    [onSelectLine],
  )

  const handleClearFocus = useCallback(() => {
    setPinnedRouterId(null)
    onClearFocus?.()
  }, [onClearFocus])

  return (
    <>
      <ArcLayer
        lines={renderedLines}
        live={circuitLive}
        liveHidden={liveHidden}
        circles={podLayout ? podLayout.clearanceCircles : defaultCircles}
        metric={metric}
        selectedKeys={selectedKeys}
        focusedKey={focusedKey}
        onSelectLine={handleSelectLine}
        onClearFocus={handleClearFocus}
        hoverSpotlight
        zoom={zoom}
        overlapPicker={!logicalMode}
        highlightedKeys={highlightedKeys}
        reliabilityShown={reliabilityShown}
        reliabilityLinks={reliabilityLinks}
        reliabilityWindow={reliabilityWindow}
        mobile={mobile}
      />
      <RouterPodOverlay
        pods={podsActive && podLayout ? podLayout.pods : []}
        zoom={zoom}
        hoveredRouterId={activeHoveredRouter}
        pinnedRouterId={activePinnedRouter}
        onHoverRouter={setHoveredRouterId}
        onTogglePinRouter={handleTogglePinRouter}
        onSelectSite={(siteName) => onSelectSite?.(siteName)}
        onPrefetchSite={onPrefetchSite}
      />
    </>
  )
}
