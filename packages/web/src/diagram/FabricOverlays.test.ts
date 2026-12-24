import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import { fabricFixture } from '../lib/siteDiagramFixture'
import { LAYERS_PANEL_CLEARANCE } from '../lib/logicalLayoutConstants'
import { layoutSiteDiagram, PILL_STRIP_H } from '../lib/siteDiagramLayout'
import type { LinkDirs } from '@net3d/shared'
import type { BorderPod, BorderPodVrf, SpineFabricSummary } from '../lib/fabricPlane'
import { BorderPodPopover, BorderPods, FABRIC_FONT, SpineFabricBadges, VxlanOverlayRibbon, clipText, fitFirst, fitText, podHeaderBoxes, podWanRates, textEm } from './FabricOverlays'

const { graph, racks } = fabricFixture()
const layout = layoutSiteDiagram(graph, racks, 'DC1')

/** A pod over the given border-leaf pills, geometry as groupBorderPods computes it. */
function pod(ids: string[], over: Partial<BorderPod> = {}): BorderPod {
  const gs = ids.map((id) => layout.glyphs.get(id)!)
  const x = Math.min(...gs.map((g) => g.x))
  const y = Math.min(...gs.map((g) => g.y))
  return {
    id: `pod:${ids.join('+')}`,
    glyphIds: ids,
    label: gs.map((g) => g.label).join(' / '),
    x,
    y,
    w: Math.max(...gs.map((g) => g.x + g.w)) - x,
    h: Math.max(...gs.map((g) => g.y + g.h)) - y + PILL_STRIP_H,
    vrfCount: 12,
    l2VniCount: 3,
    l3VniCount: 2,
    bgpEstablished: 6,
    bgpTotal: 8,
    bgpDown: 2,
    evpnEstablished: 4,
    evpnTotal: 4,
    ospfUp: 4,
    ospfTotal: 4,
    ospfDown: 0,
    vxlanDown: false,
    faultLabel: '2 BGP DN',
    faultTone: 'warn',
    vrfs: [],
    vrfHeatBuckets: [],
    hasFirewalls: false,
    ...over,
  }
}

const PAIR = ['DC1-bleaf-01', 'DC1-bleaf-02']

const attrs = (tag: string): Record<string, string> =>
  Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]))
const tagsWith = (html: string, attr: string) =>
  (html.match(new RegExp(`<\\w+ [^>]*${attr}="[^"]*"[^>]*>`, 'g')) ?? []).map(attrs)
/** Text content of the first element carrying `attr`="value". */
const textOf = (html: string, attr: string) =>
  html.match(new RegExp(`${attr}="[^"]*"[^>]*>(?:<[^>]*>)*([^<]+)<`))?.[1] ?? null

/** Every element in a rendered tree whose props satisfy `pred` (static walk, no DOM). */
function findElements(node: ReactNode, pred: (props: Record<string, unknown>) => boolean): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap((n) => findElements(n, pred))
  if (!isValidElement<Record<string, unknown>>(node)) return []
  const own = pred(node.props) ? [node] : []
  return [...own, ...findElements(node.props.children as ReactNode, pred)]
}

