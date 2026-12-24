import type { CircuitLive } from '@net3d/shared'
import { describe, expect, test } from 'vitest'
import type { ArcLine } from '../map/arcLines'
import { lineHealth, severityBadge, summarizeLinks } from './linkHealth'

const mkLine = (key: string, over: Partial<ArcLine> = {}): ArcLine => ({
  key,
  siteA: 'ams',
  siteZ: 'ory',
  title: `${key} title`,
  positions: [[52.37, 4.89], [48.85, 2.35]],
  halves: { a: [[52.37, 4.89]], z: [[48.85, 2.35]], mid: [50.61, 3.62], midIndex: 1, aLabel: [51.5, 4.25], zLabel: [49.7, 2.98] },
  paths: { whole: [[[52.37, 4.89], [48.85, 2.35]]], a: [], z: [] },
  weight: 3,
  opacity: 0.75,
  circuits: [],
  cids: [],
  dashed: false,
  stale: false,
  rows: [],
  ends: [],
  metric: null,
  ...over,
})
const circuit = (cid: string, commitRate: number | null) => ({
  id: cid,
  cid,
  provider: 'Telia',
  status: 'active',
  commitRate,
  siteA: 'ams',
  siteZ: 'ory',
  description: null,
})

describe('lineHealth', () => {
  test('test_lineHealth_asymmetricMetric_warnWithAlert', () => {
    const h = lineHealth(mkLine('x', { isisAsymmetric: true, metric: { a: 100, z: 10 } }), undefined)
    expect(h.severity).toBe('warn')
    expect(h.alerts.some((a) => a.includes('Asymmetric IS-IS metric'))).toBe(true)
    expect(h.down).toBe(false)
  })

  test('test_lineHealth_igpDown_critAndDown', () => {
    const h = lineHealth(mkLine('x', { igpDown: true }), undefined)
    expect(h).toEqual({ severity: 'crit', alerts: ['IGP adjacency DOWN'], down: true })
  })

  test('test_lineHealth_circuitHealthAlerts_mergedWithoutDuplicates', () => {
    const live = new Map<string, CircuitLive>([
      ['C1', { pct: 1, bps: 1, stale: false, health: { severity: 'warn', mtuMismatch: false, alerts: ['A', 'B'], ends: [] } }],
      ['C2', { pct: 1, bps: 1, stale: false, health: { severity: 'ok', mtuMismatch: false, alerts: ['B'], ends: [] } }],
    ])
    const h = lineHealth(mkLine('x', { cids: ['C1', 'C2'] }), live)
    expect(h.severity).toBe('warn')
    expect(h.alerts).toEqual(['A', 'B'])
  })
})

describe('severityBadge', () => {
  test('test_severityBadge_eachSeverity_label', () => {
    expect(severityBadge('crit').label).toBe('ALERT')
    expect(severityBadge('warn').label).toBe('WARN')
    expect(severityBadge('ok').label).toBe('HEALTHY')
  })
})

describe('summarizeLinks', () => {
  test('test_summarizeLinks_twoLinesOneDown_countsAndWorst', () => {
    const s = summarizeLinks([mkLine('a'), mkLine('b', { igpDown: true })], undefined)
    expect(s.count).toBe(2)
    expect(s.down).toBe(1)
    expect(s.worst).toBe('crit')
  })

  test('test_summarizeLinks_noLiveNoCommit_nullCapacityAndPeak', () => {
    const s = summarizeLinks([mkLine('a', { circuits: [circuit('C1', null)], cids: ['C1'] }), mkLine('b')], undefined)
    expect(s.capacityBps).toBeNull()
    expect(s.peakPct).toBeNull()
    expect(s.worst).toBe('ok')
  })

  test('test_summarizeLinks_commitAndLive_sumsCapacityAndTakesPeak', () => {
    const live = new Map<string, CircuitLive>([
      ['C1', { pct: 30, bps: 3e10, stale: false, dirs: { ams: { bps: 3e10, pct: 30 }, ory: { bps: 1e9, pct: 1 } } }],
      ['C2', { pct: 55, bps: 5.5e9, stale: false, dirs: { ams: { bps: 1e9, pct: 10 }, ory: { bps: 5.5e9, pct: 55 } } }],
    ])
    const s = summarizeLinks(
      [
        mkLine('a', { circuits: [circuit('C1', 100_000_000)], cids: ['C1'] }),
        mkLine('b', { circuits: [circuit('C2', 10_000_000)], cids: ['C2'] }),
      ],
      live,
    )
    expect(s.capacityBps).toBe(110_000_000_000)
    expect(s.peakPct).toBe(55)
  })
})
