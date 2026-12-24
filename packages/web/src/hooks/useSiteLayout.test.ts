import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { SITE_LAYOUT_VERSION, type SiteLayout } from '@net3d/shared'
import { refetchSiteLayout, saveLayout, siteLayoutQueryOptions } from './useSiteLayout'
import { LayoutConflictError } from '../lib/layoutConflict'

afterEach(() => {
  vi.unstubAllGlobals()
})

const LAYOUT: Pick<SiteLayout, 'racks' | 'rooms' | 'floor'> = {
  racks: [{ rackId: 'r1', x: 1, z: 2, rotationDeg: 0 }],
  rooms: [],
  floor: null,
}
const SAVED: SiteLayout = { version: SITE_LAYOUT_VERSION, updatedAt: '2026-11-14T10:00:00.000Z', ...LAYOUT }
const THEIRS: SiteLayout = { ...SAVED, updatedAt: '2026-11-14T09:30:00.000Z', racks: [] }

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

describe('siteLayoutQueryOptions', () => {
  test('test_siteLayoutQueryOptions_204And404_returnNull', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
    const qc = new QueryClient()
    expect(await qc.fetchQuery(siteLayoutQueryOptions('AMS1'))).toBeNull()

    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    expect(await qc.fetchQuery({ ...siteLayoutQueryOptions('AMS1'), staleTime: 0 })).toBeNull()

    vi.stubGlobal('fetch', vi.fn(async () => response(SAVED)))
    expect(await qc.fetchQuery({ ...siteLayoutQueryOptions('AMS1'), staleTime: 0 })).toEqual(SAVED)
    qc.clear()
  })
})

describe('refetchSiteLayout', () => {
  test('test_refetchSiteLayout_freshCache_stillAsksTheServer', async () => {
    const qc = new QueryClient()
    qc.setQueryData(['layout', 'AMS1'], THEIRS)
    vi.stubGlobal('fetch', vi.fn(async () => response(SAVED)))
    expect(await refetchSiteLayout(qc, 'AMS1')).toEqual(SAVED)
    expect(qc.getQueryData(['layout', 'AMS1'])).toEqual(SAVED)
    qc.clear()
  })
})

describe('saveLayout', () => {
  test('test_saveLayout_base_sendsIfMatchAndCachesServerCopy', async () => {
    const fetchMock = vi.fn(async () => response(SAVED))
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()
    const result = await saveLayout(qc, { siteName: 'AMS 1', layout: LAYOUT, baseUpdatedAt: '2026-11-14T09:00:00.000Z' })
    expect(fetchMock).toHaveBeenCalledWith('/api/layouts/AMS%201', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': '"2026-11-14T09:00:00.000Z"' },
      body: JSON.stringify(LAYOUT),
    })
    expect(result).toEqual(SAVED)
    expect(qc.getQueryData(['layout', 'AMS 1'])).toEqual(SAVED)
    qc.clear()
  })

  test('test_saveLayout_nothingSavedYet_sendsIfNoneMatchStar', async () => {
    const fetchMock = vi.fn(async () => response(SAVED))
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()
    await saveLayout(qc, { siteName: 'AMS1', layout: LAYOUT, baseUpdatedAt: null })
    expect(fetchMock).toHaveBeenCalledWith('/api/layouts/AMS1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-None-Match': '*' },
      body: JSON.stringify(LAYOUT),
    })
    qc.clear()
  })

  test('test_saveLayout_412_throwsConflictCarryingCurrentAndKeepsCache', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: 'conflict', current: THEIRS }, 412)))
    const qc = new QueryClient()
    const mine: SiteLayout = { ...SAVED, updatedAt: '2026-11-14T09:00:00.000Z' }
    qc.setQueryData(['layout', 'AMS1'], mine)
    const err = await saveLayout(qc, { siteName: 'AMS1', layout: LAYOUT, baseUpdatedAt: mine.updatedAt }).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(LayoutConflictError)
    expect((err as LayoutConflictError<SiteLayout>).current).toEqual(THEIRS)
    // Theirs is shown only when the user picks "Discard mine"
    expect(qc.getQueryData(['layout', 'AMS1'])).toEqual(mine)
    qc.clear()
  })

  test('test_saveLayout_500_throwsHttpStatus', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: 'save_failed' }, 500)))
    const qc = new QueryClient()
    await expect(saveLayout(qc, { siteName: 'AMS1', layout: LAYOUT, baseUpdatedAt: null })).rejects.toThrow(
      'save layout AMS1: HTTP 500',
    )
    qc.clear()
  })
})
