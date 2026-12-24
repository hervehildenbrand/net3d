import type { CSSProperties } from 'react'
import { theme } from '../theme'

export const LOGICAL_RULES_PANEL_WIDTH = 280

const PANEL_RIGHT = 16
const PANEL_WIDTH = 210
const PANEL_PAD = 10

/** Right inset that keeps a diagram card or popover clear of the Layers panel (its border box plus an 8 px gap). */
export const LAYERS_PANEL_CLEARANCE = PANEL_RIGHT + PANEL_WIDTH + 2 * PANEL_PAD + 2 + 8

export const panelStyle: CSSProperties = {
  position: 'absolute',
  top: 16,
  right: PANEL_RIGHT,
  zIndex: 20,
  width: PANEL_WIDTH,
  background: theme.hud.background,
  border: `1px solid ${theme.hud.border}`,
  borderRadius: 8,
  boxShadow: theme.hud.shadow,
  padding: PANEL_PAD,
  fontFamily: 'ui-monospace, monospace',
  fontSize: 13,
}

export const sectionLabel: CSSProperties = {
  fontWeight: 600,
  color: theme.text.primary,
  marginBottom: 6,
}

export const optionRow: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  background: 'none',
  border: 'none',
  cursor: 'pointer',
  padding: '3px 2px',
  fontFamily: 'inherit',
  fontSize: 13,
  textAlign: 'left',
}

export const check = (on: boolean): CSSProperties => ({
  width: 12,
  height: 12,
  borderRadius: 3,
  flexShrink: 0,
  border: `2px solid ${on ? theme.hud.accent : theme.text.muted}`,
  background: on ? theme.hud.accent : 'transparent',
  boxSizing: 'border-box',
})

export const divider: CSSProperties = {
  borderTop: `1px solid ${theme.hud.border}`,
  margin: '8px 0',
}
