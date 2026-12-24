import { afterEach, describe, expect, test, vi } from 'vitest'
import { API_PREFIX, apiFetch, apiUrl, sourceName } from './api'
import { bumpAuthEpoch, getAuthEpoch, onAuthEvent, type AuthEvent } from './authEvents'

afterEach(() => vi.unstubAllGlobals())

describe('apiUrl', () => {
  test('netbox maps to the /api prefix', () => {
    expect(apiUrl('netbox', '/sites')).toBe('/api/sites')
  })

  test('infrahub maps to the /api-infrahub prefix', () => {
    expect(apiUrl('infrahub', '/sites')).toBe('/api-infrahub/sites')
  })

  test('preserves nested paths', () => {
    expect(apiUrl('infrahub', '/devices/5/napalm/get_facts')).toBe(
      '/api-infrahub/devices/5/napalm/get_facts',
    )
  })

  test('API_PREFIX covers exactly both backends', () => {
    expect(API_PREFIX).toEqual({ netbox: '/api', infrahub: '/api-infrahub' })
  })
})

describe('apiFetch', () => {
  test('test_apiFetch_200_passesExactArgsWithoutAuthEvent', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const events: AuthEvent[] = []
    const unsub = onAuthEvent((e) => events.push(e))
    try {
      const res = await apiFetch('/api/sites')
      expect(res.status).toBe(200)
      expect(fetchMock).toHaveBeenCalledWith('/api/sites')
      expect(events).toEqual([])
    } finally {
      unsub()
    }
  })

  test('test_apiFetch_401_notifiesUnauthorizedWithCapturedEpoch', async () => {
    const startEpoch = getAuthEpoch()
    let resolveFetch!: (r: Response) => void
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((r) => { resolveFetch = r })),
    )
    const received: Array<{ event: AuthEvent; epoch: number }> = []
    const unsub = onAuthEvent((event, epoch) => received.push({ event, epoch }))
    try {
      const pending = apiFetch('/api/sites')
      // Simulate session change while request is in flight
      bumpAuthEpoch()
      resolveFetch(new Response('{"error":"unauthorized"}', { status: 401 }))
      const res = await pending
      expect(res.status).toBe(401)
      expect(received).toEqual([{ event: 'unauthorized', epoch: startEpoch }])
      expect(received[0]!.epoch).not.toBe(getAuthEpoch())
    } finally {
      unsub()
    }
  })

  test('test_apiFetch_403AccessDenied_awaitsJsonBeforeReturningAndIgnoresOther403s', async () => {
    const events: AuthEvent[] = []
    const unsub = onAuthEvent((e) => events.push(e))
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify({ error: 'layout_readonly' }), { status: 403 })),
      )
      await apiFetch('/api/layouts/AMS1', { method: 'PUT' })
      expect(events).toEqual([])

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('plain forbidden', { status: 403 })),
      )
      await apiFetch('/api/layouts/AMS1', { method: 'PUT' })
      expect(events).toEqual([])

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify({ error: 'access_denied' }), { status: 403 })),
      )
      // Event must have fired BEFORE apiFetch resolves (no setTimeout sleep needed)
      await apiFetch('/api/sites')
      expect(events).toEqual(['access_denied'])
    } finally {
      unsub()
    }
  })
})

describe('sourceName', () => {
  test('test_sourceName_eachBackend_isItsProductName', () => {
    expect(sourceName('netbox')).toBe('NetBox')
    expect(sourceName('infrahub')).toBe('Infrahub')
  })
})
