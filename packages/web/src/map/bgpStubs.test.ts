import { describe, expect, test } from 'vitest'
import type { BgpCategory, BgpExternalStub } from '@net3d/shared'
import {
  bgpCrossPopHighlight,
  bgpLiveSummary,
  bgpPillText,
  bgpStubVisual,
  computeBlockedAngles,
  escapeHtml,
  filterVisibleBgpStubs,
  findWidestGap,
  hudBlockedBoxes,
  layoutBgpStubs,
  resolveMapRightDock,
  sortStubsForPlacement,
  stubActiveErrorRate,
  stubCritOpticAlert,
  type ScreenPoint,
} from './bgpStubs'

function makeStub(overrides: Partial<BgpExternalStub> = {}): BgpExternalStub {
  return {
    id: 'ams:transit:1299',
    site: 'ams',
    category: 'transit',
    label: 'Arelion · AS1299',
    asn: 1299,
    asns: [1299],
    routers: ['ams-edge-1'],
    interfaces: ['ams-edge-1:et-0/0/1'],
    ipv4: { received: 241000, installed: 241000, sent: 120 },
    ipv6: null,
    sessionsUp: 1,
    sessionsTotal: 1,
    stale: false,
    scrubActive: false,
    live: null,
    links: [],
    exchanges: [],
    sessions: [],
    ...overrides,
  }
}

describe('filterVisibleBgpStubs and sortStubsForPlacement', () => {
  test('test_filterVisibleBgpStubs_excludes_hidden_categories', () => {
    const stubs = [
      makeStub({ id: 'a:transit:1299', category: 'transit' }),
      makeStub({ id: 'a:ixp:AMS-IX', category: 'ixp', asn: null, asns: [6777] }),
      makeStub({ id: 'a:pni:13335', category: 'pni', asn: 13335, asns: [13335] }),
      makeStub({ id: 'a:scrub:64400', category: 'scrub', asn: 64400, asns: [64400] }),
    ]
    const visible = filterVisibleBgpStubs(stubs, new Set<BgpCategory>(['ixp', 'pni']))
    expect(visible.map((s) => s.category)).toEqual(['transit', 'scrub'])
  })

  test('test_sortStubsForPlacement_prioritizes_active_scrub_then_transit_ixp_pni_standby', () => {
    const stubs = [
      makeStub({ id: 's:scrub:standby', category: 'scrub', scrubActive: false }),
      makeStub({ id: 's:pni:1', category: 'pni' }),
      makeStub({ id: 's:ixp:1', category: 'ixp' }),
      makeStub({ id: 's:transit:1', category: 'transit' }),
      makeStub({ id: 's:scrub:active', category: 'scrub', scrubActive: true }),
    ]
    const sorted = sortStubsForPlacement(stubs)
    expect(sorted.map((s) => s.id)).toEqual([
      's:scrub:active',
      's:transit:1',
      's:ixp:1',
      's:pni:1',
      's:scrub:standby',
    ])
  })
})

describe('findWidestGap and computeBlockedAngles', () => {
  test('test_findWidestGap_no_blocked_angles_returns_full_circle', () => {
    const gap = findWidestGap([])
    expect(gap.span).toBeCloseTo(Math.PI * 2)
  })

  test('test_findWidestGap_points_away_from_east_and_south_edges', () => {
    // Blocked East (0) and South (+PI/2) -> widest gap spans +PI/2 to 2*PI (midpoint = -3*PI/4, NW)
    const gap = findWidestGap([0, Math.PI / 2])
    expect(gap.span).toBeCloseTo(1.5 * Math.PI)
    expect(Math.cos(gap.center)).toBeLessThan(0) // Westward
    expect(Math.sin(gap.center)).toBeLessThan(0) // Northward
  })

  test('test_computeBlockedAngles_includes_incident_edges_and_nearby_sites', () => {
    const pts = new Map<string, ScreenPoint>([
      ['ory', { x: 200, y: 200 }],
      ['tls', { x: 180, y: 220 }], // ~28 px SW of ory (nearby!)
      ['ams', { x: 260, y: 40 }],  // 171 px away (connected by edge)
      ['far', { x: 700, y: 700 }], // far and unconnected
    ])
    const blocked = computeBlockedAngles(pts, [['ory', 'ams']], 120)
    // ory should have angles toward ams (edge) and tls (nearby), NOT toward far
    expect(blocked.get('ory')?.length).toBe(2)
    // tls has no edge, but ory is nearby -> 1 blocked angle
    expect(blocked.get('tls')?.length).toBe(1)
    expect(blocked.get('far')?.length).toBe(0)
  })
})

