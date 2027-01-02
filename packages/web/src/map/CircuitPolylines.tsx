import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pane, Polyline, Tooltip, useMap, useMapEvents } from './leafletReact'
import type { LeafletMouseEvent } from 'leaflet'
import {
  FLAPPING_THRESHOLD,
  circuitActiveErrorRate,
  circuitBfdStatus,
  circuitCritOpticAlert,
  formatBgpTimestamp,
  formatBps,
  formatCommitRate,
  formatErrorRateCompact,
  formatOpticPower,
  formatPpsCompact,
  formatReliabilityPct,
  isCircuitDown,
  lineDownInfo,
  type BackboneLinkReliability,
  type CircuitLive,
  type LineDownInfo,
  type ReliabilityBucketStatus,
  type ReliabilityWindow,
} from '@net3d/shared'
import type { Site } from '../hooks/useSites'
import { mapHitSizes } from '../lib/mobileLayout'
import { theme } from '../theme'
import { dirLive, formatPct, type DirGroup } from '../lib/liveColors'
import {
  matchArcLineReliability,
  reliabilityColor,
  reliabilityPillLabel,
  type ArcLineReliabilityMatch,
} from '../lib/reliabilityView'
import { labelBox, outwardLabel, placeSlidingLabels, stableRateBoxText, contrastText, circlesClearOfBoxes, MARKER_RADIUS, type LabelBox, type MarkerCircle, type SlidingLabel } from './arcLabels'
import { StableHtmlMarker } from './StableHtmlMarker'
import { halfCandidates, screenAngleDeg, showArrows, splitArc, spreadPoints } from './arcHalves'
import { endLabelLines, selectionStyle, toggleKey, type ArcLine, type LatLng, type LinkEnd } from './arcLines'
import { escapeHtml } from './bgpStubs'
import { HEALTH_DASH_ARRAY, sourceStrokes, sourceStyles } from './routeCoverage'
import { OverlapPathPicker } from './OverlapPathPicker'
import {
  buildOverlapRowSummary,
  createLineSpatialIndex,
  findOverlappingLines,
  rankOverlapHits,
  type OverlapTelemetryContext,
} from './physicalOverlap'

/** The Leaflet mouse event fields the hit strips use. */
type HitEvent = {
  type?: string
  latlng?: { lat: number; lng: number }
  containerPoint?: { x: number; y: number }
  target?: {
    closeTooltip?: () => void
    openTooltip?: (latlng?: unknown) => void
    isTooltipOpen?: () => boolean
    getTooltip?: () => unknown
  }
  originalEvent?: Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>
}

/** A strip's bound tooltip is closed. Leaflet's isTooltipOpen() throws when none is bound (later pieces of a date-line link). */
const tooltipClosed = (t: NonNullable<HitEvent['target']>) => (!t.getTooltip || Boolean(t.getTooltip())) && !t.isTooltipOpen?.()

/** The open list of overlapping links: where it opened, its links (ranked once), and whether a click pinned it. */
type PickerState = { anchor: LatLng; anchorPx: { x: number; y: number } | null; keys: string[]; pinned: boolean }

/** Rest on a stack this long before its list opens: a sweep across the map opens nothing. */
const LIST_OPEN_DELAY_MS = 120
/** Grace after the pointer left both the stack and the list, long enough to travel from one to the other. */
const LIST_CLOSE_DELAY_MS = 300
/** How far along its own stack the pointer may move before a hover-opened list lets go. */
const LIST_STAY_RADIUS_PX = 40

/** Hover state the pointer handlers and timers share; they must read it at once, before the next render. */
type HoverBox = {
  list: PickerState | null
  /** The only strip whose tooltip may show. */
  tipKey: string | null
  /** The strip under the pointer, with its last event. */
  last: { key: string; e?: HitEvent } | null
  openTimer: ReturnType<typeof setTimeout> | null
  closeTimer: ReturnType<typeof setTimeout> | null
  /** The list feature is on (Physical mode, not dimmed). */
  on: boolean
  /** The links drawn now, for a timer that outlived a refetch. */
  lines: readonly ArcLine[]
  /**
   * The operator just closed a list. When it disappears the browser reports the strip now under the still
   * pointer, which would open a fresh list at once: none opens until the pointer really moves.
   */
  hold: boolean
}

/** The pointer is still on the open list's own stack: one of its links, near where the list opened. */
function onListStack(list: PickerState, key: string, p: { x: number; y: number } | undefined): boolean {
  if (!list.keys.includes(key)) return false
  return !p || !list.anchorPx || Math.hypot(p.x - list.anchorPx.x, p.y - list.anchorPx.y) <= LIST_STAY_RADIUS_PX
}

/** The map is being dragged, or is animating a zoom or the glide after a flick: a strip under a still pointer is not at rest. */
function mapInMotion(map: { dragging?: unknown; getPane?: (name: string) => { className: string } | undefined }): boolean {
  return (
    Boolean((map.dragging as { moving?: () => boolean } | undefined)?.moving?.()) ||
    /leaflet-(zoom|pan)-anim/.test(map.getPane?.('mapPane')?.className ?? '')
  )
}

function stopTimers(box: HoverBox): void {
  if (box.openTimer) clearTimeout(box.openTimer)
  if (box.closeTimer) clearTimeout(box.closeTimer)
  box.openTimer = box.closeTimer = null
}

/** Both directions of a link, or null when none of its circuits has telemetry (draw it as today). */
function lineDirs(l: ArcLine, live: Map<string, CircuitLive>): { a: DirGroup; z: DirGroup } | null {
  const a = dirLive(l.cids, live, l.siteA)
  const z = dirLive(l.cids, live, l.siteZ)
  return a && z ? { a, z } : null
}

/** Combined active error rate (errors/sec) across all circuits on an arc, 0 when none. */
function lineErrorRate(l: ArcLine, live: Map<string, CircuitLive> | undefined): number {
  if (!live?.size) return 0
  let total = 0
  for (const cid of l.cids) {
    const cl = live.get(cid)
    if (!cl || cl.stale) continue
    total += circuitActiveErrorRate(cl.health)
  }
  return total
}

/** Worst non-stale BFD alert state across all circuits on an arc ('down' | 'flapped' | null). */
function lineBfdAlert(l: ArcLine, live: Map<string, CircuitLive> | undefined): 'down' | 'flapped' | null {
  if (!live?.size) return null
  let sawFlapped = false
  for (const cid of l.cids) {
    const cl = live.get(cid)
    if (!cl || cl.stale) continue
    const st = circuitBfdStatus(cl.health)
    if (st === 'down') return 'down'
    if (st === 'flapped') sawFlapped = true
  }
  return sawFlapped ? 'flapped' : null
}

/** Compact critical optical DOM alert label across fresh circuits on an arc, or null. */
function lineCritOptic(l: ArcLine, live: Map<string, CircuitLive> | undefined): string | null {
  if (!live?.size) return null
  const labels: string[] = []
  for (const cid of l.cids) {
    const cl = live.get(cid)
    if (!cl || cl.stale) continue
    const label = circuitCritOpticAlert(cl.health)
    if (label && !labels.includes(label)) labels.push(label)
  }
  if (labels.length === 0) return null
  return labels.length === 1 ? labels[0]! : 'OPTIC ALM'
}

const DOWN_COLOR = theme.alert.down
const ERROR_COLOR = theme.alert.error
const ERROR_HALO_COLOR = theme.alert.errorGlow
const ERROR_PILL_STYLE =
  "display:inline-flex;align-items:center;gap:3px;width:max-content;transform:translate(-50%,-50%);font-family:ui-monospace,monospace;font-size:10.5px;font-weight:700;font-variant-numeric:tabular-nums;padding:2px 7px;border-radius:999px;background:#c2410c;color:#ffffff;border:2px solid #ffffff;white-space:nowrap;line-height:1.2;cursor:pointer"
const DOWN_PILL_STYLE =
  "display:inline-flex;align-items:center;gap:3px;width:max-content;transform:translate(-50%,-50%);font-family:ui-monospace,monospace;font-size:10.5px;font-weight:800;font-variant-numeric:tabular-nums;padding:2px 8px;border-radius:999px;background:#b91c1c;color:#ffffff;border:2px solid #ffffff;white-space:nowrap;line-height:1.2;cursor:pointer;letter-spacing:0.3px"
const BFD_FLAP_PILL_STYLE =
  "display:inline-flex;align-items:center;gap:3px;width:max-content;transform:translate(-50%,-50%);font-family:ui-monospace,monospace;font-size:10.5px;font-weight:700;font-variant-numeric:tabular-nums;padding:2px 7px;border-radius:999px;background:#d97706;color:#ffffff;border:2px solid #ffffff;white-space:nowrap;line-height:1.2;cursor:pointer"

