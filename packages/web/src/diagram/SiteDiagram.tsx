/**
 * Site diagram: 2D SVG view of the logical site topology.
 * Lazy loaded, owns its loading/empty states so the physical room never flashes.
 */
import { useState, useRef, useMemo, useEffect, useCallback, memo, type CSSProperties } from 'react'
import type { LogicalGraph, LogicalLayer, LogicalRulesInput, SiteTelemetry } from '@net3d/shared'
import type { RackInput } from '../lib/siteDiagramLayout'
import type { Box, Insets } from '../lib/viewBox'
import {
  layoutSiteDiagram,
  focusOf,
  shortLabel,
  overlayBox,
  fitLabel,
  OTHER,
  type SiteDiagramLayout,
  type RackColumn,
  type Glyph,
  CHIP_H,
  OVERLAY_ROW_H,
  OVERLAY_NAME_W,
  OVERLAY_LINK_W,
  PAIR_SPAN,
  TILE_PAD,
  STRIP_TEXT_W,
  TEXT_GAP,
  TILE_NAME_H,
  tileWidth,
} from '../lib/siteDiagramLayout'
import { stripOf, compactRate, type StripCell } from './strip'
import {
  fitView,
  scaleOf,
  zoomAt,
  panBy,
  revealBox,
  wheelFactor,
} from '../lib/viewBox'
import {
  edgeLiveFromDirs,
  siteEdgeDirs,
  riserLive,
  edgeStyle,
  edgeTooltip,
  edgeTooltipRows,
  nodeTooltipRows,
  riserTooltipRows,
  nodeClickAction,
  isEdgeHidden,
  type EdgeLive,
  type EdgeStyle,
  type RiserLive,
} from '../lib/logicalView'
import type { LinkDirs, LogicalEdge, SiteFabricIndex } from '@net3d/shared'
import { useAppStore } from '../store/useAppStore'
import { useIsMobile } from '../hooks/useIsMobile'
import { hasSiteFabricIndexData, isDatacenterFabricIndex } from '../hooks/useSiteFabricIndex'
import {
  deviceFabricFaultBadge,
  evaluateFabricHighlight,
  formatFabricTooltipRows,
  type FabricHighlightFilter,
  type FabricNodeBadge,
} from '../lib/fabricHighlight'
import {
  placeDiagramBeads,
  BEAD_ROW,
  type PlacedBead,
} from './beads'
import { contrastText } from '../map/arcLabels'
import {
  toDiagram,
} from '../lib/viewBox'
import {
  editableRole,
  startDrag,
  moveDrag,
  dropPlacement,
  DRAG_THRESHOLD as GLYPH_DRAG_THRESHOLD,
  type GlyphDrag,
} from '../lib/logicalEdit'
import { laneAt, PEER_LANE } from '../lib/siteDiagramLayout'
import { theme } from '../theme'
import {
  filterFabricRacks,
  groupBorderPods,
  leafPlaneRow,
  mlagPairRackKeys,
  rackVtepKind,
  summarizeFabricOverlay,
  summarizeSpineFabric,
  type FabricPlane,
  type LeafPlaneRow,
} from '../lib/fabricPlane'
import { BorderPodPopover, BorderPods, FABRIC_FONT, SpineFabricBadges, VxlanOverlayRibbon, fitFirst, fitText, glyphOpacity, podHeaderBoxes, podWanRates, textEm } from './FabricOverlays'
import { DiagramZoomControls } from './DiagramZoomControls'
import { computePinchStep, reanchorPanAfterPinch, stepZoomButton, type TouchPoint } from '../lib/touchPinch'

export { glyphOpacity }

// ─────────────────────────────────────────────────────────────────────────────
// Exported pure decision helpers (testable without DOM)
// ─────────────────────────────────────────────────────────────────────────────

export type ExpandedState = { key: string; kind: 'extras' | 'ends' } | null

/** Next expanded state after a chip click: same key+kind closes, else opens. */
export function nextExpanded(
  prev: ExpandedState,
  key: string,
  kind: 'extras' | 'ends',
): ExpandedState {
  if (prev?.key === key && prev?.kind === kind) return null
  return { key, kind }
}

/** Whether the list overlay should be shown. */
export function showList(
  expanded: ExpandedState,
  editing: boolean,
  showEnds: boolean,
): boolean {
  if (!expanded || editing) return false
  return expanded.kind === 'extras' || showEnds
}

/** The column whose list is open, or null: also null when that column has left the layout (rack removed or renamed). */
export function listColumn<C extends { key: string }>(
  columns: readonly C[],
  expanded: ExpandedState,
  editing: boolean,
  showEnds: boolean,
): C | null {
  if (!expanded || !showList(expanded, editing, showEnds)) return null
  return columns.find((c) => c.key === expanded.key) ?? null
}

/** Retain previous rackAlertByKey Map reference when entries are unchanged so memo(Tiles) skips 2s re-renders. */
export function selectStableRackAlertMap(
  prev: Map<string, 'down' | 'error'>,
  next: Map<string, 'down' | 'error'>,
): Map<string, 'down' | 'error'> {
  if (prev.size !== next.size) return next
  for (const [k, v] of next) {
    if (prev.get(k) !== v) return next
  }
  return prev
}

