import {
  aggregateSitePowerTelemetry,
  computeSeriesStats,
  HISTORY_RANGE_SPECS,
  type DeviceLivePower,
  type DevicePowerSource,
  type DevicePsuPowerReading,
  type HistoryRange,
  type PowerHistoryResponse,
  type PowerHistoryScope,
  type SitePowerTelemetry,
} from '@net3d/shared'
import { chunkArray, escapePromRegex, PrometheusBusyError } from './prometheus'

export type PromInstantRow = {
  metric: Record<string, string>
  value: [number, string]
}

export type PromInstantRunner = (expr: string) => Promise<PromInstantRow[]>

export type PromRangeRunner = (
  expr: string,
  startSec: number,
  endSec: number,
  stepSec: number,
) => Promise<Array<[number, number]>>

/** Device names per query: a site can have hundreds, and the query travels in the URL. */
const NAMES_PER_QUERY = 100

const round1 = (v: number): number => Math.round(v * 10) / 10

function parsePositive(raw: string | undefined): number | null {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Live queries: the collector's device totals and power supplies, and node_exporter's host sensors. */
const POWER_QUERIES = [
  ['devices', 'network_device_power_watts > 0'],
  ['psus', 'network_psu_power_watts > 0'],
  ['hwmon', 'node_hwmon_power_average_watt > 0'],
] as const

/**
 * Query live per-device power for a single site from Prometheus. One failing metric family never
 * blanks out the others, and no scrape label (instance, job) reaches the result.
 */
export async function querySitePowerFromProm(opts: {
  site: string
  siteDeviceNames: readonly string[]
  rackDevicesByRack: ReadonlyMap<string, readonly string[]>
  instantQuery: PromInstantRunner
  nowIso?: string
}): Promise<SitePowerTelemetry> {
  const siteNames = new Map(opts.siteDeviceNames.map((n) => [n.trim().toLowerCase(), n.trim()]))
  const siteName = (raw: string | undefined): string | undefined => (raw ? siteNames.get(raw.trim().toLowerCase()) : undefined)

  const results = await Promise.allSettled(POWER_QUERIES.map(([, q]) => opts.instantQuery(q)))
  const unavailable = POWER_QUERIES.filter((_, i) => results[i]!.status === 'rejected').map(([part]) => part)
  const reasons = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []))
  const firstError = (): Error => {
    const chosen = reasons.find((r) => r instanceof PrometheusBusyError) ?? reasons[0]
    return chosen instanceof Error ? chosen : new Error(String(chosen))
  }
  if (reasons.length === results.length) throw firstError()
  const [deviceRows, psuRows, hwmonRows] = results.map((r) => (r.status === 'fulfilled' ? r.value : []))

  const totals = new Map<string, number>()
  for (const { metric, value } of deviceRows!) {
    const name = siteName(metric.device)
    const watts = parsePositive(value?.[1])
    if (name && watts !== null) totals.set(name, watts)
  }
  const psus = new Map<string, DevicePsuPowerReading[]>()
  for (const { metric, value } of psuRows!) {
    const name = siteName(metric.device)
    const watts = parsePositive(value?.[1])
    if (!name || !metric.psu || watts === null) continue
    const list = psus.get(name) ?? []
    list.push({ name: metric.psu, inputPowerW: round1(watts), outputPowerW: null, capacityW: null, fault: false })
    psus.set(name, list)
  }

  const devices = new Map<string, DeviceLivePower>()
  for (const name of new Set([...totals.keys(), ...psus.keys()])) {
    const supplies = (psus.get(name) ?? []).sort((a, b) => a.name.localeCompare(b.name))
    const watts = totals.get(name) ?? supplies.reduce((sum, p) => sum + p.inputPowerW!, 0)
    devices.set(name, { deviceName: name, source: 'netstatex', totalPowerW: round1(watts), capacityW: null, psus: supplies })
  }

  // A host has one series per sensor; the collector's own reading of a device wins.
  const hosts = new Map<string, number>()
  for (const { metric, value } of hwmonRows!) {
    const instance = metric.instance ?? ''
    const name = siteName(instance) ?? siteName(instance.split(':')[0]!) ?? siteName(instance.split(':')[0]!.split('.')[0]!)
    const watts = parsePositive(value?.[1])
    if (name && watts !== null && !devices.has(name)) hosts.set(name, (hosts.get(name) ?? 0) + watts)
  }
  for (const [name, watts] of hosts) {
    devices.set(name, { deviceName: name, source: 'hwmon', totalPowerW: round1(watts), capacityW: null, psus: [] })
  }

  // Avoid caching a fake-empty 200 (and stopping client polling) when a partial failure dropped all data
  if (reasons.length > 0 && devices.size === 0) throw firstError()

  return {
    ...aggregateSitePowerTelemetry({
      site: opts.site,
      pdus: [],
      devices: [...devices.values()],
      rackDevicesByRack: opts.rackDevicesByRack,
      collectedAt: opts.nowIso,
    }),
    ...(unavailable.length > 0 ? { unavailable } : {}),
  }
}

