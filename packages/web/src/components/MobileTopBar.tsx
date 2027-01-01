import { useEffect, useRef, useState } from 'react'
import { authRoleLabel, type StatusSummaryResponse } from '@net3d/shared'
import { formatRemainingSession, useAuth } from '../hooks/useAuth'
import { confirmLeave } from '../lib/leaveGuard'
import type { ViewLevel } from '../store/useAppStore'
import { theme } from '../theme'
import { SourceSwitch } from './SourceSwitch'
import { formatStatusPillState } from './StatusButton'

export function formatMobileTitle(
  level: ViewLevel,
  siteName: string | null,
  rackName: string | null,
): string {
  if (level === 'map') return 'net3d'
  if (level === 'rack') {
    if (siteName && rackName) return `${siteName} / ${rackName}`
    return siteName ?? rackName ?? 'net3d'
  }
  return siteName ?? 'net3d'
}

export interface MobileTopBarProps {
  level: ViewLevel
  siteName: string | null
  rackName: string | null
  liveActive: boolean
  liveLabel: string
  statusSummary: StatusSummaryResponse | undefined
  statusLoading: boolean
  statusError: boolean
  sitesMenuOpen: boolean
  canSaveLayout?: boolean
  onToggleSitesMenu: () => void
  onBack: () => void
  onOpenSearch: () => void
  onOpenStatus: () => void
  onOpenHelp: () => void
}

const iconBtnStyle: React.CSSProperties = {
  flexShrink: 0,
  width: 36,
  height: 36,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 8,
  border: `1px solid ${theme.hud.border}`,
  background: '#ffffff',
  color: theme.text.primary,
  fontFamily: 'ui-monospace, monospace',
  fontSize: 15,
  lineHeight: 1,
  cursor: 'pointer',
  padding: 0,
}