describe('BorderPods', () => {
  const render = (plane: 'underlay' | 'evpn' | 'bgp', pods: BorderPod[], activePodId: string | null = null) =>
    renderToStaticMarkup(createElement(BorderPods, { layout, pods, plane, activePodId, onSelectPod: vi.fn() }))

  test('test_fitText_semiboldUppercase_squeezesWhereLowercaseFits', () => {
    // 13 capitals and digits at 7.5 px render ~70 px wide: wider than a 64 px chip
    expect(fitText('VRFALPHA_PROD', 64, 7.5)).toEqual({ textLength: 64, lengthAdjust: 'spacingAndGlyphs' })
    expect(fitText('lf-01', 64, 7.5)).toEqual({})
    expect(fitText('sp-1 · sp-2', 200, 9)).toEqual({})
  })

  test('test_clipText_cutsWithEllipsisOnlyWhenSqueezeWouldBeIllegible', () => {
    expect(clipText('VRF-ALPHA', 64, 7.5)).toBe('VRF-ALPHA')
    // A mild squeeze keeps the whole name
    expect(clipText('VRFALPHA_PROD', 64, 7.5)).toBe('VRFALPHA_PROD')
    const cut = clipText('VRFBETA_PREPRODUCTION_SANDBOX', 64, 7.5)
    expect(cut).toMatch(/^VRFBETA_PRE.*…$/)
    expect(cut.length).toBeLessThan('VRFBETA_PREPRODUCTION_SANDBOX'.length)
    expect(clipText('ANYTHING', 0, 7.5)).toBe('…')
  })

  test('test_fitFirst_longestCandidateReadableElseTheLast', () => {
    expect(fitFirst(['POD · 12 VRFs ▸', '12 VRFs ▸'], 200, 12)).toBe('POD · 12 VRFs ▸')
    // Too long even squeezed to 75 %: the next, shorter one
    expect(fitFirst(['POD · 12 VRFs · ↑2.5G ↓1.5G ▸', '↑2.5G ↓1.5G ▸'], 82, 12)).toBe('↑2.5G ↓1.5G ▸')
    expect(fitFirst(['A LONG ONE', 'STILL LONG'], 10, 12)).toBe('STILL LONG')
  })

  test('test_BorderPods_narrowMemberFrame_dropsTheSecondaryPartsInsteadOfSqueezing', () => {
    // Members apart: one 88-unit header per pill, a fault chip, and a WAN rate
    const gapped = pod(['DC1-bleaf-01', 'DC1-bleaf-03'])
    const html = renderToStaticMarkup(
      createElement(BorderPods, { layout, pods: [gapped], plane: 'evpn', activePodId: null, onSelectPod: vi.fn(), wanRates: new Map([[gapped.id, '↑2.5G ↓1.5G']]) }),
    )
    const titles = [...html.matchAll(/data-pod-header="[^"]*"[^>]*><rect [^>]*><\/rect><text ([^>]*)>([^<]*)</g)]
    expect(titles).toHaveLength(2)
    for (const [, attrs, text] of titles) {
      const font = Number(attrs!.match(/font-size="([\d.]+)"/)![1])
      expect(font).toBe(FABRIC_FONT.main)
      // Never squeezed past 75 % of its natural width
      const len = attrs!.match(/textLength="([\d.]+)"/)?.[1]
      if (len) expect(Number(len) / (textEm(text!) * font)).toBeGreaterThanOrEqual(0.75)
    }
    // Footers keep the sub font and drop their tail rather than squeeze it
    for (const m of html.matchAll(/<text data-pod-footer="[^"]*"([^>]*)>([^<]*)</g)) {
      expect(Number(m[1]!.match(/font-size="([\d.]+)"/)![1])).toBe(FABRIC_FONT.sub)
      const len = m[1]!.match(/textLength="([\d.]+)"/)?.[1]
      if (len) expect(Number(len) / (textEm(m[2]!) * FABRIC_FONT.sub)).toBeGreaterThanOrEqual(0.75)
    }
  })

  test('test_podHeaderBoxes_coverEachDrawnHeader', () => {
    const p = pod(PAIR)
    const html = render('underlay', [p])
    // The header rect is the first rect inside each data-pod-header group
    const rects = [...html.matchAll(/data-pod-header="[^"]+"[^>]*><rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)"/g)].map((m) => m.slice(1).map(Number))
    const boxes = podHeaderBoxes([p], layout.glyphs)
    expect(boxes).toHaveLength(rects.length)
    rects.forEach(([x, y, w, h], i) => {
      const b = boxes[i]!
      expect(b.x <= x! && b.y <= y! && b.x + b.w >= x! + w! && b.y + b.h >= y! + h!).toBe(true)
    })
    expect(podHeaderBoxes([], layout.glyphs)).toEqual([])
  })

  test('test_BorderPods_rendersHeaderFaultChipAndPlaneSpecificFooter', () => {
    const p = pod(PAIR)
    const underlay = render('underlay', [p])
    expect(tagsWith(underlay, 'data-pod-box').map((t) => t['data-pod-box'])).toEqual([p.id])
    expect(tagsWith(underlay, 'data-pod-box')[0]!['pointer-events']).toBe('none')
    const header = tagsWith(underlay, 'data-pod-header')
    expect(header).toHaveLength(1)
    expect(header[0]).toMatchObject({ 'data-pod-header': p.id, role: 'button', 'aria-expanded': 'false' })
    expect(tagsWith(underlay, 'data-pod-fault')[0]).toMatchObject({ 'data-pod-fault': '2 BGP DN', 'data-tone': 'warn' })
    // Underlay keeps the pills' rate strips, so no footer over them
    expect(underlay).not.toContain('data-pod-footer')

    expect(textOf(render('evpn', [p]), 'data-pod-footer')).toBe('VXLAN UP · 12 VRFs · 3 L2/2 L3')
    expect(textOf(render('bgp', [p]), 'data-pod-footer')).toBe('BGP 6/8 · EVPN 4/4')

    const down = pod(PAIR, { vxlanDown: true, faultLabel: 'VXLAN!', faultTone: 'crit' })
    const evpnDown = render('evpn', [down])
    expect(tagsWith(evpnDown, 'data-pod-fault')[0]).toMatchObject({ 'data-pod-fault': 'VXLAN!', 'data-tone': 'crit' })
    expect(textOf(evpnDown, 'data-pod-footer')).toBe('VXLAN DOWN · 12 VRFs · 3 L2/2 L3')

    const healthy = render('underlay', [pod(PAIR, { faultLabel: null, faultTone: null, bgpDown: 0 })])
    expect(healthy).not.toContain('data-pod-fault')

    expect(tagsWith(render('underlay', [p], p.id), 'data-pod-header')[0]!['aria-expanded']).toBe('true')
  })

  test('test_BorderPods_activeHeader_staysOpaqueSoTrunksDoNotShowThrough', () => {
    const p = pod(PAIR)
    const headerRect = (activePodId: string | null) =>
      attrs(render('underlay', [p], activePodId).match(/data-pod-header="[^"]+"[^>]*>(<rect [^>]*>)/)![1]!)
    const active = headerRect(p.id)
    expect(active['fill-opacity']).toBe('1')
    expect(active.fill).toMatch(/^#[0-9a-f]{6}$/i)
    // Still marked as active: a tinted fill, not the idle white
    expect(active.fill).not.toBe(headerRect(null).fill)
  })

  test('test_podWanRates_sumsEachPodsPeerTrunks_upIsTowardTheWan', () => {
    const wanPod = pod(['DC1-bleaf-05', 'DC1-bleaf-06'])
    const d = (ab: number | null, ba: number | null, stale = false): LinkDirs => ({ ab: { bps: ab, pct: null }, ba: { bps: ba, pct: null }, stale })
    // `ab` leaves the core (edge.a): into the pod; `ba` leaves the pod towards the WAN
    const dirs = new Map<string, LinkDirs>([
      ['BB1-core-01~DC1-bleaf-05', d(1e9, 2e9)],
      ['BB1-core-02~DC1-bleaf-06', d(5e8, 5e8)],
      ['BB1-core-01~DC1-bleaf-06', d(null, null, true)], // stale: left out
    ])
    const rates = podWanRates([pod(PAIR), wanPod], layout, dirs)
    expect([...rates]).toEqual([[wanPod.id, '↑2.5G ↓1.5G']])
    // No live trunk at all: no rate
    expect(podWanRates([wanPod], layout, new Map([['BB1-core-01~DC1-bleaf-05', d(null, null)]])).size).toBe(0)
  })

  test('test_BorderPods_wanRate_inItsOwnPodHeaderGeometryUnchanged', () => {
    const wanPod = pod(['DC1-bleaf-05', 'DC1-bleaf-06'])
    const other = pod(PAIR)
    const html = (wanRates?: ReadonlyMap<string, string>) =>
      renderToStaticMarkup(createElement(BorderPods, { layout, pods: [other, wanPod], plane: 'underlay', activePodId: null, onSelectPod: vi.fn(), wanRates }))
    const withRate = html(new Map([[wanPod.id, '↑2.5G ↓1.5G']]))
    const header = (h: string, id: string) => h.match(new RegExp(`data-pod-header="${id.replace(/[+]/g, '\\+')}".*?</g>`))![0]
    expect(header(withRate, wanPod.id)).toContain('↑2.5G ↓1.5G')
    expect(header(withRate, other.id)).not.toContain('↑')
    // A rate only changes text: every rect stays where it was
    const rects = (h: string) => h.match(/<rect [^>]*>/g)
    expect(rects(withRate)).toEqual(rects(html()))
  })

  test('test_BorderPods_membersNotAdjacentInOneRow_perMemberHeadersWithoutEnclosingBox', () => {
    // bleaf-02 sits between bleaf-01 and bleaf-03: a box would enclose an unrelated pill
    const gapped = pod(['DC1-bleaf-01', 'DC1-bleaf-03'])
    const html = render('evpn', [gapped])
    expect(html).not.toContain('data-pod-box')
    expect(tagsWith(html, 'data-pod-header').map((t) => t['data-pod-header'])).toEqual([gapped.id, gapped.id])
    expect(tagsWith(html, 'data-pod-footer')).toHaveLength(2)

    // Members in different rows never get one box either
    const split = pod(['DC1-bleaf-01', 'DC1-leaf-c1'])
    expect(render('underlay', [split])).not.toContain('data-pod-box')
  })

  test('test_BorderPods_headerClick_selectsPodNotDevice', () => {
    const onSelectPod = vi.fn()
    const p = pod(PAIR)
    const tree = (BorderPods as unknown as { type: (props: object) => ReactNode }).type({
      layout, pods: [p], plane: 'underlay', activePodId: null, onSelectPod,
    })
    const [header] = findElements(tree, (props) => props['data-pod-header'] === p.id)
    ;(header!.props.onClick as () => void)()
    expect(onSelectPod).toHaveBeenCalledWith(p.id)
    // Nothing in the pod layer takes clicks over the member pills
    expect(findElements(tree, (props) => 'data-node' in props)).toHaveLength(0)
  })
})

describe('VxlanOverlayRibbon', () => {
  test('test_VxlanOverlayRibbon_rendersCountsAndCritToneOnDownVni', () => {
    const summary = { vtepsUp: 7, vtepsTotal: 8, l2VniCount: 1200, l3VniCount: 40, vniDownCount: 2, anyStale: false }
    const html = renderToStaticMarkup(createElement(VxlanOverlayRibbon, { summary, x: 0, y: 200, width: 580 }))
    expect(tagsWith(html, 'data-vxlan-ribbon')[0]).toMatchObject({ 'data-tone': 'crit' })
    expect(html).toContain('VXLAN overlay · 7/8 VTEPs up · 1.2k L2 VNIs · 40 L3 VNIs · 2 VNI down')

    const ok = renderToStaticMarkup(
      createElement(VxlanOverlayRibbon, { summary: { ...summary, vtepsUp: 8, vniDownCount: 0 }, x: 0, y: 200, width: 580 }),
    )
    expect(tagsWith(ok, 'data-vxlan-ribbon')[0]).toMatchObject({ 'data-tone': 'ok' })
    expect(ok).not.toContain('VNI down')
  })
})

describe('SpineFabricBadges', () => {
  const s1 = layout.spineOrder[0]!
  const summary: SpineFabricSummary = {
    spineId: s1, ospfUp: 11, ospfTotal: 11, ospfDown: 0, evpnEstablished: 10, evpnTotal: 11,
    bgpDown: 1, prefixesReceived: 12345, isPureTransit: true, stale: false,
  }
  const withWidth = (w: number) => ({ ...layout, glyphs: new Map(layout.glyphs).set(s1, { ...layout.glyphs.get(s1)!, w }) })
  const render = (w: number, plane: 'underlay' | 'evpn' | 'bgp') =>
    renderToStaticMarkup(
      createElement(SpineFabricBadges, {
        layout: withWidth(w), summaries: new Map([[s1, summary]]), plane, focus: null, previewRole: null, roleOf: undefined,
      }),
    )

  test('test_SpineFabricBadges_widthGuardHidesPillsUnder180', () => {
    const narrow = render(120, 'evpn')
    expect(narrow).not.toContain('data-spine-rr-pill')
    expect(narrow).not.toContain('data-spine-ospf-pill')
    // The second line still carries the RR state on a narrow block
    expect(textOf(narrow, 'data-spine-line2')).toBe('EVPN RR 10/11 · transit only')

    const wide = render(280, 'evpn')
    expect(tagsWith(wide, 'data-spine-rr-pill')[0]).toMatchObject({ 'data-spine-rr-pill': s1, 'data-tone': 'warn' })
    expect(tagsWith(wide, 'data-spine-ospf-pill')[0]).toMatchObject({ 'data-spine-ospf-pill': s1, 'data-tone': 'ok' })
    expect(wide).toContain('EVPN RR 10/11')
    expect(wide).toContain('OSPF 11/11')
    expect(textOf(wide, 'data-spine-line2')).toBe('EVPN RR 10/11 · transit only')

    expect(textOf(render(280, 'bgp'), 'data-spine-line2')).toBe('12k pfx · 1 BGP DN')
    // A collector without prefix counts: the EVPN session count instead of a bare 'pfx n/a'
    const noPfx = renderToStaticMarkup(
      createElement(SpineFabricBadges, {
        layout: withWidth(280), summaries: new Map([[s1, { ...summary, prefixesReceived: null }]]), plane: 'bgp', focus: null, previewRole: null, roleOf: undefined,
      }),
    )
    expect(textOf(noPfx, 'data-spine-line2')).toBe('EVPN 10/11 · 1 BGP DN')
    // Underlay: pills only, the strip's spine total keeps line 2
    const underlay = render(280, 'underlay')
    expect(underlay).toContain('data-spine-rr-pill')
    expect(underlay).not.toContain('data-spine-line2')
  })
})

describe('SpineFabricBadges at the main font', () => {
  const s1 = layout.spineOrder[0]!
  const g = layout.glyphs.get(s1)!
  const summary: SpineFabricSummary = {
    spineId: s1, ospfUp: 11, ospfTotal: 11, ospfDown: 0, evpnEstablished: 10, evpnTotal: 11,
    bgpDown: 1, prefixesReceived: 12345, isPureTransit: true, stale: false,
  }
  const render = (w: number) =>
    renderToStaticMarkup(
      createElement(SpineFabricBadges, {
        layout: { ...layout, glyphs: new Map(layout.glyphs).set(s1, { ...g, w }) }, summaries: new Map([[s1, summary]]), plane: 'underlay', focus: null, previewRole: null, roleOf: undefined,
      }),
    )
  const pills = (html: string) =>
    [...html.matchAll(/data-spine-(?:rr|ospf)-pill="[^"]*"[^>]*><rect x="([\d.-]+)"[^>]*><\/rect><text [^>]*font-size="([\d.]+)"[^>]*>([^<]*)</g)].map((m) => ({ x: Number(m[1]), font: Number(m[2]), text: m[3] }))
      .sort((a, b) => a.x - b.x)

  test('test_SpineFabricBadges_mainFontPills_shortenThenDropBeforeTouchingTheName', () => {
    const nameEnd = g.x + 20 + textEm(g.label) * 12
    const wide = pills(render(600))
    expect(wide.map((p) => p.text)).toEqual(['EVPN RR 10/11', 'OSPF 11/11'])
    const mid = pills(render(260))
    expect(mid.map((p) => p.text)).toEqual(['RR 10/11', 'OSPF 11/11'])
    for (const p of [...wide, ...mid]) {
      expect(p.font).toBe(FABRIC_FONT.main)
      expect(p.x).toBeGreaterThan(nameEnd)
    }
    // No room beside the name even for the short pills: none (line 2 or the tooltip keeps the state)
    expect(pills(render(200))).toEqual([])
  })
})

const INSETS = { top: 140, right: 16 }

describe('BorderPodPopover', () => {
  test('test_BorderPodPopover_anchorsLeftOfLayersPanelOpaque', () => {
    const style = (insets: { top: number; right: number }) =>
      renderToStaticMarkup(createElement(BorderPodPopover, { pod: pod(PAIR), onSelectVrf: vi.fn(), onClose: vi.fn(), insets })).match(/^<div[^>]*style="([^"]*)"/)![1]!
    const s = style(INSETS)
    expect(s).toContain('position:absolute')
    expect(s).toContain('top:140px')
    // Never under the Layers panel (16 px right + 232 px box): its right edge clears it whatever the insets say
    expect(s).toContain(`right:${LAYERS_PANEL_CLEARANCE}px`)
    expect(LAYERS_PANEL_CLEARANCE).toBeGreaterThanOrEqual(16 + 210 + 2 * 10 + 2)
    expect(style({ top: 140, right: 300 })).toContain('right:300px')
    // Opaque, so the diagram never shows through
    expect(s).toContain('background:#ffffff')
  })

  test('test_BorderPodPopover_sortsFaultsFirstAndCapsDisplayedRows', () => {
    const vrf = (name: string, over: Partial<BorderPodVrf> = {}): BorderPodVrf => ({
      name, l3Vni: null, bgpDown: false, vniDown: false, memberCount: 2, ...over,
    })
    const vrfs = [
      ...Array.from({ length: 228 }, (_, i) => vrf(`VRF-ALPHA-${i + 1}`)),
      vrf('VRF-BGP-DOWN', { bgpDown: true }),
      vrf('VRF-VNI-DOWN', { vniDown: true, l3Vni: 50001 }),
      vrf('10.0.0.1'),
    ]
    const p = pod(PAIR, { vrfs, vrfCount: vrfs.length })
    const html = renderToStaticMarkup(createElement(BorderPodPopover, { pod: p, onSelectVrf: vi.fn(), onClose: vi.fn(), insets: INSETS }))

    expect(html).toContain('data-pod-popover')
    expect(html).toContain('aria-label="Filter pod VRFs"')
    const rows = tagsWith(html, 'data-pod-vrf').map((t) => t['data-pod-vrf'])
    expect(rows).toHaveLength(50)
    expect(rows.slice(0, 4)).toEqual(['VRF-VNI-DOWN', 'VRF-BGP-DOWN', '(redacted)', 'VRF-ALPHA-1'])
    expect(rows[4]).toBe('VRF-ALPHA-2')
    expect(html).toContain('Showing 50 of 231 — type to filter')
    expect(html).not.toContain('10.0.0.1')

    const small = renderToStaticMarkup(
      createElement(BorderPodPopover, { pod: pod(PAIR, { vrfs: vrfs.slice(0, 3) }), onSelectVrf: vi.fn(), onClose: vi.fn(), insets: INSETS }),
    )
    expect(tagsWith(small, 'data-pod-vrf')).toHaveLength(3)
    expect(small).not.toContain('Showing')
  })
})
