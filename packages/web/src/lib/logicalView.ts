/**
 * Pure logic for the logical topology view.
 * No three.js, no React, no store — just functions that take data and return data.
 * App.tsx reads viewFlags and calls these helpers.
 */
import {
  baseInterface,
  circuitLinks,
  formatBps,
  formatDiscardRateCompact,
  formatErrorRateCompact,
  linkDirections,
  sumDirs,
  type CircuitGroup,
  type CollectorTopology,
  type DirLive,
  type LinkDirs,
  type LogicalEdge,
  type LogicalGraph,
  type LogicalLayer,
  type LogicalNode,
  type SiteTelemetry,
  type TopologyCable,
} from '@net3d/shared'
import type { SiteRack, SiteDevice, SiteCable } from '../hooks/useSiteDetail'
import type { Capabilities } from '../hooks/useCapabilities'
import type { ViewLevel, ViewMode, CableColorMode, ColorMode } from '../store/useAppStore'
import { theme } from '../theme'
import { DOWN_ALERT_COLOR, ERROR_ALERT_COLOR, formatPct, utilColor } from './liveColors'

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface ViewFlagsState {
  viewMode: ViewMode
  level: ViewLevel
  siteDetail: { racks: SiteRack[] } | null
  selectedDevice: { id: string } | null
  editModeActive: boolean
  logicalEditActive: boolean
  cableColorMode: CableColorMode
  dcLinksVisible: boolean
  colorMode: ColorMode
  /** Whether the user is allowed to view the physical global map (defaults to true). */
  physicalMapAllowed?: boolean
  /** Mobile viewport (< 768 px): desktop layout editors stay hidden. */
  isMobile?: boolean
}

export interface ViewFlags {
  /** Whether the logical view is currently active. */
  logical: boolean
  /** Whether the 3D scene should be mounted (site/rack level). */
  inScene: boolean
  /** Logical mode at map level: draw backbone on Leaflet. */
  logicalMap: boolean
  /** Logical mode at site level: mount the SVG diagram. */
  siteDiagram: boolean
  /** Whether to show the view mode switch (physical/logical). */
  viewSwitch: boolean
  /** Whether to show the logical layers panel. */
  logicalLayers: boolean
  /** Whether to show the site search (map level). */
  siteSearch: boolean
  /** Whether to show the layers panel (site/rack physical). */
  layersPanel: boolean
  /** Whether to show the power legend (site level, power visible). */
  powerLegend: boolean
  /** Whether to show the edit toolbar (site level). */
  editToolbar: boolean
  /** Whether to show the logical layout edit toolbar (site level logical). */
  logicalEditToolbar: boolean
  /** Polling gates. */
  poll: {
    circuits: boolean
    siteTelemetry: boolean
    siteTopology: boolean
    backboneTopology: boolean
  }
}

export interface EdgeLive {
  pct: number | null
  bps: number | null
  stale: boolean
  /** True when any fresh monitored member is operationally DOWN / NOT_PRESENT (and not admin-down). */
  down?: boolean
  /** Combined active error rate (errors/sec) across fresh members, present only when > 0. */
  errorRate?: number
  /** Combined active discard rate (discards/sec) across fresh members, present only when > 0. */
  discardRate?: number
}

/** Per-direction rates of a riser (out = leaving the node). */
export interface RiserDirs {
  out: DirLive
  in: DirLive
  stale: boolean
  down?: boolean
}

/** Aggregated riser rates with per-spine breakdown. */
export interface RiserLive extends RiserDirs {
  perSpine: { edgeId: string; spineId: string; dirs: RiserDirs | null }[]
}

export interface EdgeStyle {
  color: string
  width: number
  dashed: boolean
  /** True when any fresh monitored member is operationally DOWN / NOT_PRESENT (and not admin-down). */
  down?: boolean
  /** True when fresh members on this edge report active interface error rates (> 0/s). */
  erroring?: boolean
  /** Combined active error rate (errors/sec) across fresh members when erroring is true. */
  errorRate?: number
  /** Combined active discard rate (discards/sec) across fresh members when > 0. */
  discardRate?: number
}

export type NodeClickAction =
  | { kind: 'select'; id: string }
  | { kind: 'site'; name: string }
  | null

// ─────────────────────────────────────────────────────────────────────────────
// isLogicalActive
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Whether the logical view is available and active.
 * Site: either capability suffices.
 * Map: telemetryAvailable only (NAPALM is never queried at map level), or forced when physicalMapAllowed is false.
 * Rack: always physical.
 */
