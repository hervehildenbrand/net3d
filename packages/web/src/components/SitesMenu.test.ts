import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { closeSitesMenuForMobile, groupSitesByRegion, menuSites, NO_REGION, SitesMenu } from './SitesMenu'
import type { Site } from '../hooks/useSites'
import { useAppStore } from '../store/useAppStore'
import { theme } from '../theme'

// React's renderToStaticMarkup invokes Zustand's getServerSnapshot (getInitialState),
// ignoring setState() mutations. Forward selectors to the live store state for SSR tests.
vi.mock('../store/useAppStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/useAppStore')>()
  const bound = Object.assign(
    <T,>(selector: (state: ReturnType<typeof actual.useAppStore.getState>) => T) =>
      selector(actual.useAppStore.getState()),
    actual.useAppStore,
  )
  return { ...actual, useAppStore: bound }
})

const makeSite = (name: string, region: string | null): Site => ({
  id: name,
  name,
  latitude: null,
  longitude: null,
  region,
  status: 'active',
  physicalAddress: null,
  facility: null,
  role: null,
  rackCount: null,
  deviceCount: null,
  hasActiveDevices: null,
})

describe('groupSitesByRegion', () => {
  test('groups by region with regions and sites sorted alphabetically', () => {
    const grouped = groupSitesByRegion([
      makeSite('zebra', 'emea'),
      makeSite('alpha', 'emea'),
      makeSite('beta', 'apac'),
    ])
    expect([...grouped.keys()]).toEqual(['apac', 'emea'])
    expect(grouped.get('emea')!.map((s) => s.name)).toEqual(['alpha', 'zebra'])
    expect(grouped.get('apac')!.map((s) => s.name)).toEqual(['beta'])
  })

  test('null region groups under NO_REGION, sorted last', () => {
    const grouped = groupSitesByRegion([
      makeSite('orphan', null),
      makeSite('sited', 'zz-region'),
    ])
    expect([...grouped.keys()]).toEqual(['zz-region', NO_REGION])
    expect(grouped.get(NO_REGION)!.map((s) => s.name)).toEqual(['orphan'])
  })

  test('empty input returns empty map', () => {
    expect(groupSitesByRegion([]).size).toBe(0)
  })
})

describe('menuSites', () => {
  test('test_menuSites_noActiveDevices_dropsSite', () => {
    const sites = [
      { ...makeSite('live', 'emea'), hasActiveDevices: true },
      { ...makeSite('empty', 'emea'), hasActiveDevices: false },
      makeSite('unknown', 'emea'), // flag lookup failed: keep it
    ]
    expect(menuSites(sites).map((s) => s.name)).toEqual(['live', 'unknown'])
  })
})

describe('SitesMenu hides sites without active devices', () => {
  const initialOpen = useAppStore.getState().sitesMenuOpen
  afterEach(() => useAppStore.setState({ sitesMenuOpen: initialOpen }))

  test('test_SitesMenu_regionWithOnlyInactiveSites_omitsRegionAndSites', () => {
    useAppStore.setState({ sitesMenuOpen: true })
    const html = renderToStaticMarkup(
      createElement(SitesMenu, {
        sites: [
          { ...makeSite('dc1', 'emea'), hasActiveDevices: true },
          { ...makeSite('mad', 'iberia'), hasActiveDevices: false },
        ],
      }),
    )
    expect(html).toContain('>dc1</div>')
    expect(html).not.toContain('mad')
    expect(html).not.toContain('iberia')
  })
})

type Rgba = [number, number, number, number]

function parseCssColor(raw: string): Rgba {
  const value = raw.trim().toLowerCase()
  const hex = value.match(/^#([0-9a-f]{6})$/)
  if (hex) {
    const n = parseInt(hex[1]!, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]
  }
  const rgba = value.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/)
  if (rgba) {
    return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), rgba[4] !== undefined ? Number(rgba[4]) : 1]
  }
  throw new Error(`Unsupported CSS color in contrast test: ${raw}`)
}

function compositeOver(fg: Rgba, backdropHex: string): [number, number, number] {
  const [r, g, b, a] = fg
  const [br, bg, bb] = parseCssColor(backdropHex)
  return [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)]
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const linearize = (c: number) => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
}

function contrastRatio(fgCss: string, bgCss: string, backdropHex = '#ffffff'): number {
  const bgRgb = compositeOver(parseCssColor(bgCss), backdropHex)
  const fgRgba = parseCssColor(fgCss)
  const fgRgb: [number, number, number] = [
    fgRgba[0] * fgRgba[3] + bgRgb[0] * (1 - fgRgba[3]),
    fgRgba[1] * fgRgba[3] + bgRgb[1] * (1 - fgRgba[3]),
    fgRgba[2] * fgRgba[3] + bgRgb[2] * (1 - fgRgba[3]),
  ]
  const l1 = relativeLuminance(fgRgb)
  const l2 = relativeLuminance(bgRgb)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function parseStyleAttr(tag: string): Record<string, string> {
  const match = tag.match(/style="([^"]*)"/)
  if (!match) throw new Error(`Missing style attribute on tag: ${tag}`)
  const styles: Record<string, string> = {}
  for (const decl of match[1]!.split(';')) {
    const idx = decl.indexOf(':')
    if (idx === -1) continue
    styles[decl.slice(0, idx).trim().toLowerCase()] = decl.slice(idx + 1).trim()
  }
  return styles
}

function divStylesByText(html: string, text: string): Record<string, string> {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = html.match(new RegExp(`<div\\b[^>]*>${escaped}</div>`))
  if (!match) throw new Error(`Could not find <div>${text}</div> in rendered markup`)
  return parseStyleAttr(match[0]!)
}

