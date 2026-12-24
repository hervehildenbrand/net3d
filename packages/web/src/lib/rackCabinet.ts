import {
  LEFT_MANAGER_OFFSET_M,
  RIGHT_MANAGER_OFFSET_M,
  U_METERS,
  type DeviceBox,
  type RackPlacement,
} from '@net3d/shared'
import type { RackView } from '../store/useAppStore'
import { utilT, type DeviceLiveSummary } from './liveTelemetry'
import { sortWithLoadHysteresis } from './stableSort'

export interface BoxPart {
  position: [number, number, number]
  scale: [number, number, number]
}

export interface CabinetFrameGeometry {
  /** Structural posts, top/bottom rails, and overhead cable ladder. */
  members: BoxPart[]
  /** Left (outgoing trunk) and right (intra-rack) external vertical cable manager troughs. */
  managers: BoxPart[]
}

export interface URulerLabel {
  u: number
  text: string
  frontPos: [number, number, number]
  rearPos: [number, number, number]
}

export interface URulerGeometry {
  ticks: BoxPart[]
  labels: URulerLabel[]
}

export interface DeviceBezelMeter {
  y: number
  x: number
  frontZ: number
  rearZ: number
  trackW: number
  fillW: number
  fillCenterX: number
  h: number
  color: string
}

export interface BezelMeterAnimState {
  fillW: number
  r: number
  g: number
  b: number
  colorHex: string
}

export interface BezelMeterAnimStep {
  state: BezelMeterAnimState
  colorHex: string
  settled: boolean
}

const BEZEL_METER_SMOOTH_SPEED = 6.0
const BEZEL_METER_MAX_DT_S = 1 / 30
const BEZEL_METER_FILL_EPS = 1e-3
const BEZEL_METER_COLOR_EPS = 1.0

function parseHexColor(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  if (clean.length !== 6) return [71, 85, 105]
  const n = parseInt(clean, 16)
  if (Number.isNaN(n)) return [71, 85, 105]
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
}

