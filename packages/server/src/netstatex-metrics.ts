import {
  computeRateDelta,
  type NetstatexCollectorPerf,
  type NetstatexPerfSample,
  type NetstatexStreamStats,
} from '@net3d/shared'

const BRACKETED_IPV6_RE = /\[(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?:%[0-9a-zA-Z._-]+)?\](?::\d+)?/g
const FULL_IPV6_RE = /(?<![0-9a-fA-F:])(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}(?![0-9a-fA-F]|:[0-9a-fA-F])/g
const COMPRESSED_IPV6_RE =
  /(?<![0-9a-fA-F:])(?:(?:[0-9a-fA-F]{1,4}:)*[0-9a-fA-F]{1,4})?::(?:(?:[0-9a-fA-F]{1,4}:)*[0-9a-fA-F]{1,4})?(?:(?:\d{1,3}\.){3}\d{1,3})?(?![0-9a-fA-F]|:[0-9a-fA-F])/g
const IPV4_RE =
  /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d+)?(?![\d.])/g

/** Redact IPv4 and IPv6 addresses (with optional port) from upstream diagnostic strings. */
export function redactIpAddresses(text: string): string {
  if (!text.includes('.') && !text.includes(':')) return text
  return text
    .replace(BRACKETED_IPV6_RE, '<redacted-addr>')
    .replace(FULL_IPV6_RE, '<redacted-addr>')
    .replace(COMPRESSED_IPV6_RE, (m) => (m === '::' ? m : '<redacted-addr>'))
    .replace(IPV4_RE, '<redacted-addr>')
}

export interface PerDevicePromRollup {
  ifTotal: number
  ifOperUp: number
  ifStale: number
  rxBps: number
  txBps: number
  capacityBps: number
  rxPps: number
  txPps: number
  lagTotal: number
  lagDegraded: number
  fcsActivePorts: number
  errorSum: number
  discardSum: number
  opticsPresent: number
  opticsRxLos: number
  opticsTxFault: number
  opticsDomAlarms: number
  opticsDomWarnings: number
  opticsMaxTempC: number | null
  opticsFecUncorrectablePorts: number
}

export interface ParsedNetstatexPromMetrics {
  startTimeSeconds: number | null
  rssBytes: number | null
  virtualBytes: number | null
  heapAllocBytes: number | null
  heapInuseBytes: number | null
  heapSysBytes: number | null
  heapLiveBytes?: number | null
  totalAllocBytes?: number | null
  goroutines: number | null
  threads: number | null
  openFds: number | null
  maxFds: number | null
  cpuSecondsTotal: number | null
  gcCount: number | null
  gcAvgPauseMs: number | null
  updatesTotal: number | null
  decodeErrorsTotal: number | null
  unmappedTotal: number | null
  prefilteredTotal: number | null
  wsClients: number | null
  reconnectsTotal: number
  reconnectsByDevice: Record<string, number>
  byStream?: Record<string, NetstatexStreamStats> | null
  familySeriesCounts: Record<string, number>
  totalSeries: number
  entityCounts?: Record<string, number>
  totalEntities?: number
  byDevice: Record<string, PerDevicePromRollup>
}

export interface RawCollectorDeviceRollupDTO {
  if_total?: number | null
  if_oper_up?: number | null
  if_stale?: number | null
  rx_bps?: number | null
  tx_bps?: number | null
  capacity_bps?: number | null
  rx_pps?: number | null
  tx_pps?: number | null
  lag_total?: number | null
  lag_degraded?: number | null
  fcs_active_ports?: number | null
  error_sum?: number | null
  discard_sum?: number | null
  optics_present?: number | null
  optics_rx_los?: number | null
  optics_tx_fault?: number | null
  optics_dom_alarms?: number | null
  optics_dom_warnings?: number | null
  optics_max_temp_c?: number | null
  optics_fec_uncorrectable_ports?: number | null
}

export interface RawCollectorStreamStatsDTO {
  updates_total?: number | null
  unmapped_total?: number | null
  prefiltered_total?: number | null
  decode_errors_total?: number | null
}

