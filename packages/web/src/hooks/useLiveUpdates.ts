import { useEffect, useState } from 'react'
import { useQueryClient, type Query, type QueryClient } from '@tanstack/react-query'
import { apiUrl, type Backend } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import { useAuth } from './useAuth'
import { useCapabilities } from './useCapabilities'

interface InvalidateEvent { type: 'invalidate'; scope: 'site' | 'all'; site?: string }
export type LiveUpdateStatus = 'connecting' | 'live' | 'reconnecting' | 'polling'

export function eventToInvalidations(backend: Backend, event: InvalidateEvent) {
  const siteKey = event.scope === 'site' && event.site ? ['site', backend, event.site] : ['site', backend]
  return [{ queryKey: siteKey }, { queryKey: ['sites', backend] }, { queryKey: ['circuits', backend] }, { queryKey: ['devices', backend] }]
}

const isActiveTopologyQuery = (backend: Backend, query: Query): boolean => {
  const [kind, queryBackend] = query.queryKey
  return query.isActive() && queryBackend === backend && (kind === 'site' || kind === 'sites' || kind === 'circuits')
}

interface LiveUpdateOptions {
  backend: Backend
  liveUpdatesAvailable: boolean
  queryClient: QueryClient
  createEventSource: (url: string) => Pick<EventSource, 'onopen' | 'onerror' | 'onmessage' | 'close'> & { readyState?: number }
  isVisible: () => boolean
  onVisibilityChange: (handler: () => void) => () => void
  onStatus: (status: LiveUpdateStatus) => void
  /** Called when EventSource terminates permanently (readyState === 2, e.g. HTTP 401/403). */
  onClosed?: () => void
}

/** Fallback topology poll interval when webhooks/SSE are disabled (matches server NetBox cache TTL). */
export const FALLBACK_POLL_MS = 300_000
/** Minimum elapsed ms before a visibility-return event triggers a fallback topology refetch. */
export const VISIBILITY_COOLDOWN_MS = 60_000

export function startLiveUpdates(options: LiveUpdateOptions): () => void {
  const { backend, queryClient } = options
  let disconnected = !options.liveUpdatesAvailable
  let resyncPending = false
  let lastRefreshAt = Date.now()
  const refreshActiveTopology = (): boolean => {
    if (!options.isVisible()) return false
    lastRefreshAt = Date.now()
    void queryClient.invalidateQueries({ predicate: (query) => isActiveTopologyQuery(backend, query) })
    return true
  }
  const resynchronize = (): boolean => {
    if (!options.isVisible()) return false
    lastRefreshAt = Date.now()
    for (const filter of eventToInvalidations(backend, { type: 'invalidate', scope: 'all' })) {
      void queryClient.invalidateQueries(filter)
    }
    return true
  }
  const refreshIfNeeded = (trigger: 'interval' | 'visibility' | 'reconnect') => {
    if (disconnected) {
      if (trigger !== 'visibility' || Date.now() - lastRefreshAt >= VISIBILITY_COOLDOWN_MS) {
        refreshActiveTopology()
      }
    }
    if (resyncPending && resynchronize()) resyncPending = false
  }
  const timer = setInterval(() => refreshIfNeeded('interval'), FALLBACK_POLL_MS)
  const removeVisibilityListener = options.onVisibilityChange(() => refreshIfNeeded('visibility'))
  let source: ReturnType<LiveUpdateOptions['createEventSource']> | undefined
  if (options.liveUpdatesAvailable) {
    options.onStatus('connecting')
    source = options.createEventSource(apiUrl(backend, '/events'))
    source.onopen = () => {
      resyncPending = disconnected
      disconnected = false
      options.onStatus('live')
      refreshIfNeeded('reconnect')
    }
    source.onerror = () => {
      disconnected = true
      options.onStatus('reconnecting')
      // EventSource.CLOSED (2) indicates a non-retryable HTTP status (e.g. 401/403 on expired/revoked session).
      if (source?.readyState === 2) {
        options.onClosed?.()
      }
    }
    source.onmessage = (msg) => {
      try {
        const event = JSON.parse(msg.data) as InvalidateEvent
        if (event.type !== 'invalidate') return
        for (const filter of eventToInvalidations(backend, event)) void queryClient.invalidateQueries(filter)
      } catch { /* ignore malformed frames */ }
    }
  } else options.onStatus('polling')
  return () => { clearInterval(timer); removeVisibilityListener(); source?.close() }
}

export function useLiveUpdates(): LiveUpdateStatus {
  const backend = useAppStore((s) => s.backend)
  const queryClient = useQueryClient()
  const { recheckSession } = useAuth()
  const { liveUpdatesAvailable } = useCapabilities()
  const [status, setStatus] = useState<LiveUpdateStatus>('connecting')
  useEffect(() => startLiveUpdates({
    backend, liveUpdatesAvailable, queryClient,
    createEventSource: (url) => new EventSource(url),
    isVisible: () => document.visibilityState === 'visible',
    onVisibilityChange: (handler) => {
      document.addEventListener('visibilitychange', handler)
      return () => document.removeEventListener('visibilitychange', handler)
    },
    onStatus: setStatus,
    onClosed: () => {
      void recheckSession()
    },
  }), [backend, liveUpdatesAvailable, queryClient, recheckSession])
  return status
}
