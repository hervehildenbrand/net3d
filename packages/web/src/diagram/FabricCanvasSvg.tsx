/**
 * Shared pan/zoom SVG shell of the alternative fabric views (split, matrix, swimlanes):
 * viewport resize, pan drag, non-passive wheel zoom, double-click refit, background click
 * and a fixed-position tooltip. Mirrors SiteDiagram without importing it (separate chunk).
 * Also the views' common model hook (useFabricAltView) and small SVG pieces.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { compactBps, naturalCompare, safeName, type LinkDirs, type LogicalEdge, type LogicalGraph, type SiteFabricIndex, type SiteTelemetry } from '@net3d/shared'
import { useAppStore } from '../store/useAppStore'
import { useIsMobile } from '../hooks/useIsMobile'
import { evaluateFabricHighlight, formatFabricTooltipRows, type FabricHighlightFilter } from '../lib/fabricHighlight'
import { classifyFabricSite, type FabricSiteBreakdown, type HeatBucketTone, type MlagVtepPair, type ProtoTone } from '../lib/fabricPlane'
import { DRAG_THRESHOLD } from '../lib/logicalEdit'
import { nodeClickAction, nodeTooltipRows, riserLive, siteEdgeDirs } from '../lib/logicalView'
import { layoutSiteDiagram, type RackInput } from '../lib/siteDiagramLayout'
import { computePinchStep, reanchorPanAfterPinch, stepZoomButton, type TouchPoint } from '../lib/touchPinch'
import { fitView, panBy, revealBox, scaleOf, wheelFactor, zoomAt, type Box, type Insets } from '../lib/viewBox'
import { theme } from '../theme'
import { DiagramZoomControls } from './DiagramZoomControls'
import { TONE, clipText, fitText, peerWanRates, podWanRates, textEm } from './FabricOverlays'

/** Props shared by the alternative fabric views (2–4); each view may add its own optional overrides. */
export interface FabricAltViewProps {
  siteName: string
  graph: LogicalGraph | null
  racks: RackInput[] | undefined
  telemetry: SiteTelemetry | undefined
  fabricIndex: SiteFabricIndex | null | undefined
  insets: Insets
  onSelectDevice: (id: string | null) => void
  onSelectSite: (name: string) => void
  /** Optional controlled override for fabricHighlight (falls back to the store). */
  fabricHighlightOverride?: FabricHighlightFilter
}

/**
 * Diagram area the alt views are shaped for: the worst real frame of a 1600 x 1000 window, less the open sites
 * menu (244), the Layers panel (256), the HUD with the auth user menu (180) and the layout-editing bar (60).
 */
export const ALT_VIEW_REF = { w: 1100, h: 760 }

/** Label sizes in layout units. The layouts fit ALT_VIEW_REF at >= 0.8, so main labels render >= 10 px and the rest >= 8 px. */
export const ALT_FONT = { main: 12.5, sub: 10 }

/** The column count in [lo, hi] whose layout bounds best fill ALT_VIEW_REF (ties keep the fewer columns). Counts only, never the live viewport. */
export function bestCols(lo: number, hi: number, boundsAt: (cols: number) => Box): number {
  let best = { cols: lo, score: -Infinity }
  for (let cols = lo; cols <= hi; cols++) {
    const b = boundsAt(cols)
    const score = Math.min(ALT_VIEW_REF.w / b.w, ALT_VIEW_REF.h / b.h)
    if (score > best.score) best = { cols, score }
  }
  return best.cols
}

const MIN_ZOOM_FACTOR = 0.5 // fitScale / 2, as SiteDiagram
const MAX_SCALE = 12

export interface FabricCanvasSvgProps {
  /** Content bounds (the background click target). */
  content: Box
  /** Box the auto-fit frames, by default `content`: a drawer opening below it then never shrinks the cards above. */
  fit?: Box
  /** A box to pan into view at the same scale, e.g. a drawer just opened below the fit. */
  reveal?: Box
  insets: Insets
  /** Viewport-pixel tooltip rows (hidden when null or empty). */
  tooltip?: { x: number; y: number; rows: string[] } | null
  onBackgroundClick?: () => void
  /** HTML chrome over the canvas, e.g. a popover. */
  overlay?: ReactNode
  children?: ReactNode
}

