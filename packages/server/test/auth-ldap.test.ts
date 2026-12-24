import { beforeEach, describe, expect, test } from 'vitest'
import { InvalidCredentialsError } from 'ldapts'
import {
  LdapUnavailableError,
  ROLE_RETRY_BACKOFF_MS,
  STALE_ROLE_GRACE_MS,
  buildGroupFilter,
  createLdapAuthProvider,
  escapeLdapDnValue,
  escapeLdapFilter,
  validateUsername,
  type LdapAuthConfig,
  type LdapClientLike,
  type LdapSearchEntry,
} from '../src/auth/ldap'
import { authFromEnv, canUserViewPhysicalMap } from '../src/auth/config'

const BASE_CONFIG: LdapAuthConfig = {
  url: 'ldaps://ldap.example.com:636',
  tlsVerify: true,
  baseDn: 'dc=example,dc=com',
  userDn: 'cn=users,cn=accounts',
  groupDn: 'cn=groups,cn=accounts',
  userAttr: 'uid',
  bindUserDn: 'uid=svc-ldap,cn=users,cn=accounts,dc=example,dc=com',
  bindUserPassword: 'bind-password',
  superAdminGroups: ['net-superadmins', 'net-core'],
  adminGroups: ['net-ops', 'net-tools'],
  timeoutMs: 10_000,
  groupCacheTtlMs: 300_000,
}

interface FakeUserEntry {
  password: string
  cn?: string | string[]
  nsAccountLock?: string | string[]
}

interface FakeClientOptions {
  validUsers?: Record<string, FakeUserEntry | undefined>
  userGroups?: Record<string, string[]>
  failBind?: Error
  failUserBind?: Error
  failGroupSearch?: Error
  emptyUserSearch?: boolean
  onSearch?: (baseDn: string, filter: string) => void
  onBind?: (dn: string, password?: string) => void
  delayGroupMs?: number
}

function makeFakeClientFactory(opts: FakeClientOptions = {}) {
  let created = 0
  let unbound = 0
  const factory = (): LdapClientLike => {
    created++
    let lastUserBound: string | null = null
    return {
      async bind(dn: string, password?: string) {
        opts.onBind?.(dn, password)
        if (opts.failBind) throw opts.failBind
        if (dn === BASE_CONFIG.bindUserDn) {
          if (password !== BASE_CONFIG.bindUserPassword) throw new InvalidCredentialsError('bad service bind')
          return
        }
        if (opts.failUserBind) throw opts.failUserBind
        const match = /^uid=([^,]+),/.exec(dn)
        const uid = (match?.[1] ?? '').toLowerCase()
        const record = opts.validUsers?.[uid]
        if (!record || record.password !== password) {
          throw new InvalidCredentialsError('invalid credentials')
        }
        lastUserBound = uid
      },
      async search(baseDN, options) {
        const filter = options?.filter ?? ''
        opts.onSearch?.(baseDN, filter)
        if (baseDN.startsWith(BASE_CONFIG.userDn)) {
          if (opts.emptyUserSearch) return { searchEntries: [] }
          const filterUidMatch = /\(uid=([^)]+)\)/.exec(filter)
          const uid = (filterUidMatch?.[1] ?? lastUserBound ?? '').toLowerCase()
          if (!uid) return { searchEntries: [] }
          if (opts.validUsers) {
            const rec = opts.validUsers[uid]
            if (!rec) return { searchEntries: [] }
            const entry: LdapSearchEntry = {
              dn: `uid=${uid},${BASE_CONFIG.userDn},${BASE_CONFIG.baseDn}`,
              uid,
              cn: rec.cn ?? uid,
              ...(rec.nsAccountLock !== undefined ? { nsAccountLock: rec.nsAccountLock } : {}),
            }
            return { searchEntries: [entry] }
          }
          if (opts.userGroups && !(uid in opts.userGroups)) return { searchEntries: [] }
          const entry: LdapSearchEntry = {
            dn: `uid=${uid},${BASE_CONFIG.userDn},${BASE_CONFIG.baseDn}`,
            uid,
            cn: uid,
          }
          return { searchEntries: [entry] }
        }
        if (opts.failGroupSearch) throw opts.failGroupSearch
        if (opts.delayGroupMs) await new Promise((r) => setTimeout(r, opts.delayGroupMs))
        const uidMatch = /\(memberUid=([^)]+)\)/.exec(filter)
        const uid = uidMatch?.[1] ?? ''
        const groups = opts.userGroups?.[uid] ?? []
        return { searchEntries: groups.map((cn) => ({ cn })) }
      },
      async unbind() {
        unbound++
      },
    }
  }
  return { factory, getCreated: () => created, getUnbound: () => unbound }
}

