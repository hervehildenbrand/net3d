/**
 * Pure TypeScript domain types and interval/rollup helpers for IS-IS backbone link reliability.
 */

export type ReliabilityState = 'up' | 'down' | 'maint' | 'unknown'

export const RELIABILITY_WINDOWS = ['24h', '7d', '30d'] as const
export type ReliabilityWindow = (typeof RELIABILITY_WINDOWS)[number]

export type ReliabilityGrade =
  | 'four-nines'
  | 'three-nines'
  | 'degraded'
  | 'poor'
  | 'critical'
  | 'nodata'

export interface ReliabilityWindowSpec {
  window: ReliabilityWindow
  durationSec: number
  bucketCount: number
  bucketSec: number
  label: string
}

export const RELIABILITY_WINDOW_SPECS: Record<ReliabilityWindow, ReliabilityWindowSpec> = {
  '24h': { window: '24h', durationSec: 86_400, bucketCount: 24, bucketSec: 3_600, label: '24h' },
  '7d': { window: '7d', durationSec: 604_800, bucketCount: 28, bucketSec: 21_600, label: '7d' },
  '30d': { window: '30d', durationSec: 2_592_000, bucketCount: 30, bucketSec: 86_400, label: '30d' },
}

export const FLAPPING_THRESHOLD = 3
export const RELIABILITY_SLA_TARGET_PCT = 99.99

const DEGRADED_MAX_DOWN_SEC = 300
const DEGRADED_MIN_AVAILABILITY_PCT = 99.5

export type ReliabilitySegment = readonly [startMs: number, endMs: number, state: ReliabilityState]

export type ReliabilityBucketStatus = 'up' | 'degraded' | 'down' | 'maint' | 'unknown'

export interface ReliabilityBucket {
  startSec: number
  endSec: number
  status: ReliabilityBucketStatus
  availabilityPct: number | null
  upSec: number
  downSec: number
  maintSec: number
  unknownSec: number
  flaps: number
}

export interface OutageInterval {
  startSec: number
  endSec: number
  kind: 'down' | 'maint'
}

export interface ReliabilityEndRef {
  device: string
  port: string
  site: string
}

export interface ReliabilityWindowMetrics {
  availabilityPct: number | null
  grade: ReliabilityGrade
  observedSec: number
  upSec: number
  downSec: number
  maintSec: number
  unknownSec: number
  flaps: number
  mttrSec: number | null
}

export interface BackboneLinkReliability {
  id: string
  cid: string | null
  edgeId: string
  siteA: string
  siteZ: string
  provider: string | null
  capacityBps: number | null
  ends: ReliabilityEndRef[]
  currentState: ReliabilityState
  availabilityPct: number | null
  grade: ReliabilityGrade
  observedSec: number
  upSec: number
  downSec: number
  maintSec: number
  unknownSec: number
  flaps: number
  mttrSec: number | null
  upSince: string | null
  lastTransitionAt: string | null
  recentBuckets?: ReliabilityBucket[]
}

export interface LinkReliabilityRollup {
  memberCount: number
  availabilityPct: number | null
  grade: ReliabilityGrade
  currentState: ReliabilityState
  flaps: number
  downSec: number
  maintSec: number
  observedSec: number
  worstBucketStatus: ReliabilityBucketStatus
  recentBuckets: ReliabilityBucket[]
  worstLink: BackboneLinkReliability | null
}

export interface CarrierReliabilityRollup {
  provider: string
  linkCount: number
  availabilityPct: number | null
  grade: ReliabilityGrade
  meetingFourNines: number
  totalFlaps: number
  totalDownSec: number
}

export interface FleetReliabilitySummary {
  linkCount: number
  observedLinkCount: number
  availabilityPct: number | null
  grade: ReliabilityGrade
  meetingFourNines: number
  flappingLinks: number
  downLinks: number
  maintLinks: number
  totalFlaps: number
  worstLinkId: string | null
}

export interface LinkReliabilityResponse {
  window: ReliabilityWindow
  generatedAt: string
  retentionDays: number
  fleet: FleetReliabilitySummary
  carriers: CarrierReliabilityRollup[]
  links: BackboneLinkReliability[]
}

