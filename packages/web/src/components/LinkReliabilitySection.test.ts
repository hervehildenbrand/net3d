import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import type {
  BackboneLinkReliability,
  LinkReliabilityDetailItem,
  ReliabilityBucket,
} from '@net3d/shared'
import { LinkReliabilitySection } from './LinkReliabilitySection'

function makeBucket(
  startSec: number,
  status: ReliabilityBucket['status'],
  overrides: Partial<ReliabilityBucket> = {},
): ReliabilityBucket {
  return {
    startSec,
    endSec: startSec + 21_600,
    status,
    availabilityPct: status === 'unknown' || status === 'maint' ? null : status === 'up' ? 100 : 98.5,
    upSec: status === 'up' ? 21_600 : status === 'degraded' ? 21_500 : status === 'down' ? 18_000 : 0,
    downSec: status === 'down' ? 3_600 : status === 'degraded' ? 100 : 0,
    maintSec: status === 'maint' ? 21_600 : 0,
    unknownSec: status === 'unknown' ? 21_600 : 0,
    flaps: status === 'down' ? 2 : status === 'degraded' ? 1 : 0,
    ...overrides,
  }
}

describe('LinkReliabilitySection', () => {
  test('test_LinkReliabilitySection_rendersBarcodeKpisMaintBadgeAndPerCircuitBreakdown', () => {
    const baseSec = Math.floor(Date.parse('2026-12-01T00:00:00Z') / 1000)
    const healthyLink: BackboneLinkReliability = {
      id: 'cid:CID-100',
      cid: 'CID-100',
      edgeId: 'ams~ory',
      siteA: 'ams',
      siteZ: 'ory',
      provider: 'Telia',
      capacityBps: 100_000_000_000,
      ends: [
        { device: 'ams-core-1', port: 'et-0/0/1', site: 'ams' },
        { device: 'ory-core-1', port: 'et-0/0/0', site: 'ory' },
      ],
      currentState: 'up',
      availabilityPct: 100,
      grade: 'four-nines',
      observedSec: 604_800,
      upSec: 604_800,
      downSec: 0,
      maintSec: 0,
      unknownSec: 0,
      flaps: 0,
      mttrSec: null,
      upSince: '2026-11-15T00:00:00Z',
      lastTransitionAt: null,
    }
    const flappingLink: BackboneLinkReliability = {
      id: 'cid:CID-200',
      cid: 'CID-200',
      edgeId: 'ams~ory',
      siteA: 'ams',
      siteZ: 'ory',
      provider: 'Lumen',
      capacityBps: 100_000_000_000,
      ends: [
        { device: 'ams-core-2', port: 'et-0/0/2', site: 'ams' },
        { device: 'ory-core-2', port: 'et-0/0/2', site: 'ory' },
      ],
      currentState: 'up',
      availabilityPct: 98.5,
      grade: 'critical',
      observedSec: 600_000,
      upSec: 598_200,
      downSec: 1_800,
      maintSec: 3_600,
      unknownSec: 1_200,
      flaps: 4,
      mttrSec: 450,
      upSince: '2026-12-08T10:00:00Z',
      lastTransitionAt: '2026-12-08T10:00:00Z',
    }
    const detailItems: LinkReliabilityDetailItem[] = [
      {
        id: 'cid:CID-100',
        buckets: [
          makeBucket(baseSec, 'up'),
          makeBucket(baseSec + 21_600, 'up'),
          makeBucket(baseSec + 43_200, 'up'),
          makeBucket(baseSec + 64_800, 'up'),
          makeBucket(baseSec + 86_400, 'up'),
        ],
        outages: [],
      },
      {
        id: 'cid:CID-200',
        buckets: [
          makeBucket(baseSec, 'unknown'),
          makeBucket(baseSec + 21_600, 'maint'),
          makeBucket(baseSec + 43_200, 'degraded'),
          makeBucket(baseSec + 64_800, 'down'),
          makeBucket(baseSec + 86_400, 'up'),
        ],
        outages: [],
      },
    ]

    const html = renderToStaticMarkup(
      createElement(LinkReliabilitySection, {
        links: [healthyLink, flappingLink],
        window: '7d',
        detailItems,
        nowMs: Date.parse('2026-12-08T17:00:00Z'),
      }),
    )

    // Window switcher chips
    expect(html).toContain('24h')
    expect(html).toContain('7d')
    expect(html).toContain('30d')

    // Worst-member rollup headline & KPIs (healthy sibling must not mask flapping circuit)
    expect(html).toContain('98.50%')
    expect(html).toContain('CRITICAL')
    expect(html).toContain('4 flaps')
    expect(html).toContain('30m')
    expect(html).toContain('7m 30s')
    expect(html).toContain('7h')

    // Separate MAINT badge without inflating downtime to 1h 30m
    expect(html).toContain('data-maint-badge="true"')
    expect(html).toContain('MAINT')
    expect(html).toContain('1h')
    expect(html).not.toContain('1h 30m')

    // Segmented barcode renders merged worst-case bucket statuses
    expect(html).toContain('data-uptime-barcode="true"')
    expect(html).toContain('data-bucket-status="up"')
    expect(html).toContain('data-bucket-status="degraded"')
    expect(html).toContain('data-bucket-status="down"')

    // Per-circuit breakdown lists every sibling worst-first
    expect(html).toContain('data-circuit-reliability-row="CID-200"')
    expect(html).toContain('data-circuit-reliability-row="CID-100"')
    expect(html.indexOf('data-circuit-reliability-row="CID-200"')).toBeLessThan(
      html.indexOf('data-circuit-reliability-row="CID-100"'),
    )
    expect(html).toContain('4f')
    expect(html).toContain('100%')

    // Single-circuit render surfaces maint & unknown barcode segments directly and omits breakdown list
    const singleHtml = renderToStaticMarkup(
      createElement(LinkReliabilitySection, {
        links: [flappingLink],
        window: '7d',
        detailItems: [detailItems[1]!],
        nowMs: Date.parse('2026-12-08T17:00:00Z'),
      }),
    )
    expect(singleHtml).toContain('data-bucket-status="maint"')
    expect(singleHtml).toContain('data-bucket-status="unknown"')
    expect(singleHtml).not.toContain('Per-circuit breakdown')
  })

  test('test_LinkReliabilitySection_zeroObservedShowsWarmingStateNotZeroPct', () => {
    const baseSec = Math.floor(Date.parse('2026-12-08T00:00:00Z') / 1000)
    const warmingLink: BackboneLinkReliability = {
      id: 'cid:CID-NEW',
      cid: 'CID-NEW',
      edgeId: 'ams~fra',
      siteA: 'ams',
      siteZ: 'fra',
      provider: 'Colt',
      capacityBps: 100_000_000_000,
      ends: [{ device: 'ams-core-1', port: 'et-0/0/9', site: 'ams' }],
      currentState: 'unknown',
      availabilityPct: null,
      grade: 'nodata',
      observedSec: 0,
      upSec: 0,
      downSec: 0,
      maintSec: 0,
      unknownSec: 86_400,
      flaps: 0,
      mttrSec: null,
      upSince: null,
      lastTransitionAt: null,
      recentBuckets: [makeBucket(baseSec, 'unknown'), makeBucket(baseSec + 3600, 'unknown')],
    }

    const html = renderToStaticMarkup(
      createElement(LinkReliabilitySection, {
        links: [warmingLink],
        window: '24h',
      }),
    )

    expect(html).toContain('—')
    expect(html).toContain('Warming up')
    expect(html).not.toContain('0%')
    expect(html).not.toContain('0.00%')
    expect(html).not.toContain('100%')
    expect(html).toContain('data-bucket-status="unknown"')
    expect(html).toContain('24h')
    expect(html).toContain('7d')
    expect(html).toContain('30d')
  })

  test('test_LinkReliabilitySection_downSiblingSuppressesUpStreak', () => {
    const upSibling: BackboneLinkReliability = {
      id: 'cid:CID-UP',
      cid: 'CID-UP',
      edgeId: 'ams~ory',
      siteA: 'ams',
      siteZ: 'ory',
      provider: 'Telia',
      capacityBps: 100_000_000_000,
      ends: [{ device: 'ams-core-1', port: 'et-0/0/1', site: 'ams' }],
      currentState: 'up',
      availabilityPct: 100,
      grade: 'four-nines',
      observedSec: 604_800,
      upSec: 604_800,
      downSec: 0,
      maintSec: 0,
      unknownSec: 0,
      flaps: 0,
      mttrSec: null,
      upSince: '2026-11-15T00:00:00Z',
      lastTransitionAt: null,
    }
    const downSibling: BackboneLinkReliability = {
      ...upSibling,
      id: 'cid:CID-DOWN',
      cid: 'CID-DOWN',
      provider: 'Lumen',
      currentState: 'down',
      availabilityPct: 97.5,
      grade: 'critical',
      upSec: 589_680,
      downSec: 15_120,
      flaps: 2,
      mttrSec: 7_560,
      upSince: null,
      lastTransitionAt: '2026-12-08T15:00:00Z',
    }

    const html = renderToStaticMarkup(
      createElement(LinkReliabilitySection, {
        links: [upSibling, downSibling],
        window: '7d',
        nowMs: Date.parse('2026-12-08T17:00:00Z'),
      }),
    )

    expect(html).toContain('DOWN')
    expect(html).not.toContain('Streak')
    expect(html).not.toContain('23d')
  })
})
