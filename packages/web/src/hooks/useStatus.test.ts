import { afterEach, describe, expect, test, vi } from 'vitest'
import { statusSummaryQueryOptions, systemStatusQueryOptions } from './useStatus'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useStatus query options', () => {
  test('test_statusSummaryQueryOptions_fetchesSummaryEndpoint_withoutTouchingFullStatus', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        overall: 'healthy',
        checkedAt: '2026-12-06T22:00:00Z',
        collector: { configured: true, reachable: true, version: 'v0.2.0', devicesTotal: 10, devicesLive: 10, devicesStale: 0, devicesUnknown: 0, healthLatencyMs: 2 },
        sot: { backend: 'netbox', reachable: true, version: '3.7.8', indexedSites: 2, totalSites: 2, indexedDevices: 10, napalmAvailable: true },
        prometheus: { configured: true, powerTelemetryAvailable: true },
      }),
    )

    const opts = statusSummaryQueryOptions('netbox')
    expect(opts.queryKey).toEqual(['status', 'summary', 'netbox'])
    expect(opts.refetchInterval).toBe(30_000)

    const data = await opts.queryFn()
    expect(fetchSpy).toHaveBeenCalledWith('/api/status/summary')
    expect(data.overall).toBe('healthy')
  })

  test('test_systemStatusQueryOptions_closedPage_disablesQueryAndPolling', () => {
    const closed = systemStatusQueryOptions('netbox', false, true)
    expect(closed.enabled).toBe(false)
    expect(closed.refetchInterval).toBe(false)

    const openAuto = systemStatusQueryOptions('netbox', true, true)
    expect(openAuto.enabled).toBe(true)
    const intervalFn = openAuto.refetchInterval as (query: { state: { data?: unknown } }) => number | false
    expect(typeof intervalFn).toBe('function')
    expect(intervalFn({ state: { data: undefined } })).toBe(15_000)
    expect(
      intervalFn({
        state: {
          data: {
            collector: { configured: true, reachable: true },
            collectorPerf: { available: false, unavailableReason: 'Collecting /metrics…' },
          },
        },
      }),
    ).toBe(3_000)

    const openManual = systemStatusQueryOptions('netbox', true, false)
    expect(openManual.enabled).toBe(true)
    const manualFn = openManual.refetchInterval as (query: { state: { data?: unknown } }) => number | false
    expect(manualFn({ state: { data: undefined } })).toBe(false)
    expect(
      manualFn({
        state: {
          data: {
            collector: { configured: true, reachable: true },
            collectorPerf: { available: false, unavailableReason: 'Collecting /metrics…' },
          },
        },
      }),
    ).toBe(3_000)
  })

  test('test_systemStatusQueryOptions_nonOkResponse_throwsError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('fail', { status: 503 }))
    const opts = systemStatusQueryOptions('netbox', true, true)
    await expect(opts.queryFn()).rejects.toThrow('HTTP 503')
  })
})
