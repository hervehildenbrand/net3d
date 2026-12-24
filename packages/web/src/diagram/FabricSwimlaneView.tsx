/**
 * Protocol Swimlane Stack: five horizontal bands (WAN core, border edge, spine core,
 * VXLAN rail, access racks by hall) with gutter labels, and one SVG group of inter-lane paths per
 * protocol layer (bundled at rest, exact for the hovered or highlighted cards). Geometry comes
 * from counts only; live data is text and tone.
 */
import { useCallback, useMemo, useState } from 'react'
import { compactCount, type LogicalNode } from '@net3d/shared'
import { formatFabricFilterLabel } from '../lib/fabricHighlight'
import {
  summarizeFabricOverlay,
  summarizeSpineFabric,
  type FabricSiteBreakdown,
  type MlagVtepPair,
  type ProtoTone,
  type SwimlaneLayer,
} from '../lib/fabricPlane'
import type { Box } from '../lib/viewBox'
import { useAppStore } from '../store/useAppStore'
import { theme } from '../theme'
import {
  ALT_FONT,
  DIM,
  FabricCanvasSvg,
  bestCols,
  HeatStrip,
  LabelBacking,
  Text,
  buttonProps,
  fabricFocus,
  fabricViewPlaceholder,
  label,
  plural,
  sectionsOf,
  sessionTone,
  useFabricAltView,
  type FabricAltViewProps,
  type FabricHover,
} from './FabricCanvasSvg'
import { BorderPodPopover, TONE, fitFirst, podTitles } from './FabricOverlays'

export type FabricSwimlaneViewProps = FabricAltViewProps & {
  /** Protocol layers to draw (falls back to the store's swimlaneLayers). */
  activeLayers?: ReadonlySet<SwimlaneLayer>
}

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic geometry
// ─────────────────────────────────────────────────────────────────────────────

export const SWIMLANES = [
  ['wan', 'WAN CORE', 'IS-IS / SR'],
  ['border', 'BORDER EDGE', 'BGP / VRF GW'],
  ['spine', 'SPINE CORE', 'OSPF + RR'],
  ['vxlan', 'VXLAN RAIL', 'Overlay Bus'],
  ['access', 'ACCESS RACKS', 'By Hall'],
] as const
export type Swimlane = (typeof SWIMLANES)[number][0]

const GUTTER = 112
const GAP = 12
const PAD = 8
const MIN_BODY = 16
const TRUNK = 12 // room for the buses running along a band edge
const ROW_COLS = 8
const PILL_H = 20
const PEER_W = 130
const PEER_H = 24
const POD_W = 200
const POD_H = 86
const FW_W = 300
const FW_COLS = 4
const FW_HEAD = 38
const SPINE_W = 220
const SPINE_H = 62
const PORT_H = 16
const RAIL_H = 28
const HALL_HEAD = 18
const TILE_W = 160
/** Tile columns tried by the fit: the one that best fills the reference frame wins. */
const TILE_COLS_MIN = 4
const TILE_COLS_MAX = 10
const ROW_H = 21
const TILE_H = 18 + 2 * ROW_H + 14
const NF_W = 130

/** Lane fills, alternating from the WAN lane. */
const LANE_FILL = ['#f8fafc', theme.hud.background] as const

const rowWidth = (n: number, w: number, cols = ROW_COLS) => (n > 0 ? Math.min(n, cols) * (w + GAP) - GAP : 0)

export interface SwimlaneLayout {
  bounds: Box
  /** The bounds with the footer shut: the canvas fits these, so opening the footer never shrinks the lanes. */
  fit: Box
  /** Full-width bands, gutter included. */
  lanes: Record<Swimlane, Box>
  /** Keys: `peer:<id>`, pod id, `fw`, `fw:<id>`, `spine:<id>`, `rail`, `hall:<hall>`, pair id, `footer`, `nf:<id>`. */
  boxes: Map<string, Box>
  halls: { hall: string; pairs: MlagVtepPair[] }[]
}

