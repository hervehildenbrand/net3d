import {
  sanitizeTempSensorThresholds,
  type DeviceHardwareSummary,
  type DeviceTightestTemp,
  type SiteDevicesTelemetry,
} from './devicehealth'
import type { RackPlacement } from './layout'
import type { LayoutRoom, RoomRect } from './sitelayout'

export type ThermalMetric = 'ambient' | 'peak'
export type ThermalScale = 'ashrae' | 'relative'
export type AmbientSource = 'inlet' | 'min-sensor' | 'none'

export interface ThermalDomain {
  minC: number
  maxC: number
  warnC: number
  critC: number
}

export interface RackDeviceThermal {
  deviceName: string
  ambientTempC: number | null
  ambientSource: AmbientSource
  peakTempC: number | null
}

export type RackTightestTemp = DeviceTightestTemp & { deviceName: string }

export interface RackThermalSummary {
  ambientTempC: number | null
  ambientSource: AmbientSource
  /** Hottest valid reading in the rack, whatever its limit. */
  peakTempC: number | null
  /** Device sensor closest to (or furthest over) its own limit in the rack. */
  tightest: RackTightestTemp | null
  deltaTempC: number | null
  sensorDeviceCount: number
  staleDeviceCount: number
  alarmCount: number
  devices: RackDeviceThermal[]
}

/** Light-floor slate used for racks with no fresh thermal telemetry. */
export const THERMAL_NO_DATA_HEX = '#cbd5e1'

/** Generic limit for chips whose device reports none (the old fixed scale's ceiling). */
export const PEAK_GENERIC_LIMIT_C = 85

const MIN_VALID_TEMP_C = 5
const MAX_VALID_TEMP_C = 125
const RELATIVE_MIN_SPAN_C = 4
/** Real inlets sit at the coolest sensor; PTX internal "inlets" are 11–37 °C above it. */
const INLET_MAX_ABOVE_COOLEST_C = 5

const INLET_SENSOR_RE = /(inlet|intake|ambient|air[_\s-]?in|front[_\s-]?(air|temp))/i
const EXHAUST_SENSOR_RE = /(exhaust|outlet|rear)/i
/** Disk chips read several degrees below the air around them, so they never stand in for intake air. */
const STORAGE_SENSOR_RE = /(sata|flash|ssd|nvme|disk|drive)/i

const ASHRAE_DOMAINS: Record<ThermalMetric, ThermalDomain> = {
  ambient: { minC: 18, maxC: 38, warnC: 27, critC: 32 },
  // Margin to each sensor's own limit (see `tempMarginC`), not an absolute temperature.
  peak: { minC: -40, maxC: 0, warnC: -10, critC: 0 },
}

const RAMP_STOPS: readonly (readonly [number, readonly [number, number, number]])[] = [
  [0.0, [56, 189, 248]],
  [0.25, [45, 212, 191]],
  [0.48, [163, 230, 53]],
  [0.68, [250, 204, 21]],
  [0.85, [249, 115, 22]],
  [1.0, [220, 38, 38]],
]

/** Filter out bogus sentinel readings (0 °C, -40 °C, NaN, out-of-range). */
export function isValidTempC(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= MIN_VALID_TEMP_C && v <= MAX_VALID_TEMP_C
}

