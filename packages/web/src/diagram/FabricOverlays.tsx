/**
 * Fabric overlays for the logical site views: border-leaf pods, spine EVPN-RR/OSPF badges,
 * the VXLAN overlay ribbon and the pod VRF popover. Props only, no SiteDiagram import, so the
 * alternative fabric views can reuse them from their own chunk.
 */
import { memo, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { compactBps, compactCount, naturalCompare, safeName, type LinkDirs } from '@net3d/shared'
import type { BorderPod, BorderPodVrf, FabricOverlaySummary, FabricPlane, SpineFabricSummary } from '../lib/fabricPlane'
import type { FabricNodeBadge } from '../lib/fabricHighlight'
import type { focusOf, Glyph, SiteDiagramLayout } from '../lib/siteDiagramLayout'
import { LAYERS_PANEL_CLEARANCE } from '../lib/logicalLayoutConstants'
import { useIsMobile } from '../hooks/useIsMobile'
import type { Insets } from '../lib/viewBox'
import { theme } from '../theme'

const SANS = 'ui-sans-serif, system-ui, sans-serif'

export type Tone = 'ok' | 'warn' | 'crit' | 'muted'

export const TONE: Record<Tone, { fill: string; stroke: string; text: string }> = {
  ok: { fill: '#dcfce7', stroke: '#16a34a', text: '#166534' },
  warn: { fill: theme.alert.warnBg, stroke: theme.alert.warn, text: '#92400e' },
  crit: { fill: theme.alert.downBg, stroke: theme.alert.down, text: '#b91c1c' },
  muted: { fill: '#f1f5f9', stroke: theme.hud.border, text: theme.text.muted },
}

/** Estimated width in em of `text` in a semibold sans: capitals ~0.72, digits ~0.62, narrow glyphs ~0.3, the rest ~0.56. */
export function textEm(text: string): number {
  let em = 0
  for (const c of text) em += /[A-Z]/.test(c) ? 0.72 : /[0-9_]/.test(c) ? 0.62 : /[ilIj.,:;'|!· ]/.test(c) ? 0.3 : 0.56
  return em
}

/** Squeeze an SVG text into `width` when its estimated length at `fontSize` would overflow. */
export function fitText(text: string, width: number, fontSize: number) {
  return textEm(text) * fontSize > width
    ? { textLength: Math.max(1, width), lengthAdjust: 'spacingAndGlyphs' as const }
    : {}
}

/** Below this squeeze a label is cut with an ellipsis instead. */
const MIN_SQUEEZE = 0.75

/**
 * Fabric overlay fonts on the Board, in layout units. main = the Board's switch-pill font (titles, pills);
 * sub = stat lines: a 48-rack board fits at >= 0.89 in the worst 1600 x 1000 frame, so sub renders >= 8 px.
 */
export const FABRIC_FONT = { main: 12, sub: 9 } as const

/** The first candidate (longest first) readable in `width` at `fontSize` (squeezed to >= 75 %), else the last. */
export function fitFirst(candidates: readonly string[], width: number, fontSize: number): string {
  return candidates.find((c) => textEm(c) * fontSize * MIN_SQUEEZE <= width) ?? candidates[candidates.length - 1]!
}

/** `text`, cut with an ellipsis when squeezing it into `width` would go under 75 % of its natural width. */
export function clipText(text: string, width: number, fontSize: number): string {
  const max = width / MIN_SQUEEZE
  if (textEm(text) * fontSize <= max) return text
  let cut = text
  while (cut.length > 0 && textEm(`${cut}…`) * fontSize > max) cut = cut.slice(0, -1)
  return `${cut}…`
}

/** A glyph's opacity: a previewed role (edit mode) lights its glyphs, else focus lights its nodes, else fabric highlight dims non-matching to 0.22. */
export function glyphOpacity(
  id: string,
  focus: ReturnType<typeof focusOf>,
  previewRole: string | null,
  roleOf: ReadonlyMap<string, string> | undefined,
  fabricHighlightNodes?: ReadonlyMap<string, FabricNodeBadge> | ReadonlySet<string>,
  fabricBridgingNodes?: ReadonlySet<string>,
): number {
  if (previewRole !== null) {
    return roleOf?.get(id) === previewRole ? 1 : 0.35
  }
  if (focus) {
    return focus.nodes.has(id) ? 1 : 0.35
  }
  if (fabricHighlightNodes && fabricHighlightNodes.size > 0) {
    return fabricHighlightNodes.has(id) || fabricBridgingNodes?.has(id) ? 1 : 0.22
  }
  return 1
}

// ─────────────────────────────────────────────────────────────────────────────
// Border pods
// ─────────────────────────────────────────────────────────────────────────────

const POD_HEADER_H = 16 // a main-font title
const POD_PAD = 4
/** Header clearance above the pills: their fault badges stick out 5 units over the top. */
const POD_HEADER_GAP = 6

/** One enclosing box only when the members share a row and the box would cover no other glyph. */
function podBoxable(pod: BorderPod, glyphs: ReadonlyMap<string, Glyph>): boolean {
  const members = pod.glyphIds.map((id) => glyphs.get(id))
  if (members.some((g) => !g || g.y !== members[0]!.y)) return false
  for (const [id, g] of glyphs) {
    if (pod.glyphIds.includes(id)) continue
    if (g.x < pod.x + pod.w && g.x + g.w > pod.x && g.y < pod.y + pod.h && g.y + g.h > pod.y) return false
  }
  return true
}

/** Footer texts, longest first: a narrow frame drops the tail (the popover has it all). */
function podFooter(pod: BorderPod, plane: FabricPlane): string[] | null {
  if (plane === 'evpn') {
    const vxlan = `VXLAN ${pod.vxlanDown ? 'DOWN' : 'UP'}`
    const vrfs = `${vxlan} · ${compactCount(pod.vrfCount)} VRFs`
    return [`${vrfs} · ${compactCount(pod.l2VniCount)} L2/${compactCount(pod.l3VniCount)} L3`, vrfs, vxlan]
  }
  const bgp = `BGP ${pod.bgpEstablished}/${pod.bgpTotal}`
  if (plane === 'bgp') return [`${bgp} · EVPN ${pod.evpnEstablished}/${pod.evpnTotal}`, bgp]
  return null // underlay: the pills keep their rate strips there
}

/** theme.hud.accent at 15 % over white, opaque: WAN trunks must not show through an open pod's header text. */
const POD_HEADER_ACTIVE = '#daeef3'

export interface BorderPodsProps {
  layout: SiteDiagramLayout
  pods: readonly BorderPod[]
  plane: FabricPlane
  activePodId: string | null
  onSelectPod: (podId: string) => void
  /** Pod id -> its WAN rate text (podWanRates), shown in its own header. */
  wanRates?: ReadonlyMap<string, string>
}

/** Summed live rate of the trunks between `ids` and the ends `far` accepts: [leaving ids, entering ids], or null. */
function trunkRate(ids: readonly string[], far: (id: string) => boolean, layout: SiteDiagramLayout, dirs: ReadonlyMap<string, LinkDirs>): [number, number] | null {
  let out = 0
  let inn = 0
  let live = false
  for (const e of layout.edges) {
    const aIn = ids.includes(e.a)
    if (e.kind !== 'trunk' || aIn === ids.includes(e.b) || !far(aIn ? e.b : e.a)) continue
    const d = dirs.get(e.id)
    if (!d || d.stale) continue
    const [o, i] = aIn ? [d.ab, d.ba] : [d.ba, d.ab]
    if (o.bps === null && i.bps === null) continue
    live = true
    out += o.bps ?? 0
    inn += i.bps ?? 0
  }
  return live ? [out, inn] : null
}

const upDown = (up: number, down: number) => `↑${compactBps(up)} ↓${compactBps(down)}`

/**
 * Per pod, the summed live rate of its trunks to WAN peers, '↑' leaving the pod towards the WAN: '↑2.5G ↓1.5G'.
 * Pods without a live peer trunk are left out. Text only: it never moves a box.
 */
export function podWanRates(pods: readonly BorderPod[], layout: SiteDiagramLayout, dirs: ReadonlyMap<string, LinkDirs>): Map<string, string> {
  const rates = new Map<string, string>()
  for (const pod of pods) {
    const r = trunkRate(pod.glyphIds, (id) => layout.glyphs.get(id)?.band === 'peer', layout, dirs)
    if (r) rates.set(pod.id, upDown(...r))
  }
  return rates
}

/** Per WAN peer, the summed live rate of its trunks into the border pods, '↑' into the peer (towards the WAN, as podWanRates). */
export function peerWanRates(peerIds: readonly string[], pods: readonly BorderPod[], layout: SiteDiagramLayout, dirs: ReadonlyMap<string, LinkDirs>): Map<string, string> {
  const members = new Set(pods.flatMap((p) => p.glyphIds))
  const rates = new Map<string, string>()
  for (const id of peerIds) {
    const r = trunkRate([id], (o) => members.has(o), layout, dirs)
    if (r) rates.set(id, upDown(r[1], r[0]))
  }
  return rates
}

/** A pod header's titles, longest first: a narrow header keeps the WAN rate (shown only here) over the VRF count (in the popover). */
export function podTitles(vrfCount: number, rate: string | undefined): string[] {
  const vrfs = `${compactCount(vrfCount)} VRFs`
  return [...(rate ? [`POD · ${vrfs} · ${rate} ▸`, `${vrfs} · ${rate} ▸`, `${rate} ▸`] : [`POD · ${vrfs} ▸`, `${vrfs} ▸`]), '▸']
}

/** Boxed: one header/footer frame over the whole pod; else one per member pill. */
function podFrames(pod: BorderPod, glyphs: ReadonlyMap<string, Glyph>) {
  const boxed = podBoxable(pod, glyphs)
  const members = pod.glyphIds.flatMap((id) => glyphs.get(id) ?? [])
  const frames = boxed
    ? [{ x: pod.x, y: pod.y, w: pod.w, pillBottom: pod.y + (members[0]?.h ?? 0) }]
    : members.map((g) => ({ x: g.x, y: g.y, w: g.w, pillBottom: g.y + g.h }))
  return { boxed, frames }
}

/** The header bands of the pods (diagram units, down to the pill tops): rate beads must keep off them. */
export function podHeaderBoxes(pods: readonly BorderPod[], glyphs: ReadonlyMap<string, Glyph>) {
  return pods.flatMap((pod) =>
    podFrames(pod, glyphs).frames.map((f) => ({ x: f.x, y: f.y - POD_HEADER_H - POD_HEADER_GAP - 1, w: f.w, h: POD_HEADER_H + POD_HEADER_GAP + 1, pod: pod.id })),
  )
}

export const BorderPods = memo(function BorderPods({ layout, pods, plane, activePodId, onSelectPod, wanRates }: BorderPodsProps) {
  return (
    <g>
      {pods.map((pod) => {
        const { boxed, frames } = podFrames(pod, layout.glyphs)
        const footers = podFooter(pod, plane)
        const active = pod.id === activePodId
        const label = safeName(pod.label) ?? 'Border pod'
        const ariaLabel = `Border pod ${label}: ${pod.vrfCount} VRFs${pod.faultLabel ? `, ${pod.faultLabel}` : ''}`
        const titles = podTitles(pod.vrfCount, wanRates?.get(pod.id))
        return (
          <g key={pod.id} data-pod={pod.id}>
            {boxed && (
              <rect
                data-pod-box={pod.id}
                x={pod.x - POD_PAD}
                y={pod.y - POD_HEADER_H - POD_HEADER_GAP - 1}
                width={pod.w + 2 * POD_PAD}
                height={pod.h + POD_HEADER_H + POD_HEADER_GAP + 1 + POD_PAD}
                rx={4}
                fill={theme.hud.accent}
                fillOpacity={0.06}
                stroke={active ? theme.hud.accent : theme.hud.border}
                strokeWidth={active ? 1.5 : 1}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            )}
            {frames.map((f, i) => {
              const hy = f.y - POD_HEADER_H - POD_HEADER_GAP
              // One fault chip per pod (on its first frame): the others keep their room for the title
              const tone = i === 0 && pod.faultTone ? TONE[pod.faultTone] : null
              const chipW = tone && pod.faultLabel ? textEm(pod.faultLabel) * FABRIC_FONT.sub + 8 : 0
              const title = fitFirst(titles, f.w - chipW - 6, FABRIC_FONT.main)
              const footer = footers && fitFirst(footers, f.w, FABRIC_FONT.sub)
              return (
                <g key={i}>
                  <g
                    data-pod-header={pod.id}
                    role="button"
                    tabIndex={0}
                    aria-label={ariaLabel}
                    aria-expanded={active}
                    style={{ cursor: 'pointer' }}
                    onClick={() => onSelectPod(pod.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        onSelectPod(pod.id)
                      }
                    }}
                  >
                    <rect x={f.x} y={hy} width={f.w} height={POD_HEADER_H - 1} rx={2} fill={active ? POD_HEADER_ACTIVE : '#ffffff'} fillOpacity={1} stroke={theme.hud.accent} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
                    <text x={f.x + 3} y={hy + (POD_HEADER_H - 1) / 2} dominantBaseline="central" fill={theme.hud.accentText} fontSize={FABRIC_FONT.main} fontWeight={600} fontFamily={SANS} {...fitText(title, f.w - chipW - 6, FABRIC_FONT.main)}>
                      {title}
                    </text>
                    {tone && (
                      <g data-pod-fault={pod.faultLabel} data-tone={pod.faultTone}>
                        <rect x={f.x + f.w - chipW - 1} y={hy + 1} width={chipW} height={POD_HEADER_H - 3} rx={4} fill={tone.fill} stroke={tone.stroke} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
                        <text x={f.x + f.w - 1 - chipW / 2} y={hy + (POD_HEADER_H - 1) / 2} textAnchor="middle" dominantBaseline="central" fill={tone.text} fontSize={FABRIC_FONT.sub} fontWeight={700} fontFamily={SANS}>
                          {pod.faultLabel}
                        </text>
                      </g>
                    )}
                  </g>
                  {footer && (
                    <text
                      data-pod-footer={pod.id}
                      x={f.x + f.w / 2}
                      y={f.pillBottom + 8}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={pod.vxlanDown && plane === 'evpn' ? TONE.crit.text : theme.text.secondary}
                      fontSize={FABRIC_FONT.sub}
                      fontFamily={SANS}
                      pointerEvents="none"
                      {...fitText(footer, f.w, FABRIC_FONT.sub)}
                    >
                      {footer}
                    </text>
                  )}
                </g>
              )
            })}
          </g>
        )
      })}
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// VXLAN overlay ribbon
// ─────────────────────────────────────────────────────────────────────────────

/** In the gap under the spines: it ends ~28 units above the first hall header's text. */
const RIBBON_H = 16

export interface VxlanOverlayRibbonProps {
  summary: FabricOverlaySummary
  x: number
  y: number
  width: number
}

export const VxlanOverlayRibbon = memo(function VxlanOverlayRibbon({ summary: s, x, y, width }: VxlanOverlayRibbonProps) {
  const tone: Tone = s.vniDownCount > 0 ? 'crit' : s.vtepsUp < s.vtepsTotal ? 'warn' : s.anyStale ? 'muted' : 'ok'
  const down = s.vniDownCount > 0 ? ` · ${s.vniDownCount} VNI down` : ''
  const head = `VXLAN overlay · ${s.vtepsUp}/${s.vtepsTotal} VTEPs up`
  const text = fitFirst([`${head} · ${compactCount(s.l2VniCount)} L2 VNIs · ${compactCount(s.l3VniCount)} L3 VNIs${down}`, `${head}${down}`], width - 8, FABRIC_FONT.main)
  const t = TONE[tone]
  return (
    <g data-vxlan-ribbon="" data-tone={tone} pointerEvents="none">
      <rect x={x} y={y} width={width} height={RIBBON_H} rx={RIBBON_H / 2} fill={t.fill} fillOpacity={0.9} stroke={t.stroke} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
      <text x={x + width / 2} y={y + RIBBON_H / 2} textAnchor="middle" dominantBaseline="central" fill={t.text} fontSize={FABRIC_FONT.main} fontFamily={SANS} {...fitText(text, width - 8, FABRIC_FONT.main)}>
        {text}
      </text>
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// Spine EVPN-RR / OSPF badges
// ─────────────────────────────────────────────────────────────────────────────

/** Narrower spine blocks (many spines) have no room for the line-1 pills beside the name. */
const SPINE_PILL_MIN_W = 180
const pillW = (text: string) => textEm(text) * FABRIC_FONT.main + 10

function rrTone(s: SpineFabricSummary): Tone {
  if (s.stale) return 'muted'
  if (s.evpnEstablished < s.evpnTotal) return s.evpnEstablished === 0 ? 'crit' : 'warn'
  return 'ok'
}
function ospfTone(s: SpineFabricSummary): Tone {
  if (s.stale) return 'muted'
  if (s.ospfDown > 0) return s.ospfUp === 0 ? 'crit' : 'warn'
  return 'ok'
}
function spineLine2(s: SpineFabricSummary, plane: FabricPlane): { text: string; tone: Tone } | null {
  if (plane === 'underlay') return null // the strip's spine rate total keeps that line
  if (s.stale) return { text: 'stale', tone: 'muted' }
  if (plane === 'evpn') {
    return { text: `EVPN RR ${s.evpnEstablished}/${s.evpnTotal}${s.isPureTransit ? ' · transit only' : ''}`, tone: rrTone(s) }
  }
  // A collector without prefix counts still has the EVPN sessions to show
  const pfx = s.prefixesReceived != null ? `${compactCount(s.prefixesReceived)} pfx` : `EVPN ${s.evpnEstablished}/${s.evpnTotal}`
  return { text: s.bgpDown > 0 ? `${pfx} · ${s.bgpDown} BGP DN` : pfx, tone: s.bgpDown > 0 ? 'warn' : 'ok' }
}

export interface SpineFabricBadgesProps {
  layout: SiteDiagramLayout
  summaries: ReadonlyMap<string, SpineFabricSummary>
  plane: FabricPlane
  focus: ReturnType<typeof focusOf>
  previewRole: string | null
  roleOf: ReadonlyMap<string, string> | undefined
  fabricHighlightNodes?: ReadonlyMap<string, FabricNodeBadge>
  fabricBridgingNodes?: ReadonlySet<string>
}

export const SpineFabricBadges = memo(function SpineFabricBadges({
  layout,
  summaries,
  plane,
  focus,
  previewRole,
  roleOf,
  fabricHighlightNodes,
  fabricBridgingNodes,
}: SpineFabricBadgesProps) {
  return (
    <g pointerEvents="none">
      {layout.spineOrder.map((spineId) => {
        const g = layout.glyphs.get(spineId)
        const s = summaries.get(spineId)
        if (!g || !s) return null
        // Right-aligned on the name line, clear of the name: 'EVPN RR' shortens to 'RR', then the pills go
        const pillsWith = (rr: string) =>
          [
            s.evpnTotal > 0 && { attr: 'data-spine-rr-pill', text: `${rr} ${s.evpnEstablished}/${s.evpnTotal}`, tone: rrTone(s) },
            s.ospfTotal > 0 && { attr: 'data-spine-ospf-pill', text: `OSPF ${s.ospfUp}/${s.ospfTotal}`, tone: ospfTone(s) },
          ].filter((p): p is { attr: string; text: string; tone: Tone } => !!p)
        const room = g.x + g.w - 6 - (g.x + 20 + textEm(g.label) * FABRIC_FONT.main + 6)
        const fits = (ps: { text: string }[]) => ps.reduce((sum, p) => sum + pillW(p.text) + 3, -3) <= room
        const pills = g.w >= SPINE_PILL_MIN_W ? [pillsWith('EVPN RR'), pillsWith('RR')].find(fits) ?? [] : []
        let right = g.x + g.w - 6
        const placed = [...pills].reverse().map((p) => {
          const w = pillW(p.text)
          right -= w
          const at = right
          right -= 3
          return { ...p, x: at, w }
        })
        const line2 = spineLine2(s, plane)
        return (
          <g key={spineId} data-spine-badges={spineId} opacity={glyphOpacity(spineId, focus, previewRole, roleOf, fabricHighlightNodes, fabricBridgingNodes)}>
            {placed.map((p) => (
              <g key={p.attr} {...{ [p.attr]: spineId }} data-tone={p.tone}>
                <rect x={p.x} y={g.y + 2.5} width={p.w} height={15} rx={7.5} fill={TONE[p.tone].fill} stroke={TONE[p.tone].stroke} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
                <text x={p.x + p.w / 2} y={g.y + 10} textAnchor="middle" dominantBaseline="central" fill={TONE[p.tone].text} fontSize={FABRIC_FONT.main} fontWeight={600} fontFamily={SANS}>
                  {p.text}
                </text>
              </g>
            ))}
            {line2 && (
              <text
                data-spine-line2={spineId}
                data-tone={line2.tone}
                x={g.x + 8}
                y={g.y + 24}
                dominantBaseline="central"
                fill={line2.tone === 'ok' ? theme.text.secondary : TONE[line2.tone].text}
                fontSize={FABRIC_FONT.sub}
                fontFamily={SANS}
                {...fitText(line2.text, g.w - 16, FABRIC_FONT.sub)}
              >
                {line2.text}
              </text>
            )}
          </g>
        )
      })}
    </g>
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// Border pod VRF popover
// ─────────────────────────────────────────────────────────────────────────────

const POPOVER_ROWS = 50

const vrfRank = (v: BorderPodVrf) => (v.vniDown ? 2 : v.bgpDown ? 1 : 0)

export interface BorderPodPopoverProps {
  pod: BorderPod
  onSelectVrf: (name: string) => void
  onClose: () => void
  /** The diagram's HUD insets: the popover sits at their top, right-aligned left of the Layers panel. */
  insets: Pick<Insets, 'top' | 'right'>
}

/**
 * Searchable VRF list of one pod, faults first, capped to keep the DOM small on 600-VRF pods; Escape closes.
 * Positions itself: the diagram layer sits under the Layers panel (zIndex 20), so it must clear it, not overlap it.
 */
export const BorderPodPopover = memo(function BorderPodPopover({ pod, onSelectVrf, onClose, insets }: BorderPodPopoverProps) {
  const isMobile = useIsMobile()
  const [query, setQuery] = useState('')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const sorted = useMemo(
    () => [...pod.vrfs].sort((a, b) => vrfRank(b) - vrfRank(a) || naturalCompare(a.name, b.name)),
    [pod.vrfs],
  )
  const q = query.trim().toLowerCase()
  const matches = q ? sorted.filter((v) => v.name.toLowerCase().includes(q) || String(v.l3Vni ?? '').includes(q)) : sorted
  const shown = matches.slice(0, POPOVER_ROWS)
  const label = safeName(pod.label) ?? 'Border pod'

  return (
    <div
      data-pod-popover={pod.id}
      role="dialog"
      aria-label={`Border pod ${label} VRFs`}
      style={
        isMobile
          ? {
              ...popoverStyle,
              top: insets.top,
              left: 12,
              right: 12,
              width: 'auto',
              maxWidth: 'calc(100vw - 24px)',
              boxSizing: 'border-box',
              zIndex: 25,
            }
          : {
              ...popoverStyle,
              top: insets.top,
              right: Math.max(insets.right, LAYERS_PANEL_CLEARANCE),
              maxWidth: 'calc(100vw - 24px)',
              boxSizing: 'border-box',
            }
      }
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</strong>
        <button type="button" aria-label="Close pod VRFs" onClick={onClose} style={closeStyle}>
          ×
        </button>
      </div>
      <div style={{ color: theme.text.secondary, fontSize: 11 }}>
        {`${pod.vrfCount} VRFs · BGP ${pod.bgpEstablished}/${pod.bgpTotal} · EVPN ${pod.evpnEstablished}/${pod.evpnTotal}`}
        {pod.faultLabel && <span style={{ color: TONE[pod.faultTone ?? 'warn'].text, fontWeight: 700 }}>{` · ${pod.faultLabel}`}</span>}
      </div>
      <input
        type="search"
        className="net3d-mobile-input"
        aria-label="Filter pod VRFs"
        placeholder="Filter VRFs or L3 VNI"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        style={inputStyle}
      />
      <div style={{ overflowY: 'auto', minHeight: 0 }}>
        {shown.map((v) => {
          const name = safeName(v.name) ?? '(redacted)'
          const tag = v.vniDown ? 'VNI DN' : v.bgpDown ? 'BGP DN' : v.l3Vni !== null ? `L3 ${v.l3Vni}` : ''
          const tone = v.vniDown ? TONE.crit : v.bgpDown ? TONE.warn : null
          return (
            <button key={v.name} type="button" data-pod-vrf={name} onClick={() => onSelectVrf(v.name)} style={rowStyle}>
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
              <span style={{ color: tone?.text ?? theme.text.muted, fontWeight: tone ? 700 : 400 }}>{tag}</span>
            </button>
          )
        })}
        {matches.length === 0 && <div style={{ color: theme.text.muted, padding: 4 }}>No VRF matches</div>}
      </div>
      {matches.length > shown.length && (
        <div style={{ color: theme.text.muted, fontSize: 11 }}>{`Showing ${shown.length} of ${matches.length} — type to filter`}</div>
      )}
    </div>
  )
})

const popoverStyle: CSSProperties = {
  position: 'absolute',
  zIndex: 3,
  width: 280,
  maxHeight: '60vh',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: '8px 10px',
  background: '#ffffff', // opaque: the diagram must not show through the list
  border: `1px solid ${theme.hud.border}`,
  borderRadius: 6,
  boxShadow: theme.hud.shadow,
  fontFamily: SANS,
  fontSize: 12,
  color: theme.text.primary,
}
const closeStyle: CSSProperties = { border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16, lineHeight: 1, color: theme.text.secondary }
const inputStyle: CSSProperties = { padding: '3px 6px', border: `1px solid ${theme.hud.border}`, borderRadius: 4, fontSize: 12 }
const rowStyle: CSSProperties = {
  display: 'flex',
  width: '100%',
  gap: 8,
  padding: '2px 4px',
  border: 'none',
  background: 'transparent',
  textAlign: 'left',
  cursor: 'pointer',
  fontSize: 12,
  fontFamily: SANS,
  color: theme.text.primary,
}