export function isLogicalActive(
  viewMode: ViewMode,
  level: ViewLevel,
  caps: Capabilities,
  physicalMapAllowed = true,
): boolean {
  if (level === 'map' && !physicalMapAllowed) return true
  if (viewMode !== 'logical') return false
  if (level === 'rack') return false
  if (level === 'map') return caps.telemetryAvailable
  // site: either capability
  return caps.napalmAvailable || caps.telemetryAvailable
}

/** Effective rack cable coloring mode: defaults to 'live' when telemetry is available unless the user explicitly picked another mode. */
export function effectiveRackCableMode(
  mode: CableColorMode,
  userSet: boolean,
  telemetryAvailable: boolean,
): CableColorMode {
  return !userSet && telemetryAvailable ? 'live' : mode
}

/** Effective physical site cable coloring mode: defaults to 'live' when telemetry is available unless overridden. */
export function effectiveSiteCableMode(
  mode: CableColorMode,
  userSet: boolean,
  telemetryAvailable: boolean,
): CableColorMode {
  return !userSet && telemetryAvailable ? 'live' : mode
}

// ─────────────────────────────────────────────────────────────────────────────
// viewFlags
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute all visibility and polling decisions for App.tsx.
 * The world map is one view: with telemetry it draws the backbone layers in either mode,
 * so the Physical | Logical switch only picks what a site opens.
 */
