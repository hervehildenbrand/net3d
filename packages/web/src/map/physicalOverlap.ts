/**
 * Physical-map overlap helpers: fan parallel unrouted arcs, find every link under a click or hover,
 * and rank stacked links by severity. No leaflet/DOM imports — vitest env is node.
 */
import {
  formatBps,
  formatCommitRate,
  formatReliabilityPct,
  splitAtAntimeridian,
  wrapLng,
  type CircuitLive,
  type LineDownInfo,
} from '@net3d/shared'
import { dirLive, formatPct, type DirGroup } from '../lib/liveColors'
import { reliabilityColor, type ArcLineReliabilityMatch } from '../lib/reliabilityView'
import { theme } from '../theme'
import { splitArc } from './arcHalves'
import type { ArcLine, LatLng } from './arcLines'
import {
  computeLogicalSagitta,
  corridorKey,
  projectMercatorPx,
  unprojectMercatorRawPx,
  unwrapPtX,
  worldSizePx,
  type ScreenPt,
} from './logicalCurves'

/** Screen radius around the pointer within which a link counts as "under" it (hit strips are 14 px wide). */
export const DEFAULT_OVERLAP_HIT_RADIUS_PX = 9

export interface OverlapHit {
  line: ArcLine
  distPx: number
}

interface Piece {
  line: ArcLine
  pts: LatLng[]
  minLat: number
  maxLat: number
  minLng: number
  maxLng: number
}

/** Per-piece lat/lng boxes; vertices are projected lazily, once per zoom, only for pieces near a query. */
export interface LineSpatialIndex {
  lines: readonly ArcLine[]
  pieces: Piece[]
  cache: { zoom: number; px: WeakMap<LatLng[], ScreenPt[]> }
}

export interface OverlapTelemetryContext {
  live?: Map<string, CircuitLive>
  liveHidden?: boolean
  downMap?: ReadonlyMap<string, LineDownInfo>
  errorRates?: ReadonlyMap<string, number>
  bfdAlerts?: ReadonlyMap<string, 'down' | 'flapped'>
  critOpticAlerts?: ReadonlyMap<string, string>
  reliabilityShown?: boolean
  reliabilityMap?: ReadonlyMap<string, ArcLineReliabilityMatch>
  metric?: boolean
}

export interface OverlapRowSummary {
  key: string
  line: ArcLine
  dotColor: string
  routeLabel: string
  cidLabel: string | null
  statusBadge: { label: string; tone: 'down' | 'error' | 'warn' | 'rel' } | null
  trafficLabel: string | null
  metaLabel: string | null
}

/**
 * Fan parallel unrouted arcs of one site corridor apart (Physical mode). Routed KMZ lines and
 * corridors with a single unrouted arc come back as the same objects. The arc keeps its
 * great-circle shape; each slot adds a symmetric bow (0 at both sites) in screen space.
 */
