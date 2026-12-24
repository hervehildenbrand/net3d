/**
 * Pure Prometheus PDU, rack, room ("deck"), and per-device power telemetry
 * types and aggregation helpers. Zero gNMI dependency.
 */

import type { DeviceHardwareSummary } from './devicehealth'
import type { HistoryRange, SeriesStats } from './history'
import { heatRampHex } from './thermal'

export type PowerFeedSide = 'A' | 'B'

export interface PduBreakerReading {
  label: string
  currentA: number
  tripped: boolean
}

export interface PduLiveTelemetry {
  pduName: string
  rackName: string
  pduPair: number | null
  side: PowerFeedSide | null
  activePowerW: number
  apparentPowerVA: number | null
  currentA: number | null
  voltageV: number | null
  powerFactor: number | null
  breakers: PduBreakerReading[]
  active: boolean
}

export type DevicePowerSource = 'netstatex' | 'hwmon'

export interface DevicePsuPowerReading {
  name: string
  inputPowerW: number | null
  outputPowerW: number | null
  capacityW: number | null
  fault: boolean
}

export interface DeviceLivePower {
  deviceName: string
  source: DevicePowerSource
  totalPowerW: number
  capacityW: number | null
  psus: DevicePsuPowerReading[]
}

export interface RackLivePower {
  rackName: string
  totalPowerW: number
  apparentPowerVA: number | null
  legAW: number
  legBW: number
  /** |A - B| / (A + B): 0 = balanced, 1 = single-leg load. */
  imbalance: number
  maxBreakerCurrentA: number | null
  breakerTripped: boolean
  pduCount: number
  pdus: PduLiveTelemetry[]
  source: 'pdu' | 'devices' | 'none'
  measuredDevicePowerW: number
  measuredDeviceCount: number
}

export interface RoomPowerRollup {
  roomName: string
  totalPowerW: number
  legAW: number
  legBW: number
  imbalance: number
  monitoredRacks: number
  totalRacks: number
  breakerTrippedCount: number
  rackIds: string[]
}

export interface SitePowerTelemetry {
  site: string
  collectedAt: string
  totalPowerW: number
  legAW: number
  legBW: number
  imbalance: number
  monitoredRackCount: number
  pduCount: number
  measuredDeviceCount: number
  racks: Record<string, RackLivePower>
  pdus: Record<string, PduLiveTelemetry>
  devices: Record<string, DeviceLivePower>
  /** Parts of the telemetry that could not be read, so their data is missing here; omitted when complete. */
  unavailable?: string[]
}

export type PowerScale = 'fixed' | 'relative'

export interface PowerDomain {
  minW: number
  maxW: number
  warnW: number
  critW: number
}

export type PowerHistoryScope = 'site' | 'rack' | 'pdu' | 'device'

export interface PowerSeriesStats extends SeriesStats {
  min: number | null
}

export interface PowerHistoryResponse {
  available: boolean
  range: HistoryRange
  stepSec: number
  points: Array<[number, number]>
  stats: PowerSeriesStats
}

export type ResolvedDevicePowerSource =
  | 'prom-netstatex'
  | 'prom-hwmon'
  | 'gnmi'
  | 'rated'
  | 'none'

export interface ResolvedDevicePower {
  watts: number | null
  source: ResolvedDevicePowerSource
  capacityW: number | null
  psus: DevicePsuPowerReading[]
}

export const POWER_NO_DATA_HEX = '#cbd5e1'

export const FIXED_POWER_DOMAIN: PowerDomain = {
  minW: 0,
  maxW: 10_000,
  warnW: 6_000,
  critW: 8_000,
}

/** 80% of a standard 16 A PDU breaker bank. */
export const BREAKER_WARN_AMPS = 12.8

/** A/B leg skew warning threshold (15%). */
export const SKEW_WARN_RATIO = 0.15

const RELATIVE_MIN_SPAN_W = 500

function isPositiveFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0
}

function isNonNegFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0
}

function round1(v: number): number {
  return Math.round(v * 10) / 10
}

/**
 * Infer Feed A/B side from a PDU name:
 * 1. Trailing `-A` / `-B` suffix (showcase / explicit convention).
 * 2. Numeric `pdu<digits>` parity (odd = A, even = B).
 */
export function inferPduSide(pduName: string): PowerFeedSide | null {
  const trimmed = pduName.trim()
  const suffix = /-([ab])$/i.exec(trimmed)
  if (suffix) return suffix[1]!.toUpperCase() as PowerFeedSide
  const numeric = /^pdu(\d+)$/i.exec(trimmed)
  if (numeric) {
    const n = Number(numeric[1])
    if (Number.isFinite(n)) return n % 2 === 1 ? 'A' : 'B'
  }
  return null
}

function calcImbalance(legA: number, legB: number): number {
  const sum = legA + legB
  return sum > 0 ? Math.abs(legA - legB) / sum : 0
}

/** Aggregate per-PDU and per-device live power readings into site, rack, and PDU rollups. */
export function aggregateSitePowerTelemetry(opts: {
  site: string
  pdus: readonly PduLiveTelemetry[]
  devices: readonly DeviceLivePower[]
  rackDevicesByRack?: ReadonlyMap<string, readonly string[]>
  collectedAt?: string
}): SitePowerTelemetry {
  const pdusRecord: Record<string, PduLiveTelemetry> = {}
  const pdusByRack = new Map<string, PduLiveTelemetry[]>()

  for (const pdu of opts.pdus) {
    pdusRecord[pdu.pduName] = pdu
    if (!pdu.rackName) continue
    const arr = pdusByRack.get(pdu.rackName) ?? []
    arr.push(pdu)
    pdusByRack.set(pdu.rackName, arr)
  }

  const devicesRecord: Record<string, DeviceLivePower> = {}
  const deviceByLower = new Map<string, DeviceLivePower>()
  for (const dev of opts.devices) {
    devicesRecord[dev.deviceName] = dev
    deviceByLower.set(dev.deviceName.toLowerCase(), dev)
  }

  const allRackNames = new Set<string>(pdusByRack.keys())
  if (opts.rackDevicesByRack) {
    for (const rackName of opts.rackDevicesByRack.keys()) {
      allRackNames.add(rackName)
    }
  }

  const racksRecord: Record<string, RackLivePower> = {}
  let siteTotalW = 0
  let siteLegAW = 0
  let siteLegBW = 0
  let monitoredRackCount = 0

  for (const rackName of [...allRackNames].sort()) {
    const rackPdus = [...(pdusByRack.get(rackName) ?? [])].sort((a, b) => a.pduName.localeCompare(b.pduName))

    let measuredDevicePowerW = 0
    let measuredDeviceCount = 0
    const rackDevNames = opts.rackDevicesByRack?.get(rackName) ?? []
    for (const dn of rackDevNames) {
      const dev = devicesRecord[dn] ?? deviceByLower.get(dn.toLowerCase())
      if (dev && isPositiveFinite(dev.totalPowerW)) {
        measuredDevicePowerW += dev.totalPowerW
        measuredDeviceCount++
      }
    }

    if (rackPdus.length > 0) {
      let totalW = 0
      let totalVA = 0
      let hasVA = false
      let legAW = 0
      let legBW = 0
      let maxBreakerA: number | null = null
      let breakerTripped = false

      for (const p of rackPdus) {
        totalW += p.activePowerW
        if (isNonNegFinite(p.apparentPowerVA)) {
          totalVA += p.apparentPowerVA
          hasVA = true
        }
        if (p.side === 'A') legAW += p.activePowerW
        else if (p.side === 'B') legBW += p.activePowerW
        for (const b of p.breakers) {
          if (isNonNegFinite(b.currentA)) {
            maxBreakerA = maxBreakerA === null ? b.currentA : Math.max(maxBreakerA, b.currentA)
          }
          if (b.tripped) breakerTripped = true
        }
      }

      racksRecord[rackName] = {
        rackName,
        totalPowerW: round1(totalW),
        apparentPowerVA: hasVA ? round1(totalVA) : null,
        legAW: round1(legAW),
        legBW: round1(legBW),
        imbalance: calcImbalance(legAW, legBW),
        maxBreakerCurrentA: maxBreakerA === null ? null : round1(maxBreakerA),
        breakerTripped,
        pduCount: rackPdus.length,
        pdus: rackPdus,
        source: 'pdu',
        measuredDevicePowerW: round1(measuredDevicePowerW),
        measuredDeviceCount,
      }
      siteTotalW += totalW
      siteLegAW += legAW
      siteLegBW += legBW
      monitoredRackCount++
    } else if (measuredDeviceCount > 0) {
      racksRecord[rackName] = {
        rackName,
        totalPowerW: round1(measuredDevicePowerW),
        apparentPowerVA: null,
        legAW: 0,
        legBW: 0,
        imbalance: 0,
        maxBreakerCurrentA: null,
        breakerTripped: false,
        pduCount: 0,
        pdus: [],
        source: 'devices',
        measuredDevicePowerW: round1(measuredDevicePowerW),
        measuredDeviceCount,
      }
      siteTotalW += measuredDevicePowerW
      monitoredRackCount++
    }
  }

  return {
    site: opts.site,
    collectedAt: opts.collectedAt ?? new Date().toISOString(),
    totalPowerW: round1(siteTotalW),
    legAW: round1(siteLegAW),
    legBW: round1(siteLegBW),
    imbalance: calcImbalance(siteLegAW, siteLegBW),
    monitoredRackCount,
    pduCount: Object.keys(pdusRecord).length,
    measuredDeviceCount: Object.keys(devicesRecord).length,
    racks: racksRecord,
    pdus: pdusRecord,
    devices: devicesRecord,
  }
}

