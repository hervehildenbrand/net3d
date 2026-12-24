/**
 * Pure gNMI link-health types and helpers shared across external BGP links and
 * internal backbone/circuit links: optical DOM, PPS / average packet size,
 * active error/discard rates, carrier flaps, and MTU mismatch checks.
 */
import { computeThresholdGauge } from './thresholdgauge'

export type LinkHealthSeverity = 'ok' | 'warn' | 'crit'

/** Device-reported transceiver EEPROM DOM power thresholds (dBm). */
export interface OpticThresholds {
  rxHighAlarmDbm: number | null
  rxHighWarnDbm: number | null
  rxLowWarnDbm: number | null
  rxLowAlarmDbm: number | null
  txHighAlarmDbm: number | null
  txHighWarnDbm: number | null
  txLowWarnDbm: number | null
  txLowAlarmDbm: number | null
}

/** Device-authoritative optical power threshold breach (from hardware flags or EEPROM limits). */
export type OpticPowerAlarm =
  | 'rx-low-alarm'
  | 'rx-low-warn'
  | 'rx-high-alarm'
  | 'rx-high-warn'
  | 'tx-low-alarm'
  | 'tx-low-warn'
  | 'tx-high-alarm'
  | 'tx-high-warn'

export interface LinkOpticSummary {
  /** Normalized PMD/optic label, e.g. "100GBASE-LR4", "10GBASE-LR". */
  pmd: string | null
  vendorPart: string | null
  lanes: number
  /** Min/max RX optical power across valid lanes (dBm); invalid sentinels filtered out. */
  rxMinDbm: number | null
  rxMaxDbm: number | null
  txMinDbm: number | null
  txMaxDbm: number | null
  rxLos: boolean
  txFault: boolean
  /** Explicitly false when the transceiver does not support DOM (omitted when supported or unknown). */
  domSupported?: boolean
  /** Device-reported transceiver EEPROM DOM power thresholds (null when unavailable). */
  thresholds?: OpticThresholds | null
  /** Active device-reported RX/TX optical power alarms/warnings (empty when healthy or unthresholded). */
  alarms?: OpticPowerAlarm[]
  /** Device-authoritative optical health severity. */
  severity: LinkHealthSeverity
  /** Module temperature in Celsius when reported and within valid DOM range [-40, 125]. */
  temperatureC?: number | null
  /** Module supply voltage in Volts when reported and within valid DOM range [0.5, 10]. */
  supplyVoltageV?: number | null
  /** Active FEC mode reported by hardware/gNMI (e.g. "FEC_RS"). */
  fecMode?: string | null
  /** Active FEC lock status reported by hardware/gNMI (e.g. "FEC_STATUS_LOCKED"). */
  fecStatus?: string | null
  /** Cumulative FEC corrected bit count when reported. */
  fecCorrectedBits?: number | null
  /** Cumulative FEC uncorrectable block count when reported (informational only; not an alarm). */
  fecUncorrectableBlocks?: number | null
  /** True when the transceiver reports a live hardware fault condition. */
  faultCondition?: boolean
  /** True when any optical lane reports live RX CDR loss of lock. */
  rxCdrLol?: boolean
}

/** Per-device transceiver optical DOM summaries served by `/api/telemetry/sites/:site/devices/:device/optics`. */
export interface DeviceOpticsResponse {
  optics: Record<string, LinkOpticSummary>
}

/** Look up a port's optical summary by exact name, case-insensitive name, or EOS `/1` lane suffix. */
export function lookupOptic(
  optics: Record<string, LinkOpticSummary> | undefined,
  name: string,
): { key: string; summary: LinkOpticSummary } | null {
  if (!optics) return null
  if (optics[name]) return { key: name, summary: optics[name] }
  const want = name.toLowerCase()
  for (const [k, v] of Object.entries(optics)) {
    const lk = k.toLowerCase()
    if (lk === want || lk.replace(/\/1$/, '') === want) return { key: k, summary: v }
  }
  return null
}

export interface LagSummary {
  type: string | null
  speedBps: number | null
  minLinks: number | null
  members: string[]
  activeMembers: number
  degraded: boolean
}

export interface LacpSummary {
  bundle: string | null
  syncState: string | null
  activity: string | null
  collecting: boolean | null
  distributing: boolean | null
  lacpErrors?: number | null
  lacpRxErrors?: number | null
  lacpTxErrors?: number | null
  actorSyncTransitions?: number | null
  partnerSyncTransitions?: number | null
}

/** Browser-safe BFD session summary on one port (peer IP addresses stripped server-side). */
export interface BfdPortSummary {
  state: string | null
  localDiag: string | null
  failureTransitions: number | null
  lastFailureTime: string | null
  protocols: string[]
  stale: boolean
  desiredMinTxUs?: number | null
  remoteMinRxUs?: number | null
  detectionMultiplier?: number | null
}

export interface CollectorEventEntry {
  seq: number
  timestamp: string
  type: string
  device: string
  interface?: string
  domain?: string
  change: string
  field?: string
  from?: string
  to?: string
}

export interface CollectorEventsPage {
  events: CollectorEventEntry[]
  oldest: number
  newest: number
  gap: boolean
}

export interface PortHealthSnapshot {
  rxPps: number | null
  txPps: number | null
  /** Derived average packet size in bytes: bps / (8 * pps), null when pps <= 0. */
  avgRxPktBytes: number | null
  avgTxPktBytes: number | null
  rxErrors: number | null
  txErrors: number | null
  rxDiscards: number | null
  txDiscards: number | null
  rxErrorsRate: number | null
  txErrorsRate: number | null
  rxDiscardsRate: number | null
  txDiscardsRate: number | null
  carrierTransitions: number | null
  mtu: number | null
  optic: LinkOpticSummary | null
  aggregateId?: string | null
  lag?: LagSummary | null
  lacp?: LacpSummary | null
  bfd?: BfdPortSummary | null
  rxFcsErrors?: number | null
  rxFcsErrorsRate?: number | null
  rxPausePps?: number | null
  txPausePps?: number | null
  rxUnicastPps?: number | null
  txUnicastPps?: number | null
  rxMulticastPps?: number | null
  txMulticastPps?: number | null
  rxBroadcastPps?: number | null
  txBroadcastPps?: number | null
}