/** Screen radius kept clear around the arrowheads at an arc's midpoint. */
const ARROW_RADIUS = 9
/** Minimum distance between kept arrow pairs; two arrowheads are ~20 px tip to tail. */
const ARROW_SPACING = 22

/** Rate pill; background and text colour are appended per label. */
const PILL_STYLE =
  "display:inline-flex;width:max-content;transform:translate(-50%,-50%);font-family:system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;font-size:11px;font-variant-numeric:tabular-nums;padding:2px 6px;border-radius:9px;border:2px solid rgba(255,255,255,0.95);box-shadow:0 0 0 1px rgba(0,0,0,0.08);white-space:nowrap;line-height:1.2"

/** Arrowhead whose tip sits on the marker point, rotated to `angle` (degrees, screen space). */
const arrowHtml = (color: string, angle: number) =>
  `<svg width="14" height="12" viewBox="-12 -6 14 12" style="position:absolute;left:-12px;top:-6px;overflow:visible;transform-origin:12px 6px;transform:rotate(${angle}deg)"><path d="M0,0 L-10,-5 L-10,5 Z" fill="${color}" stroke="rgba(255,255,255,0.95)" stroke-width="1.5" stroke-linejoin="round"/></svg>`

interface Arrow {
  key: string
  at: LatLng
  angle: number
  color: string
}

type Bead = { key: string; value: string; unit: string; color: string; at: LatLng }

/** IS-IS metric pills: dark slate, apart from the blue→red heat ramp of the rate beads. */
const METRIC_COLOR = '#334155'
const BUCKET_STATUS_COLORS: Record<ReliabilityBucketStatus, string> = {
  up: theme.reliability.fourNines,
  degraded: theme.reliability.degraded,
  down: theme.reliability.critical,
  maint: theme.reliability.maint,
  unknown: theme.reliability.noData,
}
const NO_LIVE = new Map<string, CircuitLive>()
const NO_KEYS: readonly string[] = []
const NO_SELECTION: ReadonlySet<string> = new Set()
const EMPTY_CANDIDATES: LabelBox[] = []
const halfIndicesCache = new WeakMap<ArcLine, { a: number[]; z: number[] }>()

function cachedHalfIndices(l: ArcLine): { a: number[]; z: number[] } {
  let cached = halfIndicesCache.get(l)
  if (!cached) {
    const midIndex = l.halves.midIndex
    cached = {
      a: halfCandidates(0, midIndex, midIndex),
      z: halfCandidates(midIndex, l.positions.length - 1, midIndex),
    }
    halfIndicesCache.set(l, cached)
  }
  return cached
}

/** Center-out interior indices for a single centered pill per arc (starts at midIndex). */
function centerCandidates(len: number, midIndex: number): number[] {
  if (len <= 0) return []
  if (len <= 2) return [midIndex]
  const result: number[] = [midIndex]
  let lo = midIndex - 1
  let hi = midIndex + 1
  const max = len - 2
  while (lo >= 1 || hi <= max) {
    if (lo >= 1) result.push(lo--)
    if (hi <= max) result.push(hi++)
  }
  return result
}

/**
 * Per-direction arrowheads and labels; labels de-overlapped on zoom/move. A label shows the
 * traffic leaving its end, the IS-IS metric with `metric`, or a single centered reliability pill
 * (with directional arrows hidden) when `reliabilityShown` is true.
 */
function ArcLabels({
  lines,
  live,
  sites,
  circles: circlesProp,
  metric = false,
  reliabilityShown = false,
  reliabilityMap,
  downKeys,
}: {
  lines: ArcLine[]
  live: Map<string, CircuitLive>
  sites: Site[]
  circles?: { at: LatLng; r: number }[]
  metric?: boolean
  reliabilityShown?: boolean
  reliabilityMap?: ReadonlyMap<string, ArcLineReliabilityMatch>
  downKeys?: { has(key: string): boolean }
}) {
  const map = useMap()
  const [tick, setTick] = useState(0)
  useMapEvents({
    zoomend: () => setTick((t) => t + 1),
  })
  const labelMode = reliabilityShown ? 'reliability' : metric ? 'metric' : 'rate'
  const prevSlotsRef = useRef<{ tick: number; mode: string; slots: Map<string, number> }>({
    tick: -1,
    mode: labelMode,
    slots: new Map(),
  })
  // Cache Leaflet world-pixel projections per zoom level & ArcLine vertex so panning never
  // invalidates cached coordinates and 5s polls only project vertices actually tested.
  const projCacheRef = useRef<{ zoom: number; byLine: WeakMap<ArcLine, Map<number, { x: number; y: number }>> }>({
    zoom: Number.NaN,
    byLine: new WeakMap(),
  })

  const { arrows, beads, placedSlots } = useMemo(() => {
    void tick // recompute screen positions after every zoom
    const canProject = typeof map.project === 'function' && typeof map.getZoom === 'function'
    const zoom = canProject ? map.getZoom() : tick
    if (projCacheRef.current.zoom !== zoom) {
      projCacheRef.current = { zoom, byLine: new WeakMap() }
    }
    const px = (p: LatLng) => (canProject ? map.project(p, zoom).round() : map.latLngToContainerPoint(p))
    const linePx = (l: ArcLine, posIdx: number): { x: number; y: number } => {
      let byIdx = projCacheRef.current.byLine.get(l)
      if (!byIdx) {
        byIdx = new Map()
        projCacheRef.current.byLine.set(l, byIdx)
      }
      let pt = byIdx.get(posIdx)
      if (!pt) {
        const raw = px(l.positions[posIdx]!)
        pt = { x: raw.x, y: raw.y }
        byIdx.set(posIdx, pt)
      }
      return pt
    }
    const activePrev =
      prevSlotsRef.current.tick === tick && prevSlotsRef.current.mode === labelMode
        ? prevSlotsRef.current.slots
        : undefined

    // Use provided circles, or compute from sites
    const markers: MarkerCircle[] = circlesProp
      ? circlesProp.map((c) => {
          const pt = px(c.at)
          return { x: pt.x, y: pt.y, r: c.r }
        })
      : sites
          .filter((s) => s.latitude !== null)
          .map((s) => {
            const pt = px([s.latitude!, s.longitude!])
            return { x: pt.x, y: pt.y, r: MARKER_RADIUS }
          })

    const arrows: Arrow[] = []
    const slidingLabels: (SlidingLabel & {
      value: string
      unit: string
      color: string
      line: ArcLine
      indices: number[]
      getBox: (idx: number) => LabelBox
    })[] = []
    // site circles for showArrows check (only MARKER_RADIUS site markers, not arrow avoid-circles)
    const siteCircles = markers.slice()

    // Pass 1: collect arrow candidates (suppressed in reliability mode) and label candidates
    type ArrowCandidate = {
      key: string
      x: number
      y: number
      priority: number
      arrowA: Arrow
      arrowZ: Arrow
      mid: LatLng
    }
    const arrowCandidates: ArrowCandidate[] = []

    for (const l of lines) {
      if (reliabilityShown) {
        if (downKeys?.has(l.key)) continue
        const match = reliabilityMap?.get(l.key)
        if (!match) continue
        const indices = centerCandidates(l.positions.length, l.halves.midIndex)
        if (indices.length === 0) continue
        const value = reliabilityPillLabel({
          availabilityPct: match.rollup.availabilityPct,
          flaps: match.rollup.flaps,
        })
        const color = reliabilityColor(match.rollup.grade)
        const key = `${l.key}@rel`
        const priority =
          match.rollup.availabilityPct != null
            ? (100 - match.rollup.availabilityPct) * 1000 + match.rollup.flaps * 10 + 1
            : 0
        const getBox = (idx: number): LabelBox => {
          const p = linePx(l, indices[idx]!)
          return labelBox(key, value, p.x, p.y, priority)
        }
        slidingLabels.push({
          key,
          priority,
          candidates: EMPTY_CANDIDATES,
          candidateCount: indices.length,
          getCandidate: getBox,
          value,
          unit: '',
          color,
          line: l,
          indices,
          getBox,
        })
        continue
      }

      const dirs = lineDirs(l, live)
      const { a, z, mid, midIndex } = l.halves
      const m = linePx(l, midIndex)
      const aPx = linePx(l, 0)
      const zPx = linePx(l, l.positions.length - 1)
      // only consider arrowheads when arc is long enough and midpoint is clear of site markers
      if (dirs && showArrows(aPx, zPx, m, siteCircles)) {
        arrowCandidates.push({
          key: l.key,
          x: m.x,
          y: m.y,
          priority: (dirs.a.bps ?? 0) + (dirs.z.bps ?? 0),
          arrowA: { key: `${l.key}>${l.siteZ}`, at: mid, angle: screenAngleDeg(px(a[a.length - 2] ?? a[0]!), m), color: dirs.a.color },
          arrowZ: { key: `${l.key}>${l.siteA}`, at: mid, angle: screenAngleDeg(px(z[1] ?? z[0]!), m), color: dirs.z.color },
          mid,
        })
      }

      // One sliding label per direction: the IS-IS metric when asked for, else the live rate
      const { a: indicesA, z: indicesZ } = cachedHalfIndices(l)
      const ends = [
        [l.siteA, indicesA, metric ? l.metric?.a : dirs?.a.bps, metric ? METRIC_COLOR : dirs?.a.color],
        [l.siteZ, indicesZ, metric ? l.metric?.z : dirs?.z.bps, metric ? METRIC_COLOR : dirs?.z.color],
      ] as const
      for (const [site, indices, n, color] of ends) {
        if (n == null || !color || indices.length === 0) continue
        const [value = '', unit = ''] = metric ? [String(n)] : formatBps(n).split(' ')
        const key = `${l.key}@${site}`
        const boxText = unit ? `${value} ${unit}` : value
        const collisionText = !metric && activePrev && activePrev.size > 0 ? stableRateBoxText(boxText) : boxText
        const getBox = (idx: number): LabelBox => {
          const p = linePx(l, indices[idx]!)
          return labelBox(key, collisionText, p.x, p.y, n)
        }
        slidingLabels.push({
          key,
          priority: n,
          candidates: EMPTY_CANDIDATES,
          candidateCount: indices.length,
          getCandidate: getBox,
          value,
          unit,
          color,
          line: l,
          indices,
          getBox,
        })
      }
    }

    // Pass 2: place beads FIRST using only site circles (beads have priority)
    const placed = placeSlidingLabels(slidingLabels, siteCircles, [], activePrev ? { prevSlots: activePrev } : undefined)
    const beads: Bead[] = []
    const placedBoxes: LabelBox[] = []
    for (const sl of slidingLabels) {
      const idx = placed.get(sl.key)
      if (idx === undefined) continue
      beads.push({ key: sl.key, value: sl.value, unit: sl.unit, color: sl.color, at: sl.line.positions[sl.indices[idx]!]! })
      placedBoxes.push(sl.getBox(idx))
    }

    // Pass 3: thin arrow pairs, then drop any that overlap a placed bead
    const keptArrows = spreadPoints(arrowCandidates, ARROW_SPACING)
    const arrowCircles = arrowCandidates
      .filter((c) => keptArrows.has(c.key))
      .map((c) => ({ key: c.key, x: c.x, y: c.y, r: ARROW_RADIUS }))
    const clearArrowKeys = circlesClearOfBoxes(arrowCircles, placedBoxes)
    for (const c of arrowCandidates) {
      if (!clearArrowKeys.has(c.key)) continue
      arrows.push(c.arrowA, c.arrowZ)
    }

    return { arrows, beads, placedSlots: placed }
  }, [tick, lines, live, map, sites, circlesProp, metric, labelMode, reliabilityShown, reliabilityMap, downKeys])

  useEffect(() => {
    prevSlotsRef.current = { tick, mode: labelMode, slots: placedSlots }
  }, [tick, labelMode, placedSlots])

  return (
    <Pane name="arcLabels" style={{ zIndex: 400 }}>
      {arrows.map((a) => (
        <StableHtmlMarker
          key={a.key}
          position={a.at}
          pane="arcLabels"
          interactive={false}
          html={arrowHtml(a.color, a.angle)}
        />
      ))}
      {beads.map((b) => (
        <StableHtmlMarker
          key={b.key}
          position={b.at}
          pane="arcLabels"
          interactive={false}
          html={`<div style="${PILL_STYLE};color:${contrastText(b.color)};background:${b.color}"><span style="font-weight:600">${b.value}</span>${b.unit ? `<span style="font-weight:400;margin-left:2px">${b.unit}</span>` : ''}</div>`}
        />
      ))}
    </Pane>
  )
}