/** Compute fixed (0–10 kW) or site-relative (clamped >= 500 W span) power scale domain. */
export function computePowerDomain(
  rackWatts: readonly (number | null | undefined)[],
  scale: PowerScale,
): PowerDomain {
  if (scale === 'fixed') return FIXED_POWER_DOMAIN
  const valid = rackWatts.filter((w): w is number => isPositiveFinite(w))
  if (valid.length === 0) return FIXED_POWER_DOMAIN
  let lo = Math.min(...valid)
  let hi = Math.max(...valid)
  if (hi - lo < RELATIVE_MIN_SPAN_W) {
    const mid = (lo + hi) / 2
    lo = Math.max(0, mid - RELATIVE_MIN_SPAN_W / 2)
    hi = lo + RELATIVE_MIN_SPAN_W
  }
  const span = hi - lo
  return {
    minW: Math.round(lo),
    maxW: Math.round(hi),
    warnW: Math.round(lo + 0.65 * span),
    critW: Math.round(lo + 0.85 * span),
  }
}

/** True when a rack has measurable wattage OR an active OCP breaker trip (even at 0 W). */
export function hasRackPowerSignal(rp: RackLivePower | null | undefined): rp is RackLivePower {
  return Boolean(rp && rp.source !== 'none' && (rp.totalPowerW > 0 || rp.breakerTripped))
}

/** Map a wattage value onto the 6-stop continuous power ramp (matching thermal ramp legibility). */
export function powerRampHex(watts: number | null | undefined, domain: PowerDomain): string {
  if (!isPositiveFinite(watts)) return POWER_NO_DATA_HEX
  return heatRampHex(watts, domain.minW, domain.maxW, POWER_NO_DATA_HEX)
}

