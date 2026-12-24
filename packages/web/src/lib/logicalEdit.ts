/**
 * Pure helpers for the logical layout editor.
 * Group 1: constants, defaultRules, isBuiltinRow, sameRules, nextRowId,
 * cleanLabel, builtinPlacement, placementLabel, effectiveRules.
 * Group 2: editableRole, siteRoleCounts, roleRows, drag helpers.
 */

import {
  DEFAULT_ROWS,
  BUILTIN_ROW_IDS,
  MAX_ROW_LABEL,
  validateLogicalRules,
  resolvePlacement,
  naturalCompare,
  type LogicalRow,
  type LogicalRulesInput,
  type LogicalRules,
  type LogicalGraph,
  type LogicalNode,
} from '@net3d/shared'
import type { RackInput } from './siteDiagramLayout'

export const DRAG_THRESHOLD = 3

/** Fresh copy of default rows with empty roles. */
export function defaultRules(): LogicalRulesInput {
  return {
    rows: DEFAULT_ROWS.map(r => ({ ...r })),
    roles: {},
  }
}

/** True for built-in row ids ('core', 'spine'). */
export function isBuiltinRow(id: string): boolean {
  return (BUILTIN_ROW_IDS as readonly string[]).includes(id)
}

/** Row order and labels matter; role key order does not. */
export function sameRules(a: LogicalRulesInput, b: LogicalRulesInput): boolean {
  // Rows: same order, same id and label
  if (a.rows.length !== b.rows.length) return false
  for (let i = 0; i < a.rows.length; i++) {
    if (a.rows[i]!.id !== b.rows[i]!.id) return false
    if (a.rows[i]!.label !== b.rows[i]!.label) return false
  }
  // Roles: same keys and values, order irrelevant
  const aKeys = Object.keys(a.roles).sort()
  const bKeys = Object.keys(b.roles).sort()
  if (aKeys.length !== bKeys.length) return false
  for (let i = 0; i < aKeys.length; i++) {
    if (aKeys[i] !== bKeys[i]) return false
    if (a.roles[aKeys[i]!] !== b.roles[bKeys[i]!]) return false
  }
  return true
}

/** Lowest free `row-<n>`. The store guard refuses the 13th row. */
export function nextRowId(rows: readonly LogicalRow[]): string {
  const ids = new Set(rows.map(r => r.id))
  let n = 1
  while (ids.has(`row-${n}`)) n++
  return `row-${n}`
}

/**
 * Trim, collapse inner whitespace, cut at MAX_ROW_LABEL.
 * Returns null for blank or validator-refusing labels (e.g. only control chars).
 */
export function cleanLabel(raw: string): string | null {
  const trimmed = raw.trim().replace(/\s+/g, ' ')
  if (!trimmed) return null
  // Cut on a code-point boundary: an emoji is two UTF-16 units and must not be halved
  let kept = ''
  for (const ch of trimmed) {
    if (kept.length + ch.length > MAX_ROW_LABEL) break
    kept += ch
  }
  const cut = kept.trimEnd()
  if (!cut) return null
  // Check if the validator would accept this label
  const test = { rows: [{ id: 'core', label: cut }, { id: 'spine', label: 'x' }], roles: {} }
  if (validateLogicalRules(test) !== null) return null
  return cut
}

/**
 * Built-in table's placement for a role name.
 * Returns 'core', 'spine', or 'rack', or null when the table has no rule
 * (device-dependent: core row if IGP, else count).
 */
export function builtinPlacement(role: string): string | null {
  const off = resolvePlacement(role, false, null).to
  return off === resolvePlacement(role, true, null).to ? off : null
}

/**
 * Human-readable label for a placement value.
 * - Row id -> current label from rows
 * - 'rack' -> 'rack tile'
 * - 'count' -> 'device count'
 * - null -> 'device count · core if IGP' (no table rule: it depends on the device)
 */
export function placementLabel(p: string | null, rows: readonly LogicalRow[]): string {
  if (p === null) return 'device count · core if IGP'
  if (p === 'rack') return 'rack tile'
  if (p === 'count') return 'device count'
  const row = rows.find(r => r.id === p)
  return row?.label ?? p
}

/**
 * Whether an edit session should be re-seeded from the saved document: only
 * while it is clean and idle, and only when the saved document is no longer its
 * seed. A colleague's save or reset then shows up in the editor instead of
 * being undone by this session's next save. `saved` undefined = not known yet.
 */
export function shouldReseed(
  active: boolean,
  dirty: boolean,
  busy: boolean,
  seed: LogicalRulesInput,
  saved: LogicalRules | null | undefined,
): boolean {
  if (!active || dirty || busy || saved === undefined) return false
  return !sameRules(seed, saved ?? defaultRules())
}

