/**
 * Rate beads for trunks and for the focused switch's spine links in the site diagram.
 */
import { formatBps, formatErrorRateCompact, type DirLive, type LinkDirs } from '@net3d/shared'
import { PILL_STRIP_H, type SiteDiagramLayout, type Pt } from '../lib/siteDiagramLayout'
import { liveColor } from '../lib/liveTelemetry'
import { labelBox, placeSlidingLabels, type LabelBox } from '../map/arcLabels'
import { halfCandidates } from '../map/arcHalves'
import { theme } from '../theme'

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

export const BEAD_ROW = 20 // px between the rows of one bead (18-px fill + 2-px shared white border)
export const BEAD_STEP = 13 // px between a trunk bead's candidates along its chord
export const BEAD_STICKY = 0.5 // ponytail: fixed 41 % margin; make it a per-site setting only if polls jitter more than that (log2 units: a placed bead keeps its place until a rival is 2^0.5 = 1.41x busier)
export const PILL_INSET = 2 // px: a bead's 2-px margin may touch a pill, its paint may not

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface BeadRow {
  text: string
  color: string
  alert?: 'down' | 'error'
}

export interface PlacedBead {
  key: string // edgeId: a trunk, an arc or a focused riser edge
  x: number // block centre in DIAGRAM units (a pan needs no recompute)
  y: number
  w: number // px: fill width of every row = widest row's labelBox(...).w - 8
  rows: BeadRow[] // one combined pill
  slot: number // id of the candidate kept (0 = preferred); fed back through `prev`
  alert?: 'down' | 'error'
}

// ─────────────────────────────────────────────────────────────────────────────
// Arrow rule
// ─────────────────────────────────────────────────────────────────────────────

/** The way traffic leaving `from` moves on screen. */
export const flowArrow = (from: Pt, to: Pt): '↑' | '↓' | '→' | '←' =>
  Math.abs(to.y - from.y) >= 1 ? (to.y < from.y ? '↑' : '↓') : to.x >= from.x ? '→' : '←'

// ─────────────────────────────────────────────────────────────────────────────
// Text, colour, box helpers
// ─────────────────────────────────────────────────────────────────────────────

interface Flow {
  arrow: string
  d: DirLive
}

const rate = (f: Flow) => f.arrow + (f.d.bps === null ? '–' : formatBps(f.d.bps)) // no space after the arrow
const dead = (a: DirLive, b: DirLive) => a.bps === null && b.bps === null
const maxPct = (a: DirLive, b: DirLive) => (a.pct === null ? b.pct : b.pct === null ? a.pct : Math.max(a.pct, b.pct))

const combined = (a: Flow, b: Flow): BeadRow => {
  // the up/right direction is always written first
  const [p, q] = a.arrow === '↑' || a.arrow === '→' ? [a, b] : [b, a]
  return { text: `${rate(p)} ${rate(q)}`, color: liveColor({ bps: null, pct: maxPct(a.d, b.d), stale: dead(a.d, b.d) }) }
}

const blockBox = (key: string, rows: BeadRow[], cx: number, cy: number, priority = 0): LabelBox => {
  const one = rows.map((r) => labelBox(key, r.text, cx, cy, priority))
  const w = Math.max(...one.map((b) => b.w))
  const h = one[0]!.h + (rows.length - 1) * BEAD_ROW // 26 px for one row
  return { key, x: cx - w / 2, y: cy - h / 2, w, h, priority }
}

// ─────────────────────────────────────────────────────────────────────────────
// placeDiagramBeads
// ─────────────────────────────────────────────────────────────────────────────

