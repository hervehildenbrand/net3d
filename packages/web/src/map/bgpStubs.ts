/**
 * Pure Model A (radial external stubs) layout, filtering, and styling helpers
 * for BGP Transit, IXP Peering, PNI, and DDoS Scrubbing map overlays.
 * No Leaflet/DOM imports — runs directly in Vitest node environment.
 */
import {
  activeTotalErrorRate,
  formatBps,
  compactBps,
  formatCapacityShort,
  formatStubPrefixSummary,
  isBgpStubDown,
  isPortAdminDown,
  portCritOpticLabels,
  type BgpCategory,
  type BgpExternalStub,
  type BgpLiveRate,
} from '@net3d/shared'
import { MARKER_RADIUS, type LabelBox, type MarkerCircle } from './arcLabels'

export interface ScreenPoint {
  x: number
  y: number
}

export interface BgpPillText {
  header: string
  bandwidthLine: string | null
  subline: string
  utilPct: number | null
}

export interface PlacedBgpStub {
  stub: BgpExternalStub
  origin: ScreenPoint
  tip: ScreenPoint
  angle: number
  box: LabelBox
  header: string
  bandwidthLine: string | null
  subline: string
  utilPct: number | null
}

export interface BgpStubVisual {
  lineColor: string
  lineWeight: number
  dashArray?: string
  bg: string
  border: string
  text: string
  subText: string
  borderRadius: number
  opacity: number
  pulse: boolean
}

const TWO_PI = Math.PI * 2
const PILL_CHAR_W = 6.7
const PILL_MIN_W = 88
const PILL_MAX_W = 216
const PILL_H_2LINE = 34
const PILL_H_3LINE = 46
const PILL_PAD = 3

function normalizePositive(angle: number): number {
  const r = angle % TWO_PI
  return r < 0 ? r + TWO_PI : r
}

function normalizeSigned(angle: number): number {
  let r = normalizePositive(angle)
  if (r > Math.PI) r -= TWO_PI
  return r
}

const CATEGORY_ORDER: Record<BgpCategory, number> = {
  transit: 1,
  ixp: 2,
  pni: 3,
  scrub: 4,
}

/** Summed active error rate (errors/sec) across all fresh physical links on a BGP stub. */
export function stubActiveErrorRate(stub: BgpExternalStub): number {
  let total = 0
  for (const lnk of stub.links ?? []) {
    if (lnk.stale || isPortAdminDown(lnk.adminState)) continue
    total += activeTotalErrorRate(lnk.health)
  }
  return total
}

/** True when any fresh, non-admin-down physical link on a BGP stub reports BFD DOWN. */
export function stubBfdDown(stub: BgpExternalStub): boolean {
  for (const lnk of stub.links ?? []) {
    if (lnk.stale || isPortAdminDown(lnk.adminState)) continue
    const bfd = lnk.health?.bfd
    if (bfd && !bfd.stale && bfd.state?.toUpperCase() === 'DOWN') return true
  }
  return false
}

/** Compact critical optical DOM alert label across fresh, non-down, non-admin-down BGP links. */
export function stubCritOpticAlert(stub: BgpExternalStub): string | null {
  const labels: string[] = []
  for (const lnk of stub.links ?? []) {
    if (lnk.stale) continue
    for (const label of portCritOpticLabels(lnk.health, lnk.operState, lnk.adminState)) {
      if (!labels.includes(label)) labels.push(label)
    }
  }
  if (labels.length === 0) return null
  return labels.length === 1 ? labels[0]! : 'OPTIC ALM'
}

/** True when a non-down BGP stub has active interface errors, BFD down, or critical optic DOM alarms. */
export function stubHasCriticalError(stub: BgpExternalStub): boolean {
  return stubActiveErrorRate(stub) > 0 || stubBfdDown(stub) || Boolean(stubCritOpticAlert(stub))
}

function placementRank(stub: BgpExternalStub): number {
  if (isBgpStubDown(stub)) return -0.5
  if (stub.scrubActive) return 0
  if (stubHasCriticalError(stub)) return 0.5
  return CATEGORY_ORDER[stub.category]
}