export interface CircuitEndHealth extends PortHealthSnapshot {
  site: string
  device: string
  iface: string
  operState: string | null
  adminState?: string | null
  capacityBps: number | null
  rxBps: number | null
  txBps: number | null
  stale: boolean
}

export interface CircuitHealthSummary {
  severity: LinkHealthSeverity
  /** Actionable alerts (active errors/discards, low RX light / LOS, MTU mismatch). */
  alerts: string[]
  mtuMismatch: boolean
  ends: CircuitEndHealth[]
}

export interface RawOpticThresholdsLike {
  rx_high_alarm_dbm?: number | null
  rx_high_warn_dbm?: number | null
  rx_low_warn_dbm?: number | null
  rx_low_alarm_dbm?: number | null
  tx_high_alarm_dbm?: number | null
  tx_high_warn_dbm?: number | null
  tx_low_warn_dbm?: number | null
  tx_low_alarm_dbm?: number | null
}

export interface RawOpticChannelLike {
  rx_power_dbm?: number | null
  tx_power_dbm?: number | null
  rx_los?: boolean | null
  tx_fault?: boolean | null
  rx_low_alarm?: boolean | null
  rx_low_warn?: boolean | null
  rx_high_alarm?: boolean | null
  rx_high_warn?: boolean | null
  tx_low_alarm?: boolean | null
  tx_low_warn?: boolean | null
  tx_high_alarm?: boolean | null
  tx_high_warn?: boolean | null
  rx_cdr_lol?: boolean | null
  fec_corrected_bits?: number | null
  fec_uncorrectable_blocks?: number | null
}

export interface RawOpticLike {
  present?: boolean
  dom_supported?: boolean | null
  form_factor?: string | null
  vendor_part?: string | null
  ethernet_pmd?: string | null
  temperature_c?: number | null
  supply_voltage_v?: number | null
  fec_mode?: string | null
  fec_status?: string | null
  fec_corrected_bits?: number | null
  fec_uncorrectable_blocks?: number | null
  fault_condition?: boolean | null
  thresholds?: RawOpticThresholdsLike | null
  channels?: readonly RawOpticChannelLike[] | null
}

const SEVERITY_RANK: Record<LinkHealthSeverity, number> = { ok: 0, warn: 1, crit: 2 }

export function maxSeverity(a: LinkHealthSeverity, b: LinkHealthSeverity): LinkHealthSeverity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b
}

const UNKNOWN_OPTIC_RE = /^(?:ETH_)?(?:UNDEFINED|UNKNOWN|NON_COMPLIANT|UNSPECIFIED|OTHER|UNSUPPORTED)/i

const VENDOR_PART_OPTIC_TYPE_RE =
  /(?:^|[-_\s])(?:(?:[XQ]?SR|LR|ER|ZR|DR|FR|CR|PSM|CWDM|DWDM|SWDM|BIDI|BXD|BXU|LX|SX|EX|ZX|BX|USR|LRL|XSR|SRBD|AOC|DAC|TWINAX)\d*[A-Z]?|1000BASE-?T|BASE-?T|1G-?T|10G-?T|SFP-?T|GLC-?TE?)(?:$|[-_\s])/i

function cleanOpticToken(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim()
  if (!s || UNKNOWN_OPTIC_RE.test(s)) return null
  return s.replace(/^ETH_/i, '').replace(/[\s_]+/g, '-')
}

function opticTypeFromVendorPart(vendorPart: string | null | undefined): string | null {
  const cleaned = cleanOpticToken(vendorPart)
  if (!cleaned || !VENDOR_PART_OPTIC_TYPE_RE.test(cleaned)) return null
  return cleaned
}

/**
 * Normalize vendor PMD / optic-type strings (e.g. ETH_100GBASE_LR4 -> 100GBASE-LR4).
 * When `ethernet_pmd` is ETH_UNDEFINED (common on Arista EOS 25G/100G/400G and
 * third-party Junos Evo ZR4/ER4L optics), falls back to a recognizable optical
 * reach/media `vendorPart` before generic `formFactor`.
 */
export function normalizeOpticPmd(
  pmd: string | null | undefined,
  formFactor?: string | null,
  vendorPart?: string | null,
): string | null {
  return cleanOpticToken(pmd) ?? opticTypeFromVendorPart(vendorPart) ?? cleanOpticToken(formFactor)
}

/** Valid optical DOM range in dBm; drops Junos INT32_MIN/100 (-21474836) sentinels. */
function validDbm(v: number | null | undefined): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  if (v < -50 || v > 20) return null
  return Math.round(v * 100) / 100
}

/** Valid transceiver DOM temperature in °C; drops hardware sentinels outside [-40, 125]. */
function validTemperatureC(v: number | null | undefined): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  if (v < -40 || v > 125) return null
  return Math.round(v * 10) / 10
}

/** Valid transceiver supply voltage in V; drops unprogrammed/zero sentinels outside [0.5, 10]. */
function validSupplyVoltageV(v: number | null | undefined): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  if (v < 0.5 || v > 10) return null
  return Math.round(v * 100) / 100
}

function validNonNegInt(v: number | null | undefined): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null
  return Math.round(v)
}

function foldOpticCounter(
  moduleVal: number | null | undefined,
  channels: readonly RawOpticChannelLike[],
  pick: (ch: RawOpticChannelLike) => number | null | undefined,
): number | null | undefined {
  const top = validNonNegInt(moduleVal)
  if (top !== null) return top
  let sawDefined = moduleVal !== undefined
  let sum = 0
  let sawValidChannel = false
  for (const ch of channels) {
    const raw = pick(ch)
    if (raw !== undefined) sawDefined = true
    const n = validNonNegInt(raw)
    if (n !== null) {
      sum += n
      sawValidChannel = true
    }
  }
  if (sawValidChannel) return sum
  return sawDefined ? null : undefined
}

