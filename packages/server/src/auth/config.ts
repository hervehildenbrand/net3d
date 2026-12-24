import { createLdapAuthProvider, type AuthProvider, type LdapAuthConfig } from './ldap'

export type CookieSecureMode = 'auto' | 'true' | 'false'

export interface AuthAppConfig {
  provider: AuthProvider
  sessionSecret: string
  sessionTtlSeconds: number
  cookieSecure: CookieSecureMode
  trustedOriginHosts: string[]
  loginMaxFailures: number
  loginRateLimitMax: number
  /** Lowercase deduplicated usernames permitted to view the global physical map. */
  physicalMapUsers: string[]
  /** Non-sensitive LDAP summary for startup logging / diagnostics. */
  ldap: Omit<LdapAuthConfig, 'bindUserPassword'>
}

/** True when an authenticated LDAP user is allowed to view the global physical map. */
export function canUserViewPhysicalMap(
  user: { username: string; isAdmin: boolean; isSuperAdmin: boolean },
  allowedUsers: ReadonlySet<string>,
): boolean {
  return user.isSuperAdmin || user.isAdmin || allowedUsers.has(user.username.trim().toLowerCase())
}

const DEFAULT_USER_DN = 'cn=users,cn=accounts'
const DEFAULT_GROUP_DN = 'cn=groups,cn=accounts'
const DEFAULT_USER_ATTR = 'uid'
const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_GROUP_CACHE_TTL_SECONDS = 300
const DEFAULT_SESSION_TTL_SECONDS = 3600
export const MAX_SESSION_TTL_SECONDS = 7200 // 2 hours hard maximum
const DEFAULT_LOGIN_MAX_FAILURES = 5
const DEFAULT_LOGIN_RATE_LIMIT_MAX = 60
const MIN_SESSION_SECRET_LEN = 32

function parsePositiveInt(name: string, raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback
  const trimmed = raw.trim()
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error(`${name} must be a positive integer`)
  }
  return Number(trimmed)
}

function parseCsvList(raw: string | undefined): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function isPlaceholderSecret(secret: string): boolean {
  const lower = secret.toLowerCase()
  return (
    lower.startsWith('your-secret-key') ||
    lower.startsWith('changeme') ||
    lower.startsWith('replace-me')
  )
}

/**
 * Parse LDAP authentication configuration from environment variables.
 *
 * Returns `undefined` when `LDAP_URL` is unset/blank (keeping showcase/demo open).
 * When `LDAP_URL` is set, strictly validates all required parameters and throws
 * at boot rather than starting partially configured or fail-open.
 */
export function authFromEnv(env: NodeJS.ProcessEnv = process.env): AuthAppConfig | undefined {
  const rawUrl = env.LDAP_URL?.trim()
  if (!rawUrl) return undefined

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    throw new Error('LDAP_URL must be a valid ldaps:// or ldap:// URL')
  }
  if ((parsedUrl.protocol !== 'ldaps:' && parsedUrl.protocol !== 'ldap:') || !parsedUrl.hostname) {
    throw new Error('LDAP_URL must start with ldaps:// or ldap:// and include a hostname')
  }

  const baseDn = env.LDAP_BASE_DN?.trim()
  if (!baseDn) throw new Error('LDAP_BASE_DN is required when LDAP_URL is set')

  const bindUserDn = env.LDAP_BIND_USER_DN?.trim()
  if (!bindUserDn) throw new Error('LDAP_BIND_USER_DN is required when LDAP_URL is set')

  const bindUserPassword = env.LDAP_BIND_USER_PASSWORD
  if (!bindUserPassword || !bindUserPassword.trim()) {
    throw new Error('LDAP_BIND_USER_PASSWORD is required when LDAP_URL is set')
  }

  const superAdminGroups = parseCsvList(env.LDAP_SUPER_ADMIN_GROUPS)
  const adminGroups = parseCsvList(env.LDAP_ADMIN_GROUPS)

  const sessionSecret = env.SESSION_SECRET?.trim()
  if (!sessionSecret || sessionSecret.length < MIN_SESSION_SECRET_LEN || isPlaceholderSecret(sessionSecret)) {
    throw new Error(
      `SESSION_SECRET must be a strong random value of at least ${MIN_SESSION_SECRET_LEN} characters (generate with: openssl rand -hex 32)`,
    )
  }

  const rawSecure = (env.SESSION_COOKIE_SECURE?.trim() || 'auto').toLowerCase()
  if (rawSecure !== 'auto' && rawSecure !== 'true' && rawSecure !== 'false') {
    throw new Error('SESSION_COOKIE_SECURE must be one of: auto, true, false')
  }

  const tlsVerify = (env.LDAP_TLS_VERIFY?.trim() ?? 'true').toLowerCase() !== 'false'
  const userDn = env.LDAP_USER_DN?.trim() ?? DEFAULT_USER_DN
  const groupDn = env.LDAP_GROUP_DN?.trim() ?? DEFAULT_GROUP_DN
  const userAttr = env.LDAP_USER_ATTR?.trim() || DEFAULT_USER_ATTR
  const timeoutMs = parsePositiveInt('LDAP_TIMEOUT_MS', env.LDAP_TIMEOUT_MS, DEFAULT_TIMEOUT_MS)
  const groupCacheTtlSeconds = parsePositiveInt(
    'LDAP_GROUP_CACHE_TTL_SECONDS',
    env.LDAP_GROUP_CACHE_TTL_SECONDS,
    DEFAULT_GROUP_CACHE_TTL_SECONDS,
  )
  const sessionTtlSeconds = parsePositiveInt(
    'SESSION_TTL_SECONDS',
    env.SESSION_TTL_SECONDS,
    DEFAULT_SESSION_TTL_SECONDS,
  )
  if (sessionTtlSeconds > MAX_SESSION_TTL_SECONDS) {
    throw new Error(
      `SESSION_TTL_SECONDS must be at most ${MAX_SESSION_TTL_SECONDS} seconds (2 hours)`,
    )
  }
  const loginMaxFailures = parsePositiveInt(
    'AUTH_LOGIN_MAX_FAILURES',
    env.AUTH_LOGIN_MAX_FAILURES,
    DEFAULT_LOGIN_MAX_FAILURES,
  )
  const loginRateLimitMax = parsePositiveInt(
    'AUTH_LOGIN_RATE_LIMIT_MAX',
    env.AUTH_LOGIN_RATE_LIMIT_MAX,
    DEFAULT_LOGIN_RATE_LIMIT_MAX,
  )
  const trustedOriginHosts = parseCsvList(env.TRUSTED_ORIGIN_HOSTS)
  const physicalMapUsers = [...new Set(parseCsvList(env.PHYSICAL_MAP_USERS).map((u) => u.toLowerCase()))]

  const ldapConfig: LdapAuthConfig = {
    url: rawUrl,
    tlsVerify,
    baseDn,
    userDn,
    groupDn,
    userAttr,
    bindUserDn,
    bindUserPassword,
    superAdminGroups,
    adminGroups,
    timeoutMs,
    groupCacheTtlMs: groupCacheTtlSeconds * 1000,
  }

  const { bindUserPassword: _omitted, ...ldapSummary } = ldapConfig

  return {
    provider: createLdapAuthProvider(ldapConfig),
    sessionSecret,
    sessionTtlSeconds,
    cookieSecure: rawSecure,
    trustedOriginHosts,
    loginMaxFailures,
    loginRateLimitMax,
    physicalMapUsers,
    ldap: ldapSummary,
  }
}
