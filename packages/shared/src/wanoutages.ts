/**
 * Pure WAN outage timeline contracts, summary aggregation, filtering, and
 * alarm-to-outage matching helpers shared across server and web.
 * Zero DOM, React, Leaflet, or Node fs imports.
 */
import type { BgpCategory } from './bgp'
import type { MapAlarm } from './mapalarms'

export const WAN_OUTAGES_VERSION = 1 as const

export type WanOutageCategory = 'backbone' | 'transit' | 'ixp' | 'pni' | 'scrub'
export type WanOutageStatus = 'down' | 'admin_down' | 'recovered'
/** `not_observed`: closed without anyone having seen the link up again. */
export type WanOutageResolution = 'recovered' | 'admin_down' | 'not_observed'

export type WanOutageTarget =
  | { type: 'circuit'; cid: string; siteA: string; siteZ: string }
  | { type: 'igp'; deviceA: string; deviceB: string; siteA: string; siteZ: string }
  | { type: 'bgp'; stubId: string; site: string; category: BgpCategory }

export interface WanOutageRecord {
  id: string
  category: WanOutageCategory
  status: WanOutageStatus
  title: string
  subtitle: string
  sites: string[]
  devices: string[]
  interfaces: string[]
  cids: string[]
  provider: string | null
  asn: number | null
  capacityBps: number | null
  reasons: string[]
  startedAt: string
  lastSeenAt: string
  recoveredAt: string | null
  durationSec: number | null
  /** Ongoing outage whose link no longer appears in the telemetry, neither up nor down, since this time. */
  unobservedSince?: string | null
  resolution?: WanOutageResolution
  target: WanOutageTarget
}

export interface WanOutageSummaryCounts {
  activeTotal: number
  adminDownTotal: number
  recovered24h: number
  byCategory: Record<WanOutageCategory, number>
  adminDownByCategory: Record<WanOutageCategory, number>
}

export interface WanOutagesResponse {
  version: typeof WAN_OUTAGES_VERSION
  active: WanOutageRecord[]
  adminDown: WanOutageRecord[]
  history: WanOutageRecord[]
  summary: WanOutageSummaryCounts
  lastPolledAt: string | null
  updatedAt: string
}

const MS_24H = 86_400_000

const CATEGORY_LABELS: Record<WanOutageCategory, string> = {
  backbone: 'WAN',
  transit: 'TRANSIT',
  ixp: 'IX',
  pni: 'PNI',
  scrub: 'SCRUB',
}

function emptyCategoryCounts(): Record<WanOutageCategory, number> {
  return { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 }
}

/** Canonical deterministic ID for an inter-site IGP outage between two routers. */
export function canonicalIgpOutageId(deviceA: string, deviceB: string): string {
  return deviceA <= deviceB ? `igp:${deviceA}~${deviceB}` : `igp:${deviceB}~${deviceA}`
}

/** Short human-readable badge label for a WAN outage category. */
export function wanCategoryLabel(category: WanOutageCategory): string {
  return CATEGORY_LABELS[category]
}

/** Map a MapAlarm target to its WAN outage category, or null for non-WAN (device) alarms. */
export function wanAlarmCategory(alarm: Pick<MapAlarm, 'target'>): WanOutageCategory | null {
  if (alarm.target.type === 'link') return 'backbone'
  if (alarm.target.type === 'bgp') return alarm.target.category
  return null
}

/** Compute exact elapsed or recorded outage duration in seconds, or null if timestamps are invalid. */
export function outageDurationSeconds(
  record: Pick<WanOutageRecord, 'startedAt' | 'recoveredAt' | 'durationSec'>,
  nowMs = Date.now(),
): number | null {
  if (record.durationSec !== null && Number.isFinite(record.durationSec)) {
    return Math.max(0, Math.floor(record.durationSec))
  }
  const startMs = Date.parse(record.startedAt)
  if (!Number.isFinite(startMs)) return null
  const endMs = record.recoveredAt !== null ? Date.parse(record.recoveredAt) : nowMs
  if (!Number.isFinite(endMs)) return null
  return Math.max(0, Math.floor((endMs - startMs) / 1000))
}

/** Count episodes matching `id` whose `startedAt` falls within `[nowMs - windowMs, +inf)`. */
export function countOutageFlapsInWindow(
  id: string,
  records: readonly Pick<WanOutageRecord, 'id' | 'startedAt'>[],
  nowMs = Date.now(),
  windowMs = MS_24H,
): number {
  const cutoff = nowMs - windowMs
  let count = 0
  for (const r of records) {
    if (r.id !== id) continue
    const startMs = Date.parse(r.startedAt)
    if (Number.isFinite(startMs) && startMs >= cutoff) {
      count++
    }
  }
  return count
}

