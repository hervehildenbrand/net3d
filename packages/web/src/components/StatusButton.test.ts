import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import type { StatusSummaryResponse } from '@net3d/shared'
import { formatStatusPillState, StatusButton } from './StatusButton'

function makeSummary(overrides: Partial<StatusSummaryResponse> = {}): StatusSummaryResponse {
  return {
    overall: 'healthy',
    checkedAt: '2026-12-06T22:00:00Z',
    collector: {
      configured: true,
      reachable: true,
      version: 'v0.2.0-81',
      devicesTotal: 486,
      devicesLive: 486,
      devicesStale: 0,
      devicesUnknown: 0,
      healthLatencyMs: 2,
    },
    sot: {
      backend: 'netbox',
      reachable: true,
      version: '3.7.8',
      indexedSites: 28,
      totalSites: 28,
      indexedDevices: 486,
      napalmAvailable: true,
    },
    prometheus: { configured: true, powerTelemetryAvailable: true },
    ...overrides,
  }
}

describe('StatusButton', () => {
  test('test_formatStatusPillState_allOverallStates_returnsHonestDotAndLabel', () => {
    const healthy = formatStatusPillState(makeSummary(), false, false)
    expect(healthy.dotColor).toBe('#16a34a')
    expect(healthy.detail).toBe('486/486 live')

    const degraded = formatStatusPillState(
      makeSummary({
        overall: 'degraded',
        collector: { ...makeSummary().collector, devicesLive: 482, devicesStale: 4 },
      }),
      false,
      false,
    )
    expect(degraded.dotColor).toBe('#d97706')
    expect(degraded.detail).toBe('482/486 live')

    const unreachable = formatStatusPillState(
      makeSummary({
        overall: 'unreachable',
        collector: { ...makeSummary().collector, reachable: false, devicesTotal: 0, devicesLive: 0 },
      }),
      false,
      false,
    )
    expect(unreachable.dotColor).toBe('#dc2626')
    expect(unreachable.detail).toBe('collector down')

    const disabled = formatStatusPillState(
      makeSummary({
        overall: 'disabled',
        collector: { ...makeSummary().collector, configured: false, reachable: false, devicesTotal: 0, devicesLive: 0 },
      }),
      false,
      false,
    )
    expect(disabled.dotColor).toBe('#64748b')
    expect(disabled.detail).toBe('collector off')

    const errored = formatStatusPillState(undefined, false, true)
    expect(errored.dotColor).toBe('#dc2626')
    expect(errored.detail).toBe('unreachable')
  })

  test('test_StatusButton_rendersCompactPill_withoutBackendOrGithubIcons', () => {
    const html = renderToStaticMarkup(
      createElement(StatusButton, {
        summary: makeSummary({
          overall: 'degraded',
          collector: { ...makeSummary().collector, devicesLive: 482, devicesStale: 4 },
        }),
        isLoading: false,
        isError: false,
        onOpen: () => {},
      }),
    )
    expect(html).toContain('Status')
    expect(html).toContain('482/486 live')
    expect(html).toContain('#d97706')
    expect(html).not.toContain('NetBox')
    expect(html).not.toContain('Infrahub')
    expect(html).not.toContain('github.com')
  })
})