function formatHexColor(r: number, g: number, b: number): string {
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${ch(r)}${ch(g)}${ch(b)}`
}

/** Capture an initial bezel-meter animation state matching the current target (no mount jump). */
export function createBezelMeterAnimState(fillW: number, colorHex: string): BezelMeterAnimState {
  const [r, g, b] = parseHexColor(colorHex)
  return { fillW, r, g, b, colorHex }
}

/**
 * Exponentially damp a bezel meter's width and color toward its latest telemetry target.
 * Reports `settled: true` once within epsilon so `<Canvas frameloop="demand">` can go idle.
 */
export function stepBezelMeterAnim(
  current: BezelMeterAnimState,
  targetFillW: number,
  targetColorHex: string,
  dtSeconds: number,
  reducedMotion = false,
): BezelMeterAnimStep {
  const [tr, tg, tb] = parseHexColor(targetColorHex)
  if (reducedMotion) {
    return {
      state: { fillW: targetFillW, r: tr, g: tg, b: tb, colorHex: targetColorHex },
      colorHex: targetColorHex,
      settled: true,
    }
  }

  const dt = Math.max(0, Math.min(dtSeconds, BEZEL_METER_MAX_DT_S))
  const alpha = dt === 0 ? 0 : 1 - Math.exp(-BEZEL_METER_SMOOTH_SPEED * dt)
  const fillW = current.fillW + (targetFillW - current.fillW) * alpha
  const r = current.r + (tr - current.r) * alpha
  const g = current.g + (tg - current.g) * alpha
  const b = current.b + (tb - current.b) * alpha

  const settled =
    Math.abs(fillW - targetFillW) <= BEZEL_METER_FILL_EPS &&
    Math.abs(r - tr) <= BEZEL_METER_COLOR_EPS &&
    Math.abs(g - tg) <= BEZEL_METER_COLOR_EPS &&
    Math.abs(b - tb) <= BEZEL_METER_COLOR_EPS

  if (settled) {
    return {
      state: { fillW: targetFillW, r: tr, g: tg, b: tb, colorHex: targetColorHex },
      colorHex: targetColorHex,
      settled: true,
    }
  }

  const colorHex = formatHexColor(r, g, b)
  return {
    state: { fillW, r, g, b, colorHex },
    colorHex,
    settled: false,
  }
}

export interface CableLaneSpec {
  channelX: number
  frontChannelZ: number
  rearChannelZ: number
  frontDuctX: number
}

export interface CameraPose {
  position: [number, number, number]
  target: [number, number, number]
}

const POST_W = 0.028
const RAIL_H = 0.026
const MANAGER_W = 0.085
const MANAGER_LANE_PITCH = 0.011

/**
 * Build a 4-post 19" steel cabinet frame, top/bottom collars, overhead cable waterfall ladder,
 * and external left/right vertical cable management troughs.
 */
export function buildCabinetFrame(p: RackPlacement): CabinetFrameGeometry {
  const hw = p.width / 2
  const hd = p.depth / 2
  const cy = p.height / 2
  const topY = p.height + RAIL_H / 2
  const botY = RAIL_H / 2

  const members: BoxPart[] = [
    // 4 vertical corner mounting posts
    { position: [p.x - hw, cy, p.z + hd], scale: [POST_W, p.height, POST_W] },
    { position: [p.x + hw, cy, p.z + hd], scale: [POST_W, p.height, POST_W] },
    { position: [p.x - hw, cy, p.z - hd], scale: [POST_W, p.height, POST_W] },
    { position: [p.x + hw, cy, p.z - hd], scale: [POST_W, p.height, POST_W] },
    // Top perimeter collar (front, rear, left, right)
    { position: [p.x, topY, p.z + hd], scale: [p.width + POST_W, RAIL_H, POST_W] },
    { position: [p.x, topY, p.z - hd], scale: [p.width + POST_W, RAIL_H, POST_W] },
    { position: [p.x - hw, topY, p.z], scale: [POST_W, RAIL_H, p.depth] },
    { position: [p.x + hw, topY, p.z], scale: [POST_W, RAIL_H, p.depth] },
    // Bottom perimeter collar
    { position: [p.x, botY, p.z + hd], scale: [p.width + POST_W, RAIL_H, POST_W] },
    { position: [p.x, botY, p.z - hd], scale: [p.width + POST_W, RAIL_H, POST_W] },
    { position: [p.x - hw, botY, p.z], scale: [POST_W, RAIL_H, p.depth] },
    { position: [p.x + hw, botY, p.z], scale: [POST_W, RAIL_H, p.depth] },
    // Overhead rear cable waterfall / exit bar
    { position: [p.x, p.height + 0.08, p.z - hd + 0.06], scale: [p.width + 0.26, 0.02, 0.08] },
  ]

  const mgrH = Math.max(0.2, p.height - 0.04)
  const mgrD = p.depth * 0.84
  const managers: BoxPart[] = [
    // Left manager: outgoing inter-rack trunks
    {
      position: [p.x - hw - LEFT_MANAGER_OFFSET_M - MANAGER_W / 2 + 0.015, cy, p.z],
      scale: [MANAGER_W, mgrH, mgrD],
    },
    // Right manager: intra-rack vertical cabling
    {
      position: [p.x + hw + RIGHT_MANAGER_OFFSET_M + MANAGER_W / 2 - 0.015, cy, p.z],
      scale: [MANAGER_W, mgrH, mgrD],
    },
  ]

  return { members, managers }
}

/** Generate per-U tick marks and major U labels (U1, every 5U, and top U) along the cabinet posts. */
export function buildURulerTicks(p: RackPlacement, uHeight: number): URulerGeometry {
  const hw = p.width / 2
  const hd = p.depth / 2
  const ticks: BoxPart[] = []
  const labels: URulerLabel[] = []

  for (let u = 1; u <= uHeight; u++) {
    const y = (u - 0.5) * U_METERS
    const major = u === 1 || u % 5 === 0 || u === uHeight
    ticks.push({
      position: [p.x - hw - POST_W / 2 - 0.004, y, p.z + hd],
      scale: [major ? 0.018 : 0.009, 0.003, 0.004],
    })
    if (major) {
      labels.push({
        u,
        text: `U${u}`,
        frontPos: [p.x - hw - POST_W - 0.014, y, p.z + hd + 0.004],
        rearPos: [p.x + hw + POST_W + 0.014, y, p.z - hd - 0.004],
      })
    }
  }
  return { ticks, labels }
}

/**
 * Compute front & rear embedded live-utilization bezel bars for a mounted device.
 * Returns null when the device has no active/stale telemetry color.
 */
export function buildDeviceBezelMeter(
  box: DeviceBox,
  summary: DeviceLiveSummary | undefined,
): DeviceBezelMeter | null {
  if (!summary || !summary.color) return null
  const trackW = box.w * 0.86
  const frac =
    (summary.downCount ?? 0) > 0 || (summary.errorRate ?? 0) > 0 || summary.stale
      ? 1
      : summary.maxPct !== null
        ? Math.max(0.08, utilT(summary.maxPct))
        : 0.12
  const fillW = trackW * frac
  const left = box.x - trackW / 2
  const h = Math.min(0.007, Math.max(0.004, box.h * 0.16))
  const y = box.y - box.h / 2 + h / 2 + 0.002
  return {
    y,
    x: box.x,
    frontZ: box.z + box.d / 2 + 0.0025,
    rearZ: box.z - box.d / 2 - 0.0025,
    trackW,
    fillW,
    fillCenterX: left + fillW / 2,
    h,
    color: summary.color,
  }
}

/**
 * Assign structured external vertical cable-manager lanes grouped by source switch / role so
 * parallel runs from the same ToR leaf bundle neatly instead of overlapping into one curtain.
 */
export function assignCableLanes(
  p: RackPlacement,
  cables: { id: string; groupKey: string; frontOnly: boolean }[],
): Map<string, CableLaneSpec> {
  const groups = new Map<string, number>()
  const counts = new Map<string, number>()
  const baseRightX = p.x + p.width / 2 + RIGHT_MANAGER_OFFSET_M
  const baseLeftFrontX = p.x - p.width / 2 - LEFT_MANAGER_OFFSET_M * 0.65
  const baseFrontZ = p.z + p.depth / 2 + 0.045
  const baseRearZ = p.z - p.depth / 2 - 0.045

  const out = new Map<string, CableLaneSpec>()
  let frontIdx = 0

  for (const c of cables) {
    if (!groups.has(c.groupKey)) groups.set(c.groupKey, groups.size)
    const gIdx = groups.get(c.groupKey)!
    const localIdx = counts.get(c.groupKey) ?? 0
    counts.set(c.groupKey, localIdx + 1)

    const bandOffset = (gIdx % 5) * 0.018 + (localIdx % 3) * 0.004
    const depthStep = (localIdx % 4) * MANAGER_LANE_PITCH

    if (c.frontOnly) {
      const f = frontIdx++
      out.set(c.id, {
        channelX: baseRightX + bandOffset,
        frontChannelZ: baseFrontZ + (f % 4) * 0.012,
        rearChannelZ: baseRearZ,
        frontDuctX: baseLeftFrontX - (f % 4) * 0.012,
      })
    } else {
      out.set(c.id, {
        channelX: baseRightX + bandOffset,
        frontChannelZ: baseFrontZ + depthStep * 0.5,
        rearChannelZ: baseRearZ - depthStep,
        frontDuctX: baseLeftFrontX,
      })
    }
  }
  return out
}

export interface TrunkBadgeCandidate {
  id: string
  localDevice: string
  localDevices?: string[]
  count: number
  cableIds: string[]
  chainCableIds: string[]
  rxBps: number | null
  txBps: number | null
  downCount?: number
  errorRate?: number
}

export interface TrunkBadgeSelection<T extends TrunkBadgeCandidate> {
  visible: T[]
  overflowCount: number
  overflowLinkCount: number
}

/**
 * Assign each outgoing trunk to one of 4 vertical cable-manager X lanes strictly from
 * deterministic topology ID order so 2s live-bps re-sorting never jumps 3D trunk cables laterally.
 */
export function assignTrunkChannelX<T extends { id: string }>(
  trunks: readonly T[],
  leftChannelX: number,
  laneSpacingM = 0.014,
): Map<string, number> {
  const sortedIds = [...trunks].map((t) => t.id).sort((a, b) => a.localeCompare(b))
  const out = new Map<string, number>()
  for (let i = 0; i < sortedIds.length; i++) {
    out.set(sortedIds[i]!, leftChannelX - (i % 4) * laneSpacingM)
  }
  return out
}

/**
 * Cap 3D outgoing trunk badges on high-fanout racks (e.g., spine/distribution racks with 40+
 * destination racks) so HTML badges never pile up on top of each other. Actively erroring, traced,
 * hovered, and focused-device trunks promote to the top; remaining slots go to the busiest trunks
 * with optional sticky-order hysteresis (`prevVisibleOrder`) to prevent 2s badge thrashing.
 */
export function selectVisibleTrunkBadges<T extends TrunkBadgeCandidate>(
  trunks: readonly T[],
  opts: {
    maxBadges?: number
    highlightDeviceName?: string | null
    hoveredChainIds?: ReadonlySet<string> | null
    tracedCableIds?: ReadonlySet<string> | null
    prevVisibleOrder?: readonly string[]
  } = {},
): TrunkBadgeSelection<T> {
  const maxBadges = opts.maxBadges ?? 8
  if (trunks.length <= maxBadges) {
    return { visible: [...trunks], overflowCount: 0, overflowLinkCount: 0 }
  }
  const budget = Math.max(1, maxBadges - 1)
  const priority = (t: T): number => {
    if ((t.downCount ?? 0) > 0) return 5
    if ((t.errorRate ?? 0) > 0) return 4
    if (opts.tracedCableIds && t.chainCableIds.some((id) => opts.tracedCableIds!.has(id))) return 3
    if (opts.hoveredChainIds && t.chainCableIds.some((id) => opts.hoveredChainIds!.has(id))) return 2
    if (opts.highlightDeviceName) {
      const devs = t.localDevices ?? [t.localDevice]
      if (devs.includes(opts.highlightDeviceName)) return 1
    }
    return 0
  }

  const withMeta = trunks.map((t, idx) => ({ t, p: priority(t), idx }))
  const highPriority = withMeta.filter((x) => x.p > 0).sort((a, b) => b.p - a.p || a.idx - b.idx)
  const normal = withMeta.filter((x) => x.p === 0)

  let orderedNormal: { t: T; p: number; idx: number }[]
  if (opts.prevVisibleOrder && opts.prevVisibleOrder.length > 0) {
    orderedNormal = sortWithLoadHysteresis(normal, {
      idOf: (x) => x.t.id,
      severityOf: () => 0,
      loadOf: (x) =>
        x.t.rxBps !== null || x.t.txBps !== null ? Math.max(x.t.rxBps ?? 0, x.t.txBps ?? 0) : -1,
      tieBreak: (a, b) => a.idx - b.idx,
      prevOrder: opts.prevVisibleOrder,
    })
  } else {
    orderedNormal = normal
  }

  const ranked = [...highPriority, ...orderedNormal]
  const visible = ranked.slice(0, budget).map((x) => x.t)
  const overflow = ranked.slice(budget)
  const overflowLinkCount = overflow.reduce((s, x) => s + x.t.count, 0)
  return { visible, overflowCount: overflow.length, overflowLinkCount }
}

/**
 * Compute camera position + look-at target for each 3D cabinet preset.
 * Scales smoothly with cabinet height (42U–47U+) while staying strictly within 3.10 m
 * of the rack center (safely inside DEFAULT_THRESHOLDS.rackExitRearm = 3.3 m).
 * When the right-hand RackLivePanel/DevicePanel is open, shift target slightly right
 * in camera space so the 3D cabinet centers cleanly in the unobstructed left viewport.
 */
export function computeRackCameraPose(
  p: RackPlacement,
  view: RackView,
  panelOpen: boolean,
  sitesMenuOpen = false,
): CameraPose {
  const cy = p.height * 0.58
  const camY = p.height * 0.60
  const shift = panelOpen ? (sitesMenuOpen ? -0.06 : 0.24) : sitesMenuOpen ? -0.26 : 0
  const dist = Math.min(3.08, Math.max(2.92, p.height * 1.52))

  switch (view) {
    case 'front':
      return {
        position: [p.x + 0.1 + shift, camY, p.z + dist],
        target: [p.x + shift, cy, p.z],
      }
    case 'rear':
      return {
        position: [p.x - 0.1 - shift, camY, p.z - dist],
        target: [p.x - shift, cy, p.z],
      }
    case 'left':
      return {
        position: [p.x - dist * 0.96, camY, p.z + 0.2 + shift],
        target: [p.x, cy, p.z + shift],
      }
    case 'right':
      return {
        position: [p.x + dist * 0.96, camY, p.z - 0.2 - shift],
        target: [p.x, cy, p.z - shift],
      }
    case 'iso':
    default:
      return {
        position: [p.x + dist * 0.375 + shift * 0.88, camY, p.z + dist * 0.927 - shift * 0.35],
        target: [p.x + shift * 0.88, cy, p.z - shift * 0.35],
      }
  }
}
