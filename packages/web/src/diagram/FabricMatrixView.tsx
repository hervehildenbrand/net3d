/**
 * VRF / Border-Pod Matrix: a KPI strip (WAN core, EVPN RRs, VXLAN, border BGP),
 * one card per border-pod shard (BGP pill, 10-bucket VRF heat strip, top VRF chips) and the
 * MLAG VTEP pair matrix with [O][B][V][M] health bars. Selecting a shard fans out to its pairs
 * and dims the rest; an active fabric highlight takes over. Geometry comes from counts only.
 */
import { useCallback, useMemo, useState } from 'react'
import { compactCount, type LogicalNode } from '@net3d/shared'
import { perRow } from '../lib/boardGrid'
import { summarizeFabricOverlay, summarizeSpineFabric, type FabricSiteBreakdown, type ProtoTone } from '../lib/fabricPlane'
import type { Box } from '../lib/viewBox'
import { theme } from '../theme'
import {
  ALT_FONT,
  Badge,
  DIM,
  FabricCanvasSvg,
  badgeWidth,
  bestCols,
  HeatStrip,
  LabelBacking,
  Text,
  buttonProps,
  fabricFocus,
  fabricViewPlaceholder,
  label,
  plural,
  sessionTone,
  useFabricAltView,
  type FabricAltViewProps,
} from './FabricCanvasSvg'
import { BorderPodPopover, TONE } from './FabricOverlays'

export interface FabricMatrixViewProps extends FabricAltViewProps {
  /** Test/controlled override for the selected shard (null = all). */
  selectedShardOverride?: string | null
  /** Test override for the non-fabric drawer. */
  nonFabricOpenOverride?: boolean
}

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic geometry
// ─────────────────────────────────────────────────────────────────────────────

const GAP = 12
const BAND_LABEL_H = 16
const KPI_HEAD_H = 42
const KPI_PILL_W = 72
const PILL_H = 20
const SHARD_W = 240
const SHARD_H = 104
const SHARD_COLS = 6
const FAN_H = 40
const PAIR_W = 150
const PAIR_H = 66
/** Pair columns tried by the fit: the one that best fills the reference frame wins. */
const PAIR_COLS_MIN = 4
const PAIR_COLS_MAX = 12
const NF_W = 130

const L3_BADGE_W = badgeWidth('L2+L3')

const KPIS = ['wan', 'rr', 'vxlan', 'border'] as const
type Kpi = (typeof KPIS)[number]
const kpiMembers = (b: FabricSiteBreakdown): Record<Kpi, LogicalNode[]> => ({ wan: b.wanPeers, rr: b.spines, vxlan: [], border: b.firewalls })

export interface MatrixLayout {
  bounds: Box
  /** The bounds with the drawer shut: the canvas fits these, so opening the drawer never shrinks the matrix. */
  fit: Box
  /** Keys: `kpi:<kpi>`, `kpi:<kpi>:<node id>`, pod id, pair id, `note` (the non-fabric drawer toggle), `nf:<node id>`. */
  boxes: Map<string, Box>
  shardTop: number
  pairTop: number
}

/** Card boxes from the breakdown's counts and order and the drawer state only (never live counters). */
export function matrixLayout(b: FabricSiteBreakdown, nonFabricOpen = false): MatrixLayout {
  const n = b.l3VtepPairs.length + b.l2VtepPairs.length
  // Balanced rows (perRow) at the column cap that best fills the reference frame, drawer shut
  const cols = bestCols(PAIR_COLS_MIN, PAIR_COLS_MAX, (c) => layoutAt(b, perRow(n, c), false).bounds)
  return layoutAt(b, perRow(n, cols), nonFabricOpen)
}