/** Exclude BGP categories the user toggled off. */
export function filterVisibleBgpStubs(
  stubs: readonly BgpExternalStub[],
  hiddenCategories: ReadonlySet<BgpCategory>,
): BgpExternalStub[] {
  return stubs.filter((s) => !hiddenCategories.has(s.category))
}

/** Deterministic placement order: active scrub first, then transit, ixp, pni, standby scrub. */
export function sortStubsForPlacement(stubs: readonly BgpExternalStub[]): BgpExternalStub[] {
  return [...stubs].sort((a, b) => placementRank(a) - placementRank(b) || a.id.localeCompare(b.id))
}

/**
 * Given angles (radians) already occupied around a site, return the center and
 * angular span of the widest open circular sector.
 */
export function findWidestGap(blockedAngles: readonly number[]): { center: number; span: number } {
  if (blockedAngles.length === 0) {
    return { center: -Math.PI / 4, span: TWO_PI }
  }
  const sorted = blockedAngles.map(normalizePositive).sort((a, b) => a - b)
  let bestStart = sorted[0]!
  let bestSpan = -1
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!
    const b = i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + TWO_PI
    const span = b - a
    if (span > bestSpan) {
      bestSpan = span
      bestStart = a
    }
  }
  return {
    center: normalizeSigned(bestStart + bestSpan / 2),
    span: bestSpan,
  }
}

/**
 * Collect blocked screen-space bearings around each site from both incident
 * backbone/circuit edges and nearby sites (so close pairs of sites fan away
 * from each other).
 */
export function computeBlockedAngles(
  sitePoints: ReadonlyMap<string, ScreenPoint>,
  edges: readonly [string, string][],
  nearbyRadiusPx = 140,
): Map<string, number[]> {
  const blocked = new Map<string, number[]>()
  for (const name of sitePoints.keys()) blocked.set(name, [])

  const addBearing = (from: string, toPt: ScreenPoint) => {
    const p = sitePoints.get(from)
    if (!p) return
    const dx = toPt.x - p.x
    const dy = toPt.y - p.y
    if (dx === 0 && dy === 0) return
    blocked.get(from)!.push(Math.atan2(dy, dx))
  }

  for (const [a, b] of edges) {
    const pa = sitePoints.get(a)
    const pb = sitePoints.get(b)
    if (!pa || !pb) continue
    addBearing(a, pb)
    addBearing(b, pa)
  }

  const entries = [...sitePoints.entries()]
  for (let i = 0; i < entries.length; i++) {
    const [nameA, pa] = entries[i]!
    for (let j = i + 1; j < entries.length; j++) {
      const [nameB, pb] = entries[j]!
      const dist = Math.hypot(pb.x - pa.x, pb.y - pa.y)
      if (dist > 0 && dist <= nearbyRadiusPx) {
        addBearing(nameA, pb)
        addBearing(nameB, pa)
      }
    }
  }

  return blocked
}

function stubUtilPct(live: BgpLiveRate | null): number | null {
  if (!live || live.stale || !live.capacityBps || live.capacityBps <= 0) return null
  if (live.rxBps === null && live.txBps === null) return null
  const peak = Math.max(live.rxBps ?? 0, live.txBps ?? 0)
  return (peak / live.capacityBps) * 100
}

function stubPortTag(stub: BgpExternalStub): string | null {
  if (stub.links && stub.links.length === 1) return stub.links[0]!.interface
  if (stub.links && stub.links.length > 1) return `${stub.links.length} ports`
  if (stub.interfaces.length === 1) {
    const colon = stub.interfaces[0]!.indexOf(':')
    return colon >= 0 ? stub.interfaces[0]!.slice(colon + 1) : stub.interfaces[0]!
  }
  if (stub.interfaces.length > 1) return `${stub.interfaces.length} ports`
  return null
}