/** Compute tooltip rows from a stored target. Returns empty array if target not found. */
export function tooltipRowsFor(
  target: { kind: 'node' | 'edge'; id: string },
  nodes: { id: string; name: string; tier: string; siteName: string | null; device: { id: string; name: string; siteName: string; roleName: string; roleColor: string } | null; sid: number | null }[],
  edges: { id: string; a: string; b: string; layers: Record<string, { up: number; total: number; label: string }>; members: unknown[] }[],
  riserRates: Map<string, RiserLive>,
  trunkRates: Map<string, LinkDirs>,
  glyphs: Map<string, { label: string }>,
  fabricIndex?: SiteFabricIndex | null,
): string[] {
  if (target.kind === 'node') {
    const node = nodes.find((n) => n.id === target.id)
    if (!node) return []
    const rows = nodeTooltipRows(node as Parameters<typeof nodeTooltipRows>[0])
    const riserData = riserRates.get(target.id)
    if (riserData) {
      const nameOf = (id: string) => glyphs.get(id)?.label ?? id
      rows.push(...riserTooltipRows(node.name, riserData, nameOf))
    }
    const fabricDev = fabricIndex?.devices[node.name] ?? fabricIndex?.devices[node.id]
    if (fabricDev) {
      rows.push(...formatFabricTooltipRows(fabricDev))
    }
    return rows
  } else {
    const edge = edges.find((e) => e.id === target.id)
    if (!edge) return []
    const dirs = trunkRates.get(target.id) ?? null
    const nameOf = (id: string) => nodes.find((n) => n.id === id)?.name ?? id
    return edgeTooltipRows(edge as Parameters<typeof edgeTooltipRows>[0], dirs, nameOf)
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Props
// ─────────────────────────────────────────────────────────────────────────────

export interface SiteDiagramProps {
  siteName: string
  graph: LogicalGraph | null
  racks: RackInput[] | undefined
  /** Saved role rules; null = built-in rows (no row names drawn). */
  rules: LogicalRulesInput | null
  telemetry: SiteTelemetry | undefined
  hidden: ReadonlySet<LogicalLayer | 'end'>
  selectedDeviceId: string | null
  insets: Insets
  onSelectDevice: (id: string | null) => void
  onSelectSite: (name: string) => void
  /** Enable edit mode: lanes shown, glyphs draggable, clicks disabled. */
  editing?: boolean
  /** Called when a role is dropped on a lane. to = row id or 'rack'. */
  onDropRole?: (role: string, to: string) => void
  /** IP-redacted site fabric overlay/underlay index. */
  fabricIndex?: SiteFabricIndex | null
  /** Optional controlled override for fabricHighlight (falls back to leaf Zustand selector). */
  fabricHighlightOverride?: FabricHighlightFilter
  /** Optional controlled override for the fabric plane lens (falls back to the store). */
  fabricPlaneOverride?: FabricPlane
  /** Optional controlled override for hiding non-fabric racks (falls back to the store). */
  hideNonFabricRacksOverride?: boolean
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const MIN_ZOOM_FACTOR = 0.5 // fitScale / 2
const MAX_SCALE = 12
const DRAG_THRESHOLD = GLYPH_DRAG_THRESHOLD

const EMPTY_GRAPH: LogicalGraph = { nodes: [], edges: [] }
const EMPTY_RACKS: RackInput[] = []
/** BGP lens: session paths over the focused switch's links. */
const BGP_PLANE_STROKE = '#7c3aed'
const PLANE_DASH = '5 3'

// ─────────────────────────────────────────────────────────────────────────────
// Tier colors from theme
// ─────────────────────────────────────────────────────────────────────────────

const TIER_COLOR: Record<string, string> = {
  remote: theme.tier.remote,
  core: theme.tier.core,
  spine: theme.tier.spine,
  leaf: theme.tier.leaf,
  end: theme.tier.end,
}

// ─────────────────────────────────────────────────────────────────────────────
// SiteDiagram component
// ─────────────────────────────────────────────────────────────────────────────

/** Retain prior bead slots across transient empty-telemetry polls so beads keep stable slots on recovery. */
export function selectRetainedBeadMemory(
  prev: PlacedBead[],
  next: PlacedBead[],
  activeRateCount: number,
): PlacedBead[] {
  if (activeRateCount === 0 && next.length === 0 && prev.length > 0) return prev
  return next
}

export default function SiteDiagram({
  siteName,
  graph,
  racks,
  rules,
  telemetry,
  hidden,
  selectedDeviceId,
  insets,
  onSelectDevice,
  onSelectSite,
  editing = false,
  onDropRole,
  fabricIndex,
  fabricHighlightOverride,
  fabricPlaneOverride,
  hideNonFabricRacksOverride,
}: SiteDiagramProps) {
  const storeFabricHighlight = useAppStore((s) => s.fabricHighlight)
  const activeFabricHighlight =
    fabricHighlightOverride !== undefined ? fabricHighlightOverride : storeFabricHighlight
  const storeFabricPlane = useAppStore((s) => s.fabricPlane)
  const storeHideNonFabricRacks = useAppStore((s) => s.hideNonFabricRacks)
  const setFabricHighlight = useAppStore((s) => s.setFabricHighlight)
  // Every fabric lens is off while editing or off a datacenter fabric: the board stays the baseline
  const fabricOn = !editing && isDatacenterFabricIndex(fabricIndex)
  const plane: FabricPlane = fabricOn ? fabricPlaneOverride ?? storeFabricPlane : 'underlay'
  const hideNonFabric = fabricOn && (hideNonFabricRacksOverride ?? storeHideNonFabricRacks)
  const svgRef = useRef<SVGSVGElement>(null)
  const [viewport, setViewport] = useState<{ w: number; h: number }>(() =>
    typeof window !== 'undefined' ? { w: window.innerWidth, h: window.innerHeight } : { w: 1280, h: 800 },
  )
  const [view, setView] = useState<Box | null>(null) // null = auto-fit
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<ExpandedState>(null)
  const [tooltip, setTooltip] = useState<{ x: number; y: number; kind: 'node' | 'edge'; id: string } | null>(null)
  const [openPodId, setOpenPodId] = useState<string | null>(null)

  // Pan drag and multi-touch pinch state
  const isMobile = useIsMobile()
  const dragRef = useRef<{ startX: number; startY: number; startView: Box; moved: boolean } | null>(null)
  const activePointersRef = useRef<Map<number, TouchPoint>>(new Map())
  const wasPinchingRef = useRef(false)
  const pinchViewRef = useRef<Box | null>(null)
  const clickSuppressed = useRef(false)

  // Glyph drag state (edit mode)
  const glyphDragRef = useRef<GlyphDrag | null>(null)
  const [glyphDrag, setGlyphDrag] = useState<GlyphDrag | null>(null)
  const resumeFit = useRef(false)

  // Use safe defaults for hooks when data is not ready
  const safeGraph = graph ?? EMPTY_GRAPH
  const safeRacks = racks ?? EMPTY_RACKS

  const fabricEval = useMemo(() => {
    if (editing || !activeFabricHighlight || !fabricIndex) return null
    return evaluateFabricHighlight(activeFabricHighlight, fabricIndex, safeGraph)
  }, [editing, activeFabricHighlight, fabricIndex, safeGraph])

  const fabricFaultBadges = useMemo(() => {
    if (editing || !fabricIndex || !hasSiteFabricIndexData(fabricIndex)) return undefined
    const map = new Map<string, FabricNodeBadge>()
    for (const node of safeGraph.nodes) {
      const dev = fabricIndex.devices[node.name] ?? fabricIndex.devices[node.id]
      const badge = deviceFabricFaultBadge(dev)
      if (badge) map.set(node.id, badge)
    }
    return map.size > 0 ? map : undefined
  }, [editing, fabricIndex, safeGraph])

  // Racks hidden by "Hide non-fabric racks", as a key so a fabric poll with the same result keeps the layout
  const hiddenRackKey = useMemo(() => {
    const { racks: kept, hiddenCount } = filterFabricRacks(safeRacks, safeGraph, fabricIndex, hideNonFabric)
    return hiddenCount === 0 ? '' : safeRacks.filter((r) => !kept.includes(r)).map((r) => r.id).join('\n')
  }, [safeRacks, safeGraph, fabricIndex, hideNonFabric])
  // Hidden racks take their devices along, or the layout would put them in the unracked cell
  const board = useMemo(() => {
    if (!hiddenRackKey) return { graph: safeGraph, racks: safeRacks }
    const hiddenRacks = new Set(hiddenRackKey.split('\n'))
    const hiddenDevices = new Set(safeRacks.flatMap((r) => (hiddenRacks.has(r.id) ? r.devices.map((d) => d.id) : [])))
    const hiddenIds = new Set(safeGraph.nodes.filter((n) => n.device && hiddenDevices.has(n.device.id)).map((n) => n.id))
    // A device-less end node goes too when every neighbour it has was hidden (else it lands in an unlabelled cell)
    const neighbours = new Map<string, string[]>()
    for (const e of safeGraph.edges) {
      neighbours.set(e.a, [...(neighbours.get(e.a) ?? []), e.b])
      neighbours.set(e.b, [...(neighbours.get(e.b) ?? []), e.a])
    }
    const orphaned = (id: string) => (neighbours.get(id) ?? []).every((m) => hiddenIds.has(m)) && neighbours.has(id)
    const nodes = safeGraph.nodes.filter((n) => (n.device ? !hiddenIds.has(n.id) : !orphaned(n.id)))
    const ids = new Set(nodes.map((n) => n.id))
    return {
      graph: { ...safeGraph, nodes, edges: safeGraph.edges.filter((e) => ids.has(e.a) && ids.has(e.b)) },
      racks: safeRacks.filter((r) => !hiddenRacks.has(r.id)),
    }
  }, [hiddenRackKey, safeGraph, safeRacks])

  // Memoised layout: only recomputes when graph, racks, site, rules, or editing change
  const layout = useMemo(
    () => layoutSiteDiagram(board.graph, board.racks, siteName, rules, editing),
    [board, siteName, rules, editing],
  )

  // Fabric board: border pods, spine and overlay summaries, per-plane rack and leaf marks (none while off)
  const pods = useMemo(
    () => (fabricOn ? groupBorderPods(layout, board.graph, fabricIndex, board.racks) : []),
    [fabricOn, layout, board, fabricIndex],
  )
  const podMemberIds = useMemo(() => new Set(pods.flatMap((p) => p.glyphIds)), [pods])
  const podHeaders = useMemo(() => podHeaderBoxes(pods, layout.glyphs), [pods, layout])
  const spineSummaries = useMemo(
    () => (fabricOn ? summarizeSpineFabric(layout.spineOrder, fabricIndex) : null),
    [fabricOn, layout, fabricIndex],
  )
  const overlaySummary = useMemo(() => (plane === 'evpn' ? summarizeFabricOverlay(fabricIndex) : null), [plane, fabricIndex])
  const planeRows = useMemo(() => {
    if (plane === 'underlay') return undefined
    const map = new Map<string, LeafPlaneRow>()
    for (const id of layout.uplinks.keys()) {
      if (podMemberIds.has(id)) continue
      const row = leafPlaneRow(id, plane, fabricIndex)
      if (!row) continue
      // The BGP lens shows the EVPN route-reflector sessions too (counts of established sessions)
      const rrDots = plane === 'bgp' ? leafPlaneRow(id, 'evpn', fabricIndex)?.rrDots : row.rrDots
      map.set(id, rrDots ? { ...row, rrDots } : row)
    }
    return map
  }, [plane, layout, podMemberIds, fabricIndex])
  const vtepKinds = useMemo(() => {
    if (plane !== 'evpn') return undefined
    const map = new Map<string, 'l2l3' | 'l2'>()
    for (const col of layout.columns) {
      const kind = rackVtepKind(col, fabricIndex)
      if (kind) map.set(col.key, kind)
    }
    return map
  }, [plane, layout, fabricIndex])
  const mlagRackKeys = useMemo(
    () => (plane === 'evpn' ? mlagPairRackKeys(layout, board.graph, fabricIndex) : undefined),
    [plane, layout, board, fabricIndex],
  )

  // Build role map for edit mode: node id -> role name (only for draggable nodes)
  const roleOf = useMemo(() => {
    const map = new Map<string, string>()
    for (const node of safeGraph.nodes) {
      const role = editableRole(node)
      if (role) map.set(node.id, role)
    }
    return map
  }, [safeGraph])

  // Device role map for Chips (O(1) lookup, stable callback so memo(Chips) skips 2s telemetry polls)
  const deviceRoleById = useMemo(() => {
    const map = new Map<string, string | null>()
    for (const node of safeGraph.nodes) {
      map.set(node.id, node.device?.roleName ?? null)
    }
    return map
  }, [safeGraph])
  const chipRoleOf = useCallback((id: string) => deviceRoleById.get(id) ?? null, [deviceRoleById])

  // Build tier map for edge hiding
  const tierOf = useMemo(() => {
    const map = new Map<string, string>()
    for (const node of safeGraph.nodes) {
      map.set(node.id, node.tier)
    }
    return map
  }, [safeGraph])

  // Single-pass per-edge directions per 2s poll; shared by lives, rates, and beads
  const edgeDirsById = useMemo(() => {
    const map = new Map<string, LinkDirs>()
    if (!telemetry) return map
    for (const edge of safeGraph.edges) {
      const d = siteEdgeDirs(edge, telemetry)
      if (d) map.set(edge.id, d)
    }
    return map
  }, [safeGraph, telemetry])

  // Live telemetry per edge (non-null entries only)
  const lives = useMemo(() => {
    const map = new Map<string, EdgeLive>()
    if (!telemetry) return map
    for (const [id, d] of edgeDirsById) {
      const live = edgeLiveFromDirs(d)
      if (live) map.set(id, live)
    }
    return map
  }, [telemetry, edgeDirsById])

  // Colours: recompute on telemetry change
  const colors = useMemo(() => {
    const map = new Map<string, EdgeStyle>()
    for (const edge of safeGraph.edges) {
      map.set(edge.id, edgeStyle(edge, lives.get(edge.id) ?? null, hidden))
    }
    return map
  }, [safeGraph, lives, hidden])

  // Computed view: auto-fit or manual
  const computedView = useMemo(() => {
    if (view) return view
    return fitView(layout.bounds, viewport, insets)
  }, [view, layout.bounds, viewport, insets])

  const scale = scaleOf(computedView, viewport)
  const fitScale = scaleOf(fitView(layout.bounds, viewport, insets), viewport)
  const minScale = fitScale * MIN_ZOOM_FACTOR

  // Edge lookup for rates computation and Edges component
  const edgeById = useMemo(() => new Map(safeGraph.edges.map((e) => [e.id, e])), [safeGraph])

  // Visible edges: single isEdgeHidden call for the diagram
  const visible = useMemo(() => {
    const set = new Set<string>()
    for (const edge of safeGraph.edges) {
      if (!isEdgeHidden(edge, tierOf, hidden)) set.add(edge.id)
    }
    return set
  }, [safeGraph, tierOf, hidden])

  // Rates over the visible edges: per node and per spine over its spine links, directions per edge
  const rates = useMemo(() => {
    const nodes = new Map<string, RiserLive>()
    const spines = new Map<string, RiserLive>() // kept apart: a spine's tooltip does not list every leaf
    const dirs = new Map<string, LinkDirs>()
    if (!telemetry) return { nodes, spines, dirs }

    for (const [nodeId, links] of layout.uplinks) {
      const uplinks = links.filter((d) => visible.has(d.edgeId)).map((d) => edgeById.get(d.edgeId)!)
      if (uplinks.length === 0) continue
      const live = riserLive(nodeId, uplinks, telemetry, edgeDirsById)
      if (live) nodes.set(nodeId, live)
    }

    const bySpine = new Map<string, LogicalEdge[]>()
    for (const edge of layout.edges) {
      if (!visible.has(edge.id)) continue
      const graphEdge = edgeById.get(edge.id)
      if (!graphEdge) continue
      if (edge.kind === 'riser') {
        const spineId = layout.glyphs.get(edge.a)?.band === 'spine' ? edge.a : edge.b
        if (!bySpine.has(spineId)) bySpine.set(spineId, [])
        bySpine.get(spineId)!.push(graphEdge)
      }
      const d = edgeDirsById.get(edge.id)
      if (d) dirs.set(edge.id, d)
    }
    for (const [spineId, edges] of bySpine) {
      const live = riserLive(spineId, edges, telemetry, edgeDirsById) // out = leaving the spine
      if (live) spines.set(spineId, live)
    }

    return { nodes, spines, dirs }
  }, [layout, edgeById, visible, telemetry, edgeDirsById])

  // Focus: hovered or selected device (disabled while editing)
  const focusId = editing ? null : hoveredId ?? (selectedDeviceId ? safeGraph.nodes.find((n) => n.device?.id === selectedDeviceId)?.id ?? null : null)
  const focus = useMemo(() => focusOf(layout, focusId), [layout, focusId])
  // Lens: a focused spine makes every strip show its share of that spine
  const lens = focusId && layout.glyphs.get(focusId)?.band === 'spine' ? focusId : null

  // DOWN or actively erroring non-base edges surfaced automatically in layer="top" (capped to avoid storms; DOWN first)
  const alertTopEdges = useMemo(() => {
    const set = new Set<string>()
    if (editing) return set
    const alerts = layout.edges
      .filter((edge) => {
        if (!visible.has(edge.id)) return false
        if (edge.kind === 'trunk') return false
        if (edge.kind === 'uplink' && layout.spineOrder.length === 0) return false
        const st = colors.get(edge.id)
        return Boolean(st?.down || st?.erroring)
      })
      .sort(
        (a, b) =>
          Number(!!colors.get(b.id)?.down) - Number(!!colors.get(a.id)?.down) ||
          (colors.get(b.id)?.errorRate ?? 0) - (colors.get(a.id)?.errorRate ?? 0) ||
          a.id.localeCompare(b.id),
      )
      .slice(0, 12)
    for (const e of alerts) set.add(e.id)
    return set
  }, [layout, visible, colors, editing])

  // Rack columns containing any device with a visible DOWN or actively erroring edge ('down' beats 'error')
  const prevRackAlertRef = useRef<Map<string, 'down' | 'error'>>(new Map())
  const rackAlertByKey = useMemo(() => {
    const map = new Map<string, 'down' | 'error'>()
    if (editing) return selectStableRackAlertMap(prevRackAlertRef.current, map)
    const downNodeIds = new Set<string>()
    const errorNodeIds = new Set<string>()
    for (const edge of layout.edges) {
      if (!visible.has(edge.id)) continue
      const st = colors.get(edge.id)
      if (st?.down) {
        downNodeIds.add(edge.a)
        downNodeIds.add(edge.b)
      } else if (st?.erroring) {
        errorNodeIds.add(edge.a)
        errorNodeIds.add(edge.b)
      }
    }
    for (const col of layout.columns) {
      const ids = [...col.glyphIds, ...col.extraIds, ...col.endIds]
      const hasDown = ids.some((id) => {
        if (downNodeIds.has(id)) return true
        const ups = layout.uplinks.get(id)
        if (ups?.some((u) => visible.has(u.edgeId) && colors.get(u.edgeId)?.down)) return true
        const lnks = layout.links.get(id)
        if (lnks?.some((l) => visible.has(l.edgeId) && colors.get(l.edgeId)?.down)) return true
        return false
      })
      if (hasDown) {
        map.set(col.key, 'down')
        continue
      }
      const hasErr = ids.some((id) => {
        if (errorNodeIds.has(id)) return true
        const ups = layout.uplinks.get(id)
        if (ups?.some((u) => visible.has(u.edgeId) && colors.get(u.edgeId)?.erroring)) return true
        const lnks = layout.links.get(id)
        if (lnks?.some((l) => visible.has(l.edgeId) && colors.get(l.edgeId)?.erroring)) return true
        return false
      })
      if (hasErr) map.set(col.key, 'error')
    }
    return selectStableRackAlertMap(prevRackAlertRef.current, map)
  }, [layout, visible, colors, editing])
  useEffect(() => {
    prevRackAlertRef.current = rackAlertByKey
  }, [rackAlertByKey])

  // Beads: trunks, plus the focused switch's spine links (none for a spine: the lens says it), plus surfaced DOWN/error risers
  const prevBeads = useRef<PlacedBead[]>([])
  const beads = useMemo(
    () =>
      placeDiagramBeads(
        layout,
        rates.dirs,
        scale,
        prevBeads.current,
        lens ? undefined : focus?.edges,
        alertTopEdges,
        podHeaders,
      ),
    [layout, rates, scale, focus, lens, alertTopEdges, podHeaders],
  )
  // Each pod's WAN rate goes in its own header, where it cannot be read as a neighbour's
  const podRates = useMemo(() => (pods.length > 0 ? podWanRates(pods, layout, rates.dirs) : undefined), [pods, layout, rates.dirs])
  useEffect(() => {
    prevBeads.current = selectRetainedBeadMemory(prevBeads.current, beads, rates.dirs.size)
  }, [beads, rates.dirs.size])

  // Preview role: the role being dragged or hovered in edit mode (all glyphs of that role are highlighted)
  const previewRole = !editing ? null : glyphDrag?.role ?? (hoveredId ? roleOf.get(hoveredId) ?? null : null)

  // Handle resize
  useEffect(() => {
    const handleResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight })
      setView(null) // Reset to auto-fit on resize
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  // Non-passive wheel listener for zoom: reads mutable view/layout via ref so listener attaches once
  const wheelStateRef = useRef({ view, bounds: layout.bounds, viewport, insets, minScale })
  wheelStateRef.current = { view, bounds: layout.bounds, viewport, insets, minScale }
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault()
      const factor = wheelFactor(e.deltaY, e.deltaMode)
      const rect = svg.getBoundingClientRect()
      const px = e.clientX - rect.left
      const py = e.clientY - rect.top
      const ws = wheelStateRef.current
      const currentView = ws.view ?? fitView(ws.bounds, ws.viewport, ws.insets)
      const newView = zoomAt(currentView, ws.viewport, factor, px, py, ws.minScale, MAX_SCALE)
      setView(newView)
    }

    svg.addEventListener('wheel', handleWheel, { passive: false })
    return () => svg.removeEventListener('wheel', handleWheel)
  }, [])

  // Clear chip overlay when entering edit mode
  useEffect(() => {
    if (editing) setExpanded(null)
  }, [editing])

  // The pod popover closes on edit mode, a plane change and a site change
  useEffect(() => {
    setOpenPodId(null)
  }, [editing, plane, siteName])

  // End glyph drag helper
  const endGlyphDrag = useCallback(() => {
    const g = glyphDragRef.current
    if (!g) return
    glyphDragRef.current = null
    setGlyphDrag(null)
    const svg = svgRef.current
    if (svg?.hasPointerCapture(g.pointerId)) {
      svg.releasePointerCapture(g.pointerId)
    }
    if (g.moved && resumeFit.current) {
      setView(null) // auto-fit resumes after the drop
    }
  }, [])

  // Escape cancels a drag; leaving edit mid-drag aborts it
  useEffect(() => {
    if (!editing) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') endGlyphDrag()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      endGlyphDrag()
    }
  }, [editing, endGlyphDrag])

  // Compute diagram point from client coordinates
  const dragAt = (g: GlyphDrag, clientX: number, clientY: number) => {
    const svg = svgRef.current
    if (!svg) return moveDrag(g, clientX, clientY, { x: 0, y: 0 }, null)
    const rect = svg.getBoundingClientRect()
    const at = toDiagram(computedView, viewport, clientX - rect.left, clientY - rect.top)
    return moveDrag(g, clientX, clientY, at, laneAt(layout, at.x, at.y))
  }

  const localPoint = (e: React.PointerEvent): TouchPoint => {
    const rect = svgRef.current?.getBoundingClientRect()
    return rect ? { x: e.clientX - rect.left, y: e.clientY - rect.top } : { x: e.clientX, y: e.clientY }
  }

  // Pointer handlers (pan, two-finger pinch, and glyph drag)
  // Do NOT wrap in useCallback — they must not close over a stale layout
  const handlePointerDown = (e: React.PointerEvent) => {
    // End any leftover glyph drag first, whatever the button: a missed pointerup
    // must not let another button's release commit it
    endGlyphDrag()
    if (e.button !== 0 && e.pointerType === 'mouse') return

    // In edit mode, check if we're starting a glyph drag
    if (editing) {
      const nodeId = (e.target as Element).closest('[data-node]')?.getAttribute('data-node')
      const role = nodeId ? roleOf.get(nodeId) : undefined
      if (nodeId && role) {
        glyphDragRef.current = startDrag(nodeId, role, e.pointerId, e.clientX, e.clientY)
        svgRef.current?.setPointerCapture(e.pointerId)
        return // do not arm the pan
      }
    }

    const pt = localPoint(e)
    activePointersRef.current.set(e.pointerId, pt)
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    const currentView = view ?? fitView(layout.bounds, viewport, insets)

    if (activePointersRef.current.size >= 2) {
      dragRef.current = null
      wasPinchingRef.current = true
      clickSuppressed.current = true
      pinchViewRef.current = pinchViewRef.current ?? currentView
      return
    }

    // Pan drag
    wasPinchingRef.current = false
    pinchViewRef.current = null
    dragRef.current = { startX: pt.x, startY: pt.y, startView: currentView, moved: false }
    clickSuppressed.current = false
  }

  const handlePointerMove = (e: React.PointerEvent) => {
    // Glyph drag
    const g = glyphDragRef.current
    if (g) {
      // Another finger or pen is not this drag
      if (e.pointerId !== g.pointerId) return
      // End drag if the primary button is no longer down (missed pointerup)
      if ((e.buttons & 1) === 0) {
        endGlyphDrag()
        return
      }
      const next = dragAt(g, e.clientX, e.clientY)
      if (next === g) return // still a click
      if (!g.moved) {
        // the drag just became visible — pin the view
        resumeFit.current = view === null
        if (view === null) setView(computedView)
        setHoveredId(null)
        setTooltip(null)
      }
      glyphDragRef.current = next
      setGlyphDrag(next)
      return
    }

    const pointers = activePointersRef.current
    if (pointers.size >= 2 && pointers.has(e.pointerId)) {
      const entries = [...pointers.entries()]
      const [idA, prevA] = entries[0]!
      const [idB, prevB] = entries[1]!
      const pt = localPoint(e)
      const nextA = e.pointerId === idA ? pt : prevA
      const nextB = e.pointerId === idB ? pt : prevB
      pointers.set(e.pointerId, pt)
      if (e.pointerId === idA || e.pointerId === idB) {
        const baseView = pinchViewRef.current ?? computedView
        const nextView = computePinchStep(prevA, prevB, nextA, nextB, baseView, viewport, minScale, MAX_SCALE)
        pinchViewRef.current = nextView
        setView(nextView)
      }
      return
    }

    // Pan drag
    if (!dragRef.current) return
    const pt = localPoint(e)
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, pt)
    const dx = pt.x - dragRef.current.startX
    const dy = pt.y - dragRef.current.startY
    if (!dragRef.current.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    dragRef.current.moved = true
    clickSuppressed.current = true
    const newView = panBy(dragRef.current.startView, viewport, dx, dy)
    pinchViewRef.current = newView
    setView(newView)
  }

  const releasePointer = (pointerId: number) => {
    const pointers = activePointersRef.current
    pointers.delete(pointerId)
    if (wasPinchingRef.current) {
      if (pointers.size === 1) {
        dragRef.current = reanchorPanAfterPinch(pointers, pinchViewRef.current ?? computedView)
        return
      }
      if (pointers.size === 0) {
        wasPinchingRef.current = false
        pinchViewRef.current = null
        dragRef.current = null
        return
      }
      return
    }
    dragRef.current = null
  }

  const handlePointerUp = (e: React.PointerEvent) => {
    // Glyph drag
    const g = glyphDragRef.current
    // Only the drag's own pointer releasing the primary button commits; any
    // other release leaves the drag alone and just ends a pan
    if (g && e.pointerId === g.pointerId && e.button === 0) {
      const finalDrag = dragAt(g, e.clientX, e.clientY)
      const sourceLane = layout.lanes.find((l) => l.memberIds.includes(g.nodeId))?.id ?? null
      const to = dropPlacement(finalDrag, sourceLane)
      endGlyphDrag()
      if (to !== null) onDropRole?.(g.role, to)
      return
    }

    releasePointer(e.pointerId)
  }

  const handlePointerCancel = (e: React.PointerEvent) => {
    // End both drags without committing
    endGlyphDrag()
    releasePointer(e.pointerId)
  }

  const handleLostPointerCapture = (e: React.PointerEvent) => {
    // End both drags without committing
    endGlyphDrag()
    releasePointer(e.pointerId)
  }

  // Double-click to fit
  const handleDoubleClick = useCallback(() => {
    setView(null)
  }, [])

  // Node click handler (disabled while editing)
  const handleNodeClick = useCallback(
    (nodeId: string) => {
      if (editing) return
      if (clickSuppressed.current) return
      const node = safeGraph.nodes.find((n) => n.id === nodeId)
      if (!node) return
      const action = nodeClickAction(node, 'site')
      if (action?.kind === 'select') {
        onSelectDevice(action.id)
      } else if (action?.kind === 'site') {
        onSelectSite(action.name)
      }
    },
    [editing, safeGraph, onSelectDevice, onSelectSite],
  )

  // Chip click handler (disabled while editing)
  const handleChipClick = useCallback(
    (rackKey: string, kind: 'extras' | 'ends') => {
      if (editing) return
      if (clickSuppressed.current) return
      const next = nextExpanded(expanded, rackKey, kind)
      setExpanded(next)
      // Reveal the overlay when opening
      if (next) {
        const column = layout.columns.find((c) => c.key === rackKey)
        if (column) {
          const ids = kind === 'extras' ? column.extraIds : column.endIds
          const overlay = overlayBox(layout, column, ids.length)
          const currentView = view ?? fitView(layout.bounds, viewport, insets)
          const revealed = revealBox(currentView, viewport, overlay, insets)
          if (revealed.x !== currentView.x || revealed.y !== currentView.y) {
            setView(revealed)
          }
        }
      }
    },
    [editing, expanded, layout, view, viewport, insets],
  )

  // Background click closes overlay
  const handleBackgroundClick = useCallback(() => {
    if (clickSuppressed.current) return
    setExpanded(null)
    setOpenPodId(null)
  }, [])

  // Pod header click toggles its VRF popover; a VRF pick lights it on the board
  const handleSelectPod = useCallback((podId: string) => {
    if (clickSuppressed.current) return
    setOpenPodId((prev) => (prev === podId ? null : podId))
  }, [])
  const handleClosePod = useCallback(() => setOpenPodId(null), [])
  const handleSelectPodVrf = useCallback(
    (name: string) => setFabricHighlight({ kind: 'vrf', value: name }),
    [setFabricHighlight],
  )

  // Node hover handlers (suppressed during glyph drag)
  const handleNodeEnter = useCallback(
    (nodeId: string, e: React.PointerEvent) => {
      if (glyphDragRef.current) return
      setHoveredId(nodeId)
      setTooltip({ x: e.clientX, y: e.clientY, kind: 'node', id: nodeId })
    },
    [],
  )

  const handleNodeLeave = useCallback(() => {
    setHoveredId(null)
    setTooltip(null)
  }, [])

  // Edge hover handlers
  const handleEdgeEnter = useCallback(
    (edgeId: string, e: React.PointerEvent) => {
      setTooltip({ x: e.clientX, y: e.clientY, kind: 'edge', id: edgeId })
    },
    [],
  )

  const handleEdgeLeave = useCallback(() => {
    setTooltip(null)
  }, [])

  // Hide chips when 'end' is hidden
  const showChips = !hidden.has('end')
  const openColumn = listColumn(layout.columns, expanded, editing ?? false, showChips)
  const openPod = fabricOn && openPodId ? pods.find((p) => p.id === openPodId) ?? null : null
  const spineGlyphs = layout.spineOrder.flatMap((id) => layout.glyphs.get(id) ?? [])

  // Loading state: racks not yet loaded
  if (!racks) {
    return (
      <div style={centerStyle}>
        <span style={{ color: theme.text.secondary }}>Loading {siteName}...</span>
      </div>
    )
  }

  // Empty state: no graph or no nodes
  if (!graph || graph.nodes.length === 0) {
    return (
      <div style={centerStyle}>
        <span style={{ color: theme.text.secondary }}>No network devices documented at {siteName}</span>
      </div>
    )
  }

  // viewBox string
  const viewBoxStr = `${computedView.x} ${computedView.y} ${computedView.w} ${computedView.h}`

  // Target lane for the current drag (not the peer lane)
  const targetLane = glyphDrag && glyphDrag.lane !== PEER_LANE ? glyphDrag.lane : null

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <svg
        ref={svgRef}
        data-diagram
        width="100%"
        height="100%"
        viewBox={viewBoxStr}
        // Fabric board & mobile: avoid double-click label selection and prevent inline SVG descender gap from creating a page scrollbar
        style={{
          touchAction: 'none',
          cursor: glyphDrag ? 'grabbing' : 'grab',
          ...((fabricOn || isMobile) && { display: 'block', userSelect: 'none' }),
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
        onClickCapture={(e) => {
          if (clickSuppressed.current) e.stopPropagation()
        }}
        onDoubleClick={handleDoubleClick}
      >
        {/* Background click target */}
        <rect
          x={layout.bounds.x}
          y={layout.bounds.y}
          width={layout.bounds.w}
          height={layout.bounds.h}
          fill="transparent"
          onClick={handleBackgroundClick}
        />

        {/* Lanes (edit mode only) */}
        {editing && <Lanes layout={layout} target={targetLane} />}

        {/* Row names in left gutter (when rules are saved or editing) */}
        <RowNames layout={layout} />

        {/* Bottom to top: trunks, tiles (they take clicks, so hit paths under them stay dead), glyphs, strips */}
        <Edges
          layout={layout}
          edgeById={edgeById}
          visible={visible}
          colors={colors}
          focus={focus}
          onEdgeEnter={handleEdgeEnter}
          onEdgeLeave={handleEdgeLeave}
          layer="base"
          editing={editing}
          fabricEdges={fabricEval?.matchedEdgeIds}
          fabricActive={fabricEval !== null && fabricEval.matchedDevices.size > 0 ? true : undefined}
        />

        <Tiles
          layout={layout}
          editing={editing}
          rackAlerts={rackAlertByKey}
          vtepKinds={vtepKinds}
          mlagRackKeys={mlagRackKeys}
          onBackgroundClick={handleBackgroundClick}
        />

        {/* Border pods under their pills: the pills keep their own clicks */}
        {pods.length > 0 && (
          <BorderPods layout={layout} pods={pods} plane={plane} activePodId={openPod?.id ?? null} onSelectPod={handleSelectPod} wanRates={podRates} />
        )}

        <Glyphs
          layout={layout}
          focus={focus}
          focusId={focusId}
          editing={editing}
          roleOf={roleOf}
          previewRole={previewRole}
          fabricBadges={fabricEval?.matchedDevices}
          fabricBridgingNodes={fabricEval?.bridgingNodes}
          fabricFaultBadges={fabricFaultBadges}
          fabricHighlightActive={fabricEval !== null ? true : undefined}
          onNodeClick={handleNodeClick}
          onNodeEnter={handleNodeEnter}
          onNodeLeave={handleNodeLeave}
        />

        <Strips
          layout={layout}
          colors={colors}
          visible={visible}
          nodes={rates.nodes}
          spines={rates.spines}
          lens={lens}
          focus={focus}
          previewRole={previewRole}
          roleOf={roleOf}
          editing={editing}
          fabricHighlightNodes={fabricEval?.matchedDevices}
          fabricBridgingNodes={fabricEval?.bridgingNodes}
          plane={plane}
          podMemberIds={podMemberIds}
          planeRows={planeRows}
        />

        {spineSummaries && spineSummaries.size > 0 && (
          <SpineFabricBadges
            layout={layout}
            summaries={spineSummaries}
            plane={plane}
            focus={focus}
            previewRole={previewRole}
            roleOf={roleOf}
            fabricHighlightNodes={fabricEval?.matchedDevices}
            fabricBridgingNodes={fabricEval?.bridgingNodes}
          />
        )}

        {/* VXLAN overlay ribbon just under the spine blocks (EVPN lens) */}
        {overlaySummary && spineGlyphs.length > 0 && (
          <VxlanOverlayRibbon
            summary={overlaySummary}
            x={spineGlyphs[0]!.x}
            y={spineGlyphs[0]!.y + spineGlyphs[0]!.h + 6}
            width={spineGlyphs[spineGlyphs.length - 1]!.x + spineGlyphs[spineGlyphs.length - 1]!.w - spineGlyphs[0]!.x}
          />
        )}

        {/* Hall headers */}
        <RowLabels layout={layout} />

        {/* Chips */}
        <Chips
          layout={layout}
          expanded={expanded}
          showEnds={showChips}
          roleOf={chipRoleOf}
          editing={editing}
          onChipClick={handleChipClick}
        />

        {/* The focused switch's spine links (and surfaced DOWN/erroring risers, plus fabric highlight paths) above the tiles, then rate labels (off while editing) */}
        {((!editing && (focus !== null || alertTopEdges.size > 0)) || (!editing && fabricEval !== null && fabricEval.matchedEdgeIds.size > 0)) && (
          <Edges
            layout={layout}
            edgeById={edgeById}
            visible={visible}
            colors={colors}
            focus={focus}
            onEdgeEnter={handleEdgeEnter}
            onEdgeLeave={handleEdgeLeave}
            layer="top"
            focusId={focusId}
            errorEdges={alertTopEdges}
            fabricEdges={fabricEval?.matchedEdgeIds}
            fabricActive={fabricEval !== null ? true : undefined}
            plane={plane}
          />
        )}
        {!editing && <Beads beads={beads} scale={scale} />}

        {/* Overlay (hidden while editing) */}
        {openColumn && (
          <ListOverlay
            column={openColumn}
            kind={expanded!.kind}
            layout={layout}
            graph={graph}
            colors={colors}
            siteName={siteName}
            onSelectDevice={onSelectDevice}
          />
        )}

        {/* Ghost (drag preview) */}
        {glyphDrag && (
          <Ghost
            x={glyphDrag.x}
            y={glyphDrag.y + 18}
            text={glyphDrag.role}
            count={[...roleOf.values()].filter(r => r === glyphDrag.role).length}
          />
        )}
      </svg>

      {/* Tooltip (hidden during drag, rows computed at render from target) */}
      {tooltip && !glyphDrag && (() => {
        const rows = tooltipRowsFor(tooltip, safeGraph.nodes, safeGraph.edges, rates.nodes, rates.dirs, layout.glyphs, fabricIndex)
        return rows.length > 0 ? <Tooltip x={tooltip.x} y={tooltip.y} rows={rows} /> : null
      })()}

      {/* Pod VRF popover over the diagram, inside the HUD insets */}
      {openPod && <BorderPodPopover key={openPod.id} pod={openPod} onSelectVrf={handleSelectPodVrf} onClose={handleClosePod} insets={insets} />}

      {isMobile && !editing && (
        <DiagramZoomControls
          onZoomIn={() => setView((v) => stepZoomButton(v ?? computedView, viewport, 'in', minScale, MAX_SCALE))}
          onZoomOut={() => setView((v) => stepZoomButton(v ?? computedView, viewport, 'out', minScale, MAX_SCALE))}
          onFit={() => setView(null)}
        />
      )}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Edges component (memoised)
// ─────────────────────────────────────────────────────────────────────────────

export interface EdgesProps {
  layout: SiteDiagramLayout
  edgeById: Map<string, LogicalEdge>
  visible: Set<string>
  colors: Map<string, EdgeStyle>
  focus: ReturnType<typeof focusOf>
  onEdgeEnter: (id: string, e: React.PointerEvent) => void
  onEdgeLeave: () => void
  /**
   * 'base' (under the tiles): trunks, plus uplinks on a site without spines.
   * 'top' (above the tiles): the focused node's riser, uplink and local edges, plus surfaced erroring risers, haloed, inert.
   */
  layer: 'base' | 'top'
  focusId?: string | null
  errorEdges?: ReadonlySet<string>
  editing?: boolean
  fabricEdges?: ReadonlySet<string>
  fabricActive?: boolean
  /** Fabric lens of the top layer: 'bgp' dashes purple, 'evpn' dashes the highlighted paths; DOWN and errors keep their look. */
  plane?: FabricPlane
}

export const Edges = memo(function Edges({
  layout,
  edgeById,
  visible,
  colors,
  focus,
  onEdgeEnter,
  onEdgeLeave,
  layer,
  focusId = null,
  errorEdges,
  editing = false,
  fabricEdges,
  fabricActive = false,
  plane = 'underlay',
}: EdgesProps) {
  const spineFocus = !!focusId && layout.glyphs.get(focusId)?.band === 'spine'
  const visibleEdges = useMemo(() => {
    const filtered = layout.edges.filter((edge) => {
      if (!visible.has(edge.id)) return false
      if (layer === 'base') return edge.kind === 'trunk' || (edge.kind === 'uplink' && layout.spineOrder.length === 0)
      return (
        edge.kind !== 'trunk' &&
        ((!!focus?.edges.has(edge.id) && !(spineFocus && edge.kind === 'riser')) ||
          !!errorEdges?.has(edge.id) ||
          !!(fabricActive && fabricEdges?.has(edge.id)))
      )
    })
    const alertRank = (e: { id: string }) => {
      const st = colors.get(e.id)
      return st?.down ? 2 : st?.erroring ? 1 : 0
    }
    if (!filtered.some((e) => alertRank(e) > 0)) return filtered
    return [...filtered].sort((a, b) => alertRank(a) - alertRank(b))
  }, [layout, visible, layer, focus, spineFocus, errorEdges, colors, fabricEdges, fabricActive])

  if (layer === 'top') {
    if (!focus && (!errorEdges || errorEdges.size === 0) && (!fabricActive || !fabricEdges || fabricEdges.size === 0)) {
      return null
    }
    return (
      <g pointerEvents="none">
        {visibleEdges.map((edge) => {
          const style = colors.get(edge.id)
          const isDown = !!style?.down
          const isError = !isDown && !!style?.erroring
          const isFocus = !!focus?.edges.has(edge.id)
          const isFabric = Boolean(fabricActive && fabricEdges?.has(edge.id))
          const planeStroke = isDown || isError ? null : plane === 'bgp' ? BGP_PLANE_STROKE : plane === 'evpn' && isFabric ? theme.hud.accent : null
          const stroke = planeStroke ?? (isFabric && !isDown && !isError && !isFocus ? theme.hud.accent : (style?.color ?? theme.cable.up))
          const strokeWidth = isFabric && !isDown && !isError && !isFocus ? (style?.width ?? 1) + 1.5 : (style?.width ?? 1) + 1
          return (
            <g key={edge.id}>
              <path d={edge.d} fill="none" stroke="#ffffff" strokeWidth={6} strokeOpacity={0.85} vectorEffect="non-scaling-stroke" />
              {isDown && (
                <path
                  d={edge.d}
                  fill="none"
                  stroke={theme.alert.down}
                  strokeWidth={12}
                  opacity={0.55}
                  className="link-down-blink-halo"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {isError && (
                <path
                  d={edge.d}
                  fill="none"
                  stroke={theme.alert.errorGlow}
                  strokeWidth={10}
                  opacity={0.45}
                  className="link-error-pulse-halo"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              <path
                data-edge={edge.id}
                data-kind={edge.kind}
                d={edge.d}
                fill="none"
                stroke={stroke}
                strokeWidth={strokeWidth}
                strokeDasharray={planeStroke ? PLANE_DASH : style?.dashed ? '4 2' : undefined}
                className={isDown ? 'link-down-blink-line' : isError ? 'link-error-pulse-line' : undefined}
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )
        })}
      </g>
    )
  }

  return (
    <g>
      {visibleEdges.map((edge) => {
        const style = colors.get(edge.id)
        const isDown = !!style?.down
        const isError = !isDown && !!style?.erroring
        const pulseDown = isDown && !editing
        const pulseError = isError && !editing
        const isFocus = focus?.edges.has(edge.id)
        const isFabric = Boolean(fabricActive && fabricEdges?.has(edge.id))
        const isUplink = edge.kind === 'uplink'

        // Opacity: DOWN and actively erroring edges always stay at full opacity; else focus/fabric/kind rules apply
        const opacity = isDown || isError
          ? 1
          : focus
            ? (isFocus ? 1 : (isUplink ? 0.15 : 0.35))
            : fabricActive
              ? (isFabric ? 1 : 0.15)
              : (isUplink ? 0.15 : 1)
        const width = isFocus || isFabric ? (style?.width ?? 1) + 1 : style?.width ?? 1

        return (
          <g key={edge.id}>
            {/* Hit area for all drawn edges */}
            <path
              d={edge.d}
              fill="none"
              stroke="transparent"
              strokeWidth={8}
              vectorEffect="non-scaling-stroke"
              style={{ cursor: 'pointer' }}
              onPointerEnter={(e) => onEdgeEnter(edge.id, e)}
              onPointerLeave={onEdgeLeave}
            />
            {pulseDown && (
              <path
                d={edge.d}
                fill="none"
                stroke={theme.alert.down}
                strokeWidth={12}
                opacity={0.55}
                className="link-down-blink-halo"
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            )}
            {pulseError && (
              <path
                d={edge.d}
                fill="none"
                stroke={theme.alert.errorGlow}
                strokeWidth={10}
                opacity={0.45}
                className="link-error-pulse-halo"
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            )}
            {/* Visible path */}
            <path
              data-edge={edge.id}
              data-kind={edge.kind}
              d={edge.d}
              fill="none"
              stroke={style?.color ?? theme.cable.up}
              strokeWidth={width}
              strokeOpacity={opacity}
              strokeDasharray={style?.dashed ? '4 2' : undefined}
              className={pulseDown ? 'link-down-blink-line' : pulseError ? 'link-error-pulse-line' : undefined}
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          </g>
        )
      })}
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// Glyphs component (memoised, exported for tests)
// ─────────────────────────────────────────────────────────────────────────────

interface GlyphsProps {
  layout: SiteDiagramLayout
  focus: ReturnType<typeof focusOf>
  /** The focused node itself: its leaf row gets the accent outline. */
  focusId?: string | null
  editing?: boolean
  roleOf?: Map<string, string>
  previewRole?: string | null
  fabricBadges?: ReadonlyMap<string, FabricNodeBadge>
  fabricBridgingNodes?: ReadonlySet<string>
  fabricFaultBadges?: ReadonlyMap<string, FabricNodeBadge>
  fabricHighlightActive?: boolean
  onNodeClick: (id: string) => void
  onNodeEnter: (id: string, e: React.PointerEvent) => void
  onNodeLeave: () => void
}

const SANS = 'ui-sans-serif, system-ui, sans-serif'

const FABRIC_BADGE_TONES: Record<
  FabricNodeBadge['tone'],
  { fill: string; stroke: string; text: string; ring: string }
> = {
  ok: { fill: '#dcfce7', stroke: '#16a34a', text: '#166534', ring: '#16a34a' },
  warn: { fill: '#fef3c7', stroke: theme.alert.warn, text: '#92400e', ring: theme.alert.warn },
  crit: { fill: '#fee2e2', stroke: theme.alert.down, text: '#b91c1c', ring: theme.alert.down },
  accent: { fill: '#e0f2fe', stroke: theme.hud.accent, text: theme.hud.accentText, ring: theme.hud.accent },
}

/** A leaf row inside its tile: no fill (the tile is the card), accent outline when focused or previewed. */
function rowLook(glyph: Glyph, lit: boolean, labelled: boolean) {
  return (
    <>
      {/* transparent, not none: the row takes the pointer, not the tile under it */}
      <rect x={glyph.x} y={glyph.y} width={glyph.w} height={glyph.h} rx={2} fill="transparent" stroke={lit ? theme.hud.accent : 'none'} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      {labelled && (
        <text x={glyph.x + 2} y={glyph.y + glyph.h / 2} dominantBaseline="central" fill={theme.text.primary} fontSize={8} fontFamily={SANS}>
          {fitLabel(glyph.label, 16)}
        </text>
      )}
    </>
  )
}

/** A spine block: white, dark outline, role swatch and name on the first line (the total line is the strip's). */
function blockLook(glyph: Glyph, color: string, isPreview: boolean) {
  return (
    <>
      <rect x={glyph.x} y={glyph.y} width={glyph.w} height={glyph.h} rx={3} fill="#ffffff" stroke={isPreview ? theme.hud.accent : theme.text.primary} strokeWidth={isPreview ? 2 : 1.3} vectorEffect="non-scaling-stroke" />
      <rect x={glyph.x + 8} y={glyph.y + 6.5} width={7} height={7} fill={color} />
      <text x={glyph.x + 20} y={glyph.y + 10} dominantBaseline="central" fill={theme.text.primary} fontSize={12} fontFamily={SANS}>
        {glyph.label}
      </text>
    </>
  )
}

export const Glyphs = memo(function Glyphs({
  layout,
  focus,
  focusId = null,
  editing = false,
  roleOf,
  previewRole = null,
  fabricBadges,
  fabricBridgingNodes,
  fabricFaultBadges,
  fabricHighlightActive = false,
  onNodeClick,
  onNodeEnter,
  onNodeLeave,
}: GlyphsProps) {
  return (
    <g>
      {[...layout.glyphs.values()].map((glyph) => {
        const role = roleOf?.get(glyph.id)
        const isDraggable = editing && role !== undefined
        const isPreview = previewRole !== null && role === previewRole
        const opacity = glyphOpacity(glyph.id, focus, previewRole, roleOf, fabricBadges, fabricBridgingNodes)
        const matchedBadge = !editing ? fabricBadges?.get(glyph.id) : undefined
        const faultBadge = !editing && !fabricHighlightActive ? fabricFaultBadges?.get(glyph.id) : undefined
        const displayBadge = matchedBadge ?? faultBadge
        const badgePalette = displayBadge ? FABRIC_BADGE_TONES[displayBadge.tone] : null
        const pillW = displayBadge ? Math.max(22, Math.round((displayBadge.label.length * 4.6 + 8) * 10) / 10) : 0
        const pillH = 11
        const pillX = glyph.band === 'rack' ? glyph.x + glyph.w - pillW : glyph.x + glyph.w - pillW + 2
        const pillY = glyph.band === 'rack' ? glyph.y + (glyph.h - pillH) / 2 : glyph.y - 5

        const tierColor = TIER_COLOR[glyph.tier] ?? theme.tier.leaf
        // Use device role colour when available, fall back to tier colour (W12)
        const glyphColor = glyph.roleColor ?? tierColor

        // Cursor: grab for draggable, not-allowed for peers while editing, pointer otherwise
        const cursor = editing ? (isDraggable ? 'grab' : 'not-allowed') : 'pointer'

        return (
          <g
            key={glyph.id}
            data-node={glyph.id}
            data-tier={glyph.tier}
            data-draggable={isDraggable || undefined}
            data-preview={isPreview || undefined}
            role="button"
            tabIndex={editing ? -1 : 0}
            aria-label={glyph.id}
            style={{ cursor, opacity }}
            onClick={() => onNodeClick(glyph.id)}
            onKeyDown={(e) => {
              if (editing) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onNodeClick(glyph.id)
              }
            }}
            onPointerEnter={(e) => onNodeEnter(glyph.id, e)}
            onPointerLeave={onNodeLeave}
          >
            {glyph.band === 'rack' ? rowLook(glyph, glyph.id === focusId || isPreview, !layout.uplinks.has(glyph.id))
              : glyph.band === 'spine' ? blockLook(glyph, glyphColor, isPreview)
              : (
                <>
                  {/* Pill (peer, core): white fill, role/tier stroke, accent while previewed */}
                  <rect
                    x={glyph.x}
                    y={glyph.y}
                    width={glyph.w}
                    height={glyph.h}
                    rx={3}
                    fill="#ffffff"
                    stroke={isPreview ? theme.hud.accent : glyphColor}
                    strokeWidth={isPreview ? 2 : 1}
                    vectorEffect="non-scaling-stroke"
                  />
                  <text
                    x={glyph.x + glyph.w / 2}
                    y={glyph.y + glyph.h / 2}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={theme.text.primary}
                    fontSize={12}
                    fontFamily={SANS}
                    paintOrder="stroke"
                    stroke="#ffffff"
                    strokeWidth={3}
                  >
                    {glyph.label}
                  </text>
                </>
              )}
            {matchedBadge && (
              <rect
                data-fabric-match="1"
                x={glyph.x - 1.5}
                y={glyph.y - 1.5}
                width={glyph.w + 3}
                height={glyph.h + 3}
                rx={glyph.band === 'rack' ? 3 : 4.5}
                fill="none"
                stroke={FABRIC_BADGE_TONES[matchedBadge.tone].ring}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            )}
            {displayBadge && badgePalette && (
              <g
                data-fabric-badge={matchedBadge ? displayBadge.label : undefined}
                data-fabric-fault={!matchedBadge && faultBadge ? displayBadge.label : undefined}
                pointerEvents="none"
              >
                <rect
                  x={pillX}
                  y={pillY}
                  width={pillW}
                  height={pillH}
                  rx={5.5}
                  fill={badgePalette.fill}
                  stroke={badgePalette.stroke}
                  strokeWidth={0.9}
                  vectorEffect="non-scaling-stroke"
                />
                <text
                  x={pillX + pillW / 2}
                  y={pillY + pillH / 2}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={badgePalette.text}
                  fontSize={7.5}
                  fontWeight={700}
                  fontFamily={SANS}
                >
                  {displayBadge.label}
                </text>
              </g>
            )}
          </g>
        )
      })}
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// RowLabels component
// ─────────────────────────────────────────────────────────────────────────────

const RowLabels = memo(function RowLabels({ layout }: { layout: SiteDiagramLayout }) {
  return (
    <g>
      {layout.rows.map((row, i) => (
        <text
          key={i}
          x={row.x}
          y={row.y}
          textAnchor="start"
          dominantBaseline="central"
          fill={theme.text.secondary}
          fontSize={12}
          fontFamily="ui-sans-serif, system-ui, sans-serif"
          paintOrder="stroke"
          stroke="#ffffff"
          strokeWidth={3}
        >
          {row.label}
        </text>
      ))}
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// RowNames component — draws row labels in the left gutter when rules are saved
// ─────────────────────────────────────────────────────────────────────────────

const RowNames = memo(function RowNames({ layout }: { layout: SiteDiagramLayout }) {
  // Render nothing when rowNames is empty (rules === null)
  if (layout.rowNames.length === 0) return null

  return (
    <g>
      {layout.rowNames.map((row, i) => (
        <text
          key={i}
          data-row-name={row.label}
          pointerEvents="none"
          x={row.x}
          y={row.y}
          textAnchor="start"
          dominantBaseline="central"
          fill={theme.text.muted}
          fontSize={11}
          fontFamily="ui-sans-serif, system-ui, sans-serif"
        >
          {row.label}
        </text>
      ))}
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// Tiles component (board): one card per rack, OTHER as one card over its cells
// ─────────────────────────────────────────────────────────────────────────────

export interface TilesProps {
  layout: SiteDiagramLayout
  editing: boolean
  rackAlerts?: ReadonlyMap<string, 'down' | 'error'>
  errorRackKeys?: ReadonlySet<string>
  /** EVPN lens: rack key -> VTEP kind, drawn as an L2+L3 / L2 tag. */
  vtepKinds?: ReadonlyMap<string, 'l2l3' | 'l2'>
  /** EVPN lens: racks holding an MLAG VTEP pair, drawn with a thin left bracket. */
  mlagRackKeys?: ReadonlySet<string>
  onBackgroundClick: () => void
}

export const Tiles = memo(function Tiles({ layout, editing, rackAlerts, errorRackKeys, vtepKinds, mlagRackKeys, onBackgroundClick }: TilesProps) {
  return (
    <g>
      {layout.columns.map((col) => {
        const alert = editing ? undefined : rackAlerts?.get(col.key) ?? (errorRackKeys?.has(col.key) ? 'error' : undefined)
        const hasDown = alert === 'down'
        const hasError = alert === 'error'
        const vtepKind = col.key !== OTHER ? vtepKinds?.get(col.key) : undefined
        const vtepTag = vtepKind === 'l2l3' ? 'L2+L3' : 'L2'
        // Beside a VTEP tag the name is squeezed (or cut) to stop 5 units short of it
        const name = fitLabel(col.label, vtepKind ? 10 : 14)
        const nameFit = vtepKind ? fitText(name, col.w - 2 * TILE_PAD - textEm(vtepTag) * FABRIC_FONT.sub - 5, 10) : {}
        // Beside a VTEP tag the alert dot moves up to the tile's top-right corner, so tag and name keep their room
        const dotX = col.x + col.w - TILE_PAD - (vtepKind ? 0 : 3)
        const dotY = vtepKind ? col.y + TILE_PAD : col.labelY
        return (
          <g key={col.key}>
            {/* Takes the click so the edge hit paths under a tile stay dead */}
            <rect
              data-tile={col.key}
              data-location={col.location ?? ''}
              x={col.x}
              y={col.y}
              width={col.w}
              height={col.h}
              rx={3}
              fill="#ffffff"
              fillOpacity={editing ? 0.6 : 1}
              stroke={hasDown ? theme.alert.downBorder : hasError ? theme.alert.errorBorder : theme.hud.border}
              vectorEffect="non-scaling-stroke"
              onClick={onBackgroundClick}
            />
            {/* OTHER: its hall header already reads "other" (W14) */}
            {col.key !== OTHER && (
              <text
                x={col.x + TILE_PAD}
                y={col.labelY}
                dominantBaseline="central"
                fill={theme.text.primary}
                fontSize={10}
                fontFamily="ui-sans-serif, system-ui, sans-serif"
                pointerEvents="none"
                {...nameFit}
              >
                {name}
              </text>
            )}
            {hasDown && col.key !== OTHER && (
              <circle
                data-tile-down={col.key}
                cx={dotX}
                cy={dotY}
                r={3}
                fill={theme.alert.down}
                className="link-down-blink-pill"
                pointerEvents="none"
              />
            )}
            {hasError && col.key !== OTHER && (
              <circle
                data-tile-error={col.key}
                cx={dotX}
                cy={dotY}
                r={3}
                fill={theme.alert.error}
                className="link-error-pulse-cell"
                pointerEvents="none"
              />
            )}
            {vtepKind && (
              <text
                data-rack-vtep={col.key}
                x={col.x + col.w - TILE_PAD}
                y={col.labelY}
                textAnchor="end"
                dominantBaseline="central"
                fill={theme.hud.accentText}
                fontSize={FABRIC_FONT.sub}
                fontWeight={700}
                fontFamily="ui-sans-serif, system-ui, sans-serif"
                pointerEvents="none"
              >
                {vtepTag}
              </text>
            )}
            {mlagRackKeys?.has(col.key) && (
              <rect
                data-mlag-bracket={col.key}
                x={col.x}
                y={col.y + TILE_NAME_H}
                width={2}
                height={Math.max(0, col.h - TILE_NAME_H - TILE_PAD)}
                fill={theme.hud.accent}
                opacity={0.6}
                pointerEvents="none"
              />
            )}
          </g>
        )
      })}
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// Strips component (board): per switch one cell per spine link plus its rate text
// ─────────────────────────────────────────────────────────────────────────────

export interface StripsProps {
  layout: SiteDiagramLayout
  colors: ReadonlyMap<string, EdgeStyle>
  visible: ReadonlySet<string>
  /** Per node: riserLive over its visible uplinks. */
  nodes: ReadonlyMap<string, RiserLive>
  /** Per spine: riserLive over its visible riser edges (out = leaving the spine). */
  spines: ReadonlyMap<string, RiserLive>
  /** Focused spine id: texts show that spine's link, other cells dim. */
  lens: string | null
  /** With previewRole and roleOf, sets each spine total to its block's glyphOpacity; cells and leaf texts dim only by the lens. */
  focus: ReturnType<typeof focusOf>
  previewRole?: string | null
  roleOf?: ReadonlyMap<string, string>
  editing?: boolean
  fabricHighlightNodes?: ReadonlyMap<string, FabricNodeBadge>
  fabricBridgingNodes?: ReadonlySet<string>
  /** Fabric lens: on 'evpn'/'bgp' pod members lose their strips (the pod footer), spines their totals (the badges). */
  plane?: FabricPlane
  podMemberIds?: ReadonlySet<string>
  /** Lens rows replacing the strip of each listed switch; others keep the strip. */
  planeRows?: ReadonlyMap<string, LeafPlaneRow>
}

const CELL_H = 10

const PLANE_TONE: Record<LeafPlaneRow['statusTone'], string> = {
  ok: theme.cable.up,
  warn: theme.alert.warn,
  crit: theme.alert.down,
  muted: theme.text.muted,
}
const RR_DOT: Record<NonNullable<LeafPlaneRow['rrDots']>[number], string> = {
  ok: theme.cable.up,
  down: theme.alert.down,
  stale: theme.text.muted,
}
const RR_DOT_PITCH = 4.5

/**
 * A lens row over a leaf row (or under a pill): status dot, the longest text readable at the sub font (the
 * switch tooltip has the rest), RR dots (one per EVPN session of the leaf, down ones last).
 */
function planeRowMark(row: LeafPlaneRow, g: Glyph) {
  const cy = g.band === 'rack' ? g.y + g.h / 2 : g.y + g.h + 3 + CELL_H / 2
  const dots = row.rrDots ?? []
  const width = g.w - 10 - dots.length * RR_DOT_PITCH
  const text = fitFirst([row.secondaryText ? `${row.primaryText} · ${row.secondaryText}` : row.primaryText, row.primaryText, row.shortText], width, FABRIC_FONT.sub)
  return (
    <g key={row.nodeId} data-plane-row={row.nodeId} data-tone={row.statusTone}>
      <circle cx={g.x + 3} cy={cy} r={2.5} fill={PLANE_TONE[row.statusTone]} />
      <text x={g.x + 8} y={cy} dominantBaseline="central" fill={theme.text.secondary} fontSize={FABRIC_FONT.sub} fontFamily="ui-sans-serif, system-ui, sans-serif" {...fitText(text, width, FABRIC_FONT.sub)}>
        {text}
      </text>
      {dots.map((d, i) => (
        <circle key={i} data-rr-dot={d} cx={g.x + g.w - 2 - (dots.length - 1 - i) * RR_DOT_PITCH} cy={cy} r={1.6} fill={RR_DOT[d]} />
      ))}
    </g>
  )
}

function cellMark(cell: StripCell, x: number, y: number, w: number, editing: boolean) {
  const common = { 'data-cell': cell.spineId, 'data-state': cell.state, opacity: cell.dim ? 0.25 : undefined }
  if (cell.state === 'none') {
    return <rect key={cell.spineId} {...common} x={x + w / 2 - 1} y={y + CELL_H / 2 - 1} width={2} height={2} fill={theme.hud.border} />
  }
  if (cell.state === 'live') {
    if (cell.erroring && !editing) {
      return (
        <rect
          key={cell.spineId}
          data-cell={cell.spineId}
          data-state={cell.state}
          className="link-error-pulse-cell"
          x={x}
          y={y}
          width={w}
          height={CELL_H}
          fill={theme.alert.error}
          stroke={theme.alert.errorDark}
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
      )
    }
    return <rect key={cell.spineId} {...common} x={x} y={y} width={w} height={CELL_H} fill={cell.color ?? theme.cable.up} />
  }
  if (cell.down && !editing) {
    return [
      <rect
        key={cell.spineId}
        data-cell={cell.spineId}
        data-state={cell.state}
        className="link-down-blink-pill"
        x={x}
        y={y}
        width={w}
        height={CELL_H}
        fill={theme.alert.down}
        stroke={theme.alert.downDark}
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
      />,
      <line
        key={`${cell.spineId}/`}
        className="link-down-blink-pill"
        x1={x}
        y1={y + CELL_H}
        x2={x + w}
        y2={y}
        stroke="#ffffff"
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
      />,
    ]
  }
  return [
    <rect key={cell.spineId} {...common} x={x} y={y} width={w} height={CELL_H} fill="#ffffff" stroke={theme.cable.down} vectorEffect="non-scaling-stroke" />,
    <line key={`${cell.spineId}/`} x1={x} y1={y + CELL_H} x2={x + w} y2={y} stroke={theme.cable.down} opacity={common.opacity} vectorEffect="non-scaling-stroke" />,
  ]
}

export const Strips = memo(function Strips({ layout, colors, visible, nodes, spines, lens, focus, previewRole = null, roleOf, editing = false, fabricHighlightNodes, fabricBridgingNodes, plane = 'underlay', podMemberIds, planeRows }: StripsProps) {
  const n = layout.spineOrder.length
  const spineY = layout.glyphs.get(layout.spineOrder[0] ?? '')?.y ?? Infinity
  // The same cells under a pill as in a leaf row: what a tile keeps after its pads, the gap and the text
  const cellsW = tileWidth(n) - 2 * TILE_PAD - TEXT_GAP - STRIP_TEXT_W
  const cellW = (cellsW - (n - 1)) / n
  return (
    <g pointerEvents="none" aria-hidden="true">
      {[...layout.uplinks].map(([nodeId, uplinks]) => {
        const g = layout.glyphs.get(nodeId)
        if (!g) return null
        if (plane !== 'underlay' && podMemberIds?.has(nodeId)) return null
        const row = planeRows?.get(nodeId)
        if (row) return planeRowMark(row, g)
        const strip = stripOf(layout.spineOrder, uplinks, colors, visible, nodes.get(nodeId), g.y < spineY ? '↓' : '↑', lens)
        // Leaf row: cells from the row's left edge, text after them. Pill: both centred under it, within PILL_STRIP_H.
        const isRow = g.band === 'rack'
        const x0 = isRow ? g.x : g.x + (g.w - cellsW) / 2
        const y0 = isRow ? g.y + (g.h - CELL_H) / 2 : g.y + g.h + 3
        return (
          <g key={nodeId} data-strip={nodeId}>
            {strip.cells.map((cell, i) => cellMark(cell, x0 + i * (cellW + 1), y0, cellW, editing))}
            {strip.text !== null && (
              <text
                x={isRow ? x0 + cellsW + TEXT_GAP : g.x + g.w / 2}
                y={isRow ? g.y + g.h / 2 : y0 + CELL_H + 4.5}
                textAnchor={isRow ? 'start' : 'middle'}
                dominantBaseline="central"
                fill={strip.muted ? theme.text.muted : theme.text.secondary}
                fontSize={8}
                fontFamily="ui-sans-serif, system-ui, sans-serif"
              >
                {strip.text}
              </text>
            )}
          </g>
        )
      })}
      {plane === 'underlay' && layout.spineOrder.map((spineId) => {
        const g = layout.glyphs.get(spineId)
        const live = spines.get(spineId)
        if (!g || !live || (!live.stale && live.out.bps === null && live.in.bps === null)) return null
        return (
          <text
            key={spineId}
            data-spine-total={spineId}
            x={g.x + 8}
            y={g.y + 24}
            opacity={glyphOpacity(spineId, focus, previewRole, roleOf, fabricHighlightNodes, fabricBridgingNodes)}
            dominantBaseline="central"
            fill={live.stale ? theme.text.muted : theme.text.secondary}
            fontSize={9}
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            {live.stale ? 'stale' : `out ${compactRate(live.out)} · in ${compactRate(live.in)}`}
          </text>
        )
      })}
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// Beads component (exported for testing)
// ─────────────────────────────────────────────────────────────────────────────

export interface BeadsProps {
  beads: PlacedBead[]
  scale: number
}

export const Beads = memo(function Beads({ beads, scale }: BeadsProps) {
  if (beads.length === 0) return null

  const renderBead = (b: PlacedBead) => (
    <g
      key={b.key}
      data-bead={b.key}
      className={b.alert === 'down' ? 'link-down-blink-pill' : b.alert === 'error' ? 'link-error-pulse-cell' : undefined}
      transform={`translate(${b.x} ${b.y}) scale(${1 / scale})`}
      pointerEvents="none"
    >
      {b.rows.map((r, i) => (
        <g key={i} transform={`translate(0 ${(i - (b.rows.length - 1) / 2) * BEAD_ROW})`}>
          <rect
            x={-b.w / 2}
            y={-9}
            width={b.w}
            height={18}
            rx={9}
            fill={r.color}
            stroke="rgba(255,255,255,0.95)"
            strokeWidth={4}
            paintOrder="stroke"
          />
          <text textAnchor="middle" dominantBaseline="central" fontSize={11} fontFamily="ui-sans-serif, system-ui, sans-serif" fill={contrastText(r.color)}>
            {r.text.split(' ').map((token, ti) => (
              <tspan key={ti} fontWeight={r.alert ? 700 : token.startsWith('↑') || token.startsWith('↓') || token.startsWith('→') || token.startsWith('←') ? 600 : 400}>
                {ti > 0 ? ' ' : ''}{token}
              </tspan>
            ))}
          </text>
        </g>
      ))}
    </g>
  )

  return <g>{beads.map(renderBead)}</g>
})

// ─────────────────────────────────────────────────────────────────────────────
// Chips component (exported for testing)
// ─────────────────────────────────────────────────────────────────────────────

export interface ChipsProps {
  layout: SiteDiagramLayout
  expanded: { key: string; kind: 'extras' | 'ends' } | null
  showEnds: boolean
  roleOf: (id: string) => string | null
  editing?: boolean
  onChipClick: (key: string, kind: 'extras' | 'ends') => void
}

export const Chips = memo(function Chips({
  layout,
  expanded,
  showEnds,
  roleOf,
  editing = false,
  onChipClick,
}: ChipsProps) {
  return (
    <g>
      {layout.columns.map((col) => {
        // Extras chip: drawn when col.extrasChip is set and there are extras
        if (col.extrasChip && col.extraIds.length > 0) {
          const isExpanded = expanded?.key === col.key && expanded?.kind === 'extras'
          const label = `+${col.extraIds.length}${isExpanded ? '▾' : '▸'}`

          // Group roles: count by role name, sorted by count desc then name
          const roleCounts = new Map<string, number>()
          for (const id of col.extraIds) {
            const role = roleOf(id) ?? 'unknown'
            roleCounts.set(role, (roleCounts.get(role) ?? 0) + 1)
          }
          const counts = [...roleCounts.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([role, n]) => `${n} ${role}`)
            .join(' · ')
          const ariaLabel = `${col.label}: ${counts}`

          return (
            <g
              key={`${col.key}-extras`}
              data-chip="extras"
              role="button"
              tabIndex={editing ? -1 : 0}
              aria-label={ariaLabel}
              aria-expanded={isExpanded}
              style={{ cursor: editing ? 'default' : 'pointer' }}
              onClick={() => !editing && onChipClick(col.key, 'extras')}
              onKeyDown={(e) => {
                if (editing) return
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onChipClick(col.key, 'extras')
                }
              }}
            >
              <title>{ariaLabel}</title>
              <rect
                x={col.extrasChip.x}
                y={col.extrasChip.y}
                width={PAIR_SPAN}
                height={CHIP_H}
                rx={3}
                fill={theme.tier.leaf}
                fillOpacity={0.18}
                stroke={theme.tier.leaf}
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
              <text
                x={col.extrasChip.x + PAIR_SPAN / 2}
                y={col.extrasChip.y + CHIP_H / 2}
                textAnchor="middle"
                dominantBaseline="central"
                fill={theme.text.secondary}
                fontSize={12}
                fontFamily="ui-sans-serif, system-ui, sans-serif"
              >
                {label}
              </text>
            </g>
          )
        }
        return null
      })}

      {/* Server chips: unchanged from today, inside showChips && */}
      {showEnds && layout.columns.map((col) => {
        if (!col.chip || col.endIds.length === 0) return null
        const isExpanded = expanded?.key === col.key && expanded?.kind === 'ends'
        const label = `${col.endIds.length}${isExpanded ? '▾' : '▸'}`
        const ariaLabel = `${col.label}: ${col.endIds.length} servers`

        return (
          <g
            key={col.key}
            data-chip="ends"
            role="button"
            tabIndex={editing ? -1 : 0}
            aria-label={ariaLabel}
            aria-expanded={isExpanded}
            style={{ cursor: editing ? 'default' : 'pointer' }}
            onClick={() => onChipClick(col.key, 'ends')}
            onKeyDown={(e) => {
              if (editing) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onChipClick(col.key, 'ends')
              }
            }}
          >
            <title>{ariaLabel}</title>
            <rect
              x={col.chip.x}
              y={col.chip.y}
              width={PAIR_SPAN}
              height={CHIP_H}
              rx={3}
              fill={theme.tier.end}
              fillOpacity={0.18}
              stroke={theme.tier.end}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
            <text
              x={col.chip.x + PAIR_SPAN / 2}
              y={col.chip.y + CHIP_H / 2}
              textAnchor="middle"
              dominantBaseline="central"
              fill={theme.text.secondary}
              fontSize={12}
              fontFamily="ui-sans-serif, system-ui, sans-serif"
            >
              {label}
            </text>
          </g>
        )
      })}
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// ListOverlay component (exported for testing, replaces RackOverlay)
// ─────────────────────────────────────────────────────────────────────────────

export interface ListOverlayProps {
  column: RackColumn
  kind: 'extras' | 'ends'
  layout: SiteDiagramLayout
  graph: LogicalGraph
  colors: Map<string, EdgeStyle>
  siteName: string
  onSelectDevice: (id: string | null) => void
}

export const ListOverlay = memo(function ListOverlay({
  column,
  kind,
  layout,
  graph,
  colors,
  siteName,
  onSelectDevice,
}: ListOverlayProps) {
  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph])
  const ids = kind === 'extras' ? column.extraIds : column.endIds
  if (!column || ids.length === 0) return null

  const box = overlayBox(layout, column, ids.length)
  const maxLinks = 3

  return (
    <g data-list={kind}>
      {/* Background */}
      <rect
        x={box.x}
        y={box.y}
        width={box.w}
        height={box.h}
        rx={4}
        fill="#ffffff"
        stroke={theme.hud.border}
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
      />

      {/* Rows */}
      {ids.map((nodeId, idx) => {
        const node = nodeById.get(nodeId)
        if (!node) return null

        const rowY = box.y + 4 + idx * OVERLAY_ROW_H
        // Extract just the short part (e.g., "srv-01" from "AMS1-SRV-01-srv-01")
        // Split by the rack name (column.label) to get the suffix
        const parts = node.name.split(`${column.label}-`)
        const shortName = parts.length > 1 ? parts[parts.length - 1]! : shortLabel(node.name, '')

        // Get links for this node
        const nodeLinks = layout.links.get(nodeId) ?? []
        const linkPeers = nodeLinks.slice(0, maxLinks).map((link) => {
          const peerNode = nodeById.get(link.peer)
          if (!peerNode) return { edgeId: link.edgeId, label: 'unknown' }
          // The suffix after `${column.label}-` when the peer name contains it
          const peerParts = peerNode.name.split(`${column.label}-`)
          let stubLabel: string
          if (peerParts.length > 1) {
            stubLabel = peerParts[peerParts.length - 1]!
          } else {
            // shortLabel(peer.name, siteName), shown as s.length > 7 ? '…' + s.slice(-6) : s
            const s = shortLabel(peerNode.name, siteName)
            stubLabel = s.length > 7 ? '…' + s.slice(-6) : s
          }
          return { edgeId: link.edgeId, label: stubLabel }
        })

        return (
          <g
            key={nodeId}
            role="button"
            tabIndex={0}
            aria-label={node.name}
            style={{ cursor: 'pointer' }}
            onClick={() => {
              if (node.device) onSelectDevice(node.device.id)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                if (node.device) onSelectDevice(node.device.id)
              }
            }}
          >
            {/* Node name */}
            <text
              x={box.x + 4}
              y={rowY + OVERLAY_ROW_H / 2}
              dominantBaseline="central"
              fill={theme.text.primary}
              fontSize={12}
              fontFamily="ui-monospace, monospace"
            >
              {shortName}
            </text>

            {/* Link stubs */}
            {linkPeers.map((link, linkIdx) => (
              <text
                key={link.edgeId}
                x={box.x + OVERLAY_NAME_W + linkIdx * OVERLAY_LINK_W}
                y={rowY + OVERLAY_ROW_H / 2}
                dominantBaseline="central"
                fill={colors.get(link.edgeId)?.color ?? theme.text.muted}
                fontSize={12}
                fontFamily="ui-monospace, monospace"
              >
                {link.label}
              </text>
            ))}
          </g>
        )
      })}
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// Lanes component (edit mode, exported for tests)
// ─────────────────────────────────────────────────────────────────────────────

interface LanesProps {
  layout: SiteDiagramLayout
  target: string | null
}

export const Lanes = memo(function Lanes({ layout, target }: LanesProps) {
  const { x, w } = layout.bounds
  const gutterX = layout.rowNames[0]?.x ?? x + 8

  return (
    <g pointerEvents="none">
      {layout.lanes.map((lane, i) => {
        const isTarget = lane.id === target
        const isPeer = lane.id === PEER_LANE
        const isRack = lane.id === 'rack'

        // Peer lane: muted, no dashed outline (not a drop target)
        // Target lane: accent fill + stroke
        // Others: alternating stripes with dashed outline
        const fill = isTarget ? theme.hud.accent : isPeer ? '#e2e8f0' : i % 2 ? '#f1f5f9' : '#f8fafc'
        const fillOpacity = isTarget ? 0.14 : 1
        const stroke = isTarget ? theme.hud.accent : isPeer ? 'none' : theme.hud.border
        const strokeWidth = isTarget ? 2 : 1
        const strokeDasharray = isTarget || isPeer ? undefined : '4 4'

        return (
          <g key={lane.id} data-lane={lane.id} data-target={isTarget || undefined}>
            <rect
              x={x}
              y={lane.y}
              width={w}
              height={lane.h}
              fill={fill}
              fillOpacity={fillOpacity}
              stroke={stroke}
              strokeWidth={strokeWidth}
              strokeDasharray={strokeDasharray}
              vectorEffect="non-scaling-stroke"
            />
            {isRack && (
              <text
                x={gutterX}
                y={lane.y + 12}
                fill={theme.text.muted}
                fontSize={11}
                fontFamily="ui-sans-serif, system-ui, sans-serif"
              >
                rack tiles
              </text>
            )}
          </g>
        )
      })}
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// Ghost component (drag preview, exported for tests)
// ─────────────────────────────────────────────────────────────────────────────

interface GhostProps {
  x: number
  y: number
  text: string
  count: number
}

export const Ghost = memo(function Ghost({ x, y, text, count }: GhostProps) {
  const label = `${text} ×${count}`
  const pillW = Math.max(label.length * 7 + 16, 60)
  const pillH = 18

  return (
    <g data-ghost pointerEvents="none">
      <rect
        x={x - pillW / 2}
        y={y}
        width={pillW}
        height={pillH}
        rx={9}
        fill={theme.hud.accent}
      />
      <text
        x={x}
        y={y + pillH / 2}
        textAnchor="middle"
        dominantBaseline="central"
        fill="#ffffff"
        fontSize={12}
        fontFamily="ui-monospace, monospace"
      >
        {label}
      </text>
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// Tooltip component
// ─────────────────────────────────────────────────────────────────────────────

function Tooltip({ x, y, rows }: { x: number; y: number; rows: string[] }) {
  return (
    <div
      style={{
        position: 'fixed',
        left: x + 12,
        top: y - 8,
        background: theme.hud.background,
        border: `1px solid ${theme.hud.border}`,
        borderRadius: 6,
        padding: '6px 10px',
        boxShadow: theme.hud.shadow,
        zIndex: 100,
        pointerEvents: 'none',
        whiteSpace: 'pre-line',
        fontSize: 12,
        fontFamily: 'ui-sans-serif, system-ui, sans-serif',
        color: theme.text.primary,
      }}
    >
      {rows.join('\n')}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Styles
// ─────────────────────────────────────────────────────────────────────────────

const centerStyle: CSSProperties = {
  position: 'absolute',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontFamily: 'ui-sans-serif, system-ui, sans-serif',
  fontSize: 14,
}
