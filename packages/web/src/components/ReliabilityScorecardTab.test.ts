import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type {
  BackboneLinkReliability,
  LinkReliabilityResponse,
  ReliabilityBucket,
} from '@net3d/shared'
import {
  filterAndSortReliabilityRows,
  ReliabilityScorecardRow,
  ReliabilityScorecardTab,
} from './ReliabilityScorecardTab'

function makeBucket(
  startSec: number,
  status: ReliabilityBucket['status'],
): ReliabilityBucket {
  return {
    startSec,
    endSec: startSec + 86_400,
    status,
    availabilityPct: status === 'unknown' || status === 'maint' ? null : status === 'up' ? 100 : 98.5,
    upSec: status === 'up' ? 86_400 : status === 'down' ? 82_800 : 0,
    downSec: status === 'down' ? 3_600 : 0,
    maintSec: status === 'maint' ? 86_400 : 0,
    unknownSec: status === 'unknown' ? 86_400 : 0,
    flaps: status === 'down' ? 1 : 0,
  }
}

function makeLink(overrides: Partial<BackboneLinkReliability> = {}): BackboneLinkReliability {
  return {
    id: 'cid:CID-100',
    cid: 'CID-100',
    edgeId: 'ams-core-1~fra-core-1',
    siteA: 'AMS1',
    siteZ: 'FRA1',
    provider: 'Telia',
    capacityBps: 100_000_000_000,
    ends: [
      { device: 'ams-core-1', port: 'et-0/0/1', site: 'AMS1' },
      { device: 'fra-core-1', port: 'et-0/0/2', site: 'FRA1' },
    ],
    currentState: 'up',
    availabilityPct: 100,
    grade: 'four-nines',
    observedSec: 2_592_000,
    upSec: 2_592_000,
    downSec: 0,
    maintSec: 0,
    unknownSec: 0,
    flaps: 0,
    mttrSec: null,
    upSince: '2026-11-01T00:00:00Z',
    lastTransitionAt: null,
    recentBuckets: [makeBucket(1_700_000_000, 'up')],
    ...overrides,
  }
}

function makeReliabilityResponse(
  overrides: Partial<LinkReliabilityResponse> = {},
): LinkReliabilityResponse {
  const baseSec = 1_764_000_000
  const links: BackboneLinkReliability[] = [
    makeLink({
      id: 'cid:CID-GOOD',
      cid: 'CID-GOOD',
      edgeId: 'ams-core-1~lon-core-1',
      siteA: 'AMS1',
      siteZ: 'LON1',
      provider: 'Telia',
      availabilityPct: 100,
      grade: 'four-nines',
      flaps: 0,
      downSec: 0,
    }),
    makeLink({
      id: 'cid:CID-FLAP',
      cid: 'CID-FLAP',
      edgeId: 'ams-core-1~fra-core-1',
      siteA: 'AMS1',
      siteZ: 'FRA1',
      provider: 'Lumen',
      ends: [
        { device: 'ams-core-1', port: 'et-0/0/9', site: 'AMS1' },
        { device: 'fra-core-2', port: 'et-0/0/4', site: 'FRA1' },
      ],
      currentState: 'up',
      availabilityPct: 99.42,
      grade: 'poor',
      flaps: 5,
      downSec: 15_000,
      mttrSec: 3_000,
      recentBuckets: [
        makeBucket(baseSec, 'up'),
        makeBucket(baseSec + 86_400, 'down'),
        makeBucket(baseSec + 172_800, 'up'),
      ],
    }),
    makeLink({
      id: 'cid:CID-DOWN',
      cid: 'CID-DOWN',
      edgeId: 'fra-core-1~par-core-1',
      siteA: 'FRA1',
      siteZ: 'DC1',
      provider: 'Lumen',
      currentState: 'down',
      availabilityPct: 98.1,
      grade: 'critical',
      flaps: 2,
      downSec: 48_000,
      mttrSec: 24_000,
    }),
    makeLink({
      id: 'cid:CID-MAINT',
      cid: 'CID-MAINT',
      edgeId: 'lon-core-1~par-core-1',
      siteA: 'LON1',
      siteZ: 'DC1',
      provider: 'Zayo',
      currentState: 'maint',
      availabilityPct: 99.95,
      grade: 'three-nines',
      flaps: 0,
      downSec: 0,
      maintSec: 14_400,
    }),
    makeLink({
      id: 'cid:CID-NODATA',
      cid: 'CID-NODATA',
      edgeId: 'mad-core-1~par-core-1',
      siteA: 'MAD1',
      siteZ: 'DC1',
      provider: null,
      currentState: 'unknown',
      availabilityPct: null,
      grade: 'nodata',
      observedSec: 0,
      upSec: 0,
      downSec: 0,
      flaps: 0,
    }),
  ]

  return {
    window: '30d',
    generatedAt: '2026-12-08T17:00:00Z',
    retentionDays: 31,
    fleet: {
      linkCount: links.length,
      observedLinkCount: 4,
      availabilityPct: 99.37,
      grade: 'poor',
      meetingFourNines: 1,
      flappingLinks: 1,
      downLinks: 1,
      maintLinks: 1,
      totalFlaps: 7,
      worstLinkId: 'cid:CID-DOWN',
    },
    carriers: [
      {
        provider: 'Lumen',
        linkCount: 2,
        availabilityPct: 98.76,
        grade: 'critical',
        meetingFourNines: 0,
        totalFlaps: 7,
        totalDownSec: 63_000,
      },
      {
        provider: 'Zayo',
        linkCount: 1,
        availabilityPct: 99.95,
        grade: 'three-nines',
        meetingFourNines: 0,
        totalFlaps: 0,
        totalDownSec: 0,
      },
      {
        provider: 'Telia',
        linkCount: 1,
        availabilityPct: 100,
        grade: 'four-nines',
        meetingFourNines: 1,
        totalFlaps: 0,
        totalDownSec: 0,
      },
      {
        provider: 'Unknown',
        linkCount: 1,
        availabilityPct: null,
        grade: 'nodata',
        meetingFourNines: 0,
        totalFlaps: 0,
        totalDownSec: 0,
      },
    ],
    links,
    ...overrides,
  }
}

