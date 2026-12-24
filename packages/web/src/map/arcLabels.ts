/**
 * Pure label-placement helpers for map arc Gbps labels.
 * No leaflet/DOM imports — vitest env is node.
 */

/**
 * Width of the rate pill's text: measured ~6.9 px per char in Chrome (11 px system-ui, 600-weight value).
 * Badge: 6px padding + 2px border + 2px margin each side, plus the value/unit gap and 1 px of sub-pixel slack.
 */
const CHAR_WIDTH = 7
const PADDING_X = 6
const BORDER = 2
const UNIT_GAP = 2 // margin-left on the unit span
const MARGIN = 2 // minimal breathing room
const LABEL_HEIGHT = 18 + BORDER * 2 + MARGIN * 2 // pill + border + margin

/** Screen radius kept clear around each site marker (visible dot 7 px + 2 px stroke + 1 px margin). */
export const MARKER_RADIUS = 10

export interface LabelBox {
  key: string
  x: number // top-left x (center-anchored: computed from input cx)
  y: number // top-left y (center-anchored: computed from input cy)
  w: number
  h: number
  priority: number
}

/** A label that may sit at any of several candidate boxes, tried in order. */
export interface SlidingLabel {
  key: string
  priority: number
  candidates: LabelBox[] // same key/priority on every candidate; x/y = top-left
  /** Optional lazy candidate count & evaluator so dense KMZ routes only project tested vertices. */
  candidateCount?: number
  getCandidate?: (index: number) => LabelBox
}

/** Memory of previously placed label candidate indices across polls (cleared on zoom/pan). */
export interface PlacementMemory {
  prevSlots: ReadonlyMap<string, number>
}

/** Minimum priority floor (1 Mbps) used for sticky ordering so sub-Mbps control-plane jitter cannot flip label slots. */
const LOW_BPS_PRIORITY_FLOOR = 1_000_000
/** Priority hysteresis multiplier given to previously placed labels so rivals must meaningfully overtake to evict them. */
const STICKY_PRIORITY_MULTIPLIER = 1.5

/**
 * Pad integer rate labels ("10 Mbps" → "10.0 Mbps") for collision-box width computation ONLY,
 * so formatBps ".0"-stripping boundary flips ("10 Mbps" ↔ "10.1 Mbps") never change box width and evict neighbors.
 */
export function stableRateBoxText(text: string): string {
  return /^\d+\s+[A-Za-z]+$/.test(text) ? text.replace(/^(\d+)(\s+)/, '$1.0$2') : text
}

/**
 * Create a bounding box for a label centred at (cx, cy).
 * Returns top-left coords so the box centre is at the input point.
 * Includes border + margin so de-overlap keeps labels visually separated.
 */
export function labelBox(key: string, text: string, cx: number, cy: number, priority = 0): LabelBox {
  const w = text.length * CHAR_WIDTH + (PADDING_X + BORDER + MARGIN) * 2 + UNIT_GAP + 1
  const h = LABEL_HEIGHT
  return { key, x: cx - w / 2, y: cy - h / 2, w, h, priority }
}

/** sRGB relative luminance per WCAG 2.1. */
function luminance(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16) / 255
  const g = parseInt(hex.slice(3, 5), 16) / 255
  const b = parseInt(hex.slice(5, 7), 16) / 255
  const lr = r <= 0.03928 ? r / 12.92 : ((r + 0.055) / 1.055) ** 2.4
  const lg = g <= 0.03928 ? g / 12.92 : ((g + 0.055) / 1.055) ** 2.4
  const lb = b <= 0.03928 ? b / 12.92 : ((b + 0.055) / 1.055) ** 2.4
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
}

