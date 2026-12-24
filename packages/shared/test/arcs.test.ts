import { describe, expect, test } from 'vitest'
import { groupCircuitsBySitePair } from '../src/circuits'

describe('groupCircuitsBySitePair', () => {
  const detail = { commitRate: null, status: 'active', description: null }
  const circuits = [
    { id: '1', cid: 'c1', provider: 'acme', siteA: 'fra1', siteZ: 'dc1', ...detail },
    { id: '2', cid: 'c2', provider: 'acme', siteA: 'dc1', siteZ: 'fra1', ...detail }, // reversed = same pair
    { id: '3', cid: 'c3', provider: 'x', siteA: 'ams', siteZ: 'agp', ...detail },
    { id: '4', cid: 'c4', provider: 'x', siteA: 'lon', siteZ: 'lon', ...detail }, // same-site: dropped
  ]

  test('groups regardless of A/Z direction', () => {
    const groups = groupCircuitsBySitePair(circuits)
    const pa = groups.find((g) => g.siteA === 'dc1' && g.siteZ === 'fra1')
    expect(pa?.count).toBe(2)
    expect(pa?.circuitIds).toEqual(['1', '2'])
  })

  test('drops same-site circuits and keeps distinct pairs separate', () => {
    const groups = groupCircuitsBySitePair(circuits)
    expect(groups).toHaveLength(2)
    expect(groups.map((g) => `${g.siteA}|${g.siteZ}`)).toContain('agp|ams')
  })

  test('pair key is sorted alphabetically for stability', () => {
    const groups = groupCircuitsBySitePair(circuits)
    for (const g of groups) expect(g.siteA < g.siteZ).toBe(true)
  })
})
