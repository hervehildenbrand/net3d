import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const SESSION_COOKIE_NAME = 'net3d_session'

export interface SessionPayload {
  v: 1
  sub: string
  dn: string | null
  sid: string
  iat: number
  exp: number
}

export interface SignedSession {
  token: string
  sid: string
  expiresAtMs: number
}

export interface SessionManager {
  readonly ttlSeconds: number
  sign(username: string, displayName: string | null, nowMs?: number): SignedSession
  verify(token: string, nowMs?: number): SessionPayload | null
  revoke(sid: string, expSeconds: number, nowMs?: number): void
  onRevoke(listener: (sid: string) => void): () => void
}

function hmacSign(secret: string, body: string): Buffer {
  return createHmac('sha256', secret).update(body).digest()
}

function isValidPayload(raw: unknown): raw is SessionPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const p = raw as Record<string, unknown>
  return (
    p.v === 1 &&
    typeof p.sub === 'string' &&
    p.sub.length > 0 &&
    (p.dn === null || typeof p.dn === 'string') &&
    typeof p.sid === 'string' &&
    p.sid.length > 0 &&
    typeof p.iat === 'number' &&
    Number.isFinite(p.iat) &&
    typeof p.exp === 'number' &&
    Number.isFinite(p.exp)
  )
}

export function createSessionManager({
  secret,
  ttlSeconds,
}: {
  secret: string
  ttlSeconds: number
}): SessionManager {
  // Maps revoked session ID -> expiry timestamp (ms) so logged-out cookies
  // cannot be replayed while still within their original lifetime.
  const revoked = new Map<string, number>()
  const revokeListeners = new Set<(sid: string) => void>()

  const pruneRevoked = (nowMs: number) => {
    for (const [sid, expMs] of revoked) {
      if (expMs <= nowMs) revoked.delete(sid)
    }
  }

  return {
    ttlSeconds,

    sign(username, displayName, nowMs = Date.now()) {
      const iat = Math.floor(nowMs / 1000)
      const exp = iat + ttlSeconds
      const sid = randomBytes(16).toString('hex')
      const payload: SessionPayload = { v: 1, sub: username, dn: displayName, sid, iat, exp }
      const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
      const sig = hmacSign(secret, body).toString('base64url')
      return { token: `${body}.${sig}`, sid, expiresAtMs: exp * 1000 }
    },

    verify(token, nowMs = Date.now()) {
      if (!token || typeof token !== 'string') return null
      const parts = token.split('.')
      if (parts.length !== 2) return null
      const [body, sigStr] = parts
      if (!body || !sigStr) return null

      let gotSig: Buffer
      try {
        gotSig = Buffer.from(sigStr, 'base64url')
      } catch {
        return null
      }
      const expectedSig = hmacSign(secret, body)
      if (gotSig.length !== expectedSig.length || !timingSafeEqual(gotSig, expectedSig)) {
        return null
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
      } catch {
        return null
      }
      if (!isValidPayload(parsed)) return null
      if (parsed.exp * 1000 <= nowMs) return null
      if (revoked.has(parsed.sid)) return null
      return parsed
    },

    revoke(sid, expSeconds, nowMs = Date.now()) {
      pruneRevoked(nowMs)
      const expMs = expSeconds * 1000
      if (expMs > nowMs) revoked.set(sid, expMs)
      for (const listener of revokeListeners) listener(sid)
    },

    onRevoke(listener) {
      revokeListeners.add(listener)
      return () => revokeListeners.delete(listener)
    },
  }
}

/** Extract a single named cookie from an HTTP `Cookie` header. */
export function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    if (trimmed.slice(0, eq).trim() === name) {
      return trimmed.slice(eq + 1).trim()
    }
  }
  return null
}

/** Format `Set-Cookie` for an active session cookie. */
export function serializeSessionCookie(
  token: string,
  opts: { maxAgeSeconds: number; secure: boolean },
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(opts.maxAgeSeconds))}`,
  ]
  if (opts.secure) parts.push('Secure')
  return parts.join('; ')
}

/** Format `Set-Cookie` to immediately clear the session cookie. */
export function serializeClearSessionCookie(opts: { secure: boolean }): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ]
  if (opts.secure) parts.push('Secure')
  return parts.join('; ')
}

function normalizeHost(raw: string | undefined, requireScheme: boolean): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const hasScheme = trimmed.includes('://')
  if (requireScheme && !hasScheme) return null
  try {
    const parsed = new URL(hasScheme ? trimmed : `http://${trimmed.replace(/\/+$/, '')}`)
    return parsed.host ? parsed.host.toLowerCase() : null
  } catch {
    return null
  }
}

/**
 * True if an HTTP `Origin` header names the same host[:port] as `requestHost`
 * or one of `trustedHosts`. Scheme-insensitive to tolerate TLS-terminating
 * reverse proxies.
 */
export function isOriginTrusted(
  origin: string | undefined,
  requestHost: string | undefined,
  trustedHosts: readonly string[] = [],
): boolean {
  const originHost = normalizeHost(origin, true)
  if (!originHost) return false
  const reqHost = normalizeHost(requestHost, false)
  if (reqHost && originHost === reqHost) return true
  return trustedHosts.some((allowed) => {
    const allowedHost = normalizeHost(allowed, false)
    return allowedHost !== null && originHost === allowedHost
  })
}