export function fanUnroutedPhysicalLines(lines: readonly ArcLine[], zoom: number): ArcLine[] {
  const corridors = new Map<string, ArcLine[]>()
  for (const l of lines) {
    if (l.routed) continue
    const ck = corridorKey(l.siteA, l.siteZ)
    const group = corridors.get(ck)
    if (group) group.push(l)
    else corridors.set(ck, [l])
  }
  const slotByKey = new Map<string, { slot: number; count: number }>()
  for (const group of corridors.values()) {
    if (group.length < 2) continue
    const sorted = [...group].sort((a, b) => a.key.localeCompare(b.key))
    sorted.forEach((l, i) => slotByKey.set(l.key, { slot: i - (sorted.length - 1) / 2, count: sorted.length }))
  }
  // same array when nothing fans, so a zoom change doesn't rebuild every consumer's memos
  if (slotByKey.size === 0) return lines as ArcLine[]

  const worldPx = worldSizePx(zoom)
  return lines.map((l) => {
    const s = slotByKey.get(l.key)
    if (!s || l.positions.length < 2) return l
    // unwrap each vertex against the previous one so a dateline crossing stays continuous
    const pts: ScreenPt[] = []
    for (const p of l.positions) {
      const q = projectMercatorPx(p, zoom)
      pts.push(pts.length ? unwrapPtX(q, pts.at(-1)!.x, worldPx) : q)
    }
    // canonical orientation: both directions of a corridor share one normal, so their slots fan apart
    const [ca, cb] = l.siteA <= l.siteZ ? [pts[0]!, pts.at(-1)!] : [pts.at(-1)!, pts[0]!]
    const chordPx = Math.hypot(cb.x - ca.x, cb.y - ca.y)
    const sagitta = computeLogicalSagitta({ ...s, chordPx, a: ca, b: cb, obstacles: [], expandedEndpoints: false })
    if (!sagitta) return l
    const nx = -(cb.y - ca.y) / chordPx
    const ny = (cb.x - ca.x) / chordPx
    const n = pts.length - 1
    const raw = pts.map((p, i) => {
      const bow = 4 * (i / n) * (1 - i / n) * sagitta
      return unprojectMercatorRawPx({ x: p.x + nx * bow, y: p.y + ny * bow }, zoom)
    })
    const rawHalves = splitArc(raw)
    const positions = raw.map(([lat, lng]): LatLng => [lat, wrapLng(lng)])
    return {
      ...l,
      positions,
      halves: splitArc(positions),
      paths: {
        whole: splitAtAntimeridian(raw),
        a: splitAtAntimeridian(rawHalves.a),
        z: splitAtAntimeridian(rawHalves.z),
      },
    }
  })
}

export function createLineSpatialIndex(lines: readonly ArcLine[]): LineSpatialIndex {
  const pieces: Piece[] = []
  for (const line of lines) {
    for (const pts of line.paths.whole) {
      if (!pts.length) continue
      let minLat = Infinity
      let maxLat = -Infinity
      let minLng = Infinity
      let maxLng = -Infinity
      for (const [lat, lng] of pts) {
        minLat = Math.min(minLat, lat)
        maxLat = Math.max(maxLat, lat)
        minLng = Math.min(minLng, lng)
        maxLng = Math.max(maxLng, lng)
      }
      pieces.push({ line, pts, minLat, maxLat, minLng, maxLng })
    }
  }
  return { lines, pieces, cache: { zoom: Number.NaN, px: new WeakMap() } }
}

function projectedPiece(index: LineSpatialIndex, pts: LatLng[], zoom: number): ScreenPt[] {
  if (index.cache.zoom !== zoom) index.cache = { zoom, px: new WeakMap() }
  let out = index.cache.px.get(pts)
  if (!out) {
    out = pts.map((p) => projectMercatorPx(p, zoom))
    index.cache.px.set(pts, out)
  }
  return out
}

/** Distance from `q` to segment `a → b`; a zero-length segment is a point. */
function segDist(q: ScreenPt, a: ScreenPt, b: ScreenPt): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  const t = lenSq < 1e-12 ? 0 : Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / lenSq))
  return Math.hypot(q.x - (a.x + t * dx), q.y - (a.y + t * dy))
}

/** Screen distance from `q` to a piece, Infinity when its padded box is out of reach (tries ±1 world for the seam). */
function pieceDist(index: LineSpatialIndex, piece: Piece, q: ScreenPt, zoom: number, worldPx: number, radiusPx: number): number {
  const top = projectMercatorPx([piece.maxLat, 0], zoom).y - radiusPx
  const bottom = projectMercatorPx([piece.minLat, 0], zoom).y + radiusPx
  if (q.y < top || q.y > bottom) return Infinity
  const left = ((piece.minLng + 180) / 360) * worldPx - radiusPx
  const right = ((piece.maxLng + 180) / 360) * worldPx + radiusPx
  let best = Infinity
  for (const x of [q.x - worldPx, q.x, q.x + worldPx]) {
    if (x < left || x > right) continue
    const pts = projectedPiece(index, piece.pts, zoom)
    const qq = { x, y: q.y }
    for (let i = 0; i < pts.length; i++) best = Math.min(best, segDist(qq, pts[i]!, pts[Math.min(i + 1, pts.length - 1)]!))
  }
  return best
}

