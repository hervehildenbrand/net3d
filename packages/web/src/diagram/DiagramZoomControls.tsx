import { theme } from '../theme'

export interface DiagramZoomControlsProps {
  onZoomIn: () => void
  onZoomOut: () => void
  onFit: () => void
}

const btnStyle: React.CSSProperties = {
  width: 40,
  height: 40,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 10,
  border: `1px solid ${theme.hud.border}`,
  background: 'rgba(255, 255, 255, 0.94)',
  boxShadow: theme.hud.shadow,
  color: theme.text.primary,
  fontFamily: 'ui-monospace, monospace',
  fontSize: 16,
  fontWeight: 700,
  lineHeight: 1,
  cursor: 'pointer',
  padding: 0,
}

export function DiagramZoomControls({ onZoomIn, onZoomOut, onFit }: DiagramZoomControlsProps) {
  return (
    <div
      role="group"
      aria-label="Diagram zoom controls"
      style={{
        position: 'absolute',
        right: 12,
        bottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
        zIndex: 22,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <button type="button" aria-label="Zoom in" onClick={onZoomIn} style={btnStyle}>
        +
      </button>
      <button type="button" aria-label="Zoom out" onClick={onZoomOut} style={btnStyle}>
        −
      </button>
      <button
        type="button"
        aria-label="Fit diagram"
        onClick={onFit}
        style={{ ...btnStyle, fontSize: 11 }}
      >
        Fit
      </button>
    </div>
  )
}
