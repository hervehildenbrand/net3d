import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import type { BorderPod, FabricSiteBreakdown, MlagVtepPair } from '../lib/fabricPlane'
import { SITES_MENU_WIDTH } from '../components/SitesMenu'
import { LAYERS_PANEL_CLEARANCE } from '../lib/logicalLayoutConstants'
import { fitView, scaleOf, type Box } from '../lib/viewBox'
import { ALT_FONT, ALT_VIEW_REF, FabricCanvasSvg, bestCols } from './FabricCanvasSvg'
import { DiagramZoomControls } from './DiagramZoomControls'
import { FabricMatrixView, matrixLayout } from './FabricMatrixView'
import { FabricSplitView, splitLayout } from './FabricSplitView'
import { FabricSwimlaneView, swimlaneLayout } from './FabricSwimlaneView'
import { fabricViewProps } from './fabricViewFixture'

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 }

const viewBoxOf = (html: string) =>
  (html.match(/<svg [^>]*data-fabric-canvas=""[^>]*viewBox="([^"]+)"/)?.[1] ?? '').split(' ').map(Number)

describe('FabricCanvasSvg', () => {
  test('test_FabricCanvasSvg_contentBox_rendersSvgViewBoxAndChildren', () => {
    const html = renderToStaticMarkup(
      createElement(FabricCanvasSvg, { content: { x: 0, y: 0, w: 400, h: 200 }, insets: NO_INSETS }, createElement('rect', { 'data-child': '' })),
    )
    const vb = viewBoxOf(html)
    expect(vb).toHaveLength(4)
    expect(vb.every(Number.isFinite)).toBe(true)
    // The whole content box is inside the fitted view
    expect(vb[0]!).toBeLessThanOrEqual(0)
    expect(vb[1]!).toBeLessThanOrEqual(0)
    expect(vb[0]! + vb[2]!).toBeGreaterThanOrEqual(400)
    expect(vb[1]! + vb[3]!).toBeGreaterThanOrEqual(200)
    expect(html).toContain('data-child=""')
    expect(html).not.toContain('data-fabric-tooltip')
    // A double-click refit must not select diagram text
    expect(html.match(/<svg [^>]*data-fabric-canvas=""[^>]*style="([^"]*)"/)?.[1]).toContain('user-select:none')
  })

  test('test_FabricCanvasSvg_revealBelowTheFit_pansToItAtTheSameScale', () => {
    const at = (reveal?: { x: number; y: number; w: number; h: number }) =>
      viewBoxOf(renderToStaticMarkup(createElement(FabricCanvasSvg, { content: { x: 0, y: 0, w: 400, h: 900 }, fit: { x: 0, y: 0, w: 400, h: 200 }, reveal, insets: NO_INSETS, children: null })))
    const shut = at()
    const open = at({ x: 0, y: 700, w: 400, h: 100 })
    // Same scale, panned down so the whole drawer is on screen
    expect(open.slice(2)).toEqual(shut.slice(2))
    expect(open[1]!).toBeGreaterThan(shut[1]!)
    expect(open[1]!).toBeLessThanOrEqual(700)
    expect(open[1]! + open[3]!).toBeGreaterThanOrEqual(800)
    // A box already in view moves nothing
    expect(at({ x: 0, y: 50, w: 400, h: 100 })).toEqual(shut)
  })

  test('test_FabricCanvasSvg_revealedDrawer_keepsCardsOutOfTheTopHudInset', () => {
    const render = (insets: typeof NO_INSETS, reveal?: Box) =>
      renderToStaticMarkup(createElement(FabricCanvasSvg, { content: { x: 0, y: 0, w: 400, h: 900 }, fit: { x: 0, y: 0, w: 400, h: 200 }, reveal, insets, children: null }))
    const style = (html: string) => html.match(/<svg [^>]*data-fabric-canvas=""[^>]*style="([^"]*)"/)?.[1] ?? ''
    const drawer = { x: 0, y: 700, w: 400, h: 100 }
    // A pan moves the upper cards up under the top-left HUD: the canvas draws nothing above its top inset
    expect(style(render({ top: 100, right: 0, bottom: 0, left: 0 }, drawer))).toContain('clip-path:inset(100px 0 0 0)')
    // The reveal uses the fit's insets: an inset taller than the window falls back to none for both
    const huge = { top: 5000, right: 0, bottom: 0, left: 0 }
    expect(viewBoxOf(render(huge, drawer))).toEqual(viewBoxOf(render(NO_INSETS, drawer)))
    expect(style(render(huge, drawer))).toContain('clip-path:inset(0px 0 0 0)')
  })

  test('test_FabricCanvasSvg_svg_isBlockSoThePageNeverScrolls', () => {
    // An inline svg of height 100% adds a 4 px descender gap under it: the document then scrolls
    const html = renderToStaticMarkup(createElement(FabricCanvasSvg, { content: { x: 0, y: 0, w: 400, h: 200 }, insets: NO_INSETS, children: null }))
    expect(html.match(/<svg [^>]*data-fabric-canvas=""[^>]*style="([^"]*)"/)?.[1]).toContain('display:block')
  })

  test('test_FabricCanvasSvg_tooltipRows_rendersFixedTooltipAndOverlay', () => {
    const html = renderToStaticMarkup(
      createElement(FabricCanvasSvg, {
        content: { x: 0, y: 0, w: 400, h: 200 },
        insets: NO_INSETS,
        tooltip: { x: 10, y: 20, rows: ['lf-01', 'BGP: 2/2 est'] },
        overlay: createElement('div', { 'data-overlay': '' }),
        children: null,
      }),
    )
    expect(html).toMatch(/data-fabric-tooltip=""[^>]*position:fixed/)
    expect(html).toContain('lf-01\nBGP: 2/2 est')
    expect(html).toContain('data-overlay=""')
  })

  test('test_FabricCanvasSvg_zeroSizedBounds_rendersFiniteViewBox', () => {
    const html = renderToStaticMarkup(
      createElement(FabricCanvasSvg, { content: { x: 0, y: 0, w: 0, h: 0 }, insets: { top: 280, right: 16, bottom: 16, left: 252 }, children: null }),
    )
    const vb = viewBoxOf(html)
    expect(vb).toHaveLength(4)
    expect(vb.every(Number.isFinite)).toBe(true)
    expect(vb[2]!).toBeGreaterThan(0)
  })
})