/**
 * Every line within `radiusPx` of `latlng` at `zoom`, nearest first. `primaryKey` (the clicked strip)
 * is always kept, even when Leaflet's simplified stroke drew it slightly off its raw vertices.
 */
export function findOverlappingLines(
  index: LineSpatialIndex,
  latlng: LatLng,
  zoom: number,
  opts: { radiusPx?: number; primaryKey?: string | null } = {},
): OverlapHit[] {
  const radiusPx = opts.radiusPx ?? DEFAULT_OVERLAP_HIT_RADIUS_PX
  const worldPx = worldSizePx(zoom)
  const q = projectMercatorPx(latlng, zoom)
  const best = new Map<ArcLine, number>()
  for (const piece of index.pieces) {
    const d = pieceDist(index, piece, q, zoom, worldPx, radiusPx)
    if (d <= radiusPx && d < (best.get(piece.line) ?? Infinity)) best.set(piece.line, d)
  }
  const hits = [...best]
    .map(([line, distPx]) => ({ line, distPx }))
    .sort((a, b) => a.distPx - b.distPx || a.line.key.localeCompare(b.line.key))
  const primary = opts.primaryKey ? index.lines.find((l) => l.key === opts.primaryKey) : undefined
  if (primary && !best.has(primary)) {
    let distPx = Infinity
    for (const piece of index.pieces) {
      if (piece.line === primary) distPx = Math.min(distPx, pieceDist(index, piece, q, zoom, worldPx, Infinity))
    }
    hits.push({ line: primary, distPx })
  }
  return hits
}

interface PeakLive {
  a: DirGroup | null
  z: DirGroup | null
  pct: number | null
  bps: number | null
  color: string
}

/** Busiest direction of a line's fresh live telemetry, null without any rate. */
function peakLive(line: ArcLine, ctx: OverlapTelemetryContext): PeakLive | null {
  if (!ctx.live?.size) return null
  const a = dirLive(line.cids, ctx.live, line.siteA)
  const z = dirLive(line.cids, ctx.live, line.siteZ)
  const pcts = [a?.pct, z?.pct].filter((v): v is number => v != null)
  const bpss = [a?.bps, z?.bps].filter((v): v is number => v != null)
  if (!pcts.length && !bpss.length) return null
  const busier = (a?.pct ?? -1) >= (z?.pct ?? -1) ? a : z
  return {
    a,
    z,
    pct: pcts.length ? Math.max(...pcts) : null,
    bps: bpss.length ? Math.max(...bpss) : null,
    color: busier?.color ?? theme.map.circuit,
  }
}

/** 0 down · 1 error/BFD-down/critical optic (critical reliability in that lens) · 2 flap/asymmetric/dashed · 3 live · 4 static. */
function severityTier(line: ArcLine, ctx: OverlapTelemetryContext): number {
  const k = line.key
  if (ctx.downMap?.get(k)?.down) return 0
  const bfd = ctx.reliabilityShown ? undefined : ctx.bfdAlerts?.get(k)
  if (ctx.reliabilityShown) {
    if (ctx.reliabilityMap?.get(k)?.rollup.grade === 'critical') return 1
  } else if ((ctx.errorRates?.get(k) ?? 0) > 0 || bfd === 'down' || ctx.critOpticAlerts?.has(k)) {
    return 1
  }
  if (bfd === 'flapped' || line.isisAsymmetric || line.lldpUnconfirmed || line.dashed) return 2
  return peakLive(line, ctx) ? 3 : 4
}

/** Most severe first; live links by peak utilisation; then nearest (1 px buckets) and key. */
export function rankOverlapHits(hits: readonly OverlapHit[], ctx: OverlapTelemetryContext): OverlapHit[] {
  return hits
    .map((h) => ({ h, tier: severityTier(h.line, ctx), peak: peakLive(h.line, ctx) }))
    .sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier
      if (a.tier === 3) {
        const byPct = (b.peak?.pct ?? -1) - (a.peak?.pct ?? -1)
        if (byPct) return byPct
        const byBps = (b.peak?.bps ?? -1) - (a.peak?.bps ?? -1)
        if (byBps) return byBps
      }
      return Math.floor(a.h.distPx) - Math.floor(b.h.distPx) || a.h.line.key.localeCompare(b.h.line.key)
    })
    .map((x) => x.h)
}

