import { Client, InvalidCredentialsError } from 'ldapts'
import type { AuthRole, AuthUser } from '@net3d/shared'

export interface LdapAuthConfig {
  url: string
  tlsVerify: boolean
  baseDn: string
  userDn: string
  groupDn: string
  userAttr: string
  bindUserDn: string
  bindUserPassword: string
  superAdminGroups: string[]
  adminGroups: string[]
  timeoutMs: number
  groupCacheTtlMs: number
}

export interface LdapSearchEntry {
  dn?: string
  [attr: string]: unknown
}

export interface LdapClientLike {
  bind(dn: string, password?: string): Promise<void>
  search(
    baseDN: string,
    options?: { scope?: 'sub' | 'base' | 'one'; filter?: string; attributes?: string[] },
  ): Promise<{ searchEntries: LdapSearchEntry[] }>
  unbind(): Promise<void>
}

export type RoleResolution =
  | { authorized: true; isAdmin: boolean; isSuperAdmin: boolean; role: AuthRole }
  | { authorized: false }

export type LdapAuthenticatedUser = Omit<AuthUser, 'canViewPhysicalMap'>

export type AuthenticateOutcome =
  | { status: 'ok'; user: LdapAuthenticatedUser }
  | { status: 'invalid_credentials' }
  | { status: 'forbidden' }

export interface AuthProvider {
  authenticate(username: string, password: string): Promise<AuthenticateOutcome>
  resolveRoles(username: string): Promise<RoleResolution>
}

/** Thrown when LDAP cannot be reached or the service bind/query fails unexpectedly. */
export class LdapUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'LdapUnavailableError'
  }
}

const MAX_USERNAME_LEN = 128

/** How long past cache expiry the last known roles are served while LDAP is unreachable. */
export const STALE_ROLE_GRACE_MS = 30 * 60_000
/** Minimum wait between LDAP re-dials for a user being served stale roles. */
export const ROLE_RETRY_BACKOFF_MS = 30_000

/** Validate and normalize a login username; rejects blanks and control characters. */
export function validateUsername(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_USERNAME_LEN) return null
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return null
  }
  return trimmed
}

/** Escape a value for RFC 4515 LDAP search filters. */
export function escapeLdapFilter(value: string): string {
  return value.replace(/[\\*()\0]/g, (ch) => {
    switch (ch) {
      case '\\':
        return '\\5c'
      case '*':
        return '\\2a'
      case '(':
        return '\\28'
      case ')':
        return '\\29'
      case '\0':
        return '\\00'
      default:
        return ch
    }
  })
}

/** Escape an RDN attribute value per RFC 4514 to prevent DN injection. */
export function escapeLdapDnValue(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!
    if (ch === '\0') {
      out += '\\00'
    } else if ('\\,+"<>;='.includes(ch)) {
      out += `\\${ch}`
    } else if (i === 0 && (ch === ' ' || ch === '#')) {
      out += `\\${ch}`
    } else if (i === value.length - 1 && ch === ' ') {
      out += '\\ '
    } else {
      out += ch
    }
  }
  return out
}

/** Build a single batched RFC 4515 filter matching any configured group via member, uniqueMember, or memberUid. */
export function buildGroupFilter(groups: readonly string[], userDn: string, username: string): string {
  const cnClauses = groups.map((g) => `(cn=${escapeLdapFilter(g)})`).join('')
  const cnGroup = groups.length === 1 ? cnClauses : `(|${cnClauses})`
  const escDn = escapeLdapFilter(userDn)
  const escUid = escapeLdapFilter(username)
  return `(&${cnGroup}(|(member=${escDn})(uniqueMember=${escDn})(memberUid=${escUid})))`
}

function isUserAuthFailure(err: unknown): boolean {
  if (err instanceof InvalidCredentialsError) return true
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    // 49 = invalidCredentials, 32 = noSuchObject, 34 = invalidDNSyntax, 48 = inappropriateAuth (no password set)
    if (code === 49 || code === 32 || code === 34 || code === 48) return true
    // 53 = unwillingToPerform when FreeIPA account is inactivated/locked/expired
    if (code === 53 && err instanceof Error && /inactivat|lock|expir/i.test(err.message)) return true
  }
  return false
}

function firstStringAttr(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (Buffer.isBuffer(value)) return value.toString('utf8').trim() || null
  if (Array.isArray(value)) {
    for (const item of value) {
      const s = firstStringAttr(item)
      if (s) return s
    }
  }
  return null
}

