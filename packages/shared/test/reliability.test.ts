import { describe, expect, test } from 'vitest'
import {
  buildReliabilityBuckets,
  classifyReliabilityGrade,
  computeWindowMetrics,
  extractOutageIntervals,
  FLAPPING_THRESHOLD,
  formatReliabilityPct,
  isReliabilityWindow,
  mergeReliabilityBuckets,
  RELIABILITY_SLA_TARGET_PCT,
  RELIABILITY_WINDOW_SPECS,
  RELIABILITY_WINDOWS,
  rollupCarrierReliability,
  rollupLinkReliability,
  summarizeFleetReliability,
  type BackboneLinkReliability,
  type ReliabilityBucket,
  type ReliabilitySegment,
} from '../src/reliability'

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const BASE_MS = Date.UTC(2026, 11, 1, 0, 0, 0) // 2026-12-01T00:00:00Z

function makeLink(overrides: Partial<BackboneLinkReliability> = {}): BackboneLinkReliability {
  const availabilityPct = overrides.availabilityPct === undefined ? 100 : overrides.availabilityPct
  const observedSec = overrides.observedSec ?? 86_400
  const upSec =
    overrides.upSec ??
    (availabilityPct == null ? 0 : Math.round((observedSec * availabilityPct) / 100))
  const downSec = overrides.downSec ?? (availabilityPct == null ? 0 : observedSec - upSec)
  return {
    id: overrides.id ?? 'link-1',
    cid: overrides.cid === undefined ? 'CID-1' : overrides.cid,
    edgeId: overrides.edgeId ?? 'AMS1--FRA1',
    siteA: overrides.siteA ?? 'AMS1',
    siteZ: overrides.siteZ ?? 'FRA1',
    provider: overrides.provider === undefined ? 'Telia' : overrides.provider,
    capacityBps: overrides.capacityBps === undefined ? 100_000_000_000 : overrides.capacityBps,
    ends: overrides.ends ?? [
      { device: 'cr1.ams1', port: 'et-0/0/0', site: 'AMS1' },
      { device: 'cr1.fra1', port: 'et-0/0/1', site: 'FRA1' },
    ],
    currentState: overrides.currentState ?? 'up',
    availabilityPct,
    grade: overrides.grade ?? classifyReliabilityGrade(availabilityPct),
    observedSec,
    upSec,
    downSec,
    maintSec: overrides.maintSec ?? 0,
    unknownSec: overrides.unknownSec ?? 0,
    flaps: overrides.flaps ?? 0,
    mttrSec: overrides.mttrSec === undefined ? null : overrides.mttrSec,
    upSince: overrides.upSince === undefined ? '2026-12-01T00:00:00.000Z' : overrides.upSince,
    lastTransitionAt: overrides.lastTransitionAt === undefined ? null : overrides.lastTransitionAt,
    ...(overrides.recentBuckets ? { recentBuckets: overrides.recentBuckets } : {}),
  }
}

describe('reliability domain constants and guards', () => {
  test('test_isReliabilityWindow_validAndInvalidInputs_guardsStrictly', () => {
    expect(RELIABILITY_WINDOWS).toEqual(['24h', '7d', '30d'])
    expect(FLAPPING_THRESHOLD).toBe(3)
    expect(RELIABILITY_SLA_TARGET_PCT).toBe(99.99)

    for (const w of RELIABILITY_WINDOWS) {
      expect(isReliabilityWindow(w)).toBe(true)
      const spec = RELIABILITY_WINDOW_SPECS[w]
      expect(spec.window).toBe(w)
      expect(spec.bucketCount * spec.bucketSec).toBe(spec.durationSec)
    }

    expect(RELIABILITY_WINDOW_SPECS['24h']).toEqual({
      window: '24h',
      durationSec: 86_400,
      bucketCount: 24,
      bucketSec: 3_600,
      label: '24h',
    })
    expect(RELIABILITY_WINDOW_SPECS['7d']).toEqual({
      window: '7d',
      durationSec: 604_800,
      bucketCount: 28,
      bucketSec: 21_600,
      label: '7d',
    })
    expect(RELIABILITY_WINDOW_SPECS['30d']).toEqual({
      window: '30d',
      durationSec: 2_592_000,
      bucketCount: 30,
      bucketSec: 86_400,
      label: '30d',
    })

    expect(isReliabilityWindow('90d')).toBe(false)
    expect(isReliabilityWindow(null)).toBe(false)
    expect(isReliabilityWindow('')).toBe(false)
    expect(isReliabilityWindow(undefined)).toBe(false)
    expect(isReliabilityWindow('toString')).toBe(false)
    expect(isReliabilityWindow(24)).toBe(false)
  })
})

