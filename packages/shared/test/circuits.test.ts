import { describe, expect, test } from 'vitest'
import { groupCircuitsBySitePair, projectRouteSources, type SiteCircuit, validRouteSource } from '../src/circuits'

describe('validRouteSource', () => {
  test('test_validRouteSource_wrongCountOrOverlap_rejects', () => {
    const gap = { start: 1, end: 2, kind: 'gap' }
    const s = { pointCount: 4, inferred: [gap], ambiguous: false }
    expect(validRouteSource(s, 4)).toBe(true)
    expect(validRouteSource(s, 3)).toBe(false)
    expect(validRouteSource({ ...s, inferred: [gap, gap] }, 4)).toBe(false)
    expect(validRouteSource({ ...s, inferred: [] }, 4)).toBe(true)
  })

  const first = { start: 0, end: 1, kind: 'site' }
  const last = { start: 2, end: 3, kind: 'site' }
  const source = { pointCount: 4, ambiguous: true, inferred: [first, { start: 1, end: 2, kind: 'gap' }, last] }
  test('accepts adjacent runs of different kinds and site connections at either endpoint', () => {
    expect(validRouteSource(source, 4)).toBe(true)
  })

  test.each(['gap', 'site'])('rejects adjacent %s runs', (kind) => {
    const inferred = [{ start: 0, end: 1, kind }, { start: 1, end: 2, kind }]
    expect(validRouteSource({ pointCount: 3, ambiguous: false, inferred }, 3)).toBe(false)
  })

  test.each(['gap', 'site'])('accepts %s runs separated by a documented edge', (kind) => {
    const inferred = [{ start: 0, end: 1, kind }, { start: 2, end: 3, kind }]
    expect(validRouteSource({ ...source, inferred }, 4)).toBe(true)
  })

  test.each([
    null, 'invalid', {}, { ...source, ambiguous: 1 }, { ...source, pointCount: '4' },
    { ...source, inferred: null }, { ...source, inferred: [null] },
    { ...source, inferred: [last, first] },
    { ...source, inferred: [{ ...first, kind: 'unknown' }] },
    { ...source, inferred: [{ start: 1, end: 2, kind: 'site' }] },
    { ...source, inferred: [{ start: 1.5, end: 2, kind: 'gap' }] },
    { ...source, inferred: [{ start: 1, end: 2.5, kind: 'gap' }] },
    { ...source, inferred: [{ ...first, start: -1 }] },
    { ...source, inferred: [{ ...last, end: 4 }] },
    { ...source, inferred: [{ ...first, end: 0 }] },
    { ...source, inferred: [{ start: 2, end: 1, kind: 'gap' }] },
  ])('rejects malformed source %j', (value) => {
    expect(validRouteSource(value, 4)).toBe(false)
  })

  test('requires an integer point count with at least one edge', () => {
    for (const pointCount of [1, 2.5]) {
      expect(validRouteSource({ pointCount, inferred: [], ambiguous: false }, pointCount)).toBe(false)
    }
  })
})

test('projectRouteSources omits invalid maps and orphan entries', () => {
  const routes = { '0': [[0, 0], [1, 1]] as [number, number][] }
  const s = { pointCount: 2, inferred: [], ambiguous: false }
  for (const value of [undefined, null, [s], { orphan: s }, { '0': { ...s, pointCount: 3 } }]) {
    expect(projectRouteSources(routes, value)).toBeUndefined()
  }
})

function circuit(over: Partial<SiteCircuit>): SiteCircuit {
  return {
    id: '1',
    cid: 'CID-1',
    provider: 'Lumen',
    siteA: 'AMS1',
    siteZ: 'FRA1',
    commitRate: null,
    status: 'active',
    description: null,
    ...over,
  }
}

describe('groupCircuitsBySitePair', () => {
  test('groups by undirected site pair and counts members', () => {
    const groups = groupCircuitsBySitePair([
      circuit({ id: '1', siteA: 'FRA1', siteZ: 'AMS1' }),
      circuit({ id: '2', siteA: 'AMS1', siteZ: 'FRA1' }),
      circuit({ id: '3', siteA: 'AMS1', siteZ: 'LHR1' }),
    ])
    expect(groups).toHaveLength(2)
    const amsFra = groups.find((g) => g.siteZ === 'FRA1')!
    expect(amsFra.siteA).toBe('AMS1')
    expect(amsFra.count).toBe(2)
    expect(amsFra.circuitIds).toEqual(['1', '2'])
  })

  test('drops circuits that are not active (only live links are drawn)', () => {
    const groups = groupCircuitsBySitePair([
      circuit({ id: '1', status: 'active' }),
      circuit({ id: '2', status: 'provisioning' }),
      circuit({ id: '3', status: 'decommissioned' }),
    ])
    expect(groups.map((g) => g.circuitIds)).toEqual([['1']])
  })

  test('drops same-site circuits', () => {
    expect(groupCircuitsBySitePair([circuit({ siteA: 'AMS1', siteZ: 'AMS1' })])).toHaveLength(0)
  })

  test('carries the member circuits for tooltips', () => {
    const a = circuit({ id: '1', cid: 'LUMEN-001', commitRate: 100_000_000 })
    const b = circuit({ id: '2', cid: 'COLT-002', commitRate: 400_000_000 })
    const [group] = groupCircuitsBySitePair([a, b])
    expect(group!.circuits.map((c) => c.cid)).toEqual(['LUMEN-001', 'COLT-002'])
  })

  test('exposes the max commit rate of the pair for line sizing', () => {
    const [group] = groupCircuitsBySitePair([
      circuit({ id: '1', commitRate: 10_000_000 }),
      circuit({ id: '2', commitRate: 400_000_000 }),
      circuit({ id: '3', commitRate: null }),
    ])
    expect(group!.maxCommitRate).toBe(400_000_000)
  })

  test('maxCommitRate is null when no member documents a rate', () => {
    const [group] = groupCircuitsBySitePair([circuit({ commitRate: null })])
    expect(group!.maxCommitRate).toBeNull()
  })
})
