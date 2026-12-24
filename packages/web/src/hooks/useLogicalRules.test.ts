import { MutationObserver, QueryClient, QueryObserver, onlineManager } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  LOGICAL_RULES_KEY,
  fetchFreshLogicalRules,
  logicalRulesQueryOptions,
  racksOnceRulesSettled,
  resetLogicalRules,
  resetMutationOptions,
  saveMutationOptions,
  saveLogicalRules,
} from './useLogicalRules'
import type { LogicalRules, LogicalRulesInput } from '@net3d/shared'
import { LayoutConflictError } from '../lib/layoutConflict'
import { LOGICAL_RULES_VERSION, DEFAULT_ROWS } from '@net3d/shared'

afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

const DOC: LogicalRules = {
  version: LOGICAL_RULES_VERSION,
  updatedAt: '2026-10-08T12:00:00.000Z',
  rows: [...DEFAULT_ROWS],
  roles: { switch_border_leaf: 'spine' },
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

describe('logicalRulesQueryOptions', () => {
  test('test_logicalRulesQueryOptions_saved_fetchesApiPrefixAndReturnsDoc', async () => {
    const fetchMock = vi.fn(async () => response(DOC))
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()
    const result = await qc.fetchQuery(logicalRulesQueryOptions())
    expect(fetchMock).toHaveBeenCalledWith('/api/logical-layout', expect.any(Object))
    expect(result).toEqual(DOC)
    qc.clear()
  })

  test('test_logicalRulesQueryOptions_404_returnsNull', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    const qc = new QueryClient()
    const result = await qc.fetchQuery(logicalRulesQueryOptions())
    expect(result).toBeNull()
    qc.clear()
  })

  test('test_logicalRulesQueryOptions_204_returnsNull', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
    const qc = new QueryClient()
    expect(await qc.fetchQuery(logicalRulesQueryOptions())).toBeNull()
    qc.clear()
  })

  test('test_logicalRulesQueryOptions_http500_rejects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))
    const qc = new QueryClient()
    await expect(qc.fetchQuery(logicalRulesQueryOptions())).rejects.toThrow('logical layout: HTTP 500')
    qc.clear()
  })

  test('test_logicalRulesQueryOptions_otherVersionOrInvalidBody_rejects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ ...DOC, version: 999 })))
    const qc = new QueryClient()
    await expect(qc.fetchQuery(logicalRulesQueryOptions())).rejects.toThrow('logical layout: unreadable document')

    // Right version, but a body the shared validator rejects
    vi.stubGlobal('fetch', vi.fn(async () => response({ ...DOC, rows: 'x' })))
    await expect(qc.fetchQuery(logicalRulesQueryOptions())).rejects.toThrow('logical layout: unreadable document')
    qc.clear()
  })

  test('test_logicalRulesQueryOptions_keyAndRefresh_noSitePrefixFocusOn', () => {
    const opts = logicalRulesQueryOptions()
    expect(opts.queryKey).toEqual(['logicalRules'])
    expect(opts.staleTime).toBe(60_000)
    expect(opts.refetchOnWindowFocus).toBe(true)
  })

  test('test_logicalRulesQueryOptions_refetchSameDoc_keepsIdentity', async () => {
    // each call returns a fresh copy with equal content
    vi.stubGlobal('fetch', vi.fn(async () => response({ ...DOC })))
    const qc = new QueryClient()
    await qc.fetchQuery(logicalRulesQueryOptions())
    const first = qc.getQueryData(LOGICAL_RULES_KEY)
    // force a refetch with staleTime: 0
    await qc.fetchQuery({ ...logicalRulesQueryOptions(), staleTime: 0 })
    const second = qc.getQueryData(LOGICAL_RULES_KEY)
    // react-query's structural sharing keeps cached identity when content is unchanged
    expect(first).toBe(second)
    qc.clear()
  })
})

describe('fetchFreshLogicalRules', () => {
  test('test_fetchFreshLogicalRules_staleCache_refetchesAndReturnsNew', async () => {
    const oldDoc = { ...DOC, updatedAt: '1999-01-01T00:00:00.000Z' }
    const newDoc = { ...DOC, updatedAt: '2026-10-08T12:00:00.000Z' }
    const fetchMock = vi.fn(async () => response(newDoc))
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()
    // seed cache with old doc
    qc.setQueryData(LOGICAL_RULES_KEY, oldDoc)
    const result = await fetchFreshLogicalRules(qc)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result).toEqual(newDoc)
    qc.clear()
  })

  test('test_fetchFreshLogicalRules_serverDown_rejects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))
    const qc = new QueryClient()
    await expect(fetchFreshLogicalRules(qc)).rejects.toThrow('logical layout: HTTP 500')
    qc.clear()
  })
})