/** One picker / switcher row: status dot, route, CID, badge, rates and metric or commit rate. */
export function buildOverlapRowSummary(line: ArcLine, ctx: OverlapTelemetryContext): OverlapRowSummary {
  const k = line.key
  const tier = severityTier(line, ctx)
  const peak = ctx.liveHidden ? null : peakLive(line, ctx)
  const rel = ctx.reliabilityShown ? ctx.reliabilityMap?.get(k) : undefined
  const bfd = ctx.bfdAlerts?.get(k)
  const optic = ctx.critOpticAlerts?.get(k)
  const statusBadge: OverlapRowSummary['statusBadge'] =
    tier === 0
      ? { label: 'DOWN', tone: 'down' }
      : ctx.reliabilityShown
        ? rel
          ? { label: formatReliabilityPct(rel.rollup.availabilityPct), tone: 'rel' }
          : null
        : (ctx.errorRates?.get(k) ?? 0) > 0
          ? { label: 'ERR', tone: 'error' }
          : bfd === 'down'
            ? { label: 'BFD DOWN', tone: 'error' }
            : optic
              ? { label: optic, tone: 'error' }
              : bfd === 'flapped'
                ? { label: 'BFD FLAP', tone: 'warn' }
                : null
  const dotColor =
    tier === 0
      ? theme.alert.down
      : rel
        ? reliabilityColor(rel.rollup.grade)
        : tier === 1
          ? theme.alert.error
          : line.stale
            ? theme.heatmap.noData
            : (peak?.color ?? theme.map.circuit)
  const trafficLabel = peak
    ? [
        peak.a?.bps != null ? `→ ${formatBps(peak.a.bps)}` : null,
        peak.z?.bps != null ? `← ${formatBps(peak.z.bps)}` : null,
        peak.pct != null ? `${formatPct(peak.pct)}%` : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : null
  const m = ctx.metric ? line.metric : null
  const metaLabel = m
    ? `metric ${m.a === m.z ? (m.a ?? '?') : `${m.a ?? '?'}/${m.z ?? '?'}`}`
    : line.circuits.length
      ? formatCommitRate(line.circuits.reduce((max, c) => Math.max(max, c.commitRate ?? 0), 0) || null)
      : null
  return {
    key: k,
    line,
    dotColor,
    routeLabel: line.title.split(' — ')[0]!,
    cidLabel: line.cids.length === 0 ? null : line.cids.length === 1 ? line.cids[0]! : `${line.cids[0]} +${line.cids.length - 1}`,
    statusBadge,
    trafficLabel,
    metaLabel,
  }
}

/**
 * Rows whose route label, any circuit id, any carrier or metric/rate label contains `query`
 * (case-insensitive, trimmed). A blank query returns `rows` itself.
 */
export function filterOverlapRows(rows: readonly OverlapRowSummary[], query: string): readonly OverlapRowSummary[] {
  const q = query.trim().toLowerCase()
  if (!q) return rows
  return rows.filter((r) =>
    [r.routeLabel, r.metaLabel, ...r.line.cids, ...r.line.circuits.map((c) => c.provider)].some((s) => s?.toLowerCase().includes(q)),
  )
}

/** Popover top-left beside `anchorPt`, flipped to the other side near an edge and kept inside the container. */
export function computePickerPosition(
  anchorPt: ScreenPt,
  containerSize: ScreenPt,
  pickerSize: { w: number; h: number },
  margin = 8,
): { left: number; top: number } {
  const GAP = 12
  let left = anchorPt.x + GAP
  let top = anchorPt.y + GAP
  if (left + pickerSize.w > containerSize.x - margin) left = anchorPt.x - GAP - pickerSize.w
  if (top + pickerSize.h > containerSize.y - margin) top = anchorPt.y - GAP - pickerSize.h
  const clamp = (v: number, max: number) => Math.max(margin, Math.min(v, max))
  return {
    left: clamp(left, containerSize.x - pickerSize.w - margin),
    top: clamp(top, containerSize.y - pickerSize.h - margin),
  }
}
