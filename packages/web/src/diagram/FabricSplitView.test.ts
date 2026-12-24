import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import { classifyFabricSite, type BorderPod, type FabricSiteBreakdown, type MlagVtepPair } from '../lib/fabricPlane'
import { layoutSiteDiagram } from '../lib/siteDiagramLayout'
import { FabricSplitView, splitLayout } from './FabricSplitView'
import { SITE, bgp, buildIndex, buildSite, fabricTelemetry, fabricViewProps as props, openTag, section, vrf } from './fabricViewFixture'

const render = (p: Parameters<typeof FabricSplitView>[0]) => renderToStaticMarkup(createElement(FabricSplitView, p))

/** The opaque backing painted right before the label `text` (null when there is none). */
const backingOf = (html: string, text: string) => html.match(new RegExp(`<rect data-label-bg=""[^>]*><\\/rect>(?:<rect [^>]*><\\/rect>)?<text [^>]*>${text}`))?.[0] ?? null

describe('FabricSplitView', () => {
  test('test_FabricSplitView_rendersBorderPodsFwRailDualSpinesVxlanBusAndSegmentedVteps', () => {
    const html = render(props())
    expect(html).toContain('data-fabric-canvas=""')
    expect(html).toContain('data-fabric-view="split"')
    // Northbound WAN peers, three border pods
    expect(html).toContain('data-wan-peer="core-01"')
    expect(html).toContain('data-wan-peer="rt-01"')
    expect(html.match(/data-split-pod="/g)).toHaveLength(3)
    // Border BGP & firewall edge rail: firewall count and border BGP est/tot
    const rail = section(html, 'data-fw-egress-rail', '')
    expect(rail).toContain('BORDER BGP &amp; FIREWALL EDGE')
    expect(rail).toContain('1 firewall')
    expect(rail).toContain('Border BGP 24/24')
    // Dual-badge spines
    expect(html).toContain('data-spine-ospf="sp-1"')
    expect(html).toContain('data-spine-rr="sp-1"')
    expect(html).toContain('OSPF 11/11')
    expect(html).toContain('EVPN RR 11/11')
    // Overlay bus, segmented VTEP sections
    expect(section(html, 'data-vxlan-bus', '')).toContain('VXLAN OVERLAY FABRIC')
    const l3 = section(html, 'data-vtep-section', 'l3')
    const l2 = section(html, 'data-vtep-section', 'l2')
    expect(l3).toContain('L2+L3 VTEP Leafs')
    expect(l3).toContain('data-vtep-pair="vtep:lf-01+lf-02"')
    expect(l2).toContain('L2-Only VTEP Leafs')
    expect(l2).toContain('data-vtep-pair="vtep:lf-03+lf-04"')
    expect(l2).toContain('data-vtep-pair="vtep:lf-05"')
    expect(html).toContain('By Role')
    expect(html).toContain('By Hall')
    // Collapsed non-fabric drawer: R-04 only, OOB switches listed only when expanded
    const drawer = section(html, 'data-nonfabric-drawer', 'collapsed')
    expect(drawer).toContain('Non-Fabric / OOB &amp; Storage')
    expect(drawer).toContain('1 rack')
    expect(drawer).toContain('2 switches')
    expect(html).not.toContain('data-node="oob-01"')
    // No trace without a highlight or hover
    expect(html).not.toContain('data-trace-overlay')
    expect(html).not.toContain('data-trace-underlay')
    expect(html).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
  })

  test('test_FabricSplitView_activeVrfHighlight_drawsOverlayAndUnderlayTracePaths', () => {
    const html = render(props({ fabricHighlightOverride: { kind: 'vrf', value: 'VRF-ALPHA' } }))
    const overlay = section(html, 'data-trace-overlay', '')
    const underlay = section(html, 'data-trace-underlay', '')
    // Pod blf-11/12 to the lf-01/02 pair through the bus: dashed cyan
    expect(overlay).toMatch(/<path [^>]*stroke="#06b6d4"[^>]*stroke-dasharray=/)
    // Underlay: participating pod and pair to both spines, amber
    expect(underlay.match(/<path [^>]*stroke="#f59e0b"/g)).toHaveLength(4)
    expect(openTag(html, 'data-vtep-pair', 'vtep:lf-01\\+lf-02')).not.toContain('data-dimmed')
    expect(openTag(html, 'data-vtep-pair', 'vtep:lf-03\\+lf-04')).toContain('data-dimmed="true"')
    expect(openTag(html, 'data-vtep-pair', 'vtep:lf-05')).toContain('data-dimmed="true"')
    // Both traces are painted under the labels and cards: the bus label and the section headings stay on top
    for (const attr of ['data-trace-overlay', 'data-trace-underlay']) {
      expect(html.indexOf(attr)).toBeGreaterThan(-1)
      for (const later of ['data-vxlan-bus', 'data-vtep-section', 'data-split-pod', 'data-vtep-pair']) expect(html.indexOf(attr), `${attr} < ${later}`).toBeLessThan(html.indexOf(later))
    }
  })

  test('test_FabricSplitView_traceCrossedLabels_haveOpaqueBackings', () => {
    const html = render(props({ fabricHighlightOverride: { kind: 'vrf', value: 'VRF-ALPHA' } }))
    // Trace lines run under the bus label, the section headings and the By Role toggle: each has an opaque backing
    expect(backingOf(section(html, 'data-vxlan-bus', ''), 'VXLAN OVERLAY FABRIC')).not.toBeNull()
    expect(backingOf(html, 'L2\\+L3 VTEP Leafs')).not.toBeNull()
    expect(backingOf(html, 'L2-Only VTEP Leafs')).not.toBeNull()
    expect(section(html, 'data-groupby-toggle', '')).toMatch(/^data-groupby-toggle=""><rect data-label-bg=""[^>]*fill="#ffffff"/)
    // Backings are opaque and drawn after the traces
    expect(html.indexOf('data-label-bg')).toBeGreaterThan(html.indexOf('data-trace-overlay'))
    for (const m of html.matchAll(/<rect data-label-bg=""[^>]*>/g)) expect(m[0]).not.toMatch(/opacity/)
    expect(backingOf(render({ ...props(), groupByOverride: 'hall' }), 'Hall hall-a')).not.toBeNull()
  })

  test('test_FabricSplitView_byHallGrouping_groupsVtepsByLocation', () => {
    const html = render({ ...props(), groupByOverride: 'hall' })
    expect(html).not.toContain('data-vtep-section="l3"')
    expect(html).not.toContain('data-vtep-section="l2"')
    expect(section(html, 'data-hall-header', 'hall-a')).toContain('data-vtep-pair="vtep:lf-01+lf-02"')
    const hallB = section(html, 'data-hall-header', 'hall-b')
    expect(hallB).toContain('data-vtep-pair="vtep:lf-03+lf-04"')
    expect(hallB).toContain('data-vtep-pair="vtep:lf-05"')
  })

  test('test_splitLayout_largeSite_keepsEveryCardInsideContentBox', () => {
    const nodes = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i + 1}`, name: `${prefix}-${i + 1}` }))
    const pairs = (n: number, isL3: boolean) =>
      Array.from({ length: n }, (_, i) => ({ id: `vtep:${isL3 ? 'l3' : 'l2'}-${i}`, location: `hall-${i % 3}`, isL3 }) as MlagVtepPair)
    const b = {
      wanPeers: nodes('core', 12),
      borderPods: Array.from({ length: 6 }, (_, i) => ({ id: `pod:${i}`, glyphIds: [`blf-${i}1`, `blf-${i}2`] }) as BorderPod),
      firewalls: nodes('fw', 7),
      spines: nodes('sp', 8),
      l3VtepPairs: pairs(30, true),
      l2VtepPairs: pairs(52, false),
      nonFabricDevices: nodes('oob', 48),
    } as unknown as FabricSiteBreakdown
    for (const groupBy of ['role', 'hall'] as const) {
      const { bounds, boxes } = splitLayout(b, groupBy, true)
      // Peers, pods, rail, spines, bus, 82 pairs, sections, drawer and its 48 switches
      expect(boxes.size).toBeGreaterThan(12 + 6 + 1 + 8 + 1 + 82 + 48)
      for (const [key, r] of boxes) {
        const inside = r.x >= bounds.x && r.y >= bounds.y && r.x + r.w <= bounds.x + bounds.w && r.y + r.h <= bounds.y + bounds.h
        expect(inside, `${groupBy} ${key}`).toBe(true)
      }
    }
    // Geometry ignores live data: same counts, same boxes
    expect(splitLayout(b, 'role', false)).toEqual(splitLayout(b, 'role', false))
  })

  test('test_splitLayout_liveCountersChange_keepsGeometryIdentical', () => {
    const { graph, racks } = buildSite()
    const layout = layoutSiteDiagram(graph, racks, SITE)
    const calm = buildIndex()
    const busy = buildIndex()
    busy.devices['blf-11']!.bgp = bgp(1, 4)
    busy.devices['lf-01']!.vxlan = { ...busy.devices['lf-01']!.vxlan!, operState: 'DOWN', vniDownCount: 3 }
    const a = classifyFabricSite(layout, graph, racks, calm)
    const b = classifyFabricSite(layout, graph, racks, busy)
    // The live counters and tones really differ...
    expect(b.borderPods[0]!.bgpEstablished).not.toBe(a.borderPods[0]!.bgpEstablished)
    expect(b.l3VtepPairs[0]!.vxlanTone).not.toBe(a.l3VtepPairs[0]!.vxlanTone)
    // ...and the geometry does not move (sections carry the live pairs, so compare their keys)
    const geometry = (l: ReturnType<typeof splitLayout>) => ({ bounds: l.bounds, boxes: l.boxes, busY: l.busY, sections: l.sections.map((s) => [s.key, s.pairs.map((p) => p.id)]) })
    for (const groupBy of ['role', 'hall'] as const) {
      for (const drawerOpen of [false, true]) expect(geometry(splitLayout(b, groupBy, drawerOpen))).toEqual(geometry(splitLayout(a, groupBy, drawerOpen)))
    }
  })

  test('test_FabricSplitView_liveRates_podHeaderWanRateSpineFigureLabelledPeerRates', () => {
    const html = render(props({ telemetry: fabricTelemetry() }))
    const pod3 = section(html, 'data-split-pod', 'pod:blf-31+blf-32')
    // The Board's pod WAN rate in its header; the spine-facing riser sum says it is the spine's
    expect(section(pod3, 'data-pod-header', 'pod:blf-31+blf-32')).toContain('↑2.0G ↓1.0G')
    expect(pod3).toContain('spine ↑7.0G ↓3.0G')
    expect(pod3).not.toMatch(/>↑7\.0G/)
    expect(section(html, 'data-split-pod', 'pod:blf-11+blf-12')).not.toContain('↑')
    // Each WAN peer pill carries its own trunk rate, up = towards the WAN
    expect(section(html, 'data-wan-peer-rate', 'core-01')).toContain('↑2.0G ↓1.0G')
    expect(section(html, 'data-wan-peer-rate', 'rt-01')).toContain('↑500M ↓500M')
    // Text only: every card box stays where it was
    const boxes = (h: string) => (h.match(/<rect [^>]*>/g) ?? []).filter((r) => !r.includes('data-label-bg'))
    expect(boxes(html)).toEqual(boxes(render(props())))
  })

  test('test_FabricSplitView_nullFabricIndex_rendersWithoutCrashing', () => {
    const html = render(props({ fabricIndex: null }))
    expect(html).toContain('data-fabric-view="split"')
    expect(html).not.toContain('data-split-pod=')
    expect(html).not.toContain('data-vtep-pair=')
  })

  test('test_FabricSplitView_highlightMatchingNoPodOrPair_drawsNoTraceGroups', () => {
    const fabricIndex = buildIndex()
    fabricIndex.vrfs.push(vrf('VRF-SPINE', ['sp-1']))
    const html = render(props({ fabricIndex, fabricHighlightOverride: { kind: 'vrf', value: 'VRF-SPINE' } }))
    expect(html).not.toContain('data-trace-underlay')
    expect(html).not.toContain('data-trace-overlay')
  })
})