export interface LinkReliabilityDetailItem {
  id: string
  buckets: ReliabilityBucket[]
  outages: OutageInterval[]
}

export interface LinkReliabilityDetailResponse {
  window: ReliabilityWindow
  generatedAt: string
  items: LinkReliabilityDetailItem[]
}

export function isReliabilityWindow(value: unknown): value is ReliabilityWindow {
  return typeof value === 'string' && Object.hasOwn(RELIABILITY_WINDOW_SPECS, value)
}

export function classifyReliabilityGrade(
  availabilityPct: number | null | undefined,
): ReliabilityGrade {
  if (availabilityPct == null || !Number.isFinite(availabilityPct)) return 'nodata'
  if (availabilityPct >= 99.99) return 'four-nines'
  if (availabilityPct >= 99.9) return 'three-nines'
  if (availabilityPct >= 99.5) return 'degraded'
  if (availabilityPct >= 99.0) return 'poor'
  return 'critical'
}

/**
 * Format an availability percentage with 2 decimal places, floor-clamped so any
 * value strictly below 100 never rounds up to '100%'. Returns '—' for null/invalid.
 */
export function formatReliabilityPct(availabilityPct: number | null | undefined): string {
  if (availabilityPct == null || !Number.isFinite(availabilityPct)) return '—'
  if (availabilityPct >= 100) return '100%'
  const clamped = Math.max(0, availabilityPct)
  const floored = Math.min(99.99, Math.floor(clamped * 100 + 1e-9) / 100)
  return `${floored.toFixed(2)}%`
}

interface NormalizedRun {
  startMs: number
  endMs: number
  state: ReliabilityState
}

function normalizeSegments(
  segments: readonly ReliabilitySegment[],
  windowStartMs: number,
  windowEndMs: number,
): NormalizedRun[] {
  if (
    !Number.isFinite(windowStartMs) ||
    !Number.isFinite(windowEndMs) ||
    windowEndMs <= windowStartMs
  ) {
    return []
  }

  const clipped: NormalizedRun[] = []
  for (const [rawStart, rawEnd, state] of segments) {
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawEnd <= rawStart) continue
    const startMs = Math.max(rawStart, windowStartMs)
    const endMs = Math.min(rawEnd, windowEndMs)
    if (endMs <= startMs) continue
    clipped.push({ startMs, endMs, state })
  }

  clipped.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)

  const runs: NormalizedRun[] = []
  const pushRun = (startMs: number, endMs: number, state: ReliabilityState) => {
    if (endMs <= startMs) return
    const prev = runs[runs.length - 1]
    if (prev && prev.state === state && prev.endMs === startMs) {
      prev.endMs = endMs
    } else {
      runs.push({ startMs, endMs, state })
    }
  }

  let cursor = windowStartMs
  for (const seg of clipped) {
    if (seg.startMs > cursor) {
      pushRun(cursor, seg.startMs, 'unknown')
      cursor = seg.startMs
    }
    const segStart = Math.max(seg.startMs, cursor)
    if (seg.endMs > segStart) {
      pushRun(segStart, seg.endMs, seg.state)
      cursor = seg.endMs
    }
  }
  if (cursor < windowEndMs) {
    pushRun(cursor, windowEndMs, 'unknown')
  }

  return runs
}

export function computeWindowMetrics(
  segments: readonly ReliabilitySegment[],
  windowStartMs: number,
  windowEndMs: number,
): ReliabilityWindowMetrics {
  const runs = normalizeSegments(segments, windowStartMs, windowEndMs)

  let upMs = 0
  let downMs = 0
  let maintMs = 0
  let unknownMs = 0
  let flaps = 0
  let downEpisodes = 0
  let prevState: ReliabilityState | null = null

  for (const run of runs) {
    const durMs = run.endMs - run.startMs
    if (durMs <= 0) continue

    switch (run.state) {
      case 'up':
        upMs += durMs
        break
      case 'down':
        downMs += durMs
        downEpisodes += 1
        if (prevState === 'up') {
          flaps += 1
        }
        break
      case 'maint':
        maintMs += durMs
        break
      case 'unknown':
        unknownMs += durMs
        break
    }

    prevState = run.state
  }

  const upSec = upMs / 1000
  const downSec = downMs / 1000
  const maintSec = maintMs / 1000
  const unknownSec = unknownMs / 1000
  const observedSec = upSec + downSec
  const availabilityPct = observedSec > 0 ? (upSec / observedSec) * 100 : null
  const mttrSec = downEpisodes > 0 ? downSec / downEpisodes : null

  return {
    availabilityPct,
    grade: classifyReliabilityGrade(availabilityPct),
    observedSec,
    upSec,
    downSec,
    maintSec,
    unknownSec,
    flaps,
    mttrSec,
  }
}