function median(sorted: readonly number[]): number {
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/**
 * Extract one device's ambient/intake temperature reading.
 * Prefers explicitly named inlet/intake/ambient sensors that sit near the device's coolest
 * sensor (rejecting internal board sensors named "inlet" such as PTX10001 CB0:INLET-1);
 * falls back to the coolest valid board/chassis/front-panel sensor when at least 2 valid
 * sensors exist (e.g. Arista numeric TempSensor#, Cisco IOS-XR, Juniper PTX10001 XCVR);
 * returns null when stale, empty, or when only a single unnamed sensor exists (MX204 RE).
 */
export function deviceAmbientTemp(
  hw: DeviceHardwareSummary | null | undefined,
): { tempC: number; source: 'inlet' | 'min-sensor' } | null {
  if (!hw || hw.stale) return null
  const sensors = hw.tempSensors ?? []
  if (sensors.length === 0) {
    if (isValidTempC(hw.ambientTempC) && (hw.ambientSource === 'inlet' || hw.ambientSource === 'min-sensor')) {
      return { tempC: hw.ambientTempC, source: hw.ambientSource }
    }
    return null
  }

  const valid: { name: string; tempC: number }[] = []
  for (const s of sensors) {
    if (STORAGE_SENSOR_RE.test(`${s.name} ${s.description ?? ''}`)) continue
    if (isValidTempC(s.instantC)) valid.push({ name: s.name, tempC: s.instantC })
  }
  if (valid.length === 0) return null

  let minC = valid[0]!.tempC
  for (let i = 1; i < valid.length; i++) {
    if (valid[i]!.tempC < minC) minC = valid[i]!.tempC
  }

  const named = valid.filter((s) => INLET_SENSOR_RE.test(s.name) && !EXHAUST_SENSOR_RE.test(s.name))
  if (named.length > 0) {
    // Intake air is the coolest thing in a chassis: an "inlet" far above the coolest sensor is an
    // internal board sensor (PTX10001 CB0:INLET-1 reads 55 °C in a 20 °C room), so ignore it and
    // fall through to the coolest chassis/front-panel sensor.
    const inlets = named
      .map((s) => s.tempC)
      .filter((t) => t - minC <= INLET_MAX_ABOVE_COOLEST_C)
      .sort((a, b) => a - b)
    if (inlets.length > 0) return { tempC: median(inlets), source: 'inlet' }
  }

  // A lone unnamed sensor (MX204 over gNMI: only "Routing Engine0") says nothing about intake air.
  if (valid.length < 2) return null
  return { tempC: minC, source: 'min-sensor' }
}

function devicePeakTemp(hw: DeviceHardwareSummary): number | null {
  if (isValidTempC(hw.maxTempC)) return hw.maxTempC
  let maxC: number | null = null
  for (const s of hw.tempSensors ?? []) {
    if (isValidTempC(s.instantC)) {
      maxC = maxC === null ? s.instantC : Math.max(maxC, s.instantC)
    }
  }
  return maxC
}

/** Reading minus limit: negative below the limit, 0 at it, positive over it. */
export function tempMarginC(t: { tempC: number; limitC: number | null }): number {
  return t.tempC - (t.limitC ?? PEAK_GENERIC_LIMIT_C)
}

/**
 * Find the sensor closest to its own high limit on one device. Sensors without a limit only count
 * when no sensor has one; then the hottest is returned with `limitC: null`.
 */
export function deviceTightestTemp(hw: DeviceHardwareSummary | null | undefined): DeviceTightestTemp | null {
  if (!hw || hw.stale) return null
  const sensors = hw.tempSensors ?? []
  if (sensors.length === 0) {
    if (hw.tightestTemp && isValidTempC(hw.tightestTemp.tempC)) return hw.tightestTemp
    return isValidTempC(hw.maxTempC) ? { label: '', tempC: hw.maxTempC, limitC: null } : null
  }

  let best: DeviceTightestTemp | null = null
  for (const s of sensors) {
    if (!isValidTempC(s.instantC)) continue
    const { highWarnC, highAlarmC } = sanitizeTempSensorThresholds(s)
    const cand = { label: s.description?.trim() || s.name, tempC: s.instantC, limitC: highWarnC ?? highAlarmC }
    const candLimited = cand.limitC !== null
    const bestLimited = best !== null && best.limitC !== null
    if (best === null || (candLimited !== bestLimited ? candLimited : tempMarginC(cand) > tempMarginC(best))) {
      best = cand
    }
  }
  return best
}

/** Aggregate ambient (coolest fresh device inlet), peak silicon and tightest-to-limit temperatures across one rack. */
export function computeRackThermal(
  devices: readonly { name: string }[],
  deviceTelemetry: SiteDevicesTelemetry | null | undefined,
): RackThermalSummary {
  let ambientTempC: number | null = null
  let ambientSource: AmbientSource = 'none'
  let peakTempC: number | null = null
  let tightest: RackTightestTemp | null = null
  let sensorDeviceCount = 0
  let staleDeviceCount = 0
  let alarmCount = 0
  const devSummaries: RackDeviceThermal[] = []

  for (const dev of devices) {
    const hw = deviceTelemetry?.devices[dev.name]?.hardware
    if (!hw) continue
    if (hw.stale) {
      staleDeviceCount++
      continue
    }
    alarmCount += hw.tempAlarmCount
    const amb = deviceAmbientTemp(hw)
    const peak = devicePeakTemp(hw)
    const tight = deviceTightestTemp(hw)
    if (amb === null && peak === null && tight === null) continue

    sensorDeviceCount++
    devSummaries.push({
      deviceName: dev.name,
      ambientTempC: amb ? amb.tempC : null,
      ambientSource: amb ? amb.source : 'none',
      peakTempC: peak,
    })

    if (amb !== null) {
      if (ambientTempC === null || amb.tempC < ambientTempC || (amb.tempC === ambientTempC && amb.source === 'inlet')) {
        ambientTempC = amb.tempC
        ambientSource = amb.source
      }
    }
    if (peak !== null) {
      peakTempC = peakTempC === null ? peak : Math.max(peakTempC, peak)
    }
    if (tight !== null && (tightest === null || tempMarginC(tight) > tempMarginC(tightest))) {
      tightest = { ...tight, deviceName: dev.name }
    }
  }

  const deltaTempC =
    ambientTempC !== null && peakTempC !== null ? Math.max(0, peakTempC - ambientTempC) : null

  return {
    ambientTempC,
    ambientSource,
    peakTempC,
    tightest,
    deltaTempC,
    sensorDeviceCount,
    staleDeviceCount,
    alarmCount,
    devices: devSummaries,
  }
}

/** Value the active metric colours by: intake °C for ambient, margin to limit (°C, usually negative) for peak. */
export function rackThermalValue(
  summary: RackThermalSummary | undefined,
  metric: ThermalMetric,
): number | null {
  if (!summary) return null
  if (metric === 'ambient') return summary.ambientTempC
  return summary.tightest ? tempMarginC(summary.tightest) : null
}

/** Compute the active color/plume temperature domain for ASHRAE or Relative scaling. */
export function thermalDomain(
  values: readonly number[],
  metric: ThermalMetric,
  scale: ThermalScale,
): ThermalDomain {
  const base = ASHRAE_DOMAINS[metric]
  if (scale === 'ashrae') return { ...base }

  // Chip-mode values are margins (negative below the limit), so only drop non-finite ones here.
  const valid = values.filter(Number.isFinite)
  if (valid.length === 0) return { ...base }

  let lo = valid[0]!
  let hi = valid[0]!
  for (let i = 1; i < valid.length; i++) {
    if (valid[i]! < lo) lo = valid[i]!
    if (valid[i]! > hi) hi = valid[i]!
  }
  const rawSpan = hi - lo
  if (rawSpan < RELATIVE_MIN_SPAN_C) {
    const mid = (lo + hi) / 2
    lo = mid - RELATIVE_MIN_SPAN_C / 2
    hi = mid + RELATIVE_MIN_SPAN_C / 2
  }
  const span = hi - lo
  return {
    minC: lo,
    maxC: hi,
    warnC: lo + span * 0.65,
    critC: lo + span * 0.85,
  }
}

/** Sample the 6-stop light-floor heat ramp as `[r, g, b]` in 0..255 across `[min, max]`. */
export function heatRampRgb(value: number, min: number, max: number): [number, number, number] {
  const span = Math.max(1e-6, max - min)
  const t = Math.max(0, Math.min(1, (value - min) / span))
  for (let i = 0; i < RAMP_STOPS.length - 1; i++) {
    const [t0, c0] = RAMP_STOPS[i]!
    const [t1, c1] = RAMP_STOPS[i + 1]!
    if (t <= t1 || i === RAMP_STOPS.length - 2) {
      const f = (t - t0) / (t1 - t0)
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ]
    }
  }
  /* c8 ignore next */
  return [220, 38, 38]
}

