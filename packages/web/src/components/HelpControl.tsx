import { Suspense, useState } from 'react'
import type { HelpContext } from '../help/helpModel'
import { LazyHelpPanel } from '../scene/lazySiteScene'
import type { ViewLevel } from '../store/useAppStore'

/** Where the card's top sits below the status line, per view, so it clears that view's top-left controls. */
export const HELP_CARD_TOP: Record<ViewLevel, number> = { map: 100, site: 220, rack: 140 }

const btn: React.CSSProperties = {
  marginLeft: 8,
  background: '#ffffff',
  color: '#1e293b',
  border: '1px solid #cbd5e1',
  borderRadius: 6,
  padding: '0 6px',
  fontFamily: 'system-ui, sans-serif',
  fontSize: 12,
  cursor: 'pointer',
  pointerEvents: 'auto',
}

/** "? Help" button for the top-left status line; the card itself loads on first open. */
export function HelpControl({
  level,
  ctx,
  editing,
}: {
  level: ViewLevel
  ctx: HelpContext
  editing: boolean
}) {
  const [open, setOpen] = useState(false)
  // Both layout editors have their own "?" card in the same screen area.
  if (editing) return null
  return (
    <>
      <button style={btn} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        ? Help
      </button>
      {open && (
        <Suspense fallback={null}>
          <LazyHelpPanel
            level={level}
            ctx={ctx}
            top={HELP_CARD_TOP[level] - 16}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      )}
    </>
  )
}