export function viewFlags(state: ViewFlagsState, caps: Capabilities): ViewFlags {
  const { viewMode, level, siteDetail, selectedDevice, editModeActive, logicalEditActive, cableColorMode, dcLinksVisible } = state
  const physicalMapAllowed = state.physicalMapAllowed ?? true

  const logical = isLogicalActive(viewMode, level, caps, physicalMapAllowed)
  const inScene = level !== 'map'
  const featureAvailable = level === 'map' ? caps.telemetryAvailable : caps.napalmAvailable || caps.telemetryAvailable

  // Map draws the backbone on Leaflet whenever telemetry is up; logical site mounts the SVG diagram
  const logicalMap = level === 'map' && caps.telemetryAvailable
  const siteDiagram = logical && level === 'site'

  // View switch: shown when feature is available, not at rack level, not when map physical view is restricted, not in edit mode
  const viewSwitch =
    featureAvailable && level !== 'rack' && !(level === 'map' && !physicalMapAllowed) && !editModeActive && !logicalEditActive

  // Logical layers panel: on the map only when telemetry/backbone layers are active (logicalMap), in a site in logical mode when no device inspector is open (hidden while editing)
  const logicalLayers = (level === 'map' ? logicalMap : logical && !selectedDevice) && !logicalEditActive

  // Site search: shown at map level (regardless of view mode)
  const siteSearch = level === 'map'

  // Layers panel: replaced by docked SiteLivePanel at physical site level and RackLivePanel at rack level.
  const layersPanel = false

  // Power legend: shown at site level, power visible (handled by caller), not in edit mode, with racks
  // Hidden in logical mode - fixes v1 defect
  const powerLegend = level === 'site' && !logical && !editModeActive && !!siteDetail?.racks?.length

  // Edit toolbar: shown at site level with loaded site detail, hidden in logical mode and on mobile
  const editToolbar = level === 'site' && !logical && !!siteDetail && !state.isMobile

  // Logical layout edit toolbar: shown at site level with siteDiagram or while
  // an edit session is active (so the toolbar survives a site change mid-edit), hidden on mobile
  const logicalEditToolbar = siteDiagram && (!!siteDetail || logicalEditActive) && !state.isMobile

  // ─────────────────────────────────────────────────────────────────────────
  // Polling gates
  // ─────────────────────────────────────────────────────────────────────────

  // Physical mode gates: site and rack levels auto-poll live telemetry & DC circuits when a collector is available (zero-click live bandwidth)
  const physicalCircuits =
    caps.telemetryAvailable && (level === 'map' || level === 'site')
  const physicalSiteTelemetry =
    caps.telemetryAvailable && !!siteDetail && (level === 'site' || level === 'rack' || cableColorMode === 'live' || !!selectedDevice)

  // Logical mode poll gates
  let pollCircuits: boolean
  let pollSiteTelemetry: boolean
  let pollSiteTopology: boolean
  let pollBackboneTopology: boolean

  if (logical) {
    // Logical mode
    if (level === 'map') {
      pollCircuits = caps.telemetryAvailable
      pollSiteTelemetry = false
      pollSiteTopology = false
      pollBackboneTopology = caps.telemetryAvailable
    } else {
      // site level
      pollCircuits = false
      // "gate widened": in logical mode at site level, site telemetry poll is on whenever
      // telemetryAvailable and the site detail is loaded
      pollSiteTelemetry = caps.telemetryAvailable && !!siteDetail
      pollSiteTopology = caps.telemetryAvailable && !!siteDetail
      pollBackboneTopology = false
    }
  } else {
    // Physical mode or feature unavailable
    pollCircuits = physicalCircuits
    pollSiteTelemetry = physicalSiteTelemetry
    pollSiteTopology = false
    pollBackboneTopology = logicalMap
  }

  return {
    logical,
    inScene,
    logicalMap,
    siteDiagram,
    viewSwitch,
    logicalLayers,
    siteSearch,
    layersPanel,
    powerLegend,
    editToolbar,
    logicalEditToolbar,
    poll: {
      circuits: pollCircuits,
      siteTelemetry: pollSiteTelemetry,
      siteTopology: pollSiteTopology,
      backboneTopology: pollBackboneTopology,
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// findDevice
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Find a device by ID in the racks (and, in logical mode, unracked site devices).
 * In physical mode, only searches the selected rack.
 * In logical mode, searches all racks so DevicePanel keeps its power rows, then falls back
 * to unracked site devices (returning `rack: undefined`).
 */
export function findDevice(
  racks: SiteRack[],
  selectedRackId: string | null,
  deviceId: string,
  logical: boolean,
  unrackedDevices?: SiteDevice[],
): { device: SiteDevice; rack?: SiteRack } | undefined {
  if (!logical) {
    // Physical mode: only look in the selected rack
    if (!selectedRackId) return undefined
    const rack = racks.find((r) => r.id === selectedRackId)
    if (!rack) return undefined
    const device = rack.devices.find((d) => d.id === deviceId)
    if (!device) return undefined
    return { device, rack }
  }

  // Logical mode: search all racks, then unracked site devices
  for (const rack of racks) {
    const device = rack.devices.find((d) => d.id === deviceId)
    if (device) return { device, rack }
  }
  const unracked = unrackedDevices?.find((d) => d.id === deviceId)
  if (unracked) return { device: unracked, rack: undefined }
  return undefined
}

// ─────────────────────────────────────────────────────────────────────────────
// graphInput
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build the circuit-related fields of GraphInput for buildLogicalGraph.
 * Without collector topology, circuit stubs come from circuitLinks(cables)
 * plus the circuit groups (site pair per cid).
 *
 * Returns only { circuits, circuitSites } - the caller (integration layer)
 * assembles the full GraphInput by adding devices, links, lldp and topology
 * from their respective hooks/sources.
 */
export function graphInput(
  level: ViewLevel,
  site: string | null,
  cables: SiteCable[],
  circuitGroups: CircuitGroup[],
  topology?: CollectorTopology,
): { circuits: TopologyCable[]; circuitSites: Record<string, [string, string]> } {
  // Build circuit site pairs from circuit groups, keyed by CID (not numeric id)
  const circuitSites: Record<string, [string, string]> = {}
  for (const g of circuitGroups) {
    for (const c of g.circuits ?? []) {
      circuitSites[c.cid] = [g.siteA, g.siteZ]
    }
  }

  // Circuits: from topology if available, else from circuitLinks(cables)
  let circuits: TopologyCable[]
  if (topology?.circuits) {
    circuits = topology.circuits
  } else {
    // Convert SiteCable to the shape circuitLinks expects
    circuits = circuitLinks(cables as Parameters<typeof circuitLinks>[0])
  }

  // circuitGroups hold only active circuits; a stub of any other cid is not a live link
  return { circuits: circuits.filter((c) => c.id in circuitSites), circuitSites }
}

// ─────────────────────────────────────────────────────────────────────────────
// siteEdgeDirs
// ─────────────────────────────────────────────────────────────────────────────

const based = (m: TopologyCable): TopologyCable => ({
  id: m.id,
  a: m.a && { ...m.a, name: baseInterface(m.a.name) },
  b: m.b && { ...m.b, name: baseInterface(m.b.name) },
})

/**
 * Per-direction rates of a site edge, oriented edge.a -> edge.b.
 * Tries exact interface names first, then base interfaces (strips unit suffixes).
 */
export function siteEdgeDirs(edge: LogicalEdge, telemetry: SiteTelemetry): LinkDirs | null {
  return linkDirections(telemetry, edge.a, edge.members) ?? linkDirections(telemetry, edge.a, edge.members.map(based))
}

// ─────────────────────────────────────────────────────────────────────────────
// siteEdgeLive
// ─────────────────────────────────────────────────────────────────────────────

const peak = (x: number | null, y: number | null): number | null =>
  x === null ? y : y === null ? x : Math.max(x, y)

/** Derive EdgeLive directly from already-computed LinkDirs (avoids redundant siteEdgeDirs calls). */
export function edgeLiveFromDirs(d: LinkDirs | null | undefined): EdgeLive | null {
  if (!d) return null
  return {
    pct: peak(d.ab.pct, d.ba.pct),
    bps: peak(d.ab.bps, d.ba.bps),
    stale: d.stale,
    ...(d.down ? { down: true } : {}),
    ...(d.errorRate && d.errorRate > 0 ? { errorRate: d.errorRate } : {}),
    ...(d.discardRate && d.discardRate > 0 ? { discardRate: d.discardRate } : {}),
  }
}

/**
 * Compute live telemetry for an edge at site level.
 * Uses siteEdgeDirs: counts each port once, grey only when all members with telemetry are stale,
 * bps is the busier direction's total (not the sum of each member's larger direction).
 */
export function siteEdgeLive(edge: LogicalEdge, telemetry: SiteTelemetry): EdgeLive | null {
  return edgeLiveFromDirs(siteEdgeDirs(edge, telemetry))
}

// ─────────────────────────────────────────────────────────────────────────────
// riserLive
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Aggregate a node's uplinks into riser rates.
 * One perSpine row per uplink (order preserved). out = leaving the node, in = arriving.
 * Returns null when no uplink has telemetry.
 */
export function riserLive(
  nodeId: string,
  uplinks: LogicalEdge[],
  telemetry: SiteTelemetry,
  dirsByEdgeId?: ReadonlyMap<string, LinkDirs>,
): RiserLive | null {
  // Get per-edge directions, flipping when node is edge.b
  const fromNode = uplinks.map((e) => {
    const d = dirsByEdgeId ? (dirsByEdgeId.get(e.id) ?? null) : siteEdgeDirs(e, telemetry)
    return d && e.a !== nodeId ? { ...d, ab: d.ba, ba: d.ab } : d
  })

  // Sum non-null rows (stale rows contribute nothing per rule 6)
  const total = sumDirs(fromNode.filter((d): d is LinkDirs => !!d))
  if (!total) return null

  const outIn = (d: LinkDirs): RiserDirs => ({
    out: d.ab,
    in: d.ba,
    stale: d.stale,
    ...(d.down ? { down: true } : {}),
  })
  return {
    ...outIn(total),
    perSpine: uplinks.map((e, i) => ({
      edgeId: e.id,
      spineId: e.a === nodeId ? e.b : e.a,
      dirs: fromNode[i] ? outIn(fromNode[i]!) : null,
    })),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// visibleLayers / isEdgeHidden
// ─────────────────────────────────────────────────────────────────────────────

/** Canonical layer order for tooltip display. */
export const LAYER_ORDER: LogicalLayer[] = ['physical', 'isis', 'ospf', 'sr']

/**
 * Return the edge's layers that are not hidden, in the canonical order.
 * Used for tooltip generation and dash logic.
 */
export function visibleLayers(
  edge: LogicalEdge,
  hidden: ReadonlySet<LogicalLayer | 'end'>,
): LogicalLayer[] {
  const edgeLayers = Object.keys(edge.layers) as LogicalLayer[]
  return LAYER_ORDER.filter((l) => edgeLayers.includes(l) && !hidden.has(l))
}

/**
 * Check if an edge should be hidden based on its layers and hidden set.
 * An edge is hidden when:
 * - ALL its layers are hidden, OR
 * - 'end' is hidden and either endpoint is an end-tier node
 */
export function isEdgeHidden(
  edge: LogicalEdge,
  tierOf: ReadonlyMap<string, string>,
  hidden: ReadonlySet<LogicalLayer | 'end'>,
): boolean {
  // Check if either endpoint is 'end' tier and 'end' is hidden
  if (hidden.has('end')) {
    const tierA = tierOf.get(edge.a)
    const tierB = tierOf.get(edge.b)
    if (tierA === 'end' || tierB === 'end') {
      return true
    }
  }

  // Check if all edge layers are hidden
  const layers = Object.keys(edge.layers) as LogicalLayer[]
  if (layers.length === 0) {
    // Edge has no layers - physical-only implied
    return hidden.has('physical')
  }

  // Edge is hidden if ALL its layers are hidden
  return layers.every((layer) => hidden.has(layer))
}

// ─────────────────────────────────────────────────────────────────────────────
// edgeStyle
// ─────────────────────────────────────────────────────────────────────────────

/** Check if edge has an IGP layer (isis or ospf). */
function hasIgpLayer(edge: LogicalEdge): boolean {
  return 'isis' in edge.layers || 'ospf' in edge.layers
}

/**
 * Compute edge style: color from utilisation, grey when stale,
 * width 2 with an IGP layer, dashed when a VISIBLE IS-IS, OSPF or SR layer has up < total.
 */
export function edgeStyle(
  edge: LogicalEdge,
  live: EdgeLive | null,
  hidden: ReadonlySet<LogicalLayer | 'end'> = new Set(),
): EdgeStyle {
  const down = !!(live && !live.stale && live.down)
  const erroring = !down && !!(live && !live.stale && (live.errorRate ?? 0) > 0)
  const discardRate = live && !live.stale && (live.discardRate ?? 0) > 0 ? live.discardRate : undefined

  // Color
  let color: string
  if (live?.stale) {
    color = theme.heatmap.noData
  } else if (down) {
    color = DOWN_ALERT_COLOR
  } else if (erroring) {
    color = ERROR_ALERT_COLOR
  } else if (discardRate !== undefined) {
    color = theme.alert.warn
  } else if (live && live.pct !== null) {
    color = utilColor(live.pct)
  } else {
    color = theme.cable.up
  }

  // Width: 3.5 when DOWN or actively erroring, 2 with an IGP layer, 1 otherwise
  const width = down || erroring ? 3.5 : hasIgpLayer(edge) ? 2 : 1

  // Dashed: when operationally DOWN, or if any VISIBLE IS-IS, OSPF or SR layer has up < total
  let dashed = down
  const isisLayer = edge.layers.isis
  const ospfLayer = edge.layers.ospf
  const srLayer = edge.layers.sr
  if (isisLayer && !hidden.has('isis') && isisLayer.up < isisLayer.total) dashed = true
  if (ospfLayer && !hidden.has('ospf') && ospfLayer.up < ospfLayer.total) dashed = true
  if (srLayer && !hidden.has('sr') && srLayer.up < srLayer.total) dashed = true

  return {
    color,
    width,
    dashed,
    ...(down ? { down: true } : {}),
    ...(erroring ? { erroring: true, errorRate: live!.errorRate } : {}),
    ...(discardRate !== undefined ? { discardRate } : {}),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// edgeTooltip
// ─────────────────────────────────────────────────────────────────────────────

/** Layer display names. */
export const LAYER_NAMES: Record<LogicalLayer, string> = {
  physical: 'Physical',
  isis: 'IS-IS',
  ospf: 'OSPF',
  sr: 'SR',
}

/**
 * Build tooltip content for an edge.
 * Lists layers with n/m up and label when non-empty.
 * Format: 'IS-IS: 2/2 · L2 UP | SR: 1/1 · adj-SID 24712/24572'
 */
export function edgeTooltip(edge: LogicalEdge): string {
  const parts: string[] = []

  // Layers in canonical order
  for (const layer of LAYER_ORDER) {
    const state = edge.layers[layer]
    if (!state) continue
    const name = LAYER_NAMES[layer] ?? layer
    let segment = `${name}: ${state.up}/${state.total}`
    // Append label when non-empty
    if (state.label) {
      segment += ` · ${state.label}`
    }
    parts.push(segment)
  }

  return parts.join(' | ')
}

// ─────────────────────────────────────────────────────────────────────────────
// edgeTooltipRows / riserTooltipRows
// ─────────────────────────────────────────────────────────────────────────────

/** Format a direction: dash when null bps, bps only when null pct, else bps · pct%. */
function dirText(d: DirLive): string {
  if (d.bps === null) return '–'
  if (d.pct === null) return formatBps(d.bps)
  return `${formatBps(d.bps)} · ${formatPct(d.pct)}%`
}

/**
 * Build tooltip rows for an edge: layer line (when non-empty), then per-direction rates.
 * dirs null -> layer line only. dirs.stale -> one 'stale' row. Else one row per direction with data.
 */
export function edgeTooltipRows(
  edge: LogicalEdge,
  dirs: LinkDirs | null,
  label: (nodeId: string) => string,
): string[] {
  const rows: string[] = []
  const layerLine = edgeTooltip(edge)
  if (layerLine) rows.push(layerLine)
  if (!dirs) return rows
  if (dirs.stale) {
    rows.push('stale')
    return rows
  }
  if (dirs.down) {
    rows.push('⚠ Link DOWN')
  }
  if (dirs.ab.bps !== null) {
    rows.push(`${label(edge.a)} → ${label(edge.b)} ${dirText(dirs.ab)}`)
  }
  if (dirs.ba.bps !== null) {
    rows.push(`${label(edge.b)} → ${label(edge.a)} ${dirText(dirs.ba)}`)
  }
  if (dirs.errorRate && dirs.errorRate > 0) {
    rows.push(`⚠ Active errors (${formatErrorRateCompact(dirs.errorRate)})`)
  }
  if (dirs.discardRate && dirs.discardRate > 0) {
    rows.push(`⚠ Active discards (${formatDiscardRateCompact(dirs.discardRate)})`)
  }
  return rows
}

/**
 * Build tooltip rows for a riser: total row with uplink count, then per-spine rows.
 */
export function riserTooltipRows(
  label: string,
  live: RiserLive,
  spineLabel: (spineId: string) => string,
): string[] {
  const row = (name: string, d: RiserDirs | null): string => {
    if (d === null) return `${name} no data`
    if (d.stale) return `${name} stale`
    if (d.down && (d.out.bps ?? 0) === 0 && (d.in.bps ?? 0) === 0) return `${name} ⚠ DOWN`
    return `${name} ↑ ${dirText(d.out)} ↓ ${dirText(d.in)}${d.down ? ' · ⚠ DOWN' : ''}`
  }

  const rows: string[] = []
  const N = live.perSpine.length
  const n = live.perSpine.filter((r) => r.dirs && !r.dirs.stale).length

  // First row: total with optional uplink count
  let firstRow = row(label, live)
  if (!live.stale && n < N) {
    firstRow += ` (${n}/${N} uplinks)`
  }
  rows.push(firstRow)

  // Per-spine rows
  for (const r of live.perSpine) {
    rows.push(row(spineLabel(r.spineId), r.dirs))
  }

  return rows
}

// ─────────────────────────────────────────────────────────────────────────────
// nodeClickAction
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Determine what happens when a node is clicked.
 * - ext: nodes do nothing
 * - site: nodes (at any level) enter that site
 * - tier 'remote' nodes with a siteName enter that site (e.g. FRA1-core-01 at AMS1 -> FRA1)
 * - device nodes at site level select the device
 */
export function nodeClickAction(node: LogicalNode, level: ViewLevel): NodeClickAction {
  // ext: nodes do nothing
  if (node.id.startsWith('ext:')) return null

  // site: nodes enter that site at any level
  if (node.id.startsWith('site:')) {
    return { kind: 'site', name: node.name }
  }

  // tier 'remote' nodes with a siteName enter that site
  // (e.g. clicking FRA1-core-01 at AMS1 site view enters FRA1)
  if (node.tier === 'remote' && node.siteName) {
    return { kind: 'site', name: node.siteName }
  }

  // Device nodes at site level select the device
  if (node.device && level === 'site') {
    return { kind: 'select', id: node.device.id }
  }

  return null
}

// ─────────────────────────────────────────────────────────────────────────────
// nodeTooltipRows
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build tooltip content for a node.
 * Format:
 * - name
 * - role (device), 'LLDP neighbour, not in source of truth' (ext:), 'remote site' (site:)
 * - 'site FRA1' for remote devices
 * - 'SID 16001' when sid is set
 */
export function nodeTooltipRows(node: LogicalNode): string[] {
  const rows: string[] = [node.name]

  if (node.id.startsWith('ext:')) {
    rows.push('LLDP neighbour, not in source of truth')
  } else if (node.id.startsWith('site:')) {
    rows.push('remote site')
  } else if (node.device) {
    rows.push(node.device.roleName)
  } else if (node.tier === 'remote' && node.siteName) {
    // Remote device without device record (e.g. peer router)
    rows.push(`site ${node.siteName}`)
  }

  if (node.sid !== null) {
    rows.push(`SID ${node.sid}`)
  }

  return rows
}