interface AxisThresholds {
  loA: number | null
  loW: number | null
  hiW: number | null
  hiA: number | null
  /** True when raw thresholds were present on this axis but rejected as degenerate/non-DOM. */
  degenerate: boolean
  /** Common placeholder value when all present raw thresholds on the axis were identical (e.g. 0 or -40). */
  sentinelDbm: number | null
}

const EMPTY_AXIS_THRESHOLDS: AxisThresholds = {
  loA: null,
  loW: null,
  hiW: null,
  hiA: null,
  degenerate: false,
  sentinelDbm: null,
}

function sanitizeAxisThresholds(
  rawLoA: number | null | undefined,
  rawLoW: number | null | undefined,
  rawHiW: number | null | undefined,
  rawHiA: number | null | undefined,
): AxisThresholds {
  let loA = validDbm(rawLoA)
  let loW = validDbm(rawLoW)
  let hiW = validDbm(rawHiW)
  let hiA = validDbm(rawHiA)

  const present = [loA, loW, hiW, hiA].filter((v): v is number => v !== null)
  if (present.length === 0) return EMPTY_AXIS_THRESHOLDS

  const sentinelDbm = present.length >= 2 && present.every((v) => v === present[0]) ? present[0]! : null
  const reject = (): AxisThresholds => ({
    loA: null,
    loW: null,
    hiW: null,
    hiA: null,
    degenerate: true,
    sentinelDbm,
  })

  // Collapsed warning window: allow keeping valid alarm limits only when warnings are unpopulated 0/0.
  if (loW !== null && hiW !== null && loW >= hiW) {
    if (loW === 0 && hiW === 0 && loA !== null && hiA !== null && loA < hiA) {
      loW = null
      hiW = null
    } else {
      return reject()
    }
  }

  // Reject strictly inverted warn/alarm order on either side.
  if (loA !== null && loW !== null && loA > loW) return reject()
  if (hiW !== null && hiA !== null && hiW > hiA) return reject()

  // Reject single-sided 0/0 placeholder pairs when the opposite side is absent.
  if (loA === 0 && loW === 0 && hiW === null && hiA === null) return reject()
  if (hiW === 0 && hiA === 0 && loA === null && loW === null) return reject()

  // Reject collapsed or inverted low-vs-high operating window (0/0, -40/-40, +8.16/+8.16, inverted).
  const lowBound = loW ?? loA
  const highBound = hiW ?? hiA
  if (lowBound !== null && highBound !== null && lowBound >= highBound) return reject()
  if (loA !== null && hiA !== null && loA >= hiA) return reject()

  return { loA, loW, hiW, hiA, degenerate: false, sentinelDbm: null }
}

function parseOpticThresholds(raw: RawOpticThresholdsLike | null | undefined): {
  thresholds: OpticThresholds | null
  rx: AxisThresholds
  tx: AxisThresholds
} {
  if (!raw) return { thresholds: null, rx: EMPTY_AXIS_THRESHOLDS, tx: EMPTY_AXIS_THRESHOLDS }
  const rx = sanitizeAxisThresholds(
    raw.rx_low_alarm_dbm,
    raw.rx_low_warn_dbm,
    raw.rx_high_warn_dbm,
    raw.rx_high_alarm_dbm,
  )
  const tx = sanitizeAxisThresholds(
    raw.tx_low_alarm_dbm,
    raw.tx_low_warn_dbm,
    raw.tx_high_warn_dbm,
    raw.tx_high_alarm_dbm,
  )
  const t: OpticThresholds = {
    rxHighAlarmDbm: rx.hiA,
    rxHighWarnDbm: rx.hiW,
    rxLowWarnDbm: rx.loW,
    rxLowAlarmDbm: rx.loA,
    txHighAlarmDbm: tx.hiA,
    txHighWarnDbm: tx.hiW,
    txLowWarnDbm: tx.loW,
    txLowAlarmDbm: tx.loA,
  }
  const hasAny =
    t.rxHighAlarmDbm !== null ||
    t.rxHighWarnDbm !== null ||
    t.rxLowWarnDbm !== null ||
    t.rxLowAlarmDbm !== null ||
    t.txHighAlarmDbm !== null ||
    t.txHighWarnDbm !== null ||
    t.txLowWarnDbm !== null ||
    t.txLowAlarmDbm !== null
  return { thresholds: hasAny ? t : null, rx, tx }
}

function isNonDomSentinelPower(v: number, axis: AxisThresholds): boolean {
  if (!axis.degenerate || axis.sentinelDbm === null) return false
  return v === axis.sentinelDbm || v === 0 || v === -40
}

const OPTIC_ALARM_ORDER: readonly OpticPowerAlarm[] = [
  'rx-low-alarm',
  'rx-low-warn',
  'rx-high-alarm',
  'rx-high-warn',
  'tx-low-alarm',
  'tx-low-warn',
  'tx-high-alarm',
  'tx-high-warn',
]

/**
 * Summarize a raw collector transceiver DTO into a compact, device-authoritative
 * optical health view. Power alarms are raised ONLY from device-reported hardware
 * alarm flags or device-reported transceiver EEPROM DOM thresholds — never from
 * hardcoded dBm guesses. Transceivers without DOM support (explicit dom_supported=false,
 * degenerate/all-zero thresholds, or contradictory per-lane low+high flags) have
 * DOM power alarms and placeholder readings suppressed while retaining L1 RX LOS/TX fault.
 */
