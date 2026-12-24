import { readFileSync } from 'node:fs'
import {
  computeErrorTotals,
  computeSeriesStats,
  flipErrorPoints,
  flipTrafficPoints,
  HISTORY_RANGE_SPECS,
  mergeErrorSeries,
  mergeTrafficSeries,
  Semaphore,
  sumErrorSeries,
  sumTrafficSeries,
  type DevicePowerSource,
  type ErrorPoint,
  type HistoryRange,
  type PowerHistoryResponse,
  type PowerHistoryScope,
  type SitePowerTelemetry,
  type TrafficHistoryResponse,
  type TrafficHistorySource,
  type TrafficPoint,
} from '@net3d/shared'
import { netboxFetch } from './netbox'
import { queryPowerHistoryFromProm, querySitePowerFromProm } from './prometheus-power'

export class PrometheusBusyError extends Error {
  constructor(message = 'prometheus concurrency limit reached') {
    super(message)
    this.name = 'PrometheusBusyError'
  }
}

export interface HistoryTarget {
  device: string
  iface: string
  /** When true, swap rx and tx (and in/out errors) to orient from peer/far side. */
  flip?: boolean
  /** Asked instead when this port has no traffic series, e.g. the far end of the same circuit. */
  fallback?: Omit<HistoryTarget, 'fallback'>
}

export interface QueryTargetsOptions {
  range: HistoryRange
  includeErrors?: boolean
  nowSec?: number
  /** One historyTimeLimit() for a route that does more than this call; otherwise the call gets its own. */
  limit?: AbortSignal
}

interface PromInstantResponse {
  status: string
  data?: {
    result?: Array<{ metric: Record<string, string>; value: [number, string] }>
  }
}

interface PromRangeResponse {
  status: string
  data?: {
    result?: Array<{ metric: Record<string, string>; values: Array<[number, string]> }>
  }
}

interface DeviceCatalog {
  /** Lower-case name -> the `device` label the collector uses. */
  byName: Map<string, string>
  expiresAt: number
}

const CATALOG_TTL_MS = 300_000
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_CONCURRENCY = 6
const SEMAPHORE_WAIT_MS = 10_000
/** Twelve ports with errors are 72 queries; the other slots stay free for other users' charts. */
const MAX_QUERIES_PER_REQUEST = 4
/** Time limit for one whole history request. The reverse proxy in front gives up at 60 s. */
export const historyTimeLimit = (): AbortSignal => AbortSignal.timeout(45_000)

/** Keeps the queries of one request together: how many run at once, and when all of them stop. */
interface RequestScope {
  slots: Semaphore
  signal: AbortSignal
}
const BULK_HISTORY_CHUNK_SIZE = 25

/** Escape a string for safe embedding inside a PromQL double-quoted label matcher. */
export function escapePromLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')
}

/** Escape regex metacharacters AND PromQL double-quote escapes so the regex matches literally inside `=~"..."`. */
export function escapePromRegex(value: string): string {
  const reEscaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return escapePromLabel(reEscaped)
}

/** Build a deduplicated, sorted, PromQL-escaped exact-match regex `^(d1|d2|...)$`. */
export function buildNameRegex(devices: readonly string[]): string {
  const unique = [...new Set(devices.map((d) => d.trim()).filter(Boolean))].sort()
  return `^(${unique.map(escapePromRegex).join('|')})$`
}

/** Port-name pattern without anchors: short LAG names and an un-laned Ethernet port with an optional `/1` lane. */
function ifacePattern(iface: string): string {
  const trimmed = iface.trim()
  const lag = /^po(\d+)$/i.exec(trimmed)
  if (lag) return `Port-Channel${lag[1]}`
  const escaped = escapePromRegex(trimmed)
  return /^ethernet\d+$/i.test(trimmed) ? `${escaped}(/1)?` : escaped
}

/** Match a documented port name against the collector's own spelling, ignoring case. */
export function buildIfaceRegex(iface: string): string {
  return `(?i)^${ifacePattern(iface)}$`
}

const portMatcher = (device: string, iface: string, loose: boolean | undefined): string =>
  `{device="${escapePromLabel(device)}",` +
  (loose ? `interface=~"${buildIfaceRegex(iface)}"}` : `interface="${escapePromLabel(iface)}"}`)

/** RX and TX bps PromQL queries for one port. `loose` matches the port name with buildIfaceRegex. */
export function buildTrafficQueries(
  device: string,
  iface: string,
  rateWindow: string,
  opts: { loose?: boolean } = {},
): { rx: string; tx: string } {
  const port = portMatcher(device, iface, opts.loose)
  return {
    rx: `rate(network_interface_rx_bytes_total${port}[${rateWindow}]) * 8`,
    tx: `rate(network_interface_tx_bytes_total${port}[${rateWindow}]) * 8`,
  }
}

