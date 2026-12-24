/**
 * Split Clos + Overlay: WAN peers over border pods and the firewall edge rail,
 * dual-badge spines, the VXLAN overlay bus, VTEP leafs split L2+L3 / L2-only (or by hall)
 * and a collapsible non-fabric drawer. Geometry comes from counts only; live data is text and tone.
 */
import { useCallback, useMemo, useState } from 'react'
import { compactCount, type LogicalNode } from '@net3d/shared'
import { summarizeFabricOverlay, summarizeSpineFabric, type FabricSiteBreakdown } from '../lib/fabricPlane'
import type { Box } from '../lib/viewBox'
import { theme } from '../theme'
import {
  ALT_FONT,
  Badge,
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
  type PairSection,
  type SplitGroupBy,
} from './FabricCanvasSvg'
import { BorderPodPopover, TONE, fitFirst, podTitles } from './FabricOverlays'

export interface FabricSplitViewProps extends FabricAltViewProps {
  /** Test override for the By Role / By Hall toggle. */
  groupByOverride?: SplitGroupBy
}

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic geometry
// ─────────────────────────────────────────────────────────────────────────────

const GAP = 12
const BAND_LABEL_H = 16
const PEER_W = 130
const PEER_H = 24
const POD_W = 210
const POD_H = 88
const RAIL_W = 300
const RAIL_FW_COLS = 4
const RAIL_HEAD = 38
const SPINE_W = 200
const SPINE_H = 58
const BUS_H = 24
const PAIR_W = 150
const PAIR_H = 68
const SECTION_HEAD = 22
const ROW_COLS = 8
/** Pair columns tried by the fit: the one that best fills the reference frame wins. */
const PAIR_COLS_MIN = 4
const PAIR_COLS_MAX = 10
const PILL_H = 20
const NF_W = 130

const OVERLAY_STROKE = '#06b6d4'
const UNDERLAY_STROKE = '#f59e0b'

const rowWidth = (n: number, w: number) => (n > 0 ? Math.min(n, ROW_COLS) * (w + GAP) - GAP : 0)

export interface SplitLayout {
  bounds: Box
  /** The bounds with the drawer shut: the canvas fits these, so opening the drawer never shrinks the cards. */
  fit: Box
  /** Keys: `peer:<id>`, pod id, `rail`, `fw:<id>`, `spine:<id>`, `bus`, `groupby`, `section:<key>`, pair id, `drawer`, `nf:<id>`. */
  boxes: Map<string, Box>
  sections: PairSection[]
  busY: number
}

/** Card boxes from the breakdown's counts and order, the toggle and the drawer state only. */
export function splitLayout(b: FabricSiteBreakdown, groupBy: SplitGroupBy, drawerOpen: boolean): SplitLayout {
  // Columns chosen with the drawer shut, so opening it never reflows the pairs
  const cols = bestCols(PAIR_COLS_MIN, PAIR_COLS_MAX, (c) => layoutAt(b, groupBy, false, c).bounds)
  return layoutAt(b, groupBy, drawerOpen, cols)
}