describe('saveLogicalRules', () => {
  test('test_saveLogicalRules_base_putsJsonWithIfMatchAndCachesServerCopy', async () => {
    const input: LogicalRulesInput = { rows: DOC.rows, roles: DOC.roles }
    const fetchMock = vi.fn(async () => response(DOC))
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()
    const result = await saveLogicalRules(qc, input, '2026-10-08T11:00:00.000Z')
    expect(fetchMock).toHaveBeenCalledWith('/api/logical-layout', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': '"2026-10-08T11:00:00.000Z"' },
      body: JSON.stringify({ rows: DOC.rows, roles: DOC.roles }),
    })
    expect(result).toEqual(DOC)
    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toEqual(DOC)
    qc.clear()
  })

  test('test_saveLogicalRules_nothingSavedYet_sendsIfNoneMatchStar', async () => {
    const fetchMock = vi.fn(async () => response(DOC))
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()
    await saveLogicalRules(qc, { rows: DOC.rows, roles: DOC.roles }, null)
    expect(fetchMock).toHaveBeenCalledWith('/api/logical-layout', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-None-Match': '*' },
      body: JSON.stringify({ rows: DOC.rows, roles: DOC.roles }),
    })
    qc.clear()
  })

  test('test_saveLogicalRules_412_throwsConflictCarryingCurrentAndKeepsCache', async () => {
    const theirs = { ...DOC, updatedAt: '2026-10-08T12:30:00.000Z', roles: {} }
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: 'conflict', current: theirs }, 412)))
    const qc = new QueryClient()
    qc.setQueryData(LOGICAL_RULES_KEY, DOC)
    const err = await saveLogicalRules(qc, { rows: DOC.rows, roles: DOC.roles }, DOC.updatedAt).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(LayoutConflictError)
    expect((err as LayoutConflictError<LogicalRules>).current).toEqual(theirs)
    // Theirs is shown only when the user picks "Discard mine"
    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toEqual(DOC)
    qc.clear()
  })

  test('test_saveLogicalRules_getStartedDuringPut_cacheKeepsSavedCopy', async () => {
    // A GET that starts DURING the PUT and answers AFTER setQueryData must not overwrite the cache
    const oldDoc = { ...DOC, updatedAt: '1999-01-01T00:00:00.000Z' }
    const savedDoc = { ...DOC, updatedAt: '2026-10-08T12:00:00.000Z' }
    let resolvePut: (v: Response) => void
    let resolveGet: (v: Response) => void
    const putPromise = new Promise<Response>((r) => {
      resolvePut = r
    })
    const getPromise = new Promise<Response>((r) => {
      resolveGet = r
    })
    const fetchMock = vi.fn((url: string, opts?: RequestInit) => {
      if (opts?.method === 'PUT') return putPromise
      return getPromise
    })
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()

    // start save (PUT is deferred)
    const input: LogicalRulesInput = { rows: DOC.rows, roles: DOC.roles }
    const savePromise = saveLogicalRules(qc, input, null)

    // wait a tick for the PUT to be in flight, then start a GET
    await Promise.resolve()
    const fetchQueryPromise = qc.fetchQuery({ ...logicalRulesQueryOptions(), staleTime: 0 })

    // resolve the PUT, complete save
    resolvePut!(response(savedDoc))
    await savePromise

    // now resolve the GET with old data
    resolveGet!(response(oldDoc))
    await fetchQueryPromise.catch(() => {}) // may be cancelled, ignore

    // cache should still have the saved copy
    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toEqual(savedDoc)
    qc.clear()
  })

  test('test_saveLogicalRules_400_throwsServerDetail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response({ error: 'invalid_payload', detail: 'rows must be an array' }, 400)),
    )
    const qc = new QueryClient()
    const input: LogicalRulesInput = { rows: [], roles: {} }
    await expect(saveLogicalRules(qc, input, null)).rejects.toThrow('save failed: HTTP 400: rows must be an array')
    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toBeUndefined()
    qc.clear()
  })

  test('test_saveLogicalRules_replyNotADocument_throwsAndKeepsCache', async () => {
    // A gateway or a newer server answering 200 with something else must not
    // end up in the cache as the rules for every site
    vi.stubGlobal('fetch', vi.fn(async () => response({ ok: true })))
    const qc = new QueryClient()
    qc.setQueryData(LOGICAL_RULES_KEY, DOC)
    const input: LogicalRulesInput = { rows: [...DEFAULT_ROWS], roles: {} }
    await expect(saveLogicalRules(qc, input, null)).rejects.toThrow('save failed: unreadable reply')
    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toEqual(DOC)
    qc.clear()
  })

  test('test_saveLogicalRules_413_throwsServerMessage', async () => {
    // Fastify's own errors (body too large, malformed JSON) carry `message`, not `detail`
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response({ statusCode: 413, error: 'Payload Too Large', message: 'Request body is too large' }, 413)),
    )
    const qc = new QueryClient()
    const input: LogicalRulesInput = { rows: [], roles: {} }
    await expect(saveLogicalRules(qc, input, null)).rejects.toThrow('save failed: HTTP 413: Request body is too large')
    qc.clear()
  })

  test('test_saveLogicalRules_405Html_throwsProxyHint', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>405</html>', { status: 405 })))
    const qc = new QueryClient()
    const input: LogicalRulesInput = { rows: [], roles: {} }
    await expect(saveLogicalRules(qc, input, null)).rejects.toThrow(
      'save failed: HTTP 405: the reverse proxy blocks writes',
    )
    qc.clear()
  })
})

