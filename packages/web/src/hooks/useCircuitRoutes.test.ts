import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { encodePolyline5 } from '@net3d/shared'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { circuitRoutesQueryOptions, decodeCircuitRoutesResponse, useCircuitRoutes } from './useCircuitRoutes'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('circuitRoutesQueryOptions', () => {
  test('test_circuitRoutesQueryOptions_enabledFlag_gatesQueryExecution', () => {
    expect(circuitRoutesQueryOptions('netbox', false).enabled).toBe(false)
    expect(circuitRoutesQueryOptions('netbox', true).enabled).toBe(true)
    expect(circuitRoutesQueryOptions('netbox').enabled).toBe(true)
  })

  test('test_circuitRoutesQueryOptions_enabled_fetchesAndDecodesPolyline5', async () => {
    const expected: [number, number][] = [
      [52.37, 4.89],
      [50.11, 8.68],
    ]
    const fetchMock = vi.fn(async () =>
      Response.json({
        encoding: 'polyline5',
        routes: { 'CID-1': encodePolyline5(expected) },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    try {
      const { routes } = await client.fetchQuery(circuitRoutesQueryOptions('netbox', true))
      expect(fetchMock).toHaveBeenCalledWith('/api/circuit-routes?encoding=polyline5')
      expect(routes['CID-1']).toHaveLength(2)
      expect(routes['CID-1']![0]![0]).toBeCloseTo(expected[0]![0], 5)
      expect(routes['CID-1']![0]![1]).toBeCloseTo(expected[0]![1], 5)
      expect(routes['CID-1']![1]![0]).toBeCloseTo(expected[1]![0], 5)
      expect(routes['CID-1']![1]![1]).toBeCloseTo(expected[1]![1], 5)
    } finally {
      client.clear()
    }
  })

  test('test_circuitRoutesQueryOptions_nonOkResponse_rejects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'physical_map_restricted' }), { status: 403 })),
    )
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    try {
      await expect(client.fetchQuery(circuitRoutesQueryOptions('netbox', true))).rejects.toThrow(
        'circuit-routes: HTTP 403',
      )
    } finally {
      client.clear()
    }
  })
})

const points: [number, number][] = [[0, 0], [1, 2]]
const source = { pointCount: 2, inferred: [], ambiguous: false }

test('test_decodeCircuitRoutesResponse_bothEncodings_validateAgainstDecodedPoints', () => {
  const routes = { ['__proto__']: points, stale: points, invalid: points }
  const sources = {
    ['__proto__']: source,
    stale: { ...source, pointCount: 3 },
    invalid: { ...source, inferred: [{ start: 0, end: 2, kind: 'gap' }] },
    missing: source,
  }
  const encoded = encodePolyline5(points)
  for (const result of [
    decodeCircuitRoutesResponse({ routes, sources }),
    decodeCircuitRoutesResponse({
      encoding: 'polyline5',
      routes: { ['__proto__']: encoded, stale: encoded, invalid: encoded },
      sources,
    }),
  ]) {
    expect(result.routes).toEqual(routes)
    expect(result.sources).toEqual({ ['__proto__']: source })
    expect(Object.hasOwn(result.routes, '__proto__')).toBe(true)
    expect(Object.hasOwn(result.sources!, '__proto__')).toBe(true)
  }
})

test('test_decodeCircuitRoutesResponse_legacyArraysWithEncodingMarker_keepGeometry', () => {
  const routes = { C1: points }
  expect(decodeCircuitRoutesResponse({ encoding: 'polyline5', routes })).toEqual({ routes })
})

function renderRoutes(client: QueryClient, enabled?: boolean) {
  let result: ReturnType<typeof useCircuitRoutes> | undefined
  function Probe() {
    result = useCircuitRoutes(enabled)
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)))
  return result!
}

test('test_useCircuitRoutes_cachedRoutes_onlyVisibleToAllowedBackend', async () => {
  const client = new QueryClient()
  const body = { routes: { C1: points }, sources: { C1: source } }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)))
  try {
    await client.fetchQuery(circuitRoutesQueryOptions('infrahub'))
    expect(renderRoutes(client).data).toBeUndefined()
    await client.fetchQuery(circuitRoutesQueryOptions('netbox'))
    expect(renderRoutes(client).data).toEqual(body)
    expect(renderRoutes(client, false).data).toBeUndefined()
    expect(renderRoutes(client, false).status).not.toBe('success')
  } finally {
    client.clear()
  }
})

test('test_useCircuitRoutes_refresh_preservesLiteralProtoAndHidesFailedData', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const options = { ...circuitRoutesQueryOptions('netbox'), staleTime: 0 }
  const body = { routes: { ['__proto__']: points }, sources: { ['__proto__']: source } }
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ routes: { C1: points }, sources: { C1: source } }))
    .mockResolvedValueOnce(Response.json(body))
    .mockResolvedValueOnce(new Response(null, { status: 500 })))
  try {
    await client.fetchQuery(options)
    await client.fetchQuery(options)
    expect(renderRoutes(client).data).toEqual(body)
    await expect(client.fetchQuery(options)).rejects.toThrow('HTTP 500')
    expect(renderRoutes(client).status).toBe('error')
    expect(renderRoutes(client).data).toBeUndefined()
  } finally {
    client.clear()
  }
})