describe('classifyReliabilityGrade', () => {
  test('test_classifyReliabilityGrade_ninesThresholds_mapsExactBands', () => {
    expect(classifyReliabilityGrade(null)).toBe('nodata')
    expect(classifyReliabilityGrade(undefined)).toBe('nodata')
    expect(classifyReliabilityGrade(Number.NaN)).toBe('nodata')

    expect(classifyReliabilityGrade(100)).toBe('four-nines')
    expect(classifyReliabilityGrade(99.99)).toBe('four-nines')

    expect(classifyReliabilityGrade(99.989)).toBe('three-nines')
    expect(classifyReliabilityGrade(99.9)).toBe('three-nines')

    expect(classifyReliabilityGrade(99.899)).toBe('degraded')
    expect(classifyReliabilityGrade(99.5)).toBe('degraded')

    expect(classifyReliabilityGrade(99.499)).toBe('poor')
    expect(classifyReliabilityGrade(99.0)).toBe('poor')

    expect(classifyReliabilityGrade(98.99)).toBe('critical')
    expect(classifyReliabilityGrade(0)).toBe('critical')
  })
})

describe('formatReliabilityPct', () => {
  test('test_formatReliabilityPct_nonzeroDowntimeNeverRoundsTo100', () => {
    expect(formatReliabilityPct(null)).toBe('—')
    expect(formatReliabilityPct(undefined)).toBe('—')
    expect(formatReliabilityPct(Number.NaN)).toBe('—')

    expect(formatReliabilityPct(100)).toBe('100%')
    expect(formatReliabilityPct(99.999)).toBe('99.99%')
    expect(formatReliabilityPct(99.99999999)).toBe('99.99%')
    expect(formatReliabilityPct(99.412)).toBe('99.41%')
    expect(formatReliabilityPct(99.55)).toBe('99.55%')
    expect(formatReliabilityPct(90)).toBe('90.00%')
    expect(formatReliabilityPct(0)).toBe('0.00%')
  })
})

describe('computeWindowMetrics', () => {
  test('test_computeWindowMetrics_excludesUnknownAndMaint_countsOnlyDownFlaps', () => {
    const start = BASE_MS
    const end = BASE_MS + 24 * HOUR_MS
    // 12h unknown (leading gap 0..12h), 4h up (12..16h), 2h maint (16..18h),
    // 5h up (18..23h), 1h down (23..24h).
    // 1 up->down flap, 1 up->maint->up cycle (not a flap).
    const segments: ReliabilitySegment[] = [
      [start + 12 * HOUR_MS, start + 16 * HOUR_MS, 'up'],
      [start + 16 * HOUR_MS, start + 18 * HOUR_MS, 'maint'],
      [start + 18 * HOUR_MS, start + 23 * HOUR_MS, 'up'],
      [start + 23 * HOUR_MS, start + 24 * HOUR_MS, 'down'],
    ]

    const metrics = computeWindowMetrics(segments, start, end)
    expect(metrics.observedSec).toBe(36_000)
    expect(metrics.upSec).toBe(32_400)
    expect(metrics.downSec).toBe(3_600)
    expect(metrics.availabilityPct).toBeCloseTo(90, 6)
    expect(metrics.grade).toBe('critical')
    expect(metrics.maintSec).toBe(7_200)
    expect(metrics.unknownSec).toBe(43_200)
    expect(metrics.flaps).toBe(1)
    expect(metrics.mttrSec).toBe(3_600)
  })

  test('test_computeWindowMetrics_zeroObserved_returnsNullAvailability', () => {
    const start = BASE_MS
    const end = BASE_MS + 24 * HOUR_MS

    const allUnknown = computeWindowMetrics([[start, end, 'unknown']], start, end)
    expect(allUnknown).toEqual({
      availabilityPct: null,
      grade: 'nodata',
      observedSec: 0,
      upSec: 0,
      downSec: 0,
      maintSec: 0,
      unknownSec: 86_400,
      flaps: 0,
      mttrSec: null,
    })

    const empty = computeWindowMetrics([], start, end)
    expect(empty.observedSec).toBe(0)
    expect(empty.availabilityPct).toBeNull()
    expect(empty.unknownSec).toBe(86_400)
    expect(empty.flaps).toBe(0)

    const maintOnly = computeWindowMetrics([[start, end, 'maint']], start, end)
    expect(maintOnly.observedSec).toBe(0)
    expect(maintOnly.availabilityPct).toBeNull()
    expect(maintOnly.maintSec).toBe(86_400)
    expect(maintOnly.flaps).toBe(0)
  })

  test('test_computeWindowMetrics_clipsSegmentsAndIgnoresNonUpTransitionsIntoDown', () => {
    const start = BASE_MS
    const end = BASE_MS + 10 * HOUR_MS
    const segments: ReliabilitySegment[] = [
      // Extends before start: clipped to [start, start + 2h]
      [start - HOUR_MS, start + 2 * HOUR_MS, 'maint'],
      // maint -> down is NOT a flap, but IS a down episode (1h)
      [start + 2 * HOUR_MS, start + 3 * HOUR_MS, 'down'],
      [start + 3 * HOUR_MS, start + 5 * HOUR_MS, 'up'],
      // Two adjacent down segments merge into one 2h episode, 1 flap (up -> down)
      [start + 5 * HOUR_MS, start + 6 * HOUR_MS, 'down'],
      [start + 6 * HOUR_MS, start + 7 * HOUR_MS, 'down'],
      // Extends past end: clipped to [start + 7h, start + 10h]
      [start + 7 * HOUR_MS, start + 12 * HOUR_MS, 'up'],
    ]

    const metrics = computeWindowMetrics(segments, start, end)
    expect(metrics.maintSec).toBe(7_200)
    expect(metrics.upSec).toBe(18_000) // 2h + 3h
    expect(metrics.downSec).toBe(10_800) // 1h + 2h
    expect(metrics.observedSec).toBe(28_800)
    expect(metrics.flaps).toBe(1) // only the up -> down at +5h
    expect(metrics.mttrSec).toBe(5_400) // (3600 + 7200) / 2 episodes
  })
})

