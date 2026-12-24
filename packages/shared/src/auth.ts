/** Authenticated user privilege tier derived from LDAP authentication and optional group membership. */
export type AuthRole = 'super_admin' | 'admin' | 'user'

/** Authenticated user identity returned by `/api/auth/session` and `/api/auth/login`. */
export interface AuthUser {
  username: string
  displayName: string | null
  isAdmin: boolean
  isSuperAdmin: boolean
  role: AuthRole
  canViewPhysicalMap: boolean
}

/** Response body from `GET /api/auth/session`. */
export type AuthSessionResponse =
  | { authEnabled: false; authenticated: true; user: null }
  | { authEnabled: true; authenticated: true; user: AuthUser; expiresAt: string }
  | { authEnabled: true; authenticated: false; user: null; error?: string }

/** Successful response body from `POST /api/auth/login`. */
export interface AuthLoginResponse {
  authenticated: true
  user: AuthUser
  expiresAt: string
}

/** Human-readable badge label for an authenticated user's role. */
export function authRoleLabel(role: AuthRole): string {
  if (role === 'super_admin') return 'Super Admin'
  if (role === 'admin') return 'Admin'
  return 'User'
}