export interface RawCollectorStatsDTO {
  version?: string | null
  collected_at?: string | null
  process?: {
    start_time_seconds?: number | null
    rss_bytes?: number | null
    virtual_bytes?: number | null
    cpu_seconds_total?: number | null
    open_fds?: number | null
    max_fds?: number | null
  } | null
  runtime?: {
    heap_alloc_bytes?: number | null
    heap_inuse_bytes?: number | null
    heap_sys_bytes?: number | null
    heap_live_bytes?: number | null
    total_alloc_bytes?: number | null
    goroutines?: number | null
    threads?: number | null
    gc_count?: number | null
    gc_avg_pause_ms?: number | null
  } | null
  telemetry?: {
    updates_total?: number | null
    decode_errors_total?: number | null
    unmapped_total?: number | null
    prefiltered_total?: number | null
    websocket_clients?: number | null
    reconnects_total?: number | null
    reconnects_by_device?: Record<string, number> | null
    by_stream?: Record<string, RawCollectorStreamStatsDTO> | null
  } | null
  devices?: {
    total?: number | null
    live?: number | null
    stale?: number | null
    unknown?: number | null
  } | null
  entity_counts?: Record<string, number> | null
  total_entities?: number | null
  by_device?: Record<string, RawCollectorDeviceRollupDTO> | null
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function finiteOrZero(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** Map lightweight `GET /api/v1/stats` JSON into `ParsedNetstatexPromMetrics` for `PerfSampler` and rollups. */
export function adaptCollectorStats(dto: RawCollectorStatsDTO): ParsedNetstatexPromMetrics {
  const reconnectsByDevice: Record<string, number> = {}
  for (const [dev, count] of Object.entries(dto.telemetry?.reconnects_by_device ?? {})) {
    if (dev && typeof count === 'number' && Number.isFinite(count) && count > 0) {
      reconnectsByDevice[dev] = count
    }
  }

  const entityCounts: Record<string, number> = {}
  let computedEntities = 0
  for (const [dom, count] of Object.entries(dto.entity_counts ?? {})) {
    if (dom && typeof count === 'number' && Number.isFinite(count) && count >= 0) {
      entityCounts[dom] = count
      computedEntities += count
    }
  }

  const byDevice: Record<string, PerDevicePromRollup> = {}
  for (const [dev, r] of Object.entries(dto.by_device ?? {})) {
    if (!dev || !r) continue
    byDevice[dev] = {
      ifTotal: finiteOrZero(r.if_total),
      ifOperUp: finiteOrZero(r.if_oper_up),
      ifStale: finiteOrZero(r.if_stale),
      rxBps: finiteOrZero(r.rx_bps),
      txBps: finiteOrZero(r.tx_bps),
      capacityBps: finiteOrZero(r.capacity_bps),
      rxPps: finiteOrZero(r.rx_pps),
      txPps: finiteOrZero(r.tx_pps),
      lagTotal: finiteOrZero(r.lag_total),
      lagDegraded: finiteOrZero(r.lag_degraded),
      fcsActivePorts: finiteOrZero(r.fcs_active_ports),
      errorSum: finiteOrZero(r.error_sum),
      discardSum: finiteOrZero(r.discard_sum),
      opticsPresent: finiteOrZero(r.optics_present),
      opticsRxLos: finiteOrZero(r.optics_rx_los),
      opticsTxFault: finiteOrZero(r.optics_tx_fault),
      opticsDomAlarms: finiteOrZero(r.optics_dom_alarms),
      opticsDomWarnings: finiteOrZero(r.optics_dom_warnings),
      opticsMaxTempC: finiteOrNull(r.optics_max_temp_c),
      opticsFecUncorrectablePorts: finiteOrZero(r.optics_fec_uncorrectable_ports),
    }
  }

  const byStream: Record<string, NetstatexStreamStats> = {}
  for (const [name, s] of Object.entries(dto.telemetry?.by_stream ?? {})) {
    if (!name || !s) continue
    byStream[name] = {
      updatesTotal: finiteOrZero(s.updates_total),
      unmappedTotal: finiteOrZero(s.unmapped_total),
      prefilteredTotal: finiteOrZero(s.prefiltered_total),
      decodeErrorsTotal: finiteOrZero(s.decode_errors_total),
    }
  }
  const hasHeapLive = dto.runtime?.heap_live_bytes !== undefined
  const hasTotalAlloc = dto.runtime?.total_alloc_bytes !== undefined

  return {
    startTimeSeconds: finiteOrNull(dto.process?.start_time_seconds),
    rssBytes: finiteOrNull(dto.process?.rss_bytes),
    virtualBytes: finiteOrNull(dto.process?.virtual_bytes),
    heapAllocBytes: finiteOrNull(dto.runtime?.heap_alloc_bytes),
    heapInuseBytes: finiteOrNull(dto.runtime?.heap_inuse_bytes),
    heapSysBytes: finiteOrNull(dto.runtime?.heap_sys_bytes),
    ...(hasHeapLive ? { heapLiveBytes: finiteOrNull(dto.runtime?.heap_live_bytes) } : {}),
    ...(hasTotalAlloc ? { totalAllocBytes: finiteOrNull(dto.runtime?.total_alloc_bytes) } : {}),
    goroutines: finiteOrNull(dto.runtime?.goroutines),
    threads: finiteOrNull(dto.runtime?.threads),
    openFds: finiteOrNull(dto.process?.open_fds),
    maxFds: finiteOrNull(dto.process?.max_fds),
    cpuSecondsTotal: finiteOrNull(dto.process?.cpu_seconds_total),
    gcCount: finiteOrNull(dto.runtime?.gc_count),
    gcAvgPauseMs: finiteOrNull(dto.runtime?.gc_avg_pause_ms),
    updatesTotal: finiteOrNull(dto.telemetry?.updates_total),
    decodeErrorsTotal: finiteOrNull(dto.telemetry?.decode_errors_total),
    unmappedTotal: finiteOrNull(dto.telemetry?.unmapped_total),
    prefilteredTotal: finiteOrNull(dto.telemetry?.prefiltered_total),
    wsClients: finiteOrNull(dto.telemetry?.websocket_clients),
    reconnectsTotal: finiteOrZero(dto.telemetry?.reconnects_total),
    reconnectsByDevice,
    ...(Object.keys(byStream).length > 0 ? { byStream } : {}),
    familySeriesCounts: {},
    totalSeries: 0,
    entityCounts,
    totalEntities: finiteOrNull(dto.total_entities) ?? computedEntities,
    byDevice,
  }
}

function emptyDeviceRollup(): PerDevicePromRollup {
  return {
    ifTotal: 0,
    ifOperUp: 0,
    ifStale: 0,
    rxBps: 0,
    txBps: 0,
    capacityBps: 0,
    rxPps: 0,
    txPps: 0,
    lagTotal: 0,
    lagDegraded: 0,
    fcsActivePorts: 0,
    errorSum: 0,
    discardSum: 0,
    opticsPresent: 0,
    opticsRxLos: 0,
    opticsTxFault: 0,
    opticsDomAlarms: 0,
    opticsDomWarnings: 0,
    opticsMaxTempC: null,
    opticsFecUncorrectablePorts: 0,
  }
}

const OPTICS_ALARM_METRICS = new Set([
  'network_optic_rx_low_alarm',
  'network_optic_rx_high_alarm',
  'network_optic_tx_low_alarm',
  'network_optic_tx_high_alarm',
  'network_optics_dom_alarm',
  'network_optics_rx_power_low_alarm',
  'network_optics_rx_power_high_alarm',
  'network_optics_tx_power_low_alarm',
  'network_optics_tx_power_high_alarm',
  'network_optics_temp_high_alarm',
  'network_optics_temp_low_alarm',
])

const OPTICS_WARN_METRICS = new Set([
  'network_optic_rx_low_warn',
  'network_optic_rx_high_warn',
  'network_optic_tx_low_warn',
  'network_optic_tx_high_warn',
  'network_optics_dom_warning',
  'network_optics_rx_power_low_warn',
  'network_optics_rx_power_high_warn',
  'network_optics_tx_power_low_warn',
  'network_optics_tx_power_high_warn',
  'network_optics_temp_high_warn',
  'network_optics_temp_low_warn',
])

/** Extract ONLY the `device="..."` label value from a Prometheus label block (all other labels dropped). */
function extractDeviceLabel(labels: string): string | null {
  let idx = 0
  while (idx < labels.length) {
    const pos = labels.indexOf('device="', idx)
    if (pos === -1) return null
    const prev = pos > 0 ? labels[pos - 1] : ','
    if (prev !== ',' && prev !== ' ' && prev !== '\t' && prev !== '{') {
      idx = pos + 8
      continue
    }
    let out = ''
    let i = pos + 8
    while (i < labels.length) {
      const ch = labels[i]!
      if (ch === '\\' && i + 1 < labels.length) {
        const next = labels[i + 1]!
        out += next === 'n' ? '\n' : next
        i += 2
        continue
      }
      if (ch === '"') return out || null
      out += ch
      i++
    }
    return null
  }
  return null
}

function isReadableStream(
  src: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | string>,
): src is ReadableStream<Uint8Array> {
  return typeof (src as ReadableStream<Uint8Array>).getReader === 'function'
}

/**
 * Stream-parse `netstatex` Prometheus `/metrics` line-by-line with constant memory overhead.
 * Extracts allowlisted collector self-metrics, `network_*` family series counts, and per-device
 * interface/optics rollups while discarding interface names, neighbor IPs, and other labels.
 */
export async function parsePromMetricsStream(
  source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | string>,
): Promise<ParsedNetstatexPromMetrics> {
  const out: ParsedNetstatexPromMetrics = {
    startTimeSeconds: null,
    rssBytes: null,
    virtualBytes: null,
    heapAllocBytes: null,
    heapInuseBytes: null,
    heapSysBytes: null,
    goroutines: null,
    threads: null,
    openFds: null,
    maxFds: null,
    cpuSecondsTotal: null,
    gcCount: null,
    gcAvgPauseMs: null,
    updatesTotal: null,
    decodeErrorsTotal: null,
    unmappedTotal: null,
    prefilteredTotal: null,
    wsClients: null,
    reconnectsTotal: 0,
    reconnectsByDevice: {},
    familySeriesCounts: {},
    totalSeries: 0,
    byDevice: {},
  }
  let gcPauseSumSeconds: number | null = null

  const ensureDevice = (device: string): PerDevicePromRollup => {
    let rec = out.byDevice[device]
    if (!rec) {
      rec = emptyDeviceRollup()
      out.byDevice[device] = rec
    }
    return rec
  }

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1).trim() : rawLine.trim()
    if (!line || line.charCodeAt(0) === 35 /* '#' */) return

    const braceOpen = line.indexOf('{')
    let metricName: string
    let labels = ''
    let rest: string
    if (braceOpen !== -1) {
      metricName = line.slice(0, braceOpen)
      // Find closing brace not inside quotes
      let inQuote = false
      let braceClose = -1
      for (let i = braceOpen + 1; i < line.length; i++) {
        const ch = line[i]
        if (ch === '\\' && inQuote) {
          i++
          continue
        }
        if (ch === '"') inQuote = !inQuote
        else if (ch === '}' && !inQuote) {
          braceClose = i
          break
        }
      }
      if (braceClose === -1) return
      labels = line.slice(braceOpen + 1, braceClose)
      rest = line.slice(braceClose + 1).trimStart()
    } else {
      const sp = line.search(/\s/)
      if (sp === -1) return
      metricName = line.slice(0, sp)
      rest = line.slice(sp + 1).trimStart()
    }

    if (!metricName || !rest) return
    const valEnd = rest.search(/\s/)
    const valStr = valEnd === -1 ? rest : rest.slice(0, valEnd)
    const value = Number(valStr)
    if (!Number.isFinite(value)) return

    out.totalSeries += 1
    if (metricName.startsWith('network_')) {
      out.familySeriesCounts[metricName] = (out.familySeriesCounts[metricName] ?? 0) + 1
    }

    switch (metricName) {
      case 'process_start_time_seconds':
        out.startTimeSeconds = value
        return
      case 'process_resident_memory_bytes':
        out.rssBytes = value
        return
      case 'process_virtual_memory_bytes':
        out.virtualBytes = value
        return
      case 'process_open_fds':
        out.openFds = value
        return
      case 'process_max_fds':
        out.maxFds = value
        return
      case 'process_cpu_seconds_total':
        out.cpuSecondsTotal = value
        return
      case 'go_goroutines':
        out.goroutines = value
        return
      case 'go_threads':
        out.threads = value
        return
      case 'go_memstats_heap_alloc_bytes':
        out.heapAllocBytes = value
        return
      case 'go_memstats_heap_inuse_bytes':
        out.heapInuseBytes = value
        return
      case 'go_memstats_heap_sys_bytes':
        out.heapSysBytes = value
        return
      case 'go_gc_duration_seconds_count':
        out.gcCount = value
        return
      case 'go_gc_duration_seconds_sum':
        gcPauseSumSeconds = value
        return
      case 'netstatex_telemetry_updates_total':
        out.updatesTotal = (out.updatesTotal ?? 0) + value
        return
      case 'netstatex_telemetry_decode_errors_total':
        out.decodeErrorsTotal = (out.decodeErrorsTotal ?? 0) + value
        return
      case 'netstatex_telemetry_unmapped_total':
        out.unmappedTotal = (out.unmappedTotal ?? 0) + value
        return
      case 'netstatex_telemetry_prefiltered_total':
        out.prefilteredTotal = (out.prefilteredTotal ?? 0) + value
        return
      case 'netstatex_ws_clients':
      case 'netstatex_websocket_clients':
        out.wsClients = value
        return
      case 'netstatex_gnmi_reconnects_total': {
        out.reconnectsTotal += value
        if (labels) {
          const dev = extractDeviceLabel(labels)
          if (dev && value > 0) {
            out.reconnectsByDevice[dev] = (out.reconnectsByDevice[dev] ?? 0) + value
          }
        }
        return
      }
      default:
        break
    }

    if (
      !labels ||
      (!metricName.startsWith('network_interface_') &&
        !metricName.startsWith('network_lag_') &&
        !metricName.startsWith('network_optic_') &&
        !metricName.startsWith('network_optics_'))
    ) {
      return
    }
    const dev = extractDeviceLabel(labels)
    if (!dev) return

    switch (metricName) {
      case 'network_interface_oper_state': {
        const rec = ensureDevice(dev)
        rec.ifTotal += 1
        if (value === 1) rec.ifOperUp += 1
        return
      }
      case 'network_interface_telemetry_live': {
        const rec = ensureDevice(dev)
        if (value === 0) rec.ifStale += 1
        return
      }
      case 'network_interface_rx_bps':
      case 'network_interface_rx_bits_per_second': {
        if (value > 0) ensureDevice(dev).rxBps += value
        return
      }
      case 'network_interface_tx_bps':
      case 'network_interface_tx_bits_per_second': {
        if (value > 0) ensureDevice(dev).txBps += value
        return
      }
      case 'network_interface_capacity_bps':
      case 'network_interface_capacity_bits_per_second':
      case 'network_interface_speed_bps': {
        if (value > 0) ensureDevice(dev).capacityBps += value
        return
      }
      case 'network_interface_rx_pps':
      case 'network_interface_rx_packets_per_second': {
        if (value > 0) ensureDevice(dev).rxPps += value
        return
      }
      case 'network_interface_tx_pps':
      case 'network_interface_tx_packets_per_second': {
        if (value > 0) ensureDevice(dev).txPps += value
        return
      }
      case 'network_interface_lag_degraded':
      case 'network_lag_degraded': {
        const rec = ensureDevice(dev)
        rec.lagTotal += 1
        if (value >= 1) rec.lagDegraded += 1
        return
      }
      case 'network_interface_rx_fcs_errors_per_second': {
        if (value > 0) ensureDevice(dev).fcsActivePorts += 1
        return
      }
      case 'network_interface_rx_errors_total':
      case 'network_interface_tx_errors_total': {
        if (value >= 0) ensureDevice(dev).errorSum += value
        return
      }
      case 'network_interface_rx_discards_total':
      case 'network_interface_tx_discards_total': {
        if (value >= 0) ensureDevice(dev).discardSum += value
        return
      }
      case 'network_optic_present':
      case 'network_optics_present':
      case 'network_optics_transceiver_present': {
        if (value >= 1) ensureDevice(dev).opticsPresent += 1
        return
      }
      case 'network_optic_rx_los':
      case 'network_optics_rx_los': {
        if (value >= 1) ensureDevice(dev).opticsRxLos += 1
        return
      }
      case 'network_optic_tx_fault':
      case 'network_optics_tx_fault': {
        if (value >= 1) ensureDevice(dev).opticsTxFault += 1
        return
      }
      case 'network_optic_temperature_celsius':
      case 'network_optics_temperature_celsius':
      case 'network_optics_temperature_c': {
        const rec = ensureDevice(dev)
        rec.opticsMaxTempC = rec.opticsMaxTempC === null ? value : Math.max(rec.opticsMaxTempC, value)
        return
      }
      case 'network_optic_fec_uncorrectable_blocks_total':
      case 'network_optics_fec_uncorrectable_blocks':
      case 'network_optics_fec_uncorrectable_words': {
        if (value > 0) ensureDevice(dev).opticsFecUncorrectablePorts += 1
        return
      }
      default: {
        if (OPTICS_ALARM_METRICS.has(metricName) && value >= 1) {
          ensureDevice(dev).opticsDomAlarms += 1
        } else if (OPTICS_WARN_METRICS.has(metricName) && value >= 1) {
          ensureDevice(dev).opticsDomWarnings += 1
        }
      }
    }
  }