function layoutAt(b: FabricSiteBreakdown, pairCols: number, nonFabricOpen: boolean): MatrixLayout {
  const boxes = new Map<string, Box>()
  const pairs = [...b.l3VtepPairs, ...b.l2VtepPairs]
  const shardCols = perRow(b.borderPods.length, SHARD_COLS)
  const width = Math.max(720, pairCols * (PAIR_W + GAP) - GAP, shardCols * (SHARD_W + GAP) - GAP)

  // KPI strip: four equal cells, member pills wrapped inside
  const kpiW = (width - 3 * GAP) / 4
  const pillsPerRow = Math.max(1, Math.floor((kpiW - 16 + 4) / (KPI_PILL_W + 4)))
  const members = kpiMembers(b)
  const kpiH = KPI_HEAD_H + Math.max(0, ...KPIS.map((k) => Math.ceil(members[k].length / pillsPerRow))) * (PILL_H + 4)
  KPIS.forEach((k, i) => {
    const x = i * (kpiW + GAP)
    boxes.set(`kpi:${k}`, { x, y: 0, w: kpiW, h: kpiH })
    members[k].forEach((n, j) => {
      const pw = (kpiW - 16 - (pillsPerRow - 1) * 4) / pillsPerRow
      boxes.set(`kpi:${k}:${n.id}`, { x: x + 8 + (j % pillsPerRow) * (pw + 4), y: KPI_HEAD_H + Math.floor(j / pillsPerRow) * (PILL_H + 4), w: pw, h: PILL_H })
    })
  })

  /** Balanced, centred grid (perRow); returns the y under it. */
  const grid = (keys: string[], w: number, h: number, cols: number, y: number) => {
    keys.forEach((key, i) => {
      const row = Math.floor(i / cols)
      const inRow = Math.min(cols, keys.length - row * cols)
      const x0 = (width - (inRow * (w + GAP) - GAP)) / 2
      boxes.set(key, { x: x0 + (i % cols) * (w + GAP), y: y + row * (h + GAP), w, h })
    })
    return keys.length ? y + Math.ceil(keys.length / cols) * (h + GAP) : y
  }

  const shardTop = kpiH + GAP + BAND_LABEL_H
  let y = grid(b.borderPods.map((p) => p.id), SHARD_W, SHARD_H, shardCols, shardTop)
  const pairTop = y + FAN_H + BAND_LABEL_H
  y = grid(pairs.map((p) => p.id), PAIR_W, PAIR_H, pairCols, pairTop)
  boxes.set('note', { x: 0, y, w: width, h: PILL_H })
  y += PILL_H
  const fit = { x: -GAP, y: -GAP, w: width + 2 * GAP, h: y + 2 * GAP }
  // As many columns as the cards' width holds, so the drawer never widens the content
  const nfCols = Math.max(1, Math.floor((width + GAP) / (NF_W + GAP)))
  if (nonFabricOpen) y = grid(b.nonFabricDevices.map((d) => `nf:${d.id}`), NF_W, PILL_H, perRow(b.nonFabricDevices.length, nfCols), y + 6) - GAP

  return { bounds: { ...fit, h: y + 2 * GAP }, fit, boxes, shardTop, pairTop }
}

// ─────────────────────────────────────────────────────────────────────────────
// View
// ─────────────────────────────────────────────────────────────────────────────

const FAN_STROKE = '#06b6d4'
const PROTO_SEGS = [
  ['O', 'OSPF', 'ospfTone'],
  ['B', 'BGP EVPN', 'bgpTone'],
  ['V', 'VXLAN', 'vxlanTone'],
  ['M', 'MLAG', 'mlagTone'],
] as const