function layoutAt(b: FabricSiteBreakdown, groupBy: SplitGroupBy, drawerOpen: boolean, pairCols: number): SplitLayout {
  const boxes = new Map<string, Box>()
  const sections = sectionsOf(b, groupBy)
  const railH = Math.max(POD_H, RAIL_HEAD + Math.ceil(b.firewalls.length / RAIL_FW_COLS) * (PILL_H + 4))
  const width = Math.max(
    600,
    rowWidth(b.wanPeers.length, PEER_W),
    b.borderPods.length * (POD_W + GAP) + RAIL_W,
    rowWidth(b.spines.length, SPINE_W),
    sections.length ? Math.min(pairCols, Math.max(...sections.map((s) => s.pairs.length))) * (PAIR_W + GAP) - GAP : 0,
    rowWidth(b.nonFabricDevices.length, NF_W),
  )
  /** Wrapped, centred grid; returns the y under it. */
  const grid = (keys: string[], w: number, h: number, cols: number, y: number) => {
    keys.forEach((key, i) => {
      const inRow = Math.min(cols, keys.length - Math.floor(i / cols) * cols)
      const x0 = (width - (inRow * (w + GAP) - GAP)) / 2
      boxes.set(key, { x: x0 + (i % cols) * (w + GAP), y: y + Math.floor(i / cols) * (h + GAP), w, h })
    })
    return keys.length ? y + Math.ceil(keys.length / cols) * (h + GAP) : y
  }

  let y = BAND_LABEL_H
  y = grid(b.wanPeers.map((n) => `peer:${n.id}`), PEER_W, PEER_H, ROW_COLS, y) + BAND_LABEL_H

  // Border pods then the rail, one centred row
  const podsW = b.borderPods.length * (POD_W + GAP) + RAIL_W
  let x = (width - podsW) / 2
  for (const pod of b.borderPods) {
    boxes.set(pod.id, { x, y, w: POD_W, h: POD_H })
    x += POD_W + GAP
  }
  boxes.set('rail', { x, y, w: RAIL_W, h: railH })
  b.firewalls.forEach((n, i) => {
    const fw = (RAIL_W - 16 - (RAIL_FW_COLS - 1) * 4) / RAIL_FW_COLS
    boxes.set(`fw:${n.id}`, { x: x + 8 + (i % RAIL_FW_COLS) * (fw + 4), y: y + RAIL_HEAD + Math.floor(i / RAIL_FW_COLS) * (PILL_H + 4), w: fw, h: PILL_H })
  })
  y += railH + GAP + BAND_LABEL_H

  y = grid(b.spines.map((n) => `spine:${n.id}`), SPINE_W, SPINE_H, ROW_COLS, y)
  const busY = y
  boxes.set('bus', { x: 0, y, w: width, h: BUS_H })
  y += BUS_H + GAP

  boxes.set('groupby', { x: width - 150, y, w: 150, h: PILL_H })
  y += PILL_H + 6
  for (const s of sections) {
    const top = y
    y = grid(s.pairs.map((p) => p.id), PAIR_W, PAIR_H, pairCols, y + SECTION_HEAD)
    boxes.set(`section:${s.key}`, { x: 0, y: top, w: width, h: y - top - GAP })
  }

  const drawerTop = y
  y += PILL_H + 6
  const fit = { x: -GAP, y: -GAP, w: width + 2 * GAP, h: y + 2 * GAP }
  if (drawerOpen) y = grid(b.nonFabricDevices.map((n) => `nf:${n.id}`), NF_W, PILL_H, ROW_COLS, y)
  boxes.set('drawer', { x: 0, y: drawerTop, w: width, h: y - drawerTop })

  return { bounds: { ...fit, h: y + 2 * GAP }, fit, boxes, sections, busY }
}

// ─────────────────────────────────────────────────────────────────────────────
// View
// ─────────────────────────────────────────────────────────────────────────────