/** Sample the 6-stop light-floor heat ramp as `#rrggbb` (returns `noDataHex` when absent). */
export function heatRampHex(
  value: number | null | undefined,
  min: number,
  max: number,
  noDataHex = THERMAL_NO_DATA_HEX,
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return noDataHex
  const [r, g, b] = heatRampRgb(value, min, max)
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
}

/** Sample the 6-stop light-floor thermal color ramp as `[r, g, b]` in 0..255. */
export function thermalRampRgb(tempC: number, domain: ThermalDomain): [number, number, number] {
  return heatRampRgb(tempC, domain.minC, domain.maxC)
}

/** Sample the 6-stop light-floor thermal color ramp as `#rrggbb` (slate when absent). */
export function thermalRampHex(
  tempC: number | null | undefined,
  domain: ThermalDomain,
): string {
  return heatRampHex(tempC, domain.minC, domain.maxC, THERMAL_NO_DATA_HEX)
}

export interface ThermalSamplePoint {
  rackId: string
  rackName: string
  x: number
  z: number
  anchorX: number
  anchorZ: number
  height: number
  /** Active metric value (see `rackThermalValue`). */
  tempC: number
  ambientTempC: number | null
  peakTempC: number | null
  tightest: RackTightestTemp | null
}

export interface ThermalCage {
  id: string
  name: string
  bounds: RoomRect
  totalRacks: number
  monitoredRacks: number
  unmonitored: boolean
  minTempC: number | null
  maxTempC: number | null
  avgTempC: number | null
  samples: ThermalSamplePoint[]
}

export interface ThermalPlumeShell {
  layer: 'inner' | 'mid' | 'outer'
  posY: number
  radiusXZ: number
  heightY: number
  opacity: number
}

export interface ThermalPlume {
  rackId: string
  x: number
  z: number
  baseY: number
  tempC: number
  excess: number
  severity: 'warn' | 'crit'
  color: string
  baseGlowRadius: number
  baseGlowOpacity: number
  shells: [ThermalPlumeShell, ThermalPlumeShell, ThermalPlumeShell]
}