function findButtons(node: ReactNode, out: ReactElement<{ onClick?: () => void; [key: string]: unknown }>[] = []) {
  if (Array.isArray(node)) {
    for (const child of node) findButtons(child, out)
    return out
  }
  if (!isValidElement(node)) return out
  const el = node as ReactElement<{ children?: ReactNode; onClick?: () => void; [key: string]: unknown }>
  if (el.type === 'button') out.push(el)
  if (el.props?.children !== undefined) findButtons(el.props.children, out)
  return out
}

describe('ReliabilityScorecardTab', () => {
  test('test_filterAndSortReliabilityRows_defaultsWorstFirstAndFiltersByCarrierAndFlapping', () => {
    const resp = makeReliabilityResponse()
    const links = [
      ...resp.links,
      makeLink({
        id: 'cid:CID-TIE-HIGHFLAP',
        cid: 'CID-TIE-HIGHFLAP',
        provider: 'Lumen',
        availabilityPct: 99.42,
        grade: 'poor',
        flaps: 8,
        downSec: 15_000,
      }),
    ]

    // Default worst-first: lowest availabilityPct first, null last, tie-break highest flaps then id
    const sorted = filterAndSortReliabilityRows(links, 'all', null, '', 'availability', 'asc')
    expect(sorted.map((l) => l.id)).toEqual([
      'cid:CID-DOWN',
      'cid:CID-TIE-HIGHFLAP',
      'cid:CID-FLAP',
      'cid:CID-MAINT',
      'cid:CID-GOOD',
      'cid:CID-NODATA',
    ])

    // Descending availability still puts null last
    const desc = filterAndSortReliabilityRows(links, 'all', null, '', 'availability', 'desc')
    expect(desc[0]?.id).toBe('cid:CID-GOOD')
    expect(desc[desc.length - 1]?.id).toBe('cid:CID-NODATA')

    // Carrier filter (including Unknown for provider === null)
    expect(
      filterAndSortReliabilityRows(links, 'all', 'Lumen', '', 'availability', 'asc').map((l) => l.id),
    ).toEqual(['cid:CID-DOWN', 'cid:CID-TIE-HIGHFLAP', 'cid:CID-FLAP'])
    expect(
      filterAndSortReliabilityRows(links, 'all', 'Unknown', '', 'availability', 'asc').map((l) => l.id),
    ).toEqual(['cid:CID-NODATA'])

    // Flapping filter (>= 3 flaps)
    expect(
      filterAndSortReliabilityRows(links, 'flapping', null, '', 'availability', 'asc').map((l) => l.id),
    ).toEqual(['cid:CID-TIE-HIGHFLAP', 'cid:CID-FLAP'])

    // Below-SLA, down, maint filters
    expect(
      filterAndSortReliabilityRows(links, 'below-sla', null, '', 'availability', 'asc').map((l) => l.id),
    ).toEqual(['cid:CID-DOWN', 'cid:CID-TIE-HIGHFLAP', 'cid:CID-FLAP', 'cid:CID-MAINT'])
    expect(
      filterAndSortReliabilityRows(links, 'down', null, '', 'availability', 'asc').map((l) => l.id),
    ).toEqual(['cid:CID-DOWN'])
    expect(
      filterAndSortReliabilityRows(links, 'maint', null, '', 'availability', 'asc').map((l) => l.id),
    ).toEqual(['cid:CID-MAINT'])

    // Case-insensitive search across cid, site, provider, router, and port
    expect(
      filterAndSortReliabilityRows(links, 'all', null, 'et-0/0/9', 'availability', 'asc').map((l) => l.id),
    ).toEqual(['cid:CID-FLAP'])
    expect(
      filterAndSortReliabilityRows(links, 'all', null, 'fra-core-2', 'availability', 'asc').map((l) => l.id),
    ).toEqual(['cid:CID-FLAP'])
    expect(
      filterAndSortReliabilityRows(links, 'all', null, 'zayo', 'availability', 'asc').map((l) => l.id),
    ).toEqual(['cid:CID-MAINT'])
  })

  test('test_ReliabilityScorecardTab_rendersKpisCarrierRollupsAndFiresLocateCallback', () => {
    const resp = makeReliabilityResponse()
    const onLocateLink = vi.fn()
    const onWindowChange = vi.fn()

    const html = renderToStaticMarkup(
      createElement(ReliabilityScorecardTab, {
        reliability: resp,
        isLoading: false,
        window: '30d',
        onWindowChange,
        onLocateLink,
      }),
    )

    // Fleet KPI cards
    expect(html).toContain('Fleet Uptime')
    expect(html).toContain('99.37%')
    expect(html).toContain('Meeting 99.99% SLA')
    expect(html).toContain('1 / 4')
    expect(html).toContain('Flapping (≥3)')
    expect(html).toContain('Active Down / Maint')
    expect(html).toContain('Total Flaps')

    // Window switcher
    expect(html).toContain('24h')
    expect(html).toContain('7d')
    expect(html).toContain('30d')

    // Carrier SLA rollup cards
    expect(html).toContain('data-carrier-card="Lumen"')
    expect(html).toContain('data-carrier-card="Telia"')
    expect(html).toContain('data-carrier-card="Zayo"')
    expect(html).toContain('98.76%')

    // Scorecard rows (worst-first order: CID-DOWN before CID-GOOD)
    expect(html.indexOf('CID-DOWN')).toBeLessThan(html.indexOf('CID-GOOD'))
    expect(html).toContain('Locate')

    // Verify Locate button invokes onLocateLink with the exact link record
    const targetLink = resp.links[2]! // CID-DOWN
    const rowTree = ReliabilityScorecardRow({ link: targetLink, onLocateLink })
    const buttons = findButtons(rowTree)
    const locateBtn = buttons.find((b) => b.props['data-locate-link'] === targetLink.id)
    expect(locateBtn).toBeDefined()
    locateBtn?.props.onClick?.()
    expect(onLocateLink).toHaveBeenCalledTimes(1)
    expect(onLocateLink).toHaveBeenCalledWith(targetLink)
  })

  test('test_ReliabilityScorecardTab_filterInput_usesMobileNoZoomAndClampedMinWidth', () => {
    const html = renderToStaticMarkup(
      createElement(ReliabilityScorecardTab, {
        reliability: makeReliabilityResponse(),
        isLoading: false,
        window: '30d',
      }),
    )
    const inputTag = html.match(/<input\b[^>]*aria-label="Filter reliability links"[^>]*>/)?.[0] ?? ''
    expect(inputTag).toContain('class="net3d-mobile-input"')
    expect(inputTag).toContain('min-width:min(180px, 100%)')
  })
})
