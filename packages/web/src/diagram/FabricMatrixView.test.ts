import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import { classifyFabricSite, type BorderPod, type FabricSiteBreakdown, type MlagVtepPair } from '../lib/fabricPlane'
import { layoutSiteDiagram } from '../lib/siteDiagramLayout'
import { FabricMatrixView, matrixLayout, type FabricMatrixViewProps } from './FabricMatrixView'
import { TONE } from './FabricOverlays'
import { SITE, bgp, buildIndex, buildSite, fabricTelemetry, fabricViewProps, openTag, section, vrf } from './fabricViewFixture'

const POD_1 = 'pod:blf-11+blf-12'
const POD_2 = 'pod:blf-21+blf-22'
const PAIR_L3 = 'vtep:lf-01+lf-02'
const PAIR_L2 = 'vtep:lf-03+lf-04'
const SINGLE = 'vtep:lf-05'

/** The shared fixture plus a BGP-down pod 1 carrying four VRFs, one of them faulted. */
function index() {
  const ix = buildIndex()
  ix.devices['blf-11']!.bgp = bgp(3, 4)
  ix.vrfs[0]!.bgpDownDevices = ['blf-11']
  ix.vrfs.push(vrf('VRF-ZETA', ['blf-11', 'blf-12']), vrf('VRF-EPSILON', ['blf-11', 'blf-12']), vrf('VRF-DELTA', ['blf-11', 'blf-12']))
  return ix
}
function fabricBreakdown() {
  const { graph, racks } = buildSite()
  return classifyFabricSite(layoutSiteDiagram(graph, racks, SITE), graph, racks, index())
}
const props = (over: Partial<FabricMatrixViewProps> = {}): FabricMatrixViewProps => ({ ...fabricViewProps({ fabricIndex: index() }), ...over })
const render = (p: FabricMatrixViewProps) => renderToStaticMarkup(createElement(FabricMatrixView, p))
const escape = (s: string) => s.replace(/[+]/g, '\\+')
const pairTag = (html: string, id: string) => openTag(html, 'data-vtep-pair', escape(id))