/** Band and card boxes from the breakdown's counts and order and the footer state only. */
export function swimlaneLayout(b: FabricSiteBreakdown, footerOpen: boolean): SwimlaneLayout {
  // Columns chosen with the footer shut, so opening it never reflows the tiles
  const cols = bestCols(TILE_COLS_MIN, TILE_COLS_MAX, (c) => layoutAt(b, false, c).bounds)
  const shut = layoutAt(b, false, cols)
  return { ...(footerOpen ? layoutAt(b, true, cols) : shut), fit: shut.bounds }
}

function layoutAt(b: FabricSiteBreakdown, footerOpen: boolean, tileCols: number): Omit<SwimlaneLayout, 'fit'> {
  const boxes = new Map<string, Box>()
  const halls = sectionsOf(b, 'hall').map((s) => ({ hall: s.hall!, pairs: s.pairs }))
  const fwH = FW_HEAD + Math.ceil(b.firewalls.length / FW_COLS) * (PILL_H + 4)
  const width = Math.max(
    720,
    rowWidth(b.wanPeers.length, PEER_W),
    b.borderPods.length * (POD_W + GAP) + FW_W,
    rowWidth(b.spines.length, SPINE_W),
    Math.max(0, ...halls.map((h) => rowWidth(h.pairs.length, TILE_W, tileCols))),
    rowWidth(b.nonFabricDevices.length, NF_W),
  )
  /** Wrapped, centred grid right of the gutter; returns its bottom. */
  const grid = (keys: string[], w: number, h: number, cols: number, y: number) => {
    keys.forEach((key, i) => {
      const inRow = Math.min(cols, keys.length - Math.floor(i / cols) * cols)
      const x0 = GUTTER + (width - (inRow * (w + GAP) - GAP)) / 2
      boxes.set(key, { x: x0 + (i % cols) * (w + GAP), y: y + Math.floor(i / cols) * (h + GAP), w, h })
    })
    return keys.length ? y + Math.ceil(keys.length / cols) * (h + GAP) - GAP : y
  }

  const lanes = {} as Record<Swimlane, Box>
  let y = 0
  const band = (key: Swimlane, place: (top: number) => number) => {
    const top = y + PAD
    const bottom = Math.max(top + MIN_BODY, place(top))
    lanes[key] = { x: 0, y, w: GUTTER + width, h: bottom + PAD - y }
    y = bottom + PAD
  }

  band('wan', (top) => grid(b.wanPeers.map((n) => `peer:${n.id}`), PEER_W, PEER_H, ROW_COLS, top))
  band('border', (top) => {
    let x = GUTTER + (width - (b.borderPods.length * (POD_W + GAP) + FW_W)) / 2
    for (const pod of b.borderPods) {
      boxes.set(pod.id, { x, y: top, w: POD_W, h: POD_H })
      x += POD_W + GAP
    }
    boxes.set('fw', { x, y: top, w: FW_W, h: fwH })
    const pw = (FW_W - 16 - (FW_COLS - 1) * 4) / FW_COLS
    b.firewalls.forEach((n, i) => {
      boxes.set(`fw:${n.id}`, { x: x + 8 + (i % FW_COLS) * (pw + 4), y: top + FW_HEAD + Math.floor(i / FW_COLS) * (PILL_H + 4), w: pw, h: PILL_H })
    })
    return top + Math.max(POD_H, fwH) + TRUNK
  })
  band('spine', (top) => grid(b.spines.map((n) => `spine:${n.id}`), SPINE_W, SPINE_H, ROW_COLS, top))
  band('vxlan', (top) => {
    boxes.set('rail', { x: GUTTER, y: top, w: width, h: RAIL_H })
    return top + RAIL_H
  })
  band('access', (top) => {
    let t = top + TRUNK
    for (const h of halls) {
      boxes.set(`hall:${h.hall}`, { x: GUTTER, y: t, w: width, h: HALL_HEAD })
      t = grid(h.pairs.map((p) => p.id), TILE_W, TILE_H, tileCols, t + HALL_HEAD) + GAP
    }
    const footerTop = t
    t += PILL_H
    if (footerOpen) t = grid(b.nonFabricDevices.map((n) => `nf:${n.id}`), NF_W, PILL_H, ROW_COLS, t + 6)
    boxes.set('footer', { x: GUTTER, y: footerTop, w: width, h: t - footerTop })
    return t
  })

  return { bounds: { x: -GAP, y: -GAP, w: GUTTER + width + 2 * GAP, h: y + 2 * GAP }, lanes, boxes, halls }
}