export function FabricMatrixView({ selectedShardOverride, nonFabricOpenOverride, insets, ...props }: FabricMatrixViewProps) {
  const { fabricIndex } = props
  const { graph, breakdown, spineIds, matchedDevices, rateText, podRate, selectNode, selectVrf, hoverTooltip, tooltip, pill } = useFabricAltView(props)
  const [selectedShardState, setSelectedShard] = useState<string | null>(null)
  const selectedShard = selectedShardOverride !== undefined ? selectedShardOverride : selectedShardState
  const [openPodId, setOpenPodId] = useState<string | null>(null)
  const [nonFabricOpenState, setNonFabricOpen] = useState(false)
  const nonFabricOpen = nonFabricOpenOverride ?? nonFabricOpenState

  const geo = useMemo(() => matrixLayout(breakdown, nonFabricOpen), [breakdown, nonFabricOpen])
  const pairs = useMemo(() => [...breakdown.l3VtepPairs, ...breakdown.l2VtepPairs], [breakdown])
  const spineSummaries = useMemo(() => [...summarizeSpineFabric([...spineIds], fabricIndex).values()], [spineIds, fabricIndex])
  const overlay = useMemo(() => summarizeFabricOverlay(fabricIndex), [fabricIndex])
  const wanIsis = useMemo(() => {
    const peers = new Set(breakdown.wanPeers.map((n) => n.id))
    const states = graph.edges.filter((e) => peers.has(e.a) || peers.has(e.b)).flatMap((e) => e.layers.isis ?? [])
    return { up: states.reduce((s, l) => s + l.up, 0), total: states.reduce((s, l) => s + l.total, 0) }
  }, [graph, breakdown])

  // Focus: the active fabric highlight wins over the shard filter
  const focus = useMemo(() => {
    const highlighted = fabricFocus(breakdown, null, matchedDevices)
    if (highlighted) return highlighted
    if (!selectedShard || !breakdown.borderPods.some((p) => p.id === selectedShard)) return null
    return { pods: new Set([selectedShard]), pairs: new Set(pairs.filter((p) => p.shardIds.includes(selectedShard)).map((p) => p.id)) }
  }, [matchedDevices, selectedShard, breakdown, pairs])

  const closePod = useCallback(() => setOpenPodId(null), [])

  const placeholder = fabricViewPlaceholder(props)
  if (placeholder) return placeholder

  const box = (key: string) => geo.boxes.get(key)!
  const dimmed = (kind: 'pods' | 'pairs', id: string) => focus !== null && !focus[kind].has(id)
  const pods = breakdown.borderPods
  const openPod = openPodId ? pods.find((p) => p.id === openPodId) ?? null : null
  const fans = focus
    ? pods.filter((p) => focus.pods.has(p.id)).flatMap((pod) =>
        pairs.filter((q) => focus.pairs.has(q.id) && q.shardIds.includes(pod.id)).map((q) => ({ pod, pair: q })),
      )
    : []

  const rrEst = spineSummaries.reduce((s, x) => s + x.evpnEstablished, 0)
  const rrTot = spineSummaries.reduce((s, x) => s + x.evpnTotal, 0)
  const kpi: Record<Kpi, { title: string; value: string; tone: ProtoTone; down: string | null }> = {
    wan: {
      title: 'WAN Core (IS-IS/SR)',
      value: `${plural(breakdown.wanPeers.length, 'peer')} · IS-IS ${wanIsis.total ? `${wanIsis.up}/${wanIsis.total}` : 'n/a'}`,
      tone: sessionTone(wanIsis.up, wanIsis.total, false),
      down: wanIsis.total > wanIsis.up ? `${wanIsis.total - wanIsis.up} DN` : null,
    },
    rr: {
      title: 'EVPN Route Reflectors',
      value: `${plural(spineSummaries.length, 'RR')} · EVPN ${rrEst}/${rrTot}`,
      tone: sessionTone(rrEst, rrTot, spineSummaries.some((x) => x.stale)),
      down: rrTot > rrEst ? `${rrTot - rrEst} DN` : null,
    },
    vxlan: {
      title: 'VXLAN Fabric',
      value: overlay
        ? `${overlay.vtepsUp}/${overlay.vtepsTotal} VTEPs · ${compactCount(overlay.l2VniCount)} L2 / ${compactCount(overlay.l3VniCount)} L3 VNIs`
        : 'No overlay data',
      tone: overlay ? (overlay.vniDownCount > 0 ? 'crit' : sessionTone(overlay.vtepsUp, overlay.vtepsTotal, overlay.anyStale)) : 'muted',
      down: overlay && overlay.vniDownCount > 0 ? `${overlay.vniDownCount} VNI DN` : null,
    },
    border: {
      title: 'Border BGP',
      value: `${breakdown.borderBgpEstablished}/${breakdown.borderBgpTotal}`,
      tone: breakdown.borderBgpDown > 0 ? 'warn' : sessionTone(breakdown.borderBgpEstablished, breakdown.borderBgpTotal, false),
      down: breakdown.borderBgpDown > 0 ? `${breakdown.borderBgpDown} DN` : null,
    },
  }
  const members = kpiMembers(breakdown)
  const bandLabel = (text: string, y: number) => (
    <>
      <LabelBacking x={0} y={y - BAND_LABEL_H / 2} text={text} width={300} />
      <Text x={0} y={y - BAND_LABEL_H / 2} text={text} width={300} weight={700} fill={theme.text.muted} />
    </>
  )
  const note = box('note')

  return (
    <FabricCanvasSvg
      content={geo.bounds}
      fit={geo.fit}
      reveal={nonFabricOpen ? { ...box('note'), h: geo.bounds.y + geo.bounds.h - box('note').y } : undefined}
      insets={insets}
      tooltip={tooltip}
      onBackgroundClick={closePod}
      overlay={openPod && <BorderPodPopover key={openPod.id} pod={openPod} onSelectVrf={selectVrf} onClose={closePod} insets={insets} />}
    >
      <g data-fabric-view="matrix">
        {KPIS.map((k) => {
          const r = box(`kpi:${k}`)
          const { title, value, tone, down } = kpi[k]
          const t = TONE[tone]
          return (
            <g key={k} data-kpi={k} data-tone={tone}>
              <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={6} fill={theme.hud.background} stroke={t.stroke} strokeWidth={1} vectorEffect="non-scaling-stroke" />
              <Text x={r.x + 8} y={r.y + 11} text={title} width={r.w - 16} weight={700} fill={theme.text.muted} />
              <Text x={r.x + 8} y={r.y + 28} text={down ? `${value} · ${down}` : value} size={ALT_FONT.main} width={r.w - 16} weight={700} fill={down ? TONE.warn.text : theme.text.primary} />
              {members[k].map((n) => pill(n.id, box(`kpi:${k}:${n.id}`), k === 'border' ? theme.alert.error : k === 'rr' ? theme.tier.spine : theme.tier.remote))}
            </g>
          )
        })}

        {/* Fan lines under the cards: active shard down to its participating pairs */}
        {fans.length > 0 && (
          <g data-shard-fans="" pointerEvents="none">
            {fans.map(({ pod, pair }) => {
              const s = box(pod.id)
              const p = box(pair.id)
              const [sx, sy, px, py] = [s.x + s.w / 2, s.y + s.h, p.x + p.w / 2, p.y]
              return (
                <path
                  key={`${pod.id}>${pair.id}`}
                  data-shard-fan={pair.id}
                  d={`M${sx} ${sy} C${sx} ${(sy + py) / 2} ${px} ${(sy + py) / 2} ${px} ${py}`}
                  stroke={FAN_STROKE}
                  strokeWidth={1.6}
                  strokeDasharray="5 3"
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                />
              )
            })}
          </g>
        )}
        {/* Opaque backings: a fan passing under a dimmed (translucent) card stays hidden */}
        {fans.length > 0 && (
          <g data-card-backing="" pointerEvents="none">
            {[...pods, ...pairs].map((c) => {
              const r = box(c.id)
              return <rect key={c.id} x={r.x} y={r.y} width={r.w} height={r.h} rx={6} fill="#ffffff" />
            })}
          </g>
        )}

        {/* Band labels over the fans */}
        {pods.length > 0 && bandLabel('BORDER POD SHARDS · click a header to filter', geo.shardTop)}
        {pairs.length > 0 && bandLabel('MLAG VTEP PAIR MATRIX', geo.pairTop)}

        {pods.map((pod) => {
          const r = box(pod.id)
          const active = focus?.pods.has(pod.id) ?? false
          const selected = pod.id === selectedShard
          const pw = (r.w - 16 - (pod.glyphIds.length - 1) * 4) / Math.max(1, pod.glyphIds.length)
          const chipW = (r.w - 16 - 2 * 4) / 3
          // The Board's pod WAN rate; the spine-facing riser sum stays on the Split and Swimlane cards
          const rate = podRate(pod.id)
          const bgpText = `BGP ${pod.bgpEstablished}/${pod.bgpTotal}`
          const bgpW = badgeWidth(bgpText)
          return (
            <g key={pod.id} data-matrix-shard={pod.id} {...(active ? { 'data-shard-active': 'true' } : {})} opacity={dimmed('pods', pod.id) ? DIM : 1}>
              <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={6} fill={theme.hud.background} stroke={active || pod.id === openPodId ? theme.hud.accent : theme.hud.border} strokeWidth={active ? 1.5 : 1} vectorEffect="non-scaling-stroke" />
              <g
                data-shard-header={pod.id}
                aria-pressed={selected}
                {...buttonProps(`Filter VTEP pairs by border pod ${label(pod.label)}`, () => setSelectedShard((s) => (s === pod.id ? null : pod.id)))}
              >
                <rect x={r.x + 4} y={r.y + 4} width={r.w - 8} height={18} rx={3} fill={theme.hud.accent} fillOpacity={selected ? 0.22 : 0.1} />
                <Text x={r.x + 10} y={r.y + 13} text={`POD · ${label(pod.label)}`} size={ALT_FONT.main} width={r.w - 24 - bgpW} weight={700} fill={theme.hud.accentText} />
              </g>
              <Badge
                x={r.x + r.w - 6 - bgpW}
                y={r.y + 6}
                text={bgpText}
                tone={pod.bgpDown > 0 ? 'warn' : sessionTone(pod.bgpEstablished, pod.bgpTotal, false)}
                attr="data-shard-bgp"
                id={pod.id}
              />
              {pod.glyphIds.map((id, i) => pill(id, { x: r.x + 8 + i * (pw + 4), y: r.y + 26, w: pw, h: PILL_H }, theme.hud.accent))}
              <HeatStrip buckets={pod.vrfHeatBuckets} x={r.x + 8} y={r.y + 50} w={r.w - 16} h={8} />
              {pod.vrfs.slice(0, 3).map((v, i) => {
                const t = v.vniDown ? TONE.crit : v.bgpDown ? TONE.warn : null
                const x = r.x + 8 + i * (chipW + 4)
                return (
                  <g key={v.name} data-vrf-chip={v.name} {...buttonProps(`Highlight ${label(v.name)}`, () => selectVrf(v.name))}>
                    <rect x={x} y={r.y + 62} width={chipW} height={18} rx={9} fill={t?.fill ?? theme.hud.background} stroke={t?.stroke ?? theme.hud.border} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
                    <Text x={x + chipW / 2} y={r.y + 71} text={label(v.name)} width={chipW - 8} weight={600} fill={t?.text ?? theme.text.primary} anchor="middle" />
                  </g>
                )
              })}
              <g
                data-pod-vrfs={pod.id}
                aria-expanded={pod.id === openPodId}
                {...buttonProps(`Border pod ${label(pod.label)}: ${pod.vrfCount} VRFs`, () => setOpenPodId((p) => (p === pod.id ? null : pod.id)))}
              >
                {/* The label ignores the pointer: this rect takes the mouse click */}
                <rect x={r.x + 4} y={r.y + 84} width={r.w / 2 - 4} height={18} fill="transparent" />
                <Text x={r.x + 8} y={r.y + 93} text={`All ${compactCount(pod.vrfCount)} ${pod.vrfCount === 1 ? 'VRF' : 'VRFs'} ▾`} width={r.w / 2 - 8} weight={700} fill={theme.hud.accentText} />
              </g>
              {rate && <Text x={r.x + r.w - 8} y={r.y + 93} text={`WAN ${rate}`} width={r.w / 2 - 8} fill={theme.text.secondary} anchor="end" />}
            </g>
          )
        })}

        {pairs.map((p) => {
          const r = box(p.id)
          const dim = dimmed('pairs', p.id)
          const segW = (r.w - 16) / PROTO_SEGS.length
          const rate = rateText(p.deviceIds, true, ['↑', '↓'])
          return (
            <g
              key={p.id}
              data-vtep-pair={p.id}
              {...(dim ? { 'data-dimmed': 'true' } : {})}
              opacity={dim ? DIM : 1}
              {...buttonProps(label(p.label), () => selectNode(p.deviceIds[0]!))}
              {...hoverTooltip(p.deviceIds)}
            >
              <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={6} fill={theme.hud.background} stroke={p.isL3 ? theme.hud.accent : theme.hud.border} strokeWidth={1} vectorEffect="non-scaling-stroke" />
              <Text x={r.x + 8} y={r.y + 10} text={label(p.label)} size={ALT_FONT.main} width={r.w - 16 - (p.isL3 ? L3_BADGE_W + 4 : 0)} weight={700} />
              {p.isL3 && <Badge x={r.x + r.w - 6 - L3_BADGE_W} y={r.y + 3} text="L2+L3" tone="ok" attr="data-l3-badge" id={p.id} />}
              {PROTO_SEGS.map(([seg, name, key], i) => {
                const t = TONE[p[key]]
                return (
                  <g key={seg} data-proto-seg={seg} data-tone={p[key]}>
                    <title>{`${name}: ${p[key]}`}</title>
                    <rect x={r.x + 8 + i * segW} y={r.y + 21} width={segW - 2} height={14} rx={2} fill={t.fill} stroke={t.stroke} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
                    <Text x={r.x + 8 + i * segW + (segW - 2) / 2} y={r.y + 28} text={seg} width={segW - 4} weight={700} fill={t.text} anchor="middle" />
                  </g>
                )
              })}
              <Text
                x={r.x + 8}
                y={r.y + 45}
                text={`${compactCount(p.l2VniMax)} L2${p.isL3 ? ` / ${compactCount(p.l3VniMax)} L3` : ''} VNI · ${compactCount(p.remoteVtepMax)} VTEPs`}
                width={r.w - 16}
                fill={theme.text.secondary}
              />
              {rate && <Text x={r.x + 8} y={r.y + 58} text={rate} width={r.w - 16} fill={theme.text.muted} />}
            </g>
          )
        })}

        <g data-nonfabric-drawer={nonFabricOpen ? 'expanded' : 'collapsed'}>
          <g aria-expanded={nonFabricOpen} {...buttonProps('Non-fabric switches', () => setNonFabricOpen((o) => !o))}>
            <rect x={note.x} y={note.y} width={note.w} height={note.h} rx={4} fill="#f1f5f9" stroke={theme.hud.border} vectorEffect="non-scaling-stroke" />
            <Text
              x={note.x + 8}
              y={note.y + note.h / 2}
              text={`${nonFabricOpen ? '▾' : '▸'} Non-Fabric / OOB & Storage (not in matrix) · ${plural(breakdown.nonFabricRackCount, 'rack')} · ${plural(breakdown.nonFabricDevices.length, 'switch', 'switches')}`}
              size={10}
              width={note.w - 16}
              fill={theme.text.muted}
            />
          </g>
          {nonFabricOpen && breakdown.nonFabricDevices.map((d) => pill(d.id, box(`nf:${d.id}`), theme.tier.end))}
        </g>
      </g>
    </FabricCanvasSvg>
  )
}
