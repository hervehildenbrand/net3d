import { theme } from '../theme'

const BUTTON_STYLE = {
  display: 'block',
  width: '100%',
  margin: '2px 0',
  padding: '3px 8px',
  textAlign: 'left',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 11,
  color: theme.hud.accentText,
  background: theme.hud.background,
  border: `1px solid ${theme.hud.border}`,
  borderRadius: 4,
  cursor: 'pointer',
} as const

/** Popup list for site dots stacked on one spot: one button per site. */
export function SiteStackChooser({
  names,
  onChoose,
  onHover,
}: {
  names: readonly string[]
  onChoose: (name: string) => void
  onHover?: (name: string) => void
}) {
  return (
    <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11, color: theme.text.secondary, minWidth: 120 }}>
      {names.map((name) => (
        <button key={name} type="button" style={BUTTON_STYLE} onClick={() => onChoose(name)} onMouseEnter={() => onHover?.(name)}>
          {`Open ${name}`}
        </button>
      ))}
    </div>
  )
}