export interface ThermalHotZone {
  id: string
  label: string
  cageId: string
  cageName: string
  aisleName: string | null
  /** Nearest aisle room's id in ambient mode; always null in chip mode. */
  corridorId: string | null
  centroid: [number, number]
  pinHeight: number
  peakTempC: number
  avgTempC: number
  rackIds: string[]
  rackCount: number
  peakRackId: string
  peakRackName: string
  /** The peak rack's sensor closest to its limit. */
  tightest: RackTightestTemp | null
  severity: 'warn' | 'crit'
  color: string
}

/** Intake air temperature along one drawn cold aisle. */
export interface ThermalCorridor {
  /** The aisle room's id. */
  id: string
  /** `<cage> · <aisle>`, plus a compass word when off the cage's centre and a number when still not unique. */
  label: string
  cageId: string | null
  /** Median intake of the racks along it. */
  tempC: number
  minC: number
  maxC: number
  /** Racks along it that have an intake reading. */
  rackCount: number
  /** Racks along it. */
  totalRacks: number
  color: string
}

export interface SiteThermalModel {
  metric: ThermalMetric
  scale: ThermalScale
  domain: ThermalDomain
  floorY: number
  rackThermalById: Map<string, RackThermalSummary>
  rackColorById: Map<string, string>
  cages: ThermalCage[]
  plumes: ThermalPlume[]
  hotZones: ThermalHotZone[]
  corridors: ThermalCorridor[]
  totalRacks: number
  monitoredRacks: number
  unmonitoredCageCount: number
}

const AISLE_ROOM_RE = /\b(cold|hot)\s*aisle\b/i
const COLD_AISLE_RE = /\bcold\s*aisle\b/i
const AUTO_CAGE_PAD_M = 0.55
const INTAKE_SHIFT_M = 0.25
const SIGMA_M = 1.45
const MAX_RADIUS_M = 3.2
const FADE_START_M = 1.7
const FIELD_BASE_ALPHA = 0.44
const CLUSTER_RADIUS_M = 2.6
const AISLE_LABEL_RADIUS_M = 2.2
/** A rack stands along a cold aisle when its centre is this close to the aisle rectangle. */
const CORRIDOR_REACH_M = 1.0
const CORRIDOR_CENTRED_M = 0.5

/** Floor elevation strictly above the topmost saved room plate to prevent Z-fighting. */
export function thermalFloorY(savedRoomCount: number): number {
  return Math.max(0.024, 0.008 + savedRoomCount * 0.004 + 0.004)
}

function frontVector(rotationDeg?: number): { dx: number; dz: number } {
  const norm = (((rotationDeg ?? 0) % 360) + 360) % 360
  if (norm === 90) return { dx: 1, dz: 0 }
  if (norm === 180) return { dx: 0, dz: -1 }
  if (norm === 270) return { dx: -1, dz: 0 }
  return { dx: 0, dz: 1 }
}

/** Shift ambient samples slightly toward each rack's front (cold-aisle) face; keep peak centered. */
export function rackIntakeAnchor(
  p: RackPlacement,
  metric: ThermalMetric,
): { x: number; z: number } {
  if (metric !== 'ambient') return { x: p.x, z: p.z }
  const { dx, dz } = frontVector(p.rotationDeg)
  return { x: p.x + dx * INTAKE_SHIFT_M, z: p.z + dz * INTAKE_SHIFT_M }
}

function pointInRect(x: number, z: number, rect: RoomRect): boolean {
  const hw = rect.width / 2
  const hd = rect.depth / 2
  return x >= rect.x - hw && x <= rect.x + hw && z >= rect.z - hd && z <= rect.z + hd
}

function summarizeCageSamples(
  id: string,
  name: string,
  bounds: RoomRect,
  totalRacks: number,
  samples: ThermalSamplePoint[],
): ThermalCage {
  if (samples.length === 0) {
    return {
      id,
      name,
      bounds,
      totalRacks,
      monitoredRacks: 0,
      unmonitored: true,
      minTempC: null,
      maxTempC: null,
      avgTempC: null,
      samples,
    }
  }
  let minC = samples[0]!.tempC
  let maxC = samples[0]!.tempC
  let sum = 0
  for (const s of samples) {
    if (s.tempC < minC) minC = s.tempC
    if (s.tempC > maxC) maxC = s.tempC
    sum += s.tempC
  }
  return {
    id,
    name,
    bounds,
    totalRacks,
    monitoredRacks: samples.length,
    unmonitored: false,
    minTempC: minC,
    maxTempC: maxC,
    avgTempC: sum / samples.length,
    samples,
  }
}