function formatBandwidthLine(live: BgpLiveRate | null): string | null {
  if (!live) return null
  const cap = formatCapacityShort(live.capacityBps)
  if (live.stale) return cap ? `stale · ${cap}` : 'stale'
  if (live.rxBps !== null || live.txBps !== null) {
    const rate = `↓${compactBps(live.rxBps)} ↑${compactBps(live.txBps)}`
    return cap ? `${rate} · ${cap}` : rate
  }
  return cap
}

/** Compact 2-to-3 line pill text for a map stub: header, live bandwidth + speed, port + prefixes. */
export function bgpPillText(stub: BgpExternalStub): BgpPillText {
  const prefixes = formatStubPrefixSummary(stub)
  const portTag = stubPortTag(stub)
  const cap = formatCapacityShort(stub.live?.capacityBps)
  const utilPct = stubUtilPct(stub.live)

  if (stub.category === 'scrub') {
    if (stub.scrubActive) {
      return {
        header: `⚠ SCRUB ACTIVE · ${stub.label}`,
        bandwidthLine: formatBandwidthLine(stub.live),
        subline: portTag ? `${portTag} · ${prefixes}` : prefixes,
        utilPct,
      }
    }
    const standbyLabel = cap ? `standby · ${cap}` : 'standby'
    if (portTag) {
      return {
        header: stub.label,
        bandwidthLine: standbyLabel,
        subline: portTag,
        utilPct,
      }
    }
    return {
      header: stub.label,
      bandwidthLine: null,
      subline: standbyLabel,
      utilPct,
    }
  }

  let header = stub.label
  if (stub.category === 'ixp') {
    const suffix =
      stub.exchanges.length > 1
        ? `${stub.exchanges.length} IXs`
        : stub.sessionsUp < stub.sessionsTotal
          ? `${stub.sessionsUp}/${stub.sessionsTotal}p`
          : `${stub.sessionsTotal}p`
    header = `${stub.label} · ${suffix}`
  }

  const bandwidthLine = formatBandwidthLine(stub.live)
  const subline = portTag && (bandwidthLine !== null || (stub.links && stub.links.length > 0))
    ? `${portTag} · ${prefixes}`
    : prefixes

  return {
    header,
    bandwidthLine,
    subline,
    utilPct,
  }
}

function estimatePillDimensions(header: string, bandwidthLine: string | null, subline: string): { w: number; h: number } {
  const chars = Math.max(header.length, bandwidthLine ? bandwidthLine.length + 2 : 0, subline.length)
  const w = Math.min(PILL_MAX_W, Math.max(PILL_MIN_W, Math.ceil(chars * PILL_CHAR_W + 22)))
  return { w, h: bandwidthLine ? PILL_H_3LINE : PILL_H_2LINE }
}

function makePillBox(key: string, cx: number, cy: number, w: number, h: number, priority: number): LabelBox {
  const paddedW = w + PILL_PAD * 2
  const paddedH = h + PILL_PAD * 2
  return {
    key,
    x: cx - paddedW / 2,
    y: cy - paddedH / 2,
    w: paddedW,
    h: paddedH,
    priority,
  }
}

function overlapArea(a: LabelBox, b: LabelBox): number {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  return ox * oy
}

function hitsAnyMarker(box: LabelBox, markers: readonly MarkerCircle[]): boolean {
  for (const m of markers) {
    const cx = Math.max(box.x, Math.min(m.x, box.x + box.w))
    const cy = Math.max(box.y, Math.min(m.y, box.y + box.h))
    const dx = m.x - cx
    const dy = m.y - cy
    if (dx * dx + dy * dy < m.r * m.r) return true
  }
  return false
}

const ANGLE_OFFSETS = [0, 0.18, -0.18, 0.38, -0.38, 0.62, -0.62, 0.9, -0.9, 1.25, -1.25]
const RADIUS_STEPS = [0, 28, 58, 90, 124, 160]

export type MapRightDock = 'none' | 'alarms' | 'bgp-external'