function classifyBucketStatus(
  upSec: number,
  downSec: number,
  maintSec: number,
  availabilityPct: number | null,
): ReliabilityBucketStatus {
  const observedSec = upSec + downSec
  if (observedSec === 0) {
    return maintSec > 0 ? 'maint' : 'unknown'
  }
  if (downSec === 0) {
    return 'up'
  }
  if (
    downSec < DEGRADED_MAX_DOWN_SEC &&
    availabilityPct != null &&
    availabilityPct >= DEGRADED_MIN_AVAILABILITY_PCT
  ) {
    return 'degraded'
  }
  return 'down'
}

export function buildReliabilityBuckets(
  segments: readonly ReliabilitySegment[],
  window: ReliabilityWindow,
  windowEndMs: number,
): ReliabilityBucket[] {
  const spec = RELIABILITY_WINDOW_SPECS[window]
  const bucketMs = spec.bucketSec * 1000
  const windowStartMs = windowEndMs - spec.durationSec * 1000
  const runs = normalizeSegments(segments, windowStartMs, windowEndMs)

  const accs = Array.from({ length: spec.bucketCount }, () => ({
    upMs: 0,
    downMs: 0,
    maintMs: 0,
    unknownMs: 0,
    flaps: 0,
  }))

  let prevState: ReliabilityState | null = null
  for (const run of runs) {
    const durMs = run.endMs - run.startMs
    if (durMs <= 0) continue

    if (run.state === 'down' && prevState === 'up') {
      const flapIdx = Math.min(
        spec.bucketCount - 1,
        Math.max(0, Math.floor((run.startMs - windowStartMs) / bucketMs)),
      )
      const flapAcc = accs[flapIdx]
      if (flapAcc) flapAcc.flaps += 1
    }

    const firstIdx = Math.max(0, Math.floor((run.startMs - windowStartMs) / bucketMs))
    const lastIdx = Math.min(
      spec.bucketCount - 1,
      Math.floor((run.endMs - 1 - windowStartMs) / bucketMs),
    )

    for (let idx = firstIdx; idx <= lastIdx; idx++) {
      const acc = accs[idx]
      if (!acc) continue
      const bStart = windowStartMs + idx * bucketMs
      const bEnd = bStart + bucketMs
      const overlap = Math.min(run.endMs, bEnd) - Math.max(run.startMs, bStart)
      if (overlap <= 0) continue
      switch (run.state) {
        case 'up':
          acc.upMs += overlap
          break
        case 'down':
          acc.downMs += overlap
          break
        case 'maint':
          acc.maintMs += overlap
          break
        case 'unknown':
          acc.unknownMs += overlap
          break
      }
    }

    prevState = run.state
  }

  return accs.map((acc, idx) => {
    const startSec = (windowStartMs + idx * bucketMs) / 1000
    const endSec = (windowStartMs + (idx + 1) * bucketMs) / 1000
    const upSec = acc.upMs / 1000
    const downSec = acc.downMs / 1000
    const maintSec = acc.maintMs / 1000
    const unknownSec = acc.unknownMs / 1000
    const observedSec = upSec + downSec
    const availabilityPct = observedSec > 0 ? (upSec / observedSec) * 100 : null

    return {
      startSec,
      endSec,
      status: classifyBucketStatus(upSec, downSec, maintSec, availabilityPct),
      availabilityPct,
      upSec,
      downSec,
      maintSec,
      unknownSec,
      flaps: acc.flaps,
    }
  })
}

export function extractOutageIntervals(
  segments: readonly ReliabilitySegment[],
  startMs: number,
  endMs: number,
): OutageInterval[] {
  const runs = normalizeSegments(segments, startMs, endMs)
  const outages: OutageInterval[] = []
  for (const run of runs) {
    if (run.state === 'down' || run.state === 'maint') {
      outages.push({
        startSec: run.startMs / 1000,
        endSec: run.endMs / 1000,
        kind: run.state,
      })
    }
  }
  return outages
}

