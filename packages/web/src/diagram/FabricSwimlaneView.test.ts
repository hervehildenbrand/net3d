import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import { ALL_SWIMLANE_LAYERS, classifyFabricSite, type BorderPod, type FabricSiteBreakdown, type MlagVtepPair, type SwimlaneLayer } from '../lib/fabricPlane'
import { layoutSiteDiagram } from '../lib/siteDiagramLayout'
import { FabricSwimlaneView, swimlaneLayout, type FabricSwimlaneViewProps } from './FabricSwimlaneView'
import { theme } from '../theme'
import { SITE, bgp, buildIndex, buildSite, fabricTelemetry, fabricViewProps, openTag, ospf, section } from './fabricViewFixture'

const LEAFS = ['lf-01', 'lf-02', 'lf-03', 'lf-04', 'lf-05']
const PAIR_L3 = 'vtep:lf-01+lf-02'
const PAIR_L2 = 'vtep:lf-03+lf-04'
const SINGLE = 'vtep:lf-05'
/** Leaf micro-strip dot -> the swimlane layer that dims it. */
const DOT_LAYER = { ospf: 'ospf', evpn: 'evpnBgp', vxlan: 'vxlan' } as const

const props = (over: Partial<FabricSwimlaneViewProps> = {}): FabricSwimlaneViewProps => ({ ...fabricViewProps(), ...over })
const render = (p: FabricSwimlaneViewProps) => renderToStaticMarkup(createElement(FabricSwimlaneView, p))
const escape = (s: string) => s.replace(/[+]/g, '\\+')
const layersIn = (html: string) => [...html.matchAll(/data-proto-layer="([^"]+)"/g)].map((m) => m[1])
const dotTag = (html: string, leaf: string, dot: string) => openTag(section(html, 'data-leaf-row', leaf), 'data-proto-dot', dot)

