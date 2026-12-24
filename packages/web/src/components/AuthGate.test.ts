import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '@net3d/shared'
import {
  AuthContext,
  canAuthViewPhysicalMap,
  clearSessionState,
  evictRestrictedCircuitRoutes,
  formatRemainingSession,
  isOtherUser,
  isSessionPastExpiry,
  parseAuthSessionOutcome,
  type AuthContextValue,
} from '../hooks/useAuth'
import { useAppStore } from '../store/useAppStore'
import { useEditStore } from '../store/useEditStore'
import { useLogicalEditStore } from '../store/useLogicalEditStore'
import { takeDraft } from '../lib/draftStorage'
import { AuthGate } from './AuthGate'
import { LoginScreen } from './LoginScreen'
import { UserMenu } from './UserMenu'

const SUPER_ADMIN: AuthUser = {
  username: 'alice',
  displayName: 'Alice Admin',
  isAdmin: true,
  isSuperAdmin: true,
  role: 'super_admin',
  canViewPhysicalMap: true,
}

const ADMIN: AuthUser = {
  username: 'bob',
  displayName: 'Bob Ops',
  isAdmin: true,
  isSuperAdmin: false,
  role: 'admin',
  canViewPhysicalMap: true,
}

const REGULAR_USER: AuthUser = {
  username: 'carol',
  displayName: 'Carol Viewer',
  isAdmin: false,
  isSuperAdmin: false,
  role: 'user',
  canViewPhysicalMap: false,
}

