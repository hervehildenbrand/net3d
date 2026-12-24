import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import type { OutageInterval, TrafficHistoryResponse } from '@net3d/shared'
import { TrafficHistoryChart } from './TrafficHistoryChart'

const SAMPLE_DATA: TrafficHistoryResponse = {
  available: true,
  range: '24h',
  stepSec: 300,
  source: 'netstatex',
  points: [
    [1700000000, 1_500_000_000, 2_200_000_000],
    [1700000300, 3_000_000_000, 4_100_000_000],
    [1700000600, 2_000_000_000, 3_500_000_000],
  ],
  rxStats: { last: 2_000_000_000, avg: 2_166_666_667, p95: 3_000_000_000, max: 3_000_000_000 },
  txStats: { last: 3_500_000_000, avg: 3_266_666_667, p95: 4_100_000_000, max: 4_100_000_000 },
  resolvedFrom: 'lf411:ethernet11',
  errors: {
    points: [
      [1700000000, 0, 0, 0.2, 0],
      [1700000300, 0.1, 0, 0, 0],
    ],
    totals: { inErr: 30, outErr: 0, inDisc: 60, outDisc: 0 },
  },
}

const NOOP = () => {}

describe('TrafficHistoryChart', () => {
  test('test_TrafficHistoryChart_renders_svg_ranges_stats_and_error_subchart', () => {
    const html = renderToStaticMarkup(
      createElement(TrafficHistoryChart, {
        data: SAMPLE_DATA,
        isLoading: false,
        isFetching: false,
        isError: false,
        range: '24h',
        onRangeChange: NOOP,
        includeErrors: true,
        onToggleErrors: NOOP,
        capacityBps: 10_000_000_000,
      }),
    )
    expect(html).toContain('<svg')
    expect(html).toContain('1h')
    expect(html).toContain('24h')
    expect(html).toContain('30d')
    expect(html).toContain('95th')
    expect(html).toContain('Peak')
    expect(html).toContain('via peer lf411:ethernet11')
    expect(html).toContain('NetStateX')
    expect(html).toContain('30 err')
    expect(html).toContain('60 disc')
  })

  test('test_TrafficHistoryChart_renders_unavailable_and_error_states', () => {
    const unavail = renderToStaticMarkup(
      createElement(TrafficHistoryChart, {
        data: { ...SAMPLE_DATA, available: false, points: [], source: null },
        isLoading: false,
        isFetching: false,
        isError: false,
        range: '24h',
        onRangeChange: NOOP,
        includeErrors: false,
        onToggleErrors: NOOP,
      }),
    )
    expect(unavail).toContain('No historical telemetry')

    const errHtml = renderToStaticMarkup(
      createElement(TrafficHistoryChart, {
        data: undefined,
        isLoading: false,
        isFetching: false,
        isError: true,
        onRetry: NOOP,
        range: '24h',
        onRangeChange: NOOP,
        includeErrors: false,
        onToggleErrors: NOOP,
      }),
    )
    expect(errHtml).toContain('Retry')
  })

  test('test_TrafficHistoryChart_refreshFailsWithDataShown_saysSo', () => {
    const render = (isError: boolean, isFetching: boolean) =>
      renderToStaticMarkup(
        createElement(TrafficHistoryChart, {
          data: SAMPLE_DATA, isLoading: false, isFetching, isError, range: '24h', onRangeChange: NOOP,
          includeErrors: false, onToggleErrors: NOOP,
        }),
      )
    expect(render(true, false)).toContain('refresh failed')
    expect(render(true, false)).toContain('<svg')
    expect(render(true, true)).not.toContain('refresh failed') // trying again
    expect(render(false, false)).not.toContain('refresh failed')
  })

  test('test_TrafficHistoryChart_rendersClippedIsisOutageBandsAndLegendWhenProvided', () => {
    // SAMPLE_DATA time domain is [1700000000, 1700000600] (600s across plotW=304 starting at PAD_L=48)
    const bands: OutageInterval[] = [
      // Clamped on left: [1699999500, 1700000150] -> [1700000000, 1700000150] => x=48, w=76
      { startSec: 1699999500, endSec: 1700000150, kind: 'down' },
      // Clamped on right: [1700000450, 1700001000] -> [1700000450, 1700000600] => x=276, w=76
      { startSec: 1700000450, endSec: 1700001000, kind: 'maint' },
      // Completely outside domain (must be skipped)
      { startSec: 1699000000, endSec: 1699000300, kind: 'down' },
      { startSec: 1700100000, endSec: 1700100300, kind: 'maint' },
    ]

    const html = renderToStaticMarkup(
      createElement(TrafficHistoryChart, {
        data: SAMPLE_DATA,
        isLoading: false,
        isFetching: false,
        isError: false,
        range: '24h',
        onRangeChange: NOOP,
        includeErrors: false,
        onToggleErrors: NOOP,
        outageBands: bands,
      }),
    )

    const downRects = html.match(/<rect[^>]*data-outage-kind="down"[^>]*>/g) ?? []
    const maintRects = html.match(/<rect[^>]*data-outage-kind="maint"[^>]*>/g) ?? []
    expect(downRects).toHaveLength(1)
    expect(maintRects).toHaveLength(1)
    expect(downRects[0]).toContain('x="48"')
    expect(downRects[0]).toContain('width="76"')
    expect(maintRects[0]).toContain('x="276"')
    expect(maintRects[0]).toContain('width="76"')

    // Outage bands render behind RX/TX curves
    const firstBandIdx = html.indexOf('data-outage-kind="down"')
    const firstPathIdx = html.indexOf('<path ')
    expect(firstBandIdx).toBeGreaterThan(-1)
    expect(firstPathIdx).toBeGreaterThan(firstBandIdx)

    // Compact legend tags shown when visible bands exist
    expect(html).toContain('■ IS-IS DOWN')
    expect(html).toContain('■ MAINT')

    // No bands or out-of-range-only bands omit rects and legend
    const noBandsHtml = renderToStaticMarkup(
      createElement(TrafficHistoryChart, {
        data: SAMPLE_DATA,
        isLoading: false,
        isFetching: false,
        isError: false,
        range: '24h',
        onRangeChange: NOOP,
        includeErrors: false,
        onToggleErrors: NOOP,
        outageBands: [{ startSec: 1699000000, endSec: 1699000300, kind: 'down' }],
      }),
    )
    expect(noBandsHtml).not.toContain('data-outage-kind=')
    expect(noBandsHtml).not.toContain('■ IS-IS DOWN')
  })
})
