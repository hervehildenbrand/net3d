import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useMap, useMapEvents } from 'react-leaflet'
import { MOBILE_HEADER_CLEARANCE } from '../lib/mobileLayout'
import { theme } from '../theme'
import type { ArcLine, LatLng } from './arcLines'
import { computePickerPosition, filterOverlapRows, type OverlapRowSummary } from './physicalOverlap'
import { StableHtmlMarker } from './StableHtmlMarker'

export interface OverlapPathPickerProps {
  anchor: LatLng
  rows: readonly OverlapRowSummary[]
  previewKey: string | null
  selectedKeys: ReadonlySet<string>
  /** false = opened by hover: the list must not take keyboard focus. */
  pinned: boolean
  /** Filter text. The map layer owns it, so that another stack's list starts unfiltered. */
  query: string
  onQuery: (query: string) => void
  onPreview: (key: string | null) => void
  onSelect: (line: ArcLine, ev?: Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>) => void
  /** Focus entered the list: a click into the filter box, on the header, or a Tab. */
  onPin: () => void
  onPointerEnter: () => void
  onPointerLeave: () => void
  onClose: () => void
  /** Mobile viewport (< 768 px): clamp width and position inside narrow phone screens. */
  mobile?: boolean
}

/** Rows from which the filter box appears. */
export const FILTER_MIN_ROWS = 8

const PICKER_W = 320
const PICKER_MAX_H = 300
const ROW_H = 46
const FILTER_H = 30
const FOOTER_H = 22
/** Map gestures that must not start from inside the popover (Leaflet's disableClick/ScrollPropagation set). */
const STOPPED_EVENTS = ['mousedown', 'pointerdown', 'touchstart', 'dblclick', 'contextmenu', 'wheel'] as const
const ANCHOR_HTML = `<div style="width:14px;height:14px;margin:-9px 0 0 -9px;border-radius:50%;border:2px solid ${theme.hud.accent};background:rgba(8,145,178,0.18);box-shadow:0 0 0 2px rgba(255,255,255,0.9)"></div>`
const TONE_BG = { down: theme.alert.down, error: theme.alert.error, warn: '#d97706', rel: '#475569' } as const

/** Arrow keys move the preview (wrapping), Enter picks it, Escape closes. Returns whether the key was handled. */
export function handlePickerKeyDown(
  key: string,
  rows: readonly OverlapRowSummary[],
  previewKey: string | null,
  callbacks: { onPreview: (key: string | null) => void; onSelect: (line: ArcLine) => void; onClose: () => void },
): boolean {
  if (key === 'Escape') {
    callbacks.onClose()
    return true
  }
  if (!rows.length) return false
  const idx = rows.findIndex((r) => r.key === previewKey)
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    const step = key === 'ArrowDown' ? 1 : -1
    const next = idx < 0 ? (step > 0 ? 0 : rows.length - 1) : (idx + step + rows.length) % rows.length
    callbacks.onPreview(rows[next]!.key)
    return true
  }
  if (key === 'Enter') {
    callbacks.onSelect((rows[idx] ?? rows[0]!).line)
    return true
  }
  return false
}