describe('FabricSwimlaneView', () => {
  test('test_FabricSwimlaneView_rendersFiveSwimlanesDualPortSpinesAndHallRacks', () => {
    const html = render(props())
    expect(html).toContain('data-fabric-canvas=""')
    expect(html).toContain('data-fabric-view="swimlanes"')

    // Five bands, top to bottom, each with its gutter label
    expect([...html.matchAll(/data-swimlane="([^"]+)"/g)].map((m) => m[1])).toEqual(['wan', 'border', 'spine', 'vxlan', 'access'])
    for (const [lane, title, sub] of [
      ['wan', 'WAN CORE', 'IS-IS / SR'],
      ['border', 'BORDER EDGE', 'BGP / VRF GW'],
      ['spine', 'SPINE CORE', 'OSPF + RR'],
      ['vxlan', 'VXLAN RAIL', 'Overlay Bus'],
      ['access', 'ACCESS RACKS', 'By Hall'],
    ]) {
      expect(section(html, 'data-swimlane', lane!)).toContain(title!)
      expect(section(html, 'data-swimlane', lane!)).toContain(sub!)
    }

    // WAN core peers, border pods with the firewall cluster card on the right
    expect(section(html, 'data-swimlane', 'wan')).toContain('data-wan-peer="core-01"')
    expect(section(html, 'data-swimlane', 'wan')).toContain('data-wan-peer="rt-01"')
    const border = section(html, 'data-swimlane', 'border')
    expect(border.match(/data-swimlane-pod="/g)).toHaveLength(3)
    expect(section(html, 'data-fw-cluster', '')).toContain('FIREWALL CLUSTER')
    expect(section(html, 'data-fw-cluster', '')).toContain('Border BGP 24/24')
    expect(section(html, 'data-fw-cluster', '')).toContain('data-node="fw-01"')

    // Dual-port spines: OSPF FULL on the left, BGP EVPN RR on the right
    for (const spine of ['sp-1', 'sp-2']) {
      const block = section(html, 'data-swimlane-spine', spine)
      expect(block.match(/data-spine-port="([^"]+)"/g)).toEqual(['data-spine-port="ospf"', 'data-spine-port="evpn"'])
      expect(block).toContain('OSPF FULL 11/11')
      expect(block).toContain('BGP EVPN RR 11/11')
    }

    // VXLAN rail without a highlight: overlay summary, no badge
    const rail = section(html, 'data-vxlan-rail', '')
    expect(rail).toContain('VXLAN')
    expect(rail).not.toContain('data-vxlan-highlight')

    // Access racks grouped by hall; every leaf row carries the 3-dot OSPF · EVPN · VXLAN strip, all lit
    expect(section(html, 'data-hall-header', 'hall-a')).toContain(`data-rack-tile="${PAIR_L3}"`)
    const hallB = section(html, 'data-hall-header', 'hall-b')
    expect(hallB).toContain(`data-rack-tile="${PAIR_L2}"`)
    expect(hallB).toContain(`data-rack-tile="${SINGLE}"`)
    expect(html.match(/data-leaf-row="/g)).toHaveLength(LEAFS.length)
    for (const leaf of LEAFS) {
      expect(section(html, 'data-leaf-row', leaf).match(/data-proto-dot="([^"]+)"/g)).toEqual([
        'data-proto-dot="ospf"',
        'data-proto-dot="evpn"',
        'data-proto-dot="vxlan"',
      ])
      expect(section(html, 'data-leaf-row', leaf)).not.toContain('data-layer-off')
    }

    // Store default: every protocol layer drawn
    expect(layersIn(html).sort()).toEqual([...ALL_SWIMLANE_LAYERS].sort())
    for (const layer of ALL_SWIMLANE_LAYERS) expect(section(html, 'data-proto-layer', layer), layer).toMatch(/<path d="M\d/)
    // Same colours as the layer toggles in the Layers panel
    for (const layer of ALL_SWIMLANE_LAYERS) expect(openTag(html, 'data-proto-layer', layer), layer).toContain(`stroke="${theme.swimlane[layer]}"`)

    // Muted, collapsed non-fabric footer: R-04 only, OOB switches listed only when expanded
    const footer = section(html, 'data-nonfabric-footer', 'collapsed')
    expect(footer).toContain('Non-Fabric / OOB &amp; Storage')
    expect(footer).toContain('1 rack')
    expect(footer).toContain('2 switches')
    expect(html).not.toContain('data-node="oob-01"')

    expect(html).not.toContain('data-dimmed')
    expect(html).not.toContain('data-focus-path')
    expect(html).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
  })

  test('test_FabricSwimlaneView_hallCaptionsAndRailLabel_haveOpaqueBackings', () => {
    const html = render(props())
    // Bundled protocol paths cross the hall captions and the VXLAN rail: their labels sit on opaque backings
    for (const hall of ['hall-a', 'hall-b']) expect(section(html, 'data-hall-header', hall), hall).toMatch(/^data-hall-header="[^"]+"><rect data-label-bg=""[^>]*><\/rect><text /)
    expect(section(html, 'data-vxlan-rail', '')).toMatch(/^data-vxlan-rail=""><rect data-label-bg=""[^>]*fill="#ffffff"[^>]*><\/rect><rect /)
    expect(html.indexOf('data-label-bg')).toBeGreaterThan(html.indexOf('data-proto-layer'))
  })

  test('test_FabricSwimlaneView_layerToggles_showAndHideProtocolPaths', () => {
    expect(layersIn(render(props({ activeLayers: new Set() })))).toEqual([])
    for (const layer of ALL_SWIMLANE_LAYERS) {
      // Only this layer on
      expect(layersIn(render(props({ activeLayers: new Set([layer]) })))).toEqual([layer])
      // Every layer but this one
      const html = render(props({ activeLayers: new Set(ALL_SWIMLANE_LAYERS.filter((l) => l !== layer)) }))
      expect(layersIn(html)).not.toContain(layer)
      expect(layersIn(html)).toHaveLength(ALL_SWIMLANE_LAYERS.length - 1)
      // The matching leaf micro-dot dims, the other dots stay lit
      for (const leaf of LEAFS) {
        for (const [dot, dotLayer] of Object.entries(DOT_LAYER)) {
          const tag = dotTag(html, leaf, dot)
          expect(tag, `${layer} ${leaf} ${dot}`).not.toBe('')
          if ((dotLayer as SwimlaneLayer) === layer) {
            expect(tag).toContain('data-layer-off="true"')
            expect(tag).toContain('opacity="0.22"')
          } else {
            expect(tag).not.toContain('data-layer-off')
          }
        }
      }
    }
  })

  test('test_FabricSwimlaneView_oneFaultedLeafInPair_onlyThatRowsDotIsCrit', () => {
    const index = buildIndex()
    index.devices['lf-02'] = { ...index.devices['lf-02']!, ospf: ospf(0, 2) }
    const html = render(props({ fabricIndex: index }))
    expect(dotTag(html, 'lf-01', 'ospf')).toContain('data-tone="ok"')
    expect(dotTag(html, 'lf-02', 'ospf')).toContain('data-tone="crit"')
  })

  test('test_FabricSwimlaneView_activeVrfHighlight_emphasizesMatchingRacksAndVxlanRail', () => {
    const html = render(props({ fabricHighlightOverride: { kind: 'vrf', value: 'VRF-ALPHA' } }))
    // VRF-ALPHA: pod blf-11/12 and the lf-01/02 rack; everything else dims
    expect(openTag(html, 'data-rack-tile', escape(PAIR_L3))).not.toContain('data-dimmed')
    expect(openTag(html, 'data-rack-tile', escape(PAIR_L3))).toContain('data-highlighted="true"')
    for (const id of [PAIR_L2, SINGLE]) {
      expect(openTag(html, 'data-rack-tile', escape(id))).toContain('data-dimmed="true"')
      expect(openTag(html, 'data-rack-tile', escape(id))).toContain('opacity="0.22"')
    }
    expect(openTag(html, 'data-swimlane-pod', escape('pod:blf-11+blf-12'))).not.toContain('data-dimmed')
    expect(openTag(html, 'data-swimlane-pod', escape('pod:blf-21+blf-22'))).toContain('data-dimmed="true"')

    // The rail names the active VRF and offers a quick clear
    const rail = section(html, 'data-vxlan-rail', '')
    expect(rail).toContain('data-vxlan-highlight=""')
    expect(rail).toContain('VRF VRF-ALPHA')
    expect(rail).toContain('data-highlight-clear=""')

    // Exact switch paths for the focused cards, inside their protocol layers
    expect(section(html, 'data-proto-layer', 'ospf')).toContain('data-focus-path')
    expect(section(html, 'data-proto-layer', 'vxlan')).toContain('data-focus-path')
  })

  test('test_swimlaneLayout_largeSite_keepsCardsInsideBounds', () => {
    const nodes = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i + 1}`, name: `${prefix}-${i + 1}` }))
    const pairs = (n: number, isL3: boolean) =>
      Array.from({ length: n }, (_, i) => ({ id: `vtep:${isL3 ? 'l3' : 'l2'}-${i}`, location: `hall-${i % 3}`, isL3, deviceIds: [`a${i}`, `b${i}`] }) as MlagVtepPair)
    const b = {
      wanPeers: nodes('core', 12),
      borderPods: Array.from({ length: 6 }, (_, i) => ({ id: `pod:${i}`, glyphIds: [`blf-${i}1`, `blf-${i}2`] }) as BorderPod),
      firewalls: nodes('fw', 7),
      spines: nodes('sp', 8),
      l3VtepPairs: pairs(30, true),
      l2VtepPairs: pairs(52, false),
      nonFabricDevices: nodes('oob', 48),
    } as unknown as FabricSiteBreakdown
    for (const footerOpen of [false, true]) {
      const { bounds, boxes } = swimlaneLayout(b, footerOpen)
      expect(boxes.size).toBeGreaterThan(12 + 6 + 7 + 8 + 82)
      for (const [key, r] of boxes) {
        const inside = r.x >= bounds.x && r.y >= bounds.y && r.x + r.w <= bounds.x + bounds.w && r.y + r.h <= bounds.y + bounds.h
        expect(inside, `${footerOpen} ${key}`).toBe(true)
      }
    }
  })

  test('test_FabricSwimlaneView_liveRates_podHeaderWanRateSpineFigureLabelledPeerRates', () => {
    const html = render(props({ telemetry: fabricTelemetry() }))
    const pod3 = section(html, 'data-swimlane-pod', 'pod:blf-31+blf-32')
    expect(section(pod3, 'data-pod-header', 'pod:blf-31+blf-32')).toContain('↑2.0G ↓1.0G')
    expect(pod3).toContain('spine ↑7.0G ↓3.0G')
    expect(pod3).not.toMatch(/>↑7\.0G/)
    expect(section(html, 'data-swimlane-pod', 'pod:blf-11+blf-12')).not.toContain('↑')
    expect(section(html, 'data-wan-peer-rate', 'core-01')).toContain('↑2.0G ↓1.0G')
    expect(section(html, 'data-wan-peer-rate', 'rt-01')).toContain('↑500M ↓500M')
    const boxes = (h: string) => (h.match(/<rect [^>]*>/g) ?? []).filter((r) => !r.includes('data-label-bg'))
    expect(boxes(html)).toEqual(boxes(render(props())))
  })

  test('test_swimlaneLayout_liveCountersChange_keepsGeometryIdentical', () => {
    const { graph, racks } = buildSite()
    const layout = layoutSiteDiagram(graph, racks, SITE)
    const busy = buildIndex()
    busy.devices['blf-11']!.bgp = bgp(1, 4)
    busy.devices['lf-01']!.vxlan = { ...busy.devices['lf-01']!.vxlan!, operState: 'DOWN', vniDownCount: 3 }
    const a = classifyFabricSite(layout, graph, racks, buildIndex())
    const b = classifyFabricSite(layout, graph, racks, busy)
    expect(b.l3VtepPairs[0]!.vxlanTone).not.toBe(a.l3VtepPairs[0]!.vxlanTone)
    const geometry = (l: ReturnType<typeof swimlaneLayout>) => ({ bounds: l.bounds, lanes: l.lanes, boxes: l.boxes })
    for (const footerOpen of [false, true]) expect(geometry(swimlaneLayout(b, footerOpen))).toEqual(geometry(swimlaneLayout(a, footerOpen)))
  })
})
