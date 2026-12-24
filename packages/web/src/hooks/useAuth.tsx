import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { AuthLoginResponse, AuthSessionResponse, AuthUser } from '@net3d/shared'
import { bumpAuthEpoch, getAuthEpoch, onAuthEvent } from '../lib/authEvents'
import { useAppStore } from '../store/useAppStore'
import { useEditStore } from '../store/useEditStore'
import { useLogicalEditStore } from '../store/useLogicalEditStore'
import { clearDraft, saveDraft } from '../lib/draftStorage'

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated'

export type LoginResult = { ok: true } | { ok: false; error: string }

export interface AuthContextValue {
  status: AuthStatus
  authEnabled: boolean
  user: AuthUser | null
  expiresAt: string | null
  probeError: string | null
  sessionExpired: boolean
  accessDenied: boolean
  login: (username: string, password: string) => Promise<LoginResult>
  logout: () => Promise<void>
  recheckSession: () => Promise<void>
}

export interface ParsedSessionOutcome {
  status: 'authenticated' | 'unauthenticated'
  authEnabled: boolean
  user: AuthUser | null
  expiresAt: string | null
  accessDenied: boolean
}

/** Whether the active session may view the global physical map and fetch `/api/circuit-routes`. */
export function canAuthViewPhysicalMap(authEnabled: boolean, user: AuthUser | null): boolean {
  return !authEnabled || user?.canViewPhysicalMap === true
}

/** Evict cached `/api/circuit-routes` queries when a session loses physical map access without logging out. */
export function evictRestrictedCircuitRoutes(
  queryClient: QueryClient,
  prevAllowed: boolean,
  nextAllowed: boolean,
): void {
  if (prevAllowed && !nextAllowed) {
    queryClient.removeQueries({ queryKey: ['circuit-routes'] })
  }
}

/**
 * Wipe React Query cache and every Zustand store holding topology or edit state.
 * `expiredUser` (a session that ran out, not a logout) keeps their unsaved floor plan in the tab.
 */
export function clearSessionState(queryClient: QueryClient, expiredUser?: string | null): void {
  if (expiredUser) saveDraft(expiredUser)
  else clearDraft()
  void queryClient.cancelQueries()
  queryClient.clear()
  useAppStore.getState().resetSession()
  useEditStore.getState().exitEditMode()
  useLogicalEditStore.getState().exit()
}

/** True when the running session now belongs to someone else, who signed in through another tab. */
export function isOtherUser(prev: { status: AuthStatus; username: string | null }, username: string | null): boolean {
  return prev.status === 'authenticated' && prev.username !== null && prev.username !== username
}

/** Interpret `GET /api/auth/session` HTTP status + body into normalized auth state. */
export function parseAuthSessionOutcome(statusCode: number, body: unknown): ParsedSessionOutcome {
  const data = body && typeof body === 'object' ? (body as Partial<AuthSessionResponse>) : null
  if (statusCode === 200 && data) {
    if (data.authEnabled === false) {
      return { status: 'authenticated', authEnabled: false, user: null, expiresAt: null, accessDenied: false }
    }
    if (data.authenticated === true && data.user) {
      return {
        status: 'authenticated',
        authEnabled: true,
        user: data.user,
        expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
        accessDenied: false,
      }
    }
  }
  if (statusCode === 403) {
    return { status: 'unauthenticated', authEnabled: true, user: null, expiresAt: null, accessDenied: true }
  }
  return { status: 'unauthenticated', authEnabled: true, user: null, expiresAt: null, accessDenied: false }
}

// Fails closed if AuthGate is ever mounted outside AuthProvider; UserMenu still returns null.
const DEFAULT_AUTH_CONTEXT: AuthContextValue = {
  status: 'loading',
  authEnabled: false,
  user: null,
  expiresAt: null,
  probeError: null,
  sessionExpired: false,
  accessDenied: false,
  login: async () => ({ ok: false, error: 'Authentication provider missing' }),
  logout: async () => {},
  recheckSession: async () => {},
}

export const AuthContext = createContext<AuthContextValue>(DEFAULT_AUTH_CONTEXT)

function fallbackLoginError(status: number): string {
  if (status === 401) return 'Invalid username or password'
  if (status === 403) return 'Access denied: your account is not authorized'
  if (status === 429) return 'Too many failed login attempts. Please try again later.'
  if (status === 503) return 'Authentication service is temporarily unavailable'
  return `Sign in failed (HTTP ${status})`
}

/** True once a valid ISO `expiresAt` timestamp has elapsed. */
export function isSessionPastExpiry(expiresAt: string | null, nowMs = Date.now()): boolean {
  if (!expiresAt) return false
  const expMs = Date.parse(expiresAt)
  return Number.isFinite(expMs) && nowMs >= expMs
}