const windowSize = () =>
  typeof window !== 'undefined' ? { w: window.innerWidth, h: window.innerHeight } : { w: 1280, h: 800 }

/** The insets the fit, the reveal and the top clip share: none when they leave no room in the viewport. */
const safeInsets = (vp: { w: number; h: number }, insets: Insets): Insets =>
  vp.w - insets.left - insets.right < 1 || vp.h - insets.top - insets.bottom < 1 ? { top: 0, right: 0, bottom: 0, left: 0 } : insets

export function FabricCanvasSvg({ content, fit: fitBox = content, reveal, insets, tooltip, onBackgroundClick, overlay, children }: FabricCanvasSvgProps) {
  const isMobile = useIsMobile()
  const svgRef = useRef<SVGSVGElement>(null)
  const [viewport, setViewport] = useState(windowSize)
  const [view, setView] = useState<Box | null>(null) // null = auto-fit
  const dragRef = useRef<{ startX: number; startY: number; startView: Box; moved: boolean } | null>(null)
  const activePointersRef = useRef<Map<number, TouchPoint>>(new Map())
  const wasPinchingRef = useRef(false)
  const pinchViewRef = useRef<Box | null>(null)
  const clickSuppressed = useRef(false)

  // Never dividing by a zero-sized viewport or an inset larger than it
  const vp = { w: Math.max(1, viewport.w), h: Math.max(1, viewport.h) }
  const safe = safeInsets(vp, insets)
  const fitted = fitView(fitBox, vp, safe)
  const computedView = view ?? (reveal ? revealBox(fitted, vp, reveal, safe) : fitted)
  const minScale = scaleOf(fitted, viewport) * MIN_ZOOM_FACTOR

  useEffect(() => {
    const handleResize = () => {
      setViewport(windowSize())
      setView(null) // auto-fit again on resize
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  // A new reveal box (only when the box itself changes) pans a zoomed or panned view too, keeping its scale
  const revealKey = reveal ? `${reveal.x} ${reveal.y} ${reveal.w} ${reveal.h}` : ''
  useEffect(() => {
    if (reveal) setView((v) => v && revealBox(v, vp, reveal, safe))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the box itself
  }, [revealKey])

  // Non-passive wheel listener attached once; reads the latest view through a ref
  const wheelStateRef = useRef({ computedView, viewport, minScale })
  wheelStateRef.current = { computedView, viewport, minScale }
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = svg.getBoundingClientRect()
      const ws = wheelStateRef.current
      setView(
        zoomAt(ws.computedView, ws.viewport, wheelFactor(e.deltaY, e.deltaMode), e.clientX - rect.left, e.clientY - rect.top, ws.minScale, MAX_SCALE),
      )
    }
    svg.addEventListener('wheel', handleWheel, { passive: false })
    return () => svg.removeEventListener('wheel', handleWheel)
  }, [])

  const localPoint = (e: React.PointerEvent): TouchPoint => {
    const rect = svgRef.current?.getBoundingClientRect()
    return rect ? { x: e.clientX - rect.left, y: e.clientY - rect.top } : { x: e.clientX, y: e.clientY }
  }

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    const pt = localPoint(e)
    activePointersRef.current.set(e.pointerId, pt)
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    if (activePointersRef.current.size >= 2) {
      dragRef.current = null
      wasPinchingRef.current = true
      clickSuppressed.current = true
      pinchViewRef.current = pinchViewRef.current ?? computedView
      return
    }
    wasPinchingRef.current = false
    pinchViewRef.current = null
    dragRef.current = { startX: pt.x, startY: pt.y, startView: computedView, moved: false }
    clickSuppressed.current = false
  }
  const handlePointerMove = (e: React.PointerEvent) => {
    const pointers = activePointersRef.current
    if (pointers.size >= 2 && pointers.has(e.pointerId)) {
      const entries = [...pointers.entries()]
      const [idA, prevA] = entries[0]!
      const [idB, prevB] = entries[1]!
      const pt = localPoint(e)
      const nextA = e.pointerId === idA ? pt : prevA
      const nextB = e.pointerId === idB ? pt : prevB
      pointers.set(e.pointerId, pt)
      if (e.pointerId === idA || e.pointerId === idB) {
        const baseView = pinchViewRef.current ?? computedView
        const nextView = computePinchStep(prevA, prevB, nextA, nextB, baseView, vp, minScale, MAX_SCALE)
        pinchViewRef.current = nextView
        setView(nextView)
      }
      return
    }
    const d = dragRef.current
    if (!d) return
    const pt = localPoint(e)
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, pt)
    const dx = pt.x - d.startX
    const dy = pt.y - d.startY
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    d.moved = true
    clickSuppressed.current = true
    const nextView = panBy(d.startView, vp, dx, dy)
    pinchViewRef.current = nextView
    setView(nextView)
  }
  const endPan = (e: React.PointerEvent) => {
    const pointers = activePointersRef.current
    pointers.delete(e.pointerId)
    if (wasPinchingRef.current) {
      if (pointers.size === 1) {
        dragRef.current = reanchorPanAfterPinch(pointers, pinchViewRef.current ?? computedView)
        return
      }
      if (pointers.size === 0) {
        wasPinchingRef.current = false
        pinchViewRef.current = null
        dragRef.current = null
        return
      }
      return
    }
    dragRef.current = null
  }

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <svg
        ref={svgRef}
        data-fabric-canvas=""
        width="100%"
        height="100%"
        viewBox={`${computedView.x} ${computedView.y} ${computedView.w} ${computedView.h}`}
        // A pan (the drawer reveal too) moves cards up: none may sit under the top-left HUD
        style={{ display: 'block', touchAction: 'none', cursor: 'grab', userSelect: 'none', clipPath: `inset(${safe.top}px 0 0 0)` }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onLostPointerCapture={endPan}
        // A pan that moved swallows the click that ends it, so children need no drag check
        onClickCapture={(e) => {
          if (clickSuppressed.current) e.stopPropagation()
        }}
        onDoubleClick={() => setView(null)}
      >
        <rect x={content.x} y={content.y} width={content.w} height={content.h} fill="transparent" onClick={onBackgroundClick} />
        {children}
      </svg>
      {tooltip && tooltip.rows.length > 0 && (
        <div
          data-fabric-tooltip=""
          style={{
            position: 'fixed',
            left: tooltip.x + 12,
            top: tooltip.y - 8,
            background: theme.hud.background,
            border: `1px solid ${theme.hud.border}`,
            borderRadius: 6,
            padding: '6px 10px',
            boxShadow: theme.hud.shadow,
            zIndex: 100,
            pointerEvents: 'none',
            whiteSpace: 'pre-line',
            fontSize: 12,
            fontFamily: 'ui-sans-serif, system-ui, sans-serif',
            color: theme.text.primary,
          }}
        >
          {tooltip.rows.join('\n')}
        </div>
      )}
      {overlay}
      {isMobile && (
        <DiagramZoomControls
          onZoomIn={() => setView((v) => stepZoomButton(v ?? computedView, vp, 'in', minScale, MAX_SCALE))}
          onZoomOut={() => setView((v) => stepZoomButton(v ?? computedView, vp, 'out', minScale, MAX_SCALE))}
          onFit={() => setView(null)}
        />
      )}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Small SVG pieces shared by the views
// ─────────────────────────────────────────────────────────────────────────────

export const SANS = 'ui-sans-serif, system-ui, sans-serif'
/** Opacity of cards outside the active trace, shard or highlight. */
export const DIM = 0.22
export const label = (s: string | null | undefined) => safeName(s ?? null) ?? '(redacted)'
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function sessionTone(up: number, total: number, stale: boolean): ProtoTone {
  if (stale || total === 0) return 'muted'
  return up === total ? 'ok' : up === 0 ? 'crit' : 'warn'
}

/** SVG button semantics: click, Enter and Space. */
export function buttonProps(ariaLabel: string, onActivate: () => void) {
  return {
    role: 'button',
    tabIndex: 0,
    'aria-label': ariaLabel,
    style: { cursor: 'pointer' },
    onClick: onActivate,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onActivate()
      }
    },
  }
}