describe('racksOnceRulesSettled', () => {
  test('test_racksOnceRulesSettled_neverFetched_withheld', () => {
    // Until the rules settle once, the built-in rows must not flash
    const qc = new QueryClient()
    const observer = new QueryObserver(qc, { ...logicalRulesQueryOptions(), enabled: false })
    expect(racksOnceRulesSettled(observer.getCurrentResult(), ['rack'])).toBeUndefined()
    qc.clear()
  })

  test('test_racksOnceRulesSettled_failedThenRefetching_racksKept', async () => {
    // A failed GET goes back to 'pending' on every refetch. The diagram is already
    // drawn with the built-in rows by then and must stay drawn.
    let answer: (r: Response) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(response({ error: 'bad gateway' }, 502))
        .mockImplementationOnce(() => new Promise<Response>(resolve => (answer = resolve))),
    )
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const observer = new QueryObserver(qc, logicalRulesQueryOptions())
    const unsubscribe = observer.subscribe(() => {})
    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(true))
    expect(racksOnceRulesSettled(observer.getCurrentResult(), ['rack'])).toEqual(['rack'])

    void observer.refetch()
    await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(true))
    expect(observer.getCurrentResult().isPending).toBe(true)
    expect(racksOnceRulesSettled(observer.getCurrentResult(), ['rack'])).toEqual(['rack'])

    answer(response({ error: 'no_layout' }, 404))
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true))
    expect(racksOnceRulesSettled(observer.getCurrentResult(), ['rack'])).toEqual(['rack'])
    unsubscribe()
    qc.clear()
  })
})

describe('resetLogicalRules', () => {
  test('test_resetLogicalRules_base_deletesWithIfMatchAndCachesNull', async () => {
    const fetchMock = vi.fn(async () => response({ deleted: true }))
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()
    qc.setQueryData(LOGICAL_RULES_KEY, DOC)
    await resetLogicalRules(qc, DOC.updatedAt)
    expect(fetchMock).toHaveBeenCalledWith('/api/logical-layout', {
      method: 'DELETE',
      headers: { 'If-Match': `"${DOC.updatedAt}"` },
    })
    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toBeNull()
    qc.clear()
  })

  test('test_resetLogicalRules_412_throwsConflictCarryingCurrentAndKeepsCache', async () => {
    const theirs = { ...DOC, updatedAt: '2026-10-08T12:30:00.000Z' }
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: 'conflict', current: theirs }, 412)))
    const qc = new QueryClient()
    qc.setQueryData(LOGICAL_RULES_KEY, DOC)
    const err = await resetLogicalRules(qc, DOC.updatedAt).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(LayoutConflictError)
    expect((err as LayoutConflictError<LogicalRules>).current).toEqual(theirs)
    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toEqual(DOC)
    qc.clear()
  })

  test('test_resetLogicalRules_404_treatedAsAlreadyDefault', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    const qc = new QueryClient()
    qc.setQueryData(LOGICAL_RULES_KEY, DOC)
    await resetLogicalRules(qc, null)
    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toBeNull()
    qc.clear()
  })

  test('test_resetLogicalRules_403_throwsAndKeepsCache', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: 'layout_readonly' }, 403)))
    const qc = new QueryClient()
    qc.setQueryData(LOGICAL_RULES_KEY, DOC)
    await expect(resetLogicalRules(qc, null)).rejects.toThrow('reset failed: HTTP 403: layout_readonly')
    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toEqual(DOC)
    qc.clear()
  })

  test('test_resetLogicalRules_getStartedDuringDelete_cacheStaysNull', async () => {
    // A GET that starts DURING the DELETE and answers AFTER setQueryData must not overwrite the cache
    let resolveDelete: (v: Response) => void
    let resolveGet: (v: Response) => void
    const deletePromise = new Promise<Response>((r) => {
      resolveDelete = r
    })
    const getPromise = new Promise<Response>((r) => {
      resolveGet = r
    })
    const fetchMock = vi.fn((url: string, opts?: RequestInit) => {
      if (opts?.method === 'DELETE') return deletePromise
      return getPromise
    })
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()
    qc.setQueryData(LOGICAL_RULES_KEY, DOC)

    // start reset (DELETE is deferred)
    const resetPromise = resetLogicalRules(qc, null)

    // wait a tick for the DELETE to be in flight, then start a GET
    await Promise.resolve()
    const fetchQueryPromise = qc.fetchQuery({ ...logicalRulesQueryOptions(), staleTime: 0 })

    // resolve the DELETE, complete reset
    resolveDelete!(response({ deleted: true }))
    await resetPromise

    // now resolve the GET with the old doc
    resolveGet!(response(DOC))
    await fetchQueryPromise.catch(() => {}) // may be cancelled, ignore

    // cache should still be null
    expect(qc.getQueryData(LOGICAL_RULES_KEY)).toBeNull()
    qc.clear()
  })
})