export function placeDiagramBeads(
  layout: SiteDiagramLayout,
  edgeDirs: ReadonlyMap<string, LinkDirs>,
  k: number,
  prev: readonly PlacedBead[] = [],
  focusEdges: ReadonlySet<string> = new Set(), // the focused node's 'riser' edges, labelled like trunks
  alertEdges: ReadonlySet<string> = new Set(), // DOWN or actively erroring 'riser' edges surfaced automatically
  // diagram-unit boxes no bead may cover (fabric pod headers); with `pod`, a trunk's bead also keeps out of other pods' header columns
  reserved: readonly { x: number; y: number; w: number; h: number; pod?: string }[] = [],
): PlacedBead[] {
  const was = new Map(prev.map((b) => [b.key, b.slot]))
  const items: {
    key: string
    rows: BeadRow[]
    bps: number
    alert?: 'down' | 'error'
    slots: number[]
    at: (slot: number) => Pt
    /** Trunks into a fabric pod: the other pods' header columns (k px), where its rate would read as theirs. */
    foreign?: { x: number; w: number }[]
  }[] = []

  // Edges: trunks, focused 'riser' edges, and surfaced DOWN/erroring 'riser' edges
  for (const e of layout.edges) {
    if (e.kind !== 'trunk' && !(e.kind === 'riser' && (focusEdges.has(e.id) || alertEdges.has(e.id)))) continue
    const dirs = edgeDirs.get(e.id)
    if (!dirs || dirs.stale) continue
    const isDown = Boolean(dirs.down)
    const errRate = (dirs.errorRate ?? 0) > 0 ? dirs.errorRate! : 0
    const hasError = errRate > 0
    const noRate = dead(dirs.ab, dirs.ba)
    if (noRate && !isDown && !hasError) continue
    const { from, to } = e.ends
    const bps = Math.max(dirs.ab.bps ?? 0, dirs.ba.bps ?? 0)
    const rows: BeadRow[] = []
    // Show traffic row unless the link is DOWN with 0/null traffic (avoid redundant ↑0 bps ↓0 bps above ⚠ DOWN)
    if (!noRate && !(isDown && bps === 0)) {
      rows.push(combined({ arrow: flowArrow(from, to), d: dirs.ab }, { arrow: flowArrow(to, from), d: dirs.ba }))
    }
    if (isDown) {
      rows.push({
        text: '⚠ DOWN',
        color: theme.alert.downDark,
        alert: 'down',
      })
    }
    if (hasError) {
      rows.push({
        text: `⚠ ${formatErrorRateCompact(errRate)}`,
        color: theme.alert.errorDark,
        alert: 'error',
      })
    }
    const alert: 'down' | 'error' | undefined = isDown ? 'down' : hasError ? 'error' : undefined
    const dx = to.x - from.x
    const dy = to.y - from.y
    const mx = (k * (from.x + to.x)) / 2

    if (Math.abs(dy) < 1) {
      // Arc: horizontal chord
      const apexY = from.y - Math.min(Math.abs(dx) / 4, 36) / 2
      items.push({
        key: e.id,
        rows,
        bps,
        ...(alert ? { alert } : {}),
        slots: [0],
        at: () => ({ x: Math.round(mx), y: Math.round(k * apexY) - 13 }),
      })
    } else {
      // Trunk: diagonal chord
      const len = k * Math.hypot(dx, dy)
      const my = (k * (from.y + to.y)) / 2
      const n = Math.max(0, Math.floor((len / 2 - 1) / BEAD_STEP))
      const lowX = from.y < to.y ? to.x : from.x
      const own = new Set(reserved.filter((r) => r.pod !== undefined && lowX >= r.x && lowX <= r.x + r.w).map((r) => r.pod))
      // Only plain WAN-trunk rate beads stay out of other pods' columns; alert and riser beads are never moved or dropped
      const foreign = e.kind === 'trunk' && !alert && own.size ? reserved.filter((r) => r.pod !== undefined && !own.has(r.pod)).map((r) => ({ x: k * r.x, w: k * r.w })) : []
      items.push({
        key: e.id,
        rows,
        bps,
        ...(alert ? { alert } : {}),
        slots: halfCandidates(-1, 2 * n + 1, 2 * n + 1).map((i) => i - n),
        at: (s) => ({
          x: Math.round(mx + (s * BEAD_STEP * k * dx) / len),
          y: Math.round(my + (s * BEAD_STEP * k * dy) / len),
        }),
        ...(foreign.length ? { foreign } : {}),
      })
    }
  }

  const labels = items.map((it) => {
    const keep = was.get(it.key) // placed last time: bonus, and its old slot is tried first
    const slots = keep !== undefined && it.slots.includes(keep) ? [keep, ...it.slots.filter((s) => s !== keep)] : it.slots
    const alertBonus = it.alert === 'down' ? 200 : it.alert === 'error' ? 100 : 0
    const priority = Math.log2(Math.max(it.bps, 1)) + (keep !== undefined ? BEAD_STICKY : 0) + alertBonus
    const all = slots.map((s) => {
      const p = it.at(s)
      return { s, p, box: blockBox(it.key, it.rows, p.x, p.y, priority) }
    })
    const ok = all.filter(({ box }) => !it.foreign?.some((c) => box.x < c.x + c.w && box.x + box.w > c.x))
    const pts = ok.map((c) => c.p)
    return {
      key: it.key,
      priority,
      candidates: ok.map((c) => c.box),
      slots: ok.map((c) => c.s),
      pts,
      rows: it.rows,
      alert: it.alert,
    }
  })

  // Blocked boxes: non-rack glyphs inset by PILL_INSET, a pill with uplinks grown down over its strip
  const blocked: LabelBox[] = [...layout.glyphs.values()]
    .filter((g) => g.band !== 'rack')
    .map((g) => ({
      key: '',
      priority: 0,
      x: k * g.x + PILL_INSET,
      y: k * g.y + PILL_INSET,
      w: k * g.w - 2 * PILL_INSET,
      h: k * (g.h + (layout.uplinks.has(g.id) ? PILL_STRIP_H + 3 : 0)) - 2 * PILL_INSET,
    }))
  for (const r of reserved) blocked.push({ key: '', priority: 0, x: k * r.x, y: k * r.y, w: k * r.w, h: k * r.h })

  const chosen = placeSlidingLabels(labels, [], blocked)

  return labels.flatMap((l) => {
    const c = chosen.get(l.key)
    return c === undefined
      ? []
      : [
          {
            key: l.key,
            x: l.pts[c]!.x / k,
            y: l.pts[c]!.y / k,
            w: l.candidates[c]!.w - 8,
            rows: l.rows,
            slot: l.slots[c]!,
            ...(l.alert ? { alert: l.alert } : {}),
          },
        ]
  })
}