/** One tooltip line per direction: `FROM → TO  rate · pct%`. */
function DirLine({ from, to, d }: { from: string; to: string; d: DirGroup }) {
  if (d.bps === null) return null
  return (
    <div style={{ color: theme.text.secondary }}>
      {from} → {to} {formatBps(d.bps)}
      {d.pct !== null && ` · ${formatPct(d.pct)}%`}
    </div>
  )
}

/** `router iface ↔ router iface`, siteA side first; `?` where the end is unknown. */
function EndRow({ end }: { end: LinkEnd }) {
  return <div style={{ color: theme.text.muted, paddingLeft: 8 }}>{`${end.a ?? '?'} ↔ ${end.z ?? '?'}`}</div>
}

const END_LABEL_STYLE =
  'position:absolute;width:max-content;font-family:ui-monospace,monospace;font-size:11px;line-height:1.35;padding:2px 6px;border-radius:4px;background:rgba(255,255,255,0.95);border:1px solid rgba(0,0,0,0.25);color:#1f2937;white-space:nowrap'

/** Labels at both ends of the clicked link: the router + interface of each of its member links. */
export function EndLabels({ line }: { line: ArcLine }) {
  const map = useMap()
  const [tick, setTick] = useState(0)
  useMapEvents({
    zoomend: () => setTick((t) => t + 1),
  })
  void tick // screen positions change with every zoom/move
  const { a, z } = endLabelLines(line)
  if (!a.length && !z.length) return null

  const pos = line.positions
  // a point ~10% along the line gives its direction at each end
  const k = Math.min(pos.length - 1, Math.max(1, Math.ceil(pos.length * 0.1)))
  const sides = [
    { key: 'a', at: pos[0]!, inner: pos[k]!, ports: a },
    { key: 'z', at: pos.at(-1)!, inner: pos[pos.length - 1 - k]!, ports: z },
  ].filter((s) => s.ports.length)
  const canProject = typeof map.project === 'function' && typeof map.getZoom === 'function'
  const zoom = canProject ? map.getZoom() : 0
  const px = (p: LatLng) => (canProject ? map.project(p, zoom).round() : map.latLngToContainerPoint(p))

  return (
    // top-level pane above the site dots (a pane nested in `circuits` can't rise above them)
    <Pane name="endLabels" pane="mapPane" style={{ zIndex: 402 }}>
      {sides.map((s) => {
        const o = outwardLabel(px(s.at), px(s.inner))
        return (
          <StableHtmlMarker
            key={s.key}
            position={s.at}
            pane="endLabels"
            interactive={false}
            html={`<div style="${END_LABEL_STYLE};left:${o.dx}px;top:${o.dy}px;transform:translate(${o.tx},${o.ty})">${s.ports.map(escapeHtml).join('<br>')}</div>`}
          />
        )
      })}
    </Pane>
  )
}