describe('SitesMenu groups strictly by region', () => {
  const initialOpen = useAppStore.getState().sitesMenuOpen
  afterEach(() => useAppStore.setState({ sitesMenuOpen: initialOpen }))

  test('test_SitesMenu_anySiteName_listedUnderItsRegionWithItsOwnName', () => {
    useAppStore.setState({ sitesMenuOpen: true })
    const sites = [makeSite('dc1', 'emea'), makeSite('ams1', 'emea'), makeSite('nyc1', 'amer')]
    const html = renderToStaticMarkup(createElement(SitesMenu, { sites }))
    const labels = [...html.matchAll(/<div\b[^>]*>([^<]+)<\/div>/g)].map((m) => m[1])
    expect(labels).toEqual(['amer', 'nyc1', 'emea', 'ams1', 'dc1'])
  })
})

describe('SitesMenu WCAG AA contrast', () => {
  const sampleSites: Site[] = [
    makeSite('dc1', 'emea'),
    makeSite('dc2', 'emea'),
    makeSite('ams1', 'emea'),
    makeSite('fra2', 'emea'),
  ]

  const initialOpen = useAppStore.getState().sitesMenuOpen
  const initialSelected = useAppStore.getState().selectedSiteName

  afterEach(() => {
    useAppStore.setState({ sitesMenuOpen: initialOpen, selectedSiteName: initialSelected })
  })

  test('test_SitesMenu_regionHeader_meetsWcagAaContrast', () => {
    useAppStore.setState({ sitesMenuOpen: true, selectedSiteName: null })
    const html = renderToStaticMarkup(createElement(SitesMenu, { sites: sampleSites }))

    const rootTag = html.match(/^<div\b[^>]*>/)?.[0]
    expect(rootTag).toBeDefined()
    const menuBg = parseStyleAttr(rootTag!).background!
    const regionColor = divStylesByText(html, 'emea').color!

    expect(contrastRatio(regionColor, menuBg, '#ffffff')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(regionColor, menuBg, theme.map.background)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(regionColor, menuBg, '#000000')).toBeGreaterThanOrEqual(4.5)
  })

  test('test_SitesMenu_selectedSiteRow_meetsWcagAaContrast', () => {
    useAppStore.setState({ sitesMenuOpen: true, selectedSiteName: 'fra2' })
    const htmlOutside = renderToStaticMarkup(createElement(SitesMenu, { sites: sampleSites }))
    const outsideStyles = divStylesByText(htmlOutside, 'fra2')
    expect(contrastRatio(outsideStyles.color!, outsideStyles.background!)).toBeGreaterThanOrEqual(4.5)

    useAppStore.setState({ sitesMenuOpen: true, selectedSiteName: 'dc1' })
    const htmlInside = renderToStaticMarkup(createElement(SitesMenu, { sites: sampleSites }))
    const insideStyles = divStylesByText(htmlInside, 'dc1')
    expect(contrastRatio(insideStyles.color!, insideStyles.background!)).toBeGreaterThanOrEqual(4.5)

  })

  test('test_SitesMenu_closeButton_meetsWcagAaContrast', () => {
    useAppStore.setState({ sitesMenuOpen: true, selectedSiteName: null })
    const html = renderToStaticMarkup(createElement(SitesMenu, { sites: sampleSites }))

    const rootTag = html.match(/^<div\b[^>]*>/)?.[0]
    const menuBg = parseStyleAttr(rootTag!).background!
    const closeBtn = html.match(/<button\b[^>]*aria-label="Hide sites menu"[^>]*>/)?.[0]
    expect(closeBtn).toBeDefined()
    const closeColor = parseStyleAttr(closeBtn!).color!

    expect(contrastRatio(closeColor, menuBg, '#ffffff')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(closeColor, menuBg, theme.map.background)).toBeGreaterThanOrEqual(4.5)
  })

  test('test_SitesMenu_contrastFix_preservesSharedThemeTokens', () => {
    // 26+ files (including 3D scene and map layers) depend on these exact values.
    expect(theme.text.muted).toBe('#94a3b8')
    expect(theme.hud.accent).toBe('#0891b2')
  })

  test('test_SitesMenu_collapsedToggle_hasAccessibleNameTitleAndButtonType', () => {
    useAppStore.setState({ sitesMenuOpen: false })
    const html = renderToStaticMarkup(createElement(SitesMenu, { sites: [] }))
    expect(html).toContain('type="button"')
    expect(html).toContain('aria-label="Show sites menu"')
    expect(html).toContain('title="Show sites menu"')
    expect(html).toContain('aria-expanded="false"')
  })

  test('test_SitesMenu_mobileOpen_rendersBackdropAndSlideOverWithoutPersistingClose', () => {
    useAppStore.setState({ sitesMenuOpen: false })
    expect(renderToStaticMarkup(createElement(SitesMenu, { sites: sampleSites, mobile: true }))).toBe('')

    useAppStore.setState({ sitesMenuOpen: true })
    const html = renderToStaticMarkup(createElement(SitesMenu, { sites: sampleSites, mobile: true }))
    expect(html).toContain('z-index:44')
    expect(html).toContain('z-index:45')
    expect(html).toContain('max-width:85vw')
    expect(html).toContain('background:#ffffff')
    expect(html).toContain('padding:10px 16px')

    const setItem = vi.fn()
    const prevStorage = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      value: { getItem: vi.fn(), setItem, removeItem: vi.fn() },
      configurable: true,
      writable: true,
    })
    try {
      const onClose = vi.fn()
      closeSitesMenuForMobile(useAppStore.getState().setSitesMenuOpen, onClose)
      expect(useAppStore.getState().sitesMenuOpen).toBe(false)
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(setItem).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: prevStorage,
        configurable: true,
        writable: true,
      })
    }
  })
})