describe('unreachable server', () => {
  const unreachable = () => vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))

  test('test_logicalRulesQueryOptions_serverUnreachable_namesTheAction', async () => {
    unreachable()
    const qc = new QueryClient()
    await expect(qc.fetchQuery(logicalRulesQueryOptions())).rejects.toThrow(
      'logical layout: cannot reach the server (Failed to fetch)',
    )
    qc.clear()
  })

  test('test_saveLogicalRules_serverUnreachable_namesTheAction', async () => {
    // Browsers only say "Failed to fetch" / "Load failed", which does not say the layout was not saved
    unreachable()
    const qc = new QueryClient()
    await expect(saveLogicalRules(qc, { rows: [...DEFAULT_ROWS], roles: {} }, null)).rejects.toThrow(
      'save failed: cannot reach the server (Failed to fetch)',
    )
    qc.clear()
  })

  test('test_resetLogicalRules_serverUnreachable_namesTheAction', async () => {
    unreachable()
    const qc = new QueryClient()
    await expect(resetLogicalRules(qc, null)).rejects.toThrow('reset failed: cannot reach the server (Failed to fetch)')
    qc.clear()
  })
})

describe('mutations while offline', () => {
  test('test_saveMutationOptions_browserOffline_failsAtOnceInsteadOfQueueing', async () => {
    // A paused mutation would freeze the toolbar and PUT an old snapshot later
    const fetchMock = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    vi.stubGlobal('fetch', fetchMock)
    onlineManager.setOnline(false)
    const qc = new QueryClient()
    const observer = new MutationObserver(qc, saveMutationOptions(qc))
    await expect(observer.mutate({ input: { rows: [...DEFAULT_ROWS], roles: {} }, base: null })).rejects.toThrow(
      'save failed',
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(observer.getCurrentResult().isPaused).toBe(false)
    qc.clear()
  })

  test('test_resetMutationOptions_browserOffline_failsAtOnceInsteadOfQueueing', async () => {
    const fetchMock = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    vi.stubGlobal('fetch', fetchMock)
    onlineManager.setOnline(false)
    const qc = new QueryClient()
    const observer = new MutationObserver(qc, resetMutationOptions(qc))
    await expect(observer.mutate({ base: null })).rejects.toThrow('reset failed')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    qc.clear()
  })
})

describe('mutation variables', () => {
  test('test_saveMutationOptions_inputAndBase_putsInputConditionally', async () => {
    const fetchMock = vi.fn(async () => response(DOC))
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()
    const observer = new MutationObserver(qc, saveMutationOptions(qc))
    await observer.mutate({ input: { rows: DOC.rows, roles: DOC.roles }, base: 'B1' })
    expect(fetchMock).toHaveBeenCalledWith('/api/logical-layout', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': '"B1"' },
      body: JSON.stringify({ rows: DOC.rows, roles: DOC.roles }),
    })
    qc.clear()
  })

  test('test_resetMutationOptions_base_deletesConditionally', async () => {
    const fetchMock = vi.fn(async () => response({ deleted: true }))
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()
    const observer = new MutationObserver(qc, resetMutationOptions(qc))
    await observer.mutate({ base: 'B1' })
    expect(fetchMock).toHaveBeenCalledWith('/api/logical-layout', { method: 'DELETE', headers: { 'If-Match': '"B1"' } })
    qc.clear()
  })
})