/**
 * Partition racks into isolated thermal cages (preventing cross-room heat bleed) and
 * retain nested cold/hot-aisle rectangles for hot-zone naming. Falls back to padded
 * per-location bounding cages when no saved rooms cover a rack.
 */
export function partitionThermalCages(
  placements: readonly RackPlacement[],
  savedRooms: readonly LayoutRoom[],
  rackThermalById: ReadonlyMap<string, RackThermalSummary>,
  metric: ThermalMetric,
): { cages: ThermalCage[]; aisles: LayoutRoom[] } {
  const aisles: LayoutRoom[] = []
  const enclosingRooms: LayoutRoom[] = []

  for (const room of savedRooms) {
    const hasRack = placements.some((p) => pointInRect(p.x, p.z, room.bounds))
    if (!hasRack || AISLE_ROOM_RE.test(room.name)) {
      aisles.push(room)
    } else {
      enclosingRooms.push(room)
    }
  }

  // Sort smallest-area-first for rack assignment so a nested cage claims its rack before an outer hall.
  const cagesByAreaAsc = [...enclosingRooms].sort(
    (a, b) => a.bounds.width * a.bounds.depth - b.bounds.width * b.bounds.depth,
  )

  const bucketTotal = new Map<string, number>()
  const bucketSamples = new Map<string, ThermalSamplePoint[]>()
  for (const r of enclosingRooms) {
    bucketTotal.set(r.id, 0)
    bucketSamples.set(r.id, [])
  }

  const uncovered: RackPlacement[] = []
  const toSample = (p: RackPlacement): ThermalSamplePoint | null => {
    const sum = rackThermalById.get(p.rackId)
    const val = rackThermalValue(sum, metric)
    if (val === null) return null
    const anchor = rackIntakeAnchor(p, metric)
    return {
      rackId: p.rackId,
      rackName: p.name,
      x: p.x,
      z: p.z,
      anchorX: anchor.x,
      anchorZ: anchor.z,
      height: p.height,
      tempC: val,
      ambientTempC: sum?.ambientTempC ?? null,
      peakTempC: sum?.peakTempC ?? null,
      tightest: sum?.tightest ?? null,
    }
  }

  for (const p of placements) {
    const host = cagesByAreaAsc.find((r) => pointInRect(p.x, p.z, r.bounds))
    if (!host) {
      uncovered.push(p)
      continue
    }
    bucketTotal.set(host.id, (bucketTotal.get(host.id) ?? 0) + 1)
    const sample = toSample(p)
    if (sample) bucketSamples.get(host.id)!.push(sample)
  }

  const cages: ThermalCage[] = enclosingRooms
    .filter((r) => (bucketTotal.get(r.id) ?? 0) > 0)
    .map((r) =>
      summarizeCageSamples(r.id, r.name, r.bounds, bucketTotal.get(r.id) ?? 0, bucketSamples.get(r.id) ?? []),
    )

  if (uncovered.length > 0) {
    const byLoc = new Map<string, RackPlacement[]>()
    for (const p of uncovered) {
      const loc = p.location ?? 'unassigned'
      const list = byLoc.get(loc)
      if (list) list.push(p)
      else byLoc.set(loc, [p])
    }
    for (const [loc, grp] of byLoc) {
      let minX = Infinity
      let maxX = -Infinity
      let minZ = Infinity
      let maxZ = -Infinity
      const samples: ThermalSamplePoint[] = []
      for (const p of grp) {
        minX = Math.min(minX, p.x - p.width / 2)
        maxX = Math.max(maxX, p.x + p.width / 2)
        minZ = Math.min(minZ, p.z - p.depth / 2)
        maxZ = Math.max(maxZ, p.z + p.depth / 2)
        const sample = toSample(p)
        if (sample) samples.push(sample)
      }
      const bounds: RoomRect = {
        x: (minX + maxX) / 2,
        z: (minZ + maxZ) / 2,
        width: maxX - minX + AUTO_CAGE_PAD_M * 2,
        depth: maxZ - minZ + AUTO_CAGE_PAD_M * 2,
      }
      cages.push(summarizeCageSamples(`auto-cage:${loc}`, loc, bounds, grp.length, samples))
    }
  }

  return { cages, aisles }
}

/** Bounded IDW + Gaussian interpolation at `(wx, wz)` strictly over one cage's samples. */
export function evaluateThermalField(
  wx: number,
  wz: number,
  samples: readonly ThermalSamplePoint[],
): { tempC: number; alpha: number } | null {
  if (samples.length === 0) return null
  let wSum = 0
  let vSum = 0
  let minDist = Infinity
  const denom = 2 * SIGMA_M * SIGMA_M

  for (const s of samples) {
    const dx = wx - s.anchorX
    const dz = wz - s.anchorZ
    const d2 = dx * dx + dz * dz
    const d = Math.sqrt(d2)
    if (d < minDist) minDist = d
    const w = Math.exp(-d2 / denom) / (d2 + 0.32)
    wSum += w
    vSum += w * s.tempC
  }
  if (minDist > MAX_RADIUS_M) return null
  const fade = Math.max(0, Math.min(1, 1 - Math.max(0, minDist - FADE_START_M) / (MAX_RADIUS_M - FADE_START_M)))
  return { tempC: vSum / wSum, alpha: fade }
}