export function summarizeOptic(raw: RawOpticLike | null | undefined): LinkOpticSummary | null {
  if (!raw || raw.present === false) return null
  const channels = raw.channels ?? []
  const explicitNoDom = raw.dom_supported === false
  const parsed = explicitNoDom
    ? {
        thresholds: null,
        rx: { ...EMPTY_AXIS_THRESHOLDS, degenerate: true },
        tx: { ...EMPTY_AXIS_THRESHOLDS, degenerate: true },
      }
    : parseOpticThresholds(raw.thresholds)
  const { thresholds, rx: rxThr, tx: txThr } = parsed

  const rawRxVals: number[] = []
  const rawTxVals: number[] = []
  let rxLos = false
  let txFault = false
  let rxCdrLol = false
  const alarmSet = new Set<OpticPowerAlarm>()

  for (const ch of channels) {
    if (ch.rx_los === true) rxLos = true
    if (ch.tx_fault === true) txFault = true
    if (ch.rx_cdr_lol === true) rxCdrLol = true
    if (explicitNoDom) continue

    const rx = validDbm(ch.rx_power_dbm)
    const tx = validDbm(ch.tx_power_dbm)
    if (rx !== null) rawRxVals.push(rx)
    if (tx !== null) rawTxVals.push(tx)

    // Prefer device-computed hardware DOM alarm/warning flags when exported
    // (Junos native), avoiding comparator hysteresis mismatch right at a threshold.
    // Ignore DOM flags on degenerate axes or when a single lane asserts contradictory low+high.
    const hasRxFlags =
      typeof ch.rx_low_alarm === 'boolean' ||
      typeof ch.rx_low_warn === 'boolean' ||
      typeof ch.rx_high_alarm === 'boolean' ||
      typeof ch.rx_high_warn === 'boolean'
    if (!rxThr.degenerate) {
      if (hasRxFlags) {
        const rxLowHit = ch.rx_low_alarm === true || ch.rx_low_warn === true
        const rxHighHit = ch.rx_high_alarm === true || ch.rx_high_warn === true
        if (!(rxLowHit && rxHighHit)) {
          if (ch.rx_low_alarm === true) alarmSet.add('rx-low-alarm')
          else if (ch.rx_low_warn === true) alarmSet.add('rx-low-warn')
          if (ch.rx_high_alarm === true) alarmSet.add('rx-high-alarm')
          else if (ch.rx_high_warn === true) alarmSet.add('rx-high-warn')
        }
      } else if (rx !== null && thresholds !== null) {
        if (thresholds.rxLowAlarmDbm !== null && rx <= thresholds.rxLowAlarmDbm) alarmSet.add('rx-low-alarm')
        else if (thresholds.rxLowWarnDbm !== null && rx <= thresholds.rxLowWarnDbm) alarmSet.add('rx-low-warn')
        if (thresholds.rxHighAlarmDbm !== null && rx >= thresholds.rxHighAlarmDbm) alarmSet.add('rx-high-alarm')
        else if (thresholds.rxHighWarnDbm !== null && rx >= thresholds.rxHighWarnDbm) alarmSet.add('rx-high-warn')
      }
    }

    const hasTxFlags =
      typeof ch.tx_low_alarm === 'boolean' ||
      typeof ch.tx_low_warn === 'boolean' ||
      typeof ch.tx_high_alarm === 'boolean' ||
      typeof ch.tx_high_warn === 'boolean'
    if (!txThr.degenerate) {
      if (hasTxFlags) {
        const txLowHit = ch.tx_low_alarm === true || ch.tx_low_warn === true
        const txHighHit = ch.tx_high_alarm === true || ch.tx_high_warn === true
        if (!(txLowHit && txHighHit)) {
          if (ch.tx_low_alarm === true) alarmSet.add('tx-low-alarm')
          else if (ch.tx_low_warn === true) alarmSet.add('tx-low-warn')
          if (ch.tx_high_alarm === true) alarmSet.add('tx-high-alarm')
          else if (ch.tx_high_warn === true) alarmSet.add('tx-high-warn')
        }
      } else if (tx !== null && thresholds !== null) {
        if (thresholds.txLowAlarmDbm !== null && tx <= thresholds.txLowAlarmDbm) alarmSet.add('tx-low-alarm')
        else if (thresholds.txLowWarnDbm !== null && tx <= thresholds.txLowWarnDbm) alarmSet.add('tx-low-warn')
        if (thresholds.txHighAlarmDbm !== null && tx >= thresholds.txHighAlarmDbm) alarmSet.add('tx-high-alarm')
        else if (thresholds.txHighWarnDbm !== null && tx >= thresholds.txHighWarnDbm) alarmSet.add('tx-high-warn')
      }
    }
  }

  // Drop placeholder power readings (0 / -40 dBm / sentinel) on axes whose thresholds were degenerate/non-DOM.
  const rxVals =
    rawRxVals.length > 0 && rawRxVals.every((v) => isNonDomSentinelPower(v, rxThr)) ? [] : rawRxVals
  const txVals =
    rawTxVals.length > 0 && rawTxVals.every((v) => isNonDomSentinelPower(v, txThr)) ? [] : rawTxVals

  const domUnsupported =
    explicitNoDom ||
    (thresholds === null && (rxThr.degenerate || txThr.degenerate) && rxVals.length === 0 && txVals.length === 0)

  // An alarm on any lane supersedes a warning in the same direction on another lane.
  if (alarmSet.has('rx-low-alarm')) alarmSet.delete('rx-low-warn')
  if (alarmSet.has('rx-high-alarm')) alarmSet.delete('rx-high-warn')
  if (alarmSet.has('tx-low-alarm')) alarmSet.delete('tx-low-warn')
  if (alarmSet.has('tx-high-alarm')) alarmSet.delete('tx-high-warn')
  const alarms = OPTIC_ALARM_ORDER.filter((a) => alarmSet.has(a))

  const pmd = normalizeOpticPmd(raw.ethernet_pmd, raw.form_factor, raw.vendor_part)
  const vendorPart = raw.vendor_part?.trim() || null
  const rxMinDbm = rxVals.length > 0 ? Math.min(...rxVals) : null
  const rxMaxDbm = rxVals.length > 0 ? Math.max(...rxVals) : null
  const txMinDbm = txVals.length > 0 ? Math.min(...txVals) : null
  const txMaxDbm = txVals.length > 0 ? Math.max(...txVals) : null

  const faultCondition = raw.fault_condition === true
  const temperatureC =
    raw.temperature_c !== undefined ? (explicitNoDom ? null : validTemperatureC(raw.temperature_c)) : undefined
  const supplyVoltageV =
    raw.supply_voltage_v !== undefined ? (explicitNoDom ? null : validSupplyVoltageV(raw.supply_voltage_v)) : undefined
  const fecMode = raw.fec_mode !== undefined ? raw.fec_mode?.trim() || null : undefined
  const fecStatus = raw.fec_status !== undefined ? raw.fec_status?.trim() || null : undefined
  const fecCorrectedBits = foldOpticCounter(raw.fec_corrected_bits, channels, (c) => c.fec_corrected_bits)
  const fecUncorrectableBlocks = foldOpticCounter(
    raw.fec_uncorrectable_blocks,
    channels,
    (c) => c.fec_uncorrectable_blocks,
  )

  let severity: LinkHealthSeverity = 'ok'
  if (rxLos || txFault || rxCdrLol || faultCondition || alarms.some((a) => a.endsWith('-alarm'))) {
    severity = 'crit'
  } else if (alarms.some((a) => a.endsWith('-warn'))) {
    severity = 'warn'
  }

  return {
    pmd,
    vendorPart,
    lanes: channels.length,
    rxMinDbm,
    rxMaxDbm,
    txMinDbm,
    txMaxDbm,
    rxLos,
    txFault,
    ...(domUnsupported ? { domSupported: false } : {}),
    thresholds,
    alarms,
    severity,
    ...(temperatureC !== undefined ? { temperatureC } : {}),
    ...(supplyVoltageV !== undefined ? { supplyVoltageV } : {}),
    ...(fecMode !== undefined ? { fecMode } : {}),
    ...(fecStatus !== undefined ? { fecStatus } : {}),
    ...(fecCorrectedBits !== undefined ? { fecCorrectedBits } : {}),
    ...(fecUncorrectableBlocks !== undefined ? { fecUncorrectableBlocks } : {}),
    ...(faultCondition ? { faultCondition: true } : {}),
    ...(rxCdrLol ? { rxCdrLol: true } : {}),
  }
}

