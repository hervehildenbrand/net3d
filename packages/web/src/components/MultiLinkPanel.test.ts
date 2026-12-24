import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { CircuitLive } from '@net3d/shared'
import { expect, test, vi } from 'vitest'
import type { ArcLine } from '../map/arcLines'
import { MultiLinkPanel } from './MultiLinkPanel'

const mkLine = (key: string, siteA: string, siteZ: string, cid: string, over: Partial<ArcLine> = {}): ArcLine => ({
  key,
  siteA,
  siteZ,
  title: `${siteA}-core-1 ↔ ${siteZ}-core-1`,
  positions: [[52.37, 4.89], [48.85, 2.35]],
  halves: { a: [[52.37, 4.89]], z: [[48.85, 2.35]], mid: [50.61, 3.62], midIndex: 1, aLabel: [51.5, 4.25], zLabel: [49.7, 2.98] },
  paths: { whole: [[[52.37, 4.89], [48.85, 2.35]]], a: [], z: [] },
  weight: 3,
  opacity: 0.75,
  circuits: [{ id: cid, cid, provider: 'Telia', status: 'active', commitRate: 100_000_000, siteA, siteZ, description: null }],
  cids: [cid],
  dashed: false,
  stale: false,
  rows: [],
  ends: [],
  metric: null,
  ...over,
})
const LINES = [
  mkLine('ams~ory', 'ams', 'ory', 'C1', { metric: { a: 100, z: 10 }, isisAsymmetric: true }),
  mkLine('ams~fra', 'ams', 'fra', 'C2'),
]
const render = (live: Map<string, CircuitLive> | undefined, lines: readonly ArcLine[] = LINES) =>
  renderToStaticMarkup(createElement(MultiLinkPanel, { lines, live, onInspect: vi.fn(), onRemove: vi.fn(), onClear: vi.fn() }))
const count = (html: string, s: string) => html.split(s).length - 1

test('test_MultiLinkPanel_twoLines_rendersCountSummaryAndBothCards', () => {
  const html = render(undefined)
  expect(html).toContain('aria-label="Selected links"')
  expect(html).toContain('2 LINKS SELECTED')
  expect(html).toContain('aria-label="Clear selection"')
  expect(html).toContain('ams-core-1 ↔ ory-core-1')
  expect(html).toContain('ams-core-1 ↔ fra-core-1')
  expect(count(html, 'Details →')).toBe(2)
  expect(count(html, '>Remove<')).toBe(2)
  expect(html).toContain('Total capacity')
  expect(html).toContain('200 Gbps')
  expect(html).toContain('100 / 10') // IS-IS metric a / z
  expect(html).toContain('Asymmetric IS-IS metric') // first alert
  expect(html).toContain('Telia')
})

test('test_MultiLinkPanel_noLive_hidesPeakUtilisation', () => {
  const html = render(undefined)
  expect(html).not.toContain('Peak utilisation')
})

test('test_MultiLinkPanel_withLive_showsDirectionalRatesAndPeak', () => {
  const live = new Map<string, CircuitLive>([
    ['C1', { pct: 30, bps: 3e10, stale: false, dirs: { ams: { bps: 3e10, pct: 30 }, ory: { bps: 1e9, pct: 1 } } }],
  ])
  const html = render(live)
  expect(html).toContain('Peak utilisation')
  expect(html).toContain('ams → ory')
  expect(html).toContain('ory → ams')
  expect(html).toContain('30%')
})
