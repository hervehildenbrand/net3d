import { useEffect, useRef, useState } from 'react'
import { authRoleLabel } from '@net3d/shared'
import { formatRemainingSession, useAuth } from '../hooks/useAuth'
import { confirmLeave } from '../lib/leaveGuard'
import { theme } from '../theme'

export interface UserMenuProps {
  /** Horizontal offset matching the left HUD stack (clears the SitesMenu). */
  leftOffset?: number
  /** Whether unsaved layout edits can be persisted (prompts before logout). */
  canSaveLayout?: boolean
  /** Compact pill sizing for narrower viewports (< 1380px). */
  compact?: boolean
  /** Reports measured outer width so the top-bar search input can stay clear. */
  onWidthChange?: (width: number) => void
}

function formatExpiryClock(expiresAt: string | null): string | undefined {
  if (!expiresAt) return undefined
  const expMs = Date.parse(expiresAt)
  if (!Number.isFinite(expMs)) return undefined
  try {
    const time = new Date(expMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    return `Automatic logout at ${time}`
  } catch {
    return undefined
  }
}

/**
 * Top-left authenticated user bar with role badge, live auto-logout countdown,
 * and a clear red Logout button. Renders nothing when LDAP
 * authentication is disabled (showcase/demo mode).
 */
export function UserMenu({ leftOffset = 16, canSaveLayout = false, compact = false, onWidthChange }: UserMenuProps) {
  const { authEnabled, user, expiresAt, logout } = useAuth()
  const [signingOut, setSigningOut] = useState(false)
  const [logoutHovered, setLogoutHovered] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const containerRef = useRef<HTMLDivElement>(null)
  const visible = Boolean(authEnabled && user)

  useEffect(() => {
    if (!authEnabled || !user || !expiresAt) return
    setNowMs(Date.now())
    const id = setInterval(() => setNowMs(Date.now()), 15_000)
    return () => clearInterval(id)
  }, [authEnabled, user, expiresAt])

  useEffect(() => {
    if (!onWidthChange) return
    const el = containerRef.current
    if (!visible || !el) {
      onWidthChange(0)
      return
    }
    const report = () => onWidthChange(Math.ceil(el.getBoundingClientRect().width))
    report()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => ro.disconnect()
  }, [onWidthChange, visible, compact, user?.username])

  if (!authEnabled || !user) return null

  const remaining = formatRemainingSession(expiresAt, nowMs)
  const expMs = expiresAt ? Date.parse(expiresAt) : NaN
  const remainingMs = Number.isFinite(expMs) ? expMs - nowMs : Infinity
  const timerColor =
    remainingMs <= 2 * 60_000 ? '#dc2626' : remainingMs <= 10 * 60_000 ? '#b45309' : theme.text.secondary

  const roleStyle = user.isSuperAdmin
    ? { background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd' }
    : user.isAdmin
      ? { background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a' }
      : { background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1' }

  return (
    <div
      ref={containerRef}
      style={{
        position: 'absolute',
        top: 16,
        left: leftOffset,
        zIndex: 40,
        boxSizing: 'border-box',
        display: 'inline-flex',
        alignItems: 'center',
        gap: compact ? 4 : 6,
        padding: compact ? '3px 5px 3px 8px' : '4px 6px 4px 10px',
        background: 'rgba(255, 255, 255, 0.96)',
        border: `1px solid ${theme.hud.border}`,
        borderRadius: 8,
        boxShadow: '0 2px 6px rgba(15, 23, 42, 0.12)',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        pointerEvents: 'auto',
      }}
    >
      <span
        style={{
          color: theme.text.primary,
          fontWeight: 600,
          fontSize: 12,
          minWidth: 0,
          maxWidth: compact ? 72 : 110,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
        title={user.displayName ?? user.username}
      >
        {user.username}
      </span>
      <span
        style={{
          flexShrink: 0,
          ...roleStyle,
          fontSize: 10,
          fontWeight: 600,
          padding: '1px 6px',
          borderRadius: 4,
          lineHeight: 1.4,
          whiteSpace: 'nowrap',
        }}
      >
        {authRoleLabel(user.role)}
      </span>
      {remaining && (
        <span
          style={{
            flexShrink: 0,
            fontFamily: 'ui-monospace, monospace',
            fontSize: 10.5,
            fontWeight: remainingMs <= 10 * 60_000 ? 600 : 500,
            color: timerColor,
            whiteSpace: 'nowrap',
          }}
          title={formatExpiryClock(expiresAt)}
        >
          {remaining}
        </span>
      )}
      <button
        type="button"
        aria-label="Logout"
        disabled={signingOut}
        onMouseEnter={() => setLogoutHovered(true)}
        onMouseLeave={() => setLogoutHovered(false)}
        onClick={() => {
          if (!confirmLeave(canSaveLayout)) return
          setSigningOut(true)
          void logout()
        }}
        style={{
          flexShrink: 0,
          background: signingOut ? '#94a3b8' : logoutHovered ? '#b91c1c' : '#dc2626',
          border: 'none',
          borderRadius: 5,
          padding: compact ? '3px 7px' : '4px 9px',
          margin: 0,
          color: '#ffffff',
          fontFamily: 'inherit',
          fontSize: 11,
          fontWeight: 600,
          lineHeight: 1.2,
          whiteSpace: 'nowrap',
          cursor: signingOut ? 'not-allowed' : 'pointer',
        }}
      >
        {signingOut ? '…' : 'Logout'}
      </button>
    </div>
  )
}