function makeCtx(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  return {
    status: 'authenticated',
    authEnabled: false,
    user: null,
    expiresAt: null,
    probeError: null,
    sessionExpired: false,
    accessDenied: false,
    login: async () => ({ ok: true }),
    logout: async () => {},
    recheckSession: async () => {},
    ...overrides,
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('parseAuthSessionOutcome', () => {
  test('test_parseAuthSessionOutcome_authDisabled_returnsOpenAuthenticated', () => {
    expect(parseAuthSessionOutcome(200, { authEnabled: false, authenticated: true, user: null })).toEqual({
      status: 'authenticated',
      authEnabled: false,
      user: null,
      expiresAt: null,
      accessDenied: false,
    })
  })

  test('test_parseAuthSessionOutcome_authenticatedUser_returnsUser', () => {
    expect(
      parseAuthSessionOutcome(200, {
        authEnabled: true,
        authenticated: true,
        user: SUPER_ADMIN,
        expiresAt: '2026-12-01T17:00:00.000Z',
      }),
    ).toEqual({
      status: 'authenticated',
      authEnabled: true,
      user: SUPER_ADMIN,
      expiresAt: '2026-12-01T17:00:00.000Z',
      accessDenied: false,
    })
  })

  test('test_parseAuthSessionOutcome_401And403_returnsUnauthenticated', () => {
    expect(parseAuthSessionOutcome(401, { authEnabled: true, authenticated: false, user: null })).toEqual({
      status: 'unauthenticated',
      authEnabled: true,
      user: null,
      expiresAt: null,
      accessDenied: false,
    })
    expect(
      parseAuthSessionOutcome(403, { authEnabled: true, authenticated: false, user: null, error: 'access_denied' }),
    ).toEqual({
      status: 'unauthenticated',
      authEnabled: true,
      user: null,
      expiresAt: null,
      accessDenied: true,
    })
  })
})

describe('AuthGate', () => {
  test('test_authGate_outsideProvider_failsClosedWithoutMountingChildren', () => {
    let childRendered = false
    function SecretApp() {
      childRendered = true
      return createElement('div', null, 'SECRET_TOPOLOGY')
    }
    const html = renderToStaticMarkup(createElement(AuthGate, null, createElement(SecretApp)))
    expect(childRendered).toBe(false)
    expect(html).not.toContain('SECRET_TOPOLOGY')
  })

  test('test_authGate_probeError_showsRetryCardInsteadOfLoginForm', () => {
    const html = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeCtx({ status: 'loading', probeError: 'Unable to reach server. Please retry.' }) },
        createElement(AuthGate, null, createElement('div', null, 'SECRET')),
      ),
    )
    expect(html).not.toContain('SECRET')
    expect(html).toContain('Unable to reach server')
    expect(html).toContain('Retry')
    expect(html).not.toContain('Password')
    expect(html).toContain('login-shell')
  })

  test('test_clearSessionState_resetsAllZustandStoresAndQueryCache', () => {
    const qc = new QueryClient()
    qc.setQueryData(['sites', 'netbox'], [{ id: '1' }])
    useAppStore.getState().setBackend('infrahub')
    useAppStore.getState().zoomToSite('AMS1')
    useEditStore.getState().enterEditMode('AMS1', [], [], null, null)
    useLogicalEditStore.getState().enter(null)

    clearSessionState(qc)

    expect(qc.getQueryData(['sites', 'netbox'])).toBeUndefined()
    expect(useAppStore.getState().level).toBe('map')
    expect(useAppStore.getState().selectedSiteName).toBeNull()
    expect(useAppStore.getState().backend).toBe('netbox')
    expect(useEditStore.getState().editModeActive).toBe(false)
    expect(useLogicalEditStore.getState().active).toBe(false)
  })

  test('test_isOtherUser_secondTabSignedInAsSomeoneElse_isNoticed', () => {
    const alice = { status: 'authenticated' as const, username: 'alice' }
    expect(isOtherUser(alice, 'bob')).toBe(true)
    expect(isOtherUser(alice, 'alice')).toBe(false)
    expect(isOtherUser({ status: 'loading', username: null }, 'alice')).toBe(false) // first check of this tab
    expect(isOtherUser({ status: 'authenticated', username: null }, null)).toBe(false) // sign-in is off
  })

  test('test_clearSessionState_sessionExpired_keepsTheDraftForItsUserOnly', () => {
    const data = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    })
    const edit = () => {
      useEditStore.getState().enterEditMode('AMS1', [], [], { width: 20, depth: 20 }, null)
      useEditStore.getState().setFloor({ width: 77, depth: 20 })
    }
    edit()
    clearSessionState(new QueryClient(), 'alice')
    expect(useEditStore.getState().editModeActive).toBe(false)
    expect(takeDraft('bob', 'AMS1')).toBeNull()
    expect(takeDraft('alice', 'AMS1')?.layout.floor?.width).toBe(77)

    // a logout was confirmed by the user, so nothing stays in the tab
    edit()
    clearSessionState(new QueryClient(), 'alice')
    clearSessionState(new QueryClient())
    expect(data.size).toBe(0)
  })

  test('test_authGate_loading_blocksChildrenAndShowsCheckingState', () => {
    let childRendered = false
    function SecretApp() {
      childRendered = true
      return createElement('div', null, 'SECRET_TOPOLOGY')
    }
    const html = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeCtx({ status: 'loading', authEnabled: true }) },
        createElement(AuthGate, null, createElement(SecretApp)),
      ),
    )
    expect(childRendered).toBe(false)
    expect(html).not.toContain('SECRET_TOPOLOGY')
    expect(html).toContain('Checking session')
  })

  test('test_authGate_unauthenticated_rendersLoginScreenWithoutMountingChildren', () => {
    let childRendered = false
    function SecretApp() {
      childRendered = true
      return createElement('div', null, 'SECRET_TOPOLOGY')
    }
    const html = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeCtx({ status: 'unauthenticated', authEnabled: true, sessionExpired: true }) },
        createElement(AuthGate, null, createElement(SecretApp)),
      ),
    )
    expect(childRendered).toBe(false)
    expect(html).not.toContain('SECRET_TOPOLOGY')
    expect(html).toContain('Sign in')
    expect(html).toContain('session has expired')
  })

  test('test_authGate_authenticatedOrAuthDisabled_rendersChildren', () => {
    const html = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeCtx({ status: 'authenticated', authEnabled: true, user: SUPER_ADMIN }) },
        createElement(AuthGate, null, createElement('div', null, 'APP_READY')),
      ),
    )
    expect(html).toContain('APP_READY')
  })
})

