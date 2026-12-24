import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { capabilitiesQueryOptions, useCapabilities } from './useCapabilities'
import { useLayoutCapability } from './useSiteLayout'

afterEach(() => vi.unstubAllGlobals())

// /api/meta as served without a telemetry collector: the key is absent, not false.
const META_WITHOUT_TELEMETRY = {
  backend: 'netbox',
  version: '4.6.0',
  napalmAvailable: true,
  layoutEditable: false,
  layoutPreview: false,
  liveUpdatesAvailable: false,
}

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 })
}

test('test_capabilitiesQueryOptions_meta_without_telemetry_key_reads_false', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response(META_WITHOUT_TELEMETRY)))
  const client = new QueryClient()
  const caps = await client.fetchQuery(capabilitiesQueryOptions('netbox'))
  expect(caps.telemetryAvailable).toBe(false)
  expect(caps.historyAvailable).toBe(false)
  expect(caps.powerTelemetryAvailable).toBe(false)
  expect(caps.napalmAvailable).toBe(true)
  client.clear()
})

test('test_capabilitiesQueryOptions_meta_with_telemetry_and_history_reads_true', async () => {
  const fetchMock = vi.fn(async () =>
    response({
      ...META_WITHOUT_TELEMETRY,
      telemetryAvailable: true,
      historyAvailable: true,
      powerTelemetryAvailable: true,
    }),
  )
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient()
  const caps = await client.fetchQuery(capabilitiesQueryOptions('infrahub'))
  expect(fetchMock).toHaveBeenCalledWith('/api-infrahub/meta')
  expect(caps.telemetryAvailable).toBe(true)
  expect(caps.historyAvailable).toBe(true)
  expect(caps.powerTelemetryAvailable).toBe(true)
  client.clear()
})

test('test_capabilitiesQueryOptions_nonOkResponse_rejects', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 502 })))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await expect(client.fetchQuery(capabilitiesQueryOptions('netbox'))).rejects.toThrow('meta: HTTP 502')
  client.clear()
})

test('test_capabilitiesQueryOptions_refetchInterval_pollsWhileDegradedOrFailed', () => {
  const every = capabilitiesQueryOptions('netbox').refetchInterval as (q: unknown) => number | false
  expect(every({ state: { status: 'error', data: undefined } })).toBe(30_000)
  expect(every({ state: { status: 'success', data: { degraded: true } } })).toBe(30_000)
  expect(every({ state: { status: 'success', data: { napalmAvailable: true } } })).toBe(false)
})

test('test_useCapabilities_hook_returnsDefaultsBeforeQuerySettles', () => {
  vi.stubGlobal('fetch', vi.fn(async () => response(META_WITHOUT_TELEMETRY)))
  const client = new QueryClient()
  let captured: ReturnType<typeof useCapabilities> | undefined
  function Probe() {
    captured = useCapabilities()
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)))
  expect(captured?.telemetryAvailable).toBe(false)
  client.clear()
})

test('test_coldLoadCapabilities_singleMetaFetch_deduplicatesRequests', async () => {
  const fetchMock = vi.fn(async () =>
    response({ ...META_WITHOUT_TELEMETRY, layoutEditable: true, layoutPreview: false }),
  )
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // Pre-populate via capabilitiesQueryOptions('netbox') and confirm useLayoutCapability reads the SAME cache entry
  await client.fetchQuery(capabilitiesQueryOptions('netbox'))
  let layoutCap: ReturnType<typeof useLayoutCapability> | undefined
  function Probe() {
    useCapabilities()
    layoutCap = useLayoutCapability()
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)))
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(layoutCap).toEqual({ canEdit: true, canSave: true })
  client.clear()
})