/** Popover listing every link under a rested-on or clicked map spot; hovering or arrowing a row previews it on the map. */
export function OverlapPathPicker({
  anchor,
  rows,
  previewKey,
  selectedKeys,
  pinned,
  query,
  onQuery,
  onPreview,
  onSelect,
  onPin,
  onPointerEnter,
  onPointerLeave,
  onClose,
  mobile = false,
}: OverlapPathPickerProps) {
  const map = useMap()
  const ref = useRef<HTMLDivElement>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useMapEvents({ movestart: () => closeRef.current(), zoomstart: () => closeRef.current() })
  const open = rows.length > 0

  useEffect(() => {
    const el = ref.current
    if (!el) return
    // native listeners: Leaflet listens on its container, below React's root-level delegation.
    // `click` is left to bubble (React's onClick needs it); Leaflet skips map clicks from marked elements.
    const stop = (e: Event) => e.stopPropagation()
    for (const t of STOPPED_EVENTS) el.addEventListener(t, stop)
    ;(el as unknown as Record<string, boolean>)._leaflet_disable_click = true
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      for (const t of STOPPED_EVENTS) el.removeEventListener(t, stop)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  // a list opened by hover must not steal focus (the operator may be typing in "find device")
  useEffect(() => {
    if (open && pinned) (filterRef.current ?? ref.current)?.focus({ preventScroll: true })
  }, [open, pinned])

  if (!open) return null
  const hasFilter = rows.length >= FILTER_MIN_ROWS
  const shown = hasFilter ? filterOverlapRows(rows, query) : rows
  // sized by all rows, so the popover does not jump while the filter narrows them
  const h = Math.min(PICKER_MAX_H, 44 + (hasFilter ? FILTER_H : 0) + FOOTER_H + rows.length * ROW_H)
  const containerSize = map.getSize?.() ?? { x: 1200, y: 800 }
  const margin = mobile ? 12 : 8
  const pickerW = Math.min(PICKER_W, Math.max(200, containerSize.x - margin * 2))
  const rawPos = computePickerPosition(map.latLngToContainerPoint(anchor), containerSize, {
    w: pickerW,
    h,
  }, margin)
  const minTop = mobile ? MOBILE_HEADER_CLEARANCE : margin
  const left = rawPos.left
  const top = Math.max(minTop, Math.min(rawPos.top, Math.max(minTop, containerSize.y - h - margin)))

  return (
    <>
      <StableHtmlMarker position={anchor} interactive={false} html={ANCHOR_HTML} />
      {/* portal: ArcLayer sits in a react-leaflet Pane, which pan transforms and z-index 399 caps */}
      {createPortal(
      <div
        ref={ref}
        role="listbox"
        aria-label="Links here"
        tabIndex={-1}
        // a list that holds keyboard focus must not close under the operator's hands
        onFocus={onPin}
        onMouseEnter={onPointerEnter}
        onMouseLeave={onPointerLeave}
        onKeyDown={(e) => {
          // Escape is handled by the window listener
          if (e.key !== 'Escape' && handlePickerKeyDown(e.key, shown, previewKey, { onPreview, onSelect, onClose })) e.preventDefault()
        }}
        style={{
          position: 'absolute',
          left,
          top,
          width: pickerW,
          maxWidth: 'calc(100vw - 24px)',
          boxSizing: 'border-box',
          maxHeight: PICKER_MAX_H,
          zIndex: 1000,
          display: 'flex',
          flexDirection: 'column',
          background: theme.hud.background,
          border: `1px solid ${theme.hud.border}`,
          borderRadius: 8,
          boxShadow: '0 6px 20px rgba(15, 23, 42, 0.18)',
          fontFamily: 'ui-monospace, monospace',
          fontSize: 11,
          color: theme.text.primary,
          outline: 'none',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 8px',
            borderBottom: `1px solid ${theme.hud.border}`,
          }}
        >
          <strong>{rows.length} links here</strong>
          <span style={{ color: theme.text.secondary, flex: 1 }}>
            {query.trim() ? `${shown.length} of ${rows.length}` : 'worst first'}
          </span>
          <button
            type="button"
            aria-label="Close list"
            onClick={onClose}
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: theme.text.secondary, fontSize: 13 }}
          >
            ✕
          </button>
        </div>
        {hasFilter && (
          <input
            ref={filterRef}
            className="net3d-mobile-input"
            aria-label="Filter links"
            placeholder="filter: site, circuit, carrier…"
            value={query}
            onChange={(e) => {
              onQuery(e.target.value)
              // the previewed row may just have been filtered out
              onPreview(null)
            }}
            style={{
              margin: '5px 8px',
              padding: '2px 6px',
              border: `1px solid ${theme.hud.border}`,
              borderRadius: 4,
              font: 'inherit',
              color: 'inherit',
              background: 'transparent',
            }}
          />
        )}
        <div style={{ overflowY: 'auto', overscrollBehavior: 'contain' }}>
          {shown.length === 0 && <div style={{ padding: '6px 8px', color: theme.text.secondary }}>no match</div>}
          {shown.map((r) => {
            const active = r.key === previewKey
            return (
              <button
                key={r.key}
                type="button"
                role="option"
                aria-selected={active}
                onMouseEnter={() => onPreview(r.key)}
                onFocus={() => onPreview(r.key)}
                onClick={(e) => onSelect(r.line, e)}
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '5px 8px',
                  border: 'none',
                  borderLeft: `3px solid ${active ? theme.hud.accent : 'transparent'}`,
                  background: active ? 'rgba(8,145,178,0.08)' : 'transparent',
                  cursor: 'pointer',
                  font: 'inherit',
                  color: 'inherit',
                  // a Shift-click must not extend a text selection
                  userSelect: 'none',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: r.dotColor, flex: 'none' }} />
                  <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                    {r.routeLabel}
                  </span>
                  {selectedKeys.has(r.key) && <span style={{ color: theme.hud.accentText, fontSize: 10 }}>selected</span>}
                  {r.statusBadge && (
                    <span
                      style={{
                        padding: '0 5px',
                        borderRadius: 999,
                        background: TONE_BG[r.statusBadge.tone],
                        color: '#ffffff',
                        fontSize: 10,
                        fontWeight: 700,
                      }}
                    >
                      {r.statusBadge.label}
                    </span>
                  )}
                </div>
                <div style={{ color: theme.text.secondary, fontSize: 10, paddingLeft: 14 }}>
                  {[r.cidLabel, r.trafficLabel, r.metaLabel].filter(Boolean).join(' · ') || '—'}
                </div>
              </button>
            )
          })}
        </div>
        <div style={{ padding: '3px 8px', borderTop: `1px solid ${theme.hud.border}`, color: theme.text.secondary, fontSize: 10 }}>
          click select · ⇧ click compare · ↑↓ Enter · Esc
        </div>
      </div>,
        map.getContainer(),
      )}
    </>
  )
}