function isAccountLocked(entry: LdapSearchEntry): boolean {
  const raw = entry.nsAccountLock
  const vals = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : []
  return vals.some((v) => {
    const s = typeof v === 'string' ? v : Buffer.isBuffer(v) ? v.toString('utf8') : ''
    return s.trim().toLowerCase() === 'true'
  })
}

function extractEntryCns(entry: LdapSearchEntry): string[] {
  const raw = entry.cn
  if (typeof raw === 'string') return [raw.trim().toLowerCase()].filter(Boolean)
  if (Buffer.isBuffer(raw)) return [raw.toString('utf8').trim().toLowerCase()].filter(Boolean)
  if (Array.isArray(raw)) {
    return raw
      .map((v) => (typeof v === 'string' ? v : Buffer.isBuffer(v) ? v.toString('utf8') : ''))
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  }
  return []
}

function defaultClientFactory(config: LdapAuthConfig): () => LdapClientLike {
  return () =>
    new Client({
      url: config.url,
      timeout: config.timeoutMs,
      connectTimeout: config.timeoutMs,
      ...(config.url.startsWith('ldaps://')
        ? { tlsOptions: { rejectUnauthorized: config.tlsVerify } }
        : {}),
    })
}

export function createLdapAuthProvider(
  config: LdapAuthConfig,
  opts?: { clientFactory?: () => LdapClientLike; now?: () => number },
): AuthProvider {
  const makeClient = opts?.clientFactory ?? defaultClientFactory(config)
  const now = opts?.now ?? Date.now

  const userBaseDn = config.userDn ? `${config.userDn},${config.baseDn}` : config.baseDn
  const groupBaseDn = config.groupDn ? `${config.groupDn},${config.baseDn}` : config.baseDn

  const superAdminSet = new Set(config.superAdminGroups.map((g) => g.toLowerCase()))
  const adminSet = new Set(config.adminGroups.map((g) => g.toLowerCase()))
  const allGroups = [...new Set([...config.superAdminGroups, ...config.adminGroups])]

  const roleCache = new Map<string, { value: RoleResolution; expiresAt: number; verifiedAt: number }>()
  const cacheRoles = (key: string, value: RoleResolution): void => {
    const t = now()
    roleCache.set(key, { value, expiresAt: t + config.groupCacheTtlMs, verifiedAt: t })
  }
  const inFlight = new Map<string, Promise<RoleResolution>>()

  const buildUserDn = (username: string): string =>
    `${config.userAttr}=${escapeLdapDnValue(username)},${userBaseDn}`

  const classifyGroups = (entries: readonly LdapSearchEntry[]): RoleResolution => {
    let isSuperAdmin = false
    let isAdmin = false
    for (const entry of entries) {
      for (const cn of extractEntryCns(entry)) {
        if (superAdminSet.has(cn)) {
          isSuperAdmin = true
          isAdmin = true
        } else if (adminSet.has(cn)) {
          isAdmin = true
        }
      }
    }
    return {
      authorized: true,
      isAdmin,
      isSuperAdmin,
      role: isSuperAdmin ? 'super_admin' : isAdmin ? 'admin' : 'user',
    }
  }

  const lookupUserOnClient = async (
    client: LdapClientLike,
    username: string,
  ): Promise<{ username: string; userDn: string; displayName: string | null } | null> => {
    const { searchEntries } = await client.search(userBaseDn, {
      scope: 'sub',
      filter: `(${config.userAttr}=${escapeLdapFilter(username)})`,
      attributes: [config.userAttr, 'cn', 'nsAccountLock'],
    })
    if (searchEntries.length === 0) return null
    const entry = searchEntries[0]!
    if (isAccountLocked(entry)) return null
    const canonicalUsername = firstStringAttr(entry[config.userAttr]) ?? username
    const canonicalUserDn =
      typeof entry.dn === 'string' && entry.dn.trim() ? entry.dn.trim() : buildUserDn(canonicalUsername)
    const displayName = firstStringAttr(entry.cn)
    return { username: canonicalUsername, userDn: canonicalUserDn, displayName }
  }

  const queryRolesOnClient = async (
    client: LdapClientLike,
    userDn: string,
    username: string,
  ): Promise<RoleResolution> => {
    if (allGroups.length === 0) {
      return { authorized: true, isAdmin: false, isSuperAdmin: false, role: 'user' }
    }
    const filter = buildGroupFilter(allGroups, userDn, username)
    const { searchEntries } = await client.search(groupBaseDn, {
      scope: 'sub',
      filter,
      attributes: ['cn'],
    })
    return classifyGroups(searchEntries)
  }

  const fetchRolesFresh = async (username: string): Promise<RoleResolution> => {
    const client = makeClient()
    try {
      await client.bind(config.bindUserDn, config.bindUserPassword)
      const userEntry = await lookupUserOnClient(client, username)
      if (!userEntry) {
        const denied: RoleResolution = { authorized: false }
        cacheRoles(username.toLowerCase(), denied)
        return denied
      }
      const roles = await queryRolesOnClient(client, userEntry.userDn, userEntry.username)
      cacheRoles(username.toLowerCase(), roles)
      return roles
    } catch (err) {
      throw new LdapUnavailableError(
        `LDAP role lookup failed: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      )
    } finally {
      await client.unbind().catch(() => {})
    }
  }

  return {
    async authenticate(rawUsername: string, password: string): Promise<AuthenticateOutcome> {
      const username = validateUsername(rawUsername)
      if (!username || typeof password !== 'string' || password.trim().length === 0) {
        return { status: 'invalid_credentials' }
      }

      const client = makeClient()
      try {
        // Bind directly as the user first (avoids a wasted initial service bind
        // and fails fast on wrong passwords without revealing directory details).
        const userDn = buildUserDn(username)
        try {
          await client.bind(userDn, password)
        } catch (err) {
          if (isUserAuthFailure(err)) return { status: 'invalid_credentials' }
          throw new LdapUnavailableError(
            `LDAP user bind failed: ${err instanceof Error ? err.message : String(err)}`,
            { cause: err },
          )
        }

        // Bind once with the service account for both canonical user lookup and
        // group membership checks (user entries may lack read ACLs on groups).
        try {
          await client.bind(config.bindUserDn, config.bindUserPassword)
        } catch (err) {
          throw new LdapUnavailableError(
            `LDAP service bind failed: ${err instanceof Error ? err.message : String(err)}`,
            { cause: err },
          )
        }

        let userEntry: { username: string; userDn: string; displayName: string | null } | null
        try {
          userEntry = await lookupUserOnClient(client, username)
        } catch (err) {
          throw new LdapUnavailableError(
            `LDAP user lookup failed: ${err instanceof Error ? err.message : String(err)}`,
            { cause: err },
          )
        }
        if (!userEntry) return { status: 'invalid_credentials' }

        let roles: RoleResolution
        try {
          roles = await queryRolesOnClient(client, userEntry.userDn, userEntry.username)
        } catch (err) {
          throw new LdapUnavailableError(
            `LDAP group check failed: ${err instanceof Error ? err.message : String(err)}`,
            { cause: err },
          )
        }

        cacheRoles(userEntry.username.toLowerCase(), roles)

        if (!roles.authorized) {
          return { status: 'forbidden' }
        }

        return {
          status: 'ok',
          user: {
            username: userEntry.username,
            displayName: userEntry.displayName,
            isAdmin: roles.isAdmin,
            isSuperAdmin: roles.isSuperAdmin,
            role: roles.role,
          },
        }
      } finally {
        await client.unbind().catch(() => {})
      }
    },

    async resolveRoles(rawUsername: string): Promise<RoleResolution> {
      const username = validateUsername(rawUsername)
      if (!username) return { authorized: false }
      const key = username.toLowerCase()
      const cached = roleCache.get(key)
      if (cached && cached.expiresAt > now()) {
        return cached.value
      }
      const existing = inFlight.get(key)
      if (existing) return existing
      const promise = fetchRolesFresh(username)
        .catch((err: unknown) => {
          // Only a failed lookup falls back; an LDAP answer (even a revocation) always wins.
          const stale = roleCache.get(key)
          const graceEnd = stale ? stale.verifiedAt + config.groupCacheTtlMs + STALE_ROLE_GRACE_MS : 0
          if (!(err instanceof LdapUnavailableError) || !stale || now() > graceEnd) throw err
          stale.expiresAt = Math.min(now() + ROLE_RETRY_BACKOFF_MS, graceEnd)
          return stale.value
        })
        .finally(() => {
          inFlight.delete(key)
        })
      inFlight.set(key, promise)
      return promise
    },
  }
}