describe('LDAP escaping and username validation', () => {
  test('test_escapeLdapFilter_escapesSpecialRfc4515Chars', () => {
    expect(escapeLdapFilter('alice.smith-1_2')).toBe('alice.smith-1_2')
    expect(escapeLdapFilter('a*b(c)d\\e\0f')).toBe('a\\2ab\\28c\\29d\\5ce\\00f')
  })

  test('test_escapeLdapDnValue_escapesSpecialRfc4514Chars', () => {
    expect(escapeLdapDnValue('alice')).toBe('alice')
    expect(escapeLdapDnValue('a,b+c"d\\e<f>g;h=i')).toBe('a\\,b\\+c\\"d\\\\e\\<f\\>g\\;h\\=i')
    expect(escapeLdapDnValue('#lead')).toBe('\\#lead')
    expect(escapeLdapDnValue(' padded ')).toBe('\\ padded\\ ')
  })

  test('test_validateUsername_acceptsNormalAndRejectsControlOrBlank', () => {
    expect(validateUsername('  alice  ')).toBe('alice')
    expect(validateUsername('j.doe-1_2')).toBe('j.doe-1_2')
    expect(validateUsername('')).toBeNull()
    expect(validateUsername('   ')).toBeNull()
    expect(validateUsername('bad\0user')).toBeNull()
    expect(validateUsername('bad\nuser')).toBeNull()
    expect(validateUsername('a'.repeat(129))).toBeNull()
    expect(validateUsername(123)).toBeNull()
  })

  test('test_buildGroupFilter_combinesGroupsAndMembershipAttributesSafely', () => {
    const filter = buildGroupFilter(
      ['net-superadmins', 'net-ops'],
      'uid=alice,cn=users,cn=accounts,dc=example,dc=com',
      'alice',
    )
    expect(filter).toBe(
      '(&(|(cn=net-superadmins)(cn=net-ops))(|(member=uid=alice,cn=users,cn=accounts,dc=example,dc=com)(uniqueMember=uid=alice,cn=users,cn=accounts,dc=example,dc=com)(memberUid=alice)))',
    )
  })
})