const STATE_SEVERITY: Record<ReliabilityState, number> = {
  unknown: 0,
  maint: 1,
  up: 2,
  down: 3,
}

const BUCKET_STATUS_SEVERITY: Record<ReliabilityBucketStatus, number> = {
  unknown: 0,
  maint: 1,
  up: 2,
  degraded: 3,
  down: 4,
}

function compareWorstLink(a: BackboneLinkReliability, b: BackboneLinkReliability): number {
  const aPct = a.availabilityPct!
  const bPct = b.availabilityPct!
  if (aPct !== bPct) return aPct - bPct
  if (a.flaps !== b.flaps) return b.flaps - a.flaps
  return a.id.localeCompare(b.id)
}

function pickWorstObservedLink(
  links: readonly BackboneLinkReliability[],
): BackboneLinkReliability | null {
  let worst: BackboneLinkReliability | null = null
  for (const link of links) {
    if (link.availabilityPct == null || !Number.isFinite(link.availabilityPct)) continue
    if (!worst || compareWorstLink(link, worst) < 0) {
      worst = link
    }
  }
  return worst
}

function computeWeightedAvailability(links: readonly BackboneLinkReliability[]): number | null {
  let weightedSum = 0
  let totalWeight = 0
  let unweightedSum = 0
  let observedCount = 0

  for (const link of links) {
    if (link.availabilityPct == null || !Number.isFinite(link.availabilityPct)) continue
    observedCount += 1
    unweightedSum += link.availabilityPct
    if (link.observedSec > 0) {
      weightedSum += link.availabilityPct * link.observedSec
      totalWeight += link.observedSec
    }
  }

  if (totalWeight > 0) return weightedSum / totalWeight
  if (observedCount > 0) return unweightedSum / observedCount
  return null
}

/**
 * Merge aligned reliability bucket arrays across parallel member links using
 * worst-status severity, minimum availability percentage, and summed durations/flaps.
 */
export function mergeReliabilityBuckets(
  bucketLists: ReadonlyArray<readonly ReliabilityBucket[]>,
): ReliabilityBucket[] {
  let maxLen = 0
  for (const list of bucketLists) {
    if (list.length > maxLen) maxLen = list.length
  }
  if (maxLen === 0) return []

  const merged: ReliabilityBucket[] = []
  for (let i = 0; i < maxLen; i++) {
    let startSec = 0
    let endSec = 0
    let hasBounds = false
    let status: ReliabilityBucketStatus = 'unknown'
    let minAvail: number | null = null
    let upSec = 0
    let downSec = 0
    let maintSec = 0
    let unknownSec = 0
    let flaps = 0

    for (const list of bucketLists) {
      const bucket = list[i]
      if (!bucket) continue
      if (!hasBounds) {
        startSec = bucket.startSec
        endSec = bucket.endSec
        hasBounds = true
      }
      if (BUCKET_STATUS_SEVERITY[bucket.status] > BUCKET_STATUS_SEVERITY[status]) {
        status = bucket.status
      }
      if (bucket.availabilityPct != null && Number.isFinite(bucket.availabilityPct)) {
        minAvail = minAvail == null ? bucket.availabilityPct : Math.min(minAvail, bucket.availabilityPct)
      }
      upSec += bucket.upSec
      downSec += bucket.downSec
      maintSec += bucket.maintSec
      unknownSec += bucket.unknownSec
      flaps += bucket.flaps
    }

    if (hasBounds) {
      merged.push({
        startSec,
        endSec,
        status,
        availabilityPct: minAvail,
        upSec,
        downSec,
        maintSec,
        unknownSec,
        flaps,
      })
    }
  }

  return merged
}

