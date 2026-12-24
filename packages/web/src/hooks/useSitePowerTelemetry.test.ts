import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { shouldPollSitePower, sitePowerTelemetryQueryOptions } from './useSitePowerTelemetry'
import { powerHistoryQueryOptions } from './usePowerHistory'

afterEach(() => vi.unstubAllGlobals())

test('test_shouldPollSitePower_waitsForSiteDetailAndPhysicalLevel', () => {
  expect(
    shouldPollSitePower({ level: 'site', logical: false, powerTelemetryAvailable: true, hasSiteDetail: false }),
  ).toBe(false)
  expect(
    shouldPollSitePower({ level: 'site', logical: false, powerTelemetryAvailable: true, hasSiteDetail: true }),
  ).toBe(true)
  expect(
    shouldPollSitePower({ level: 'rack', logical: false, powerTelemetryAvailable: true, hasSiteDetail: true }),
  ).toBe(true)
  expect(
    shouldPollSitePower({ level: 'site', logical: true, powerTelemetryAvailable: true, hasSiteDetail: true }),
  ).toBe(false)
  expect(
    shouldPollSitePower({ level: 'map', logical: false, powerTelemetryAvailable: true, hasSiteDetail: true }),
  ).toBe(false)
})

test('test_sitePowerTelemetryQueryOptions_fetchesSiteUrlAndPollsOnlyWhenPopulated', async () => {
  const payload = {
    site: 'dc1',
    collectedAt: '2026-12-04T21:00:00.000Z',
    totalPowerW: 143000,
    legAW: 72000,
    legBW: 71000,
    imbalance: 0.007,
    monitoredRackCount: 42,
    pduCount: 132,
    measuredDeviceCount: 96,
    racks: {},
    pdus: {},
    devices: {},
  }
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)

  const client = new QueryClient()
  const opts = sitePowerTelemetryQueryOptions('netbox', 'dc1')
  const data = await client.fetchQuery(opts)
  expect(fetchMock).toHaveBeenCalledWith('/api/telemetry/sites/dc1/power', expect.any(Object))
  expect(data.pduCount).toBe(132)

  const interval = opts.refetchInterval as (q: { state: { data?: typeof payload } }) => number | false
  expect(interval({ state: { data: payload } })).toBe(60_000)
  expect(interval({ state: { data: { ...payload, pduCount: 0, measuredDeviceCount: 0 } } })).toBe(false)
  client.clear()
})

test('test_powerHistoryQueryOptions_encodesScopeSiteTargetAndRange', async () => {
  const payload = {
    available: true,
    range: '24h',
    stepSec: 300,
    points: [[1700000000, 1432]],
    stats: { min: 1432, avg: 1432, p95: 1432, max: 1432, last: 1432 },
  }
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)

  const client = new QueryClient()
  const opts = powerHistoryQueryOptions('netbox', { scope: 'pdu', site: 'dc1', target: 'pdu401', range: '24h' })
  const data = await client.fetchQuery(opts)
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/telemetry/history/power?scope=pdu&site=dc1&range=24h&target=pdu401',
    expect.any(Object),
  )
  expect(data.available).toBe(true)
  client.clear()
})