/**
 * Decide which right-hand map dock owns the slot below SiteSearch:
 * External Traffic replaces Alarms whenever BGP external is enabled with stubs;
 * full-height drawers hide both.
 */
export function resolveMapRightDock(opts: {
  onMap: boolean
  telemetryAvailable: boolean
  drawerOpen: boolean
  bgpVisible: boolean
  hasBgpStubs: boolean
}): MapRightDock {
  if (!opts.onMap || !opts.telemetryAvailable || opts.drawerOpen) return 'none'
  if (opts.bgpVisible && opts.hasBgpStubs) return 'bgp-external'
  return 'alarms'
}

/**
 * Screen-space keep-out boxes for the viewport edges and fixed map HUD panels
 * (top bar, top-left view toolbar, bottom-left MapLegend, bottom-right corner) so radial BGP pills
 * never clip off-screen or slide behind the legend.
 */
export function hudBlockedBoxes(
  width: number,
  height: number,
  opts?: { alarmsPanelOpen?: boolean; bgpPanelOpen?: boolean },
): LabelBox[] {
  if (width <= 0 || height <= 0) return []
  const edge = 6
  const boxes: LabelBox[] = [
    { key: 'hud:top', x: 0, y: 0, w: width, h: 92, priority: 100 },
    { key: 'hud:bottom', x: 0, y: Math.max(0, height - edge), w: width, h: edge, priority: 100 },
    { key: 'hud:left', x: 0, y: 0, w: edge, h: height, priority: 100 },
    { key: 'hud:right', x: Math.max(0, width - edge), y: 0, w: edge, h: height, priority: 100 },
    { key: 'hud:legend', x: 0, y: Math.max(0, height - 305), w: 318, h: 305, priority: 100 },
    // bottom-right corner: still reserved, and the alarms keep-out is sized to clear it
    { key: 'hud:layers', x: Math.max(0, width - 252), y: Math.max(0, height - 296), w: 252, h: 296, priority: 100 },
    // top-left view toolbar (below the top bar, wider when it wraps)
    { key: 'hud:toolbar', x: 0, y: 0, w: Math.min(width, 1000), h: 140, priority: 100 },
  ]
  if (opts?.bgpPanelOpen) {
    const extW = Math.min(392, width)
    const extH = Math.max(0, height - 98)
    if (extH > 0) {
      boxes.push({
        key: 'hud:bgp-external',
        x: Math.max(0, width - extW),
        y: 98,
        w: extW,
        h: extH,
        priority: 100,
      })
    }
  } else if (opts?.alarmsPanelOpen) {
    const alarmsW = Math.min(352, width)
    const layersTop = Math.max(0, height - 296)
    const maxAlarmsH = Math.max(0, layersTop - 98)
    const alarmsH = Math.min(maxAlarmsH, Math.max(140, height - 440))
    if (alarmsH > 0) {
      boxes.push({
        key: 'hud:alarms',
        x: Math.max(0, width - alarmsW),
        y: 98,
        w: alarmsW,
        h: alarmsH,
        priority: 100,
      })
    }
  }
  return boxes
}

/**
 * Place BGP radial stubs in screen space around their originating PoP sites,
 * fanning into each site's widest open angular sector and running a global
 * bounding-box collision pass against all site markers, HUD zones, and placed BGP pills.
 */