export function rollupLinkReliability(
  links: readonly BackboneLinkReliability[],
): LinkReliabilityRollup {
  if (links.length === 0) {
    return {
      memberCount: 0,
      availabilityPct: null,
      grade: 'nodata',
      currentState: 'unknown',
      flaps: 0,
      downSec: 0,
      maintSec: 0,
      observedSec: 0,
      worstBucketStatus: 'unknown',
      recentBuckets: [],
      worstLink: null,
    }
  }

  const worstLink = pickWorstObservedLink(links)
  const availabilityPct = worstLink ? worstLink.availabilityPct : null
  const grade = classifyReliabilityGrade(availabilityPct)

  let currentState: ReliabilityState = 'unknown'
  let flaps = 0
  let downSec = 0
  let maintSec = 0
  let observedSec = 0

  for (const link of links) {
    if (STATE_SEVERITY[link.currentState] > STATE_SEVERITY[currentState]) {
      currentState = link.currentState
    }
    flaps += link.flaps
    downSec += link.downSec
    maintSec += link.maintSec
    observedSec += link.observedSec
  }

  const recentBuckets = mergeReliabilityBuckets(links.map((link) => link.recentBuckets ?? []))
  let worstBucketStatus: ReliabilityBucketStatus = 'unknown'
  for (const bucket of recentBuckets) {
    if (BUCKET_STATUS_SEVERITY[bucket.status] > BUCKET_STATUS_SEVERITY[worstBucketStatus]) {
      worstBucketStatus = bucket.status
    }
  }

  return {
    memberCount: links.length,
    availabilityPct,
    grade,
    currentState,
    flaps,
    downSec,
    maintSec,
    observedSec,
    worstBucketStatus,
    recentBuckets,
    worstLink,
  }
}

export function rollupCarrierReliability(
  links: readonly BackboneLinkReliability[],
): CarrierReliabilityRollup[] {
  const byProvider = new Map<string, BackboneLinkReliability[]>()

  for (const link of links) {
    const key = link.provider && link.provider.trim().length > 0 ? link.provider.trim() : 'Unknown'
    const list = byProvider.get(key)
    if (list) {
      list.push(link)
    } else {
      byProvider.set(key, [link])
    }
  }

  const rollups: CarrierReliabilityRollup[] = []
  for (const [provider, group] of byProvider) {
    const availabilityPct = computeWeightedAvailability(group)
    let meetingFourNines = 0
    let totalFlaps = 0
    let totalDownSec = 0

    for (const link of group) {
      if (link.grade === 'four-nines') meetingFourNines += 1
      totalFlaps += link.flaps
      totalDownSec += link.downSec
    }

    rollups.push({
      provider,
      linkCount: group.length,
      availabilityPct,
      grade: classifyReliabilityGrade(availabilityPct),
      meetingFourNines,
      totalFlaps,
      totalDownSec,
    })
  }

  rollups.sort((a, b) => {
    const aHas = a.availabilityPct != null
    const bHas = b.availabilityPct != null
    if (aHas && !bHas) return -1
    if (!aHas && bHas) return 1
    if (aHas && bHas && a.availabilityPct! !== b.availabilityPct!) {
      return a.availabilityPct! - b.availabilityPct!
    }
    if (a.totalFlaps !== b.totalFlaps) return b.totalFlaps - a.totalFlaps
    return a.provider.localeCompare(b.provider)
  })

  return rollups
}

export function summarizeFleetReliability(
  links: readonly BackboneLinkReliability[],
): FleetReliabilitySummary {
  let observedLinkCount = 0
  let meetingFourNines = 0
  let flappingLinks = 0
  let downLinks = 0
  let maintLinks = 0
  let totalFlaps = 0

  for (const link of links) {
    if (link.availabilityPct != null && Number.isFinite(link.availabilityPct)) {
      observedLinkCount += 1
    }
    if (link.grade === 'four-nines') meetingFourNines += 1
    if (link.flaps >= FLAPPING_THRESHOLD) flappingLinks += 1
    if (link.currentState === 'down') downLinks += 1
    if (link.currentState === 'maint') maintLinks += 1
    totalFlaps += link.flaps
  }

  const availabilityPct = computeWeightedAvailability(links)
  const worstLink = pickWorstObservedLink(links)

  return {
    linkCount: links.length,
    observedLinkCount,
    availabilityPct,
    grade: classifyReliabilityGrade(availabilityPct),
    meetingFourNines,
    flappingLinks,
    downLinks,
    maintLinks,
    totalFlaps,
    worstLinkId: worstLink ? worstLink.id : null,
  }
}