export function MobileTopBar({
  level,
  siteName,
  rackName,
  liveActive,
  liveLabel,
  statusSummary,
  statusLoading,
  statusError,
  sitesMenuOpen,
  canSaveLayout = false,
  onToggleSitesMenu,
  onBack,
  onOpenSearch,
  onOpenStatus,
  onOpenHelp,
}: MobileTopBarProps) {
  const { authEnabled, user, expiresAt, logout } = useAuth()
  const [menuOpen, setMenuOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen || !authEnabled || !user || !expiresAt) return
    setNowMs(Date.now())
    const id = setInterval(() => setNowMs(Date.now()), 15_000)
    return () => clearInterval(id)
  }, [menuOpen, authEnabled, user, expiresAt])

  const pill = formatStatusPillState(statusSummary, statusLoading, statusError)
  const title = formatMobileTitle(level, siteName, rackName)
  const remaining = authEnabled && user ? formatRemainingSession(expiresAt, nowMs) : null

  return (
    <header
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        zIndex: 30,
        paddingTop: 'env(safe-area-inset-top, 0px)',
        background: 'rgba(255, 255, 255, 0.96)',
        borderBottom: `1px solid ${theme.hud.border}`,
        boxShadow: '0 1px 3px rgba(15, 23, 42, 0.08)',
        boxSizing: 'border-box',
      }}
    >
      <div
        style={{
          minHeight: 48,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '0 8px',
          boxSizing: 'border-box',
        }}
      >
        <button
          type="button"
          onClick={onToggleSitesMenu}
          aria-label="Toggle sites menu"
          aria-expanded={sitesMenuOpen}
          style={{
            ...iconBtnStyle,
            background: sitesMenuOpen ? '#e0f2fe' : '#ffffff',
            borderColor: sitesMenuOpen ? theme.hud.accent : theme.hud.border,
            color: sitesMenuOpen ? theme.hud.accentText : theme.text.primary,
          }}
        >
          ☰
        </button>

        {level !== 'map' && (
          <button
            type="button"
            onClick={onBack}
            aria-label={level === 'rack' ? 'Back to site' : 'Back to map'}
            style={iconBtnStyle}
          >
            ←
          </button>
        )}

        <div
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            paddingLeft: 2,
          }}
        >
          <span
            style={{
              fontFamily: 'ui-monospace, monospace',
              fontSize: 14,
              fontWeight: 700,
              color: theme.text.primary,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={title}
          >
            {title}
          </span>
          <span
            aria-label={liveLabel}
            title={liveLabel}
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              flexShrink: 0,
              background: liveActive ? theme.cable.up : '#94a3b8',
            }}
          />
        </div>

        <button
          type="button"
          onClick={onOpenSearch}
          aria-label="Search sites and devices"
          title="Search sites and devices"
          style={{ ...iconBtnStyle, width: 40, height: 36 }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        </button>

        {level === 'map' && <SourceSwitch compact />}

        <button
          type="button"
          onClick={onOpenStatus}
          title={pill.title}
          aria-label={`System and telemetry status: ${pill.detail}`}
          style={{
            ...iconBtnStyle,
            gap: 4,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 9,
              height: 9,
              borderRadius: '50%',
              background: pill.dotColor,
              display: 'inline-block',
            }}
          />
        </button>

        <div ref={menuRef} style={{ position: 'relative', flexShrink: 0 }}>
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label={authEnabled && user ? 'Account and help' : 'Help and info'}
            aria-expanded={menuOpen}
            style={{
              ...iconBtnStyle,
              fontSize: 13,
              fontWeight: 700,
              background: menuOpen ? '#e0f2fe' : '#ffffff',
              borderColor: menuOpen ? theme.hud.accent : theme.hud.border,
              color: menuOpen ? theme.hud.accentText : theme.text.primary,
            }}
          >
            {authEnabled && user ? '⋯' : '?'}
          </button>

          {menuOpen && (
            <div
              role="menu"
              style={{
                position: 'absolute',
                top: 42,
                right: 0,
                width: 220,
                maxWidth: 'calc(100vw - 16px)',
                background: '#ffffff',
                border: `1px solid ${theme.hud.border}`,
                borderRadius: 10,
                boxShadow: '0 8px 24px rgba(15, 23, 42, 0.16)',
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                fontFamily: 'ui-monospace, monospace',
                fontSize: 12,
                color: theme.text.primary,
                zIndex: 50,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: theme.text.secondary }}>
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    flexShrink: 0,
                    background: liveActive ? theme.cable.up : '#94a3b8',
                  }}
                />
                <span>{liveLabel}</span>
              </div>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  onOpenHelp()
                }}
                style={{
                  minHeight: 38,
                  padding: '0 10px',
                  borderRadius: 8,
                  border: `1px solid ${theme.hud.border}`,
                  background: '#f8fafc',
                  color: theme.text.primary,
                  fontFamily: 'inherit',
                  fontSize: 12,
                  fontWeight: 600,
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                Help &amp; controls
              </button>

              {authEnabled && user && (
                <div
                  style={{
                    borderTop: '1px solid #e2e8f0',
                    paddingTop: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {user.username}
                    </strong>
                    <span
                      style={{
                        flexShrink: 0,
                        fontSize: 10,
                        fontWeight: 600,
                        padding: '1px 6px',
                        borderRadius: 4,
                        background: '#f1f5f9',
                        color: theme.text.secondary,
                        border: `1px solid ${theme.hud.border}`,
                      }}
                    >
                      {authRoleLabel(user.role)}
                    </span>
                  </div>
                  {remaining && (
                    <div style={{ fontSize: 11, color: theme.text.muted }}>Session: {remaining}</div>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    disabled={signingOut}
                    onClick={() => {
                      if (!confirmLeave(canSaveLayout)) return
                      setSigningOut(true)
                      setMenuOpen(false)
                      void logout()
                    }}
                    style={{
                      minHeight: 38,
                      padding: '0 10px',
                      borderRadius: 8,
                      border: 'none',
                      background: signingOut ? '#94a3b8' : '#dc2626',
                      color: '#ffffff',
                      fontFamily: 'inherit',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: signingOut ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {signingOut ? 'Signing out…' : 'Logout'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  )
}
