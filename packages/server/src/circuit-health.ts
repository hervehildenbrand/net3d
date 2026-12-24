import {
  avgPacketBytes,
  liveIface,
  lookupOptic,
  summarizeCircuitHealth,
  type BfdPortSummary,
  type CircuitEnd,
  type CircuitEndHealth,
  type CircuitHealthSummary,
  type LinkOpticSummary,
  type PortHealthSnapshot,
} from '@net3d/shared'
import type { BgpIfaceSnapshot } from './bgp'
import { mergeBfdSummary } from './netstatex'

const EXTENDED_PORT_HEALTH_FIELDS = [
  'rxFcsErrors',
  'rxFcsErrorsRate',
  'rxPausePps',
  'txPausePps',
  'rxUnicastPps',
  'txUnicastPps',
  'rxMulticastPps',
  'txMulticastPps',
  'rxBroadcastPps',
  'txBroadcastPps',
] as const

/** Build a PortHealthSnapshot from a collector interface snapshot + optional optic & BFD summaries; null if no health fields exist. */
export function buildPortHealth(
  snap: BgpIfaceSnapshot | undefined,
  optic: LinkOpticSummary | null | undefined,
  bfd?: BfdPortSummary | null,
): PortHealthSnapshot | null {
  if (!snap && !optic && !bfd) return null
  const rxPps = snap?.rxPps ?? null
  const txPps = snap?.txPps ?? null
  const rxErrors = snap?.rxErrors ?? null
  const txErrors = snap?.txErrors ?? null
  const rxDiscards = snap?.rxDiscards ?? null
  const txDiscards = snap?.txDiscards ?? null
  const rxErrorsRate = snap?.rxErrorsRate ?? null
  const txErrorsRate = snap?.txErrorsRate ?? null
  const rxDiscardsRate = snap?.rxDiscardsRate ?? null
  const txDiscardsRate = snap?.txDiscardsRate ?? null
  const carrierTransitions = snap?.carrierTransitions ?? null
  const mtu = snap?.mtu ?? null
  const resolvedOptic = optic ?? null
  const aggregateId = snap?.aggregateId ?? null
  const lag = snap?.lag ?? null
  const lacp = snap?.lacp ?? null
  const resolvedBfd = bfd ?? null
  const hasExtended = EXTENDED_PORT_HEALTH_FIELDS.some((k) => (snap?.[k] ?? null) !== null)

  const hasAny =
    rxPps !== null ||
    txPps !== null ||
    rxErrors !== null ||
    txErrors !== null ||
    rxDiscards !== null ||
    txDiscards !== null ||
    rxErrorsRate !== null ||
    txErrorsRate !== null ||
    rxDiscardsRate !== null ||
    txDiscardsRate !== null ||
    carrierTransitions !== null ||
    mtu !== null ||
    resolvedOptic !== null ||
    aggregateId !== null ||
    lag !== null ||
    lacp !== null ||
    resolvedBfd !== null ||
    hasExtended

  if (!hasAny) return null

  const out: PortHealthSnapshot = {
    rxPps,
    txPps,
    avgRxPktBytes: avgPacketBytes(snap?.rxBps, rxPps),
    avgTxPktBytes: avgPacketBytes(snap?.txBps, txPps),
    rxErrors,
    txErrors,
    rxDiscards,
    txDiscards,
    rxErrorsRate,
    txErrorsRate,
    rxDiscardsRate,
    txDiscardsRate,
    carrierTransitions,
    mtu,
    optic: resolvedOptic,
    ...(aggregateId !== null ? { aggregateId } : {}),
    ...(lag !== null ? { lag } : {}),
    ...(lacp !== null ? { lacp } : {}),
    ...(resolvedBfd !== null ? { bfd: resolvedBfd } : {}),
  }
  if (snap) {
    for (const key of EXTENDED_PORT_HEALTH_FIELDS) {
      const val = snap[key]
      if (val !== undefined) out[key] = val
    }
  }
  return out
}

const EMPTY_PORT_HEALTH: PortHealthSnapshot = {
  rxPps: null,
  txPps: null,
  avgRxPktBytes: null,
  avgTxPktBytes: null,
  rxErrors: null,
  txErrors: null,
  rxDiscards: null,
  txDiscards: null,
  rxErrorsRate: null,
  txErrorsRate: null,
  rxDiscardsRate: null,
  txDiscardsRate: null,
  carrierTransitions: null,
  mtu: null,
  optic: null,
}

/**
 * Match BFD sessions onto a circuit port:
 * 1) Exact (case-insensitive) match first.
 * 2) When the port name carries no `.unit` suffix, match EOS `/1` lane names and
 *    merge all `.unit` subinterface peers on that physical port (worst state wins).
 * 3) When the port name explicitly specifies a `.unit` suffix, never cross-match another unit.
 */
function lookupBfd(
  byIface: Record<string, BfdPortSummary> | undefined,
  name: string,
): BfdPortSummary | null {
  if (!byIface) return null
  if (byIface[name]) return byIface[name]
  const want = name.toLowerCase()
  for (const [k, v] of Object.entries(byIface)) {
    if (k.toLowerCase() === want) return v
  }
  if (/\.\d+$/.test(want)) return null
  let merged: BfdPortSummary | undefined
  for (const [k, v] of Object.entries(byIface)) {
    const lk = k.toLowerCase()
    if (lk.replace(/\/1$/, '') === want || lk.replace(/\.\d+$/, '') === want) {
      merged = mergeBfdSummary(merged, v)
    }
  }
  return merged ?? null
}

/** Join interface health snapshots, optics, and BFD sessions onto documented circuit endpoints per circuit cid. */
export function buildCircuitHealthMap(
  snapshotsByDevice: Record<string, Record<string, BgpIfaceSnapshot>>,
  opticsByDevice: Record<string, Record<string, LinkOpticSummary>>,
  ends: readonly CircuitEnd[],
  bfdByDevice?: Record<string, Record<string, BfdPortSummary>>,
): Map<string, CircuitHealthSummary> {
  const byCid = new Map<string, CircuitEnd[]>()
  for (const e of ends) {
    const list = byCid.get(e.cid)
    if (list) list.push(e)
    else byCid.set(e.cid, [e])
  }

  const result = new Map<string, CircuitHealthSummary>()
  for (const [cid, cidEnds] of byCid) {
    const endHealths: CircuitEndHealth[] = []
    for (const end of cidEnds) {
      const snap = liveIface(snapshotsByDevice[end.deviceName], end.name) as BgpIfaceSnapshot | undefined
      const optic = lookupOptic(opticsByDevice[end.deviceName], end.name)?.summary ?? null
      const bfd = lookupBfd(bfdByDevice?.[end.deviceName], end.name)
      const health =
        buildPortHealth(snap, optic, bfd) ??
        (snap && (snap.operState != null || snap.adminState != null) ? EMPTY_PORT_HEALTH : null)
      if (!health) continue
      endHealths.push({
        ...health,
        site: end.site,
        device: end.deviceName,
        iface: end.name,
        operState: snap?.operState ?? null,
        adminState: snap?.adminState ?? null,
        capacityBps: snap?.capacityBps ?? null,
        rxBps: snap?.rxBps ?? null,
        txBps: snap?.txBps ?? null,
        stale: snap?.stale ?? false,
      })
    }
    if (endHealths.length > 0) {
      result.set(cid, summarizeCircuitHealth(endHealths))
    }
  }
  return result
}