/** Error and discard per-second PromQL queries for one port. */
export function buildErrorQueries(
  device: string,
  iface: string,
  rateWindow: string,
  opts: { loose?: boolean } = {},
): { inErr: string; outErr: string; inDisc: string; outDisc: string } {
  const port = portMatcher(device, iface, opts.loose)
  const rate = (metric: string) => `rate(network_interface_${metric}_total${port}[${rateWindow}])`
  return {
    inErr: rate('rx_errors'),
    outErr: rate('tx_errors'),
    inDisc: rate('rx_discards'),
    outDisc: rate('tx_discards'),
  }
}

function combineMatrixValues(
  results: Array<{ values: Array<[number, string]> }> | undefined,
): Array<[number, number]> {
  if (!results || results.length === 0) return []
  if (results.length === 1) {
    return results[0]!.values.map(([ts, v]) => [ts, Number(v)] as [number, number])
  }
  const byTs = new Map<number, number>()
  for (const s of results) {
    for (const [ts, v] of s.values) {
      const n = Number(v)
      if (Number.isFinite(n) && n >= 0) {
        byTs.set(ts, (byTs.get(ts) ?? 0) + n)
      }
    }
  }
  return [...byTs.entries()].sort((a, b) => a[0] - b[0])
}

export interface PrometheusClientOptions {
  token?: string
  timeoutMs?: number
  concurrency?: number
  tlsVerify?: boolean
  fetch?: typeof fetch
}

export interface BulkTrafficHistoryResult {
  range: HistoryRange
  stepSec: number
  source: TrafficHistorySource | null
  /** Keyed by `${device.toLowerCase()}:${iface.toLowerCase()}` for matched targets only. */
  byTarget: Map<string, TrafficPoint[]>
}

export interface PrometheusClient {
  /** The `device` label of a collected device, or null when Prometheus has no traffic for it. */
  resolveDevice: (name: string) => Promise<string | null>
  catalogStats?: () => Promise<{ devices: number } | null>
  queryTargets: (targets: HistoryTarget[], opts: QueryTargetsOptions) => Promise<TrafficHistoryResponse>
  queryBulkTrafficHistory?: (
    targets: readonly HistoryTarget[],
    opts: { range: HistoryRange; nowSec?: number },
  ) => Promise<BulkTrafficHistoryResult>
  querySitePower?: (
    site: string,
    siteDeviceNames: readonly string[],
    rackDevicesByRack: ReadonlyMap<string, readonly string[]>,
  ) => Promise<SitePowerTelemetry>
  queryPowerHistory?: (opts: {
    scope: PowerHistoryScope
    site: string
    target?: string
    /** Names of the devices to add up, for the site and rack scopes. */
    devices?: readonly string[]
    source?: DevicePowerSource
    range: HistoryRange
    nowSec?: number
  }) => Promise<PowerHistoryResponse>
}

export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size))
  }
  return out
}