export function layoutBgpStubs(
  stubs: readonly BgpExternalStub[],
  sitePoints: ReadonlyMap<string, ScreenPoint>,
  edges: readonly [string, string][],
  siteMarkers?: readonly MarkerCircle[],
  blockedBoxes: readonly LabelBox[] = [],
): PlacedBgpStub[] {
  const bySite = new Map<string, BgpExternalStub[]>()
  for (const stub of stubs) {
    if (!sitePoints.has(stub.site)) continue
    const list = bySite.get(stub.site) ?? []
    list.push(stub)
    bySite.set(stub.site, list)
  }

  const blocked = computeBlockedAngles(sitePoints, edges)
  const markers: MarkerCircle[] =
    siteMarkers
      ? [...siteMarkers]
      : [...sitePoints.values()].map((p) => ({ x: p.x, y: p.y, r: MARKER_RADIUS + 4 }))

  // Sites with an active scrub place first so DDoS alerts claim prime space.
  const siteOrder = [...bySite.entries()].sort(([siteA, listA], [siteB, listB]) => {
    const activeA = listA.some((s) => s.scrubActive) ? 0 : 1
    const activeB = listB.some((s) => s.scrubActive) ? 0 : 1
    return activeA - activeB || siteA.localeCompare(siteB)
  })

  const placed: PlacedBgpStub[] = []
  const placedBoxes: LabelBox[] = [...blockedBoxes]

  for (const [site, rawStubs] of siteOrder) {
    const origin = sitePoints.get(site)!
    const sorted = sortStubsForPlacement(rawStubs)
    const gap = findWidestGap(blocked.get(site) ?? [])
    const n = sorted.length
    const usableSpan = Math.min(Math.max(gap.span * 0.78, Math.PI * 0.4), Math.PI * 1.45)

    for (let i = 0; i < n; i++) {
      const stub = sorted[i]!
      const { header, bandwidthLine, subline, utilPct } = bgpPillText(stub)
      const { w, h } = estimatePillDimensions(header, bandwidthLine, subline)
      const t = n === 1 ? 0 : i / (n - 1) - 0.5
      const idealAngle = normalizeSigned(gap.center + t * usableSpan)
      const baseRadius = (stub.scrubActive ? 92 : 82) + (n >= 4 && i % 2 === 1 ? 24 : 0)
      const priority = 10 - placementRank(stub)

      let chosen: { tip: ScreenPoint; angle: number; box: LabelBox } | null = null
      let bestFallback: { tip: ScreenPoint; angle: number; box: LabelBox; penalty: number } | null = null

      outer: for (const dr of RADIUS_STEPS) {
        const r = baseRadius + dr
        for (const da of ANGLE_OFFSETS) {
          const angle = normalizeSigned(idealAngle + da)
          const tip: ScreenPoint = {
            x: origin.x + Math.cos(angle) * r,
            y: origin.y + Math.sin(angle) * r,
          }
          const box = makePillBox(stub.id, tip.x, tip.y, w, h, priority)
          const markerHit = hitsAnyMarker(box, markers)
          let boxOverlap = 0
          for (const prev of placedBoxes) {
            boxOverlap += overlapArea(box, prev)
          }
          if (!markerHit && boxOverlap === 0) {
            chosen = { tip, angle, box }
            break outer
          }
          const penalty = (markerHit ? 100_000 : 0) + boxOverlap + dr * 2 + Math.abs(da) * 50
          if (!bestFallback || penalty < bestFallback.penalty) {
            bestFallback = { tip, angle, box, penalty }
          }
        }
      }

      const finalPos = chosen ?? bestFallback!
      placedBoxes.push(finalPos.box)
      placed.push({
        stub,
        origin,
        tip: finalPos.tip,
        angle: finalPos.angle,
        box: finalPos.box,
        header,
        bandwidthLine,
        subline,
        utilPct,
      })
    }
  }

  return placed
}