// ─────────────────────────────────────────────────────────────────────────────
// Protocol paths
// ─────────────────────────────────────────────────────────────────────────────

type Pt = [number, number]
const at = (r: Box, f: number, edge: 'top' | 'bottom'): Pt => [r.x + r.w * f, edge === 'top' ? r.y : r.y + r.h]

/** Orthogonal bus: one trunk at `y` spanning every end, each end dropping onto it. */
function busPath(ends: Pt[], y: number): string {
  if (ends.length < 2) return ''
  const xs = ends.map((p) => p[0])
  return [`M${Math.min(...xs)} ${y} H${Math.max(...xs)}`, ...ends.map(([x, py]) => `M${x} ${py} V${y}`)].join(' ')
}

const LAYER_STYLE: Record<SwimlaneLayer, { stroke: string; dash?: string }> = {
  isis: { stroke: theme.swimlane.isis },
  borderBgp: { stroke: theme.swimlane.borderBgp, dash: '6 3' },
  ospf: { stroke: theme.swimlane.ospf },
  evpnBgp: { stroke: theme.swimlane.evpnBgp, dash: '4 3' },
  vxlan: { stroke: theme.swimlane.vxlan, dash: '5 3' },
}
/** Leaf micro-strip dots, left to right: the swimlane layer each one belongs to and its key in the leaf's own tones. */
const DOTS = [
  ['ospf', 'ospf', 'ospf'],
  ['evpn', 'evpnBgp', 'bgp'],
  ['vxlan', 'vxlan', 'vxlan'],
] as const