export function createPrometheusClient(
  baseUrl: string,
  opts: PrometheusClientOptions = {},
): PrometheusClient {
  const base = baseUrl.replace(/\/+$/, '')
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const concurrency = opts.concurrency ?? DEFAULT_CONCURRENCY
  const sem = new Semaphore(concurrency)
  // Keep at least half the concurrency budget free for interactive TrafficHistoryChart requests.
  const backgroundSem = new Semaphore(Math.max(1, Math.min(3, Math.floor(concurrency / 2))))
  const doFetch = opts.fetch ?? netboxFetch(opts.tlsVerify !== false)
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
  }

  let catalog: DeviceCatalog | null = null
  let catalogLoading: Promise<DeviceCatalog> | null = null

  const withStop = (ms: number, stop?: AbortSignal): AbortSignal =>
    stop ? AbortSignal.any([stop, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)

  async function runWithSlot<T>(fn: () => Promise<T>, stop?: AbortSignal): Promise<T> {
    let release: () => void
    try {
      release = await sem.acquire(withStop(SEMAPHORE_WAIT_MS, stop))
    } catch {
      stop?.throwIfAborted()
      throw new PrometheusBusyError()
    }
    try {
      return await fn()
    } finally {
      release()
    }
  }

  async function instantQuery(expr: string): Promise<Array<{ metric: Record<string, string>; value: [number, string] }>> {
    const qs = new URLSearchParams({ query: expr })
    const res = await runWithSlot(() =>
      doFetch(`${base}/api/v1/query?${qs.toString()}`, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      }),
    )
    if (!res.ok) throw new Error(`prometheus query HTTP ${res.status}`)
    const body = (await res.json()) as PromInstantResponse
    if (body.status !== 'success') throw new Error('prometheus query failed')
    return body.data?.result ?? []
  }

  async function rangeMatrixQuery(
    expr: string,
    startSec: number,
    endSec: number,
    stepSec: number,
    scope?: RequestScope,
  ): Promise<Array<{ metric: Record<string, string>; values: Array<[number, string]> }>> {
    const qs = new URLSearchParams({
      query: expr,
      start: String(startSec),
      end: String(endSec),
      step: String(stepSec),
    })
    const releaseOwn = await scope?.slots.acquire(scope.signal)
    let res: Response
    try {
      res = await runWithSlot(
        () =>
          doFetch(`${base}/api/v1/query_range?${qs.toString()}`, {
            headers,
            signal: withStop(timeoutMs, scope?.signal),
          }),
        scope?.signal,
      )
    } finally {
      releaseOwn?.()
    }
    if (!res.ok) throw new Error(`prometheus query_range HTTP ${res.status}`)
    const body = (await res.json()) as PromRangeResponse
    if (body.status !== 'success') throw new Error('prometheus query_range failed')
    return body.data?.result ?? []
  }

  async function rangeQuery(
    expr: string,
    startSec: number,
    endSec: number,
    stepSec: number,
    scope?: RequestScope,
  ): Promise<Array<[number, number]>> {
    return combineMatrixValues(await rangeMatrixQuery(expr, startSec, endSec, stepSec, scope))
  }

  async function getCatalog(): Promise<DeviceCatalog> {
    const now = Date.now()
    if (catalog && catalog.expiresAt > now) return catalog
    if (catalogLoading) return catalogLoading

    catalogLoading = (async () => {
      const byName = new Map<string, string>()
      for (const r of await instantQuery('count by (device) (network_interface_rx_bytes_total)')) {
        const name = r.metric.device
        if (name) byName.set(name.toLowerCase(), name)
      }
      const next: DeviceCatalog = { byName, expiresAt: Date.now() + CATALOG_TTL_MS }
      catalog = next
      return next
    })().finally(() => {
      catalogLoading = null
    })
    return catalogLoading
  }

  async function resolveDevice(name: string): Promise<string | null> {
    const low = name.trim().toLowerCase()
    return low ? ((await getCatalog()).byName.get(low) ?? null) : null
  }

  async function querySingleTarget(
    device: string,
    target: HistoryTarget,
    startSec: number,
    endSec: number,
    stepSec: number,
    rateWindow: string,
    includeErrors: boolean,
    scope?: RequestScope,
  ): Promise<{ traffic: TrafficPoint[]; errors?: ErrorPoint[] }> {
    let q = buildTrafficQueries(device, target.iface, rateWindow)
    let [rx, tx] = await Promise.all([
      rangeQuery(q.rx, startSec, endSec, stepSec, scope),
      rangeQuery(q.tx, startSec, endSec, stepSec, scope),
    ])
    const loose = rx.length === 0 && tx.length === 0
    if (loose) {
      q = buildTrafficQueries(device, target.iface, rateWindow, { loose })
      ;[rx, tx] = await Promise.all([
        rangeQuery(q.rx, startSec, endSec, stepSec, scope),
        rangeQuery(q.tx, startSec, endSec, stepSec, scope),
      ])
    }

    let traffic = mergeTrafficSeries(rx, tx)
    if (target.flip) traffic = flipTrafficPoints(traffic)

    if (!includeErrors) return { traffic }

    const eq = buildErrorQueries(device, target.iface, rateWindow, { loose })
    const [ie, oe, id, od] = await Promise.all([
      rangeQuery(eq.inErr, startSec, endSec, stepSec, scope),
      rangeQuery(eq.outErr, startSec, endSec, stepSec, scope),
      rangeQuery(eq.inDisc, startSec, endSec, stepSec, scope),
      rangeQuery(eq.outDisc, startSec, endSec, stepSec, scope),
    ])
    let errors = mergeErrorSeries(ie, oe, id, od)
    if (target.flip) errors = flipErrorPoints(errors)
    return { traffic, errors }
  }

  /** Site power polls use half the budget, so they never starve interactive charts. */
  async function runBackgroundQuery(
    expr: string,
  ): Promise<Array<{ metric: Record<string, string>; value: [number, string] }>> {
    let release: () => void
    try {
      release = await backgroundSem.acquire(AbortSignal.timeout(SEMAPHORE_WAIT_MS))
    } catch {
      throw new PrometheusBusyError()
    }
    try {
      return await instantQuery(expr)
    } finally {
      release()
    }
  }

  return {
    resolveDevice,
    async catalogStats() {
      try {
        return { devices: (await getCatalog()).byName.size }
      } catch {
        return null
      }
    },
    querySitePower(site, siteDeviceNames, rackDevicesByRack) {
      return querySitePowerFromProm({
        site,
        siteDeviceNames,
        rackDevicesByRack,
        instantQuery: runBackgroundQuery,
      })
    },
    queryPowerHistory(queryOpts) {
      return queryPowerHistoryFromProm({
        ...queryOpts,
        rangeQuery,
      })
    },
    async queryTargets(targets, queryOpts): Promise<TrafficHistoryResponse> {
      const done = new AbortController()
      const scope: RequestScope = {
        slots: new Semaphore(MAX_QUERIES_PER_REQUEST),
        signal: AbortSignal.any([done.signal, queryOpts.limit ?? historyTimeLimit()]),
      }
      const spec = HISTORY_RANGE_SPECS[queryOpts.range]
      const emptyStats = computeSeriesStats([])
      const nowSec = queryOpts.nowSec ?? Math.floor(Date.now() / 1000)
      const endSec = Math.floor(nowSec / spec.stepSec) * spec.stepSec
      const startSec = endSec - spec.spanSec

      // Deduplicate identical (device, iface, flip) entries
      const seen = new Set<string>()
      const isNew = (t: HistoryTarget): boolean => {
        const key = `${t.device.toLowerCase()}\0${t.iface.toLowerCase()}\0${t.flip ? '1' : '0'}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      }
      const uniqueTargets = targets.filter(isNew)

      const resolvedPairs: Array<{ device: string; target: HistoryTarget }> = []
      for (const target of uniqueTargets) {
        const device = await resolveDevice(target.device)
        if (device) resolvedPairs.push({ device, target })
      }

      if (resolvedPairs.length === 0) {
        return {
          available: false,
          range: queryOpts.range,
          stepSec: spec.stepSec,
          source: null,
          points: [],
          rxStats: emptyStats,
          txStats: emptyStats,
        }
      }

      const includeErrors = !!queryOpts.includeErrors
      const query = (device: string, target: HistoryTarget) =>
        querySingleTarget(device, target, startSec, endSec, spec.stepSec, spec.rateWindow, includeErrors, scope)
      const perTarget = await Promise.all(
        resolvedPairs.map(async ({ device, target }) => {
          const own = await query(device, target)
          if (own.traffic.length > 0 || !target.fallback || !isNew(target.fallback)) return own
          const other = await resolveDevice(target.fallback.device)
          return other ? query(other, target.fallback) : own
        }),
        // after a failure the queries still waiting are of no use to anyone
      ).finally(() => done.abort())

      const points = sumTrafficSeries(perTarget.map((r) => r.traffic))
      const available = points.length > 0
      const rxStats = computeSeriesStats(points.map((p) => p[1]))
      const txStats = computeSeriesStats(points.map((p) => p[2]))

      const response: TrafficHistoryResponse = {
        available,
        range: queryOpts.range,
        stepSec: spec.stepSec,
        source: available ? 'netstatex' : null,
        points,
        rxStats,
        txStats,
      }

      if (includeErrors && available) {
        const errPoints = sumErrorSeries(
          perTarget.map((r) => r.errors ?? []),
        )
        response.errors = {
          points: errPoints,
          totals: computeErrorTotals(errPoints, spec.stepSec),
        }
      }

      return response
    },
    async queryBulkTrafficHistory(targets, queryOpts): Promise<BulkTrafficHistoryResult> {
      const spec = HISTORY_RANGE_SPECS[queryOpts.range]
      const nowSec = queryOpts.nowSec ?? Math.floor(Date.now() / 1000)
      const endSec = Math.floor(nowSec / spec.stepSec) * spec.stepSec
      const startSec = endSec - spec.spanSec
      const byTarget = new Map<string, TrafficPoint[]>()

      // Deduplicate by case-insensitive device:iface
      const seen = new Set<string>()
      const uniqueTargets: Array<{ target: HistoryTarget; key: string }> = []
      for (const t of targets) {
        const dev = t.device.trim()
        const iface = t.iface.trim()
        if (!dev || !iface) continue
        const key = `${dev.toLowerCase()}:${iface.toLowerCase()}`
        if (seen.has(key)) continue
        seen.add(key)
        uniqueTargets.push({ target: { device: dev, iface, flip: t.flip }, key })
      }

      if (uniqueTargets.length === 0) {
        return { range: queryOpts.range, stepSec: spec.stepSec, source: null, byTarget }
      }

      const byPromDev = new Map<string, Array<{ target: HistoryTarget; key: string }>>()
      for (const item of uniqueTargets) {
        const device = await resolveDevice(item.target.device)
        if (!device) continue
        const list = byPromDev.get(device)
        if (list) list.push(item)
        else byPromDev.set(device, [item])
      }

      // 2 query_range calls per 25-device chunk. The device and port lists match every combination of
      // the two, so each returned series is kept only when that exact pair was asked for.
      const promDevs = [...byPromDev.keys()].sort()
      for (const chunkDevs of chunkArray(promDevs, BULK_HISTORY_CHUNK_SIZE)) {
        const allowedPairs = new Map<string, { targetKey: string; flip: boolean }>()
        const patterns = new Set<string>()
        for (const promDev of chunkDevs) {
          for (const { target, key } of byPromDev.get(promDev)!) {
            const iface = target.iface.toLowerCase().replace(/^po(?=\d+$)/, 'port-channel')
            allowedPairs.set(`${promDev.toLowerCase()}:${iface}`, { targetKey: key, flip: !!target.flip })
            patterns.add(ifacePattern(iface))
          }
        }

        const matcher = `{device=~"${buildNameRegex(chunkDevs)}",interface=~"(?i)^(${[...patterns].sort().join('|')})$"}`
        const [rxRows, txRows] = await Promise.all(
          ['rx', 'tx'].map((dir) =>
            rangeMatrixQuery(`rate(network_interface_${dir}_bytes_total${matcher}[${spec.rateWindow}]) * 8`, startSec, endSec, spec.stepSec),
          ),
        )

        const groupByPair = (rows: Array<{ metric: Record<string, string>; values: Array<[number, string]> }>) => {
          const byPair = new Map<string, typeof rows>()
          for (const row of rows) {
            const { device, interface: iface } = row.metric
            if (!device || !iface) continue
            const exact = `${device}:${iface}`.toLowerCase()
            // "Ethernet49/1" answers for a documented "ethernet49"
            const pair = [exact, exact.replace(/(:ethernet\d+)\/1$/, '$1')].find((k) => allowedPairs.has(k))
            if (!pair) continue
            byPair.set(pair, [...(byPair.get(pair) ?? []), row])
          }
          return byPair
        }
        const rxByPair = groupByPair(rxRows!)
        const txByPair = groupByPair(txRows!)

        for (const [pair, { targetKey, flip }] of allowedPairs) {
          const pts = mergeTrafficSeries(combineMatrixValues(rxByPair.get(pair)), combineMatrixValues(txByPair.get(pair)))
          if (pts.length > 0) byTarget.set(targetKey, flip ? flipTrafficPoints(pts) : pts)
        }
      }

      return { range: queryOpts.range, stepSec: spec.stepSec, source: byTarget.size > 0 ? 'netstatex' : null, byTarget }
    },
  }
}

/** Build a PrometheusClient from environment variables; unset PROMETHEUS_URL disables traffic history. */
export function prometheusFromEnv(env: NodeJS.ProcessEnv = process.env): PrometheusClient | undefined {
  const url = env.PROMETHEUS_URL?.trim()
  if (!url) return undefined

  let token = env.PROMETHEUS_TOKEN?.trim() || undefined
  const tokenFile = env.PROMETHEUS_TOKEN_FILE?.trim()
  if (!token && tokenFile) {
    token = readFileSync(tokenFile, 'utf8').trim() || undefined
  }

  const parsePosInt = (name: string, raw: string | undefined): number | undefined => {
    if (!raw?.trim()) return undefined
    if (!/^[1-9]\d*$/.test(raw.trim())) throw new Error(`${name} must be a positive integer`)
    return Number(raw.trim())
  }

  return createPrometheusClient(url, {
    token,
    timeoutMs: parsePosInt('PROMETHEUS_TIMEOUT_MS', env.PROMETHEUS_TIMEOUT_MS),
    concurrency: parsePosInt('PROMETHEUS_CONCURRENCY', env.PROMETHEUS_CONCURRENCY),
    tlsVerify: env.PROMETHEUS_TLS_VERIFY?.trim().toLowerCase() !== 'false',
  })
}