describe('buildReliabilityBuckets', () => {
  test('test_buildReliabilityBuckets_30dWindow_emits30AlignedBucketsWithStatuses', () => {
    const windowEndMs = BASE_MS + 30 * DAY_MS
    const windowStartMs = BASE_MS

    const segments: ReliabilitySegment[] = [
      // Day 0: gap -> unknown
      // Day 1: full up -> 'up'
      [windowStartMs + 1 * DAY_MS, windowStartMs + 2 * DAY_MS, 'up'],
      // Day 2: 120s down blip (<300s) and rest up (>=99.5%) -> 'degraded', 1 flap
      [windowStartMs + 2 * DAY_MS, windowStartMs + 2 * DAY_MS + 10_000_000, 'up'],
      [windowStartMs + 2 * DAY_MS + 10_000_000, windowStartMs + 2 * DAY_MS + 10_120_000, 'down'],
      [windowStartMs + 2 * DAY_MS + 10_120_000, windowStartMs + 3 * DAY_MS, 'up'],
      // Day 3: 300s down (>=300s even though >99.5%) -> 'down', 1 flap
      [windowStartMs + 3 * DAY_MS, windowStartMs + 3 * DAY_MS + 10_000_000, 'up'],
      [windowStartMs + 3 * DAY_MS + 10_000_000, windowStartMs + 3 * DAY_MS + 10_300_000, 'down'],
      [windowStartMs + 3 * DAY_MS + 10_300_000, windowStartMs + 4 * DAY_MS, 'up'],
      // Day 4: 100s down (<300s) with only 1000s up (<99.5%) -> 'down', 1 flap
      [windowStartMs + 4 * DAY_MS, windowStartMs + 4 * DAY_MS + 1_000_000, 'up'],
      [windowStartMs + 4 * DAY_MS + 1_000_000, windowStartMs + 4 * DAY_MS + 1_100_000, 'down'],
      // Day 5: full maint (observedSec = 0, maintSec > 0) -> 'maint'
      [windowStartMs + 5 * DAY_MS, windowStartMs + 6 * DAY_MS, 'maint'],
      // Days 6..29: up
      [windowStartMs + 6 * DAY_MS, windowEndMs, 'up'],
    ]

    const buckets = buildReliabilityBuckets(segments, '30d', windowEndMs)
    expect(buckets).toHaveLength(30)

    for (let i = 0; i < 30; i++) {
      expect(buckets[i]!.startSec).toBe(windowStartMs / 1000 + i * 86_400)
      expect(buckets[i]!.endSec).toBe(windowStartMs / 1000 + (i + 1) * 86_400)
    }

    expect(buckets[0]!.status).toBe('unknown')
    expect(buckets[0]!.availabilityPct).toBeNull()
    expect(buckets[0]!.unknownSec).toBe(86_400)

    expect(buckets[1]!.status).toBe('up')
    expect(buckets[1]!.availabilityPct).toBe(100)
    expect(buckets[1]!.flaps).toBe(0)

    expect(buckets[2]!.status).toBe('degraded')
    expect(buckets[2]!.downSec).toBe(120)
    expect(buckets[2]!.availabilityPct).toBeGreaterThanOrEqual(99.5)
    expect(buckets[2]!.flaps).toBe(1)

    expect(buckets[3]!.status).toBe('down')
    expect(buckets[3]!.downSec).toBe(300)
    expect(buckets[3]!.flaps).toBe(1)

    expect(buckets[4]!.status).toBe('down')
    expect(buckets[4]!.downSec).toBe(100)
    expect(buckets[4]!.availabilityPct).toBeLessThan(99.5)
    expect(buckets[4]!.flaps).toBe(1)

    expect(buckets[5]!.status).toBe('maint')
    expect(buckets[5]!.availabilityPct).toBeNull()
    expect(buckets[5]!.maintSec).toBe(86_400)

    expect(buckets[6]!.status).toBe('up')
    expect(buckets[29]!.status).toBe('up')

    // 24h boundary flap: up in hour 0, down starting exactly on hour 1 boundary -> bucket 1 gets flap
    const end24 = BASE_MS + 24 * HOUR_MS
    const b24 = buildReliabilityBuckets(
      [
        [BASE_MS, BASE_MS + HOUR_MS, 'up'],
        [BASE_MS + HOUR_MS, BASE_MS + 2 * HOUR_MS, 'down'],
      ],
      '24h',
      end24,
    )
    expect(b24).toHaveLength(24)
    expect(b24[0]!.flaps).toBe(0)
    expect(b24[1]!.flaps).toBe(1)
    expect(b24[1]!.status).toBe('down')
  })
})