  const decoder = new TextDecoder()
  let pending = ''
  const feedChunk = (chunk: Uint8Array | string) => {
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
    if (!text) return
    pending = pending ? pending + text : text
    let start = 0
    let nl = pending.indexOf('\n', start)
    while (nl !== -1) {
      processLine(pending.slice(start, nl))
      start = nl + 1
      nl = pending.indexOf('\n', start)
    }
    pending = start === 0 ? pending : pending.slice(start)
  }

  if (isReadableStream(source)) {
    const reader = source.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) feedChunk(value)
      }
    } finally {
      reader.releaseLock()
    }
  } else {
    for await (const chunk of source) {
      feedChunk(chunk)
    }
  }

  pending += decoder.decode()
  if (pending.length > 0) processLine(pending)

  if (out.gcCount !== null && out.gcCount > 0 && gcPauseSumSeconds !== null) {
    out.gcAvgPauseMs = (gcPauseSumSeconds / out.gcCount) * 1000
  }

  return out
}

export interface PerfSampleResult {
  perf: NetstatexCollectorPerf
  activeErrorDevices: Record<string, number>
}

export interface PerfSampler {
  record(parsed: ParsedNetstatexPromMetrics, nowMs: number, scrapeDurationMs: number): PerfSampleResult
  unavailable(reason: string, scrapeDurationMs?: number | null): NetstatexCollectorPerf
}

