import { describe, expect, test } from 'vitest'
import type { BackboneLinkReliability, ReliabilityGrade } from '@net3d/shared'
import { theme } from '../theme'
import {
  matchArcLineReliability,
  reliabilityColor,
  reliabilityPillLabel,
} from './reliabilityView'

function makeLink(overrides: Partial<BackboneLinkReliability> & { id: string }): BackboneLinkReliability {
  return {
    cid: null,
    edgeId: 'r-a~r-b',
    siteA: 'AMS1',
    siteZ: 'FRA1',
    provider: 'CarrierA',
    capacityBps: 100_000_000_000,
    ends: [],
    currentState: 'up',
    availabilityPct: 100,
    grade: 'four-nines',
    observedSec: 86_400,
    upSec: 86_400,
    downSec: 0,
    maintSec: 0,
    unknownSec: 0,
    flaps: 0,
    mttrSec: null,
    upSince: '2026-12-01T00:00:00Z',
    lastTransitionAt: null,
    ...overrides,
  }
}

describe('reliabilityView', () => {
  test('test_reliabilityColor_mapsAllGradesToThemeTokens', () => {
    const expected: Record<ReliabilityGrade, string> = {
      'four-nines': theme.reliability.fourNines,
      'three-nines': theme.reliability.threeNines,
      degraded: theme.reliability.degraded,
      poor: theme.reliability.poor,
      critical: theme.reliability.critical,
      nodata: theme.reliability.noData,
    }
    expect(theme.reliability).toEqual({
      fourNines: '#16a34a',
      threeNines: '#0d9488',
      degraded: '#d97706',
      poor: '#ea580c',
      critical: '#dc2626',
      noData: '#94a3b8',
      maint: '#64748b',
    })
    for (const [grade, color] of Object.entries(expected) as [ReliabilityGrade, string][]) {
      expect(reliabilityColor(grade)).toBe(color)
    }
  })

  test('test_reliabilityPillLabel_formatsPctAndAppendsFlapsWhenPositive', () => {
    expect(reliabilityPillLabel({ availabilityPct: 100, flaps: 0 })).toBe('100%')
    expect(reliabilityPillLabel({ availabilityPct: 99.999, flaps: 0 })).toBe('99.99%')
    expect(reliabilityPillLabel({ availabilityPct: 99.92, flaps: 2 })).toBe('99.92% · 2f')
    expect(reliabilityPillLabel({ availabilityPct: null, flaps: 0 })).toBe('—')
    expect(reliabilityPillLabel({ availabilityPct: null, flaps: 1 })).toBe('— · 1f')
  })

  test('test_matchArcLineReliability_physicalCidWinsAndLogicalEdgeRollsUpWorstMember', () => {
    const healthyCid = makeLink({
      id: 'cid:CID-1',
      cid: 'CID-1',
      edgeId: 'ams-core-1~fra-core-1',
      availabilityPct: 100,
      grade: 'four-nines',
      flaps: 0,
      downSec: 0,
    })
    const degradedCid = makeLink({
      id: 'cid:CID-2',
      cid: 'CID-2',
      edgeId: 'ams-core-1~fra-core-1',
      availabilityPct: 99.2,
      grade: 'poor',
      flaps: 4,
      downSec: 691,
    })
    const otherEdge = makeLink({
      id: 'igp:lon-core-1~par-core-1',
      cid: null,
      edgeId: 'lon-core-1~par-core-1',
      availabilityPct: 98.5,
      grade: 'critical',
      flaps: 7,
      downSec: 1200,
    })
    const links = [healthyCid, degradedCid, otherEdge]

    // Physical CID match takes precedence even when edgeNodes also matches a worse parallel circuit
    const cidMatch = matchArcLineReliability(
      { cids: ['CID-1'], edgeNodes: ['ams-core-1', 'fra-core-1'] },
      links,
    )
    expect(cidMatch).not.toBeNull()
    expect(cidMatch!.links.map((l) => l.id)).toEqual(['cid:CID-1'])
    expect(cidMatch!.rollup.availabilityPct).toBe(100)
    expect(cidMatch!.rollup.grade).toBe('four-nines')
    expect(cidMatch!.rollup.flaps).toBe(0)

    // Logical edgeNodes match (reversed order) rolls up all parallel members and reports worst member
    const edgeMatch = matchArcLineReliability(
      { cids: [], edgeNodes: ['fra-core-1', 'ams-core-1'] },
      links,
    )
    expect(edgeMatch).not.toBeNull()
    expect(edgeMatch!.links.map((l) => l.id)).toEqual(['cid:CID-1', 'cid:CID-2'])
    expect(edgeMatch!.rollup.memberCount).toBe(2)
    expect(edgeMatch!.rollup.availabilityPct).toBe(99.2)
    expect(edgeMatch!.rollup.grade).toBe('poor')
    expect(edgeMatch!.rollup.flaps).toBe(4)
    expect(edgeMatch!.rollup.downSec).toBe(691)
    expect(edgeMatch!.rollup.worstLink?.id).toBe('cid:CID-2')

    // Falls back to edgeNodes when cids has no matching link
    const fallbackEdgeMatch = matchArcLineReliability(
      { cids: ['UNKNOWN-CID'], edgeNodes: ['par-core-1', 'lon-core-1'] },
      links,
    )
    expect(fallbackEdgeMatch).not.toBeNull()
    expect(fallbackEdgeMatch!.links.map((l) => l.id)).toEqual(['igp:lon-core-1~par-core-1'])
    expect(fallbackEdgeMatch!.rollup.grade).toBe('critical')

    // Unmatched returns null
    expect(matchArcLineReliability({ cids: ['NOPE'] }, links)).toBeNull()
    expect(matchArcLineReliability({ cids: [], edgeNodes: ['x', 'y'] }, links)).toBeNull()
    expect(matchArcLineReliability({ cids: ['CID-1'] }, [])).toBeNull()
  })
})
