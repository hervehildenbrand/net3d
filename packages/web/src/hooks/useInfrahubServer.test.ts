import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { onAuthEvent } from '../lib/authEvents'
import { infrahubServerQueryOptions } from './useInfrahubServer'

afterEach(() => {
  vi.restoreAllMocks()
})

function probe(): Promise<boolean> {
  return new QueryClient().fetchQuery(infrahubServerQueryOptions())
}

describe('infrahubServerQueryOptions', () => {
  test('test_infrahubServer_realServer_true', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ backend: 'infrahub' }))
    expect(await probe()).toBe(true)
    expect(fetchSpy).toHaveBeenCalledWith('/api-infrahub/meta')
  })

  test('test_infrahubServer_webPageWithStatus200_false', async () => {
    // A NetBox-only install answers the unknown prefix with its own index.html.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    )
    expect(await probe()).toBe(false)
  })

  test('test_infrahubServer_netboxBehindThePrefix_false', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ backend: 'netbox' }))
    expect(await probe()).toBe(false)
  })

  test('test_infrahubServer_401_falseAndSessionKept', async () => {
    const events: string[] = []
    const off = onAuthEvent((event) => events.push(event))
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: 'unauthorized' }, { status: 401 }))
    try {
      expect(await probe()).toBe(false)
      expect(events).toEqual([])
    } finally {
      off()
    }
  })

  test('test_infrahubServer_networkError_false', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await probe()).toBe(false)
  })

  test('test_infrahubServer_refetch_onlyWhileItAnswers', () => {
    const opts = infrahubServerQueryOptions()
    expect(opts.queryKey).toEqual(['infrahub-server'])
    expect(opts.retry).toBe(false)
    expect(opts.refetchInterval({ state: { data: true } })).toBe(60_000)
    expect(opts.refetchInterval({ state: { data: false } })).toBe(false)
    expect(opts.refetchInterval({ state: { data: undefined } })).toBe(false)
  })
})