describe('alt view layouts fill the reference frame', () => {
  const nodes = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i + 1}`, name: `${prefix}-${i + 1}` }))
  // hall-a: the 10 L2+L3 pairs and 17 L2-only pairs; hall-b: the other 14
  const pairs = (n: number, isL3: boolean) =>
    Array.from({ length: n }, (_, i) => ({ id: `vtep:${isL3 ? 'l3' : 'l2'}-${i}`, isL3, location: isL3 || i < 17 ? 'hall-a' : 'hall-b', deviceIds: ['lf-a', 'lf-b'], shardIds: [] }) as unknown as MlagVtepPair)
  /** A 48-rack site: 5 WAN peers, 3 pods (6 border leafs), 7 firewalls, 2 spines, 41 VTEP pairs in 2 halls, 128 non-fabric switches. */
  const site = {
    wanPeers: nodes('rt', 5),
    borderPods: Array.from({ length: 3 }, (_, i) => ({ id: `pod:${i}`, glyphIds: ['blf-a', 'blf-b'] }) as unknown as BorderPod),
    firewalls: nodes('fw', 7),
    spines: nodes('sp', 2),
    l3VtepPairs: pairs(10, true),
    l2VtepPairs: pairs(31, false),
    nonFabricRackCount: 5,
    nonFabricDevices: nodes('oob', 128),
  } as unknown as FabricSiteBreakdown
  const scale = (b: Box) => Math.min(ALT_VIEW_REF.w / b.w, ALT_VIEW_REF.h / b.h)

  test('test_bestCols_picksTheBestFillTiesKeepFewer', () => {
    // A square card grid of n=12 in a ~1.3 frame: 4 columns (3 rows) beats 3 or 6
    const grid = (c: number) => ({ x: 0, y: 0, w: c * 100, h: Math.ceil(12 / c) * 100 })
    expect(bestCols(2, 8, grid)).toBe(4)
    expect(bestCols(5, 5, grid)).toBe(5)
    expect(bestCols(2, 8, () => ({ x: 0, y: 0, w: 10, h: 10 }))).toBe(2)
  })

  /** The worst real frame at 1600 x 1000: sites menu open, the auth user menu (+40 top) and layout editing (60 bottom). */
  const VIEWPORT = { w: 1600, h: 1000 }
  const WORST = { top: 140 + 40, right: LAYERS_PANEL_CLEARANCE, bottom: 60, left: SITES_MENU_WIDTH + 16 + 8 }
  /** Screen px of a `font`-unit label once `content` is auto-fitted into the worst frame. */
  const px = (font: number, content: Box) => font * scaleOf(fitView(content, VIEWPORT, WORST), VIEWPORT)

  test('test_ALT_VIEW_REF_isTheWorstRealFrame', () => {
    expect(ALT_VIEW_REF).toEqual({ w: VIEWPORT.w - WORST.left - WORST.right, h: VIEWPORT.h - WORST.top - WORST.bottom })
  })

  test('test_altLayouts_fortyOnePairSite_worstFrame_mainLabelsTenPxSecondaryEightPx', () => {
    const fits: [string, Box][] = [
      ['split by role', splitLayout(site, 'role', false).bounds],
      ['split by hall', splitLayout(site, 'hall', false).bounds],
      ['matrix', matrixLayout(site).bounds],
      ['swimlanes', swimlaneLayout(site, false).bounds],
    ]
    for (const [name, fit] of fits) {
      expect(px(ALT_FONT.main, fit), name).toBeGreaterThanOrEqual(10)
      expect(px(ALT_FONT.sub, fit), name).toBeGreaterThanOrEqual(8)
    }
    // Opening the drawer/footer keeps the pair columns: no reflow of the cards above it
    const xs = (m: Map<string, Box>) => [...m].filter(([k]) => k.startsWith('vtep:')).map(([k, r]) => `${k}@${r.x},${r.y}`)
    expect(xs(splitLayout(site, 'role', true).boxes)).toEqual(xs(splitLayout(site, 'role', false).boxes))
    expect(xs(swimlaneLayout(site, true).boxes)).toEqual(xs(swimlaneLayout(site, false).boxes))
  })

  test('test_altLayouts_openDrawer_fitsTheShutLayoutAndKeepsSwitchesInBounds', () => {
    const layouts: [string, (open: boolean) => { bounds: Box; fit: Box; boxes: Map<string, Box> }][] = [
      ['split', (open) => splitLayout(site, 'role', open)],
      ['matrix', (open) => matrixLayout(site, open)],
      ['swimlanes', (open) => swimlaneLayout(site, open)],
    ]
    for (const [name, at] of layouts) {
      const shut = at(false)
      const open = at(true)
      // Opening the drawer of 128 switches never shrinks the cards: the canvas fits the shut layout
      expect(open.fit, name).toEqual(shut.bounds)
      expect(px(ALT_FONT.main, open.fit), name).toBeGreaterThanOrEqual(10)
      const nf = [...open.boxes].filter(([k]) => k.startsWith('nf:'))
      expect(nf, name).toHaveLength(128)
      const { bounds: o } = open
      for (const [key, r] of nf) expect(r.x >= o.x && r.y >= o.y && r.x + r.w <= o.x + o.w && r.y + r.h <= o.y + o.h, `${name} ${key}`).toBe(true)
    }
    // The canvas auto-fit frames `fit`, not the (taller) content
    const viewBoxOf2 = (fit?: Box) =>
      viewBoxOf(renderToStaticMarkup(createElement(FabricCanvasSvg, { content: { x: 0, y: 0, w: 400, h: 900 }, ...(fit ? { fit } : {}), insets: NO_INSETS, children: null })))
    expect(viewBoxOf2({ x: 0, y: 0, w: 400, h: 200 })).toEqual(viewBoxOf(renderToStaticMarkup(createElement(FabricCanvasSvg, { content: { x: 0, y: 0, w: 400, h: 200 }, insets: NO_INSETS, children: null }))))
    expect(viewBoxOf2()).not.toEqual(viewBoxOf2({ x: 0, y: 0, w: 400, h: 200 }))
  })

  test('test_altViews_labelFonts_mainLabelsAtMainSizeNothingUnderSub', () => {
    const fontOf = (html: string, text: string) => Number(html.match(new RegExp(`font-size="([\\d.]+)"[^>]*>[^<]*${text}`))?.[1])
    const views = [
      ['split', renderToStaticMarkup(createElement(FabricSplitView, fabricViewProps())), ['L2\\+L3 VTEP Leafs', 'POD · ', 'VXLAN OVERLAY FABRIC', 'R-01']],
      ['matrix', renderToStaticMarkup(createElement(FabricMatrixView, fabricViewProps())), ['POD · ', '2 RRs', 'lf-01 / lf-02']],
      ['swimlanes', renderToStaticMarkup(createElement(FabricSwimlaneView, fabricViewProps())), ['WAN CORE', 'ACCESS RACKS', 'POD · ', 'Hall hall-a', 'R-01']],
    ] as const
    for (const [name, html, mains] of views) {
      const sizes = [...html.matchAll(/<text [^>]*font-size="([\d.]+)"/g)].map((m) => Number(m[1]))
      expect(sizes.length, name).toBeGreaterThan(20)
      expect(Math.min(...sizes), name).toBeGreaterThanOrEqual(ALT_FONT.sub)
      // Every switch name (pill) and the main headings render at the main size
      const pillSizes = [...html.matchAll(/data-node="[^"]+"[^>]*><rect [^>]*><\/rect><text [^>]*font-size="([\d.]+)"/g)].map((m) => Number(m[1]))
      expect(pillSizes.length, name).toBeGreaterThan(10)
      expect(Math.min(...pillSizes), name).toBe(ALT_FONT.main)
      for (const text of mains) expect(fontOf(html, text), `${name}: ${text}`).toBeGreaterThanOrEqual(ALT_FONT.main)
    }
  })

  test('test_DiagramZoomControls_rendersAccessibleTouchButtons', () => {
    const html = renderToStaticMarkup(
      createElement(DiagramZoomControls, {
        onZoomIn: () => {},
        onZoomOut: () => {},
        onFit: () => {},
      }),
    )
    expect(html).toContain('aria-label="Zoom in"')
    expect(html).toContain('aria-label="Zoom out"')
    expect(html).toContain('aria-label="Fit diagram"')
    expect(html).toContain('width:40px')
    expect(html).toContain('height:40px')
    expect(html).toContain('safe-area-inset-bottom')
  })
})