/** Render a cage-clipped RGBA pixel buffer suitable for `THREE.DataTexture` (`flipY = false`). */
export function renderThermalFieldRgba(
  cage: ThermalCage,
  domain: ThermalDomain,
  maxDim = 96,
): { width: number; height: number; data: Uint8Array } {
  const aspect = Math.max(0.1, cage.bounds.width / Math.max(0.1, cage.bounds.depth))
  const width = aspect >= 1 ? maxDim : Math.max(8, Math.round(maxDim * aspect))
  const height = aspect >= 1 ? Math.max(8, Math.round(maxDim / aspect)) : maxDim
  const data = new Uint8Array(width * height * 4)
  if (cage.samples.length === 0) return { width, height, data }

  const x0 = cage.bounds.x - cage.bounds.width / 2
  const z0 = cage.bounds.z - cage.bounds.depth / 2
  for (let py = 0; py < height; py++) {
    const wz = z0 + ((py + 0.5) / height) * cage.bounds.depth
    for (let px = 0; px < width; px++) {
      const wx = x0 + ((px + 0.5) / width) * cage.bounds.width
      const ev = evaluateThermalField(wx, wz, cage.samples)
      if (!ev) continue
      const [r, g, b] = thermalRampRgb(ev.tempC, domain)
      const idx = (py * width + px) * 4
      data[idx] = r
      data[idx + 1] = g
      data[idx + 2] = b
      data[idx + 3] = Math.round(255 * FIELD_BASE_ALPHA * ev.alpha)
    }
  }
  return { width, height, data }
}

/** Render a subtle 45° slate diagonal hatch RGBA texture for cages with zero thermal sensors. */
export function renderUnmonitoredHatchRgba(
  width = 64,
  height = 64,
): { width: number; height: number; data: Uint8Array } {
  const data = new Uint8Array(width * height * 4)
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const stripe = (px + py) % 12 < 2
      const idx = (py * width + px) * 4
      data[idx] = 148
      data[idx + 1] = 163
      data[idx + 2] = 184
      data[idx + 3] = stripe ? 58 : 18
    }
  }
  return { width, height, data }
}

/** Render a white Gaussian radial glow RGBA texture (tinted per-instance for plume base halos). */
export function renderRadialGlowRgba(size = 64): { width: number; height: number; data: Uint8Array } {
  const data = new Uint8Array(size * size * 4)
  const half = size / 2
  for (let py = 0; py < size; py++) {
    const dy = (py + 0.5 - half) / half
    for (let px = 0; px < size; px++) {
      const dx = (px + 0.5 - half) / half
      const r2 = dx * dx + dy * dy
      const idx = (py * size + px) * 4
      data[idx] = 255
      data[idx + 1] = 255
      data[idx + 2] = 255
      data[idx + 3] = r2 >= 1 ? 0 : Math.round(255 * Math.exp(-r2 * 4.2))
    }
  }
  return { width: size, height: size, data }
}

/** Compute 3-shell rising 3D volumetric plume descriptors for every rack at or above `domain.warnC`. */
export function buildThermalPlumes(
  placements: readonly RackPlacement[],
  rackThermalById: ReadonlyMap<string, RackThermalSummary>,
  metric: ThermalMetric,
  domain: ThermalDomain,
): ThermalPlume[] {
  const plumes: ThermalPlume[] = []
  const excessDenom = Math.max(2, domain.maxC - domain.warnC)

  for (const p of placements) {
    const tempC = rackThermalValue(rackThermalById.get(p.rackId), metric)
    if (tempC === null || tempC < domain.warnC) continue

    const excess = Math.max(0.08, Math.min(1, (tempC - domain.warnC) / excessDenom))
    const posY = p.height - 0.04
    const color = thermalRampHex(tempC, domain)
    plumes.push({
      rackId: p.rackId,
      x: p.x,
      z: p.z,
      baseY: p.height,
      tempC,
      excess,
      severity: tempC >= domain.critC ? 'crit' : 'warn',
      color,
      baseGlowRadius: 0.9 + excess * 0.7,
      baseGlowOpacity: 0.24 + excess * 0.22,
      shells: [
        { layer: 'inner', posY, radiusXZ: 0.42 + excess * 0.28, heightY: 0.35 + excess * 0.65, opacity: 0.22 },
        { layer: 'mid', posY, radiusXZ: 0.62 + excess * 0.44, heightY: 0.6 + excess * 0.95, opacity: 0.13 },
        { layer: 'outer', posY, radiusXZ: 0.85 + excess * 0.62, heightY: 0.9 + excess * 1.15, opacity: 0.07 },
      ],
    })
  }
  return plumes
}

