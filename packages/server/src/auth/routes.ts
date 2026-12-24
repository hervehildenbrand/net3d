import { timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { AuthLoginResponse, AuthSessionResponse, AuthUser } from '@net3d/shared'
import { canUserViewPhysicalMap, type AuthAppConfig, type CookieSecureMode } from './config'
import { LdapUnavailableError, validateUsername, type LdapAuthenticatedUser } from './ldap'
import {
  SESSION_COOKIE_NAME,
  isOriginTrusted,
  parseCookie,
  serializeClearSessionCookie,
  serializeSessionCookie,
  type SessionManager,
} from './session'

export interface AuthSessionMeta {
  sid: string
  expMs: number
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUser
    authSession?: AuthSessionMeta
    authBearer?: boolean
  }
}

function toAuthUser(
  identity: LdapAuthenticatedUser,
  allowedPhysicalMapUsers: ReadonlySet<string>,
): AuthUser {
  return {
    ...identity,
    canViewPhysicalMap: canUserViewPhysicalMap(identity, allowedPhysicalMapUsers),
  }
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const FAILURE_WINDOW_MS = 5 * 60_000
const MAX_TRACKED_FAILURE_KEYS = 10_000
const MAX_CONCURRENT_LOGINS_PER_KEY = 2
const MAX_PASSWORD_LEN = 512
const LOGIN_BODY_LIMIT_BYTES = 4096

function isSecureCookie(mode: CookieSecureMode, req: FastifyRequest): boolean {
  if (mode === 'true') return true
  if (mode === 'false') return false
  return req.protocol === 'https'
}

function bearerMatches(authHeader: string | undefined, expected: Buffer): boolean {
  const got = Buffer.from(authHeader ?? '')
  return got.length === expected.length && timingSafeEqual(got, expected)
}

/** True when a raw request URL (including RFC 9112 absolute-form or percent-encoded paths) targets `/api/*`. */
export function isApiPath(rawUrl: string): boolean {
  const stripped = rawUrl.replace(/^https?:\/\/[^/?#]+/i, '')
  const q = stripped.indexOf('?')
  const pathname = q === -1 ? stripped : stripped.slice(0, q)
  if (pathname.startsWith('/api/')) return true
  try {
    return decodeURI(pathname).startsWith('/api/')
  } catch {
    return false
  }
}

function isApiRequest(req: FastifyRequest): boolean {
  const routeUrl = req.routeOptions.url
  if (routeUrl !== undefined) return routeUrl.startsWith('/api/')
  return isApiPath(req.url)
}

function isWriteOriginAllowed(req: FastifyRequest, trustedHosts: readonly string[]): boolean {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin !== undefined) {
    return isOriginTrusted(origin, req.host, trustedHosts)
  }
  const referer = req.headers.referer
  if (referer !== undefined) {
    return isOriginTrusted(referer, req.host, trustedHosts)
  }
  return true
}

interface FailureBucket {
  count: number
  resetAt: number
}

function createFailureThrottle(maxFailures: number) {
  const buckets = new Map<string, FailureBucket>()
  const inFlight = new Map<string, number>()

  const prune = (now: number) => {
    for (const [k, b] of buckets) {
      if (b.resetAt <= now) buckets.delete(k)
    }
    if (buckets.size > MAX_TRACKED_FAILURE_KEYS) {
      const oldestKey = buckets.keys().next().value
      if (oldestKey !== undefined) buckets.delete(oldestKey)
    }
  }

  return {
    /**
     * Reserve an in-flight login slot for `key`. Returns `null` when permitted,
     * or `retryAfterSec` if the key is throttled or already has too many concurrent
     * login attempts in flight (prevents parallel floods locking FreeIPA accounts).
     */
    tryStart(key: string, now = Date.now()): number | null {
      const b = buckets.get(key)
      let failed = 0
      let retryAfter = Math.ceil(FAILURE_WINDOW_MS / 1000)
      if (b) {
        if (b.resetAt <= now) {
          buckets.delete(key)
        } else {
          failed = b.count
          retryAfter = Math.max(1, Math.ceil((b.resetAt - now) / 1000))
        }
      }
      const active = inFlight.get(key) ?? 0
      if (failed + active >= maxFailures) return retryAfter
      if (active >= MAX_CONCURRENT_LOGINS_PER_KEY) return 5
      inFlight.set(key, active + 1)
      return null
    },

    finish(key: string, outcome: 'success' | 'failure' | 'neutral', now = Date.now()): void {
      const active = (inFlight.get(key) ?? 1) - 1
      if (active <= 0) inFlight.delete(key)
      else inFlight.set(key, active)

      if (outcome === 'success') {
        buckets.delete(key)
      } else if (outcome === 'failure') {
        prune(now)
        const b = buckets.get(key)
        if (!b || b.resetAt <= now) {
          buckets.set(key, { count: 1, resetAt: now + FAILURE_WINDOW_MS })
        } else {
          b.count++
        }
      }
    },
  }
}

/**
 * Install the root `onRequest` authentication and cross-origin write guard.
 *
 * Uses Fastify's resolved `req.routeOptions.url` (not raw `req.url`) so
 * percent-encoded paths like `/%61pi/sites` cannot bypass authentication or CSRF.
 */
export function registerAuthGuard(
  app: FastifyInstance,
  {
    auth,
    apiToken,
    sessions,
  }: {
    auth?: AuthAppConfig
    apiToken?: string
    sessions?: SessionManager
  },
): void {
  const expectedBearer = apiToken ? Buffer.from(`Bearer ${apiToken}`) : null

  if (!auth) {
    if (!expectedBearer) return
    app.addHook('onRequest', async (req, reply) => {
      if (!isApiRequest(req)) return
      const routeUrl = req.routeOptions.url
      if (
        routeUrl === '/api/health' ||
        routeUrl === '/api/auth/session' ||
        routeUrl === '/api/events' ||
        routeUrl?.startsWith('/api/webhooks/')
      ) {
        return
      }
      if (!bearerMatches(req.headers.authorization, expectedBearer)) {
        return reply.code(401).send({ error: 'unauthorized' })
      }
    })
    return
  }

  if (!sessions) {
    throw new Error('registerAuthGuard requires sessions when auth is enabled')
  }

  const allowedPhysicalMapUsers = new Set(auth.physicalMapUsers.map((u) => u.toLowerCase()))

  app.addHook('onRequest', async (req, reply) => {
    if (!isApiRequest(req)) return

    const routeUrl = req.routeOptions.url

    // Webhooks use their own server-to-server HMAC signature verification.
    if (routeUrl?.startsWith('/api/webhooks/')) return

    const hasValidBearer = Boolean(expectedBearer && bearerMatches(req.headers.authorization, expectedBearer))

    // Cross-origin write guard (defense in depth alongside SameSite=Lax) for
    // cookie-based browser writes, including /api/auth/login and /api/auth/logout.
    if (UNSAFE_METHODS.has(req.method) && !hasValidBearer) {
      if (!isWriteOriginAllowed(req, auth.trustedOriginHosts)) {
        req.log.warn(
          {
            audit: 'cross_origin_blocked',
            method: req.method,
            route: routeUrl ?? req.url,
            origin: req.headers.origin,
            secFetchSite: req.headers['sec-fetch-site'],
            ip: req.ip,
          },
          'blocked cross-origin write',
        )
        return reply.code(403).send({ error: 'cross_origin_blocked' })
      }
    }

    if (
      routeUrl === '/api/health' ||
      routeUrl === '/api/auth/session' ||
      routeUrl === '/api/auth/login' ||
      routeUrl === '/api/auth/logout'
    ) {
      return
    }

    // Prevent browsers and intermediaries from caching private authenticated API payloads.
    reply.header('Cache-Control', 'no-store')

    if (hasValidBearer) {
      req.authBearer = true
      return
    }

    const token = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME)
    const payload = token ? sessions.verify(token) : null
    if (!payload) {
      return reply.code(401).send({ error: 'unauthorized' })
    }

    try {
      const roles = await auth.provider.resolveRoles(payload.sub)
      if (!roles.authorized) {
        reply.header('Set-Cookie', serializeClearSessionCookie({ secure: isSecureCookie(auth.cookieSecure, req) }))
        return reply.code(403).send({ error: 'access_denied' })
      }
      req.authUser = toAuthUser(
        {
          username: payload.sub,
          displayName: payload.dn,
          isAdmin: roles.isAdmin,
          isSuperAdmin: roles.isSuperAdmin,
          role: roles.role,
        },
        allowedPhysicalMapUsers,
      )
      req.authSession = { sid: payload.sid, expMs: payload.exp * 1000 }
    } catch (err) {
      if (err instanceof LdapUnavailableError) {
        req.log.warn({ err: err.message, user: payload.sub }, 'LDAP unavailable during session role check')
        return reply.code(503).send({ error: 'auth_service_unavailable' })
      }
      throw err
    }
  })
}

function sendNoStore(reply: FastifyReply): FastifyReply {
  return reply.header('Cache-Control', 'no-store')
}

/** Register `/api/auth/*` endpoints inside the rate-limited `apiRoutes` plugin. */
export function registerAuthRoutes(
  app: FastifyInstance,
  {
    auth,
    sessions,
  }: {
    auth?: AuthAppConfig
    sessions?: SessionManager
  },
): void {
  const throttle = auth ? createFailureThrottle(auth.loginMaxFailures) : null
  const allowedPhysicalMapUsers = new Set(auth?.physicalMapUsers.map((u) => u.toLowerCase()) ?? [])

  // Exempt from shared per-IP rate limit so team browsing bursts behind one NAT IP
  // never cause tab-focus session checks to return 429.
  app.get('/api/auth/session', { config: { rateLimit: false } }, async (req, reply) => {
    sendNoStore(reply)
    if (!auth || !sessions) {
      return { authEnabled: false, authenticated: true, user: null } satisfies AuthSessionResponse
    }

    const token = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME)
    const payload = token ? sessions.verify(token) : null
    if (!payload) {
      return reply.code(401).send({
        authEnabled: true,
        authenticated: false,
        user: null,
      } satisfies AuthSessionResponse)
    }

    try {
      const roles = await auth.provider.resolveRoles(payload.sub)
      if (!roles.authorized) {
        reply.header('Set-Cookie', serializeClearSessionCookie({ secure: isSecureCookie(auth.cookieSecure, req) }))
        return reply.code(403).send({
          authEnabled: true,
          authenticated: false,
          user: null,
          error: 'access_denied',
        } satisfies AuthSessionResponse)
      }
      return {
        authEnabled: true,
        authenticated: true,
        user: toAuthUser(
          {
            username: payload.sub,
            displayName: payload.dn,
            isAdmin: roles.isAdmin,
            isSuperAdmin: roles.isSuperAdmin,
            role: roles.role,
          },
          allowedPhysicalMapUsers,
        ),
        expiresAt: new Date(payload.exp * 1000).toISOString(),
      } satisfies AuthSessionResponse
    } catch (err) {
      if (err instanceof LdapUnavailableError) {
        req.log.warn({ err: err.message, user: payload.sub }, 'LDAP unavailable during session check')
        return reply.code(503).send({ error: 'auth_service_unavailable' })
      }
      throw err
    }
  })

  app.post<{ Body: unknown }>(
    '/api/auth/login',
    {
      bodyLimit: LOGIN_BODY_LIMIT_BYTES,
      ...(auth ? { config: { rateLimit: { max: auth.loginRateLimitMax, timeWindow: '1 minute' } } } : {}),
    },
    async (req, reply) => {
      sendNoStore(reply)
      if (!auth || !sessions || !throttle) {
        return reply.code(404).send({ error: 'auth_disabled' })
      }

      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : null
      const username = validateUsername(body?.username)
      const password = typeof body?.password === 'string' ? body.password : ''
      if (!username || !password.trim() || password.length > MAX_PASSWORD_LEN) {
        return reply.code(400).send({
          error: 'invalid_request',
          message: 'Username and password are required',
        })
      }

      const throttleKey = `${req.ip}::${username.toLowerCase()}`
      const retryAfter = throttle.tryStart(throttleKey)
      if (retryAfter !== null) {
        req.log.warn({ audit: 'auth_login_throttled', user: username, ip: req.ip }, 'login throttled')
        return reply
          .header('Retry-After', String(retryAfter))
          .code(429)
          .send({
            error: 'too_many_attempts',
            message: 'Too many failed login attempts. Please try again later.',
          })
      }

      let outcome: 'success' | 'failure' | 'neutral' = 'neutral'
      try {
        const result = await auth.provider.authenticate(username, password)
        if (result.status === 'invalid_credentials') {
          outcome = 'failure'
          req.log.warn({ audit: 'auth_login_failed', user: username, ip: req.ip }, 'login failed')
          return reply.code(401).send({
            error: 'invalid_credentials',
            message: 'Invalid username or password',
          })
        }
        if (result.status === 'forbidden') {
          req.log.warn({ audit: 'auth_login_denied', user: username, ip: req.ip }, 'login denied: account unauthorized')
          return reply.code(403).send({
            error: 'access_denied',
            message: 'Access denied: your account is not authorized',
          })
        }

        outcome = 'success'
        const signed = sessions.sign(result.user.username, result.user.displayName)
        reply.header(
          'Set-Cookie',
          serializeSessionCookie(signed.token, {
            maxAgeSeconds: sessions.ttlSeconds,
            secure: isSecureCookie(auth.cookieSecure, req),
          }),
        )
        req.log.info(
          { audit: 'auth_login_success', user: result.user.username, role: result.user.role, ip: req.ip },
          'login succeeded',
        )
        return {
          authenticated: true,
          user: toAuthUser(result.user, allowedPhysicalMapUsers),
          expiresAt: new Date(signed.expiresAtMs).toISOString(),
        } satisfies AuthLoginResponse
      } catch (err) {
        if (err instanceof LdapUnavailableError) {
          req.log.error({ err: err.message, user: username, ip: req.ip }, 'LDAP authentication unavailable')
          return reply.code(503).send({
            error: 'auth_service_unavailable',
            message: 'Authentication service is temporarily unavailable',
          })
        }
        throw err
      } finally {
        throttle.finish(throttleKey, outcome)
      }
    },
  )

  app.post('/api/auth/logout', async (req, reply) => {
    sendNoStore(reply)
    if (!auth || !sessions) {
      return { ok: true }
    }
    const token = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME)
    const payload = token ? sessions.verify(token) : null
    if (payload) {
      sessions.revoke(payload.sid, payload.exp)
      req.log.info({ audit: 'auth_logout', user: payload.sub, ip: req.ip }, 'user logged out')
    }
    reply.header('Set-Cookie', serializeClearSessionCookie({ secure: isSecureCookie(auth.cookieSecure, req) }))
    return { ok: true }
  })
}