/** Derived average packet size in bytes from bits/s and packets/s. */
export function avgPacketBytes(bps: number | null | undefined, pps: number | null | undefined): number | null {
  if (bps == null || pps == null || !Number.isFinite(bps) || !Number.isFinite(pps) || pps <= 0 || bps < 0) {
    return null
  }
  return Math.round(bps / (8 * pps))
}

/** Compact packet rate string: 0 pps, 450 pps, 47.2 kpps, 184 kpps, 1.4 Mpps. */
export function formatPpsCompact(pps: number | null | undefined): string {
  if (pps == null || !Number.isFinite(pps)) return '—'
  if (pps <= 0) return '0 pps'
  if (pps < 1_000) return `${Math.round(pps)} pps`
  if (pps < 100_000) return `${(pps / 1_000).toFixed(1)} kpps`
  if (pps < 1_000_000) return `${Math.round(pps / 1_000)} kpps`
  return `${(pps / 1_000_000).toFixed(1)} Mpps`
}

/** Compact average packet size string: 64 B, 247 B, 1.1 kB. */
export function formatPacketBytes(bytes: number | null | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return null
  if (bytes < 1_000) return `${Math.round(bytes)} B`
  return `${(bytes / 1_000).toFixed(1)} kB`
}

/** Signed dBm value with one decimal: "+1.2", "-3.4", "0.0". */
export function fmtDbm(v: number): string {
  const s = v.toFixed(1)
  return v > 0 ? `+${s}` : s
}

/** Format optical power range across lanes: "-4.3 dBm" or "-3.7..-2.4 dBm". */
export function formatOpticPower(minDbm: number | null | undefined, maxDbm: number | null | undefined): string {
  if (minDbm == null || !Number.isFinite(minDbm)) return '—'
  const a = fmtDbm(minDbm)
  if (maxDbm == null || !Number.isFinite(maxDbm)) return `${a} dBm`
  const b = fmtDbm(maxDbm)
  return a === b ? `${a} dBm` : `${a}..${b} dBm`
}

export interface OpticGaugeZone {
  kind: LinkHealthSeverity
  startPct: number
  endPct: number
  minDbm: number | null
  maxDbm: number | null
}

export interface OpticGaugeInput {
  minDbm: number
  maxDbm: number
  lowAlarmDbm: number | null
  lowWarnDbm: number | null
  highWarnDbm: number | null
  highAlarmDbm: number | null
}

export interface OpticGaugeLayout {
  zones: OpticGaugeZone[]
  minPct: number
  maxPct: number
  lowAlarmDbm: number | null
  lowWarnDbm: number | null
  highWarnDbm: number | null
  highAlarmDbm: number | null
}

/**
 * Compute piecewise-linear 0..100% zone geometry and marker positions for an
 * optical DOM power gauge. Keeps red/amber threshold bands visually legible
 * across wide-dynamic-range optics (e.g. ZR4 39 dB span with 0.8 dB warn band)
 * while interpolating linearly inside every band.
 */
export function computeOpticGauge(input: OpticGaugeInput): OpticGaugeLayout | null {
  const layout = computeThresholdGauge({
    minValue: input.minDbm,
    maxValue: input.maxDbm,
    lowAlarm: input.lowAlarmDbm,
    lowWarn: input.lowWarnDbm,
    highWarn: input.highWarnDbm,
    highAlarm: input.highAlarmDbm,
    tailSpan: 2,
    openOkSpan: 12,
  })
  if (!layout) return null
  return {
    zones: layout.zones.map((z) => ({
      kind: z.kind,
      startPct: z.startPct,
      endPct: z.endPct,
      minDbm: z.min,
      maxDbm: z.max,
    })),
    minPct: layout.minPct,
    maxPct: layout.maxPct,
    lowAlarmDbm: layout.lowAlarm,
    lowWarnDbm: layout.lowWarn,
    highWarnDbm: layout.highWarn,
    highAlarmDbm: layout.highAlarm,
  }
}

function fmtRatePerSec(r: number): string {
  if (r >= 1_000) return `${(r / 1_000).toFixed(1)}k/s`
  if (r > 0 && r < 0.05) return '<0.1/s'
  return r >= 10 ? `${Math.round(r)}/s` : `${r.toFixed(1)}/s`
}

