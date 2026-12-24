import { Fragment, type ReactNode } from 'react'
import { useAuth } from '../hooks/useAuth'
import { LoginScreen } from './LoginScreen'
import { LoginShell } from './LoginShell'
import { theme } from '../theme'

/**
 * Blocks mounting of the entire application tree (and all its data queries,
 * map tiles, and SSE streams) until `/api/auth/session` confirms the user is
 * authenticated or auth is disabled.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const { status, user, probeError, sessionExpired, accessDenied, login, recheckSession } = useAuth()

  if (status === 'loading') {
    if (probeError) {
      return (
        <LoginShell>
          <div role="alert">
            <p style={{ margin: '14px 0 18px', fontSize: 13, color: '#991b1b' }}>{probeError}</p>
            <button
              type="button"
              onClick={() => void recheckSession()}
              style={{
                padding: '9px 18px',
                border: 'none',
                borderRadius: 6,
                background: theme.hud.accent,
                color: '#ffffff',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Retry
            </button>
          </div>
        </LoginShell>
      )
    }

    return (
      <div
        role="status"
        style={{
          minHeight: '100vh',
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: theme.map.background,
          color: theme.text.secondary,
          fontFamily: 'ui-monospace, monospace',
          fontSize: 13,
        }}
      >
        Checking session…
      </div>
    )
  }

  if (status === 'unauthenticated') {
    return <LoginScreen onLogin={login} sessionExpired={sessionExpired} accessDenied={accessDenied} />
  }

  return <Fragment key={user?.username}>{children}</Fragment>
}