export function createPerfSampler(maxSamples = 20): PerfSampler {
  let prevParsed: ParsedNetstatexPromMetrics | null = null
  let prevTs: number | null = null
  const history: NetstatexPerfSample[] = []

  return {
    record(parsed, nowMs, scrapeDurationMs): PerfSampleResult {
      const dtSec = prevTs !== null ? (nowMs - prevTs) / 1000 : 0
      const cpuCores = computeRateDelta(prevParsed?.cpuSecondsTotal, parsed.cpuSecondsTotal, dtSec)
      const allocBytesPerSec = computeRateDelta(prevParsed?.totalAllocBytes, parsed.totalAllocBytes, dtSec)
      const updatesPerSec = computeRateDelta(prevParsed?.updatesTotal, parsed.updatesTotal, dtSec)
      const unmappedPerSec = computeRateDelta(prevParsed?.unmappedTotal, parsed.unmappedTotal, dtSec)

      let decodeErrorsDelta: number | null = null
      if (
        prevParsed?.decodeErrorsTotal != null &&
        parsed.decodeErrorsTotal != null &&
        parsed.decodeErrorsTotal >= prevParsed.decodeErrorsTotal
      ) {
        decodeErrorsDelta = parsed.decodeErrorsTotal - prevParsed.decodeErrorsTotal
      }

      let prefilteredRatio: number | null = null
      const dUpd =
        prevParsed?.updatesTotal != null &&
        parsed.updatesTotal != null &&
        parsed.updatesTotal >= prevParsed.updatesTotal
          ? parsed.updatesTotal - prevParsed.updatesTotal
          : null
      const dPref =
        prevParsed?.prefilteredTotal != null &&
        parsed.prefilteredTotal != null &&
        parsed.prefilteredTotal >= prevParsed.prefilteredTotal
          ? parsed.prefilteredTotal - prevParsed.prefilteredTotal
          : null
      if (dUpd !== null && dPref !== null && dUpd + dPref > 0) {
        prefilteredRatio = dPref / (dUpd + dPref)
      } else if (
        parsed.updatesTotal != null &&
        parsed.prefilteredTotal != null &&
        parsed.updatesTotal + parsed.prefilteredTotal > 0
      ) {
        prefilteredRatio = parsed.prefilteredTotal / (parsed.updatesTotal + parsed.prefilteredTotal)
      }

      const activeErrorDevices: Record<string, number> = {}
      if (prevParsed) {
        for (const [dev, cur] of Object.entries(parsed.byDevice)) {
          const prev = prevParsed.byDevice[dev]
          if (!prev) continue
          const errReset = cur.errorSum < prev.errorSum
          const discReset = cur.discardSum < prev.discardSum
          if (!errReset && !discReset && (cur.errorSum > prev.errorSum || cur.discardSum > prev.discardSum)) {
            activeErrorDevices[dev] = 1
          }
        }
      }

      const sample: NetstatexPerfSample = {
        ts: nowMs,
        cpuCores,
        rssBytes: parsed.rssBytes,
        heapInuseBytes: parsed.heapInuseBytes,
        goroutines: parsed.goroutines,
        updatesPerSec,
        unmappedPerSec,
      }
      history.push(sample)
      if (history.length > maxSamples) history.shift()

      prevParsed = parsed
      prevTs = nowMs

      const uptimeSeconds =
        parsed.startTimeSeconds !== null ? Math.max(0, Math.floor(nowMs / 1000 - parsed.startTimeSeconds)) : null

      return {
        perf: {
          available: true,
          scrapeDurationMs,
          uptimeSeconds,
          rssBytes: parsed.rssBytes,
          virtualBytes: parsed.virtualBytes,
          heapAllocBytes: parsed.heapAllocBytes,
          heapInuseBytes: parsed.heapInuseBytes,
          heapSysBytes: parsed.heapSysBytes,
          ...(parsed.heapLiveBytes !== undefined ? { heapLiveBytes: parsed.heapLiveBytes } : {}),
          ...(parsed.totalAllocBytes !== undefined ? { totalAllocBytes: parsed.totalAllocBytes } : {}),
          ...(parsed.totalAllocBytes !== undefined || allocBytesPerSec !== null ? { allocBytesPerSec } : {}),
          goroutines: parsed.goroutines,
          threads: parsed.threads,
          openFds: parsed.openFds,
          maxFds: parsed.maxFds,
          cpuCores,
          cpuSecondsTotal: parsed.cpuSecondsTotal,
          gcCount: parsed.gcCount,
          gcAvgPauseMs: parsed.gcAvgPauseMs,
          updatesTotal: parsed.updatesTotal,
          updatesPerSec,
          decodeErrorsTotal: parsed.decodeErrorsTotal,
          decodeErrorsDelta,
          unmappedTotal: parsed.unmappedTotal,
          unmappedPerSec,
          prefilteredTotal: parsed.prefilteredTotal,
          prefilteredRatio,
          wsClients: parsed.wsClients,
          reconnectsTotal: parsed.reconnectsTotal,
          reconnectsByDevice: { ...parsed.reconnectsByDevice },
          ...(parsed.byStream
            ? {
                byStream: Object.fromEntries(
                  Object.entries(parsed.byStream).map(([k, v]) => [k, { ...v }]),
                ),
              }
            : {}),
          history: [...history],
        },
        activeErrorDevices,
      }
    },

    unavailable(reason, scrapeDurationMs = null): NetstatexCollectorPerf {
      return {
        available: false,
        unavailableReason: reason,
        scrapeDurationMs,
        uptimeSeconds: null,
        rssBytes: null,
        virtualBytes: null,
        heapAllocBytes: null,
        heapInuseBytes: null,
        heapSysBytes: null,
        goroutines: null,
        threads: null,
        openFds: null,
        maxFds: null,
        cpuCores: null,
        cpuSecondsTotal: null,
        gcCount: null,
        gcAvgPauseMs: null,
        updatesTotal: null,
        updatesPerSec: null,
        decodeErrorsTotal: null,
        decodeErrorsDelta: null,
        unmappedTotal: null,
        unmappedPerSec: null,
        prefilteredTotal: null,
        prefilteredRatio: null,
        wsClients: null,
        reconnectsTotal: 0,
        reconnectsByDevice: {},
        history: [...history],
      }
    },
  }
}