function positiveRate(v: number | null | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

/** Combined active error rate (rx + tx errors/sec) on one port, 0 when none/invalid. */
export function activeErrorRate(
  h: { rxErrorsRate?: number | null; txErrorsRate?: number | null } | null | undefined,
): number {
  if (!h) return 0
  return positiveRate(h.rxErrorsRate) + positiveRate(h.txErrorsRate)
}

/**
 * Combined active error rate including RX FCS/CRC errors on one port without
 * double-counting platforms whose rxErrorsRate already includes FCS errors.
 */
export function activeTotalErrorRate(
  h: { rxErrorsRate?: number | null; txErrorsRate?: number | null; rxFcsErrorsRate?: number | null } | null | undefined,
): number {
  if (!h) return 0
  return Math.max(positiveRate(h.rxErrorsRate), positiveRate(h.rxFcsErrorsRate)) + positiveRate(h.txErrorsRate)
}

/** Combined active discard rate (rx + tx discards/sec) on one port, 0 when none/invalid. */
export function activeDiscardRate(
  h: { rxDiscardsRate?: number | null; txDiscardsRate?: number | null } | null | undefined,
): number {
  if (!h) return 0
  return positiveRate(h.rxDiscardsRate) + positiveRate(h.txDiscardsRate)
}

/** Active RX FCS/CRC error rate (errors/sec) on one port, 0 when none/invalid. */
export function activeFcsErrorRate(
  h: { rxFcsErrorsRate?: number | null } | null | undefined,
): number {
  if (!h) return 0
  return positiveRate(h.rxFcsErrorsRate)
}

/** Combined active Ethernet PAUSE frame rate (rx + tx pps) on one port, 0 when none/invalid. */
export function activePauseRate(
  h: { rxPausePps?: number | null; txPausePps?: number | null } | null | undefined,
): number {
  if (!h) return 0
  return positiveRate(h.rxPausePps) + positiveRate(h.txPausePps)
}

function fmtBfdIntervalUs(us: number): string {
  if (us >= 1_000_000) {
    const s = us / 1_000_000
    return Number.isInteger(s) ? `${s}s` : `${Number(s.toFixed(1))}s`
  }
  if (us >= 1_000) {
    const ms = us / 1_000
    return Number.isInteger(ms) ? `${ms}ms` : `${Number(ms.toFixed(1))}ms`
  }
  return `${Math.round(us)}us`
}

/** Format BFD negotiated timers compactly (e.g. "100ms × 3" or "tx 50ms / rx 150ms × 3"). */
export function formatBfdTimers(
  bfd: Pick<BfdPortSummary, 'desiredMinTxUs' | 'remoteMinRxUs' | 'detectionMultiplier'> | null | undefined,
): string | null {
  if (!bfd) return null
  const tx = positiveRate(bfd.desiredMinTxUs)
  const rx = positiveRate(bfd.remoteMinRxUs)
  let interval: string | null = null
  if (tx > 0 && rx > 0) {
    interval = tx === rx ? fmtBfdIntervalUs(tx) : `tx ${fmtBfdIntervalUs(tx)} / rx ${fmtBfdIntervalUs(rx)}`
  } else if (tx > 0) {
    interval = `tx ${fmtBfdIntervalUs(tx)}`
  } else if (rx > 0) {
    interval = `rx ${fmtBfdIntervalUs(rx)}`
  }
  if (!interval) return null
  const mult = positiveRate(bfd.detectionMultiplier)
  return mult > 0 ? `${interval} × ${Math.round(mult)}` : interval
}

/** Summed active error rate across all fresh (non-stale), non-admin-down ends of an internal circuit. */
export function circuitActiveErrorRate(health: CircuitHealthSummary | null | undefined): number {
  if (!health) return 0
  let total = 0
  for (const end of health.ends) {
    if (end.stale || isPortAdminDown(end.adminState)) continue
    total += activeTotalErrorRate(end)
  }
  return total
}

/** Compact error rate badge label: "<0.1 err/s", "0.4 err/s", "12 err/s", "1.5k err/s". */
export function formatErrorRateCompact(rate: number): string {
  if (rate >= 1_000) return `${(rate / 1_000).toFixed(1)}k err/s`
  if (rate > 0 && rate < 0.05) return '<0.1 err/s'
  return rate >= 10 ? `${Math.round(rate)} err/s` : `${rate.toFixed(1)} err/s`
}

/** Compact discard rate badge label: "7.0 disc/s", "953 disc/s", "1.5k disc/s". */
export function formatDiscardRateCompact(rate: number): string {
  if (rate >= 1_000) return `${(rate / 1_000).toFixed(1)}k disc/s`
  return rate >= 10 ? `${Math.round(rate)} disc/s` : `${rate.toFixed(1)} disc/s`
}

/** True when a port is intentionally administratively shut down. */
export function isPortAdminDown(adminState: string | null | undefined): boolean {
  return adminState?.toUpperCase() === 'DOWN'
}

/** True when a port is operationally down (DOWN or NOT_PRESENT) and NOT administratively shut down (null adminState is fail-safe). */
export function isPortOperDown(
  operState: string | null | undefined,
  adminState?: string | null,
): boolean {
  const op = operState?.toUpperCase()
  return (op === 'DOWN' || op === 'NOT_PRESENT') && !isPortAdminDown(adminState)
}

/** True when a non-admin-down port is down at L1/L2 (oper DOWN, RX LOS, or TX fault). */
export function isPortLineDown(
  h: PortHealthSnapshot | null | undefined,
  operState?: string | null,
  adminState?: string | null,
): boolean {
  if (isPortAdminDown(adminState)) return false
  if (isPortOperDown(operState, adminState)) return true
  return Boolean(h?.optic?.rxLos || h?.optic?.txFault)
}

/** True when any monitored end of an internal circuit is down (evaluated even if stale after going down). */
export function isCircuitDown(health: CircuitHealthSummary | null | undefined): boolean {
  if (!health || health.ends.length === 0) return false
  return health.ends.some((end) => isPortLineDown(end, end.operState, end.adminState))
}

/** True when a circuit has monitored ends and every monitored end is administratively shut down. */
export function isCircuitAllAdminDown(health: CircuitHealthSummary | null | undefined): boolean {
  if (!health || health.ends.length === 0) return false
  return health.ends.every((end) => isPortAdminDown(end.adminState))
}

const CRIT_OPTIC_LABEL: Partial<Record<OpticPowerAlarm, string>> = {
  'rx-low-alarm': 'RX LOW',
  'rx-high-alarm': 'RX HIGH',
  'tx-low-alarm': 'TX LOW',
  'tx-high-alarm': 'TX HIGH',
}

/**
 * Compact badge labels for critical optical DOM power alarms on a non-down,
 * non-admin-down port (e.g. `['RX LOW']`, `['TX HIGH']`). RX LOS / TX fault
 * are excluded here because they belong to the higher-priority DOWN tier.
 */
export function portCritOpticLabels(
  h: PortHealthSnapshot | null | undefined,
  operState?: string | null,
  adminState?: string | null,
): string[] {
  const op = h?.optic
  const operUp = operState?.toUpperCase()
  if (!op || isPortAdminDown(adminState) || operUp === 'DOWN' || operUp === 'NOT_PRESENT') return []
  if (op.rxLos || op.txFault) return []
  const out: string[] = []
  if (op.rxCdrLol) out.push('CDR LOL')
  if (op.faultCondition) out.push('OPTIC FAULT')
  if (op.alarms !== undefined) {
    for (const alarm of op.alarms) {
      const label = CRIT_OPTIC_LABEL[alarm]
      if (label && !out.includes(label)) out.push(label)
    }
    return out
  }
  if (out.length > 0) return out
  return op.severity === 'crit' ? ['OPTIC ALM'] : []
}

/** Compact critical optical DOM badge across fresh, non-down, non-admin-down ends of a circuit. */
export function circuitCritOpticAlert(health: CircuitHealthSummary | null | undefined): string | null {
  if (!health) return null
  const labels: string[] = []
  for (const end of health.ends) {
    if (end.stale) continue
    for (const label of portCritOpticLabels(end, end.operState, end.adminState)) {
      if (!labels.includes(label)) labels.push(label)
    }
  }
  if (labels.length === 0) return null
  return labels.length === 1 ? labels[0]! : 'OPTIC ALM'
}

/** Window within which a BFD failure timestamp counts as a recent flap on links/badges. */
export const BFD_RECENT_FLAP_WINDOW_MS = 15 * 60 * 1000

/** True when a non-stale BFD summary recorded a failure within the recent-flap window. */
export function isBfdRecentlyFlapped(bfd: BfdPortSummary | null | undefined, nowMs = Date.now()): boolean {
  if (!bfd || bfd.stale || !bfd.lastFailureTime) return false
  const ts = Date.parse(bfd.lastFailureTime)
  if (!Number.isFinite(ts)) return false
  const age = nowMs - ts
  return age >= 0 && age <= BFD_RECENT_FLAP_WINDOW_MS
}

/** Worst non-stale BFD status across all non-admin-down ends of an internal circuit. */
export function circuitBfdStatus(
  health: CircuitHealthSummary | null | undefined,
  nowMs = Date.now(),
): 'down' | 'flapped' | 'up' | null {
  if (!health) return null
  let sawUp = false
  let sawFlapped = false
  for (const end of health.ends) {
    if (end.stale || isPortAdminDown(end.adminState) || !end.bfd || end.bfd.stale) continue
    const st = end.bfd.state?.toUpperCase()
    if (st === 'DOWN') return 'down'
    if (isBfdRecentlyFlapped(end.bfd, nowMs)) sawFlapped = true
    else if (st === 'UP') sawUp = true
  }
  if (sawFlapped) return 'flapped'
  if (sawUp) return 'up'
  return null
}

function formatOpticAlarmReason(alarm: OpticPowerAlarm, op: LinkOpticSummary): string {
  const t = op.thresholds
  const fmtDetail = (
    reading: number | null,
    warnLimit: number | null | undefined,
    almLimit: number | null | undefined,
  ): string => {
    const thrParts: string[] = []
    if (warnLimit != null) thrParts.push(`warn ${fmtDbm(warnLimit)}`)
    if (almLimit != null) thrParts.push(`alm ${fmtDbm(almLimit)}`)
    const thrText = thrParts.length > 0 ? `thr: ${thrParts.join(' / ')} dBm` : null
    if (reading !== null && thrText) return ` (${fmtDbm(reading)} dBm · ${thrText})`
    if (reading !== null) return ` (${fmtDbm(reading)} dBm)`
    if (thrText) return ` (${thrText})`
    return ''
  }
  switch (alarm) {
    case 'rx-low-alarm':
      return `RX low alarm${fmtDetail(op.rxMinDbm, t?.rxLowWarnDbm, t?.rxLowAlarmDbm)}`
    case 'rx-low-warn':
      return `RX low warning${fmtDetail(op.rxMinDbm, t?.rxLowWarnDbm, t?.rxLowAlarmDbm)}`
    case 'rx-high-alarm':
      return `RX high alarm${fmtDetail(op.rxMaxDbm, t?.rxHighWarnDbm, t?.rxHighAlarmDbm)}`
    case 'rx-high-warn':
      return `RX high warning${fmtDetail(op.rxMaxDbm, t?.rxHighWarnDbm, t?.rxHighAlarmDbm)}`
    case 'tx-low-alarm':
      return `TX low alarm${fmtDetail(op.txMinDbm, t?.txLowWarnDbm, t?.txLowAlarmDbm)}`
    case 'tx-low-warn':
      return `TX low warning${fmtDetail(op.txMinDbm, t?.txLowWarnDbm, t?.txLowAlarmDbm)}`
    case 'tx-high-alarm':
      return `TX high alarm${fmtDetail(op.txMaxDbm, t?.txHighWarnDbm, t?.txHighAlarmDbm)}`
    case 'tx-high-warn':
      return `TX high warning${fmtDetail(op.txMaxDbm, t?.txHighWarnDbm, t?.txHighAlarmDbm)}`
  }
}

/** Evaluate actionable live health alerts on one physical port. */
export function portHealthAlerts(
  h: PortHealthSnapshot | null | undefined,
  operState?: string | null,
  adminState?: string | null,
  nowMs = Date.now(),
): { severity: LinkHealthSeverity; reasons: string[] } {
  let severity: LinkHealthSeverity = 'ok'
  const reasons: string[] = []
  const adminDown = isPortAdminDown(adminState)
  const operUp = operState?.toUpperCase()
  const isDown = operUp === 'DOWN' || operUp === 'NOT_PRESENT'

  if (!adminDown && isPortOperDown(operState, adminState)) {
    severity = maxSeverity(severity, 'crit')
    reasons.push('Port DOWN')
  }
  if (!h) return { severity, reasons }

  if (!adminDown) {
    const errRate = activeErrorRate(h)
    // A port keeps its error rate for 30 minutes; once it is down, no error is active any more
    if (errRate > 0 && !isDown) {
      severity = maxSeverity(severity, 'crit')
      reasons.push(`Active errors (${fmtRatePerSec(errRate)})`)
    }
    const fcsRate = activeFcsErrorRate(h)
    if (fcsRate > 0 && !isDown) {
      severity = maxSeverity(severity, 'crit')
      reasons.push(`Active FCS/CRC errors (${fmtRatePerSec(fcsRate)})`)
    }
    const dropRate = (h.rxDiscardsRate ?? 0) + (h.txDiscardsRate ?? 0)
    if (dropRate > 0) {
      severity = maxSeverity(severity, 'warn')
      reasons.push(`Active discards (${fmtRatePerSec(dropRate)})`)
    }
    const pauseRate = activePauseRate(h)
    if (pauseRate > 0) {
      severity = maxSeverity(severity, 'warn')
      reasons.push(`Pause frames (${fmtRatePerSec(pauseRate)})`)
    }
  }

  const op = h.optic
  if (op && !adminDown) {
    if (op.rxLos) {
      severity = maxSeverity(severity, 'crit')
      reasons.push('RX LOS')
    }
    if (op.txFault) {
      severity = maxSeverity(severity, 'crit')
      reasons.push('TX fault')
    }
    if (!isDown) {
      if (op.rxCdrLol) {
        severity = maxSeverity(severity, 'crit')
        reasons.push('RX CDR LOL')
      }
      if (op.faultCondition) {
        severity = maxSeverity(severity, 'crit')
        reasons.push('Optic fault')
      }
      if (op.alarms !== undefined) {
        for (const alarm of op.alarms) {
          if (op.rxLos && (alarm === 'rx-low-alarm' || alarm === 'rx-low-warn')) continue
          severity = maxSeverity(severity, alarm.endsWith('-alarm') ? 'crit' : 'warn')
          reasons.push(formatOpticAlarmReason(alarm, op))
        }
      } else if (!op.rxLos && !op.txFault && !op.rxCdrLol && !op.faultCondition) {
        // Fallback for manually constructed LinkOpticSummary payloads without an explicit alarms array.
        if (op.severity === 'crit') {
          severity = maxSeverity(severity, 'crit')
          reasons.push(formatOpticAlarmReason('rx-low-alarm', op))
        } else if (op.severity === 'warn') {
          severity = maxSeverity(severity, 'warn')
          reasons.push(formatOpticAlarmReason('rx-low-warn', op))
        }
      }
    }
  }

  if (!adminDown && h.lag?.degraded) {
    severity = maxSeverity(severity, h.lag.activeMembers === 0 ? 'crit' : 'warn')
    reasons.push(`LAG degraded (${h.lag.activeMembers}/${h.lag.members.length} active)`)
  }

  if (!adminDown && h.lacp && !isDown) {
    const badSync = h.lacp.syncState !== null && h.lacp.syncState !== 'IN_SYNC'
    const badFlow = h.lacp.collecting === false || h.lacp.distributing === false
    if (badSync || badFlow) {
      severity = maxSeverity(severity, 'warn')
      const state = h.lacp.syncState ?? 'NOT_COLLECTING'
      reasons.push(`LACP ${state}${h.lacp.bundle ? ` (${h.lacp.bundle})` : ''}`)
    }
  }

  if (!adminDown && h.bfd && !h.bfd.stale) {
    const bfdState = h.bfd.state?.toUpperCase()
    if (bfdState === 'DOWN') {
      severity = maxSeverity(severity, 'crit')
      const diag = h.bfd.localDiag && h.bfd.localDiag !== 'NO_DIAGNOSTIC' ? ` (${h.bfd.localDiag})` : ''
      reasons.push(`BFD DOWN${diag}`)
    } else if (isBfdRecentlyFlapped(h.bfd, nowMs)) {
      severity = maxSeverity(severity, 'warn')
      const count = h.bfd.failureTransitions ? ` (${h.bfd.failureTransitions}×)` : ''
      reasons.push(`BFD flapped${count}`)
    }
  }

  return { severity, reasons }
}

/** Roll up both ends of an internal circuit into a health summary (including MTU mismatch). */
export function summarizeCircuitHealth(ends: CircuitEndHealth[]): CircuitHealthSummary {
  let severity: LinkHealthSeverity = 'ok'
  const alerts: string[] = []
  const seen = new Set<string>()
  const pushAlert = (msg: string) => {
    if (seen.has(msg)) return
    seen.add(msg)
    alerts.push(msg)
  }

  for (const end of ends) {
    const res = portHealthAlerts(end, end.operState, end.adminState)
    severity = maxSeverity(severity, res.severity)
    for (const r of res.reasons) pushAlert(`${end.device}:${end.iface} ${r}`)
  }

  const mtus = [...new Set(ends.map((e) => e.mtu).filter((m): m is number => m !== null && m > 0))]
  const mtuMismatch = mtus.length > 1
  if (mtuMismatch) {
    severity = maxSeverity(severity, 'warn')
    pushAlert(`MTU mismatch (${mtus.sort((a, b) => a - b).join(' vs ')})`)
  }

  return { severity, alerts, mtuMismatch, ends }
}
