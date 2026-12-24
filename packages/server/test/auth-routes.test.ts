import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { buildApp } from '../src/app'
import type { AuthAppConfig } from '../src/auth/config'
import { LdapUnavailableError, type AuthProvider, type RoleResolution } from '../src/auth/ldap'
import { SESSION_COOKIE_NAME } from '../src/auth/session'
import { createLayoutStore, createLogicalRulesStore } from '../src/layout-store'
import type { NetBoxClient } from '../src/netbox'

const SECRET = 's'.repeat(64)

function fakeNetbox(): NetBoxClient {
  return {
    getSites: async () => [
      {
        id: '1',
        name: 'AMS1',
        latitude: 52.3,
        longitude: 4.9,
        region: 'EU',
        status: 'ACTIVE',
        physicalAddress: null,
        facility: null,
        role: null,
        rackCount: null,
        deviceCount: null,
        hasActiveDevices: null,
      },
    ],
    getCircuits: async () => [],
    getSiteRacks: async () => [],
    getSiteCables: async () => [],
    getSitePower: async () => ({ panels: [], feeds: [] }),
    napalm: async (_id, method) => ({ [method]: { ok: true } }),
    getStatus: async () => ({ backend: 'netbox', version: '3.7.8', napalmAvailable: true }),
  }
}

interface FakeUserRecord {
  password: string
  displayName: string | null
  role: RoleResolution
}

function makeAuthConfig(
  users: Record<string, FakeUserRecord>,
  overrides: Partial<AuthAppConfig> & { ldapOutage?: () => boolean } = {},
): AuthAppConfig {
  const provider: AuthProvider = {
    async authenticate(username, password) {
      if (overrides.ldapOutage?.()) throw new LdapUnavailableError('ldap down')
      const rec = users[username]
      if (!rec || rec.password !== password) return { status: 'invalid_credentials' }
      if (!rec.role.authorized) return { status: 'forbidden' }
      return {
        status: 'ok',
        user: {
          username,
          displayName: rec.displayName,
          isAdmin: rec.role.isAdmin,
          isSuperAdmin: rec.role.isSuperAdmin,
          role: rec.role.role,
        },
      }
    },
    async resolveRoles(username) {
      if (overrides.ldapOutage?.()) throw new LdapUnavailableError('ldap down')
      const rec = users[username]
      return rec ? rec.role : { authorized: false }
    },
  }
  return {
    provider,
    sessionSecret: SECRET,
    sessionTtlSeconds: 3600,
    cookieSecure: 'auto',
    trustedOriginHosts: [],
    loginMaxFailures: 10,
    loginRateLimitMax: 60,
    physicalMapUsers: [],
    ldap: {
      url: 'ldaps://ldap.example.com:636',
      tlsVerify: true,
      baseDn: 'dc=example,dc=com',
      userDn: 'cn=users,cn=accounts',
      groupDn: 'cn=groups,cn=accounts',
      userAttr: 'uid',
      bindUserDn: 'uid=svc,cn=users,cn=accounts,dc=example,dc=com',
      superAdminGroups: ['net-superadmins'],
      adminGroups: ['net-ops'],
      timeoutMs: 10_000,
      groupCacheTtlMs: 300_000,
    },
    ...overrides,
  }
}

function extractSessionCookie(setCookieHeader: string | string[] | undefined): string {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : []
  const found = list.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))
  if (!found) throw new Error(`Missing ${SESSION_COOKIE_NAME} cookie in ${JSON.stringify(setCookieHeader)}`)
  return found.split(';')[0]!
}

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('auth disabled (default showcase / open mode)', () => {
  test('test_authSession_whenDisabled_returnsAuthDisabledAndLeavesApiOpen', async () => {
    const app = buildApp({ netbox: fakeNetbox() })
    const sessionRes = await app.inject({ method: 'GET', url: '/api/auth/session' })
    expect(sessionRes.statusCode).toBe(200)
    expect(sessionRes.json()).toEqual({ authEnabled: false, authenticated: true, user: null })
    expect(sessionRes.headers['cache-control']).toBe('no-store')

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'pw' },
    })
    expect(loginRes.statusCode).toBe(404)

    expect((await app.inject({ method: 'GET', url: '/api/sites' })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/meta' })).statusCode).toBe(200)
  })
})