/** Visual encoding for each BGP stub category, selection, and cross-PoP highlight state. */
export function bgpStubVisual(
  stub: BgpExternalStub,
  opts: { selected: boolean; dimmed: boolean; highlighted: boolean },
): BgpStubVisual {
  const opacity = opts.dimmed ? 0.25 : stub.stale ? 0.65 : 1
  const boost = opts.selected || opts.highlighted ? 1 : 0

  if (isBgpStubDown(stub)) {
    const borderRadius = stub.category === 'transit' ? 12 : stub.category === 'pni' ? 10 : stub.category === 'scrub' ? 6 : 4
    return {
      lineColor: '#dc2626',
      lineWeight: 4.5 + boost,
      ...(stub.category === 'ixp' ? { dashArray: '5 4' } : {}),
      bg: '#dc2626',
      border: opts.selected ? '#7f1d1d' : '#dc2626',
      text: '#ffffff',
      subText: '#fee2e2',
      borderRadius,
      opacity: opts.dimmed ? 0.55 : 1,
      pulse: true,
    }
  }

  const applyActiveError = (base: BgpStubVisual): BgpStubVisual => {
    if (!stubHasCriticalError(stub)) return base
    return {
      ...base,
      lineColor: '#ea580c',
      lineWeight: 4 + boost,
      bg: opts.selected ? '#ffedd5' : '#fff7ed',
      border: '#ea580c',
      text: '#9a3412',
      subText: '#c2410c',
      opacity: opts.dimmed ? 0.55 : 1,
      pulse: true,
    }
  }

  if (stub.category === 'scrub') {
    if (stub.scrubActive) {
      return {
        lineColor: '#ea580c',
        lineWeight: 4 + boost,
        bg: '#ea580c',
        border: opts.selected ? '#7c2d12' : '#fed7aa',
        text: '#ffffff',
        subText: '#ffedd5',
        borderRadius: 6,
        opacity: opts.dimmed ? 0.5 : 1,
        pulse: true,
      }
    }
    return applyActiveError({
      lineColor: '#94a3b8',
      lineWeight: 1.8 + boost * 0.7,
      dashArray: '4 4',
      bg: '#f8fafc',
      border: opts.selected ? '#334155' : '#94a3b8',
      text: '#475569',
      subText: '#64748b',
      borderRadius: 4,
      opacity,
      pulse: false,
    })
  }

  if (stub.category === 'transit') {
    return applyActiveError({
      lineColor: '#7c3aed',
      lineWeight: 2.5 + boost,
      bg: opts.selected ? '#ede9fe' : '#faf5ff',
      border: '#7c3aed',
      text: '#4c1d95',
      subText: '#6d28d9',
      borderRadius: 12,
      opacity,
      pulse: false,
    })
  }

  if (stub.category === 'ixp') {
    return applyActiveError({
      lineColor: '#0d9488',
      lineWeight: 2 + boost,
      dashArray: '5 4',
      bg: opts.selected ? '#ccfbf1' : '#f0fdfa',
      border: '#0d9488',
      text: '#134e4a',
      subText: '#0f766e',
      borderRadius: 4,
      opacity,
      pulse: false,
    })
  }

  // pni
  return applyActiveError({
    lineColor: '#d97706',
    lineWeight: 2 + boost,
    bg: opts.selected ? '#fef3c7' : '#fffbeb',
    border: '#d97706',
    text: '#78350f',
    subText: '#b45309',
    borderRadius: 10,
    opacity,
    pulse: false,
  })
}

/** Cross-PoP ASN highlighting when hovering a BGP stub. */
export function bgpCrossPopHighlight(
  hoveredStub: BgpExternalStub | null,
  candidate: BgpExternalStub,
): 'normal' | 'highlighted' | 'dimmed' {
  if (!hoveredStub) return 'normal'
  if (hoveredStub.id === candidate.id) return 'highlighted'
  if (hoveredStub.asn !== null && candidate.asns.includes(hoveredStub.asn)) return 'highlighted'
  return 'dimmed'
}

/** Single-line summary of live interface rate for tooltips and drawer headers. */
export function bgpLiveSummary(live: BgpLiveRate | null): string | null {
  if (!live || (live.rxBps === null && live.txBps === null)) return null
  const rx = live.rxBps !== null ? `↓ ${formatBps(live.rxBps)}` : '↓ —'
  const tx = live.txBps !== null ? `↑ ${formatBps(live.txBps)}` : '↑ —'
  let pctStr = ''
  if (live.capacityBps && live.capacityBps > 0) {
    const peak = Math.max(live.rxBps ?? 0, live.txBps ?? 0)
    const pct = (peak / live.capacityBps) * 100
    pctStr = ` (${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%)`
  }
  return `${rx} · ${tx}${pctStr}${live.stale ? ' · stale' : ''}`
}

/** Safe HTML escaping for Leaflet divIcon strings. */
export function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