/** Compact remaining-time label for the HUD auto-logout indicator (e.g. `1h 58m`, `42m`, `<1m`). */
export function formatRemainingSession(expiresAt: string | null, nowMs = Date.now()): string | null {
  if (!expiresAt) return null
  const expMs = Date.parse(expiresAt)
  if (!Number.isFinite(expMs)) return null
  const remainingMs = expMs - nowMs
  if (remainingMs <= 0) return 'expired'
  if (remainingMs < 60_000) return '<1m'
  const totalMinutes = Math.floor(remainingMs / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  return `${minutes}m`
}

const MAX_TIMEOUT_MS = 2_147_483_647
const EXPIRY_POLL_INTERVAL_MS = 15_000

const LOCKED_OUT = {
  status: 'unauthenticated' as AuthStatus,
  authEnabled: true,
  expiresAt: null as string | null,
  canViewPhysicalMap: false,
  username: null as string | null,
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<AuthStatus>('loading')
  const [authEnabled, setAuthEnabled] = useState(false)
  const [user, setUser] = useState<AuthUser | null>(null)
  const [expiresAt, setExpiresAt] = useState<string | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)
  const [sessionExpired, setSessionExpired] = useState(false)
  const [accessDenied, setAccessDenied] = useState(false)

  const canViewPhysicalMap = canAuthViewPhysicalMap(authEnabled, user)
  const username = user?.username ?? null
  const stateRef = useRef({ status, authEnabled, expiresAt, canViewPhysicalMap, username })
  stateRef.current = { status, authEnabled, expiresAt, canViewPhysicalMap, username }

  const expireSessionLocally = useCallback(() => {
    if (!stateRef.current.authEnabled || stateRef.current.status !== 'authenticated') return
    bumpAuthEpoch()
    const expiredUser = stateRef.current.username
    stateRef.current = LOCKED_OUT
    clearSessionState(queryClient, expiredUser)
    setUser(null)
    setExpiresAt(null)
    setProbeError(null)
    setSessionExpired(true)
    setAccessDenied(false)
    setStatus('unauthenticated')
    // Best-effort server cookie/session cleanup; local lockout already completed.
    void fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {})
  }, [queryClient])

  const recheckSession = useCallback(async () => {
    const reqEpoch = getAuthEpoch()
    if (stateRef.current.status === 'loading') {
      setProbeError(null)
    }
    try {
      const res = await fetch('/api/auth/session', { credentials: 'same-origin' })
      // Drop stale probe responses if login/logout/lockout occurred while in flight.
      if (reqEpoch !== getAuthEpoch()) return

      // Transient outage or team rate-limit burst: never log out an active session,
      // and on initial load show a Retry card instead of trapping showcase deploys on LoginScreen.
      if (res.status >= 500 || res.status === 429) {
        if (stateRef.current.status === 'loading') {
          setProbeError(
            res.status === 429
              ? 'Too many requests while checking session. Please retry.'
              : 'Authentication service is temporarily unavailable. Please retry.',
          )
        }
        return
      }

      const body = await res.json().catch(() => null)
      if (reqEpoch !== getAuthEpoch()) return

      const outcome = parseAuthSessionOutcome(res.status, body)
      const prevStatus = stateRef.current.status
      const wasAuthenticated = prevStatus === 'authenticated' && stateRef.current.authEnabled
      const prevAllowed = stateRef.current.canViewPhysicalMap
      const nextAllowed = canAuthViewPhysicalMap(outcome.authEnabled, outcome.user)

      setProbeError(null)
      if (outcome.status === 'unauthenticated' && wasAuthenticated) {
        bumpAuthEpoch()
        const expiredUser = outcome.accessDenied ? null : stateRef.current.username
        stateRef.current = LOCKED_OUT
        clearSessionState(queryClient, expiredUser)
        setSessionExpired(!outcome.accessDenied)
      } else {
        // AuthGate mounts the app afresh for the new user; the draft stays with the one who made it
        if (isOtherUser(stateRef.current, outcome.user?.username ?? null)) {
          clearSessionState(queryClient, stateRef.current.username)
        }
        stateRef.current = {
          status: outcome.status,
          authEnabled: outcome.authEnabled,
          expiresAt: outcome.expiresAt,
          canViewPhysicalMap: nextAllowed,
          username: outcome.user?.username ?? null,
        }
        if (outcome.status === 'authenticated') {
          setSessionExpired(false)
          if (prevStatus === 'authenticated') {
            evictRestrictedCircuitRoutes(queryClient, prevAllowed, nextAllowed)
          }
        }
      }
      setAuthEnabled(outcome.authEnabled)
      setUser(outcome.user)
      setExpiresAt(outcome.expiresAt)
      setAccessDenied(outcome.accessDenied)
      setStatus(outcome.status)
    } catch {
      if (reqEpoch !== getAuthEpoch()) return
      if (stateRef.current.status === 'loading') {
        setProbeError('Unable to reach server. Please retry.')
      }
    }
  }, [queryClient])

  useEffect(() => {
    void recheckSession()
  }, [recheckSession])

  useEffect(() => {
    return onAuthEvent((event, eventEpoch) => {
      if (eventEpoch !== getAuthEpoch()) return
      if (!stateRef.current.authEnabled || stateRef.current.status !== 'authenticated') return
      // Synchronously advance epoch & stateRef so concurrent 401/403 responses cannot clobber this transition.
      bumpAuthEpoch()
      const expiredUser = event === 'unauthorized' ? stateRef.current.username : null
      stateRef.current = LOCKED_OUT
      clearSessionState(queryClient, expiredUser)
      setUser(null)
      setExpiresAt(null)
      setSessionExpired(event === 'unauthorized')
      setAccessDenied(event === 'access_denied')
      setStatus('unauthenticated')
    })
  }, [queryClient])

  // Re-validate session when returning to a tab or refocusing the window; if the
  // hard expiry timestamp has already passed (e.g. after laptop sleep), lock out
  // immediately without waiting for network connectivity.
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return
    const checkOnReturn = () => {
      if (!stateRef.current.authEnabled || stateRef.current.status !== 'authenticated') return
      if (isSessionPastExpiry(stateRef.current.expiresAt)) {
        expireSessionLocally()
      } else {
        void recheckSession()
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') checkOnReturn()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', checkOnReturn)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', checkOnReturn)
    }
  }, [expireSessionLocally, recheckSession])

  // Hard automatic logout at `expiresAt` (exact timeout + 15s heartbeat immune to
  // browser timer throttling across sleep/wake).
  useEffect(() => {
    if (!authEnabled || status !== 'authenticated' || !expiresAt) return
    const expMs = Date.parse(expiresAt)
    if (!Number.isFinite(expMs)) return
    if (Date.now() >= expMs) {
      expireSessionLocally()
      return
    }
    const delayMs = Math.min(MAX_TIMEOUT_MS, Math.max(0, expMs - Date.now()))
    const timer = setTimeout(expireSessionLocally, delayMs)
    const heartbeat = setInterval(() => {
      if (Date.now() >= expMs) expireSessionLocally()
    }, EXPIRY_POLL_INTERVAL_MS)
    return () => {
      clearTimeout(timer)
      clearInterval(heartbeat)
    }
  }, [authEnabled, status, expiresAt, expireSessionLocally])

  const login = useCallback(async (username: string, password: string): Promise<LoginResult> => {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      })
      const body = (await res.json().catch(() => null)) as
        | Partial<AuthLoginResponse>
        | { error?: string; message?: string }
        | null
      if (res.ok && body && 'user' in body && body.user) {
        const nextExpiresAt = typeof body.expiresAt === 'string' ? body.expiresAt : null
        bumpAuthEpoch()
        stateRef.current = {
          status: 'authenticated',
          authEnabled: true,
          expiresAt: nextExpiresAt,
          canViewPhysicalMap: canAuthViewPhysicalMap(true, body.user),
          username: body.user.username,
        }
        setProbeError(null)
        setAuthEnabled(true)
        setUser(body.user)
        setExpiresAt(nextExpiresAt)
        setSessionExpired(false)
        setAccessDenied(false)
        setStatus('authenticated')
        return { ok: true }
      }
      const msg =
        body && 'message' in body && typeof body.message === 'string' && body.message
          ? body.message
          : fallbackLoginError(res.status)
      return { ok: false, error: msg }
    } catch {
      return { ok: false, error: 'Unable to reach authentication server' }
    }
  }, [])

  const logout = useCallback(async () => {
    // Advance epoch and unmount App immediately so in-flight polls/SSE stop before
    // the server revokes the session cookie.
    bumpAuthEpoch()
    stateRef.current = { ...LOCKED_OUT, status: 'loading' }
    setStatus('loading')
    setProbeError(null)
    clearSessionState(queryClient)
    setUser(null)
    setExpiresAt(null)
    setSessionExpired(false)
    setAccessDenied(false)
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
    } catch {
      // Local state is already cleared even if network request fails
    } finally {
      stateRef.current = LOCKED_OUT
      setStatus('unauthenticated')
    }
  }, [queryClient])

  return (
    <AuthContext.Provider
      value={{
        status,
        authEnabled,
        user,
        expiresAt,
        probeError,
        sessionExpired,
        accessDenied,
        login,
        logout,
        recheckSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext)
}