describe('auth enabled — pre-login protection and login/logout lifecycle', () => {
  const defaultUsers = (): Record<string, FakeUserRecord> => ({
    alice: {
      password: 'good-password',
      displayName: 'Alice NetAdmin',
      role: { authorized: true, isAdmin: true, isSuperAdmin: true, role: 'super_admin' },
    },
    bob: {
      password: 'bob-password',
      displayName: 'Bob Ops',
      role: { authorized: true, isAdmin: true, isSuperAdmin: false, role: 'admin' },
    },
    carol: {
      password: 'carol-password',
      displayName: 'Carol Viewer',
      role: { authorized: true, isAdmin: false, isSuperAdmin: false, role: 'user' },
    },
    outsider: {
      password: 'outsider-password',
      displayName: 'External User',
      role: { authorized: false },
    },
  })

  test('test_unauthenticatedRequests_blockedOnAllDataRoutesExceptHealthAndWebhooks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'net3d-auth-'))
    tempDirs.push(dir)
    const webhookSecret = 'wh-secret'
    const app = buildApp({
      netbox: fakeNetbox(),
      auth: makeAuthConfig(defaultUsers()),
      layoutStore: createLayoutStore(dir),
      logicalRulesStore: createLogicalRulesStore(dir),
      layoutEditable: true,
      webhookSecret,
    })

    // Public health stays 200
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200)

    // Session probe returns 401 with authEnabled: true
    const sess = await app.inject({ method: 'GET', url: '/api/auth/session' })
    expect(sess.statusCode).toBe(401)
    expect(sess.json()).toEqual({ authEnabled: true, authenticated: false, user: null })

    // Every data endpoint (including /api/meta, /api/events, layouts, circuits, devices, napalm) returns 401
    for (const url of [
      '/api/meta',
      '/api/sites',
      '/api/sites/AMS1',
      '/api/devices',
      '/api/circuits',
      '/api/circuit-routes',
      '/api/devices/1/napalm/get_facts',
      '/api/layouts/AMS1',
      '/api/logical-layout',
      '/api/events',
    ]) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode, `expected 401 for ${url}`).toBe(401)
    }

    // HMAC-signed webhook remains reachable without cookie
    const body = JSON.stringify({ model: 'site', data: { name: 'AMS1' } })
    const sig = createHmac('sha512', webhookSecret).update(body).digest('hex')
    const whRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/netbox',
      headers: { 'content-type': 'application/json', 'x-hook-signature': sig },
      payload: body,
    })
    expect(whRes.statusCode).toBe(204)
  })

  test('test_loginFlow_validInvalidForbiddenAndLogoutRevocation', async () => {
    const app = buildApp({ netbox: fakeNetbox(), auth: makeAuthConfig(defaultUsers()) })

    // Missing fields -> 400
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: {} })).statusCode).toBe(400)

    // Wrong password -> 401
    const bad = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'wrong' },
    })
    expect(bad.statusCode).toBe(401)
    expect(bad.headers['set-cookie']).toBeUndefined()

    // Valid LDAP user outside the 6 groups -> 403, no cookie
    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'outsider', password: 'outsider-password' },
    })
    expect(forbidden.statusCode).toBe(403)
    expect(forbidden.json().error).toBe('access_denied')
    expect(forbidden.headers['set-cookie']).toBeUndefined()

    // Valid super-admin behind HTTPS proxy -> 200 + HttpOnly; SameSite=Lax; Secure cookie
    const ok = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-proto': 'https' },
      payload: { username: 'alice', password: 'good-password' },
    })
    expect(ok.statusCode).toBe(200)
    expect(ok.headers['cache-control']).toBe('no-store')
    const setCookie = String(ok.headers['set-cookie'])
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Lax')
    expect(setCookie).toContain('Secure')
    expect(ok.json()).toMatchObject({
      authenticated: true,
      user: {
        username: 'alice',
        displayName: 'Alice NetAdmin',
        isAdmin: true,
        isSuperAdmin: true,
        role: 'super_admin',
      },
    })

    const cookie = extractSessionCookie(ok.headers['set-cookie'])

    // Authenticated session accesses /api/auth/session, /api/meta, /api/sites
    const sess = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })
    expect(sess.statusCode).toBe(200)
    expect(sess.json().user.username).toBe('alice')

    expect((await app.inject({ method: 'GET', url: '/api/sites', headers: { cookie } })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/meta', headers: { cookie } })).statusCode).toBe(200)

    // Logout clears cookie AND revokes session immediately
    const logout = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } })
    expect(logout.statusCode).toBe(200)
    expect(String(logout.headers['set-cookie'])).toContain('Max-Age=0')

    // Replaying the old cookie after logout fails with 401
    expect((await app.inject({ method: 'GET', url: '/api/sites', headers: { cookie } })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })).statusCode).toBe(401)
  })

  test('test_groupRevocationMidSession_returns403AndClearsCookie', async () => {
    const users = defaultUsers()
    const app = buildApp({ netbox: fakeNetbox(), auth: makeAuthConfig(users) })

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bob', password: 'bob-password' },
    })
    const cookie = extractSessionCookie(login.headers['set-cookie'])
    expect((await app.inject({ method: 'GET', url: '/api/sites', headers: { cookie } })).statusCode).toBe(200)

    // Remove bob from all authorized LDAP groups
    users.bob!.role = { authorized: false }
    const denied = await app.inject({ method: 'GET', url: '/api/sites', headers: { cookie } })
    expect(denied.statusCode).toBe(403)
    expect(denied.json().error).toBe('access_denied')
    expect(String(denied.headers['set-cookie'])).toContain('Max-Age=0')
  })

  test('test_ldapOutage_returns503WithoutClearingValidSession', async () => {
    let down = false
    const app = buildApp({
      netbox: fakeNetbox(),
      auth: makeAuthConfig(defaultUsers(), { ldapOutage: () => down }),
    })

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'good-password' },
    })
    const cookie = extractSessionCookie(login.headers['set-cookie'])

    down = true
    const res = await app.inject({ method: 'GET', url: '/api/sites', headers: { cookie } })
    expect(res.statusCode).toBe(503)
    expect(res.headers['set-cookie']).toBeUndefined()

    // Recovers seamlessly when LDAP is back
    down = false
    expect((await app.inject({ method: 'GET', url: '/api/sites', headers: { cookie } })).statusCode).toBe(200)
  })

  test('test_loginFailureThrottle_locksAccountWithoutBlockingTeammateOnSameNatIp', async () => {
    const app = buildApp({
      netbox: fakeNetbox(),
      auth: makeAuthConfig(defaultUsers(), { loginMaxFailures: 3 }),
    })

    for (let i = 0; i < 3; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-forwarded-for': '198.51.100.1' },
        payload: { username: 'alice', password: 'wrong' },
      })
      expect(res.statusCode).toBe(401)
    }

    // 4th attempt for alice from same NAT IP is throttled with 429
    const locked = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-for': '198.51.100.1' },
      payload: { username: 'alice', password: 'good-password' },
    })
    expect(locked.statusCode).toBe(429)
    expect(locked.headers['retry-after']).toBeDefined()

    // Teammate bob on the exact same VPN NAT IP can still sign in
    const bobLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-for': '198.51.100.1' },
      payload: { username: 'bob', password: 'bob-password' },
    })
    expect(bobLogin.statusCode).toBe(200)
  })

  test('test_crossOriginWriteGuard_blocksUntrustedOriginOnUnsafeMethods', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'net3d-csrf-'))
    tempDirs.push(dir)
    const app = buildApp({
      netbox: fakeNetbox(),
      auth: makeAuthConfig(defaultUsers()),
      layoutStore: createLayoutStore(dir),
      layoutEditable: true,
    })

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { host: 'net3d.example.com', origin: 'https://net3d.example.com' },
      payload: { username: 'alice', password: 'good-password' },
    })
    expect(login.statusCode).toBe(200)
    const cookie = extractSessionCookie(login.headers['set-cookie'])

    // Evil origin on PUT layout -> 403 cross_origin_blocked
    const evilPut = await app.inject({
      method: 'PUT',
      url: '/api/layouts/AMS1',
      headers: { cookie, host: 'net3d.example.com', origin: 'https://evil.example.com' },
      payload: { racks: [], rooms: [], floor: null },
    })
    expect(evilPut.statusCode).toBe(403)
    expect(evilPut.json().error).toBe('cross_origin_blocked')

    // Evil origin on POST logout -> 403
    const evilLogout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie, host: 'net3d.example.com', origin: 'https://evil.example.com' },
    })
    expect(evilLogout.statusCode).toBe(403)
  })

  test('test_layoutWrites_allowedForAdminAndDeniedForApiTokenOnlyCaller', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'net3d-layout-auth-'))
    tempDirs.push(dir)
    const app = buildApp({
      netbox: fakeNetbox(),
      auth: makeAuthConfig(defaultUsers()),
      apiToken: 'machine-token',
      layoutStore: createLayoutStore(dir),
      logicalRulesStore: createLogicalRulesStore(dir),
      layoutEditable: true,
    })

    // API token can read sites, sees layoutEditable=false in /api/meta, and cannot write layouts
    expect(
      (await app.inject({ method: 'GET', url: '/api/sites', headers: { authorization: 'Bearer machine-token' } }))
        .statusCode,
    ).toBe(200)
    const tokenMeta = await app.inject({
      method: 'GET',
      url: '/api/meta',
      headers: { authorization: 'Bearer machine-token' },
    })
    expect(tokenMeta.statusCode).toBe(200)
    expect(tokenMeta.json().layoutEditable).toBe(false)

    const tokenPut = await app.inject({
      method: 'PUT',
      url: '/api/layouts/AMS1',
      headers: { authorization: 'Bearer machine-token' },
      payload: { racks: [], rooms: [], floor: null },
    })
    expect(tokenPut.statusCode).toBe(403)
    expect(tokenPut.json().error).toBe('admin_required')

    const tokenLogicalPut = await app.inject({
      method: 'PUT',
      url: '/api/logical-layout',
      headers: { authorization: 'Bearer machine-token' },
      payload: { rows: [], roles: {} },
    })
    expect(tokenLogicalPut.statusCode).toBe(403)

    // Logged-in admin sees layoutEditable=true and CAN save floor plans and logical layout
    const bobLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bob', password: 'bob-password' },
    })
    const cookie = extractSessionCookie(bobLogin.headers['set-cookie'])
    const bobMeta = await app.inject({ method: 'GET', url: '/api/meta', headers: { cookie } })
    expect(bobMeta.json().layoutEditable).toBe(true)

    const bobPut = await app.inject({
      method: 'PUT',
      url: '/api/layouts/AMS1',
      headers: { cookie },
      payload: { racks: [], rooms: [], floor: null },
    })
    expect(bobPut.statusCode).toBe(200)
  })

  test('test_regularLdapUser_canReadDataAndDiagnosticsButCannotWriteLayouts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'net3d-user-auth-'))
    tempDirs.push(dir)
    const app = buildApp({
      netbox: fakeNetbox(),
      auth: makeAuthConfig(defaultUsers()),
      layoutStore: createLayoutStore(dir),
      logicalRulesStore: createLogicalRulesStore(dir),
      layoutEditable: true,
    })

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'carol', password: 'carol-password' },
    })
    expect(login.statusCode).toBe(200)
    expect(login.json()).toMatchObject({
      authenticated: true,
      user: {
        username: 'carol',
        displayName: 'Carol Viewer',
        isAdmin: false,
        isSuperAdmin: false,
        role: 'user',
      },
    })
    const cookie = extractSessionCookie(login.headers['set-cookie'])

    // Regular user can read session, sites, and live NAPALM diagnostics
    const sess = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })
    expect(sess.statusCode).toBe(200)
    expect(sess.json().user.role).toBe('user')
    expect((await app.inject({ method: 'GET', url: '/api/sites', headers: { cookie } })).statusCode).toBe(200)
    expect(
      (await app.inject({ method: 'GET', url: '/api/devices/1/napalm/get_facts', headers: { cookie } })).statusCode,
    ).toBe(200)

    // Regular user sees layoutEditable=false and is rejected with 403 admin_required on all layout writes
    const meta = await app.inject({ method: 'GET', url: '/api/meta', headers: { cookie } })
    expect(meta.statusCode).toBe(200)
    expect(meta.json().layoutEditable).toBe(false)

    const floorPut = await app.inject({
      method: 'PUT',
      url: '/api/layouts/AMS1',
      headers: { cookie },
      payload: { racks: [], rooms: [], floor: null },
    })
    expect(floorPut.statusCode).toBe(403)
    expect(floorPut.json().error).toBe('admin_required')

    const floorDel = await app.inject({
      method: 'DELETE',
      url: '/api/layouts/AMS1',
      headers: { cookie },
    })
    expect(floorDel.statusCode).toBe(403)
    expect(floorDel.json().error).toBe('admin_required')

    const logicalPut = await app.inject({
      method: 'PUT',
      url: '/api/logical-layout',
      headers: { cookie },
      payload: { rows: [], roles: {} },
    })
    expect(logicalPut.statusCode).toBe(403)
    expect(logicalPut.json().error).toBe('admin_required')

    const logicalDel = await app.inject({
      method: 'DELETE',
      url: '/api/logical-layout',
      headers: { cookie },
    })
    expect(logicalDel.statusCode).toBe(403)
    expect(logicalDel.json().error).toBe('admin_required')
  })

  test('test_percentEncodedUrls_cannotBypassAuthOrCsrfInLdapOrApiTokenMode', async () => {
    const app = buildApp({ netbox: fakeNetbox(), auth: makeAuthConfig(defaultUsers()) })
    for (const url of ['/%61pi/sites', '/a%70i/meta', '/%61pi/devices', '/%61pi/unknown-route']) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode, `expected 401 for ${url}`).toBe(401)
    }
    expect((await app.inject({ method: 'HEAD', url: '/%61pi/sites' })).statusCode).toBe(401)

    // Percent-encoded logout with evil Origin must still be blocked with 403
    const evilEncodedLogout = await app.inject({
      method: 'POST',
      url: '/%61pi/auth/logout',
      headers: { host: 'net3d.example.com', origin: 'https://evil.example.com' },
    })
    expect(evilEncodedLogout.statusCode).toBe(403)

    // Legacy apiToken-only mode must also reject percent-encoded /%61pi/sites
    const tokenApp = buildApp({ netbox: fakeNetbox(), apiToken: 'sekret' })
    expect((await tokenApp.inject({ method: 'GET', url: '/%61pi/sites' })).statusCode).toBe(401)
  })

  test('test_authenticatedApiResponses_setNoStoreAndSessionExemptFromRateLimit', async () => {
    const app = buildApp({
      netbox: fakeNetbox(),
      auth: makeAuthConfig(defaultUsers()),
      rateLimitMax: 2,
    })
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'good-password' },
    })
    const cookie = extractSessionCookie(login.headers['set-cookie'])

    const sitesRes = await app.inject({ method: 'GET', url: '/api/sites', headers: { cookie } })
    expect(sitesRes.statusCode).toBe(200)
    expect(sitesRes.headers['cache-control']).toBe('no-store')

    // GET /api/auth/session is exempt from the shared team rate-limit bucket
    for (let i = 0; i < 5; i++) {
      const sess = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })
      expect(sess.statusCode).toBe(200)
    }
  })

  test('test_csrfGuard_blocksSecFetchSiteCrossSiteAndUntrustedReferer', async () => {
    const app = buildApp({ netbox: fakeNetbox(), auth: makeAuthConfig(defaultUsers()) })
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'good-password' },
    })
    const cookie = extractSessionCookie(login.headers['set-cookie'])

    const sfs = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie, host: 'net3d.example.com', 'sec-fetch-site': 'cross-site' },
    })
    expect(sfs.statusCode).toBe(403)

    const badRef = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie, host: 'net3d.example.com', referer: 'https://evil.example.com/page' },
    })
    expect(badRef.statusCode).toBe(403)
  })

  test('test_loginSecurity_capsPasswordLengthAndConcurrentInFlightAttempts', async () => {
    let authCalls = 0
    const slowProvider: AuthProvider = {
      async authenticate() {
        authCalls++
        await new Promise((r) => setTimeout(r, 30))
        return { status: 'invalid_credentials' }
      },
      async resolveRoles() {
        return { authorized: false }
      },
    }
    const app = buildApp({
      netbox: fakeNetbox(),
      auth: makeAuthConfig(defaultUsers(), { provider: slowProvider, loginMaxFailures: 5 }),
    })

    // Oversized password rejected before LDAP
    const huge = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'x'.repeat(600) },
    })
    expect(huge.statusCode).toBe(400)
    expect(authCalls).toBe(0)

    // 6 concurrent login attempts for the same (ip, username) cannot all bypass the throttle
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        app.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: { 'x-forwarded-for': '198.51.100.2' },
          payload: { username: 'alice', password: 'wrong' },
        }),
      ),
    )
    const codes = results.map((r) => r.statusCode)
    expect(codes.filter((c) => c === 429).length).toBeGreaterThanOrEqual(4)
    expect(authCalls).toBeLessThanOrEqual(2)
  })

  test('test_rateLimit_twoUsersBehindOneAddress_haveSeparateBudgets', async () => {
    const app = buildApp({ netbox: fakeNetbox(), auth: makeAuthConfig(defaultUsers()), rateLimitMax: 5 })
    const loginA = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'good-password' },
    })
    const loginB = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bob', password: 'bob-password' },
    })
    const cookieA = extractSessionCookie(loginA.headers['set-cookie'])
    const cookieB = extractSessionCookie(loginB.headers['set-cookie'])

    const get = (cookie: string) =>
      app.inject({ method: 'GET', url: '/api/sites', headers: { cookie, 'x-forwarded-for': '192.168.100.1' } })

    for (let i = 0; i < 5; i++) expect((await get(cookieA)).statusCode).toBe(200)
    expect((await get(cookieA)).statusCode).toBe(429)
    expect((await get(cookieB)).statusCode).toBe(200)
    await app.close()
  })
})