export function Text({ x, y, text, size = ALT_FONT.sub, width, weight, fill = theme.text.primary, anchor }: {
  x: number
  y: number
  text: string
  size?: number
  width: number
  weight?: number
  fill?: string
  anchor?: 'middle' | 'end'
}) {
  const shown = clipText(text, width, size)
  return (
    <text x={x} y={y} dominantBaseline="central" textAnchor={anchor} fill={fill} fontSize={size} fontWeight={weight} fontFamily={SANS} pointerEvents="none" {...fitText(shown, width, size)}>
      {shown}
    </text>
  )
}

export const BADGE_H = 14
/** Width of a Badge of `text` (layout units). */
export const badgeWidth = (text: string) => text.length * ALT_FONT.sub * 0.6 + 10

/** An opaque box behind a Text of the same props, so a trace or fan line painted earlier never crosses its letters. */
export function LabelBacking({ x, y, text, size = ALT_FONT.sub, width, anchor, fill = theme.scene.background }: {
  x: number
  y: number
  text: string
  size?: number
  width: number
  anchor?: 'middle' | 'end'
  fill?: string
}) {
  const w = Math.min(textEm(clipText(text, width, size)) * size, width) + 8
  const left = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w + 4 : x - 4
  return <rect data-label-bg="" x={left} y={y - size * 0.75} width={w} height={size * 1.5} rx={3} fill={fill} pointerEvents="none" />
}

