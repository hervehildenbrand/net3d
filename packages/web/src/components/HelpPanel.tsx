import { useEffect, useState } from 'react'
import {
  activeHelpTab,
  visibleTopics,
  type HelpContent,
  type HelpContext,
  type HelpPick,
  type HelpTab,
} from '../help/helpModel'
import { HELP_CONTENT } from '../help/helpContent'
import type { ViewLevel } from '../store/useAppStore'

const TABS: { tab: HelpTab; label: string }[] = [
  { tab: 'map', label: 'World map' },
  { tab: 'site', label: 'Datacenter' },
  { tab: 'rack', label: 'Rack' },
  { tab: 'words', label: 'Words' },
]

// Same look as the floor-plan editor's help card (EditHelpPanel).
const card: React.CSSProperties = {
  position: 'absolute',
  left: 0,
  zIndex: 20, // above the R3F canvas (zIndex 2)
  width: 380,
  overflowY: 'auto',
  background: 'rgba(255,255,255,0.98)',
  border: '1px solid #cbd5e1',
  borderRadius: 8,
  padding: '16px 18px',
  boxShadow: '0 4px 16px rgba(0,0,0,0.15)',
  fontFamily: 'system-ui, sans-serif',
  fontSize: 13,
  lineHeight: 1.5,
  color: '#1e293b',
  pointerEvents: 'auto',
}
const head: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }
const closeBtn: React.CSSProperties = {
  background: '#ffffff',
  color: '#1e293b',
  border: '1px solid #cbd5e1',
  borderRadius: 6,
  padding: '2px 8px',
  cursor: 'pointer',
}
const tabRow: React.CSSProperties = { display: 'flex', gap: 4, marginBottom: 10, flexWrap: 'wrap' }
const tabBtn = (on: boolean): React.CSSProperties => ({
  background: on ? '#1e293b' : '#ffffff',
  color: on ? '#ffffff' : '#1e293b',
  border: '1px solid #cbd5e1',
  borderRadius: 6,
  padding: '2px 8px',
  fontSize: 12,
  cursor: 'pointer',
})
const groupHead: React.CSSProperties = {
  margin: '10px 0 4px',
  fontSize: 11,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: 0.5,
  color: '#64748b',
}
const summary: React.CSSProperties = { fontWeight: 700, cursor: 'pointer', margin: '4px 0' }
const p: React.CSSProperties = { margin: '0 0 6px' }

/** Split `a **b** c` into plain and bold runs; empty runs are dropped. */
export function splitBold(text: string): { text: string; bold: boolean }[] {
  return text
    .split(/\*\*(.+?)\*\*/)
    .map((t, i) => ({ text: t, bold: i % 2 === 1 }))
    .filter((r) => r.text !== '')
}

function Line({ text }: { text: string }) {
  return (
    <p style={p}>
      {splitBold(text).map((r, i) => (r.bold ? <strong key={i}>{r.text}</strong> : r.text))}
    </p>
  )
}

export function HelpBody({ tab, ctx, content }: { tab: HelpTab; ctx: HelpContext; content: HelpContent }) {
  if (tab === 'words') {
    return (
      <div>
        {content.words.map((w) => (
          <p key={w.term} style={p}>
            <strong>{w.term}</strong> {w.meaning}
          </p>
        ))}
      </div>
    )
  }
  let lastGroup: string | undefined
  return (
    <div>
      {visibleTopics(content.topics[tab], ctx).map((t) => {
        const heading = t.group !== undefined && t.group !== lastGroup ? t.group : null
        lastGroup = t.group
        return (
          <div key={t.id}>
            {heading && <div style={groupHead}>{heading}</div>}
            <details open={t.id === 'start'}>
              <summary style={summary}>{t.title}</summary>
              {t.lines.map((l, i) => (
                <Line key={i} text={l} />
              ))}
            </details>
          </div>
        )
      })}
    </div>
  )
}

/** Close a help card when Escape is pressed (unless already consumed by a higher-priority handler). */
export function handleHelpEscapeKey(
  e: Pick<KeyboardEvent, 'key' | 'preventDefault'> & { defaultPrevented?: boolean },
  onClose: () => void,
): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented) return false
  e.preventDefault()
  onClose()
  return true
}

/** The help card: one tab per view plus a word list; the tab follows the view unless picked by hand. */
export function HelpPanel({
  level,
  ctx,
  top,
  onClose,
  content = HELP_CONTENT,
  mobile = false,
}: {
  level: ViewLevel
  ctx: HelpContext
  top: number
  onClose: () => void
  content?: HelpContent
  mobile?: boolean
}) {
  const [pick, setPick] = useState<HelpPick | null>(null)
  const tab = activeHelpTab(level, pick)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      handleHelpEscapeKey(e, onClose)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div
      role="region"
      aria-label="Help"
      style={
        mobile
          ? {
              width: '100%',
              boxSizing: 'border-box',
              padding: '12px 14px',
              fontFamily: 'system-ui, sans-serif',
              fontSize: 13,
              lineHeight: 1.5,
              color: '#1e293b',
            }
          : { ...card, top, maxHeight: `calc(100vh - ${top + 88}px)` }
      }
    >
      {!mobile && (
        <div style={head}>
          <strong>Help</strong>
          <button style={closeBtn} onClick={onClose} aria-label="Close help">
            ×
          </button>
        </div>
      )}
      <div style={tabRow}>
        {TABS.map((t) => (
          <button
            key={t.tab}
            style={tabBtn(t.tab === tab)}
            aria-pressed={t.tab === tab}
            onClick={() => setPick({ tab: t.tab, atLevel: level })}
          >
            {t.label}
          </button>
        ))}
      </div>
      <HelpBody tab={tab} ctx={ctx} content={content} />
    </div>
  )
}
