import type { CSSProperties, ReactNode } from 'react'

/** Top inset (px) pinning map-level right drawers below StatusButton + SiteSearch. */
export const MAP_RIGHT_DRAWER_TOP = 98

/** Chrome shared by the right-hand detail panels: the 450 px drawer, its sections and key/value rows. */
export const detailPanelStyle: CSSProperties = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  width: 450,
  maxWidth: '92vw',
  zIndex: 35,
  overflowY: 'auto',
  background: '#ffffff',
  borderLeft: '1px solid #cbd5e1',
  boxShadow: '-4px 0 16px rgba(15, 23, 42, 0.1)',
  color: '#334155',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 12,
  padding: '16px 18px',
  boxSizing: 'border-box',
}

/** Detail drawer style pinned at `topOffset` (adds top border when offset below map top chrome). */
export function detailPanelStyleAt(topOffset = 0): CSSProperties {
  if (topOffset <= 0) return detailPanelStyle
  return { ...detailPanelStyle, top: topOffset, borderTop: '1px solid #cbd5e1' }
}

/** Flow-embedded body style for MobileBottomSheet when `mobile` is true, else desktop right drawer. */
export function detailPanelStyleFor(opts: { topOffset?: number; mobile?: boolean } = {}): CSSProperties {
  if (opts.mobile) {
    return {
      width: '100%',
      padding: '12px 14px',
      boxSizing: 'border-box',
      color: '#334155',
      fontFamily: 'ui-monospace, monospace',
      fontSize: 12,
    }
  }
  return detailPanelStyleAt(opts.topOffset ?? 0)
}

export function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 6,
        }}
      >
        <div
          style={{
            color: '#64748b',
            textTransform: 'uppercase',
            fontSize: 10,
            letterSpacing: 1,
            fontWeight: 600,
          }}
        >
          {title}
        </div>
        {right}
      </div>
      {children}
    </div>
  )
}

export function Row({ k, v }: { k: ReactNode; v: ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '2px 0' }}>
      <span style={{ color: '#64748b', flexShrink: 0 }}>{k}</span>
      <span style={{ color: '#0f172a', textAlign: 'right', wordBreak: 'break-word' }}>{v}</span>
    </div>
  )
}