export function Badge({ x, y, text, tone, attr, id }: { x: number; y: number; text: string; tone: ProtoTone; attr: string; id: string }) {
  const w = badgeWidth(text)
  const h = BADGE_H
  const t = TONE[tone]
  return (
    <g {...{ [attr]: id }} data-tone={tone}>
      <rect x={x} y={y} width={w} height={h} rx={h / 2} fill={t.fill} stroke={t.stroke} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
      <Text x={x + w / 2} y={y + h / 2} text={text} width={w - 4} weight={600} fill={t.text} anchor="middle" />
    </g>
  )
}

/** A border pod's fixed 10-bucket VRF health strip (faults first). */
export function HeatStrip({ buckets, x, y, w, h }: { buckets: readonly HeatBucketTone[]; x: number; y: number; w: number; h: number }) {
  return buckets.map((t, i) => (
    <rect key={i} data-vrf-heat-bucket={i} data-tone={t} x={x + i * (w / buckets.length)} y={y} width={w / buckets.length - 1} height={h} fill={t === 'empty' ? '#f1f5f9' : TONE[t].stroke} pointerEvents="none" />
  ))
}

const centerStyle = {
  position: 'absolute',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontFamily: SANS,
  fontSize: 14,
} as const

/** The loading / no-devices message a view shows instead of its canvas, or null. */
export function fabricViewPlaceholder({ siteName, graph, racks }: Pick<FabricAltViewProps, 'siteName' | 'graph' | 'racks'>) {
  if (!racks) return <div style={centerStyle}><span style={{ color: theme.text.secondary }}>Loading {siteName}...</span></div>
  if (!graph || graph.nodes.length === 0) {
    return <div style={centerStyle}><span style={{ color: theme.text.secondary }}>No network devices documented at {siteName}</span></div>
  }
  return null
}

export type SplitGroupBy = 'role' | 'hall'
export interface PairSection { key: string; title: string; hall: string | null; pairs: MlagVtepPair[] }

/** VTEP pair sections: L2+L3 / L2-only, or one per hall (natural order). */
export function sectionsOf(b: FabricSiteBreakdown, groupBy: SplitGroupBy): PairSection[] {
  if (groupBy === 'role') {
    return [
      { key: 'l3', title: 'L2+L3 VTEP Leafs', hall: null, pairs: b.l3VtepPairs },
      { key: 'l2', title: 'L2-Only VTEP Leafs', hall: null, pairs: b.l2VtepPairs },
    ].filter((s) => s.pairs.length > 0)
  }
  const byHall = new Map<string, MlagVtepPair[]>()
  for (const p of [...b.l3VtepPairs, ...b.l2VtepPairs]) {
    const hall = safeName(p.location) ?? 'Unassigned'
    byHall.set(hall, [...(byHall.get(hall) ?? []), p])
  }
  return [...byHall.keys()].sort(naturalCompare).map((hall) => ({ key: `hall:${hall}`, title: `Hall ${hall}`, hall, pairs: byHall.get(hall)! }))
}

