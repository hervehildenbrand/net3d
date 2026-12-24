import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Bounds, RackPlacement } from '@net3d/shared'
import type { SiteTelemetrySummary } from '../lib/siteTelemetry'

const { pulsingLineSpy, memoStore, refStore } = vi.hoisted(() => ({
  pulsingLineSpy: vi.fn((_: Record<string, unknown>) => null),
  memoStore: { cursor: 0, entries: [] as Array<{ val: unknown; deps: readonly unknown[] }> },
  refStore: { cursor: 0, refs: [] as Array<{ current: unknown }> },
}))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useRef: <T,>(init: T) => {
      const idx = refStore.cursor++
      if (!refStore.refs[idx]) refStore.refs[idx] = { current: init }
      return refStore.refs[idx] as { current: T }
    },
    useMemo: <T,>(factory: () => T, deps: readonly unknown[]) => {
      const idx = memoStore.cursor++
      const prev = memoStore.entries[idx]
      if (
        prev &&
        prev.deps.length === deps.length &&
        deps.every((d, i) => Object.is(d, prev.deps[i]))
      ) {
        return prev.val as T
      }
      const val = factory()
      memoStore.entries[idx] = { val, deps }
      return val
    },
  }
})

vi.mock('@react-three/drei', () => ({
  Html: () => null,
  Line: () => null,
}))
vi.mock('../store/useAppStore', () => ({
  useAppStore: (sel: (s: Record<string, unknown>) => unknown) =>
    sel({ activeTrace: null, rackPanelOpen: false, toggleRackPanel: vi.fn() }),
}))
vi.mock('./PulsingLine', () => ({
  PulsingLine: pulsingLineSpy,
}))

import { SiteCables } from './cables'

beforeEach(() => {
  pulsingLineSpy.mockClear()
  memoStore.cursor = 0
  memoStore.entries = []
  refStore.cursor = 0
  refStore.refs = []
})

describe('SiteCables static geometry memoization', () => {
  test('test_siteCablesGeometryMemo_telemetryOnlyUpdate_preservesPointsIdentity', () => {
    const placements: RackPlacement[] = [
      { rackId: 'r1', name: 'R1', location: 'Hall A', x: -2, z: 0, width: 0.6, depth: 1.2, height: 2 },
      { rackId: 'r2', name: 'R2', location: 'Hall A', x: 2, z: 0, width: 0.6, depth: 1.2, height: 2 },
    ]
    const bounds: Bounds = { min: { x: -4, y: 0, z: -2 }, max: { x: 4, y: 2, z: 2 } }

    const makeSummary = (bps: number, color: string): SiteTelemetrySummary => ({
      siteName: 'AMS1',
      byRack: new Map(),
      corridors: [],
      dcLinks: [],
      bgpLinks: [],
      internalTrunks: [
        {
          key: 'int:R1|R2',
          rackIdA: 'r1',
          rackIdB: 'r2',
          rackA: 'R1',
          rackB: 'R2',
          locationA: 'Hall A',
          locationB: 'Hall A',
          isCrossRoom: false,
          count: 2,
          speedBucket: '100G',
          medium: 'fiber',
          cableIds: ['c1', 'c2'],
          hasLldp: false,
          abBps: bps,
          baBps: bps,
          peakBps: bps,
          pct: 12,
          stale: false,
          downCount: 0,
          errorRate: 0,
          discardRate: 0,
          color,
          members: [],
          historyTargets: [],
        },
      ],
      totals: {
        rackCount: 2,
        deviceCount: 2,
        activeDeviceCount: 2,
        usedU: 2,
        totalU: 84,
        totalPowerW: 0,
        dcCount: 0,
        dcOutBps: null,
        dcInBps: null,
        dcPeakPct: null,
        dcDownCount: 0,
        dcCritCount: 0,
        dcAlertCount: 0,
        internalTrunkCount: 1,
        internalLinkCount: 2,
        internalBps: bps,
        internalPeakPct: 12,
        internalDownCount: 0,
        internalErrorCount: 0,
        internalDiscardCount: 0,
        bgpScrubActiveCount: 0,
        bgpDownCount: 0,
        bgpAlertCount: 0,
        hasLive: true,
        stale: false,
      },
    })

    const renderWithSummary = (summary: SiteTelemetrySummary) => {
      memoStore.cursor = 0
      refStore.cursor = 0
      renderToStaticMarkup(
        createElement(SiteCables, {
          placements,
          bounds,
          cables: [],
          siteSummary: summary,
          internalLinksVisible: true,
        }),
      )
    }

    renderWithSummary(makeSummary(10e9, '#22c55e'))
    const pts1 = (pulsingLineSpy.mock.calls[0]![0] as { points: unknown }).points

    // 2s live telemetry poll updates bps & color only (brand-new siteSummary object!)
    renderWithSummary(makeSummary(15e9, '#f59e0b'))
    const call2 = pulsingLineSpy.mock.calls[1]![0] as { points: unknown; color: string }
    expect(call2.points).toBe(pts1)
    expect(call2.color).toBe('#f59e0b')
  })
})
