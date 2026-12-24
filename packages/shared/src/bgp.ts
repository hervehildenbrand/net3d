/**
 * Backend-agnostic BGP Transit, IXP Peering, PNI, and DDoS Scrubbing types
 * and pure formatting helpers shared between server and web map.
 */

import type { PortHealthSnapshot } from './linkhealth'

export type BgpCategory = 'transit' | 'ixp' | 'pni' | 'scrub'

export interface BgpAfiCount {
  /** Inbound received prefixes (from live peer-group counter). */
  received: number | null
  /** Inbound installed / active prefixes when reported. */
  installed: number | null
  /** Outbound advertised prefixes. */
  sent: number | null
}

export interface BgpPeerSession {
  router: string
  peerGroup: string
  asn: number
  name: string
  afi: 'ipv4' | 'ipv6'
  state: string
  established: boolean
  lastEstablished: string | null
  flaps: number | null
  /** Per-peer inbound (null when Junos VRF reports 0 on a populated peer-group). */
  received: number | null
  sent: number | null
  notificationsReceived?: number | null
  notificationsSent?: number | null
  lastNotificationErrorCodeReceived?: string | null
  lastNotificationErrorSubcodeReceived?: string | null
  lastNotificationTimeReceived?: string | null
  lastNotificationErrorCodeSent?: string | null
  lastNotificationErrorSubcodeSent?: string | null
  lastNotificationTimeSent?: string | null
  queueInput?: number | null
  queueOutput?: number | null
  negotiatedHoldTime?: number | null
}

export interface BgpExchangeSummary {
  name: string
  router: string
  ipv4: BgpAfiCount | null
  ipv6: BgpAfiCount | null
  sessionsUp: number
  sessionsTotal: number
}

export interface BgpLiveRate {
  rxBps: number | null
  txBps: number | null
  capacityBps: number | null
  stale: boolean
}

export interface BgpLinkInfo {
  router: string
  interface: string
  description: string | null
  operState: string | null
  adminState: string | null
  capacityBps: number | null
  rxBps: number | null
  txBps: number | null
  stale: boolean
  /** Pure-gNMI port health (optics DOM, PPS, errors/discards, flaps, MTU). */
  health?: PortHealthSnapshot | null
}

export interface BgpExternalStub {
  /** Stable key, e.g. "ams:transit:1299", "fra2:ixp:DE-CIX", "tls:scrub:64400". */
  id: string
  site: string
  category: BgpCategory
  /** Display label on the map pill, e.g. "Arelion · AS1299", "DE-CIX". */
  label: string
  /** Primary ASN for Transit/PNI/Scrub (drives cross-PoP highlight); null for multi-ASN IXPs. */
  asn: number | null
  /** All distinct peer ASNs behind this stub. */
  asns: number[]
  routers: string[]
  /** Matched physical port(s), formatted as "<router>:<iface>". */
  interfaces: string[]
  ipv4: BgpAfiCount | null
  ipv6: BgpAfiCount | null
  sessionsUp: number
  sessionsTotal: number
  stale: boolean
  /** True only for scrub stubs when live traffic >= threshold or prefixes > 0. */
  scrubActive: boolean
  /** Live interface traffic joined from the collector when matched; null otherwise. */
  live: BgpLiveRate | null
  /** Matched physical link(s) with per-port speed, oper/admin state, description, and live rates. */
  links: BgpLinkInfo[]
  /** Sub-exchanges (e.g. DE-CIX-FRA/MUN) for IXP stubs. */
  exchanges: BgpExchangeSummary[]
  /** Individual BGP sessions (neighbor IPs stripped server-side). */
  sessions: BgpPeerSession[]
}

export interface BgpMapResponse {
  stubs: BgpExternalStub[]
  scrubActiveCount: number
  updatedAt: string
}

export interface BgpStubSessionsResponse {
  stubId: string
  sessions: BgpPeerSession[]
  source: 'napalm' | 'gnmi'
  updatedAt: string
}

export interface FormattedBgpTimestamp {
  relative: string
  dateTime: string
  fullUtc: string
}