/** Group live rack power telemetry by NetBox rack location (DC room / hall / deck). */
export function roomPowerRollups(
  racks: readonly { id: string; name: string; location: string | null }[],
  sitePower: SitePowerTelemetry | null | undefined,
): RoomPowerRollup[] {
  const byRoom = new Map<
    string,
    {
      totalPowerW: number
      legAW: number
      legBW: number
      monitoredRacks: number
      totalRacks: number
      breakerTrippedCount: number
      rackIds: string[]
    }
  >()

  for (const r of racks) {
    const roomName = r.location?.trim() || 'Unassigned'
    let acc = byRoom.get(roomName)
    if (!acc) {
      acc = {
        totalPowerW: 0,
        legAW: 0,
        legBW: 0,
        monitoredRacks: 0,
        totalRacks: 0,
        breakerTrippedCount: 0,
        rackIds: [],
      }
      byRoom.set(roomName, acc)
    }
    acc.totalRacks++
    acc.rackIds.push(r.id)
    const rp = sitePower?.racks[r.name]
    if (hasRackPowerSignal(rp)) {
      acc.totalPowerW += rp.totalPowerW
      acc.legAW += rp.legAW
      acc.legBW += rp.legBW
      acc.monitoredRacks++
      if (rp.breakerTripped) acc.breakerTrippedCount++
    }
  }

  return [...byRoom.entries()]
    .map(([roomName, acc]) => ({
      roomName,
      totalPowerW: round1(acc.totalPowerW),
      legAW: round1(acc.legAW),
      legBW: round1(acc.legBW),
      imbalance: calcImbalance(acc.legAW, acc.legBW),
      monitoredRacks: acc.monitoredRacks,
      totalRacks: acc.totalRacks,
      breakerTrippedCount: acc.breakerTrippedCount,
      rackIds: acc.rackIds,
    }))
    .sort((a, b) => b.totalPowerW - a.totalPowerW || a.roomName.localeCompare(b.roomName))
}

/**
 * Single source of truth for per-device wattage:
 * 1. Live Prometheus device telemetry (NetStateX, then Linux hwmon)
 * 2. Fresh gNMI hardware totalPowerW (if present)
 * 3. NetBox static rated powerDrawW fallback
 */
export function deviceBestLivePower(
  deviceName: string,
  sitePower: SitePowerTelemetry | null | undefined,
  gnmiHardware: DeviceHardwareSummary | null | undefined,
  netboxRatedW?: number | null,
): ResolvedDevicePower {
  if (sitePower) {
    const prom = sitePower.devices[deviceName]
    if (prom && isPositiveFinite(prom.totalPowerW)) {
      return {
        watts: prom.totalPowerW,
        source: `prom-${prom.source}`,
        capacityW: prom.capacityW,
        psus: prom.psus,
      }
    }
  }

  if (gnmiHardware && !gnmiHardware.stale && isPositiveFinite(gnmiHardware.totalPowerW)) {
    return {
      watts: round1(gnmiHardware.totalPowerW),
      source: 'gnmi',
      capacityW: gnmiHardware.powerCapacityW,
      psus: (gnmiHardware.psus ?? []).map((p) => ({
        name: p.name,
        inputPowerW: p.inputPowerW,
        outputPowerW: p.outputPowerW ?? p.usedPowerW ?? null,
        capacityW: p.capacityW,
        fault: p.fault,
      })),
    }
  }

  if (isPositiveFinite(netboxRatedW)) {
    return {
      watts: round1(netboxRatedW),
      source: 'rated',
      capacityW: null,
      psus: [],
    }
  }

  return { watts: null, source: 'none', capacityW: null, psus: [] }
}

/** Format watts concisely: `< 1000 W` as integer W, `>= 1000 W` as kW (`6.77 kW` or `144.0 kW`). */
export function formatKwCompact(watts: number): string {
  if (!Number.isFinite(watts) || watts <= 0) return '0 W'
  if (watts < 1000) return `${Math.round(watts)} W`
  const kw = watts / 1000
  return kw >= 100 ? `${kw.toFixed(1)} kW` : `${kw.toFixed(2)} kW`
}