/**
 * THE rules value for graph AND layout.
 * - Not editing: return saved (null = nothing saved = built-in grid)
 * - Editing with something saved: return working
 * - Editing with nothing saved but dirty: return working
 * - Editing with nothing saved and a working copy that is not the default
 *   document (the saved one vanished under a clean session): return working,
 *   so the diagram and the rules panel never disagree
 * - Editing with nothing saved and the default working copy: return null (built-in grid)
 */
export function effectiveRules(
  editing: boolean,
  working: LogicalRulesInput,
  saved: LogicalRules | null,
  dirty: boolean
): LogicalRulesInput | null {
  if (!editing) return saved
  if (saved !== null || dirty || !sameRules(working, defaultRules())) return working
  return null
}

// ─────────────────────────────────────────────────────────────────────────────
// Group 2: role listing and drag helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Role a rule can be written for: local devices with a non-empty role.
 * Peers (tier === 'remote'), ext:/site: nodes and devices without a role -> null.
 */
export function editableRole(node: LogicalNode): string | null {
  if (node.tier === 'remote') return null
  return node.device?.roleName || null
}

/**
 * Devices per role at this site.
 * Counts racks plus local graph nodes; each device counted once.
 * A null graph counts racks only.
 */
export function siteRoleCounts(racks: RackInput[], graph: LogicalGraph | null): Map<string, number> {
  const seen = new Set<string>()
  const counts = new Map<string, number>()

  const add = (id: string, role: string | null) => {
    if (!role || seen.has(id)) return
    seen.add(id)
    counts.set(role, (counts.get(role) ?? 0) + 1)
  }

  for (const rack of racks) {
    for (const d of rack.devices) {
      add(d.id, d.roleName)
    }
  }

  if (graph) {
    for (const node of graph.nodes) {
      if (node.device) {
        add(node.device.id, editableRole(node))
      }
    }
  }

  return counts
}

export interface RoleRow {
  role: string
  count: number
  /** The saved placement, or '' for "default" (no override). */
  value: string
  /** Human-readable label for the built-in placement. */
  builtinLabel: string
}

/**
 * Roles at this site, sorted by role name; roles only in saved rules listed last with count 0.
 */
export function roleRows(
  counts: ReadonlyMap<string, number>,
  rules: LogicalRulesInput
): RoleRow[] {
  const allRoles = new Set([...counts.keys(), ...Object.keys(rules.roles)])

  return [...allRoles]
    .map(role => ({
      role,
      count: counts.get(role) ?? 0,
      // guards against prototype keys like 'constructor'
      value: Object.hasOwn(rules.roles, role) ? rules.roles[role]! : '',
      builtinLabel: placementLabel(builtinPlacement(role), rules.rows),
    }))
    .sort((a, b) => {
      // Roles not at this site (count 0) go last
      const aAbsent = a.count === 0 ? 1 : 0
      const bAbsent = b.count === 0 ? 1 : 0
      if (aAbsent !== bAbsent) return aAbsent - bAbsent
      return naturalCompare(a.role, b.role)
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// Drag helpers
// ─────────────────────────────────────────────────────────────────────────────

export interface GlyphDrag {
  nodeId: string
  role: string
  pointerId: number
  startX: number
  startY: number
  moved: boolean
  x: number
  y: number
  lane: string | null
}

/** Start a drag gesture. */
export function startDrag(
  nodeId: string,
  role: string,
  pointerId: number,
  clientX: number,
  clientY: number
): GlyphDrag {
  return {
    nodeId,
    role,
    pointerId,
    startX: clientX,
    startY: clientY,
    moved: false,
    x: 0,
    y: 0,
    lane: null,
  }
}

/**
 * Update a drag gesture.
 * Returns the SAME object while the pointer is under DRAG_THRESHOLD from the start.
 */
export function moveDrag(
  d: GlyphDrag,
  clientX: number,
  clientY: number,
  at: { x: number; y: number },
  lane: string | null
): GlyphDrag {
  const dist = Math.hypot(clientX - d.startX, clientY - d.startY)
  if (!d.moved && dist < DRAG_THRESHOLD) return d
  return { ...d, moved: true, x: at.x, y: at.y, lane }
}

/**
 * What a release commits: the lane id, or null for a click, no lane, or the lane the glyph already sits in.
 * @param sourceLane The lane the glyph was dragged from
 */
export function dropPlacement(d: GlyphDrag, sourceLane: string | null): string | null {
  if (!d.moved) return null
  if (d.lane === null) return null
  if (d.lane === sourceLane) return null
  return d.lane
}