export type FabricHover = { kind: 'pod' | 'pair'; id: string } | null
export interface FabricFocus { pods: Set<string>; pairs: Set<string> }

/** Cards in focus: a hovered pod or pair with its shards, else those matching the fabric highlight, else null. */
export function fabricFocus(b: FabricSiteBreakdown, hover: FabricHover, matchedDevices: ReadonlyMap<string, unknown> | null): FabricFocus | null {
  const pairs = [...b.l3VtepPairs, ...b.l2VtepPairs]
  if (hover?.kind === 'pod') {
    return { pods: new Set([hover.id]), pairs: new Set(pairs.filter((p) => p.shardIds.includes(hover.id)).map((p) => p.id)) }
  }
  if (hover?.kind === 'pair') {
    return { pods: new Set(pairs.find((p) => p.id === hover.id)?.shardIds ?? []), pairs: new Set([hover.id]) }
  }
  if (!matchedDevices?.size) return null
  return {
    pods: new Set(b.borderPods.filter((p) => p.glyphIds.some((id) => matchedDevices.has(id))).map((p) => p.id)),
    pairs: new Set(pairs.filter((p) => p.deviceIds.some((id) => matchedDevices.has(id))).map((p) => p.id)),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Common view model: breakdown, highlight, clicks, rates, tooltip and device pills
// ─────────────────────────────────────────────────────────────────────────────

const EMPTY_GRAPH: LogicalGraph = { nodes: [], edges: [] }

export function useFabricAltView({
  siteName,
  graph,
  racks,
  telemetry,
  fabricIndex,
  onSelectDevice,
  onSelectSite,
  fabricHighlightOverride,
}: Omit<FabricAltViewProps, 'insets'>) {
  const storeHighlight = useAppStore((s) => s.fabricHighlight)
  const setFabricHighlight = useAppStore((s) => s.setFabricHighlight)
  const highlight = fabricHighlightOverride !== undefined ? fabricHighlightOverride : storeHighlight
  const [tooltip, setTooltip] = useState<{ x: number; y: number; ids: string[] } | null>(null)

  const safeGraph = graph ?? EMPTY_GRAPH
  // The layout ignores the index, so a 30 s fabric poll re-runs only the classification
  const layout = useMemo(() => layoutSiteDiagram(safeGraph, racks ?? [], siteName), [safeGraph, racks, siteName])
  const breakdown = useMemo(
    () => classifyFabricSite(layout, safeGraph, racks ?? [], fabricIndex),
    [layout, safeGraph, racks, fabricIndex],
  )
  const nodeById = useMemo(() => new Map(safeGraph.nodes.map((n) => [n.id, n])), [safeGraph])
  const spineIds = useMemo(() => new Set(breakdown.spines.map((n) => n.id)), [breakdown])
  const edgesByNode = useMemo(() => {
    const map = new Map<string, LogicalEdge[]>()
    for (const e of safeGraph.edges) for (const id of [e.a, e.b]) map.set(id, [...(map.get(id) ?? []), e])
    return map
  }, [safeGraph])
  /** Devices matching the active fabric highlight; null without a highlight or index. */
  const matchedDevices = useMemo(
    () => (highlight && fabricIndex ? evaluateFabricHighlight(highlight, fabricIndex, safeGraph).matchedDevices : null),
    [highlight, fabricIndex, safeGraph],
  )

  // The Board's WAN rates: per pod over its trunks to WAN peers, per peer over its trunks into the pods
  const wan = useMemo(() => {
    const dirs = new Map<string, LinkDirs>()
    const byId = new Map(safeGraph.edges.map((e) => [e.id, e]))
    for (const e of layout.edges) {
      const g = telemetry && e.kind === 'trunk' ? byId.get(e.id) : undefined
      const d = g && siteEdgeDirs(g, telemetry!)
      if (d) dirs.set(e.id, d)
    }
    return {
      pods: podWanRates(breakdown.borderPods, layout, dirs),
      peers: peerWanRates(breakdown.wanPeers.map((n) => n.id), breakdown.borderPods, layout, dirs),
    }
  }, [layout, safeGraph, telemetry, breakdown])

  /** Summed riser rates of `ids` over their links to spines (toSpine) or to non-spines. */
  const rateText = (ids: string[], toSpine: boolean, arrows: [string, string]) => {
    if (!telemetry) return null
    let out: number | null = null
    let inn: number | null = null
    for (const id of ids) {
      const edges = (edgesByNode.get(id) ?? []).filter((e) => spineIds.has(e.a === id ? e.b : e.a) === toSpine)
      const r = riserLive(id, edges, telemetry)
      if (r?.out.bps != null) out = (out ?? 0) + r.out.bps
      if (r?.in.bps != null) inn = (inn ?? 0) + r.in.bps
    }
    if (out === null && inn === null) return null
    return `${arrows[0]}${out === null ? '–' : compactBps(out)} ${arrows[1]}${inn === null ? '–' : compactBps(inn)}`
  }

  const selectNode = useCallback(
    (id: string) => {
      const node = nodeById.get(id)
      const action = node ? nodeClickAction(node, 'site') : null
      if (action?.kind === 'select') onSelectDevice(action.id)
      else if (action?.kind === 'site') onSelectSite(action.name)
    },
    [nodeById, onSelectDevice, onSelectSite],
  )
  const selectVrf = useCallback((name: string) => setFabricHighlight({ kind: 'vrf', value: name }), [setFabricHighlight])

  /** Pointer handlers showing the tooltip rows of `ids` (one device, or both leafs of a pair). */
  const hoverTooltip = (ids: string[]) => ({
    onPointerEnter: (e: PointerEvent) => setTooltip({ x: e.clientX, y: e.clientY, ids }),
    onPointerLeave: () => setTooltip(null),
  })
  const tooltipRows = (tooltip?.ids ?? []).flatMap((id) => {
    const node = nodeById.get(id)
    if (!node) return []
    const dev = fabricIndex?.devices[node.name] ?? fabricIndex?.devices[node.id]
    const rate = wan.peers.get(id)
    return [...nodeTooltipRows(node), ...formatFabricTooltipRows(dev), ...(rate ? [`WAN ${rate}`] : [])].map((row) => label(row))
  })

  /** A clickable device pill (opens DevicePanel, or enters a remote site). */
  const pill = (id: string, r: Box, fill: string) => {
    const name = label(nodeById.get(id)?.name ?? id)
    const rate = wan.peers.get(id)
    return (
      <g key={id} data-node={id} {...buttonProps(rate ? `${name} · WAN ${rate}` : name, () => selectNode(id))} {...hoverTooltip([id])}>
        <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={r.h / 2} fill={fill} fillOpacity={0.16} stroke={fill} strokeWidth={1} vectorEffect="non-scaling-stroke" />
        <Text x={r.x + r.w / 2} y={r.y + r.h / 2} text={name} size={ALT_FONT.main} width={r.w - 8} weight={600} anchor="middle" />
      </g>
    )
  }

  /** A WAN peer's trunk rate centred under its pill, on a backing over the lines below (null without one). */
  const peerRate = (id: string, r: Box, fill?: string) => {
    const rate = wan.peers.get(id)
    if (!rate) return null
    const y = r.y + r.h + 7
    return (
      <g data-wan-peer-rate={id}>
        <LabelBacking x={r.x + r.w / 2} y={y} text={rate} width={r.w} anchor="middle" fill={fill} />
        <Text x={r.x + r.w / 2} y={y} text={rate} width={r.w} fill={theme.text.secondary} anchor="middle" />
      </g>
    )
  }

  return {
    graph: safeGraph,
    podRate: (id: string) => wan.pods.get(id),
    peerRate,
    highlight,
    setFabricHighlight,
    breakdown,
    nodeById,
    spineIds,
    matchedDevices,
    rateText,
    selectNode,
    selectVrf,
    hoverTooltip,
    tooltip: tooltip ? { x: tooltip.x, y: tooltip.y, rows: tooltipRows } : null,
    pill,
  }
}