describe('layoutBgpStubs collision avoidance', () => {
  test('test_layoutBgpStubs_places_ory_and_tls_stubs_without_overlapping_boxes_or_sites', () => {
    // Simulate crowded Paris PoPs ory and tls ~22 px apart at Europe zoom
    const pts = new Map<string, ScreenPoint>([
      ['ory', { x: 300, y: 300 }],
      ['tls', { x: 284, y: 316 }],
      ['ams', { x: 360, y: 170 }],
      ['fra2', { x: 460, y: 270 }],
    ])
    const edges: [string, string][] = [
      ['ory', 'ams'],
      ['ory', 'fra2'],
      ['tls', 'fra2'],
      ['ams', 'fra2'],
    ]
    const stubs: BgpExternalStub[] = [
      makeStub({ id: 'ory:transit:1299', site: 'ory', label: 'Arelion · AS1299' }),
      makeStub({ id: 'ory:transit:2914', site: 'ory', label: 'NTT · AS2914', asn: 2914, asns: [2914] }),
      makeStub({ id: 'ory:ixp:FRANCE-IX', site: 'ory', category: 'ixp', label: 'France-IX', asn: null, asns: [51706], sessionsUp: 16, sessionsTotal: 16 }),
      makeStub({ id: 'tls:scrub:64400', site: 'tls', category: 'scrub', label: 'SCRUB-NET', asn: 64400, asns: [64400], scrubActive: true }),
      makeStub({ id: 'tls:transit:3356', site: 'tls', label: 'Lumen · AS3356', asn: 3356, asns: [3356] }),
      makeStub({ id: 'tls:ixp:FRANCE-IX', site: 'tls', category: 'ixp', label: 'France-IX', asn: null, asns: [51706], sessionsUp: 17, sessionsTotal: 17 }),
    ]

    const placed = layoutBgpStubs(stubs, pts, edges)
    expect(placed).toHaveLength(6)

    // Verify zero pairwise bounding-box overlaps across BOTH ory and tls pills
    for (let i = 0; i < placed.length; i++) {
      const a = placed[i]!.box
      for (let j = i + 1; j < placed.length; j++) {
        const b = placed[j]!.box
        const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
        expect(overlap, `${placed[i]!.stub.id} overlaps ${placed[j]!.stub.id}`).toBe(false)
      }
      // Verify no pill box overlaps any site marker circle
      for (const [, p] of pts) {
        const cx = Math.max(a.x, Math.min(p.x, a.x + a.w))
        const cy = Math.max(a.y, Math.min(p.y, a.y + a.h))
        const dist = Math.hypot(p.x - cx, p.y - cy)
        expect(dist).toBeGreaterThanOrEqual(10)
      }
    }
  })

  test('test_layoutBgpStubs_skips_stubs_whose_site_has_no_coordinates', () => {
    const pts = new Map<string, ScreenPoint>([['ams', { x: 100, y: 100 }]])
    const placed = layoutBgpStubs(
      [makeStub({ site: 'ams' }), makeStub({ id: 'missing:transit:1', site: 'unknown' })],
      pts,
      [],
    )
    expect(placed).toHaveLength(1)
    expect(placed[0]!.stub.site).toBe('ams')
  })

  test('test_layoutBgpStubs_avoids_hud_blocked_boxes_like_bottom_left_legend', () => {
    const pts = new Map<string, ScreenPoint>([['tls', { x: 380, y: 540 }]])
    const hud = hudBlockedBoxes(1280, 800)
    const stubs = [
      makeStub({ id: 'tls:ixp:FRANCE-IX', site: 'tls', category: 'ixp', label: 'France-IX', asn: null }),
      makeStub({ id: 'tls:scrub:64400', site: 'tls', category: 'scrub', label: 'SCRUB-NET', asn: 64400 }),
    ]
    const placed = layoutBgpStubs(stubs, pts, [], undefined, hud)
    expect(placed).toHaveLength(2)
    for (const p of placed) {
      for (const b of hud) {
        const overlap =
          p.box.x < b.x + b.w &&
          p.box.x + p.box.w > b.x &&
          p.box.y < b.y + b.h &&
          p.box.y + p.box.h > b.y
        expect(overlap, `${p.stub.id} overlaps HUD box ${b.key}`).toBe(false)
      }
    }
  })
})

