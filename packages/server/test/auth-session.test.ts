import { describe, expect, test } from 'vitest'
import {
  SESSION_COOKIE_NAME,
  createSessionManager,
  isOriginTrusted,
  parseCookie,
  serializeClearSessionCookie,
  serializeSessionCookie,
} from '../src/auth/session'

const TEST_SECRET = 'a'.repeat(64)

describe('session manager', () => {
  test('test_sessionManager_signAndVerify_roundTripsPayload', () => {
    const mgr = createSessionManager({ secret: TEST_SECRET, ttlSeconds: 3600 })
    const now = 1_700_000_000_000
    const { token, sid, expiresAtMs } = mgr.sign('alice', 'Alice Example', now)

    expect(token).toContain('.')
    expect(sid).toMatch(/^[0-9a-f]{32}$/)
    expect(expiresAtMs).toBe(now + 3_600_000)

    const payload = mgr.verify(token, now + 1000)
    expect(payload).toEqual({
      v: 1,
      sub: 'alice',
      dn: 'Alice Example',
      sid,
      iat: 1_700_000_000,
      exp: 1_700_003_600,
    })
  })

  test('test_sessionManager_verify_rejectsTamperedPayload', () => {
    const mgr = createSessionManager({ secret: TEST_SECRET, ttlSeconds: 3600 })
    const now = 1_700_000_000_000
    const { token } = mgr.sign('alice', null, now)
    const [, sig] = token.split('.')
    const forgedPayload = Buffer.from(
      JSON.stringify({ v: 1, sub: 'admin', dn: null, sid: '0'.repeat(32), iat: 1_700_000_000, exp: 1_700_003_600 }),
    ).toString('base64url')

    expect(mgr.verify(`${forgedPayload}.${sig}`, now + 1000)).toBeNull()
  })

  test('test_sessionManager_verify_rejectsWrongSecretAndMalformedTokens', () => {
    const mgrA = createSessionManager({ secret: TEST_SECRET, ttlSeconds: 3600 })
    const mgrB = createSessionManager({ secret: 'b'.repeat(64), ttlSeconds: 3600 })
    const now = 1_700_000_000_000
    const { token } = mgrA.sign('alice', null, now)

    expect(mgrB.verify(token, now)).toBeNull()
    expect(mgrA.verify('', now)).toBeNull()
    expect(mgrA.verify('no-dot-here', now)).toBeNull()
    expect(mgrA.verify('a.b.c', now)).toBeNull()
    expect(mgrA.verify('!!!.@@@', now)).toBeNull()
  })

  test('test_sessionManager_verify_rejectsExpiredToken', () => {
    const mgr = createSessionManager({ secret: TEST_SECRET, ttlSeconds: 60 })
    const now = 1_700_000_000_000
    const { token } = mgr.sign('alice', null, now)

    expect(mgr.verify(token, now + 59_999)).not.toBeNull()
    expect(mgr.verify(token, now + 60_000)).toBeNull()
    expect(mgr.verify(token, now + 120_000)).toBeNull()
  })

  test('test_sessionManager_revoke_immediatelyInvalidatesSessionAndPrunesExpired', () => {
    const mgr = createSessionManager({ secret: TEST_SECRET, ttlSeconds: 60 })
    const now = 1_700_000_000_000
    const s1 = mgr.sign('alice', null, now)
    const s2 = mgr.sign('bob', null, now)

    const p1 = mgr.verify(s1.token, now + 1000)
    expect(p1).not.toBeNull()

    mgr.revoke(p1!.sid, p1!.exp, now + 1000)
    expect(mgr.verify(s1.token, now + 2000)).toBeNull()
    // Other sessions remain unaffected
    expect(mgr.verify(s2.token, now + 2000)?.sub).toBe('bob')

    // Revoking later prunes already-expired revocations without throwing
    const s3 = mgr.sign('carol', null, now + 120_000)
    const p3 = mgr.verify(s3.token, now + 121_000)!
    mgr.revoke(p3.sid, p3.exp, now + 121_000)
    expect(mgr.verify(s3.token, now + 122_000)).toBeNull()
  })
})

describe('cookie helpers', () => {
  test('test_parseCookie_extractsNamedCookieAmongMultiple', () => {
    const header = `theme=light; ${SESSION_COOKIE_NAME}=abc.def=123; other=xyz`
    expect(parseCookie(header, SESSION_COOKIE_NAME)).toBe('abc.def=123')
    expect(parseCookie(header, 'theme')).toBe('light')
    expect(parseCookie(header, 'missing')).toBeNull()
    expect(parseCookie(undefined, SESSION_COOKIE_NAME)).toBeNull()
  })

  test('test_serializeSessionCookie_includesSecurityFlags', () => {
    const httpCookie = serializeSessionCookie('tok.sig', { maxAgeSeconds: 3600, secure: false })
    expect(httpCookie).toBe('net3d_session=tok.sig; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600')

    const httpsCookie = serializeSessionCookie('tok.sig', { maxAgeSeconds: 3600, secure: true })
    expect(httpsCookie).toBe('net3d_session=tok.sig; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600; Secure')
  })

  test('test_serializeClearSessionCookie_expiresImmediately', () => {
    const cleared = serializeClearSessionCookie({ secure: true })
    expect(cleared).toContain(`${SESSION_COOKIE_NAME}=`)
    expect(cleared).toContain('Max-Age=0')
    expect(cleared).toContain('HttpOnly')
    expect(cleared).toContain('SameSite=Lax')
    expect(cleared).toContain('Secure')
  })
})

describe('isOriginTrusted', () => {
  test('test_isOriginTrusted_matchesSameHostRegardlessOfScheme', () => {
    expect(isOriginTrusted('https://net3d.example.com', 'net3d.example.com', [])).toBe(true)
    expect(isOriginTrusted('http://localhost:5173', 'localhost:5173', [])).toBe(true)
    expect(isOriginTrusted('HTTPS://NET3D.EXAMPLE.COM', 'net3d.example.com', [])).toBe(true)
  })

  test('test_isOriginTrusted_allowsConfiguredTrustedHosts', () => {
    expect(
      isOriginTrusted('https://net3d.public.example.com', '127.0.0.1:8080', ['net3d.public.example.com']),
    ).toBe(true)
    expect(
      isOriginTrusted('http://localhost:5173', 'localhost:3001', ['http://localhost:5173']),
    ).toBe(true)
  })

  test('test_isOriginTrusted_rejectsUntrustedOrMalformedOrigins', () => {
    expect(isOriginTrusted('https://evil.example.com', 'net3d.example.com', [])).toBe(false)
    expect(isOriginTrusted('null', 'net3d.example.com', [])).toBe(false)
    expect(isOriginTrusted('', 'net3d.example.com', [])).toBe(false)
    expect(isOriginTrusted(undefined, 'net3d.example.com', [])).toBe(false)
  })
})