export function FabricSplitView({ groupByOverride, insets, ...props }: FabricSplitViewProps) {
  const { fabricIndex } = props
  const { breakdown, spineIds, matchedDevices, rateText, podRate, peerRate, selectVrf, tooltip, pill } = useFabricAltView(props)
  const [groupByState, setGroupBy] = useState<SplitGroupBy>('role')
  const groupBy = groupByOverride ?? groupByState
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [openPodId, setOpenPodId] = useState<string | null>(null)
  const [hover, setHover] = useState<FabricHover>(null)

  const geo = useMemo(() => splitLayout(breakdown, groupBy, drawerOpen), [breakdown, groupBy, drawerOpen])
  const spineSummaries = useMemo(() => summarizeSpineFabric([...spineIds], fabricIndex), [spineIds, fabricIndex])
  const overlay = useMemo(() => summarizeFabricOverlay(fabricIndex), [fabricIndex])

  // Trace participants: a hovered pod/pair and its shards, else the active fabric highlight
  const trace = useMemo(() => fabricFocus(breakdown, hover, matchedDevices), [hover, matchedDevices, breakdown])

  const closePod = useCallback(() => setOpenPodId(null), [])

  const placeholder = fabricViewPlaceholder(props)
  if (placeholder) return placeholder

  const box = (key: string) => geo.boxes.get(key)!
  const dimmed = (kind: 'pods' | 'pairs', id: string) => trace !== null && !trace[kind].has(id)

  const bandLabel = (text: string, y: number) => (
    <Text x={0} y={y - BAND_LABEL_H / 2} text={text} size={10} width={300} weight={700} fill={theme.text.muted} />
  )

  const pods = breakdown.borderPods
  const rail = box('rail')
  const bus = box('bus')
  const traceRows = trace
    ? [...pods.filter((p) => trace.pods.has(p.id)).map((p) => ({ r: box(p.id), up: false })),
       ...geo.sections.flatMap((s) => s.pairs).filter((p) => trace.pairs.has(p.id)).map((p) => ({ r: box(p.id), up: true }))]
    : []
  const openPod = openPodId ? pods.find((p) => p.id === openPodId) ?? null : null
  const drawer = box('drawer')
  const busText = `VXLAN OVERLAY FABRIC${overlay ? ` · ${overlay.vtepsUp}/${overlay.vtepsTotal} VTEPs up · ${compactCount(overlay.l2VniCount)} L2 / ${compactCount(overlay.l3VniCount)} L3 VNIs${overlay.vniDownCount > 0 ? ` · ${overlay.vniDownCount} VNI down` : ''}` : ''}`

  return (
    <FabricCanvasSvg
      content={geo.bounds}
      fit={geo.fit}
      reveal={drawerOpen ? drawer : undefined}
      insets={insets}
      tooltip={tooltip}
      onBackgroundClick={closePod}
      overlay={openPod && <BorderPodPopover key={openPod.id} pod={openPod} onSelectVrf={selectVrf} onClose={closePod} insets={insets} />}
    >
      <g data-fabric-view="split">
        {/* Underlay trace under the cards: each participant to every spine */}
        {trace && traceRows.length > 0 && (
          <g data-trace-underlay="" pointerEvents="none">
            {traceRows.flatMap(({ r, up }, i) =>
              breakdown.spines.map((s) => {
                const sb = box(`spine:${s.id}`)
                return (
                  <path
                    key={`${i}-${s.id}`}
                    d={`M${r.x + r.w / 2} ${up ? r.y : r.y + r.h} L${sb.x + sb.w / 2} ${up ? sb.y + sb.h : sb.y}`}
                    stroke={UNDERLAY_STROKE}
                    strokeWidth={1.2}
                    strokeOpacity={0.7}
                    fill="none"
                    vectorEffect="non-scaling-stroke"
                  />
                )
              }),
            )}
          </g>
        )}

        {/* Overlay trace, under the bus label, headings and cards: each participant's VXLAN tunnel onto the bus */}
        {trace && traceRows.length > 0 && (
          <g data-trace-overlay="" pointerEvents="none">
            {traceRows.map(({ r, up }, i) => (
              <path key={i} d={`M${r.x + r.w / 2} ${up ? r.y : r.y + r.h} V${bus.y + bus.h / 2}`} stroke={OVERLAY_STROKE} strokeWidth={1.8} strokeDasharray="5 3" fill="none" vectorEffect="non-scaling-stroke" />
            ))}
            <path
              d={`M${Math.min(...traceRows.map(({ r }) => r.x + r.w / 2))} ${bus.y + bus.h / 2} H${Math.max(...traceRows.map(({ r }) => r.x + r.w / 2))}`}
              stroke={OVERLAY_STROKE}
              strokeWidth={1.8}
              strokeDasharray="5 3"
              fill="none"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        )}

        {bandLabel('NORTHBOUND WAN PEERS', BAND_LABEL_H)}
        {breakdown.wanPeers.map((n) => (
          <g key={n.id} data-wan-peer={n.id}>{peerRate(n.id, box(`peer:${n.id}`))}{pill(n.id, box(`peer:${n.id}`), theme.tier.remote)}</g>
        ))}

        {pods.length > 0 && bandLabel('BORDER PODS', box(pods[0]!.id).y)}
        {pods.map((pod) => {
          const r = box(pod.id)
          const tone = pod.faultTone ? TONE[pod.faultTone] : null
          const titleW = tone ? r.w - 80 : r.w - 20
          const title = fitFirst(podTitles(pod.vrfCount, podRate(pod.id)), titleW, ALT_FONT.main)
          const pw = (r.w - 16 - (pod.glyphIds.length - 1) * 4) / Math.max(1, pod.glyphIds.length)
          return (
            <g
              key={pod.id}
              data-split-pod={pod.id}
              opacity={dimmed('pods', pod.id) ? DIM : 1}
              onPointerEnter={() => setHover({ kind: 'pod', id: pod.id })}
              onPointerLeave={() => setHover(null)}
            >
              <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={6} fill={theme.hud.background} stroke={pod.id === openPodId ? theme.hud.accent : theme.hud.border} strokeWidth={pod.id === openPodId ? 1.5 : 1} vectorEffect="non-scaling-stroke" />
              <g data-pod-header={pod.id} aria-expanded={pod.id === openPodId} {...buttonProps(`Border pod ${label(pod.label)}: ${pod.vrfCount} VRFs`, () => setOpenPodId((p) => (p === pod.id ? null : pod.id)))}>
                <rect x={r.x + 4} y={r.y + 4} width={r.w - 8} height={18} rx={3} fill={theme.hud.accent} fillOpacity={0.1} />
                <Text x={r.x + 10} y={r.y + 13} text={title} size={ALT_FONT.main} width={titleW} weight={700} fill={theme.hud.accentText} />
                {tone && <Text x={r.x + r.w - 10} y={r.y + 13} text={pod.faultLabel!} width={64} weight={700} fill={tone.text} anchor="end" />}
              </g>
              {pod.glyphIds.map((id, i) => pill(id, { x: r.x + 8 + i * (pw + 4), y: r.y + 26, w: pw, h: PILL_H }, theme.hud.accent))}
              <Text x={r.x + 8} y={r.y + 56} text={`BGP ${pod.bgpEstablished}/${pod.bgpTotal} · EVPN ${pod.evpnEstablished}/${pod.evpnTotal} · ${compactCount(pod.l3VniCount)} L3 VNI`} width={r.w - 16} fill={theme.text.secondary} />
              <HeatStrip buckets={pod.vrfHeatBuckets} x={r.x + 8} y={r.y + 64} w={r.w - 16} h={6} />
              {(() => {
                const rate = rateText(pod.glyphIds, true, ['spine ↑', '↓'])
                return rate && <Text x={r.x + r.w - 8} y={r.y + 79} text={rate} width={r.w / 2} fill={theme.text.secondary} anchor="end" />
              })()}
            </g>
          )
        })}

        <g data-fw-egress-rail="">
          <rect x={rail.x} y={rail.y} width={rail.w} height={rail.h} rx={6} fill={theme.alert.errorBg} stroke={theme.alert.errorBorder} strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <Text x={rail.x + 8} y={rail.y + 12} text="BORDER BGP & FIREWALL EDGE" size={ALT_FONT.main} width={rail.w - 16} weight={700} fill={theme.alert.errorDark} />
          <Text
            x={rail.x + 8}
            y={rail.y + 28}
            text={`Border BGP ${breakdown.borderBgpEstablished}/${breakdown.borderBgpTotal}${breakdown.borderBgpDown > 0 ? ` · ${breakdown.borderBgpDown} DN` : ''} · ${plural(breakdown.firewalls.length, 'firewall')}`}
            width={rail.w - 16}
            fill={breakdown.borderBgpDown > 0 ? TONE.warn.text : theme.text.primary}
          />
          {breakdown.firewalls.map((n) => pill(n.id, box(`fw:${n.id}`), theme.alert.error))}
        </g>

        {breakdown.spines.map((n) => {
          const r = box(`spine:${n.id}`)
          const s = spineSummaries.get(n.id)
          const rate = rateText([n.id], false, ['↓', '↑'])
          return (
            <g key={n.id} data-split-spine={n.id}>
              <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={6} fill={theme.hud.background} stroke={theme.tier.spine} strokeWidth={1} vectorEffect="non-scaling-stroke" />
              {pill(n.id, { x: r.x + 6, y: r.y + 4, w: r.w - 12, h: PILL_H }, theme.tier.spine)}
              {s && <Badge x={r.x + 6} y={r.y + 28} text={`OSPF ${s.ospfUp}/${s.ospfTotal}`} tone={sessionTone(s.ospfUp, s.ospfTotal, s.stale)} attr="data-spine-ospf" id={n.id} />}
              {s && <Badge x={r.x + r.w / 2} y={r.y + 28} text={`EVPN RR ${s.evpnEstablished}/${s.evpnTotal}`} tone={sessionTone(s.evpnEstablished, s.evpnTotal, s.stale)} attr="data-spine-rr" id={n.id} />}
              {rate && <Text x={r.x + r.w / 2} y={r.y + 50} text={rate} width={r.w - 12} fill={theme.text.secondary} anchor="middle" />}
            </g>
          )
        })}

        <g data-vxlan-bus="" pointerEvents="none">
          {/* Painted under the translucent bus: the trace stays visible along the bus but not through the label */}
          <LabelBacking x={bus.x + bus.w / 2} y={bus.y + bus.h / 2} text={busText} size={ALT_FONT.main} width={bus.w - 24} anchor="middle" />
          <rect x={bus.x} y={bus.y} width={bus.w} height={bus.h} rx={bus.h / 2} fill={OVERLAY_STROKE} fillOpacity={0.12} stroke={OVERLAY_STROKE} strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <Text
            x={bus.x + bus.w / 2}
            y={bus.y + bus.h / 2}
            text={busText}
            size={ALT_FONT.main}
            width={bus.w - 24}
            weight={700}
            fill={overlay && overlay.vniDownCount > 0 ? TONE.crit.text : theme.hud.accentText}
            anchor="middle"
          />
        </g>

        {(() => {
          const r = box('groupby')
          return (
            <g data-groupby-toggle="">
              <rect data-label-bg="" x={r.x} y={r.y} width={r.w} height={r.h} rx={4} fill="#ffffff" pointerEvents="none" />
              {(['role', 'hall'] as const).map((g, i) => (
                <g key={g} data-groupby={g} aria-pressed={groupBy === g} {...buttonProps(g === 'role' ? 'Group VTEPs by role' : 'Group VTEPs by hall', () => setGroupBy(g))}>
                  <rect x={r.x + (i * r.w) / 2} y={r.y} width={r.w / 2} height={r.h} rx={4} fill={groupBy === g ? theme.hud.accent : theme.hud.background} fillOpacity={groupBy === g ? 0.18 : 1} stroke={theme.hud.border} vectorEffect="non-scaling-stroke" />
                  <Text x={r.x + (i * r.w) / 2 + r.w / 4} y={r.y + r.h / 2} text={g === 'role' ? 'By Role' : 'By Hall'} size={10} width={r.w / 2 - 6} weight={groupBy === g ? 700 : 400} anchor="middle" />
                </g>
              ))}
            </g>
          )
        })()}

        {geo.sections.map((s) => {
          const r = box(`section:${s.key}`)
          return (
            <g key={s.key} data-vtep-section={s.key}>
              <g {...(s.hall !== null ? { 'data-hall-header': s.hall } : {})}>
                <LabelBacking x={r.x} y={r.y + SECTION_HEAD / 2} text={`${s.title} · ${plural(s.pairs.length, 'pair')}`} size={ALT_FONT.main} width={r.w - 170} />
                <Text x={r.x} y={r.y + SECTION_HEAD / 2} text={`${s.title} · ${plural(s.pairs.length, 'pair')}`} size={ALT_FONT.main} width={r.w - 170} weight={700} fill={theme.text.secondary} />
              </g>
              {s.pairs.map((p) => {
                const pr = box(p.id)
                const pw = (pr.w - 16 - (p.deviceIds.length - 1) * 4) / p.deviceIds.length
                const rate = rateText(p.deviceIds, true, ['↑', '↓'])
                const dim = dimmed('pairs', p.id)
                return (
                  <g
                    key={p.id}
                    data-vtep-pair={p.id}
                    {...(dim ? { 'data-dimmed': 'true' } : {})}
                    opacity={dim ? DIM : 1}
                    onPointerEnter={() => setHover({ kind: 'pair', id: p.id })}
                    onPointerLeave={() => setHover(null)}
                  >
                    <rect x={pr.x} y={pr.y} width={pr.w} height={pr.h} rx={6} fill={theme.hud.background} stroke={p.isL3 ? theme.hud.accent : theme.hud.border} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                    <Text x={pr.x + 8} y={pr.y + 10} text={label(p.rackLabel || 'Unracked')} size={ALT_FONT.main} width={pr.w - 16} weight={700} fill={theme.text.muted} />
                    {p.deviceIds.map((id, i) => pill(id, { x: pr.x + 8 + i * (pw + 4), y: pr.y + 19, w: pw, h: PILL_H }, theme.tier.leaf))}
                    <Text x={pr.x + 8} y={pr.y + 49} text={`${compactCount(p.l2VniMax)} L2${p.isL3 ? ` / ${compactCount(p.l3VniMax)} L3` : ''} · ${compactCount(p.remoteVtepMax)} VTEPs`} width={pr.w - 16} fill={theme.text.secondary} />
                    {(['ospfTone', 'bgpTone', 'vxlanTone', 'mlagTone'] as const).map((k, i) => (
                      <circle key={k} data-pair-tone={k} cx={pr.x + pr.w - 35 + i * 9} cy={pr.y + 60} r={3} fill={TONE[p[k]].stroke} pointerEvents="none" />
                    ))}
                    {rate && <Text x={pr.x + 8} y={pr.y + 60} text={rate} width={pr.w - 52} fill={theme.text.muted} />}
                  </g>
                )
              })}
            </g>
          )
        })}

        <g data-nonfabric-drawer={drawerOpen ? 'expanded' : 'collapsed'}>
          <g aria-expanded={drawerOpen} {...buttonProps('Non-fabric switches', () => setDrawerOpen((o) => !o))}>
            <rect x={drawer.x} y={drawer.y} width={drawer.w} height={PILL_H} rx={4} fill="#f1f5f9" stroke={theme.hud.border} vectorEffect="non-scaling-stroke" />
            <Text
              x={drawer.x + 8}
              y={drawer.y + PILL_H / 2}
              text={`${drawerOpen ? '▾' : '▸'} Non-Fabric / OOB & Storage · ${plural(breakdown.nonFabricRackCount, 'rack')} · ${plural(breakdown.nonFabricDevices.length, 'switch', 'switches')}`}
              size={10}
              width={drawer.w - 16}
              fill={theme.text.muted}
            />
          </g>
          {drawerOpen && breakdown.nonFabricDevices.map((n: LogicalNode) => pill(n.id, box(`nf:${n.id}`), theme.tier.end))}
        </g>
      </g>
    </FabricCanvasSvg>
  )
}