describe('extractOutageIntervals', () => {
  test('test_extractOutageIntervals_clipsToChartRangeAndIncludesDownAndMaint', () => {
    const startMs = BASE_MS + 2 * HOUR_MS
    const endMs = BASE_MS + 8 * HOUR_MS
    const segments: ReliabilitySegment[] = [
      // Spans startMs -> clipped to [2h, 3h]
      [BASE_MS + 1 * HOUR_MS, BASE_MS + 3 * HOUR_MS, 'down'],
      [BASE_MS + 3 * HOUR_MS, BASE_MS + 4 * HOUR_MS, 'up'],
      // Adjacent maint segments merge into [4h, 5.5h]
      [BASE_MS + 4 * HOUR_MS, BASE_MS + 5 * HOUR_MS, 'maint'],
      [BASE_MS + 5 * HOUR_MS, BASE_MS + 5.5 * HOUR_MS, 'maint'],
      [BASE_MS + 5.5 * HOUR_MS, BASE_MS + 6 * HOUR_MS, 'unknown'],
      // Spans endMs -> clipped to [7h, 8h]
      [BASE_MS + 7 * HOUR_MS, BASE_MS + 10 * HOUR_MS, 'down'],
    ]

    const outages = extractOutageIntervals(segments, startMs, endMs)
    expect(outages).toEqual([
      { startSec: (BASE_MS + 2 * HOUR_MS) / 1000, endSec: (BASE_MS + 3 * HOUR_MS) / 1000, kind: 'down' },
      { startSec: (BASE_MS + 4 * HOUR_MS) / 1000, endSec: (BASE_MS + 5.5 * HOUR_MS) / 1000, kind: 'maint' },
      { startSec: (BASE_MS + 7 * HOUR_MS) / 1000, endSec: (BASE_MS + 8 * HOUR_MS) / 1000, kind: 'down' },
    ])
  })
})