function ArcTooltip({
  line: l,
  live,
  dirs,
  reliability,
  reliabilityWindow = '7d',
}: {
  line: ArcLine
  live: Map<string, CircuitLive> | undefined
  dirs: { a: DirGroup; z: DirGroup } | null
  reliability?: ArcLineReliabilityMatch
  reliabilityWindow?: ReliabilityWindow
}) {
  const isisTs = formatBgpTimestamp(l.isisUpSince)
  return (
    // tooltipPane: above the rate beads (arcLabels pane z400), which a tooltip in `circuits` sits under
    <Tooltip sticky pane="tooltipPane">
      <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11, lineHeight: 1.5 }}>
        <strong>{l.title}</strong>
        {/* Per-layer rows (logical arcs only) */}
        {l.rows.length > 0 && l.rows.map((row, i) => (
          <div key={`row-${i}`} style={{ color: theme.text.muted }}>{row}</div>
        ))}
        {reliability && (
          <div
            data-reliability-strip="true"
            style={{
              marginTop: 4,
              marginBottom: 4,
              padding: '4px 6px',
              borderRadius: 4,
              background: '#f8fafc',
              border: `1px solid ${theme.hud.border}`,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 10 }}>
              <span style={{ fontWeight: 700, color: reliabilityColor(reliability.rollup.grade) }}>
                IS-IS {reliabilityWindow}: {formatReliabilityPct(reliability.rollup.availabilityPct)}
              </span>
              <span style={{ color: theme.text.secondary }}>
                {reliability.rollup.flaps} {reliability.rollup.flaps === 1 ? 'flap' : 'flaps'}
              </span>
            </div>
            {reliability.rollup.recentBuckets.length > 0 && (
              <div
                aria-label={`IS-IS reliability history (${reliabilityWindow})`}
                style={{ display: 'flex', alignItems: 'stretch', gap: 1, height: 10, marginTop: 3 }}
              >
                {reliability.rollup.recentBuckets.map((b, idx) => (
                  <span
                    key={`${b.startSec}-${idx}`}
                    data-bucket-status={b.status}
                    style={{
                      flex: 1,
                      minWidth: 2,
                      borderRadius: 1,
                      background: BUCKET_STATUS_COLORS[b.status],
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        )}
        {isisTs && (
          <div style={{ color: theme.text.muted, fontSize: 10 }}>
            IS-IS up since {isisTs.dateTime} · {isisTs.relative}
          </div>
        )}
        {l.isisAsymmetric && l.metric && (
          <div style={{ color: '#b45309', fontSize: 10, fontWeight: 600 }}>
            ⚠ Asymmetric IS-IS metric (→ {l.metric.a} · ← {l.metric.z})
          </div>
        )}
        {l.isisOneWay && (
          <div style={{ color: '#b91c1c', fontSize: 10, fontWeight: 600 }}>
            ⚠ One-way IS-IS adjacency
          </div>
        )}
        {l.lldpUnconfirmed && (
          <div style={{ color: '#b45309', fontSize: 10, fontWeight: 600 }}>
            ⚠ LLDP unconfirmed
          </div>
        )}
        {dirs && <DirLine from={l.siteA} to={l.siteZ} d={dirs.a} />}
        {dirs && <DirLine from={l.siteZ} to={l.siteA} d={dirs.z} />}
        {l.circuits.map((c) => {
          const cl = live?.get(c.cid)
          const ab = cl?.dirs?.[l.siteA]?.bps
          const ba = cl?.dirs?.[l.siteZ]?.bps
          const end = l.ends.find((e) => e.id === c.cid)
          const health = cl?.health
          const firstEnd = health?.ends[0]
          const opticEnd =
            health?.ends.find((e) => e.optic && e.optic.rxMinDbm !== null) ??
            health?.ends.find((e) => e.optic)
          return (
            <Fragment key={c.id}>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'space-between' }}>
                <span>{c.cid}</span>
                <span style={{ color: theme.text.muted }}>
                  {c.provider ?? 'unknown'} · {formatCommitRate(c.commitRate)} · {c.status}
                  {ab != null && ` · → ${formatBps(ab)}`}
                  {ba != null && ` · ← ${formatBps(ba)}`}
                </span>
              </div>
              {end && <EndRow end={end} />}
              {(opticEnd?.optic || firstEnd) && (
                <div style={{ color: theme.text.muted, paddingLeft: 8, fontSize: 10 }}>
                  {[
                    opticEnd?.optic?.pmd,
                    opticEnd?.optic
                      ? opticEnd.optic.domSupported === false
                        ? 'DOM n/a'
                        : `RX ${formatOpticPower(opticEnd.optic.rxMinDbm, opticEnd.optic.rxMaxDbm)}`
                      : null,
                    firstEnd && (firstEnd.rxPps !== null || firstEnd.txPps !== null)
                      ? `${formatPpsCompact(Math.max(firstEnd.rxPps ?? 0, firstEnd.txPps ?? 0))}`
                      : null,
                    firstEnd?.mtu ? `MTU ${firstEnd.mtu}` : null,
                    (() => {
                      const bfdEnd = health?.ends.find((e) => e.bfd && !e.bfd.stale)
                      return bfdEnd?.bfd?.state ? `BFD ${bfdEnd.bfd.state}` : null
                    })(),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              )}
              {health && health.alerts.length > 0 && (
                <div
                  style={{
                    paddingLeft: 8,
                    fontSize: 10,
                    fontWeight: 600,
                    color: health.severity === 'crit' ? (isCircuitDown(health) ? '#b91c1c' : '#c2410c') : '#b45309',
                  }}
                >
                  ⚠ {health.alerts.join(' · ')}
                </div>
              )}
            </Fragment>
          )
        })}
        {/* links no circuit carries (LLDP-only, or physical hidden) still name their ports */}
        {l.ends.filter((e) => !l.circuits.some((c) => c.cid === e.id)).map((e) => <EndRow key={e.id} end={e} />)}
      </div>
    </Tooltip>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// ArcLayer — generic arc renderer
// ─────────────────────────────────────────────────────────────────────────────

interface ArcLayerProps {
  lines: ArcLine[]
  live: Map<string, CircuitLive> | undefined
  /** Hide bandwidth heat colors/beads/arrows while keeping down-link & error highlights active. */
  liveHidden?: boolean
  circles: { at: LatLng; r: number }[]
  /** Link labels show the IS-IS metric instead of the live rate. */
  metric?: boolean
  /** Optional controlled selected line keys (pick order); falls back to internal state when omitted. */
  selectedKeys?: readonly string[]
  /** Optional focused alarm link key (elevates without fading other down links). */
  focusedKey?: string | null
  /**
   * Optional callback fired when a link is clicked or cleared. `additive` = Shift/Cmd/Ctrl-click (toggle);
   * `overlapKeys` lists the stack the link was picked from in the overlap picker.
   */
  onSelectLine?: (line: ArcLine | null, opts?: { additive?: boolean; overlapKeys?: readonly string[] }) => void
  /** Optional callback fired when empty map is clicked while a link is focused. */
  onClearFocus?: () => void
  /** Spotlight mode: fade background links to 0.14 opacity and hide rate/metric labels. */
  dimmed?: boolean
  /** Emphasize the hovered link and softly dim non-hovered links (Logical map mode). */
  hoverSpotlight?: boolean
  /** Highlight a set of incident link keys (e.g. hovered/pinned router star) and dim others. */
  highlightedKeys?: ReadonlySet<string> | null
  /** Color whole arcs by historical IS-IS reliability grade and show centered SLA pills. */
  reliabilityShown?: boolean
  /** Backbone link reliability entries for matching arcs (also feeds tooltip summary/mini-bars). */
  reliabilityLinks?: readonly BackboneLinkReliability[]
  /** Active rolling window label for reliability tooltip summary. */
  reliabilityWindow?: ReliabilityWindow
  /** Fallback map zoom for overlap hit-testing when the map can't report its own. */
  zoom?: number
  /** Physical mode: resting on or clicking stacked links lists them all; no link is singled out for being on top. */
  overlapPicker?: boolean
  /** Mobile viewport (< 768 px): enlarged hit strip and tap-only overlap picker (no hover auto-open). */
  mobile?: boolean
}

/**
 * Compute stroke weight and opacity combining selection, router-star highlight, and hover spotlight.
 * Priority: explicit click selection → router-star highlight → link hover spotlight → base style.
 */
export function effectiveLineStyle(
  line: Pick<ArcLine, 'key' | 'weight' | 'opacity'>,
  state: {
    selected: ReadonlySet<string> | null
    hovered: string | null
    highlightedKeys: ReadonlySet<string> | null
    hoverSpotlight: boolean
    isDown?: boolean
    /** Row hovered in the overlap picker: wins over everything, selection included. */
    preview?: string | null
    /** Links of the open overlap list while no row is previewed. */
    stack?: ReadonlySet<string> | null
  },
): { weight: number; opacity: number } {
  if (state.preview) {
    return line.key === state.preview
      ? { weight: line.weight + 3, opacity: 1 }
      : { weight: line.weight, opacity: state.isDown ? 0.35 : 0.15 }
  }
  // an open list: its links keep their base style and the rest dims; selected links stay readable
  if (state.stack && !state.selected?.has(line.key)) {
    if (state.stack.has(line.key)) return { weight: line.weight, opacity: line.opacity }
    if (state.selected === null) return { weight: line.weight, opacity: state.isDown ? 0.35 : 0.18 }
  }
  if (state.selected !== null) return selectionStyle(line as ArcLine, state.selected)
  if (state.highlightedKeys !== null) {
    return state.highlightedKeys.has(line.key)
      ? { weight: line.weight + 2, opacity: 1 }
      : { weight: line.weight, opacity: state.isDown ? 0.35 : 0.16 }
  }
  if (state.hoverSpotlight && state.hovered !== null) {
    return line.key === state.hovered
      ? { weight: line.weight + 2, opacity: 1 }
      : { weight: line.weight, opacity: state.isDown ? 0.35 : 0.18 }
  }
  return { weight: line.weight, opacity: line.opacity }
}

/**
 * Sync blink/pulse CSS classes on a Leaflet SVG path element in place.
 * Leaflet's `setStyle` ignores `className` after initial mount, so toggling here ensures
 * CSS `@keyframes` animations pause immediately when a link is spotlight-dimmed.
 */
export function syncAlertClasses(
  layer: { getElement?: () => { classList?: { toggle: (cls: string, force?: boolean) => void } } | undefined } | null,
  flags: { downLine?: boolean; errorLine?: boolean; downHalo?: boolean; errorHalo?: boolean },
): void {
  const cl = layer?.getElement?.()?.classList
  if (!cl) return
  if (flags.downLine !== undefined) cl.toggle('link-down-blink-line', flags.downLine)
  if (flags.errorLine !== undefined) cl.toggle('link-error-pulse-line', flags.errorLine)
  if (flags.downHalo !== undefined) cl.toggle('link-down-blink-halo', flags.downHalo)
  if (flags.errorHalo !== undefined) cl.toggle('link-error-pulse-halo', flags.errorHalo)
}

/**
 * Generic arc layer that draws ArcLine[] with live colouring.
 * Each line's paths.whole is drawn when no live data; paths.a/z with direction colours otherwise.
 * Supports dashed (dashArray) and stale (grey) arcs.
 */
/** Shift-, Cmd- or Ctrl-click adds/removes a link instead of replacing the selection. */
export function isAdditiveClick(ev: Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'> | undefined): boolean {
  return Boolean(ev && (ev.shiftKey || ev.metaKey || ev.ctrlKey))
}

/** Invisible click strip width: the drawn links are 2–6 px, too thin to hit. */
const HIT_PATH_OPTIONS = { opacity: 0, weight: mapHitSizes(false).lineHitWeight } as const
const MOBILE_HIT_PATH_OPTIONS = { opacity: 0, weight: mapHitSizes(true).lineHitWeight } as const

/** Memoized stroke Polyline so unchanged pathOptions skip leafletReact setStyle() DOM mutations on 5s polls. */
const ArcStrokePolyline = memo(function ArcStrokePolyline({
  piece,
  color,
  weight,
  opacity,
  dashArray,
  lineCap,
  className,
  layerRef,
}: {
  piece: LatLng[]
  color: string
  weight: number
  opacity: number
  dashArray?: string
  lineCap?: 'round' | 'butt'
  className?: string
  layerRef?: (layer: unknown) => void
}) {
  const pathOptions = useMemo(
    () => ({
      color,
      weight,
      opacity,
      // Always include dashArray so Leaflet's setOptions/setStyle overwrites prior dashArray
      // and removes stroke-dasharray when a flapping/dashed link transitions back to solid.
      dashArray: dashArray ?? undefined,
      lineCap: lineCap ?? 'round',
    }),
    [color, weight, opacity, dashArray, lineCap],
  )
  return <Polyline ref={layerRef as never} positions={piece} pathOptions={pathOptions} className={className} interactive={false} />
})

/** Memoized hit-strip Polyline with stable HIT_PATH_OPTIONS and ref-backed handlers to avoid listener churn. */
const ArcHitPolyline = memo(function ArcHitPolyline({
  piece,
  line,
  hoverSpotlight,
  overlapProbe,
  onToggleLine,
  onHoverEnter,
  onHoverLeave,
  onTooltipOpen,
  layerRef,
  mobile = false,
  children,
}: {
  piece: LatLng[]
  line: ArcLine
  hoverSpotlight: boolean
  /** Also report pointer moves and tooltip openings, so stacked stretches can stay quiet. */
  overlapProbe: boolean
  onToggleLine: (line: ArcLine, e?: HitEvent) => void
  onHoverEnter: (key: string, e?: HitEvent) => void
  onHoverLeave: (key: string) => void
  onTooltipOpen: (key: string, e?: HitEvent) => void
  layerRef?: (layer: unknown) => void
  mobile?: boolean
  children?: React.ReactNode
}) {
  const lineRef = useRef(line)
  lineRef.current = line
  const toggleRef = useRef(onToggleLine)
  toggleRef.current = onToggleLine
  const enterRef = useRef(onHoverEnter)
  enterRef.current = onHoverEnter
  const leaveRef = useRef(onHoverLeave)
  leaveRef.current = onHoverLeave
  const tipRef = useRef(onTooltipOpen)
  tipRef.current = onTooltipOpen
  const lineKey = line.key
  const eventHandlers = useMemo(() => {
    const click = (e?: HitEvent) => toggleRef.current(lineRef.current, e)
    if (mobile || (!hoverSpotlight && !overlapProbe)) return { click }
    const hover = {
      click,
      mouseover: (e?: HitEvent) => enterRef.current(lineKey, e),
      mouseout: () => leaveRef.current(lineKey),
    }
    return overlapProbe
      ? { ...hover, mousemove: hover.mouseover, tooltipopen: (e?: HitEvent) => tipRef.current(lineKey, e) }
      : hover
  }, [mobile, hoverSpotlight, overlapProbe, lineKey])
  return (
    <Polyline
      ref={layerRef as never}
      positions={piece}
      pathOptions={mobile ? MOBILE_HIT_PATH_OPTIONS : HIT_PATH_OPTIONS}
      bubblingMouseEvents={false}
      eventHandlers={eventHandlers}
    >
      {children}
    </Polyline>
  )
})

type ElevatedLayer = { bringToFront?: () => void; getElement?: () => Element | undefined }

/** Clears the link selection on a click on empty map (link strips don't bubble their clicks). */
function ClearOnMapClick({ onClear }: { onClear: () => void }) {
  useMapEvents({ click: onClear })
  return null
}

export function ArcLayer({
  lines,
  live,
  liveHidden = false,
  circles,
  metric = false,
  selectedKeys,
  focusedKey = null,
  onSelectLine,
  onClearFocus,
  dimmed = false,
  hoverSpotlight = false,
  highlightedKeys = null,
  reliabilityShown = false,
  reliabilityLinks,
  reliabilityWindow = '7d',
  zoom: zoomProp = 6,
  overlapPicker = false,
  mobile = false,
}: ArcLayerProps) {
  const map = useMap()
  // Build fake Site[] from circles for ArcLabels (fallback path)
  const sites: Site[] = useMemo(
    () => circles.map((c, i) => ({ name: `site-${i}`, latitude: c.at[0], longitude: c.at[1] } as Site)),
    [circles],
  )
  const [picked, setPicked] = useState<readonly string[]>(NO_KEYS)
  const [hovered, setHovered] = useState<string | null>(null)
  const elevatedLayersRef = useRef<Map<string, Map<string, ElevatedLayer>>>(new Map())
  useEffect(() => {
    if (!hoverSpotlight) setHovered(null)
  }, [hoverSpotlight])
  const activeKeys = selectedKeys !== undefined ? selectedKeys : picked
  // links gone after a refetch drop out; none left must not leave the whole map faded
  const selected = useMemo<ReadonlySet<string> | null>(() => {
    if (!activeKeys.length) return null
    const present = new Set(lines.map((l) => l.key))
    const keep = activeKeys.filter((k) => present.has(k))
    return keep.length ? new Set(keep) : null
  }, [activeKeys, lines])
  const activeHovered = hoverSpotlight && hovered !== null && lines.some((l) => l.key === hovered) ? hovered : null
  const activeHighlight = highlightedKeys ?? null
  const focused = selected === null && focusedKey !== null && lines.some((l) => l.key === focusedKey) ? focusedKey : null
  const labelLines = useMemo(
    () =>
      selected
        ? lines.filter((l) => selected.has(l.key))
        : activeHighlight
          ? lines.filter((l) => activeHighlight.has(l.key))
          : lines,
    [lines, selected, activeHighlight],
  )
  // interface labels at link ends only for a single selection: several overlap at shared sites
  const selectedLine = selected?.size === 1 ? lines.find((l) => selected.has(l.key)) : undefined
  const choose = (next: ArcLine | null, opts?: { additive?: boolean; overlapKeys?: readonly string[] }) => {
    if (selectedKeys === undefined) {
      setPicked((cur) => (next === null ? NO_KEYS : opts?.additive ? toggleKey(cur, next.key) : [next.key]))
    }
    if (next === null) onSelectLine?.(null)
    else if (opts) onSelectLine?.(next, opts)
    else onSelectLine?.(next)
  }
  // additive → toggle; plain click on the only selected link → clear; otherwise → select just this link
  const toggleSelection = (l: ArcLine, additive: boolean) => {
    if (additive) choose(l, { additive: true })
    else if (selected?.size === 1 && selected.has(l.key)) choose(null)
    else choose(l)
  }

  // Paint downed links above erroring/BFD-down links and all alerts above healthy links so outages are never obscured.
  const downMap = useMemo(() => {
    const map = new Map<string, LineDownInfo>()
    for (const l of lines) {
      const info = lineDownInfo(l, live)
      if (info.down) map.set(l.key, info)
    }
    return map
  }, [lines, live])

  const errorRates = useMemo(() => {
    const map = new Map<string, number>()
    if (!live?.size) return map
    for (const l of lines) {
      const r = lineErrorRate(l, live)
      if (r > 0) map.set(l.key, r)
    }
    return map
  }, [lines, live])

  const bfdAlerts = useMemo(() => {
    const map = new Map<string, 'down' | 'flapped'>()
    if (!live?.size) return map
    for (const l of lines) {
      const st = lineBfdAlert(l, live)
      if (st) map.set(l.key, st)
    }
    return map
  }, [lines, live])

  const critOpticAlerts = useMemo(() => {
    const map = new Map<string, string>()
    if (!live?.size) return map
    for (const l of lines) {
      const opt = lineCritOptic(l, live)
      if (opt) map.set(l.key, opt)
    }
    return map
  }, [lines, live])

  const reliabilityMap = useMemo(() => {
    const map = new Map<string, ArcLineReliabilityMatch>()
    if (!reliabilityLinks?.length) return map
    for (const l of lines) {
      const m = matchArcLineReliability(l, reliabilityLinks)
      if (m) map.set(l.key, m)
    }
    return map
  }, [lines, reliabilityLinks])

  // ── Physical overlap list: every link under the pointer, previewed from a popover ──
  const pickerOn = overlapPicker && !dimmed
  const [picker, setPicker] = useState<PickerState | null>(null)
  const [previewKey, setPreviewKey] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  // A ref in all but name: useState gives it the same lifetime, and it is the only hook cell the Node
  // test harness keeps across renders.
  const [box] = useState<HoverBox>(() => ({ list: null, tipKey: null, last: null, openTimer: null, closeTimer: null, on: false, hold: false, lines }))
  box.on = pickerOn
  box.lines = lines
  // no timer may outlive the feature (Logical mode, dimmed) or the layer
  useEffect(() => {
    if (!pickerOn) {
      stopTimers(box)
      box.last = box.tipKey = null
    }
    return () => stopTimers(box)
  }, [pickerOn, box])
  const telemetryCtx = useMemo<OverlapTelemetryContext>(
    () => ({ live, liveHidden, downMap, errorRates, bfdAlerts, critOpticAlerts, reliabilityShown, reliabilityMap, metric }),
    [live, liveHidden, downMap, errorRates, bfdAlerts, critOpticAlerts, reliabilityShown, reliabilityMap, metric],
  )
  // AABB-only build; vertices are projected lazily on the first hover/click at each zoom
  const spatialIndex = useMemo(() => (pickerOn ? createLineSpatialIndex(lines) : null), [pickerOn, lines])
  const activePicker = pickerOn ? picker : null
  // rows re-read the current lines and telemetry, so polls refresh them; vanished links drop out
  const pickerRows = useMemo(() => {
    if (!activePicker) return []
    const byKey = new Map(lines.map((l) => [l.key, l]))
    return activePicker.keys.flatMap((k) => {
      const l = byKey.get(k)
      return l ? [buildOverlapRowSummary(l, telemetryCtx)] : []
    })
  }, [activePicker, lines, telemetryCtx])
  // one surviving row is no stack: treat it as closed everywhere (and drop the stale state below)
  const pickerOpen = pickerRows.length > 1
  box.list = pickerOpen ? activePicker : null
  const stackKeys = useMemo(() => (pickerOpen ? new Set(pickerRows.map((r) => r.key)) : null), [pickerOpen, pickerRows])
  useEffect(() => {
    if (pickerOn && pickerOpen) return
    setPicker(null)
    setPreviewKey(null)
  }, [pickerOn, pickerOpen])
  const activePreview = pickerOpen && previewKey !== null && pickerRows.some((r) => r.key === previewKey) ? previewKey : null
  const previewLine = activePreview ? lines.find((l) => l.key === activePreview) : undefined
  const elevHovered = pickerOn ? activeHovered : null
  const overlapAt = (key: string, e: HitEvent | undefined) => {
    if (!spatialIndex || !e?.latlng) return null
    const at: LatLng = [e.latlng.lat, e.latlng.lng]
    // live zoom keeps fractional zooms exact; the prop covers maps that can't report it
    const zoom = typeof map.getZoom === 'function' ? map.getZoom() : zoomProp
    return { at, ranked: rankOverlapHits(findOverlappingLines(spatialIndex, at, zoom, { primaryKey: key }), telemetryCtx) }
  }
  const setList = (next: PickerState | null) => {
    stopTimers(box)
    box.list = next
    setPicker(next)
  }
  /** Open another list, or close the open one (null): no row previewed, no filter typed. */
  const showList = (next: PickerState | null) => {
    setList(next)
    setPreviewKey(null)
    setFilter('')
  }
  const closePicker = () => {
    showList(null)
    box.hold = true
  }
  const pinList = () => {
    if (box.list && !box.list.pinned) setList({ ...box.list, pinned: true })
  }
  /** No tooltip, no spotlight: the pointer is on a stack, or a list is open. */
  const quiet = (e: HitEvent | undefined) => {
    box.tipKey = null
    setHovered(null)
    e?.target?.closeTooltip?.()
  }

  const clickRef = useRef<(l: ArcLine, e?: HitEvent) => void>(() => {})
  clickRef.current = (l, e) => {
    const hit = overlapAt(l.key, e)
    if (hit && hit.ranked.length > 1) {
      // any click on a stack pins its list: the strip on top is arbitrary, so nothing is selected or toggled
      quiet(e)
      // the open list is kept only for a click on its own stack; the same link can be in another stack farther along
      if (box.list && onListStack(box.list, l.key, e?.containerPoint)) return pinList()
      showList({ anchor: hit.at, anchorPx: e?.containerPoint ?? null, keys: hit.ranked.map((h) => h.line.key), pinned: true })
      return
    }
    if (box.list) closePicker()
    toggleSelection(l, isAdditiveClick(e?.originalEvent))
  }
  const hoverRef = useRef<(key: string, e?: HitEvent) => void>(() => {})
  /** The pointer left the stack and the list: close after the grace, started once, not on every move. */
  const closeSoon = () => {
    box.closeTimer ??= setTimeout(() => {
      box.closeTimer = null
      if (!box.list || box.list.pinned) return
      closePicker()
      // nobody dismissed it: the normal hover rules apply again where the pointer now is
      box.hold = false
      if (box.on && box.last) hoverRef.current(box.last.key, box.last.e)
    }, LIST_CLOSE_DELAY_MS)
  }
  hoverRef.current = (key, e) => {
    if (!pickerOn) {
      if (hoverSpotlight) setHovered(key)
      return
    }
    box.last = { key, e }
    if (e?.type === 'mousemove') box.hold = false
    const list = box.list
    if (list) {
      // frozen and quiet: other links crossed on the way to the list change nothing
      quiet(e)
      if (list.pinned) return
      // an event without a position can never let the list go
      if (e?.containerPoint && !onListStack(list, key, e.containerPoint)) return closeSoon()
      if (box.closeTimer) clearTimeout(box.closeTimer)
      box.closeTimer = null
      return
    }
    if (box.openTimer) clearTimeout(box.openTimer)
    box.openTimer = null
    const hit = overlapAt(key, e)
    if (hit && hit.ranked.length > 1) {
      quiet(e)
      if (box.hold) return
      // every move restarts the delay, so only a rest opens the list
      box.openTimer = setTimeout(() => {
        box.openTimer = null
        // not after the feature went off, and not while the map moves under a still pointer
        if (!box.on || box.list || mapInMotion(map)) return
        // a refetch may have dropped a link meanwhile: one link left is no stack
        const keys = hit.ranked.map((h) => h.line.key).filter((k) => box.lines.some((l) => l.key === k))
        if (keys.length > 1) showList({ anchor: hit.at, anchorPx: e?.containerPoint ?? null, keys, pinned: false })
      }, LIST_OPEN_DELAY_MS)
      return
    }
    // a lone link (or an event without a position): exactly the single-link hover
    setHovered(key)
    box.tipKey = key
    // we may have closed its tooltip on a stacked stretch, or just now when Leaflet's listener ran first
    if (e?.latlng && e.target?.openTooltip && tooltipClosed(e.target)) e.target.openTooltip(e.latlng)
  }
  const leaveRef = useRef<(key: string) => void>(() => {})
  leaveRef.current = (key) => {
    setHovered((cur) => (cur === key ? null : cur))
    if (box.tipKey === key) box.tipKey = null
    if (box.last?.key !== key) return
    box.last = null
    if (box.openTimer) clearTimeout(box.openTimer)
    box.openTimer = null
    if (box.list && !box.list.pinned) closeSoon()
  }
  const handleToggleLine = useCallback((l: ArcLine, e?: HitEvent) => clickRef.current(l, e), [])
  const handleHoverEnter = useCallback((key: string, e?: HitEvent) => hoverRef.current(key, e), [])
  const handleHoverLeave = useCallback((key: string) => leaveRef.current(key), [])
  // Leaflet opens the tooltip itself on mouseover and click, before or after our handlers: shut any we did not allow
  const handleTooltipOpen = useCallback((key: string, e?: HitEvent) => {
    if (box.tipKey !== key) e?.target?.closeTooltip?.()
  }, [box])

  const orderedLines = useMemo(() => {
    const hasRelCritical =
      reliabilityShown && [...reliabilityMap.values()].some((m) => m.rollup.grade === 'critical')
    if (
      downMap.size === 0 &&
      errorRates.size === 0 &&
      bfdAlerts.size === 0 &&
      critOpticAlerts.size === 0 &&
      !hasRelCritical &&
      !focused &&
      !activePreview &&
      !elevHovered
    ) {
      return lines
    }
    const rank = (k: string) =>
      k === activePreview
        ? 5
        : selected?.has(k) || k === focused || k === elevHovered
        ? 4
        : downMap.has(k)
          ? 3
          : !reliabilityShown && (errorRates.has(k) || bfdAlerts.get(k) === 'down' || critOpticAlerts.has(k))
            ? 2
            : (reliabilityShown && reliabilityMap.get(k)?.rollup.grade === 'critical') ||
                (!reliabilityShown && bfdAlerts.has(k))
              ? 1
              : 0
    return [...lines].sort((a, b) => rank(a.key) - rank(b.key))
  }, [lines, downMap, errorRates, bfdAlerts, critOpticAlerts, reliabilityShown, reliabilityMap, focused, selected, activePreview, elevHovered])

  const alertBadges = useMemo(() => {
    if (
      downMap.size === 0 &&
      (reliabilityShown || (errorRates.size === 0 && bfdAlerts.size === 0 && critOpticAlerts.size === 0))
    ) {
      return []
    }
    const out: { line: ArcLine; kind: 'down' | 'error' | 'warn'; label: string }[] = []
    for (const l of orderedLines) {
      const down = downMap.get(l.key)
      if (down?.down && down.badgeLabel) {
        out.push({ line: l, kind: 'down', label: down.badgeLabel })
        continue
      }
      if (reliabilityShown) continue
      const r = errorRates.get(l.key)
      const bfd = bfdAlerts.get(l.key)
      const opt = critOpticAlerts.get(l.key)
      if (!r && !bfd && !opt) continue
      const parts: string[] = []
      if (r && r > 0) parts.push(formatErrorRateCompact(r))
      if (bfd === 'down') parts.push('BFD DOWN')
      else if (bfd === 'flapped') parts.push('BFD FLAP')
      if (opt) parts.push(opt)
      const crit = (r != null && r > 0) || bfd === 'down' || Boolean(opt)
      out.push({ line: l, kind: crit ? 'error' : 'warn', label: `⚠ ${parts.join(' · ')}` })
    }
    return out
  }, [orderedLines, downMap, errorRates, bfdAlerts, critOpticAlerts, reliabilityShown])

  const elevationOrder = useMemo(
    () =>
      orderedLines
        .filter(
          (l) =>
            l.key === activePreview ||
            l.key === elevHovered ||
            selected?.has(l.key) ||
            l.key === focused ||
            downMap.has(l.key) ||
            (!reliabilityShown && (errorRates.has(l.key) || bfdAlerts.get(l.key) === 'down' || critOpticAlerts.has(l.key))) ||
            (reliabilityShown && reliabilityMap.get(l.key)?.rollup.grade === 'critical'),
        )
        .map((l) => l.key),
    [orderedLines, activePreview, elevHovered, selected, focused, downMap, errorRates, bfdAlerts, critOpticAlerts, reliabilityShown, reliabilityMap],
  )
  useEffect(() => {
    for (const key of elevationOrder) {
      const slots = elevatedLayersRef.current.get(key)
      if (!slots) continue
      for (const layer of slots.values()) {
        // Chrome sends no mouseout to a path re-appended under the pointer: its tooltip would never close
        if (layer.getElement?.()?.matches(':hover')) continue
        layer.bringToFront?.()
      }
    }
  }, [elevationOrder, live])

  return (
    <>
      {orderedLines.map((l) => {
        const dirs = !liveHidden && live?.size ? lineDirs(l, live) : null
        const down = downMap.get(l.key)
        const isDown = Boolean(down?.down)
        const errRate = errorRates.get(l.key) ?? 0
        const bfdAlert = bfdAlerts.get(l.key) ?? null
        const critOptic = critOpticAlerts.get(l.key) ?? null
        const hasErrors = !isDown && (errRate > 0 || bfdAlert === 'down' || Boolean(critOptic))
        const showErrorPulse = hasErrors && !reliabilityShown
        const relMatch = reliabilityMap.get(l.key)
        const isCriticalReliability = reliabilityShown && !isDown && relMatch?.rollup.grade === 'critical'
        const isFlapping =
          reliabilityShown && !isDown && Boolean(relMatch && relMatch.rollup.flaps >= FLAPPING_THRESHOLD)
        const strokeDashArray = l.dashed || isFlapping ? HEALTH_DASH_ARRAY : undefined
        const isFocused = focused === l.key
        const sel = effectiveLineStyle(l, {
          selected,
          hovered: activeHovered,
          highlightedKeys: activeHighlight,
          hoverSpotlight: hoverSpotlight || pickerOn,
          isDown,
          preview: activePreview,
          stack: stackKeys,
        })
        const isSpotlit = activePreview
          ? activePreview === l.key
          : Boolean(selected?.has(l.key)) ||
            (selected === null && (activeHighlight ? activeHighlight.has(l.key) : activeHovered === l.key))
        const isSpotlightDimmed = activePreview
          ? !isSpotlit
          : selected === null &&
            !isSpotlit &&
            (activeHighlight !== null || activeHovered !== null || (stackKeys !== null && !stackKeys.has(l.key)))
        const basePathOptions = {
          ...sel,
          ...(isDown
            ? { weight: Math.max(sel.weight, 5.5), opacity: isSpotlightDimmed ? sel.opacity : Math.max(sel.opacity, 0.96) }
            : showErrorPulse
              ? { weight: Math.max(sel.weight, 5), opacity: isSpotlightDimmed ? sel.opacity : Math.max(sel.opacity, 0.94) }
              : isFocused
                ? { weight: Math.max(sel.weight + 2.5, 5), opacity: 1 }
                : {}),
          ...(dimmed ? { opacity: 0.14 } : {}),
        }

        // Compute colours (active DOWN ALWAYS wins over reliability; errors = warm amber-orange outside reliability mode)
        const alertColor = isDown ? DOWN_COLOR : showErrorPulse ? ERROR_COLOR : null
        const reliabilityStrokeColor = relMatch ? reliabilityColor(relMatch.rollup.grade) : theme.reliability.noData
        const colorA = alertColor ?? (l.stale ? theme.heatmap.noData : dirs ? dirs.a.color : theme.map.circuit)
        const colorZ = alertColor ?? (l.stale ? theme.heatmap.noData : dirs ? dirs.z.color : theme.map.circuit)
        const colorWhole = isDown
          ? DOWN_COLOR
          : reliabilityShown
            ? reliabilityStrokeColor
            : alertColor ?? (l.stale ? theme.heatmap.noData : theme.map.circuit)
        const colors = { a: colorA, z: colorZ, whole: colorWhole }
        const strokes = sourceStrokes(l, Boolean(dirs && !reliabilityShown))
        const outerDashes = l.coverage && strokeDashArray
        const separateCenter = l.coverage && (outerDashes || isSpotlit || isFocused)

        // Logical lines (key contains ~) get lv-arc class for harness selectors.
        // Drop CSS blink/pulse classes when spotlight-dimmed so @keyframes doesn't override stroke-opacity.
        const animateAlert = !dimmed && !isSpotlightDimmed
        const classes = [
          l.key.includes('~') ? 'lv-arc' : '',
          isDown && animateAlert ? 'link-down-blink-line' : showErrorPulse && animateAlert ? 'link-error-pulse-line' : '',
        ].filter(Boolean)
        const className = classes.length > 0 ? classes.join(' ') : undefined

        const elevate =
          l.key === activePreview ||
          l.key === elevHovered ||
          Boolean(selected?.has(l.key)) ||
          isFocused ||
          isDown ||
          showErrorPulse ||
          isCriticalReliability
        const registerElevated = (slot: string, layer: unknown) => {
          const byKey = elevatedLayersRef.current
          if (elevate && layer && typeof (layer as ElevatedLayer).bringToFront === 'function') {
            let slots = byKey.get(l.key)
            if (!slots) {
              slots = new Map()
              byKey.set(l.key, slots)
            }
            slots.set(slot, layer as ElevatedLayer)
          } else {
            const slots = byKey.get(l.key)
            if (slots) {
              slots.delete(slot)
              if (slots.size === 0) byKey.delete(l.key)
            }
          }
        }
        return (
          // Stable key keeps Polylines + bound ArcTooltip mounted across click & alert transitions;
          // post-commit useEffect calls bringToFront() in orderedLines order so elevated links paint above healthy links.
          <Fragment key={l.key}>
            {isFocused && !dimmed &&
              l.paths.whole.map((piece, i) => (
                <ArcStrokePolyline
                  key={`${l.key}:focus-halo:${i}`}
                  layerRef={(layer) => registerElevated(`0:focus:${i}`, layer)}
                  piece={piece}
                  color={isDown ? DOWN_COLOR : showErrorPulse ? ERROR_COLOR : '#0891b2'}
                  weight={Math.max(sel.weight + 8, 12)}
                  opacity={0.35}
                  lineCap="round"
                  className="link-focus-halo"
                />
              ))}
            {isDown && !dimmed &&
              l.paths.whole.map((piece, i) => (
                <ArcStrokePolyline
                  key={`${l.key}:down-halo:${i}`}
                  layerRef={(layer) => {
                    syncAlertClasses(layer as never, { downHalo: animateAlert })
                    registerElevated(`1:down-halo:${i}`, layer)
                  }}
                  piece={piece}
                  color={DOWN_COLOR}
                  weight={14}
                  opacity={isSpotlightDimmed ? 0.2 : 0.65}
                  lineCap="round"
                  className={animateAlert ? 'link-down-blink-halo' : undefined}
                />
              ))}
            {showErrorPulse && !dimmed &&
              l.paths.whole.map((piece, i) => (
                <ArcStrokePolyline
                  key={`${l.key}:err-halo:${i}`}
                  layerRef={(layer) => {
                    syncAlertClasses(layer as never, { errorHalo: animateAlert })
                    registerElevated(`1:err-halo:${i}`, layer)
                  }}
                  piece={piece}
                  color={ERROR_HALO_COLOR}
                  weight={Math.max(sel.weight + 7, 12)}
                  opacity={isSpotlightDimmed ? 0.16 : 0.45}
                  lineCap="round"
                  className={animateAlert ? 'link-error-pulse-halo' : undefined}
                />
              ))}
            {isCriticalReliability && !dimmed &&
              l.paths.whole.map((piece, i) => (
                <ArcStrokePolyline
                  key={`${l.key}:rel-crit-halo:${i}`}
                  layerRef={(layer) => registerElevated(`1:rel-crit-halo:${i}`, layer)}
                  piece={piece}
                  color={theme.reliability.critical}
                  weight={Math.max(sel.weight + 6, 10)}
                  opacity={isSpotlightDimmed ? 0.12 : 0.25}
                  lineCap="round"
                  className="link-reliability-critical-halo"
                />
              ))}
            {separateCenter && l.paths.whole.map((piece, i) => (
              <Fragment key={`${l.key}:health:${i}:${outerDashes ? 'outer' : 'plain'}`}>
                {outerDashes && (
                  <ArcStrokePolyline
                    layerRef={(layer) => registerElevated(`2:health:${i}`, layer)}
                    piece={piece}
                    color={alertColor ?? (reliabilityShown ? reliabilityStrokeColor : theme.text.secondary)}
                    weight={basePathOptions.weight + 6}
                    opacity={basePathOptions.opacity}
                    dashArray={outerDashes}
                    lineCap="butt"
                    className="link-health-dashes"
                  />
                )}
                {/* Keep outer dashes and underlying links out of the selected source pattern. */}
                <ArcStrokePolyline
                  layerRef={(layer) => registerElevated(`2:separator:${i}`, layer)}
                  piece={piece}
                  color={theme.map.background}
                  weight={basePathOptions.weight + 2}
                  opacity={dimmed || isSpotlightDimmed ? basePathOptions.opacity : 1}
                  className="link-health-separator"
                />
              </Fragment>
            ))}
            {strokes.map(({ points, kind, side }, i) => {
              // Leaflet appends newly mounted layers. Repaint the center above a new outer stroke.
              const k = `${side}:${i}:${outerDashes ? 'outer' : separateCenter ? 'isolated' : 'plain'}`
              const style = l.coverage && sourceStyles[kind]
              return (
                <ArcStrokePolyline
                  key={`${l.key}:${k}`}
                  layerRef={
                    isDown || hasErrors || elevate
                      ? (layer) => {
                          if (isDown || hasErrors) {
                            syncAlertClasses(layer as never, { downLine: isDown && animateAlert, errorLine: showErrorPulse && animateAlert })
                          }
                          registerElevated(`2:stroke:${k}`, layer)
                        }
                      : undefined
                  }
                  piece={points}
                  color={colors[side]}
                  weight={basePathOptions.weight}
                  opacity={basePathOptions.opacity}
                  dashArray={style ? style.dashArray : strokeDashArray}
                  lineCap={style?.lineCap}
                  className={className}
                />
              )
            })}
            {l.paths.whole.map((piece, i) => (
              <ArcHitPolyline
                key={`${l.key}:hit:${i}`}
                layerRef={elevate ? (layer) => registerElevated(`3:hit:${i}`, layer) : undefined}
                piece={piece}
                line={l}
                hoverSpotlight={hoverSpotlight || pickerOn}
                overlapProbe={pickerOn}
                mobile={mobile}
                onToggleLine={handleToggleLine}
                onHoverEnter={handleHoverEnter}
                onHoverLeave={handleHoverLeave}
                onTooltipOpen={handleTooltipOpen}
              >
                {i === 0 && (
                  <ArcTooltip
                    line={l}
                    live={live}
                    dirs={dirs}
                    reliability={relMatch}
                    reliabilityWindow={reliabilityWindow}
                  />
                )}
              </ArcHitPolyline>
            ))}
          </Fragment>
        )
      })}
      {alertBadges.length > 0 && !dimmed && (
        <Pane name="linkErrors" pane="mapPane" style={{ zIndex: 660 }}>
          {alertBadges.map(({ line: l, kind, label }) => (
            <StableHtmlMarker
              key={`${kind}-badge:${l.key}`}
              position={l.halves.mid}
              pane="linkErrors"
              html={`<div class="${
                kind === 'down' ? 'link-down-blink-pill' : kind === 'error' ? 'link-error-pulse-pill' : ''
              }" style="${
                kind === 'down' ? DOWN_PILL_STYLE : kind === 'error' ? ERROR_PILL_STYLE : BFD_FLAP_PILL_STYLE
              }">${escapeHtml(label)}</div>`}
              eventHandlers={{
                click: (e) => {
                  e.originalEvent?.stopPropagation()
                  if (activePicker) closePicker()
                  toggleSelection(l, isAdditiveClick(e.originalEvent))
                },
              }}
            />
          ))}
        </Pane>
      )}
      {(selected || focused || Boolean(activeHighlight) || pickerOpen) && (
        <ClearOnMapClick
          onClear={() => {
            if (pickerOpen) {
              const pinned = activePicker?.pinned
              closePicker()
              // a pinned list takes the first empty-map click for itself, keeping the selection
              if (pinned) return
            }
            if (selected) choose(null)
            if (focused || activeHighlight) onClearFocus?.()
          }}
        />
      )}
      {!dimmed && ((!liveHidden && !!live?.size) || metric || reliabilityShown) && (
        <ArcLabels
          lines={labelLines}
          live={liveHidden ? NO_LIVE : (live ?? NO_LIVE)}
          sites={sites}
          circles={circles}
          metric={metric}
          reliabilityShown={reliabilityShown}
          reliabilityMap={reliabilityMap}
          downKeys={downMap}
        />
      )}
      {(previewLine ?? selectedLine) && <EndLabels line={(previewLine ?? selectedLine)!} />}
      {activePicker && pickerOpen && (
        <OverlapPathPicker
          anchor={activePicker.anchor}
          rows={pickerRows}
          previewKey={activePreview}
          selectedKeys={selected ?? NO_SELECTION}
          pinned={activePicker.pinned}
          query={filter}
          onQuery={setFilter}
          onPin={pinList}
          onPointerEnter={() => stopTimers(box)}
          onPointerLeave={() => {
            if (box.list && !box.list.pinned) closeSoon()
          }}
          onPreview={setPreviewKey}
          onSelect={(line, ev) => {
            if (isAdditiveClick(ev)) {
              // building a comparison: the list stays, and stays put
              pinList()
              return choose(line, { additive: true })
            }
            closePicker()
            choose(line, { overlapKeys: pickerRows.map((r) => r.key) })
          }}
          onClose={closePicker}
          mobile={mobile}
        />
      )}
    </>
  )
}
