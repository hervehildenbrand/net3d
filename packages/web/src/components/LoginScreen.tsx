import { useEffect, useState, type FormEvent } from 'react'
import type { LoginResult } from '../hooks/useAuth'
import { theme } from '../theme'
import { LoginShell } from './LoginShell'

export interface LoginScreenProps {
  onLogin: (username: string, password: string) => Promise<LoginResult>
  sessionExpired?: boolean
  accessDenied?: boolean
}

export function LoginScreen({ onLogin, sessionExpired = false, accessDenied = false }: LoginScreenProps) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dismissedAccessDenied, setDismissedAccessDenied] = useState(false)

  useEffect(() => {
    if (accessDenied) setDismissedAccessDenied(false)
  }, [accessDenied])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setDismissedAccessDenied(true)
    if (!username.trim() || !password) {
      setError('Username and password are required')
      return
    }
    setSubmitting(true)
    setError(null)
    const result = await onLogin(username, password)
    if (!result.ok) {
      setError(result.error)
      setSubmitting(false)
    }
  }

  const displayedError =
    error ??
    (accessDenied && !dismissedAccessDenied
      ? 'Access denied: your account is not authorized or has been disabled.'
      : null)

  const inputStyle = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '10px 12px',
    border: `1px solid ${theme.hud.border}`,
    borderRadius: 6,
    fontSize: 14,
    color: theme.text.primary,
    background: submitting ? '#f8fafc' : '#ffffff',
  } as const
  const labelStyle = { display: 'block', marginBottom: 6, fontSize: 13, fontWeight: 600 } as const
  const noticeStyle = { marginBottom: 18, padding: '10px 12px', borderRadius: 6, fontSize: 13 } as const

  return (
    <LoginShell busy={submitting}>
      <form onSubmit={(e) => void handleSubmit(e)} method="post">
        <p style={{ margin: '4px 0 22px', fontSize: 13, color: theme.text.secondary }}>
          Sign in with your LDAP account
        </p>

        {sessionExpired && !displayedError && (
          <div
            role="status"
            style={{ ...noticeStyle, background: '#fffbeb', border: '1px solid #f59e0b', color: '#92400e' }}
          >
            Your session has expired. Please sign in again to continue.
          </div>
        )}

        {displayedError && (
          <div
            role="alert"
            style={{ ...noticeStyle, background: '#fef2f2', border: '1px solid #ef4444', color: '#991b1b' }}
          >
            {displayedError}
          </div>
        )}

        <div style={{ marginBottom: 16 }}>
          <label htmlFor="net3d-login-username" style={labelStyle}>
            Username
          </label>
          <input
            id="net3d-login-username"
            name="username"
            type="text"
            autoComplete="username"
            autoFocus
            disabled={submitting}
            value={username}
            onChange={(e) => {
              setUsername(e.target.value)
              if (!dismissedAccessDenied) setDismissedAccessDenied(true)
            }}
            style={inputStyle}
          />
        </div>

        <div style={{ marginBottom: 22 }}>
          <label htmlFor="net3d-login-password" style={labelStyle}>
            Password
          </label>
          <input
            id="net3d-login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            disabled={submitting}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value)
              if (!dismissedAccessDenied) setDismissedAccessDenied(true)
            }}
            style={inputStyle}
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          style={{
            width: '100%',
            padding: '11px 16px',
            border: 'none',
            borderRadius: 6,
            background: theme.hud.accent,
            color: '#ffffff',
            fontSize: 14,
            fontWeight: 600,
            cursor: submitting ? 'not-allowed' : 'pointer',
            opacity: submitting ? 0.65 : 1,
          }}
        >
          {submitting ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </LoginShell>
  )
}