/** WCAG contrast ratio between two #rrggbb colors. */
export function wcagContrast(bg: string, fg: string): number {
  const l1 = luminance(bg)
  const l2 = luminance(fg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

const TEXT_DARK = '#000000' // pure black for max contrast on bright mid-tones
const TEXT_LIGHT = '#ffffff'

/**
 * Pick text color that meets WCAG AA (>= 4.5:1) against the background.
 * Returns whichever of white or black yields the higher contrast.
 */
export function contrastText(hex: string): '#000000' | '#ffffff' {
  const darkRatio = wcagContrast(hex, TEXT_DARK)
  const lightRatio = wcagContrast(hex, TEXT_LIGHT)
  return lightRatio >= darkRatio ? TEXT_LIGHT : TEXT_DARK
}

/** Do two axis-aligned boxes overlap? */
function overlaps(a: LabelBox, b: LabelBox): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

export interface MarkerCircle {
  x: number
  y: number
  r: number
}

/** Does a box overlap a circular marker? (box-vs-circle AABB check) */
function hitsMarker(box: LabelBox, m: MarkerCircle): boolean {
  // Closest point on box to circle center
  const cx = Math.max(box.x, Math.min(m.x, box.x + box.w))
  const cy = Math.max(box.y, Math.min(m.y, box.y + box.h))
  const dx = m.x - cx
  const dy = m.y - cy
  return dx * dx + dy * dy < m.r * m.r
}

/**
 * Greedy placement, busiest first (stable for ties): each label takes its FIRST candidate that overlaps no site
 * marker, no blocked box, and no already-placed label; labels with no free candidate are dropped.
 * When `memory` is supplied from the previous poll (same viewport), previously placed labels receive a sticky
 * priority floor + multiplier and try their prior candidate index first so minor bps jitter never evicts or hops labels.
 * Returns key -> index of the chosen candidate.
 */
export function placeSlidingLabels(
  labels: SlidingLabel[],
  markers: MarkerCircle[] = [],
  blocked: LabelBox[] = [],
  memory?: PlacementMemory,
): Map<string, number> {
  const prevSlots = memory?.prevSlots
  const hasMemory = Boolean(prevSlots && prevSlots.size > 0)

  const effectivePriority = (l: SlidingLabel): number => {
    if (!hasMemory || !prevSlots) return l.priority
    const base = Math.max(l.priority, LOW_BPS_PRIORITY_FLOOR)
    return prevSlots.has(l.key) ? base * STICKY_PRIORITY_MULTIPLIER : base
  }

  const sorted = labels
    .map((l, i) => ({ ...l, idx: i, effPriority: effectivePriority(l) }))
    .sort((a, b) => b.effPriority - a.effPriority || a.idx - b.idx)
  const kept: LabelBox[] = [...blocked]
  const result = new Map<string, number>()

  for (const label of sorted) {
    const count = label.candidateCount ?? label.candidates.length
    const getBox = label.getCandidate ?? ((i: number) => label.candidates[i]!)
    const prevIdx = prevSlots?.get(label.key)
    const tryIndex = (i: number): boolean => {
      const box = getBox(i)
      if (markers.some((m) => hitsMarker(box, m))) return false
      if (kept.some((k) => overlaps(box, k))) return false
      kept.push(box)
      result.set(label.key, i)
      return true
    }
    if (prevIdx !== undefined && prevIdx >= 0 && prevIdx < count && tryIndex(prevIdx)) {
      continue
    }
    for (let i = 0; i < count; i++) {
      if (i === prevIdx) continue
      if (tryIndex(i)) break
    }
  }

  return result
}

/** Circle definition for arrow clearance checks. */
export interface KeyedCircle {
  key: string
  x: number
  y: number
  r: number
}

/**
 * Return keys of circles that overlap no box.
 * Reuses the box-vs-circle collision test from hitsMarker.
 */
export function circlesClearOfBoxes(circles: KeyedCircle[], boxes: LabelBox[]): Set<string> {
  const clear = new Set<string>()
  for (const c of circles) {
    const overlaps = boxes.some((b) => hitsMarker(b, c))
    if (!overlaps) clear.add(c.key)
  }
  return clear
}

/**
 * A label beside a line's end, pushed `gap` px away from the line so it never covers the link:
 * the offset from the end point, plus the CSS translate that keeps the label box on that side.
 */
export function outwardLabel(
  end: { x: number; y: number },
  inner: { x: number; y: number },
  gap = 14,
): { dx: number; dy: number; tx: string; ty: string } {
  const len = Math.hypot(end.x - inner.x, end.y - inner.y)
  // no direction on screen (both points on one dot): put it above
  const [ux, uy] = len ? [(end.x - inner.x) / len, (end.y - inner.y) / len] : [0, -1]
  const align = (u: number) => (u > 0.38 ? '0%' : u < -0.38 ? '-100%' : '-50%')
  return { dx: ux * gap, dy: uy * gap, tx: align(ux), ty: align(uy) }
}