/** Compact prefix count formatter: 0, 120, 1.4k, 14.2k, 410k, 1.3M. */
export function formatPrefixCount(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return '—'
  if (n < 1_000) return String(Math.round(n))
  if (n < 99_950) return `${(n / 1_000).toFixed(1)}k`
  if (n < 999_500) return `${Math.round(n / 1_000)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

/** True for RFC 6996 private, documentation, and reserved ASNs. */
export function isPrivateAsn(asn: number): boolean {
  if (asn === 0 || asn === 23456) return true
  if (asn >= 64496 && asn <= 65551) return true
  if (asn >= 4_200_000_000 && asn <= 4_294_967_295) return true
  return false
}

const KNOWN_SHORT_NAMES: Record<number, string> = {
  174: 'Cogent',
  1299: 'Arelion',
  2914: 'NTT',
  3356: 'Lumen',
  6453: 'Tata',
  8218: 'Zayo',
  12956: 'Telxius',
  13335: 'Cloudflare',
}

/** Extract a concise, human-friendly peer label from a router BGP description. */
export function parseBgpPeerName(description: string | null | undefined, asn: number | null): string {
  if (asn !== null && KNOWN_SHORT_NAMES[asn]) return KNOWN_SHORT_NAMES[asn]!
  const raw = (description ?? '').trim()
  if (raw) {
    // Strip leading "TRANSIT: AS1234 - " or "PEERING: AS1234 - "
    const stripped = raw.replace(/^(?:TRANSIT|PEERING|PNI|CUSTOMER)\s*:\s*(?:AS\d+\s*[-–:]\s*)?/i, '').trim()
    if (stripped) return stripped
  }
  return asn !== null ? `AS${asn}` : 'Unknown'
}

function combineCount(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a == null && b == null) return null
  return (a ?? 0) + (b ?? 0)
}

/** Combined inbound/outbound prefix string for a compact map pill: "↓241k ↑120". */
export function formatStubPrefixSummary(stub: Pick<BgpExternalStub, 'ipv4' | 'ipv6'>): string {
  const rx = combineCount(stub.ipv4?.received, stub.ipv6?.received)
  const tx = combineCount(stub.ipv4?.sent, stub.ipv6?.sent)
  return `↓${formatPrefixCount(rx)} ↑${formatPrefixCount(tx)}`
}

/** Short link speed badge for map pills: 100G, 40G, 10G, 1G, 100M. */
export function formatCapacityShort(bps: number | null | undefined): string | null {
  if (bps == null || !Number.isFinite(bps) || bps <= 0) return null
  if (bps >= 1e9) {
    const g = bps / 1e9
    return Number.isInteger(g) ? `${g}G` : `${g.toFixed(1)}G`
  }
  if (bps >= 1e6) {
    const m = bps / 1e6
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`
  }
  return `${Math.round(bps / 1e3)}k`
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n))

/** Format a UTC ISO timestamp (e.g. BGP last-established) into compact date/time + relative age. */
export function formatBgpTimestamp(
  iso: string | null | undefined,
  nowMs: number = Date.now(),
): FormattedBgpTimestamp | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  const d = new Date(ms)
  const nowYear = new Date(nowMs).getUTCFullYear()
  const y = d.getUTCFullYear()
  const mo = MONTHS_SHORT[d.getUTCMonth()]!
  const dd = pad2(d.getUTCDate())
  const hh = pad2(d.getUTCHours())
  const mm = pad2(d.getUTCMinutes())
  const ss = pad2(d.getUTCSeconds())

  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000))
  let relative: string
  if (diffSec < 60) relative = 'just now'
  else if (diffSec < 3600) relative = `${Math.floor(diffSec / 60)}m ago`
  else if (diffSec < 48 * 3600) relative = `${Math.floor(diffSec / 3600)}h ago`
  else relative = `${Math.floor(diffSec / 86400)}d ago`

  const dateTime = y === nowYear ? `${dd} ${mo} ${hh}:${mm}` : `${dd} ${mo} ${y} ${hh}:${mm}`
  const fullUtc = `${y}-${pad2(d.getUTCMonth() + 1)}-${dd} ${hh}:${mm}:${ss} UTC`
  return { relative, dateTime, fullUtc }
}
