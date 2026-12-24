import { describe, expect, test } from 'vitest'
import { authRoleLabel, type AuthSessionResponse, type AuthUser } from '../src/auth'

describe('auth shared helpers', () => {
  test('test_authRoleLabel_superAdmin_returnsSuperAdminLabel', () => {
    expect(authRoleLabel('super_admin')).toBe('Super Admin')
  })

  test('test_authRoleLabel_admin_returnsAdminLabel', () => {
    expect(authRoleLabel('admin')).toBe('Admin')
  })

  test('test_authRoleLabel_user_returnsUserLabel', () => {
    expect(authRoleLabel('user')).toBe('User')
  })

  test('test_authSessionResponse_discriminatedUnion_typesMatchContract', () => {
    const disabled: AuthSessionResponse = { authEnabled: false, authenticated: true, user: null }
    const unauth: AuthSessionResponse = { authEnabled: true, authenticated: false, user: null }
    const user: AuthUser = {
      username: 'alice',
      displayName: 'Alice Example',
      isAdmin: true,
      isSuperAdmin: true,
      role: 'super_admin',
      canViewPhysicalMap: true,
    }
    const authed: AuthSessionResponse = {
      authEnabled: true,
      authenticated: true,
      user,
      expiresAt: '2026-12-01T17:00:00.000Z',
    }
    expect(disabled.authEnabled).toBe(false)
    expect(unauth.authenticated).toBe(false)
    expect(authed.user?.role).toBe('super_admin')
    expect(authed.user?.canViewPhysicalMap).toBe(true)
  })
})