/** Summarize active, admin-down, and 24h recovery counts broken down by WAN outage category. */
export function summarizeWanOutages(
  active: readonly WanOutageRecord[],
  adminDown: readonly WanOutageRecord[],
  history: readonly WanOutageRecord[],
  nowMs = Date.now(),
): WanOutageSummaryCounts {
  const byCategory = emptyCategoryCounts()
  for (const r of active) {
    byCategory[r.category]++
  }

  const adminDownByCategory = emptyCategoryCounts()
  for (const r of adminDown) {
    adminDownByCategory[r.category]++
  }

  const cutoff = nowMs - MS_24H
  let recovered24h = 0
  for (const r of history) {
    if (r.resolution === 'not_observed') continue
    const ts = Date.parse(r.recoveredAt ?? r.startedAt)
    if (Number.isFinite(ts) && ts >= cutoff) {
      recovered24h++
    }
  }

  return {
    activeTotal: active.length,
    adminDownTotal: adminDown.length,
    recovered24h,
    byCategory,
    adminDownByCategory,
  }
}

function recordMatchesQuery(record: WanOutageRecord, q: string): boolean {
  if (record.title.toLowerCase().includes(q)) return true
  if (record.subtitle.toLowerCase().includes(q)) return true
  if (record.provider && record.provider.toLowerCase().includes(q)) return true
  if (record.asn !== null && (`as${record.asn}`).includes(q)) return true
  for (const c of record.cids) {
    if (c.toLowerCase().includes(q)) return true
  }
  for (const s of record.sites) {
    if (s.toLowerCase().includes(q)) return true
  }
  for (const d of record.devices) {
    if (d.toLowerCase().includes(q)) return true
  }
  for (const iface of record.interfaces) {
    if (iface.toLowerCase().includes(q)) return true
  }
  for (const reason of record.reasons) {
    if (reason.toLowerCase().includes(q)) return true
  }
  return false
}

/** Filter WAN outage records by category, free-text query, and/or time window cutoff. */
export function filterWanOutages(
  records: readonly WanOutageRecord[],
  opts: { category?: WanOutageCategory | 'all'; query?: string; sinceMs?: number | null },
): WanOutageRecord[] {
  const category = opts.category && opts.category !== 'all' ? opts.category : null
  const q = (opts.query ?? '').trim().toLowerCase()
  const sinceMs = opts.sinceMs != null && Number.isFinite(opts.sinceMs) ? opts.sinceMs : null

  return records.filter((r) => {
    if (category && r.category !== category) return false
    if (sinceMs !== null) {
      const ts = Date.parse(r.recoveredAt ?? r.startedAt)
      if (!Number.isFinite(ts) || ts < sinceMs) return false
    }
    if (q && !recordMatchesQuery(r, q)) return false
    return true
  })
}

function pickEarliest(candidates: readonly WanOutageRecord[]): WanOutageRecord | null {
  if (candidates.length === 0) return null
  let best = candidates[0]!
  let bestMs = Date.parse(best.startedAt)
  if (!Number.isFinite(bestMs)) bestMs = Infinity
  for (let i = 1; i < candidates.length; i++) {
    const cur = candidates[i]!
    let curMs = Date.parse(cur.startedAt)
    if (!Number.isFinite(curMs)) curMs = Infinity
    if (curMs < bestMs || (curMs === bestMs && cur.id < best.id)) {
      best = cur
      bestMs = curMs
    }
  }
  return best
}

/**
 * Match a MapAlarm against active server-tracked WAN outages.
 * - BGP alarms match exact `bgp:<stubId>` records.
 * - Link alarms match any active circuit outage matching `target.cids` or IGP outage matching
 *   `target.edgeNodes`, picking the earliest `startedAt` when multiple match.
 * - Device or unmatched alarms return null.
 */
export function matchAlarmToWanOutage(
  alarm: Pick<MapAlarm, 'id' | 'target'>,
  active: readonly WanOutageRecord[],
): WanOutageRecord | null {
  if (active.length === 0) return null

  if (alarm.target.type === 'device') return null

  if (alarm.target.type === 'bgp') {
    const expectedId = `bgp:${alarm.target.stubId}`
    for (const r of active) {
      if (r.id === expectedId || (r.target.type === 'bgp' && r.target.stubId === alarm.target.stubId)) {
        return r
      }
    }
    return null
  }

  const cidSet = alarm.target.cids?.length ? new Set(alarm.target.cids) : null
  const igpId = alarm.target.edgeNodes
    ? canonicalIgpOutageId(alarm.target.edgeNodes[0], alarm.target.edgeNodes[1])
    : null

  if (!cidSet && !igpId) return null

  const matches: WanOutageRecord[] = []
  for (const r of active) {
    if (
      cidSet &&
      ((r.target.type === 'circuit' && cidSet.has(r.target.cid)) || r.cids.some((c) => cidSet.has(c)))
    ) {
      matches.push(r)
      continue
    }
    if (
      igpId &&
      (r.id === igpId ||
        (r.target.type === 'igp' && canonicalIgpOutageId(r.target.deviceA, r.target.deviceB) === igpId))
    ) {
      matches.push(r)
    }
  }

  return pickEarliest(matches)
}