function pointToRectDist(x: number, z: number, rect: RoomRect): number {
  const dx = Math.max(0, Math.abs(x - rect.x) - rect.width / 2)
  const dz = Math.max(0, Math.abs(z - rect.z) - rect.depth / 2)
  return Math.hypot(dx, dz)
}

function sectorLabel(cx: number, cz: number, rect: RoomRect): string | null {
  if (rect.width >= rect.depth) {
    const norm = (cx - rect.x) / Math.max(0.5, rect.width / 2)
    if (norm > 0.2) return 'East'
    if (norm < -0.2) return 'West'
    return null
  }
  const norm = (cz - rect.z) / Math.max(0.5, rect.depth / 2)
  if (norm > 0.2) return 'South'
  if (norm < -0.2) return 'North'
  return null
}

/**
 * Single-linkage cluster warm/hot racks (`>= domain.warnC`) per cage within 2.6 m
 * (connecting adjacent row racks and racks facing across a cold aisle), ranked warmest-first.
 */
export function detectThermalHotZones(
  cages: readonly ThermalCage[],
  aisles: readonly LayoutRoom[],
  domain: ThermalDomain,
  metric: ThermalMetric = 'ambient',
): ThermalHotZone[] {
  const zones: ThermalHotZone[] = []
  const excessDenom = Math.max(2, domain.maxC - domain.warnC)

  for (const cage of cages) {
    const warm = cage.samples.filter((s) => s.tempC >= domain.warnC)
    if (warm.length === 0) continue

    // A hot chip says nothing about the aisle air, so chip mode never borrows an aisle's name.
    const cageAisles = metric === 'peak' ? [] : aisles.filter((a) => pointInRect(a.bounds.x, a.bounds.z, cage.bounds))
    const visited = new Uint8Array(warm.length)
    for (let i = 0; i < warm.length; i++) {
      if (visited[i]) continue
      const queue = [i]
      visited[i] = 1
      const cluster: ThermalSamplePoint[] = []

      while (queue.length > 0) {
        const curIdx = queue.pop()!
        const cur = warm[curIdx]!
        cluster.push(cur)
        for (let j = 0; j < warm.length; j++) {
          if (visited[j]) continue
          const cand = warm[j]!
          if (Math.hypot(cur.x - cand.x, cur.z - cand.z) <= CLUSTER_RADIUS_M) {
            visited[j] = 1
            queue.push(j)
          }
        }
      }

      let peak = cluster[0]!
      let sumT = 0
      let sumX = 0
      let sumZ = 0
      let maxH = 0
      for (const s of cluster) {
        if (s.tempC > peak.tempC) peak = s
        sumT += s.tempC
        sumX += s.x
        sumZ += s.z
        if (s.height > maxH) maxH = s.height
      }
      const cx = sumX / cluster.length
      const cz = sumZ / cluster.length
      const avgTempC = sumT / cluster.length

      let nearestAisle: LayoutRoom | null = null
      let bestAisleDist = AISLE_LABEL_RADIUS_M
      for (const aisle of cageAisles) {
        const d = pointToRectDist(cx, cz, aisle.bounds)
        if (d <= bestAisleDist) {
          bestAisleDist = d
          nearestAisle = aisle
        }
      }

      let label: string
      if (nearestAisle) {
        const sec = sectorLabel(cx, cz, nearestAisle.bounds)
        label = sec ? `${nearestAisle.name} (${sec})` : nearestAisle.name
      } else if (cluster.length === 1) {
        label = `${cage.name} · ${peak.rackName}`
      } else {
        const sec = sectorLabel(cx, cz, cage.bounds)
        label = sec ? `${cage.name} (${sec})` : cage.name
      }

      const excess = Math.max(0.08, Math.min(1, (peak.tempC - domain.warnC) / excessDenom))
      const sortedRackIds = cluster.map((s) => s.rackId).sort()
      zones.push({
        id: `hz:${cage.id}:${sortedRackIds[0]}`,
        label,
        cageId: cage.id,
        cageName: cage.name,
        aisleName: nearestAisle ? nearestAisle.name : null,
        corridorId: nearestAisle ? nearestAisle.id : null,
        centroid: [cx, cz],
        pinHeight: maxH + 1.45 + excess * 0.75,
        peakTempC: peak.tempC,
        avgTempC,
        rackIds: cluster.map((s) => s.rackId),
        rackCount: cluster.length,
        peakRackId: peak.rackId,
        peakRackName: peak.rackName,
        tightest: peak.tightest,
        severity: peak.tempC >= domain.critC ? 'crit' : 'warn',
        color: thermalRampHex(peak.tempC, domain),
      })
    }
  }

  zones.sort((a, b) => b.peakTempC - a.peakTempC || b.rackCount - a.rackCount)
  return zones
}

