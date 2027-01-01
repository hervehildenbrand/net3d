import { useEffect, useRef, useState, type ReactNode } from 'react'
import { theme } from '../theme'

export type SheetSnap = 'half' | 'full'

export function nextSheetSnap(
  startSnap: SheetSnap,
  deltaY: number,
  viewportHeight: number,
): SheetSnap | 'close' {
  const threshold = Math.max(48, viewportHeight * 0.1)
  if (deltaY <= -threshold) return 'full'
  if (deltaY >= threshold) {
    if (startSnap === 'full') {
      const closeThreshold = Math.max(160, viewportHeight * 0.35)
      return deltaY >= closeThreshold ? 'close' : 'half'
    }
    return 'close'
  }
  return startSnap
}

export interface MobileBottomSheetProps {
  title: ReactNode
  subtitle?: ReactNode
  initialSnap?: SheetSnap
  backLabel?: string
  onBack?: () => void
  onClose: () => void
  headerActions?: ReactNode
  zIndex?: number
  children?: ReactNode
}

export function resolveSheetDragEnd(
  current: SheetSnap,
  deltaY: number,
  viewportHeight: number,
  cancelled: boolean,
): SheetSnap | 'close' {
  return cancelled ? current : nextSheetSnap(current, deltaY, viewportHeight)
}

export function MobileBottomSheet({
  title,
  subtitle,
  initialSnap = 'half',
  backLabel,
  onBack,
  onClose,
  headerActions,
  zIndex = 40,
  children,
}: MobileBottomSheetProps) {
  const [snap, setSnap] = useState<SheetSnap>(initialSnap)
  const [dragOffset, setDragOffset] = useState(0)
  const dragRef = useRef<{ pointerId: number; startY: number } | null>(null)

  useEffect(() => {
    setSnap(initialSnap)
  }, [initialSnap])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement | null)?.closest('button')) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragRef.current = { pointerId: e.pointerId, startY: e.clientY }
    setDragOffset(0)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    setDragOffset(e.clientY - drag.startY)
  }

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    dragRef.current = null
    const deltaY = e.clientY - drag.startY
    setDragOffset(0)
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800
    const next = resolveSheetDragEnd(snap, deltaY, vh, cancelled)
    if (next === 'close') onClose()
    else if (next !== snap) setSnap(next)
  }

  const cancelDrag = (e: React.PointerEvent<HTMLDivElement>) => finishDrag(e, true)

  const toggleSnap = () => setSnap((s) => (s === 'full' ? 'half' : 'full'))

  return (
    <>
      {snap === 'full' && (
        <div
          data-sheet-backdrop="true"
          onClick={() => setSnap('half')}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.28)',
            zIndex: zIndex - 1,
          }}
        />
      )}
      <section
        role="dialog"
        aria-modal={snap === 'full' ? 'true' : undefined}
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          bottom: 0,
          zIndex,
          height: snap === 'full' ? '88dvh' : '52dvh',
          maxHeight: 'calc(100dvh - 48px)',
          maxWidth: '100vw',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          background: 'rgba(255, 255, 255, 0.98)',
          borderTop: `1px solid ${theme.hud.border}`,
          borderRadius: '14px 14px 0 0',
          boxShadow: '0 -6px 24px rgba(15, 23, 42, 0.14)',
          paddingBottom: 'env(safe-area-inset-bottom, 0px)',
          overflow: 'hidden',
          transform: dragOffset ? `translateY(${Math.max(-40, dragOffset)}px)` : undefined,
          transition: dragOffset ? undefined : 'height 180ms ease, transform 180ms ease',
        }}
      >
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishDrag(e, false)}
          onPointerCancel={cancelDrag}
          onLostPointerCapture={cancelDrag}
          style={{
            flexShrink: 0,
            touchAction: 'none',
            borderBottom: '1px solid #e2e8f0',
            background: '#ffffff',
            padding: '6px 10px 8px',
            userSelect: 'none',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'center', paddingBottom: 6 }}>
            <span
              aria-hidden="true"
              style={{
                width: 36,
                height: 4,
                borderRadius: 999,
                background: '#cbd5e1',
              }}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            {backLabel && onBack && (
              <button
                type="button"
                onClick={onBack}
                style={{
                  flexShrink: 0,
                  minHeight: 36,
                  padding: '0 8px',
                  borderRadius: 6,
                  border: `1px solid ${theme.hud.border}`,
                  background: '#f8fafc',
                  color: theme.text.primary,
                  fontFamily: 'ui-monospace, monospace',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                ← {backLabel}
              </button>
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontFamily: 'ui-monospace, monospace',
                  fontSize: 13,
                  fontWeight: 700,
                  color: theme.text.primary,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {title}
              </div>
              {subtitle && (
                <div
                  style={{
                    fontFamily: 'ui-monospace, monospace',
                    fontSize: 11,
                    color: theme.text.muted,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {subtitle}
                </div>
              )}
            </div>
            {headerActions}
            <button
              type="button"
              onClick={toggleSnap}
              aria-label={snap === 'full' ? 'Compact' : 'Expand'}
              style={{
                flexShrink: 0,
                minHeight: 36,
                padding: '0 8px',
                borderRadius: 6,
                border: `1px solid ${theme.hud.border}`,
                background: '#f8fafc',
                color: theme.text.secondary,
                fontFamily: 'ui-monospace, monospace',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              {snap === 'full' ? 'Compact' : 'Expand'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              style={{
                flexShrink: 0,
                width: 40,
                height: 40,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 8,
                border: `1px solid ${theme.hud.border}`,
                background: '#ffffff',
                color: theme.text.primary,
                fontSize: 16,
                lineHeight: 1,
                cursor: 'pointer',
              }}
            >
              ✕
            </button>
          </div>
        </div>
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            overscrollBehavior: 'contain',
            WebkitOverflowScrolling: 'touch',
          }}
        >
          {children}
        </div>
      </section>
    </>
  )
}