/** One layer's path through the given pods and VTEP tiles: every card when bundled, the focused ones otherwise. */
function layerPath(layer: SwimlaneLayer, geo: SwimlaneLayout, b: FabricSiteBreakdown, pods: Box[], tiles: Box[]): string {
  const box = (k: string) => geo.boxes.get(k)!
  const spines = b.spines.map((n) => box(`spine:${n.id}`))
  const rail = box('rail')
  const { border, spine, access } = geo.lanes
  // Each protocol leaves a card at its own fraction of the width so parallel layers never overlap
  switch (layer) {
    case 'isis':
      return pods.length ? busPath([...b.wanPeers.map((n) => at(box(`peer:${n.id}`), 0.5, 'bottom')), ...pods.map((r) => at(r, 0.5, 'top'))], border.y) : ''
    case 'borderBgp':
      return busPath([...pods.map((r) => at(r, 0.85, 'bottom')), at(box('fw'), 0.5, 'bottom')], border.y + border.h - PAD - TRUNK / 2)
    case 'ospf':
    case 'evpnBgp': {
      const [f, port, dy] = layer === 'ospf' ? [0.3, 0.25, -3] : [0.6, 0.75, 3]
      return [
        pods.length ? busPath([...pods.map((r) => at(r, f, 'bottom')), ...spines.map((r) => at(r, port, 'top'))], spine.y + dy) : '',
        tiles.length ? busPath([...spines.map((r) => at(r, port, 'bottom')), ...tiles.map((r) => at(r, f, 'top'))], access.y + PAD + TRUNK / 2 + dy) : '',
      ].join(' ')
    }
    case 'vxlan':
      return [...pods.map((r) => `M${r.x + r.w / 2} ${r.y + r.h} V${rail.y}`), ...tiles.map((r) => `M${r.x + r.w / 2} ${r.y} V${rail.y + rail.h}`)].join(' ')
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// View
// ─────────────────────────────────────────────────────────────────────────────

export function FabricSwimlaneView({ activeLayers, insets, ...props }: FabricSwimlaneViewProps) {
  const { fabricIndex } = props
  const { highlight, setFabricHighlight, breakdown, spineIds, matchedDevices, rateText, podRate, peerRate, selectVrf, tooltip, pill } = useFabricAltView(props)
  const storeLayers = useAppStore((s) => s.swimlaneLayers)
  const layers = activeLayers ?? storeLayers
  const [footerOpen, setFooterOpen] = useState(false)
  const [openPodId, setOpenPodId] = useState<string | null>(null)
  const [hover, setHover] = useState<FabricHover>(null)

  const geo = useMemo(() => swimlaneLayout(breakdown, footerOpen), [breakdown, footerOpen])
  const spineSummaries = useMemo(() => summarizeSpineFabric([...spineIds], fabricIndex), [spineIds, fabricIndex])
  const overlay = useMemo(() => summarizeFabricOverlay(fabricIndex), [fabricIndex])
  const focus = useMemo(() => fabricFocus(breakdown, hover, matchedDevices), [breakdown, hover, matchedDevices])

  const closePod = useCallback(() => setOpenPodId(null), [])

  const placeholder = fabricViewPlaceholder(props)
  if (placeholder) return placeholder

  const box = (key: string) => geo.boxes.get(key)!
  const pods = breakdown.borderPods
  const pairs = geo.halls.flatMap((h) => h.pairs)
  const dimmed = (kind: 'pods' | 'pairs', id: string) => focus !== null && !focus[kind].has(id)
  const openPod = openPodId ? pods.find((p) => p.id === openPodId) ?? null : null
  const rail = box('rail')
  const fw = box('fw')
  const footer = box('footer')
  const railText = `VXLAN OVERLAY${overlay ? ` · ${overlay.vtepsUp}/${overlay.vtepsTotal} VTEPs up · ${compactCount(overlay.l2VniCount)} L2 / ${compactCount(overlay.l3VniCount)} L3 VNIs${overlay.vniDownCount > 0 ? ` · ${overlay.vniDownCount} VNI down` : ''}` : ''}`

  const portBar = (r: Box, side: 0 | 1, attr: 'ospf' | 'evpn', text: string, tone: ProtoTone) => {
    const t = TONE[tone]
    const x = r.x + 4 + side * (r.w / 2)
    const w = r.w / 2 - 6
    return (
      <g data-spine-port={attr} data-tone={tone}>
        <rect x={x} y={r.y + r.h - PORT_H - 4} width={w} height={PORT_H} rx={3} fill={t.fill} stroke={t.stroke} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
        <Text x={x + w / 2} y={r.y + r.h - PORT_H / 2 - 4} text={text} width={w - 6} weight={700} fill={t.text} anchor="middle" />
      </g>
    )
  }

  return (
    <FabricCanvasSvg
      content={geo.bounds}
      fit={geo.fit}
      reveal={footerOpen ? footer : undefined}
      insets={insets}
      tooltip={tooltip}
      onBackgroundClick={closePod}
      overlay={openPod && <BorderPodPopover key={openPod.id} pod={openPod} onSelectVrf={selectVrf} onClose={closePod} insets={insets} />}
    >
      <g data-fabric-view="swimlanes">
        {SWIMLANES.map(([key], i) => {
          const r = geo.lanes[key]
          return <rect key={key} data-lane-bg={key} x={r.x} y={r.y} width={r.w} height={r.h} fill={LANE_FILL[i % 2]} pointerEvents="none" />
        })}
        <path d={`M${GUTTER - 8} 0 V${geo.bounds.y + geo.bounds.h - GAP}`} stroke={theme.hud.border} strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />

        {/* Protocol paths under the cards: bundled at rest, faded behind the focused cards' exact paths */}
        {[...layers].sort().map((layer) => {
          const { stroke, dash } = LAYER_STYLE[layer]
          const bundle = layerPath(layer, geo, breakdown, pods.map((p) => box(p.id)), pairs.map((p) => box(p.id)))
          const focused =
            focus && layerPath(layer, geo, breakdown, pods.filter((p) => focus.pods.has(p.id)).map((p) => box(p.id)), pairs.filter((p) => focus.pairs.has(p.id)).map((p) => box(p.id)))
          return (
            <g key={layer} data-proto-layer={layer} pointerEvents="none" fill="none" stroke={stroke} strokeDasharray={dash}>
              {bundle && <path d={bundle} strokeWidth={1} strokeOpacity={focus ? 0.2 : 0.6} vectorEffect="non-scaling-stroke" />}
              {focused && <path data-focus-path="" d={focused} strokeWidth={2} vectorEffect="non-scaling-stroke" />}
            </g>
          )
        })}

        {SWIMLANES.map(([key, title, sub]) => {
          const r = geo.lanes[key]
          return (
            <g key={key} data-swimlane={key}>
              <Text x={8} y={r.y + 14} text={title} size={ALT_FONT.main} width={GUTTER - 20} weight={700} fill={theme.text.secondary} />
              <Text x={8} y={r.y + 29} text={sub} width={GUTTER - 20} fill={theme.text.muted} />

              {key === 'wan' && breakdown.wanPeers.map((n) => <g key={n.id} data-wan-peer={n.id}>{peerRate(n.id, box(`peer:${n.id}`), LANE_FILL[0])}{pill(n.id, box(`peer:${n.id}`), theme.tier.remote)}</g>)}

              {key === 'border' && (
                <>
                  {pods.map((pod) => {
                    const p = box(pod.id)
                    const dim = dimmed('pods', pod.id)
                    const tone = pod.faultTone ? TONE[pod.faultTone] : null
                    const pw = (p.w - 16 - (pod.glyphIds.length - 1) * 4) / Math.max(1, pod.glyphIds.length)
                    const rate = rateText(pod.glyphIds, true, ['spine ↑', '↓'])
                    const titleW = tone ? p.w - 80 : p.w - 20
                    return (
                      <g
                        key={pod.id}
                        data-swimlane-pod={pod.id}
                        {...(dim ? { 'data-dimmed': 'true' } : {})}
                        opacity={dim ? DIM : 1}
                        onPointerEnter={() => setHover({ kind: 'pod', id: pod.id })}
                        onPointerLeave={() => setHover(null)}
                      >
                        <rect x={p.x} y={p.y} width={p.w} height={p.h} rx={6} fill={theme.hud.background} stroke={pod.id === openPodId ? theme.hud.accent : theme.hud.border} strokeWidth={pod.id === openPodId ? 1.5 : 1} vectorEffect="non-scaling-stroke" />
                        <g data-pod-header={pod.id} aria-expanded={pod.id === openPodId} {...buttonProps(`Border pod ${label(pod.label)}: ${pod.vrfCount} VRFs`, () => setOpenPodId((o) => (o === pod.id ? null : pod.id)))}>
                          <rect x={p.x + 4} y={p.y + 4} width={p.w - 8} height={18} rx={3} fill={theme.hud.accent} fillOpacity={0.1} />
                          <Text x={p.x + 10} y={p.y + 13} text={fitFirst(podTitles(pod.vrfCount, podRate(pod.id)), titleW, ALT_FONT.main)} size={ALT_FONT.main} width={titleW} weight={700} fill={theme.hud.accentText} />
                          {tone && <Text x={p.x + p.w - 10} y={p.y + 13} text={pod.faultLabel!} width={64} weight={700} fill={tone.text} anchor="end" />}
                        </g>
                        {pod.glyphIds.map((id, i) => pill(id, { x: p.x + 8 + i * (pw + 4), y: p.y + 26, w: pw, h: PILL_H }, theme.hud.accent))}
                        <Text x={p.x + 8} y={p.y + 56} text={`BGP ${pod.bgpEstablished}/${pod.bgpTotal} · EVPN ${pod.evpnEstablished}/${pod.evpnTotal}`} width={p.w - 16} fill={theme.text.secondary} />
                        <HeatStrip buckets={pod.vrfHeatBuckets} x={p.x + 8} y={p.y + 63} w={p.w - 16} h={5} />
                        {rate && <Text x={p.x + p.w - 8} y={p.y + 77} text={rate} width={p.w / 2 - 8} fill={theme.text.secondary} anchor="end" />}
                      </g>
                    )
                  })}
                  <g data-fw-cluster="">
                    <rect x={fw.x} y={fw.y} width={fw.w} height={fw.h} rx={6} fill={theme.alert.errorBg} stroke={theme.alert.errorBorder} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                    <Text x={fw.x + 8} y={fw.y + 12} text={`FIREWALL CLUSTER · ${plural(breakdown.firewalls.length, 'firewall')}`} size={ALT_FONT.main} width={fw.w - 16} weight={700} fill={theme.alert.errorDark} />
                    <Text
                      x={fw.x + 8}
                      y={fw.y + 28}
                      text={`Border BGP ${breakdown.borderBgpEstablished}/${breakdown.borderBgpTotal}${breakdown.borderBgpDown > 0 ? ` · ${breakdown.borderBgpDown} DN` : ''}`}
                      width={fw.w - 16}
                      fill={breakdown.borderBgpDown > 0 ? TONE.warn.text : theme.text.primary}
                    />
                    {breakdown.firewalls.map((n) => pill(n.id, box(`fw:${n.id}`), theme.alert.error))}
                  </g>
                </>
              )}

              {key === 'spine' &&
                breakdown.spines.map((n) => {
                  const r = box(`spine:${n.id}`)
                  const s = spineSummaries.get(n.id)
                  const rate = rateText([n.id], false, ['↓', '↑'])
                  return (
                    <g key={n.id} data-swimlane-spine={n.id}>
                      <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={6} fill={theme.hud.background} stroke={theme.tier.spine} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                      {pill(n.id, { x: r.x + 6, y: r.y + 4, w: r.w - 12, h: PILL_H }, theme.tier.spine)}
                      {rate && <Text x={r.x + r.w / 2} y={r.y + 33} text={rate} width={r.w - 12} fill={theme.text.secondary} anchor="middle" />}
                      {portBar(r, 0, 'ospf', s ? `OSPF FULL ${s.ospfUp}/${s.ospfTotal}` : 'OSPF FULL –', s ? sessionTone(s.ospfUp, s.ospfTotal, s.stale) : 'muted')}
                      {portBar(r, 1, 'evpn', s ? `BGP EVPN RR ${s.evpnEstablished}/${s.evpnTotal}` : 'BGP EVPN RR –', s ? sessionTone(s.evpnEstablished, s.evpnTotal, s.stale) : 'muted')}
                    </g>
                  )
                })}

              {key === 'vxlan' && (
                <g data-vxlan-rail="">
                  {/* Painted under the translucent rail: paths crossing the rail stay off the label */}
                  <LabelBacking x={rail.x + 16} y={rail.y + rail.h / 2} text={railText} size={ALT_FONT.main} width={rail.w - 220} fill="#ffffff" />
                  <rect x={rail.x} y={rail.y} width={rail.w} height={rail.h} rx={rail.h / 2} fill={LAYER_STYLE.vxlan.stroke} fillOpacity={0.12} stroke={LAYER_STYLE.vxlan.stroke} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                  <Text
                    x={rail.x + 16}
                    y={rail.y + rail.h / 2}
                    text={railText}
                    size={ALT_FONT.main}
                    width={rail.w - 220}
                    weight={700}
                    fill={overlay && overlay.vniDownCount > 0 ? TONE.crit.text : theme.hud.accentText}
                  />
                  {highlight && (
                    <>
                      <g data-vxlan-highlight="" pointerEvents="none">
                        <rect x={rail.x + rail.w - 196} y={rail.y + 5} width={150} height={rail.h - 10} rx={(rail.h - 10) / 2} fill={theme.hud.accent} fillOpacity={0.2} stroke={theme.hud.accent} vectorEffect="non-scaling-stroke" />
                        <Text x={rail.x + rail.w - 121} y={rail.y + rail.h / 2} text={label(formatFabricFilterLabel(highlight))} width={140} weight={700} fill={theme.hud.accentText} anchor="middle" />
                      </g>
                      <g data-highlight-clear="" {...buttonProps('Clear fabric highlight', () => setFabricHighlight(null))}>
                        <rect x={rail.x + rail.w - 40} y={rail.y + 5} width={30} height={rail.h - 10} rx={(rail.h - 10) / 2} fill={theme.hud.background} stroke={theme.hud.border} vectorEffect="non-scaling-stroke" />
                        <Text x={rail.x + rail.w - 25} y={rail.y + rail.h / 2} text="✕" width={24} weight={700} fill={theme.text.secondary} anchor="middle" />
                      </g>
                    </>
                  )}
                </g>
              )}

              {key === 'access' && (
                <>
                  {geo.halls.map((h) => {
                    const hr = box(`hall:${h.hall}`)
                    return (
                      <g key={h.hall} data-hall-header={h.hall}>
                        {/* The access lane's own fill (an even lane) */}
                        <LabelBacking x={hr.x} y={hr.y + HALL_HEAD / 2} text={`Hall ${h.hall} · ${plural(h.pairs.length, 'rack pair')}`} size={ALT_FONT.main} width={hr.w} fill={LANE_FILL[0]} />
                        <Text x={hr.x} y={hr.y + HALL_HEAD / 2} text={`Hall ${h.hall} · ${plural(h.pairs.length, 'rack pair')}`} size={ALT_FONT.main} width={hr.w} weight={700} fill={theme.text.secondary} />
                        {h.pairs.map((p) => {
                          const r = box(p.id)
                          const dim = dimmed('pairs', p.id)
                          const lit = focus?.pairs.has(p.id) ?? false
                          const rate = rateText(p.deviceIds, true, ['↑', '↓'])
                          return (
                            <g
                              key={p.id}
                              data-rack-tile={p.id}
                              {...(dim ? { 'data-dimmed': 'true' } : {})}
                              {...(lit ? { 'data-highlighted': 'true' } : {})}
                              opacity={dim ? DIM : 1}
                              onPointerEnter={() => setHover({ kind: 'pair', id: p.id })}
                              onPointerLeave={() => setHover(null)}
                            >
                              <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={6} fill={theme.hud.background} stroke={lit ? theme.hud.accent : p.isL3 ? theme.hud.accent : theme.hud.border} strokeWidth={lit ? 1.8 : 1} vectorEffect="non-scaling-stroke" />
                              <Text x={r.x + 8} y={r.y + 10} text={label(p.rackLabel || 'Unracked')} size={ALT_FONT.main} width={r.w - 16} weight={700} fill={theme.text.muted} />
                              {p.deviceIds.map((id, i) => {
                                const y = r.y + 18 + i * ROW_H
                                return (
                                  <g key={id} data-leaf-row={id}>
                                    {pill(id, { x: r.x + 8, y, w: r.w - 52, h: ROW_H - 2 }, theme.tier.leaf)}
                                    {DOTS.map(([dot, layer, toneKey], j) => {
                                      const off = !layers.has(layer)
                                      const tone = p.deviceTones[id]?.[toneKey] ?? 'muted'
                                      return (
                                        <circle
                                          key={dot}
                                          data-proto-dot={dot}
                                          data-tone={tone}
                                          {...(off ? { 'data-layer-off': 'true' } : {})}
                                          cx={r.x + r.w - 36 + j * 11}
                                          cy={y + (ROW_H - 2) / 2}
                                          r={3.5}
                                          fill={tone === 'ok' ? LAYER_STYLE[layer].stroke : TONE[tone].stroke}
                                          opacity={off ? DIM : 1}
                                          pointerEvents="none"
                                        />
                                      )
                                    })}
                                  </g>
                                )
                              })}
                              {rate && <Text x={r.x + 8} y={r.y + r.h - 8} text={rate} width={r.w - 16} fill={theme.text.muted} />}
                            </g>
                          )
                        })}
                      </g>
                    )
                  })}
                  <g data-nonfabric-footer={footerOpen ? 'expanded' : 'collapsed'} opacity={0.85}>
                    <g aria-expanded={footerOpen} {...buttonProps('Non-fabric switches', () => setFooterOpen((o) => !o))}>
                      <rect x={footer.x} y={footer.y} width={footer.w} height={PILL_H} rx={4} fill="#f1f5f9" stroke={theme.hud.border} vectorEffect="non-scaling-stroke" />
                      <Text
                        x={footer.x + 8}
                        y={footer.y + PILL_H / 2}
                        text={`${footerOpen ? '▾' : '▸'} Non-Fabric / OOB & Storage (non-VTEP) · ${plural(breakdown.nonFabricRackCount, 'rack')} · ${plural(breakdown.nonFabricDevices.length, 'switch', 'switches')}`}
                        width={footer.w - 16}
                        fill={theme.text.muted}
                      />
                    </g>
                    {footerOpen && breakdown.nonFabricDevices.map((n: LogicalNode) => pill(n.id, box(`nf:${n.id}`), theme.tier.end))}
                  </g>
                </>
              )}
            </g>
          )
        })}
      </g>
    </FabricCanvasSvg>
  )
}