function compassWord(dx: number, dz: number): string | null {
  if (Math.abs(dx) < CORRIDOR_CENTRED_M && Math.abs(dz) < CORRIDOR_CENTRED_M) return null
  if (Math.abs(dz) >= Math.abs(dx)) return dz < 0 ? 'North' : 'South'
  return dx < 0 ? 'West' : 'East'
}

/**
 * Median intake air per drawn cold aisle, over the racks standing along it. The median keeps one
 * warm rack from standing for the whole corridor. Aisles without any reading are left out.
 */
export function computeColdCorridors(
  placements: readonly RackPlacement[],
  aisles: readonly LayoutRoom[],
  cages: readonly ThermalCage[],
  rackThermalById: ReadonlyMap<string, RackThermalSummary>,
): ThermalCorridor[] {
  const cold = aisles
    .filter((a) => COLD_AISLE_RE.test(a.name))
    .sort((a, b) => a.bounds.z - b.bounds.z || a.bounds.x - b.bounds.x)
    .map(({ id, name, bounds }) => {
      const cage = cages.find((c) => pointInRect(bounds.x, bounds.z, c.bounds))
      const side = cage ? compassWord(bounds.x - cage.bounds.x, bounds.z - cage.bounds.z) : null
      return { id, bounds, cage, label: `${cage ? `${cage.name} · ` : ''}${name}${side ? ` (${side})` : ''}` }
    })
  const corridors: ThermalCorridor[] = []
  for (const { id, bounds, cage, label } of cold) {
    const along = placements.filter((p) => pointToRectDist(p.x, p.z, bounds) <= CORRIDOR_REACH_M)
    const temps = along
      .map((p) => rackThermalById.get(p.rackId)?.ambientTempC ?? null)
      .filter((t): t is number => t !== null)
      .sort((a, b) => a - b)
    if (temps.length === 0) continue

    // Aisles on the same side of a room share a compass word: number them so each label is unique.
    const twins = cold.filter((c) => c.label === label)
    const tempC = median(temps)
    corridors.push({
      id,
      label: twins.length > 1 ? `${label} ${twins.findIndex((c) => c.id === id) + 1}` : label,
      cageId: cage?.id ?? null,
      tempC,
      minC: temps[0]!,
      maxC: temps[temps.length - 1]!,
      rackCount: temps.length,
      totalRacks: along.length,
      color: thermalRampHex(tempC, ASHRAE_DOMAINS.ambient),
    })
  }
  return corridors.sort((a, b) => a.label.localeCompare(b.label))
}

/** Build the complete datacenter thermal heatmap model from racks, placements, saved rooms, and telemetry. */
export function buildSiteThermalModel(opts: {
  racks: readonly { id: string; name: string; devices: readonly { name: string }[] }[]
  placements: readonly RackPlacement[]
  savedRooms: readonly LayoutRoom[]
  deviceTelemetry: SiteDevicesTelemetry | null | undefined
  metric: ThermalMetric
  scale: ThermalScale
}): SiteThermalModel {
  const { racks, placements, savedRooms, deviceTelemetry, metric, scale } = opts
  const rackThermalById = new Map<string, RackThermalSummary>()
  const metricValues: number[] = []

  for (const r of racks) {
    const sum = computeRackThermal(r.devices, deviceTelemetry)
    rackThermalById.set(r.id, sum)
    const v = rackThermalValue(sum, metric)
    if (v !== null) metricValues.push(v)
  }

  const domain = thermalDomain(metricValues, metric, scale)
  const rackColorById = new Map<string, string>()
  for (const r of racks) {
    const v = rackThermalValue(rackThermalById.get(r.id), metric)
    rackColorById.set(r.id, thermalRampHex(v, domain))
  }

  const { cages, aisles } = partitionThermalCages(placements, savedRooms, rackThermalById, metric)
  const plumes = buildThermalPlumes(placements, rackThermalById, metric, domain)
  const hotZones = detectThermalHotZones(cages, aisles, domain, metric)

  return {
    metric,
    scale,
    domain,
    floorY: thermalFloorY(savedRooms.length),
    rackThermalById,
    rackColorById,
    cages,
    plumes,
    hotZones,
    corridors: computeColdCorridors(placements, aisles, cages, rackThermalById),
    totalRacks: racks.length,
    monitoredRacks: metricValues.length,
    unmonitoredCageCount: cages.filter((c) => c.unmonitored).length,
  }
}