describe('FabricMatrixView', () => {
  test('test_FabricMatrixView_rendersKpiBarShardHeatStripsAndMlagVtepPairs', () => {
    const html = render(props())
    expect(html).toContain('data-fabric-canvas=""')
    expect(html).toContain('data-fabric-view="matrix"')

    // KPI strip: four cells, border BGP down count in warning tone; members stay clickable
    expect(html.match(/data-kpi="/g)).toHaveLength(4)
    expect(section(html, 'data-kpi', 'wan')).toContain('WAN Core (IS-IS/SR)')
    expect(section(html, 'data-kpi', 'wan')).toContain('data-node="core-01"')
    expect(section(html, 'data-kpi', 'rr')).toContain('EVPN Route Reflectors')
    expect(section(html, 'data-kpi', 'rr')).toContain('data-node="sp-1"')
    expect(section(html, 'data-kpi', 'vxlan')).toContain('VXLAN Fabric')
    const border = section(html, 'data-kpi', 'border')
    expect(border).toContain('Border BGP')
    expect(border).toContain('23/24 · 1 DN')
    expect(border).toContain(`fill="${TONE.warn.text}"`)
    expect(border).toContain('data-node="fw-01"')

    // One card per shard: BGP pill, 10-bucket heat strip with the fault first, top 3 chips, All N trigger
    expect(html.match(/data-matrix-shard="/g)).toHaveLength(3)
    for (const pod of [POD_1, POD_2, 'pod:blf-31+blf-32']) {
      expect(section(html, 'data-matrix-shard', pod).match(/data-vrf-heat-bucket="/g)).toHaveLength(10)
    }
    const shard = section(html, 'data-matrix-shard', POD_1)
    expect(shard).toMatch(/data-shard-bgp="pod:blf-11\+blf-12" data-tone="warn"/)
    expect(shard).toContain('BGP 7/8')
    expect(shard).toMatch(new RegExp(`data-vrf-heat-bucket="0" data-tone="warn" [^>]*fill="${TONE.warn.stroke}"`))
    expect(shard).toMatch(/data-vrf-heat-bucket="1" data-tone="ok"/)
    expect(shard.match(/data-vrf-chip="[^"]+"/g)).toEqual(['data-vrf-chip="VRF-ALPHA"', 'data-vrf-chip="VRF-DELTA"', 'data-vrf-chip="VRF-EPSILON"'])
    expect(shard).toContain('All 4 VRFs ▾')
    expect(shard).toContain('data-node="blf-11"')
    expect(section(html, 'data-matrix-shard', POD_2)).toMatch(/data-shard-bgp="pod:blf-21\+blf-22" data-tone="ok"/)

    // MLAG VTEP pair matrix: [O][B][V][M] bar on every pair, L2+L3 badge, VNI/VTEP counts
    expect(html.match(/data-vtep-pair="/g)).toHaveLength(3)
    for (const id of [PAIR_L3, PAIR_L2, SINGLE]) {
      expect(section(html, 'data-vtep-pair', id).match(/data-proto-seg="([OBVM])"/g)).toEqual([
        'data-proto-seg="O"',
        'data-proto-seg="B"',
        'data-proto-seg="V"',
        'data-proto-seg="M"',
      ])
    }
    expect(section(html, 'data-vtep-pair', PAIR_L3)).toContain('L2+L3')
    expect(section(html, 'data-vtep-pair', PAIR_L3)).toContain('12 L2 / 2 L3 VNI · 9 VTEPs')
    expect(section(html, 'data-vtep-pair', PAIR_L2)).not.toContain('L2+L3')

    // Non-fabric switches stay out of the matrix, summarised in a collapsed drawer
    expect(html).not.toContain('oob-01')
    expect(section(html, 'data-nonfabric-drawer', 'collapsed')).toContain('1 rack · 2 switches')

    // No shard selected, no highlight: no fans, nothing dimmed, no addresses
    expect(html).not.toContain('data-shard-fan')
    expect(html).not.toContain('data-dimmed')
    expect(html).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/)
  })

  test('test_FabricMatrixView_selectedShard_drawsFanLinesAndDimsUnrelatedPairs', () => {
    const html = render(props({ selectedShardOverride: POD_1 }))
    expect(html.match(/data-shard-fan="[^"]+"/g)).toEqual([`data-shard-fan="${PAIR_L3}"`])
    expect(openTag(html, 'data-shard-fan', escape(PAIR_L3))).toMatch(/d="M[^"]* C[^"]*"[^>]*stroke-dasharray=/)
    expect(openTag(html, 'data-shard-header', escape(POD_1))).toContain('aria-pressed="true"')
    expect(pairTag(html, PAIR_L3)).not.toContain('data-dimmed')
    expect(pairTag(html, PAIR_L3)).toContain('opacity="1"')
    for (const id of [PAIR_L2, SINGLE]) {
      expect(pairTag(html, id)).toContain('data-dimmed="true"')
      expect(pairTag(html, id)).toContain('opacity="0.22"')
    }
  })

  test('test_FabricMatrixView_activeVrfHighlight_overridesShardDimming', () => {
    const html = render(props({ selectedShardOverride: POD_2, fabricHighlightOverride: { kind: 'vrf', value: 'VRF-ALPHA' } }))
    // VRF-ALPHA lives on pod 1 and the lf-01/02 pair: the highlight wins over the pod 2 shard filter
    expect(pairTag(html, PAIR_L3)).not.toContain('data-dimmed')
    expect(pairTag(html, PAIR_L2)).toContain('opacity="0.22"')
    expect(pairTag(html, SINGLE)).toContain('opacity="0.22"')
    expect(openTag(html, 'data-matrix-shard', escape(POD_1))).toContain('data-shard-active="true"')
    expect(openTag(html, 'data-matrix-shard', escape(POD_1))).toContain('opacity="1"')
    expect(openTag(html, 'data-matrix-shard', escape(POD_2))).toContain('opacity="0.22"')
    expect(html.match(/data-shard-fan="[^"]+"/g)).toEqual([`data-shard-fan="${PAIR_L3}"`])
  })

  test('test_FabricMatrixView_longUppercaseVrfChips_fitTheirChip', () => {
    const ix = buildIndex()
    ix.vrfs = [
      vrf('VRFALPHA_PROD', ['blf-11', 'blf-12']),
      vrf('VRFBETA_PREPRODUCTION_SANDBOX', ['blf-11', 'blf-12']),
      vrf('VRFGAMMA_PROD', ['blf-11', 'blf-12']),
    ]
    const html = render(props({ fabricIndex: ix }))
    const chips = [...html.matchAll(/<g data-vrf-chip="([^"]+)"[^>]*><rect x="[^"]*" y="[^"]*" width="([\d.]+)"[^>]*><\/rect><text([^>]*)>([^<]*)<\/text>/g)]
    expect(chips.map((m) => m[1])).toEqual(['VRFALPHA_PROD', 'VRFBETA_PREPRODUCTION_SANDBOX', 'VRFGAMMA_PROD'])
    for (const [, name, chipW, attrs, text] of chips) {
      // Every label is held to the chip's inner width, so neighbours never run together
      const len = Number(attrs!.match(/textLength="([\d.]+)"/)?.[1])
      expect(len, name).toBeLessThanOrEqual(Number(chipW) - 8)
      expect(text!.length, name).toBeGreaterThan(0)
    }
    // A name too long to squeeze legibly is cut with an ellipsis; the aria label keeps it whole
    expect(chips[1]![4]).toMatch(/…$/)
    expect(html).toContain('aria-label="Highlight VRFBETA_PREPRODUCTION_SANDBOX"')
  })

  test('test_FabricMatrixView_allVrfsToggle_hasMouseHitTarget', () => {
    const html = render(props())
    const group = section(html, 'data-pod-vrfs', POD_1)
    // The label text ignores the pointer, so the group needs a rect that takes the click
    expect(group).toMatch(/^data-pod-vrfs="[^"]+"[^>]*role="button"[^>]*tabindex="0"/)
    expect(group).toMatch(/<rect[^>]*fill="transparent"/)
    expect(group.slice(0, group.indexOf('</g>'))).not.toMatch(/<rect[^>]*pointer-events="none"/)
  })

  test('test_FabricMatrixView_shardFans_drawnBeforeTheCards', () => {
    const html = render(props({ selectedShardOverride: POD_1 }))
    // Fans run under the cards: the shard and pair cards come after them in paint order
    expect(html.indexOf('data-shard-fans')).toBeGreaterThan(-1)
    expect(html.indexOf('data-shard-fans')).toBeLessThan(html.indexOf('data-matrix-shard='))
    expect(html.indexOf('data-shard-fans')).toBeLessThan(html.indexOf('data-vtep-pair='))
    // Dimmed cards are translucent: an opaque backing per card sits between the fans and the cards
    const backing = html.indexOf('data-card-backing')
    expect(backing).toBeGreaterThan(html.indexOf('data-shard-fans'))
    expect(backing).toBeLessThan(html.indexOf('data-matrix-shard='))
    expect(section(html, 'data-card-backing', '').match(/<rect[^>]*fill="#ffffff"/g)).toHaveLength(6)
  })

  test('test_FabricMatrixView_pairMatrixLabel_paintedOverTheFansWithABacking', () => {
    const html = render(props({ selectedShardOverride: POD_1 }))
    const label = html.indexOf('MLAG VTEP PAIR MATRIX')
    expect(label).toBeGreaterThan(html.indexOf('data-shard-fans'))
    expect(html.slice(0, label)).toMatch(/<rect data-label-bg=""[^>]*><\/rect><text [^>]*>$/)
  })

  test('test_FabricMatrixView_nonFabricSwitches_clickablePillsWhenExpanded', () => {
    // Collapsed by default: a toggle with the counts, no pills
    const closed = render(props())
    const drawer = section(closed, 'data-nonfabric-drawer', 'collapsed')
    expect(drawer).toContain('Non-Fabric / OOB &amp; Storage')
    expect(drawer).toMatch(/aria-expanded="false"[^>]*role="button"[^>]*tabindex="0"/)
    expect(drawer).not.toContain('data-node="oob-01"')
    // Expanded: every non-fabric switch is a button pill opening DevicePanel
    const open = render(props({ nonFabricOpenOverride: true }))
    const expanded = section(open, 'data-nonfabric-drawer', 'expanded')
    for (const id of ['oob-01', 'oob-02']) expect(expanded).toMatch(new RegExp(`data-node="${id}"[^>]*role="button"`))
    // The open drawer only adds rows under the matrix: no card moves
    const { boxes: a } = matrixLayout(fabricBreakdown(), false)
    const { boxes: b } = matrixLayout(fabricBreakdown(), true)
    for (const [k, r] of a) if (k !== 'note') expect(b.get(k), k).toEqual(r)
    expect([...b.keys()].filter((k) => k.startsWith('nf:'))).toEqual(['nf:oob-01', 'nf:oob-02'])
  })

  test('test_matrixLayout_manyNonFabricSwitchesFewPairs_drawerInsideBoundsAndNoRefit', () => {
    const nodes = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i + 1}`, name: `${prefix}-${i + 1}` }))
    const b = {
      wanPeers: nodes('core', 1),
      borderPods: [{ id: 'pod:0', glyphIds: ['blf-11', 'blf-12'] } as unknown as BorderPod],
      firewalls: [],
      spines: nodes('sp', 2),
      l3VtepPairs: [{ id: 'vtep:l3-0', isL3: true }] as MlagVtepPair[],
      l2VtepPairs: [{ id: 'vtep:l2-0', isL3: false }] as MlagVtepPair[],
      nonFabricDevices: nodes('oob', 12),
    } as unknown as FabricSiteBreakdown
    const shut = matrixLayout(b, false)
    const open = matrixLayout(b, true)
    const nf = [...open.boxes].filter(([k]) => k.startsWith('nf:'))
    expect(nf).toHaveLength(12)
    for (const [key, r] of nf) {
      expect(r.x >= open.bounds.x && r.x + r.w <= open.bounds.x + open.bounds.w && r.y + r.h <= open.bounds.y + open.bounds.h, key).toBe(true)
    }
    // The drawer stays as wide as the cards above it
    expect(open.bounds.w).toBe(shut.bounds.w)
    // The canvas fits the drawer-shut bounds either way: opening the drawer never rescales the matrix
    expect(open.fit).toEqual(shut.bounds)
    expect(shut.fit).toEqual(shut.bounds)
    const viewBox = (html: string) => html.match(/<svg [^>]*data-fabric-canvas=""[^>]*viewBox="([^"]+)"/)![1]!.split(' ').map(Number)
    const [openVb, shutVb] = [viewBox(render(props({ nonFabricOpenOverride: true }))), viewBox(render(props()))]
    // Same width and height: the matrix keeps its scale; the view only pans down to the opened drawer
    expect(openVb.slice(2)).toEqual(shutVb.slice(2))
    expect(openVb[0]).toBe(shutVb[0])
    expect(openVb[1]!).toBeGreaterThan(shutVb[1]!)
  })

  test('test_FabricMatrixView_liveRates_shardShowsWanRateNotUnlabelledSpineSumPeerRates', () => {
    const html = render(props({ telemetry: fabricTelemetry() }))
    const pod3 = section(html, 'data-matrix-shard', 'pod:blf-31+blf-32')
    // The Board's pod WAN rate, labelled; the unlabelled spine-facing riser sum is gone
    expect(pod3).toContain('WAN ↑2.0G ↓1.0G')
    expect(pod3).not.toContain('7.0G')
    expect(section(html, 'data-matrix-shard', POD_1)).not.toContain('↑')
    // WAN peer pills in the KPI card (20 px, no room for a line): the rate is in their label and tooltip
    expect(openTag(section(html, 'data-kpi', 'wan'), 'data-node', 'core-01')).toContain('WAN ↑2.0G ↓1.0G')
    expect(openTag(section(html, 'data-kpi', 'wan'), 'data-node', 'rt-01')).toContain('WAN ↑500M ↓500M')
    const boxes = (h: string) => (h.match(/<rect [^>]*>/g) ?? []).filter((r) => !r.includes('data-label-bg'))
    expect(boxes(html)).toEqual(boxes(render(props())))
  })

  test('test_FabricMatrixView_nullFabricIndex_rendersWithoutCrashing', () => {
    const html = render(props({ fabricIndex: null }))
    expect(html).toContain('data-fabric-view="matrix"')
    expect(html).not.toContain('data-matrix-shard=')
    expect(html).not.toContain('data-vtep-pair=')
    expect(section(html, 'data-kpi', 'vxlan')).toContain('No overlay data')
  })

  test('test_matrixLayout_largeSite_keepsCardsInsideBoundsWithBalancedRows', () => {
    const nodes = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i + 1}`, name: `${prefix}-${i + 1}` }))
    const site = (tone: 'ok' | 'crit') => {
      const pairs = (n: number, isL3: boolean) => Array.from({ length: n }, (_, i) => ({ id: `vtep:${isL3 ? 'l3' : 'l2'}-${i}`, isL3, bgpTone: tone }) as MlagVtepPair)
      return {
        wanPeers: nodes('core', 12),
        borderPods: Array.from({ length: 6 }, (_, i) => ({ id: `pod:${i}`, bgpEstablished: tone === 'ok' ? 8 : 2 }) as BorderPod),
        firewalls: nodes('fw', 7),
        spines: nodes('sp', 8),
        l3VtepPairs: pairs(30, true),
        l2VtepPairs: pairs(52, false),
      } as unknown as FabricSiteBreakdown
    }
    const { bounds, boxes } = matrixLayout(site('ok'))
    // 4 KPI cells + 27 member pills, 6 shards, 82 pairs, the note
    expect(boxes.size).toBe(4 + 27 + 6 + 82 + 1)
    for (const [key, r] of boxes) {
      expect(r.x >= bounds.x && r.y >= bounds.y && r.x + r.w <= bounds.x + bounds.w && r.y + r.h <= bounds.y + bounds.h, key).toBe(true)
    }
    // 82 pairs: perRow rows of at most 10, the column cap that best fills the (wide, 1100 x 760) reference frame
    const pairYs = [...boxes].filter(([k]) => k.startsWith('vtep:')).map(([, r]) => r.y)
    const pairRows = new Set(pairYs)
    expect(pairRows.size).toBe(9)
    for (const y of pairRows) expect(pairYs.filter((v) => v === y).length).toBeLessThanOrEqual(10)
    // Live counters and tones never move a card
    expect(matrixLayout(site('crit'))).toEqual(matrixLayout(site('ok')))
  })
})