describe('LoginScreen and UserMenu', () => {
  test('test_loginScreen_rendersFormAndAccessDeniedBanner', () => {
    const html = renderToStaticMarkup(
      createElement(LoginScreen, {
        onLogin: async () => ({ ok: false, error: 'nope' }),
        accessDenied: true,
      }),
    )
    expect(html).toContain('net3d')
    expect(html).toContain('Username')
    expect(html).toContain('Password')
    expect(html).toContain('Sign in with your LDAP account')
    expect(html).toContain('login-shell')
    expect(html).toContain('not authorized')
  })

  test('test_sessionExpiryHelpers_formatRemainingAndDetectExpiryAccurately', () => {
    const now = Date.parse('2026-12-01T17:00:00.000Z')
    expect(isSessionPastExpiry(null, now)).toBe(false)
    expect(isSessionPastExpiry('not-a-date', now)).toBe(false)
    expect(isSessionPastExpiry('2026-12-01T17:00:01.000Z', now)).toBe(false)
    expect(isSessionPastExpiry('2026-12-01T17:00:00.000Z', now)).toBe(true)
    expect(isSessionPastExpiry('2026-12-01T16:59:00.000Z', now)).toBe(true)

    expect(formatRemainingSession(null, now)).toBeNull()
    expect(formatRemainingSession('2026-12-01T19:00:00.000Z', now)).toBe('2h')
    expect(formatRemainingSession('2026-12-01T18:35:00.000Z', now)).toBe('1h 35m')
    expect(formatRemainingSession('2026-12-01T17:42:00.000Z', now)).toBe('42m')
    expect(formatRemainingSession('2026-12-01T17:00:30.000Z', now)).toBe('<1m')
    expect(formatRemainingSession('2026-12-01T16:59:59.000Z', now)).toBe('expired')
  })

  test('test_userMenu_hidesWhenAuthDisabledAndShowsLogoutButtonAndCountdown', () => {
    const disabledHtml = renderToStaticMarkup(
      createElement(AuthContext.Provider, { value: makeCtx({ authEnabled: false }) }, createElement(UserMenu)),
    )
    expect(disabledHtml).toBe('')

    const expiresAt = new Date(Date.now() + 90 * 60_000).toISOString()
    const superHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeCtx({ authEnabled: true, user: SUPER_ADMIN, expiresAt }) },
        createElement(UserMenu),
      ),
    )
    expect(superHtml).toContain('alice')
    expect(superHtml).toContain('Super Admin')
    expect(superHtml).toContain('Logout')
    expect(superHtml).toContain('aria-label="Logout"')
    expect(superHtml).toMatch(/1h 2[89]m|1h 30m/)
    expect(superHtml).not.toContain('max-width:230px')

    const adminHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeCtx({ authEnabled: true, user: ADMIN }) },
        createElement(UserMenu),
      ),
    )
    expect(adminHtml).toContain('bob')
    expect(adminHtml).toContain('Admin')
    expect(adminHtml).toContain('Logout')
    expect(adminHtml).not.toContain('Super Admin')

    const userHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeCtx({ authEnabled: true, user: REGULAR_USER }) },
        createElement(UserMenu),
      ),
    )
    expect(userHtml).toContain('carol')
    expect(userHtml).toContain('User')
    expect(userHtml).toContain('#f1f5f9')
    expect(userHtml).toContain('Logout')
    expect(userHtml).not.toContain('Admin')
  })
})

describe('physical map access helpers', () => {
  test('test_canAuthViewPhysicalMap_authDisabledAllowsAllAndAuthEnabledFailsClosed', () => {
    expect(canAuthViewPhysicalMap(false, null)).toBe(true)
    expect(canAuthViewPhysicalMap(true, null)).toBe(false)
    expect(canAuthViewPhysicalMap(true, SUPER_ADMIN)).toBe(true)
    expect(canAuthViewPhysicalMap(true, ADMIN)).toBe(true)
    expect(canAuthViewPhysicalMap(true, REGULAR_USER)).toBe(false)
    expect(canAuthViewPhysicalMap(true, { ...REGULAR_USER, canViewPhysicalMap: true })).toBe(true)
    expect(
      canAuthViewPhysicalMap(true, { ...REGULAR_USER, canViewPhysicalMap: undefined as unknown as boolean }),
    ).toBe(false)
  })

  test('test_evictRestrictedCircuitRoutes_removesCachedRoutesOnlyOnDemotion', () => {
    const qc = new QueryClient()
    const cached = { 'CID-1': [[52, 4], [50, 8]] as [number, number][] }
    qc.setQueryData(['circuit-routes', 'netbox'], cached)
    qc.setQueryData(['sites', 'netbox'], [{ id: '1' }])

    evictRestrictedCircuitRoutes(qc, true, true)
    expect(qc.getQueryData(['circuit-routes', 'netbox'])).toEqual(cached)

    evictRestrictedCircuitRoutes(qc, false, false)
    expect(qc.getQueryData(['circuit-routes', 'netbox'])).toEqual(cached)

    evictRestrictedCircuitRoutes(qc, false, true)
    expect(qc.getQueryData(['circuit-routes', 'netbox'])).toEqual(cached)

    evictRestrictedCircuitRoutes(qc, true, false)
    expect(qc.getQueryData(['circuit-routes', 'netbox'])).toBeUndefined()
    expect(qc.getQueryData(['sites', 'netbox'])).toEqual([{ id: '1' }])
  })
})