describe('rollupLinkReliability', () => {
  test('test_rollupLinkReliability_parallelCircuits_takesWorstMemberAndSumsFlaps', () => {
    const bUp: ReliabilityBucket = {
      startSec: BASE_MS / 1000,
      endSec: (BASE_MS + HOUR_MS) / 1000,
      status: 'up',
      availabilityPct: 100,
      upSec: 3_600,
      downSec: 0,
      maintSec: 0,
      unknownSec: 0,
      flaps: 0,
    }
    const bDown: ReliabilityBucket = {
      startSec: BASE_MS / 1000,
      endSec: (BASE_MS + HOUR_MS) / 1000,
      status: 'down',
      availabilityPct: 80,
      upSec: 2_880,
      downSec: 720,
      maintSec: 0,
      unknownSec: 0,
      flaps: 2,
    }

    const c1 = makeLink({
      id: 'C1',
      availabilityPct: 100,
      flaps: 0,
      currentState: 'up',
      recentBuckets: [bUp],
    })
    const c2 = makeLink({
      id: 'C2',
      availabilityPct: 98.2,
      flaps: 4,
      currentState: 'down',
      recentBuckets: [bDown],
    })

    const rolled = rollupLinkReliability([c1, c2])
    expect(rolled.memberCount).toBe(2)
    expect(rolled.availabilityPct).toBeCloseTo(98.2, 6)
    expect(rolled.grade).toBe('critical')
    expect(rolled.flaps).toBe(4)
    expect(rolled.currentState).toBe('down')
    expect(rolled.worstBucketStatus).toBe('down')
    expect(rolled.recentBuckets).toHaveLength(1)
    expect(rolled.recentBuckets[0]!.status).toBe('down')
    expect(rolled.recentBuckets[0]!.flaps).toBe(2)
    expect(rolled.worstLink?.id).toBe('C2')

    const empty = rollupLinkReliability([])
    expect(empty.memberCount).toBe(0)
    expect(empty.availabilityPct).toBeNull()
    expect(empty.grade).toBe('nodata')
    expect(empty.currentState).toBe('unknown')
    expect(empty.worstBucketStatus).toBe('unknown')
    expect(empty.worstLink).toBeNull()
  })
})