describe('createLdapAuthProvider', () => {
  test('test_authenticate_emptyPassword_rejectedBeforeBind', async () => {
    const mock = makeFakeClientFactory()
    const provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock.factory })

    expect(await provider.authenticate('alice', '')).toEqual({ status: 'invalid_credentials' })
    expect(await provider.authenticate('alice', '   ')).toEqual({ status: 'invalid_credentials' })
    expect(mock.getCreated()).toBe(0)
  })

  test('test_authenticate_superAdminUser_returnsSuperAdminRoleAndUnbinds', async () => {
    const mock = makeFakeClientFactory({
      validUsers: { alice: { password: 'secret', cn: ['Alice Example'] } },
      userGroups: { alice: ['NET-SUPERADMINS'] },
    })
    const provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock.factory })

    const res = await provider.authenticate('alice', 'secret')
    expect(res).toEqual({
      status: 'ok',
      user: {
        username: 'alice',
        displayName: 'Alice Example',
        isAdmin: true,
        isSuperAdmin: true,
        role: 'super_admin',
      },
    })
    expect(mock.getUnbound()).toBe(mock.getCreated())
  })

  test('test_authenticate_adminUser_returnsAdminRoleWithoutSuperAdmin', async () => {
    const mock = makeFakeClientFactory({
      validUsers: { bob: { password: 'secret', cn: 'Bob Ops' } },
      userGroups: { bob: ['net-ops'] },
    })
    const provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock.factory })

    const res = await provider.authenticate('bob', 'secret')
    expect(res).toEqual({
      status: 'ok',
      user: {
        username: 'bob',
        displayName: 'Bob Ops',
        isAdmin: true,
        isSuperAdmin: false,
        role: 'admin',
      },
    })
  })

  test('test_authenticate_validUserNotInConfiguredGroups_returnsUserRole', async () => {
    const mock = makeFakeClientFactory({
      validUsers: { outsider: { password: 'secret', cn: 'Regular Viewer' } },
      userGroups: { outsider: ['some-other-group'] },
    })
    const provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock.factory })

    const res = await provider.authenticate('outsider', 'secret')
    expect(res).toEqual({
      status: 'ok',
      user: {
        username: 'outsider',
        displayName: 'Regular Viewer',
        isAdmin: false,
        isSuperAdmin: false,
        role: 'user',
      },
    })
    expect(mock.getUnbound()).toBe(mock.getCreated())
  })

  test('test_authenticate_noAdminGroupsConfigured_returnsUserRoleWithoutGroupSearch', async () => {
    const searchedBases: string[] = []
    const mock = makeFakeClientFactory({
      validUsers: { viewer: { password: 'secret', cn: 'Viewer Only' } },
      onSearch: (base) => searchedBases.push(base),
    })
    const provider = createLdapAuthProvider(
      { ...BASE_CONFIG, superAdminGroups: [], adminGroups: [] },
      { clientFactory: mock.factory },
    )

    const res = await provider.authenticate('viewer', 'secret')
    expect(res).toEqual({
      status: 'ok',
      user: {
        username: 'viewer',
        displayName: 'Viewer Only',
        isAdmin: false,
        isSuperAdmin: false,
        role: 'user',
      },
    })
    expect(searchedBases.every((b) => !b.startsWith(BASE_CONFIG.groupDn))).toBe(true)
    expect(mock.getUnbound()).toBe(mock.getCreated())
  })

  test('test_authenticate_lockedAccountEntry_returnsInvalidCredentials', async () => {
    const mock = makeFakeClientFactory({
      validUsers: { locked: { password: 'secret', nsAccountLock: 'TRUE' } },
    })
    const provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock.factory })

    expect(await provider.authenticate('locked', 'secret')).toEqual({ status: 'invalid_credentials' })
    expect(mock.getUnbound()).toBe(mock.getCreated())
  })

  test('test_authenticate_wrongPassword_returnsInvalidCredentials', async () => {
    const mock = makeFakeClientFactory({
      validUsers: { alice: { password: 'correct' } },
      userGroups: { alice: ['net-superadmins'] },
    })
    const provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock.factory })

    const res = await provider.authenticate('alice', 'wrong')
    expect(res).toEqual({ status: 'invalid_credentials' })
    expect(mock.getUnbound()).toBe(mock.getCreated())
  })

  test('test_authenticate_injectionPayload_isEscapedInDnAndFilter', async () => {
    const seenDns: string[] = []
    const seenFilters: string[] = []
    const mock = makeFakeClientFactory({
      onBind: (dn) => seenDns.push(dn),
      onSearch: (_base, f) => seenFilters.push(f),
    })
    const provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock.factory })

    const res = await provider.authenticate('alice,ou=evil*)(uid=*', 'pw')
    expect(res).toEqual({ status: 'invalid_credentials' })
    const userBindDn = seenDns.find((d) => d !== BASE_CONFIG.bindUserDn)
    expect(userBindDn).toContain('uid=alice\\,ou\\=evil*)(uid\\=*')
    expect(seenFilters).toHaveLength(0)
  })

  test('test_authenticate_ldapNetworkError_throwsLdapUnavailableAndUnbinds', async () => {
    const mock = makeFakeClientFactory({ failBind: new Error('ECONNREFUSED') })
    const provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock.factory })

    await expect(provider.authenticate('alice', 'secret')).rejects.toBeInstanceOf(LdapUnavailableError)
    expect(mock.getUnbound()).toBe(mock.getCreated())
  })

  test('test_resolveRoles_cachesWithinTtlDemotesRemovedAdminAndRevokesDeletedOrLockedAccount', async () => {
    let clock = 1_000_000
    const validUsers: Record<string, FakeUserEntry | undefined> = {
      alice: { password: 'secret', cn: 'Alice' },
    }
    const userGroups: Record<string, string[]> = { alice: ['net-ops'] }
    const mock = makeFakeClientFactory({ validUsers, userGroups })
    const provider = createLdapAuthProvider(BASE_CONFIG, {
      clientFactory: mock.factory,
      now: () => clock,
    })

    const r1 = await provider.resolveRoles('alice')
    expect(r1).toEqual({ authorized: true, isAdmin: true, isSuperAdmin: false, role: 'admin' })
    expect(mock.getCreated()).toBe(1)

    // Still cached at +299s
    clock += 299_000
    const r2 = await provider.resolveRoles('alice')
    expect(r2).toEqual(r1)
    expect(mock.getCreated()).toBe(1)

    // Removed from admin group and TTL elapsed -> demoted to regular read-only user
    userGroups.alice = []
    clock += 2_000
    const r3 = await provider.resolveRoles('alice')
    expect(r3).toEqual({ authorized: true, isAdmin: false, isSuperAdmin: false, role: 'user' })
    expect(mock.getCreated()).toBe(2)

    // Account inactivated (FreeIPA nsAccountLock=TRUE) -> revoked after TTL
    validUsers.alice = { password: 'secret', cn: 'Alice', nsAccountLock: 'TRUE' }
    clock += 301_000
    expect(await provider.resolveRoles('alice')).toEqual({ authorized: false })
    expect(mock.getCreated()).toBe(3)

    // Account deleted from LDAP -> remains unauthorized after TTL
    validUsers.alice = undefined
    clock += 301_000
    expect(await provider.resolveRoles('alice')).toEqual({ authorized: false })
    expect(mock.getCreated()).toBe(4)
  })

  test('test_resolveRoles_noAdminGroupsConfigured_verifiesUserWithoutGroupSearch', async () => {
    let clock = 1_000_000
    const searchedBases: string[] = []
    const validUsers: Record<string, FakeUserEntry | undefined> = {
      viewer: { password: 'secret' },
    }
    const mock = makeFakeClientFactory({
      validUsers,
      onSearch: (base) => searchedBases.push(base),
    })
    const provider = createLdapAuthProvider(
      { ...BASE_CONFIG, superAdminGroups: [], adminGroups: [] },
      { clientFactory: mock.factory, now: () => clock },
    )

    expect(await provider.resolveRoles('viewer')).toEqual({
      authorized: true,
      isAdmin: false,
      isSuperAdmin: false,
      role: 'user',
    })
    expect(searchedBases.every((b) => !b.startsWith(BASE_CONFIG.groupDn))).toBe(true)

    validUsers.viewer = undefined
    clock += 301_000
    expect(await provider.resolveRoles('viewer')).toEqual({ authorized: false })
  })

  test('test_resolveRoles_concurrentMisses_coalesceToSingleLdapQuery', async () => {
    const mock = makeFakeClientFactory({
      userGroups: { alice: ['net-superadmins'] },
      delayGroupMs: 25,
    })
    const provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock.factory })

    const results = await Promise.all(Array.from({ length: 8 }, () => provider.resolveRoles('alice')))
    expect(mock.getCreated()).toBe(1)
    for (const r of results) {
      expect(r).toEqual({ authorized: true, isAdmin: true, isSuperAdmin: true, role: 'super_admin' })
    }
  })

  test('test_resolveRoles_ldapOutage_throwsWithoutPoisoningCache', async () => {
    let fail = true
    const mock = makeFakeClientFactory({
      userGroups: { alice: ['net-ops'] },
    })
    const flakyFactory = (): LdapClientLike => {
      const inner = mock.factory()
      return {
        ...inner,
        async search(baseDN, opts) {
          if (fail) throw new Error('ETIMEDOUT')
          return inner.search(baseDN, opts)
        },
      }
    }
    const provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: flakyFactory })

    await expect(provider.resolveRoles('alice')).rejects.toBeInstanceOf(LdapUnavailableError)
    fail = false
    await expect(provider.resolveRoles('alice')).resolves.toEqual({
      authorized: true,
      isAdmin: true,
      isSuperAdmin: false,
      role: 'admin',
    })
  })

  describe('stale roles during an LDAP outage', () => {
    let clock: number
    let fail: boolean
    let userGroups: Record<string, string[]>
    let mock: ReturnType<typeof makeFakeClientFactory>
    let provider: ReturnType<typeof createLdapAuthProvider>

    beforeEach(() => {
      clock = 1_000_000
      fail = false
      userGroups = { alice: ['net-ops'] }
      mock = makeFakeClientFactory({ userGroups })
      const flakyFactory = (): LdapClientLike => {
        const inner = mock.factory()
        return {
          ...inner,
          async search(baseDN, opts) {
            if (fail) throw new Error('ETIMEDOUT')
            return inner.search(baseDN, opts)
          },
        }
      }
      provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: flakyFactory, now: () => clock })
    })

    test('test_resolveRoles_ldapDownAfterExpiry_servesLastKnownRolesAndBacksOff', async () => {
      const r1 = await provider.resolveRoles('alice')
      fail = true
      clock += 301_000
      await expect(provider.resolveRoles('alice')).resolves.toEqual(r1)
      const dialsAfterFallback = mock.getCreated()
      clock += 10_000
      await expect(provider.resolveRoles('alice')).resolves.toEqual(r1)
      expect(mock.getCreated()).toBe(dialsAfterFallback) // no re-dial within 30 s
      clock += ROLE_RETRY_BACKOFF_MS
      await expect(provider.resolveRoles('alice')).resolves.toEqual(r1)
      expect(mock.getCreated()).toBe(dialsAfterFallback + 1) // retries once the backoff ends
    })

    test('test_resolveRoles_ldapDownBeyondGrace_throwsUnavailable', async () => {
      await provider.resolveRoles('alice')
      fail = true
      clock += BASE_CONFIG.groupCacheTtlMs + STALE_ROLE_GRACE_MS + 1
      await expect(provider.resolveRoles('alice')).rejects.toBeInstanceOf(LdapUnavailableError)
    })

    test('test_resolveRoles_backoffNearGraceEnd_neverServesPastGrace', async () => {
      await provider.resolveRoles('alice')
      fail = true
      clock += BASE_CONFIG.groupCacheTtlMs + STALE_ROLE_GRACE_MS - 1_000
      await expect(provider.resolveRoles('alice')).resolves.toMatchObject({ authorized: true })
      clock += 2_000
      await expect(provider.resolveRoles('alice')).rejects.toBeInstanceOf(LdapUnavailableError)
    })

    test('test_resolveRoles_ldapRecoversAndAccountDisabled_refusesUser', async () => {
      await provider.resolveRoles('alice')
      fail = true
      clock += 301_000
      await expect(provider.resolveRoles('alice')).resolves.toMatchObject({ authorized: true })
      fail = false
      delete userGroups.alice
      clock += ROLE_RETRY_BACKOFF_MS + 1
      await expect(provider.resolveRoles('alice')).resolves.toEqual({ authorized: false })
    })
  })

  test('test_authenticate_mixedCaseUsername_canonicalizesUidAndUsesTwoBinds', async () => {
    const binds: string[] = []
    const groupFilters: string[] = []
    const mock = makeFakeClientFactory({
      validUsers: { alice: { password: 'secret', cn: 'Alice NetAdmin' } },
      userGroups: { alice: ['net-ops'] },
      onBind: (dn) => binds.push(dn),
      onSearch: (base, filter) => {
        if (base.startsWith(BASE_CONFIG.groupDn)) groupFilters.push(filter)
      },
    })
    const provider = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock.factory })

    const res = await provider.authenticate('Alice', 'secret')
    expect(res).toEqual({
      status: 'ok',
      user: {
        username: 'alice',
        displayName: 'Alice NetAdmin',
        isAdmin: true,
        isSuperAdmin: false,
        role: 'admin',
      },
    })
    // User bind first, then ONE service bind (no wasted initial service bind)
    expect(binds).toHaveLength(2)
    expect(binds[0]).toBe('uid=Alice,cn=users,cn=accounts,dc=example,dc=com')
    expect(binds[1]).toBe(BASE_CONFIG.bindUserDn)
    // Group filter uses canonical lowercase uid so case-sensitive memberUid matches
    expect(groupFilters[0]).toContain('(memberUid=alice)')
  })

  test('test_authenticate_inappropriateAuthOrInactivatedAccount_returnsInvalidCredentialsNot503', async () => {
    const err48 = Object.assign(new Error('Inappropriate auth'), { code: 48 })
    const mock48 = makeFakeClientFactory({ failUserBind: err48 })
    const p48 = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock48.factory })
    expect(await p48.authenticate('alice', 'pw')).toEqual({ status: 'invalid_credentials' })

    const err53 = Object.assign(new Error('Account inactivated. Contact system administrator.'), { code: 53 })
    const mock53 = makeFakeClientFactory({ failUserBind: err53 })
    const p53 = createLdapAuthProvider(BASE_CONFIG, { clientFactory: mock53.factory })
    expect(await p53.authenticate('alice', 'pw')).toEqual({ status: 'invalid_credentials' })
  })
})

