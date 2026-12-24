/**
 * Pure site diagram layout for the 2D SVG view.
 * No three.js, no React — just geometry.
 */
import {
  naturalCompare,
  resolvePlacement,
  DEFAULT_ROWS,
  type LogicalGraph,
  type LogicalRulesInput,
  type Tier,
} from '@net3d/shared'
import type { Box } from './viewBox'
import { cssColor } from './cssColor'
import { boardGrid, GROUP_HEAD_H, HALL_GAP, TILE_GAP, TILE_H } from './boardGrid'

// ─────────────────────────────────────────────────────────────────────────────
// RackInput — production code type (layout input)
// ─────────────────────────────────────────────────────────────────────────────

/** Rack input for site diagram layout. id is required for unique keying. */
export interface RackInput {
  id: string
  name: string
  location: string | null
  devices: { id: string; roleName: string }[]
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants (user units; ~1 px at AMS1 fit)
// ─────────────────────────────────────────────────────────────────────────────

export const ROW_PITCH = 80

export const PEER_LANE = 'peer'
export const RACK_LANE = 'rack'

export const ROW_NAME_CHAR_W = 7
export const ROW_NAME_GAP = 12

export const BAND_PITCH = 104
export const PILL_W = 88
export const PILL_H = 18
const PILL_GAP = BAND_PITCH - PILL_W

/** Pill width for an upper-row label: keeps PILL_W when it fits, widens cleanly for long names. */
export function pillWidth(label: string): number {
  return label.length * 7 <= PILL_W ? PILL_W : Math.ceil(label.length * 7) + 12
}

export const CHIP_H = 14

export const OVERLAY_ROW_H = 16
export const OVERLAY_NAME_W = 72
export const OVERLAY_LINK_W = 56

export const MARGIN = 16
export const PAIR_SPAN = 40 // chip width

// Board. TILE_GAP, TILE_H, GROUP_HEAD_H and HALL_GAP live in boardGrid.ts.
export const TILE_PAD = 4
export const TILE_NAME_H = 14 // rack name line, font 10
export const LEAF_ROW_H = 12 // a rack glyph is now this row
export const LEAF_ROW_PITCH = 14
export const BOARD_GAP = 40 // last upper row to the first hall header
export const SPINE_H = 32 // spine block: name line + total line
export const SPINE_GAP = 8
export const SPINE_MIN_W = 96
export const STRIP_TEXT_W = 66 // "↑999M ↓999M" at font 8: 61.6 in Chrome on macOS, ~6 % more on wider fallback fonts
export const TEXT_GAP = 4 // between a strip's cells and its text
export const PILL_STRIP_H = 22 // two-line strip under an upper-row pill
/** Tile width = 2 pads + cells + gap + text; a cell needs 5 units plus 1 between. */
export const tileWidth = (nSpines: number) =>
  Math.max(92, 2 * TILE_PAD + TEXT_GAP + STRIP_TEXT_W + nSpines * 5 + Math.max(0, nSpines - 1))

/** Pseudo-column key for unplaced devices. */
export const OTHER = '\u0000other'

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface Pt { x: number; y: number }

export type Band = 'peer' | 'core' | 'spine' | 'rack'

export interface Glyph {
  id: string
  x: number
  y: number
  w: number
  h: number
  band: Band
  tier: Tier
  label: string
  /** Device role colour from NetBox (fallback: null, renderer uses tier colour). */
  roleColor: string | null
}

/** A rack's tile (the name predates the board); OTHER is one column covering its cells. */
export interface RackColumn {
  key: string
  label: string
  location: string | null
  x: number
  y: number
  glyphIds: string[]
  extraIds: string[]
  endIds: string[]
  chip: Pt | null
  extrasChip: Pt | null
  labelY: number
  w: number
  h: number
}

export interface RowLabel {
  label: string
  x: number
  y: number
}

export interface Lane {
  id: string
  label: string
  y: number
  h: number
  memberIds: string[]
}

export type EdgeKind = 'trunk' | 'uplink' | 'local' | 'riser'

export interface DiagramEdge {
  id: string
  a: string
  b: string
  kind: EdgeKind
  d: string
  ends: { from: Pt; to: Pt }
}

export interface SiteDiagramLayout {
  bounds: Box
  glyphs: Map<string, Glyph>
  columns: RackColumn[]
  rows: RowLabel[]
  edges: DiagramEdge[]
  links: Map<string, { edgeId: string; peer: string }[]>
  lanes: Lane[]
  rowNames: RowLabel[]
  /** Spine ids left to right: the order of the spine blocks and of the cells in every strip. */
  spineOrder: string[]
  /** Spine links (edges of kind 'riser', not kind 'uplink') of every non-spine glyph that has any, in spineOrder. */
  uplinks: Map<string, { edgeId: string; spineId: string }[]>
}

// ─────────────────────────────────────────────────────────────────────────────
// Node classification (Phases 0-4)
// ─────────────────────────────────────────────────────────────────────────────

function classify(
  graph: LogicalGraph,
  racks: RackInput[],
  rules: LogicalRulesInput | null,
): {
  nodeById: Map<string, LogicalGraph['nodes'][number]>
  deviceToRack: Map<string, RackInput>
  columnRacks: RackInput[]
  nodeTier: Map<string, Tier>
  columnGlyphs: string[]
  endNodes: string[]
  unrackedLeaf: string[]
  adjacency: Map<string, Set<string>>
  ruleRows: { id: string; label: string; ids: string[] }[]
  inView: (ids: string[]) => boolean
  peerOrder: string[]
} {
  // Phase 0: Build node lookup map for O(1) access
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]))

  // Phase 1: Build device → rack map (keyed by rack id for uniqueness)
  const deviceToRack = new Map<string, RackInput>()
  for (const rack of racks) {
    for (const d of rack.devices) {
      deviceToRack.set(d.id, rack)
    }
  }

  // Phase 2: Racks drawn as columns (keyed by rack.id)
  // A rack is a column iff:
  //   (a) it holds a leaf-tier device (via resolvePlacement), OR
  //   (b) it has devices and none is core/spine, OR
  //   (c) the rack holds a graph END node AND some device of the rack has placement.saved
  // The third disjunct (c) can only fire when an override is involved.
  const endDeviceIds = new Set(graph.nodes.flatMap(n => (n.tier === 'end' && n.device ? [n.device.id] : [])))
  const rackHoldsEnd = (r: RackInput) => r.devices.some(d => endDeviceIds.has(d.id))
  const rackHasSavedPlacement = (r: RackInput) =>
    r.devices.some(d => resolvePlacement(d.roleName, false, rules).saved)

  const columnRacks = racks
    .filter(r => {
      const tiers = r.devices.map(d => resolvePlacement(d.roleName, false, rules).tier)
      const phaseA = tiers.includes('leaf') || (tiers.length > 0 && !tiers.includes('core') && !tiers.includes('spine'))
      const overrideOnly = rackHasSavedPlacement(r) && rackHoldsEnd(r)
      return phaseA || overrideOnly
    })
    .sort((a, b) => {
      // Sort by location (natural order, null last), then by name
      const locA = a.location ?? '￿'
      const locB = b.location ?? '￿'
      const locCmp = naturalCompare(locA, locB)
      if (locCmp !== 0) return locCmp
      return naturalCompare(a.name, b.name)
    })
  const columnIds = new Set(columnRacks.map(r => r.id))

  // Phase 3: Build node tier map and categorize nodes
  const rowDefs = rules?.rows ?? DEFAULT_ROWS
  const nodeTier = new Map<string, Tier>()
  const peers: string[] = []
  const byRow = new Map<string, string[]>(rowDefs.map(r => [r.id, []]))
  const columnGlyphs: string[] = []
  const endNodes: string[] = []
  const unrackedLeaf: string[] = []

  for (const node of graph.nodes) {
    nodeTier.set(node.id, node.tier)

    if (node.tier === 'remote') {
      peers.push(node.id)
    } else if (node.tier === 'core' || node.tier === 'spine') {
      // A hand-built node without `row`, or a row the rules no longer hold,
      // falls back to the built-in row of its tier.
      const rowId = node.row && byRow.has(node.row) ? node.row : node.tier
      byRow.get(rowId)?.push(node.id)
    } else if (node.tier === 'leaf') {
      // Always a glyph in its own rack's column, whoever shares the rack
      const rack = node.device ? deviceToRack.get(node.device.id) : null
      if (rack && columnIds.has(rack.id)) {
        columnGlyphs.push(node.id)
      } else {
        // Unracked leaf
        unrackedLeaf.push(node.id)
      }
    } else if (node.tier === 'end') {
      endNodes.push(node.id)
    }
  }

  // Sort all
  peers.sort(naturalCompare)
  for (const ids of byRow.values()) ids.sort(naturalCompare)
  columnGlyphs.sort(naturalCompare)
  endNodes.sort(naturalCompare)
  unrackedLeaf.sort(naturalCompare)

  // Phase 4: Build adjacency map for peer ordering
  const adjacency = new Map<string, Set<string>>()
  for (const edge of graph.edges) {
    if (!adjacency.has(edge.a)) adjacency.set(edge.a, new Set())
    if (!adjacency.has(edge.b)) adjacency.set(edge.b, new Set())
    adjacency.get(edge.a)!.add(edge.b)
    adjacency.get(edge.b)!.add(edge.a)
  }

  // Order peers by their lowest local anchor row neighbour index, then by name.
  // The lowest over ALL neighbours, so the order does not depend on edge order.
  // Anchor on the first rule row that is inView (independent of showEmptyRows)
  const ruleRows = rowDefs.map(r => ({ id: r.id, label: r.label, ids: byRow.get(r.id)! }))
  // With nothing saved every built-in row keeps its slot; a document hides empty rows
  const inView = (ids: string[]) => rules === null || ids.length > 0
  const anchorIds = ruleRows.find(r => inView(r.ids))?.ids ?? []
  const anchorIndex = new Map(anchorIds.map((id, i) => [id, i]))
  const anchorIdx = (peer: string) =>
    Math.min(999, ...[...(adjacency.get(peer) ?? [])].map(n => anchorIndex.get(n) ?? 999))
  const peerOrder = [...peers].sort((a, b) => anchorIdx(a) - anchorIdx(b) || naturalCompare(a, b))

  return {
    nodeById,
    deviceToRack,
    columnRacks,
    nodeTier,
    columnGlyphs,
    endNodes,
    unrackedLeaf,
    adjacency,
    ruleRows,
    inView,
    peerOrder,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// End device assignment (Phase 8)
// ─────────────────────────────────────────────────────────────────────────────

function assignEnds(
  columns: Pick<RackColumn, 'key' | 'endIds'>[],
  endNodes: string[],
  nodeById: Map<string, LogicalGraph['nodes'][number]>,
  deviceToRack: Map<string, RackInput>,
  adjacency: Map<string, Set<string>>,
): string[] {
  const columnByKey = new Map(columns.map(c => [c.key, c]))
  const otherEnds: string[] = []

  for (const endId of endNodes) {
    const node = nodeById.get(endId)!
    let assigned = false

    // Try own rack
    if (node.device) {
      const rack = deviceToRack.get(node.device.id)
      if (rack && columnByKey.has(rack.id)) {
        columnByKey.get(rack.id)!.endIds.push(endId)
        assigned = true
      }
    }

    // Try first neighbour's rack
    if (!assigned) {
      const neighbours = adjacency.get(endId) ?? new Set()
      const sortedNeighbours = [...neighbours].sort(naturalCompare)
      for (const neighbourId of sortedNeighbours) {
        const neighbourNode = nodeById.get(neighbourId)
        if (neighbourNode?.device) {
          const rack = deviceToRack.get(neighbourNode.device.id)
          if (rack && columnByKey.has(rack.id)) {
            columnByKey.get(rack.id)!.endIds.push(endId)
            assigned = true
            break
          }
        }
      }
    }

    if (!assigned) {
      otherEnds.push(endId)
    }
  }

  return otherEnds
}

// ─────────────────────────────────────────────────────────────────────────────
// Layout implementation
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Drop target under a diagram-unit point: a row id or 'rack'.
 * Returns null on the peer lane (not a drop target) or outside bounds.
 * A point exactly on a boundary between two lanes belongs to the lower lane.
 */
export function laneAt(layout: SiteDiagramLayout, x: number, y: number): string | null {
  const { bounds, lanes } = layout

  // Outside bounds horizontally or vertically
  if (x < bounds.x || x > bounds.x + bounds.w) return null
  if (y < bounds.y || y > bounds.y + bounds.h) return null

  // Find the lane: boundary belongs to the lower lane (>=)
  for (let i = lanes.length - 1; i >= 0; i--) {
    const lane = lanes[i]!
    if (y >= lane.y) {
      // Peer lane is not a drop target
      if (lane.id === PEER_LANE) return null
      return lane.id
    }
  }

  return null
}

const LEAF_ROLE = /leaf/i
// ponytail: /leaf/i is what makes a device "a leaf of the rack". A site whose access switches
// carry another role name gets one glyph (first by name) or a same-role pair. Upgrade path:
// a per-role "pair" flag in the rules document.

function splitPair(
  ids: string[],
  nodeById: Map<string, { name: string; device?: { roleName: string } | null }>,
): { pair: string[]; extras: string[] } {
  const role = (id: string) => nodeById.get(id)?.device?.roleName ?? ''
  const leaf = (id: string) => LEAF_ROLE.test(role(id))
  const s = [...ids].sort((a, b) =>
    Number(leaf(b)) - Number(leaf(a)) || naturalCompare(nodeById.get(a)!.name, nodeById.get(b)!.name))
  const two = s.length > 1 && (role(s[1]!) === role(s[0]!) || (leaf(s[0]!) && leaf(s[1]!)))
  const n = Math.min(s.length, two ? 2 : 1)
  return { pair: s.slice(0, n), extras: s.slice(n) }
}

type GraphNode = LogicalGraph['nodes'][number]
type Slot = { id: string; label: string; ids: string[]; y: number; h: number }

function glyphAt(node: GraphNode, band: Band, label: string, x: number, y: number, w: number, h: number): Glyph {
  const tier: Tier = band === 'peer' ? 'remote' : band === 'rack' ? 'leaf' : band
  return { id: node.id, x, y, w, h, band, tier, label, roleColor: cssColor(node.device?.roleColor) }
}

/** Step 1: each column rack's leaf-tier glyphs, split into the drawn pair and the folded extras. */
function pairsByRack(
  columnGlyphs: string[],
  nodeById: Map<string, GraphNode>,
  deviceToRack: Map<string, RackInput>,
): Map<string, { pair: string[]; extras: string[] }> {
  const columnGlyphsByRack = new Map<string, string[]>()
  for (const nodeId of columnGlyphs) {
    const node = nodeById.get(nodeId)!
    const rack = node.device ? deviceToRack.get(node.device.id) : null
    if (rack) {
      if (!columnGlyphsByRack.has(rack.id)) columnGlyphsByRack.set(rack.id, [])
      columnGlyphsByRack.get(rack.id)!.push(nodeId)
    }
  }

  // Apply splitPair to each rack's leaf-tier devices
  const pairByRack = new Map<string, { pair: string[]; extras: string[] }>()
  for (const [rackId, ids] of columnGlyphsByRack) {
    pairByRack.set(rackId, splitPair(ids, nodeById))
  }
  return pairByRack
}

/** Step 2: column racks grouped by location ('￿' for none), locations in natural order. */
function groupByLocation(columnRacks: RackInput[]): { byLocation: Map<string, RackInput[]>; locations: string[] } {
  const byLocation = new Map<string, RackInput[]>()
  for (const rack of columnRacks) {
    const loc = rack.location ?? '￿' // null last
    if (!byLocation.has(loc)) byLocation.set(loc, [])
    byLocation.get(loc)!.push(rack)
  }
  const locations = [...byLocation.keys()].sort((a, b) => naturalCompare(a, b))
  return { byLocation, locations }
}

/**
 * Step 3: the ordered upper slots, peer slot then the shown rule rows:
 * shown[i+1].y = shown[i].y + shown[i].h + (ROW_PITCH - PILL_H). The spine slot is spineH tall.
 */
function upperSlots(
  peerOrder: string[],
  ruleRows: { id: string; label: string; ids: string[] }[],
  inView: (ids: string[]) => boolean,
  showEmptyRows: boolean,
  spineH: number,
): Slot[] {
  const shown: Slot[] = [{ id: PEER_LANE, label: 'peers', ids: peerOrder, y: 0, h: PILL_H }]
  for (const row of ruleRows) {
    if (!showEmptyRows && !inView(row.ids)) continue
    const prev = shown[shown.length - 1]!
    const y = prev.y + prev.h + (ROW_PITCH - PILL_H)
    shown.push({ id: row.id, label: row.label, ids: row.ids, y, h: row.id === 'spine' ? spineH : PILL_H })
  }
  return shown
}

/** A row of pills centred on `centerX`, widened per label when needed and separated by PILL_GAP. */
function placePills(glyphs: Map<string, Glyph>, slot: Slot, centerX: number, nodeById: Map<string, GraphNode>, site: string) {
  if (slot.ids.length === 0) return
  const band: Band = slot.id === PEER_LANE ? 'peer' : slot.id === 'spine' ? 'spine' : 'core'
  const items = slot.ids.map((id) => {
    const node = nodeById.get(id)!
    const label = band === 'peer' ? node.name : shortLabel(node.name, site)
    return { id, node, label, w: pillWidth(label) }
  })
  const totalW = items.reduce((sum, item) => sum + item.w, 0) + (items.length - 1) * PILL_GAP
  let x = centerX - totalW / 2
  for (const item of items) {
    glyphs.set(item.id, glyphAt(item.node, band, item.label, x, slot.y, item.w, PILL_H))
    x += item.w + PILL_GAP
  }
}

/**
 * Step 8, rules 1-3: edges to an end node or a folded extra are listed in `links` under
 * that side and not drawn; an edge with an end that is not a glyph is skipped. Returns the rest.
 */
function drawnEdges(
  graph: LogicalGraph,
  nodeById: Map<string, GraphNode>,
  nodeTier: Map<string, Tier>,
  glyphs: Map<string, Glyph>,
  columns: RackColumn[],
  endNodes: string[],
  links: Map<string, { edgeId: string; peer: string }[]>,
): { edge: LogicalGraph['edges'][number]; glyphA: Glyph; glyphB: Glyph }[] {
  // Collect folded ids: extras + end nodes
  const folded = new Set<string>()
  for (const col of columns) {
    for (const id of col.extraIds) folded.add(id)
  }
  for (const id of endNodes) folded.add(id)

  const drawn: { edge: LogicalGraph['edges'][number]; glyphA: Glyph; glyphB: Glyph }[] = []
  for (const edge of graph.edges) {
    const nodeA = nodeById.get(edge.a)
    const nodeB = nodeById.get(edge.b)
    if (!nodeA || !nodeB) continue

    const glyphA = glyphs.get(edge.a)
    const glyphB = glyphs.get(edge.b)
    const tierA = nodeTier.get(edge.a) ?? 'end'
    const tierB = nodeTier.get(edge.b) ?? 'end'

    // Rule 1: An end node at either end: not drawn, listed in links under each end node
    if (tierA === 'end' || tierB === 'end') {
      if (tierA === 'end') {
        if (!links.has(edge.a)) links.set(edge.a, [])
        links.get(edge.a)!.push({ edgeId: edge.id, peer: edge.b })
      }
      if (tierB === 'end') {
        if (!links.has(edge.b)) links.set(edge.b, [])
        links.get(edge.b)!.push({ edgeId: edge.id, peer: edge.a })
      }
      continue
    }

    // Rule 2: A folded extra at either end: not drawn, listed in links under each extra side
    if (folded.has(edge.a) || folded.has(edge.b)) {
      if (folded.has(edge.a)) {
        if (!links.has(edge.a)) links.set(edge.a, [])
        links.get(edge.a)!.push({ edgeId: edge.id, peer: edge.b })
      }
      if (folded.has(edge.b)) {
        if (!links.has(edge.b)) links.set(edge.b, [])
        links.get(edge.b)!.push({ edgeId: edge.id, peer: edge.a })
      }
      continue
    }

    // Rule 3: An end that is not a glyph: skipped
    if (!glyphA || !glyphB) continue
    drawn.push({ edge, glyphA, glyphB })
  }
  return drawn
}

/** Both pills -> trunk, both rack glyphs -> local, one of each -> uplink. */
const linkKind = (a: Glyph, b: Glyph): EdgeKind =>
  a.band !== 'rack' && b.band !== 'rack' ? 'trunk' : a.band === 'rack' && b.band === 'rack' ? 'local' : 'uplink'

/** An edge drawn as edgePath(a, b), its ends oriented edge.a -> edge.b. */
function pathEdge(edge: { id: string; a: string; b: string }, glyphA: Glyph, glyphB: Glyph, kind: EdgeKind): DiagramEdge {
  const d = edgePath(glyphA, glyphB)
  const pts = parsePathEnds(d, glyphA, glyphB)
  const ends = edge.a === glyphA.id ? pts : { from: pts.to, to: pts.from }
  return { id: edge.id, a: edge.a, b: edge.b, kind, d, ends }
}

/** Step 10: row-name gutter, bounds around [0, maxX] (widened to every glyph) x [0, maxY], editor lanes. */
function frameLayout(
  shown: Slot[],
  columns: RackColumn[],
  glyphs: Map<string, Glyph>,
  rules: LogicalRulesInput | null,
  showEmptyRows: boolean,
  maxX: number,
  maxY: number,
): { bounds: Box; rowNames: RowLabel[]; lanes: Lane[] } {
  const minY = 0
  let minX = 0
  for (const g of glyphs.values()) {
    minX = Math.min(minX, g.x)
    maxX = Math.max(maxX, g.x + g.w)
  }

  // Gutter for row names
  const rowNames: RowLabel[] = []
  let gutterW = 0

  if (rules !== null || showEmptyRows) {
    for (const slot of shown) {
      if (slot.id === PEER_LANE && slot.ids.length === 0) continue
      rowNames.push({
        label: slot.label,
        x: 0,
        y: slot.y + PILL_H / 2,
      })
    }
    if (rowNames.length > 0) {
      const longestNameLen = Math.max(...rowNames.map(r => r.label.length))
      gutterW = longestNameLen * ROW_NAME_CHAR_W + ROW_NAME_GAP
    }
    for (const rn of rowNames) {
      rn.x = minX - gutterW
    }
  }

  const bounds: Box = {
    x: minX - MARGIN - gutterW,
    y: minY - MARGIN,
    w: maxX - minX + 2 * MARGIN + gutterW,
    h: maxY - minY + 2 * MARGIN,
  }

  // Editor lanes
  const cut = (slot: { y: number; h: number }) => slot.y + slot.h + (ROW_PITCH - PILL_H) / 2

  const lanes: Lane[] = shown.map((slot, i) => {
    const y = i === 0 ? bounds.y : cut(shown[i - 1]!)
    return {
      id: slot.id,
      label: slot.label,
      y,
      h: cut(slot) - y,
      memberIds: slot.ids,
    }
  })

  // Rack lane
  const rackTop = cut(shown[shown.length - 1]!)
  lanes.push({
    id: RACK_LANE,
    label: 'racks',
    y: rackTop,
    h: bounds.y + bounds.h - rackTop,
    memberIds: columns.flatMap(c => c.glyphIds),
  })

  return { bounds, rowNames, lanes }
}

/**
 * Layout a site diagram as a board: the pill rows, one row of spine blocks splitting the
 * board width, then rack tiles grouped by hall (a tile holds its rack's two leaf rows), then
 * OTHER. A spine link is a straight edge of kind 'riser', listed in its other end's uplinks.
 */
export function layoutSiteDiagram(
  graph: LogicalGraph,
  racks: RackInput[],
  site: string,
  rules: LogicalRulesInput | null = null,
  showEmptyRows = false,
): SiteDiagramLayout {
  const glyphs = new Map<string, Glyph>()
  const columns: RackColumn[] = []
  const rows: RowLabel[] = []
  const links = new Map<string, { edgeId: string; peer: string }[]>()
  const {
    nodeById,
    deviceToRack,
    columnRacks,
    nodeTier,
    columnGlyphs,
    endNodes,
    unrackedLeaf,
    adjacency,
    ruleRows,
    inView,
    peerOrder,
  } = classify(graph, racks, rules)
  const pairByRack = pairsByRack(columnGlyphs, nodeById, deviceToRack)
  const { byLocation, locations } = groupByLocation(columnRacks)

  const spineIds = ruleRows.find(r => r.id === 'spine')?.ids ?? []
  const n = spineIds.length
  const shown = upperSlots(peerOrder, ruleRows, inView, showEmptyRows, n > 0 ? SPINE_H : PILL_H)
  const last = shown[shown.length - 1]!
  const tilesTop = last.y + last.h + BOARD_GAP
  const tileW = tileWidth(n)
  const pitch = tileW + TILE_GAP
  const grid = boardGrid(locations.map(l => byLocation.get(l)!.length), tileW, tilesTop, MARGIN)

  // Ends before geometry: whether OTHER exists sets its width, and so the board width
  const endsOf = new Map(columnRacks.map(r => [r.id, [] as string[]]))
  const otherEnds = assignEnds([...endsOf].map(([key, endIds]) => ({ key, endIds })), endNodes, nodeById, deviceToRack, adjacency)
  const hasOther = unrackedLeaf.length > 0 || otherEnds.length > 0
  const per = Math.max(1, grid.perRowMax || 12)
  const cells = Math.max(1, Math.ceil(unrackedLeaf.length / 2))
  const otherW = hasOther ? Math.min(cells, per) * pitch - TILE_GAP : 0
  const W0 = Math.max(grid.w, otherW)
  const spineLabels = spineIds.map((id) => shortLabel(nodeById.get(id)!.name, site))
  const minSpineW = Math.max(
    SPINE_MIN_W,
    ...spineLabels.map((l) => (l.length * 7 + 28 <= SPINE_MIN_W ? SPINE_MIN_W : Math.ceil(l.length * 7) + 28)),
  )
  const boardW = Math.max(W0, n * minSpineW + (n - 1) * SPINE_GAP, PILL_W)
  const x0 = (boardW - W0) / 2

  // Upper rows: spine blocks split the board width, every other row is centred on it
  for (const slot of shown) {
    if (slot.id === 'spine' && n > 0) {
      const bw = (boardW - (n - 1) * SPINE_GAP) / n
      slot.ids.forEach((id, k) => {
        const node = nodeById.get(id)!
        glyphs.set(id, glyphAt(node, 'spine', shortLabel(node.name, site), k * (bw + SPINE_GAP), slot.y, bw, SPINE_H))
      })
    } else {
      placePills(glyphs, slot, boardW / 2, nodeById, site)
    }
  }

  const short = (id: string) => shortLabel(nodeById.get(id)!.name, site)
  // Leaf row k of the tile-sized cell whose top-left is (x, y)
  const leafRow = (id: string, label: string, x: number, y: number, k: number) => {
    const rowY = y + TILE_PAD + TILE_NAME_H + k * LEAF_ROW_PITCH
    glyphs.set(id, glyphAt(nodeById.get(id)!, 'rack', label, x + TILE_PAD, rowY, tileW - 2 * TILE_PAD, LEAF_ROW_H))
  }

  // Rack tiles, one group per hall
  locations.forEach((loc, gi) => {
    const { headY, tiles } = grid.groups[gi]!
    const locRacks = byLocation.get(loc)!
    const locLabel = loc === '￿' ? 'no location' : loc
    const count = `${locRacks.length} ${locRacks.length === 1 ? 'rack' : 'racks'}`
    rows.push({ label: `${locLabel} · ${count}`, x: x0, y: tilesTop + headY + GROUP_HEAD_H / 2 })

    locRacks.forEach((rack, i) => {
      const x = x0 + tiles[i]!.x
      const y = tilesTop + tiles[i]!.y
      const { pair, extras } = pairByRack.get(rack.id) ?? { pair: [], extras: [] }
      const rackShort = shortLabel(rack.name, site)
      pair.forEach((id, k) => leafRow(id, shortLabel(short(id), rackShort), x, y, k))
      const chipY = y + TILE_H - TILE_PAD - CHIP_H
      columns.push({
        key: rack.id,
        label: rackShort,
        location: rack.location,
        x,
        y,
        glyphIds: [...pair],
        extraIds: [...extras],
        endIds: endsOf.get(rack.id)!,
        chip: { x: x + TILE_PAD, y: chipY },
        extrasChip: extras.length > 0 ? { x: x + TILE_PAD + PAIR_SPAN + 4, y: chipY } : null,
        labelY: y + TILE_PAD + TILE_NAME_H / 2,
        w: tileW,
        h: TILE_H,
      })
    })
  })

  // OTHER: a trailing group of tile-sized cells, two unracked leaves per cell
  if (hasOther) {
    const headY = grid.groups.length > 0 ? tilesTop + grid.h + HALL_GAP : tilesTop
    rows.push({ label: 'other', x: x0, y: headY + GROUP_HEAD_H / 2 })
    const y = headY + GROUP_HEAD_H
    unrackedLeaf.forEach((id, j) => {
      const c = Math.floor(j / 2)
      leafRow(id, short(id), x0 + (c % per) * pitch, y + Math.floor(c / per) * (TILE_H + TILE_GAP), j % 2)
    })
    const h = Math.ceil(cells / per) * (TILE_H + TILE_GAP) - TILE_GAP
    columns.push({
      key: OTHER,
      label: 'other',
      location: null,
      x: x0,
      y,
      glyphIds: [...unrackedLeaf],
      extraIds: [],
      endIds: [...otherEnds],
      chip: { x: x0 + TILE_PAD, y: y + h - TILE_PAD - CHIP_H },
      extrasChip: null,
      labelY: y + TILE_PAD + TILE_NAME_H / 2,
      w: otherW,
      h,
    })
  }

  // Edges: a spine link is a straight 'riser' and lands in its other end's uplinks
  const uplinks = new Map<string, { edgeId: string; spineId: string }[]>()
  const edges = drawnEdges(graph, nodeById, nodeTier, glyphs, columns, endNodes, links).map(({ edge, glyphA, glyphB }) => {
    const riser = (glyphA.band === 'spine') !== (glyphB.band === 'spine')
    if (riser) {
      const [spine, other] = glyphA.band === 'spine' ? [glyphA, glyphB] : [glyphB, glyphA]
      if (!uplinks.has(other.id)) uplinks.set(other.id, [])
      uplinks.get(other.id)!.push({ edgeId: edge.id, spineId: spine.id })
    }
    return pathEdge(edge, glyphA, glyphB, riser ? 'riser' : linkKind(glyphA, glyphB))
  })
  edges.sort((a, b) => a.id.localeCompare(b.id))
  const spineIndex = new Map(spineIds.map((id, i) => [id, i]))
  for (const list of uplinks.values()) list.sort((a, b) => spineIndex.get(a.spineId)! - spineIndex.get(b.spineId)!)

  const maxX = Math.max(boardW, ...columns.map(c => c.x + c.w))
  const maxY = columns.length > 0 ? Math.max(...columns.map(c => c.y + c.h)) : last.y + last.h
  const { bounds, rowNames, lanes } = frameLayout(shown, columns, glyphs, rules, showEmptyRows, maxX, maxY)

  return { bounds, glyphs, columns, rows, edges, links, lanes, rowNames, spineOrder: [...spineIds], uplinks }
}

/** Parse first and last point from an SVG path string (M/L/C/Q) */
function parsePathEnds(d: string, a: Glyph, b: Glyph): { from: Pt; to: Pt } {
  // Extract all numbers
  const nums = d.match(/-?\d+\.?\d*/g)?.map(Number) ?? []
  if (nums.length >= 4) {
    const from = { x: nums[0]!, y: nums[1]! }
    const to = { x: nums[nums.length - 2]!, y: nums[nums.length - 1]! }
    // Orient based on which glyph the path starts at (checking proximity)
    const distA = Math.abs(from.x - (a.x + a.w / 2)) + Math.abs(from.y - (a.y + a.h / 2))
    const distB = Math.abs(from.x - (b.x + b.w / 2)) + Math.abs(from.y - (b.y + b.h / 2))
    if (distA <= distB) {
      return { from, to }
    } else {
      return { from: to, to: from }
    }
  }
  // Fallback: glyph centres
  return {
    from: { x: a.x + a.w / 2, y: a.y + a.h / 2 },
    to: { x: b.x + b.w / 2, y: b.y + b.h / 2 },
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Edge path generation
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generate SVG path for an edge between two glyphs.
 */
export function edgePath(a: Glyph, b: Glyph): string {
  const [upper, lower] = a.y < b.y ? [a, b] : [b, a]

  // Same y (same band): quadratic arc above
  if (Math.abs(a.y - b.y) < 1) {
    const left = a.x < b.x ? a : b
    const right = a.x < b.x ? b : a
    const x1 = left.x + left.w / 2
    const x2 = right.x + right.w / 2
    const y = left.y
    // Control point: above the band, at most 36 up so the arc stays clear of the row above
    const dx = Math.abs(x2 - x1)
    const arcHeight = Math.min(dx / 4, 36)
    const cy = y - arcHeight
    return `M ${x1} ${y} Q ${(x1 + x2) / 2} ${cy}, ${x2} ${y}`
  }

  // Different bands: straight line from bottom-centre of upper to top-centre of lower
  const x1 = upper.x + upper.w / 2
  const y1 = upper.y + upper.h
  const x2 = lower.x + lower.w / 2
  const y2 = lower.y
  return `M ${x1} ${y1} L ${x2} ${y2}`
}

// ─────────────────────────────────────────────────────────────────────────────
// Overlay and focus helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute overlay box position for a rack column.
 * @param count Number of rows in the overlay list.
 */
export function overlayBox(layout: SiteDiagramLayout, column: RackColumn, count: number): Box {
  const maxLinks = 3 // Assumption: max 3 links per server
  const w = OVERLAY_NAME_W + maxLinks * OVERLAY_LINK_W
  const h = count * OVERLAY_ROW_H + 8

  let x = column.chip!.x
  const y = column.chip!.y + CHIP_H + 4

  // Clamp to bounds
  if (x + w > layout.bounds.x + layout.bounds.w) {
    x = layout.bounds.x + layout.bounds.w - w
  }

  return { x, y, w, h }
}

/**
 * Compute focus set for a node.
 * Returns nodes and edges that should be highlighted.
 */
export function focusOf(
  layout: SiteDiagramLayout,
  id: string | null,
): { nodes: Set<string>; edges: Set<string> } | null {
  if (!id) return null

  const nodes = new Set<string>([id])
  const edges = new Set<string>()

  // Add connected nodes and edges
  for (const edge of layout.edges) {
    if (edge.a === id || edge.b === id) {
      edges.add(edge.id)
      nodes.add(edge.a)
      nodes.add(edge.b)
    }
  }

  // Add links for end nodes
  const nodeLinks = layout.links.get(id)
  if (nodeLinks) {
    for (const link of nodeLinks) {
      edges.add(link.edgeId)
      nodes.add(link.peer)
    }
  }

  return { nodes, edges }
}

// ─────────────────────────────────────────────────────────────────────────────
// Label helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Strip site prefix and domain from a hostname.
 */
export function shortLabel(name: string, prefix: string): string {
  let result = name.split('.')[0] ?? name
  if (result.startsWith(`${prefix}-`)) {
    result = result.slice(prefix.length + 1)
  }
  return result
}

/**
 * Truncate a label with middle ellipsis, keeping the distinguishing tail.
 */
export function fitLabel(text: string, max: number): string {
  if (text.length <= max) return text
  const keep = Math.floor((max - 3) / 2)
  return text.slice(0, keep) + '...' + text.slice(-keep)
}