describe('rollupCarrierReliability and summarizeFleetReliability', () => {
  test('test_rollupCarrierAndFleet_groupsProvidersAndCountsSla', () => {
    const links: BackboneLinkReliability[] = [
      // Telia: 2 links, both observed with equal weight: 100% and 99.99% -> weighted 99.995% (four-nines), 2 meeting 99.99%
      makeLink({
        id: 'telia-1',
        provider: 'Telia',
        observedSec: 86_400,
        upSec: 86_400,
        downSec: 0,
        availabilityPct: 100,
        flaps: 0,
        currentState: 'up',
      }),
      makeLink({
        id: 'telia-2',
        provider: 'Telia',
        observedSec: 86_400,
        upSec: 86_391.36,
        downSec: 8.64,
        availabilityPct: 99.99,
        flaps: 1,
        currentState: 'up',
      }),
      // Zayo: 2 links with unequal observed time:
      // 40_000s @ 95% + 60_000s @ 100% -> weighted = (38_000 + 60_000) / 100_000 * 100 = 98%
      makeLink({
        id: 'zayo-1',
        provider: 'Zayo',
        observedSec: 40_000,
        upSec: 38_000,
        downSec: 2_000,
        availabilityPct: 95,
        flaps: 5,
        currentState: 'down',
      }),
      makeLink({
        id: 'zayo-2',
        provider: 'Zayo',
        observedSec: 60_000,
        upSec: 60_000,
        downSec: 0,
        availabilityPct: 100,
        flaps: 0,
        currentState: 'up',
      }),
      // Unknown provider (null), maint-only -> nodata (should sort last)
      makeLink({
        id: 'unk-1',
        provider: null,
        observedSec: 0,
        upSec: 0,
        downSec: 0,
        maintSec: 86_400,
        availabilityPct: null,
        flaps: 0,
        currentState: 'maint',
      }),
    ]

    const carriers = rollupCarrierReliability(links)
    expect(carriers.map((c) => c.provider)).toEqual(['Zayo', 'Telia', 'Unknown'])

    const zayo = carriers[0]!
    expect(zayo.linkCount).toBe(2)
    expect(zayo.availabilityPct).toBeCloseTo(98, 6)
    expect(zayo.grade).toBe('critical')
    expect(zayo.meetingFourNines).toBe(1)
    expect(zayo.totalFlaps).toBe(5)
    expect(zayo.totalDownSec).toBe(2_000)

    const telia = carriers[1]!
    expect(telia.linkCount).toBe(2)
    expect(telia.availabilityPct).toBeCloseTo(99.995, 6)
    expect(telia.grade).toBe('four-nines')
    expect(telia.meetingFourNines).toBe(2)
    expect(telia.totalFlaps).toBe(1)

    const unk = carriers[2]!
    expect(unk.linkCount).toBe(1)
    expect(unk.availabilityPct).toBeNull()
    expect(unk.grade).toBe('nodata')

    const fleet = summarizeFleetReliability(links)
    expect(fleet.linkCount).toBe(5)
    expect(fleet.observedLinkCount).toBe(4)
    // Weighted across 4 observed links:
    // totalWeight = 86400 + 86400 + 40000 + 60000 = 272800
    // weightedNum = 100*86400 + 99.99*86400 + 95*40000 + 100*60000 = 27079136
    expect(fleet.availabilityPct).toBeCloseTo(27079136 / 272800, 5)
    expect(fleet.grade).toBe('poor')
    expect(fleet.meetingFourNines).toBe(3)
    expect(fleet.flappingLinks).toBe(1) // zayo-1 has 5 >= 3
    expect(fleet.downLinks).toBe(1)
    expect(fleet.maintLinks).toBe(1)
    expect(fleet.totalFlaps).toBe(6)
    expect(fleet.worstLinkId).toBe('zayo-1')

    // Empty fleet & carrier rollups
    expect(rollupCarrierReliability([])).toEqual([])
    expect(summarizeFleetReliability([])).toEqual({
      linkCount: 0,
      observedLinkCount: 0,
      availabilityPct: null,
      grade: 'nodata',
      meetingFourNines: 0,
      flappingLinks: 0,
      downLinks: 0,
      maintLinks: 0,
      totalFlaps: 0,
      worstLinkId: null,
    })

    // Tie-break: equal availabilityPct -> more flaps first, then alphabetical provider/id
    const tiedCarriers = rollupCarrierReliability([
      makeLink({ id: 'b', provider: 'Beta', availabilityPct: 99.5, flaps: 2 }),
      makeLink({ id: 'a', provider: 'Alpha', availabilityPct: 99.5, flaps: 2 }),
      makeLink({ id: 'c', provider: 'Gamma', availabilityPct: 99.5, flaps: 5 }),
    ])
    expect(tiedCarriers.map((c) => c.provider)).toEqual(['Gamma', 'Alpha', 'Beta'])
    expect(
      summarizeFleetReliability([
        makeLink({ id: 'link-b', availabilityPct: 99.5, flaps: 2 }),
        makeLink({ id: 'link-a', availabilityPct: 99.5, flaps: 2 }),
        makeLink({ id: 'link-c', availabilityPct: 99.5, flaps: 5 }),
      ]).worstLinkId,
    ).toBe('link-c')
  })

  test('test_mergeReliabilityBuckets_mergesParallelListsByWorstStatusAndMinAvailability', () => {
    expect(mergeReliabilityBuckets([])).toEqual([])
    expect(mergeReliabilityBuckets([[], []])).toEqual([])

    const listA: ReliabilityBucket[] = [
      { startSec: 0, endSec: 3600, status: 'up', availabilityPct: 100, upSec: 3600, downSec: 0, maintSec: 0, unknownSec: 0, flaps: 0 },
      { startSec: 3600, endSec: 7200, status: 'maint', availabilityPct: null, upSec: 0, downSec: 0, maintSec: 3600, unknownSec: 0, flaps: 0 },
    ]
    const listB: ReliabilityBucket[] = [
      { startSec: 0, endSec: 3600, status: 'down', availabilityPct: 90, upSec: 3240, downSec: 360, maintSec: 0, unknownSec: 0, flaps: 2 },
      { startSec: 3600, endSec: 7200, status: 'unknown', availabilityPct: null, upSec: 0, downSec: 0, maintSec: 0, unknownSec: 3600, flaps: 0 },
    ]

    const merged = mergeReliabilityBuckets([listA, listB])
    expect(merged).toEqual([
      {
        startSec: 0,
        endSec: 3600,
        status: 'down',
        availabilityPct: 90,
        upSec: 6840,
        downSec: 360,
        maintSec: 0,
        unknownSec: 0,
        flaps: 2,
      },
      {
        startSec: 3600,
        endSec: 7200,
        status: 'maint',
        availabilityPct: null,
        upSec: 0,
        downSec: 0,
        maintSec: 3600,
        unknownSec: 3600,
        flaps: 0,
      },
    ])
  })
})