describe('pill text, visual style, cross-PoP highlight, and HTML escaping', () => {
  test('test_bgpPillText_formats_transit_ixp_grouped_ixp_and_scrub_states', () => {
    expect(bgpPillText(makeStub())).toEqual({
      header: 'Arelion · AS1299',
      bandwidthLine: null,
      subline: '↓241k ↑120',
      utilPct: null,
    })

    const withLink = makeStub({
      live: { rxBps: 132_000_000, txBps: 1_820_000_000, capacityBps: 100_000_000_000, stale: false },
      links: [
        {
          router: 'ams-edge-1',
          interface: 'et-0/0/1',
          description: 'EXT:ISP:TELIA',
          operState: 'UP',
          adminState: 'UP',
          capacityBps: 100_000_000_000,
          rxBps: 132_000_000,
          txBps: 1_820_000_000,
          stale: false,
        },
      ],
    })
    const livePill = bgpPillText(withLink)
    expect(livePill.header).toBe('Arelion · AS1299')
    expect(livePill.bandwidthLine).toBe('↓132M ↑1.8G · 100G')
    expect(livePill.subline).toBe('et-0/0/1 · ↓241k ↑120')
    expect(livePill.utilPct).toBeCloseTo(1.82)

    // the same text as the circuit labels next to it; a missing rate is not a zero
    const rates = (rxBps: number | null, txBps: number | null) =>
      bgpPillText(makeStub({ live: { rxBps, txBps, capacityBps: 100_000_000_000, stale: false } })).bandwidthLine
    expect(rates(14_200_000_000, 0)).toBe('↓14G ↑0b · 100G')
    expect(rates(null, 14_200_000_000)).toBe('↓— ↑14G · 100G')

    const groupedIxp = makeStub({
      category: 'ixp',
      label: 'DE-CIX',
      asn: null,
      exchanges: [
        { name: 'DE-CIX-FRA', router: 'fra2-edge-2', ipv4: null, ipv6: null, sessionsUp: 2, sessionsTotal: 2 },
        { name: 'DE-CIX-HAM', router: 'fra2-edge-2', ipv4: null, ipv6: null, sessionsUp: 2, sessionsTotal: 2 },
      ],
      sessionsUp: 4,
      sessionsTotal: 4,
    })
    expect(bgpPillText(groupedIxp).header).toBe('DE-CIX · 2 IXs')

    const singleIxp = makeStub({
      category: 'ixp',
      label: 'France-IX',
      asn: null,
      sessionsUp: 15,
      sessionsTotal: 17,
    })
    expect(bgpPillText(singleIxp).header).toBe('France-IX · 15/17p')

    const standbyScrub = makeStub({
      category: 'scrub',
      label: 'SCRUB-NET',
      scrubActive: false,
      ipv4: { received: 0, installed: 0, sent: 0 },
      live: { rxBps: 0, txBps: 0, capacityBps: 10_000_000_000, stale: false },
      links: [
        {
          router: 'fra2-edge-1',
          interface: 'xe-0/1/7',
          description: 'EXT:ISP:SCRUB-NET',
          operState: 'UP',
          adminState: 'UP',
          capacityBps: 10_000_000_000,
          rxBps: 0,
          txBps: 0,
          stale: false,
        },
      ],
    })
    expect(bgpPillText(standbyScrub)).toEqual({
      header: 'SCRUB-NET',
      bandwidthLine: 'standby · 10G',
      subline: 'xe-0/1/7',
      utilPct: 0,
    })

    const activeScrub = makeStub({
      category: 'scrub',
      label: 'SCRUB-NET',
      scrubActive: true,
      live: { rxBps: 12_400_000_000, txBps: 800_000_000, capacityBps: 100_000_000_000, stale: false },
      ipv4: { received: 42, installed: 42, sent: 16 },
    })
    const activeText = bgpPillText(activeScrub)
    expect(activeText.header).toContain('SCRUB ACTIVE')
    expect(activeText.bandwidthLine).toContain('↓12G ↑800M · 100G')
    expect(activeText.subline).toContain('↓42 ↑16')
  })

  test('test_bgpStubVisual_distinguishes_categories_and_active_scrub_pulse', () => {
    const transit = bgpStubVisual(makeStub({ category: 'transit' }), { selected: false, dimmed: false, highlighted: false })
    const ixp = bgpStubVisual(makeStub({ category: 'ixp' }), { selected: false, dimmed: false, highlighted: false })
    const pni = bgpStubVisual(makeStub({ category: 'pni' }), { selected: false, dimmed: false, highlighted: false })
    const scrubStandby = bgpStubVisual(makeStub({ category: 'scrub', scrubActive: false }), { selected: false, dimmed: false, highlighted: false })
    const scrubActive = bgpStubVisual(makeStub({ category: 'scrub', scrubActive: true }), { selected: false, dimmed: false, highlighted: false })

    expect(transit.dashArray).toBeUndefined()
    expect(ixp.dashArray).toBeDefined()
    expect(pni.lineColor).not.toBe(transit.lineColor)
    expect(scrubStandby.pulse).toBe(false)
    expect(scrubStandby.dashArray).toBeDefined()
    expect(scrubActive.pulse).toBe(true)
    expect(scrubActive.lineColor).toBe('#ea580c')
    expect(scrubActive.bg).toBe('#ea580c')
    expect(scrubActive.lineWeight).toBeGreaterThan(transit.lineWeight)

    const dimmed = bgpStubVisual(makeStub(), { selected: false, dimmed: true, highlighted: false })
    expect(dimmed.opacity).toBeLessThan(0.5)
  })

  test('test_bgpCrossPopHighlight_highlights_matching_asn_across_pops_and_dims_others', () => {
    const amsLumen = makeStub({ id: 'ams:transit:3356', site: 'ams', asn: 3356, asns: [3356] })
    const tlsLumen = makeStub({ id: 'tls:transit:3356', site: 'tls', asn: 3356, asns: [3356] })
    const fraArelion = makeStub({ id: 'fra2:transit:1299', site: 'fra2', asn: 1299, asns: [1299] })

    expect(bgpCrossPopHighlight(null, fraArelion)).toBe('normal')
    expect(bgpCrossPopHighlight(amsLumen, amsLumen)).toBe('highlighted')
    expect(bgpCrossPopHighlight(amsLumen, tlsLumen)).toBe('highlighted')
    expect(bgpCrossPopHighlight(amsLumen, fraArelion)).toBe('dimmed')
  })

  test('test_bgpLiveSummary_and_escapeHtml', () => {
    expect(bgpLiveSummary(null)).toBe(null)
    expect(bgpLiveSummary({ rxBps: null, txBps: null, capacityBps: null, stale: false })).toBe(null)
    expect(bgpLiveSummary({ rxBps: 2_500_000_000, txBps: 500_000_000, capacityBps: 100_000_000_000, stale: false })).toContain('2.5 Gbps')
    expect(bgpLiveSummary({ rxBps: 2_500_000_000, txBps: 500_000_000, capacityBps: 100_000_000_000, stale: true })).toContain('stale')

    expect(escapeHtml('<img src=x onerror="alert(1)"> & \'ok\'')).toBe(
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;ok&#39;',
    )
  })

  // pins the escaper that now serves both the BGP stubs and the circuit end labels
  test('escapeHtml leaves no raw HTML metacharacter', () => {
    const out = escapeHtml(`<img src=x onerror="a('b')">&`)
    expect(out).not.toMatch(/[<>"']/)
    expect(out).toContain('&amp;')
  })

  test('test_bgpStubVisual_activeErrorRate_overridesWithPulsingOrangeAndPreservesIxpDash', () => {
    const errIxp = makeStub({
      category: 'ixp',
      links: [
        {
          router: 'fra2-edge-2',
          interface: 'et-0/0/1',
          description: 'EXT:IX:DE-CIX:100G',
          operState: 'UP',
          adminState: 'UP',
          capacityBps: 100e9,
          rxBps: 100e6,
          txBps: 100e6,
          stale: false,
          health: {
            rxPps: 10_000,
            txPps: 10_000,
            avgRxPktBytes: 500,
            avgTxPktBytes: 500,
            rxErrors: 1200,
            txErrors: 0,
            rxDiscards: 0,
            txDiscards: 0,
            rxErrorsRate: 4.5,
            txErrorsRate: 0.5,
            rxDiscardsRate: 0,
            txDiscardsRate: 0,
            carrierTransitions: 1,
            mtu: 1522,
            optic: null,
          },
        },
      ],
    })
    const v = bgpStubVisual(errIxp, { selected: false, dimmed: false, highlighted: false })
    expect(v.lineColor).toBe('#ea580c')
    expect(v.lineWeight).toBeGreaterThanOrEqual(4)
    expect(v.border).toBe('#ea580c')
    expect(v.bg).toBe('#fff7ed')
    expect(v.pulse).toBe(true)
    expect(v.dashArray).toBeDefined()
  })

  test('test_bgpStubVisual_bfdDownOrCritOptic_overridesWithPulsingOrange', () => {
    const bfdDownStub = makeStub({
      category: 'transit',
      links: [
        {
          router: 'fra2-edge-1',
          interface: 'et-0/0/2',
          description: 'EXT:ISP:COGENT',
          operState: 'UP',
          adminState: 'UP',
          capacityBps: 100e9,
          rxBps: 1e9,
          txBps: 1e9,
          stale: false,
          health: {
            rxPps: 10_000,
            txPps: 10_000,
            avgRxPktBytes: 500,
            avgTxPktBytes: 500,
            rxErrors: 0,
            txErrors: 0,
            rxDiscards: 0,
            txDiscards: 0,
            rxErrorsRate: 0,
            txErrorsRate: 0,
            rxDiscardsRate: 0,
            txDiscardsRate: 0,
            carrierTransitions: 0,
            mtu: 1514,
            optic: null,
            bfd: { state: 'DOWN', localDiag: null, failureTransitions: 1, lastFailureTime: null, protocols: ['BGP'], stale: false },
          },
        },
      ],
    })
    const vBfd = bgpStubVisual(bfdDownStub, { selected: false, dimmed: false, highlighted: false })
    expect(vBfd.lineColor).toBe('#ea580c')
    expect(vBfd.pulse).toBe(true)

    const opticStub = makeStub({
      category: 'transit',
      links: [
        {
          ...bfdDownStub.links[0]!,
          health: {
            ...bfdDownStub.links[0]!.health!,
            bfd: null,
            optic: {
              pmd: '100GBASE-LR4',
              vendorPart: null,
              lanes: 4,
              rxMinDbm: -14.5,
              rxMaxDbm: -14.0,
              txMinDbm: -1.0,
              txMaxDbm: -1.0,
              rxLos: false,
              txFault: false,
              alarms: ['rx-low-alarm'],
              severity: 'crit',
            },
          },
        },
      ],
    })
    const vOpt = bgpStubVisual(opticStub, { selected: false, dimmed: false, highlighted: false })
    expect(vOpt.lineColor).toBe('#ea580c')
    expect(vOpt.pulse).toBe(true)
  })

  test('test_bgpStubVisual_fcsOnlyAndCdrLolFault_overridesWithPulsingOrangeAndAvoidsDoubleCount', () => {
    const baseLink = {
      router: 'fra2-edge-1',
      interface: 'et-0/0/2',
      description: 'EXT:ISP:COGENT',
      operState: 'UP',
      adminState: 'UP',
      capacityBps: 100e9,
      rxBps: 1e9,
      txBps: 1e9,
      stale: false,
      health: {
        rxPps: 10_000,
        txPps: 10_000,
        avgRxPktBytes: 500,
        avgTxPktBytes: 500,
        rxErrors: 0,
        txErrors: 0,
        rxDiscards: 0,
        txDiscards: 0,
        rxErrorsRate: 0,
        txErrorsRate: 0,
        rxDiscardsRate: 0,
        txDiscardsRate: 0,
        carrierTransitions: 0,
        mtu: 1514,
        optic: null,
      },
    }

    const fcsOnlyStub = makeStub({
      category: 'transit',
      links: [{ ...baseLink, health: { ...baseLink.health, rxFcsErrorsRate: 2.0, txErrorsRate: 0.5 } }],
    })
    expect(stubActiveErrorRate(fcsOnlyStub)).toBeCloseTo(2.5, 5)
    const vFcs = bgpStubVisual(fcsOnlyStub, { selected: false, dimmed: false, highlighted: false })
    expect(vFcs.lineColor).toBe('#ea580c')
    expect(vFcs.pulse).toBe(true)

    const combinedStub = makeStub({
      category: 'transit',
      links: [
        {
          ...baseLink,
          health: { ...baseLink.health, rxErrorsRate: 4.0, rxFcsErrorsRate: 1.5, txErrorsRate: 0.5 },
        },
      ],
    })
    expect(stubActiveErrorRate(combinedStub)).toBeCloseTo(4.5, 5)

    const cdrStub = makeStub({
      category: 'pni',
      links: [
        {
          ...baseLink,
          health: {
            ...baseLink.health,
            optic: {
              pmd: '100GBASE-LR4',
              vendorPart: null,
              lanes: 4,
              rxMinDbm: -3,
              rxMaxDbm: -2,
              txMinDbm: 0,
              txMaxDbm: 1,
              rxLos: false,
              txFault: false,
              rxCdrLol: true,
              alarms: [],
              severity: 'crit',
            },
          },
        },
      ],
    })
    expect(stubCritOpticAlert(cdrStub)).toBe('CDR LOL')
    expect(bgpStubVisual(cdrStub, { selected: false, dimmed: false, highlighted: false }).lineColor).toBe('#ea580c')

    const faultStub = makeStub({
      category: 'pni',
      links: [
        {
          ...baseLink,
          health: {
            ...baseLink.health,
            optic: {
              ...cdrStub.links[0]!.health!.optic!,
              rxCdrLol: false,
              faultCondition: true,
            },
          },
        },
      ],
    })
    expect(stubCritOpticAlert(faultStub)).toBe('OPTIC FAULT')
    expect(bgpStubVisual(faultStub, { selected: false, dimmed: false, highlighted: false }).lineColor).toBe('#ea580c')
  })

  test('test_bgpStubVisual_downStub_overridesCategoryWithAlertCrimson', () => {
    const downTransit = makeStub({
      id: 'ams:transit:3356',
      sessionsUp: 0,
      sessionsTotal: 2,
      stale: false,
    })
    const activeScrub = makeStub({
      id: 'ams:scrub:64400',
      category: 'scrub',
      scrubActive: true,
    })
    const v = bgpStubVisual(downTransit, { selected: false, dimmed: false, highlighted: false })
    expect(v.lineColor).toBe('#dc2626')
    expect(v.pulse).toBe(true)
    expect(v.border).toBe('#dc2626')
    expect(sortStubsForPlacement([activeScrub, downTransit])[0]!.id).toBe('ams:transit:3356')
  })

  test('test_hudBlockedBoxes_withAlarmsPanelOpen_addsRightAlarmsKeepout', () => {
    const closed = hudBlockedBoxes(1440, 900)
    expect(closed.some((b) => b.key === 'hud:alarms')).toBe(false)

    const open = hudBlockedBoxes(1280, 720, { alarmsPanelOpen: true })
    const alarmsBox = open.find((b) => b.key === 'hud:alarms')
    const layersBox = open.find((b) => b.key === 'hud:layers')
    expect(alarmsBox).toBeDefined()
    expect(layersBox).toBeDefined()
    expect(alarmsBox!.y).toBeGreaterThanOrEqual(56)
    expect(alarmsBox!.x + alarmsBox!.w).toBe(1280)
    // Alarms panel keep-out must clear expanded LogicalLayers (with BGP chips) even at 720p
    expect(layersBox!.h).toBeGreaterThanOrEqual(296)
    expect(alarmsBox!.y + alarmsBox!.h).toBeLessThanOrEqual(layersBox!.y)
  })

  test('test_hudBlockedBoxes_mapViewToolbar_addsTopLeftKeepout', () => {
    // the view toolbar sits top-left under the top bar (lower with sign-in, taller when it wraps)
    const toolbarBox = hudBlockedBoxes(1280, 720).find((b) => b.key === 'hud:toolbar')
    expect(toolbarBox).toBeDefined()
    expect(toolbarBox!.x).toBe(0)
    expect(toolbarBox!.y).toBe(0)
    expect(toolbarBox!.y + toolbarBox!.h).toBeGreaterThanOrEqual(130)
    expect(toolbarBox!.w).toBeGreaterThanOrEqual(900)
  })

  test('test_hudBlockedBoxes_withBgpPanelOpen_addsRightExternalKeepout', () => {
    const closed = hudBlockedBoxes(1440, 900, { bgpPanelOpen: false })
    expect(closed.some((b) => b.key === 'hud:bgp-external')).toBe(false)

    const open = hudBlockedBoxes(1440, 900, { alarmsPanelOpen: true, bgpPanelOpen: true })
    const extBox = open.find((b) => b.key === 'hud:bgp-external')
    expect(extBox).toBeDefined()
    expect(extBox!.w).toBeGreaterThanOrEqual(360)
    expect(extBox!.x + extBox!.w).toBe(1440)
    expect(extBox!.y + extBox!.h).toBe(900)
  })

  test('test_hudBlockedBoxes_withBgpPanelOpen_startsAtTopOfRightDockAndReplacesAlarms', () => {
    const open = hudBlockedBoxes(1440, 1000, { alarmsPanelOpen: true, bgpPanelOpen: true })
    const extBox = open.find((b) => b.key === 'hud:bgp-external')
    expect(extBox).toBeDefined()
    expect(extBox!.y).toBe(98)
    expect(extBox!.y + extBox!.h).toBe(1000)
    expect(open.some((b) => b.key === 'hud:alarms')).toBe(false)
  })

  test('test_resolveMapRightDock_bgpVisibleWithStubs_replacesAlarmsWithBgpExternal', () => {
    expect(
      resolveMapRightDock({
        onMap: true,
        telemetryAvailable: true,
        drawerOpen: false,
        bgpVisible: false,
        hasBgpStubs: true,
      }),
    ).toBe('alarms')

    expect(
      resolveMapRightDock({
        onMap: true,
        telemetryAvailable: true,
        drawerOpen: false,
        bgpVisible: true,
        hasBgpStubs: true,
      }),
    ).toBe('bgp-external')

    expect(
      resolveMapRightDock({
        onMap: true,
        telemetryAvailable: true,
        drawerOpen: false,
        bgpVisible: true,
        hasBgpStubs: false,
      }),
    ).toBe('alarms')

    expect(
      resolveMapRightDock({
        onMap: true,
        telemetryAvailable: true,
        drawerOpen: true,
        bgpVisible: true,
        hasBgpStubs: true,
      }),
    ).toBe('none')

    expect(
      resolveMapRightDock({
        onMap: false,
        telemetryAvailable: true,
        drawerOpen: false,
        bgpVisible: true,
        hasBgpStubs: true,
      }),
    ).toBe('none')
  })
})