describe('physical map access policy (/api/circuit-routes and canViewPhysicalMap)', () => {
  const sampleRoutes: Record<string, [number, number][]> = {
    'CID-1': [
      [52.37, 4.89],
      [50.11, 8.68],
    ],
  }

  test('test_circuitRoutes_authDisabled_allowsAnonymousAccess', async () => {
    const app = buildApp({ netbox: fakeNetbox(), circuitRoutes: sampleRoutes })

    const jsonRes = await app.inject({ method: 'GET', url: '/api/circuit-routes' })
    expect(jsonRes.statusCode).toBe(200)
    expect(jsonRes.json()).toEqual({ routes: sampleRoutes })

    const polyRes = await app.inject({ method: 'GET', url: '/api/circuit-routes?encoding=polyline5' })
    expect(polyRes.statusCode).toBe(200)
    expect(polyRes.json().encoding).toBe('polyline5')
    expect(typeof polyRes.json().routes['CID-1']).toBe('string')
    expect(polyRes.json().routes['CID-1'].length).toBeGreaterThan(0)
  })

  test('test_circuitRoutes_roleAndAllowlistPolicy_allowsAdminsListedUsersAndBearerAndDeniesRegularUsers', async () => {
    const users: Record<string, FakeUserRecord> = {
      alice: {
        password: 'good-password',
        displayName: 'Alice NetAdmin',
        role: { authorized: true, isAdmin: true, isSuperAdmin: true, role: 'super_admin' },
      },
      bob: {
        password: 'bob-password',
        displayName: 'Bob Ops',
        role: { authorized: true, isAdmin: true, isSuperAdmin: false, role: 'admin' },
      },
      carol: {
        password: 'carol-password',
        displayName: 'Carol Viewer',
        role: { authorized: true, isAdmin: false, isSuperAdmin: false, role: 'user' },
      },
      Dave: {
        password: 'dave-password',
        displayName: 'Dave Allowed',
        role: { authorized: true, isAdmin: false, isSuperAdmin: false, role: 'user' },
      },
    }

    const app = buildApp({
      netbox: fakeNetbox(),
      auth: makeAuthConfig(users, { physicalMapUsers: ['dave'] }),
      apiToken: 'machine-token',
      circuitRoutes: sampleRoutes,
    })

    const loginAs = async (username: string, password: string) => {
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username, password },
      })
      expect(loginRes.statusCode).toBe(200)
      return { loginRes, cookie: extractSessionCookie(loginRes.headers['set-cookie']) }
    }

    for (const [username, password] of [
      ['alice', 'good-password'],
      ['bob', 'bob-password'],
      ['Dave', 'dave-password'],
    ] as const) {
      const { loginRes, cookie } = await loginAs(username, password)
      expect(loginRes.json().user.canViewPhysicalMap, `${username} login canViewPhysicalMap`).toBe(true)

      const sessRes = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })
      expect(sessRes.statusCode).toBe(200)
      expect(sessRes.json().user.canViewPhysicalMap, `${username} session canViewPhysicalMap`).toBe(true)

      const routesRes = await app.inject({ method: 'GET', url: '/api/circuit-routes', headers: { cookie } })
      expect(routesRes.statusCode, `${username} /api/circuit-routes`).toBe(200)
      expect(routesRes.json()).toEqual({ routes: sampleRoutes })

      const polyRes = await app.inject({
        method: 'GET',
        url: '/api/circuit-routes?encoding=polyline5',
        headers: { cookie },
      })
      expect(polyRes.statusCode, `${username} /api/circuit-routes?encoding=polyline5`).toBe(200)
      expect(polyRes.json().encoding).toBe('polyline5')
      expect(typeof polyRes.json().routes['CID-1']).toBe('string')
      expect(polyRes.json().routes['CID-1'].length).toBeGreaterThan(0)

      if (username === 'alice') {
        const aliceMeta = await app.inject({ method: 'GET', url: '/api/meta', headers: { cookie } })
        expect(aliceMeta.statusCode).toBe(200)
        for (const payload of [loginRes.json(), sessRes.json(), aliceMeta.json()]) {
          const serialized = JSON.stringify(payload)
          expect(serialized).not.toContain('physicalMapUsers')
          expect(serialized.toLowerCase()).not.toContain('dave')
        }
      }
    }

    // Regular user not in PHYSICAL_MAP_USERS
    const { loginRes: carolLogin, cookie: carolCookie } = await loginAs('carol', 'carol-password')
    expect(carolLogin.json().user.canViewPhysicalMap).toBe(false)

    const carolSess = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: carolCookie } })
    expect(carolSess.statusCode).toBe(200)
    expect(carolSess.json().user.canViewPhysicalMap).toBe(false)

    for (const url of ['/api/circuit-routes', '/api/circuit-routes?encoding=polyline5', '/%61pi/circuit-routes']) {
      const denied = await app.inject({ method: 'GET', url, headers: { cookie: carolCookie } })
      expect(denied.statusCode, `expected 403 for ${url}`).toBe(403)
      expect(denied.json()).toEqual({ error: 'physical_map_restricted' })
      expect(denied.headers['cache-control']).toBe('no-store')
      expect(denied.headers['set-cookie']).toBeUndefined()
    }

    // Valid NET3D_API_TOKEN bearer caller (a script)
    const bearerRes = await app.inject({
      method: 'GET',
      url: '/api/circuit-routes',
      headers: { authorization: 'Bearer machine-token' },
    })
    expect(bearerRes.statusCode).toBe(200)
    expect(bearerRes.json()).toEqual({ routes: sampleRoutes })

    // Allowlist stays strictly server-side (never exposed in login, session, or meta)
    const carolMeta = await app.inject({ method: 'GET', url: '/api/meta', headers: { cookie: carolCookie } })
    expect(carolMeta.statusCode).toBe(200)
    for (const payload of [carolLogin.json(), carolSess.json(), carolMeta.json()]) {
      const serialized = JSON.stringify(payload)
      expect(serialized).not.toContain('physicalMapUsers')
      expect(serialized.toLowerCase()).not.toContain('dave')
    }
  })

  test('test_circuitRoutes_midSessionAdminDemotion_immediatelyDeniesRoutesAndUpdatesSession', async () => {
    const users: Record<string, FakeUserRecord> = {
      bob: {
        password: 'bob-password',
        displayName: 'Bob Ops',
        role: { authorized: true, isAdmin: true, isSuperAdmin: false, role: 'admin' },
      },
    }

    const app = buildApp({
      netbox: fakeNetbox(),
      auth: makeAuthConfig(users),
      circuitRoutes: sampleRoutes,
      circuitSources: { 'CID-1': { pointCount: 2, inferred: [], ambiguous: false } },
    })

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bob', password: 'bob-password' },
    })
    expect(loginRes.statusCode).toBe(200)
    const cookie = extractSessionCookie(loginRes.headers['set-cookie'])

    expect((await app.inject({ method: 'GET', url: '/api/circuit-routes', headers: { cookie } })).statusCode).toBe(200)
    const initialSess = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })
    expect(initialSess.statusCode).toBe(200)
    expect(initialSess.json().user.canViewPhysicalMap).toBe(true)

    // Demote bob from admin to regular user mid-session
    users.bob!.role = { authorized: true, isAdmin: false, isSuperAdmin: false, role: 'user' }

    const denied = await app.inject({ method: 'GET', url: '/api/circuit-routes', headers: { cookie } })
    expect(denied.statusCode).toBe(403)
    expect(denied.json()).toEqual({ error: 'physical_map_restricted' })
    expect(denied.headers['cache-control']).toBe('no-store')
    expect(denied.headers['set-cookie']).toBeUndefined()

    const updatedSess = await app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })
    expect(updatedSess.statusCode).toBe(200)
    expect(updatedSess.json().user.canViewPhysicalMap).toBe(false)
  })
})
