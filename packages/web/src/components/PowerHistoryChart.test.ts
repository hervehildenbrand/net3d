import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import type { PowerHistoryResponse } from '@net3d/shared'
import { PowerHistoryChartView } from './PowerHistoryChart'

describe('PowerHistoryChartView', () => {
  test('test_PowerHistoryChartView_withPoints_rendersSvgPolylineAndStats', () => {
    const data: PowerHistoryResponse = {
      available: true,
      range: '24h',
      stepSec: 300,
      points: [
        [1700000000, 1400],
        [1700000300, 1550],
        [1700000600, 1500],
      ],
      stats: { min: 1400, avg: 1483.3, p95: 1550, max: 1550, last: 1500 },
    }
    const html = renderToStaticMarkup(
      createElement(PowerHistoryChartView, {
        range: '24h',
        onRangeChange: () => {},
        data,
        isLoading: false,
        isError: false,
      }),
    )
    expect(html).toContain('<polyline')
    expect(html).toContain('1.40 kW')
    expect(html).toContain('1.55 kW')
    expect(html).toContain('avg')
    expect(html).toContain('p95')
  })

  test('test_PowerHistoryChartView_emptyOrUnavailable_rendersFallbackMessage', () => {
    const html = renderToStaticMarkup(
      createElement(PowerHistoryChartView, {
        range: '24h',
        onRangeChange: () => {},
        data: {
          available: false,
          range: '24h',
          stepSec: 300,
          points: [],
          stats: { min: null, avg: null, p95: null, max: null, last: null },
        },
        isLoading: false,
        isError: false,
      }),
    )
    expect(html).toContain('No power history')
  })

  test('test_powerHistoryChart_rangeSwitchFetching_keepsPreviousSvgAtDimmedOpacity', () => {
    const data: PowerHistoryResponse = {
      available: true,
      range: '24h',
      stepSec: 300,
      points: [
        [1700000000, 1400],
        [1700000300, 1550],
      ],
      stats: { min: 1400, avg: 1475, p95: 1550, max: 1550, last: 1550 },
    }
    const html = renderToStaticMarkup(
      createElement(PowerHistoryChartView, {
        range: '7d',
        onRangeChange: () => {},
        data,
        isLoading: true,
        isFetching: true,
        isError: false,
      }),
    )
    expect(html).toContain('<polyline')
    expect(html).not.toContain('Loading power history')
    expect(html).toContain('opacity:0.65')
  })
})