describe('authFromEnv', () => {
  const VALID_ENV: Record<string, string> = {
    LDAP_URL: 'ldaps://ldap.example.com:636',
    LDAP_BASE_DN: 'dc=example,dc=com',
    LDAP_BIND_USER_DN: 'uid=svc,cn=users,cn=accounts,dc=example,dc=com',
    LDAP_BIND_USER_PASSWORD: 'bind-password',
    LDAP_SUPER_ADMIN_GROUPS: 'net-superadmins, net-core',
    LDAP_ADMIN_GROUPS: 'net-ops',
    SESSION_SECRET: 's'.repeat(64),
  }

  test('test_authFromEnv_unsetLdapUrl_returnsUndefined', () => {
    expect(authFromEnv({})).toBeUndefined()
    expect(authFromEnv({ LDAP_URL: '   ' })).toBeUndefined()
  })

  test('test_authFromEnv_validEnv_buildsConfigWithDefaults', () => {
    const cfg = authFromEnv(VALID_ENV)
    expect(cfg).toBeDefined()
    expect(cfg!.sessionTtlSeconds).toBe(3600)
    expect(cfg!.cookieSecure).toBe('auto')
    expect(cfg!.trustedOriginHosts).toEqual([])
    expect(cfg!.loginMaxFailures).toBe(5)
    expect(cfg!.ldap.tlsVerify).toBe(true)
    expect(cfg!.ldap.userDn).toBe('cn=users,cn=accounts')
    expect(cfg!.ldap.groupDn).toBe('cn=groups,cn=accounts')
    expect(cfg!.ldap.superAdminGroups).toEqual(['net-superadmins', 'net-core'])
    expect(cfg!.ldap.adminGroups).toEqual(['net-ops'])
  })

  test('test_authFromEnv_emptyAdminGroups_succeedsWithEmptyGroupLists', () => {
    const cfg = authFromEnv({ ...VALID_ENV, LDAP_SUPER_ADMIN_GROUPS: '', LDAP_ADMIN_GROUPS: '' })
    expect(cfg).toBeDefined()
    expect(cfg!.ldap.superAdminGroups).toEqual([])
    expect(cfg!.ldap.adminGroups).toEqual([])
  })

  test('test_authFromEnv_missingRequiredFields_throwsFailFast', () => {
    expect(() => authFromEnv({ ...VALID_ENV, LDAP_URL: 'http://ldap.example.com' })).toThrow(/LDAP_URL/)
    expect(() => authFromEnv({ ...VALID_ENV, LDAP_URL: 'ldaps://[bad' })).toThrow(/LDAP_URL/)
    expect(() => authFromEnv({ ...VALID_ENV, LDAP_URL: 'ldaps://' })).toThrow(/LDAP_URL/)
    expect(() => authFromEnv({ ...VALID_ENV, LDAP_BASE_DN: '' })).toThrow(/LDAP_BASE_DN/)
    expect(() => authFromEnv({ ...VALID_ENV, LDAP_BIND_USER_DN: '' })).toThrow(/LDAP_BIND_USER_DN/)
    expect(() => authFromEnv({ ...VALID_ENV, LDAP_BIND_USER_PASSWORD: '' })).toThrow(/LDAP_BIND_USER_PASSWORD/)
    expect(() => authFromEnv({ ...VALID_ENV, SESSION_SECRET: '' })).toThrow(/SESSION_SECRET/)
    expect(() => authFromEnv({ ...VALID_ENV, SESSION_SECRET: 'too-short' })).toThrow(/SESSION_SECRET/)
    expect(() =>
      authFromEnv({ ...VALID_ENV, SESSION_SECRET: 'your-secret-key-replace-this-with-strong-random-value' }),
    ).toThrow(/SESSION_SECRET/)
    expect(() =>
      authFromEnv({ ...VALID_ENV, SESSION_SECRET: 'changeme-changeme-changeme-changeme' }),
    ).toThrow(/SESSION_SECRET/)
  })

  test('test_authFromEnv_sessionTtlAboveTwoHours_throwsFailFast', () => {
    expect(authFromEnv({ ...VALID_ENV, SESSION_TTL_SECONDS: '7200' })!.sessionTtlSeconds).toBe(7200)
    expect(() => authFromEnv({ ...VALID_ENV, SESSION_TTL_SECONDS: '7201' })).toThrow(/SESSION_TTL_SECONDS.*7200/)
    expect(() => authFromEnv({ ...VALID_ENV, SESSION_TTL_SECONDS: '86400' })).toThrow(/SESSION_TTL_SECONDS.*7200/)
  })

  test('test_authFromEnv_physicalMapUsers_trimmedDeduplicatedLowercasedAndDefaultsEmpty', () => {
    expect(authFromEnv(VALID_ENV)!.physicalMapUsers).toEqual([])
    expect(authFromEnv({ ...VALID_ENV, PHYSICAL_MAP_USERS: ' ,  ' })!.physicalMapUsers).toEqual([])
    expect(
      authFromEnv({ ...VALID_ENV, PHYSICAL_MAP_USERS: ' Alice , BOB, ,bob , j.doe ' })!.physicalMapUsers,
    ).toEqual(['alice', 'bob', 'j.doe'])
  })
})

describe('canUserViewPhysicalMap', () => {
  test('test_canUserViewPhysicalMap_allowsAdminsAndAllowlistedUsersCaseInsensitively', () => {
    const allowed = new Set(['carol', 'j.doe'])
    expect(canUserViewPhysicalMap({ username: 'alice', isAdmin: true, isSuperAdmin: true }, new Set())).toBe(true)
    expect(canUserViewPhysicalMap({ username: 'bob', isAdmin: true, isSuperAdmin: false }, new Set())).toBe(true)
    expect(canUserViewPhysicalMap({ username: 'Carol', isAdmin: false, isSuperAdmin: false }, allowed)).toBe(true)
    expect(canUserViewPhysicalMap({ username: 'J.DOE', isAdmin: false, isSuperAdmin: false }, allowed)).toBe(true)
    expect(canUserViewPhysicalMap({ username: 'dave', isAdmin: false, isSuperAdmin: false }, allowed)).toBe(false)
    expect(canUserViewPhysicalMap({ username: 'carol', isAdmin: false, isSuperAdmin: false }, new Set())).toBe(false)
  })
})