/** Query historical wattage for one device, or the sum over the devices of a rack or site. */
export async function queryPowerHistoryFromProm(opts: {
  scope: PowerHistoryScope
  site: string
  target?: string
  devices?: readonly string[]
  source?: DevicePowerSource
  range: HistoryRange
  rangeQuery: PromRangeRunner
  nowSec?: number
}): Promise<PowerHistoryResponse> {
  const spec = HISTORY_RANGE_SPECS[opts.range]
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000)
  const endSec = Math.floor(nowSec / spec.stepSec) * spec.stepSec
  const startSec = endSec - spec.spanSec
  const run = (expr: string) => opts.rangeQuery(expr, startSec, endSec, spec.stepSec)

  const collected = (metric: string, nameRe: string) => `sum(${metric}{device=~"(?i)^${nameRe}$"}) > 0`
  const host = (nameRe: string) => `sum(node_hwmon_power_average_watt{instance=~"(?i)^${nameRe}([:.].*)?$"}) > 0`

  let points: Array<[number, number]> = []
  if (opts.scope === 'device' && opts.target?.trim()) {
    const name = escapePromRegex(opts.target.trim())
    const bySource: Record<DevicePowerSource, readonly string[]> = {
      netstatex: [collected('network_device_power_watts', name), collected('network_psu_power_watts', name)],
      hwmon: [host(name)],
    }
    for (const expr of opts.source ? bySource[opts.source] : [...bySource.netstatex, ...bySource.hwmon]) {
      points = await run(expr)
      if (points.length > 0) break
    }
  } else if (opts.scope === 'site' || opts.scope === 'rack') {
    // shortcut: a device reporting only per-supply power is missing from this sum, add network_psu_power_watts if one turns up
    const queries = chunkArray(opts.devices ?? [], NAMES_PER_QUERY).flatMap((names) => {
      const nameRe = `(${names.map(escapePromRegex).join('|')})`
      return [collected('network_device_power_watts', nameRe), host(nameRe)]
    })
    const byTs = new Map<number, number>()
    for (const [ts, watts] of (await Promise.all(queries.map(run))).flat()) {
      if (Number.isFinite(watts)) byTs.set(ts, (byTs.get(ts) ?? 0) + watts)
    }
    points = [...byTs].sort((a, b) => a[0] - b[0])
  }

  const cleanPoints = points
    .filter(([ts, v]) => Number.isFinite(ts) && Number.isFinite(v) && v >= 0)
    .map(([ts, v]): [number, number] => [ts, round1(v)])
  const watts = cleanPoints.map((p) => p[1])

  return {
    available: cleanPoints.length > 0,
    range: opts.range,
    stepSec: spec.stepSec,
    points: cleanPoints,
    stats: { ...computeSeriesStats(watts), min: watts.length > 0 ? Math.min(...watts) : null },
  }
}
