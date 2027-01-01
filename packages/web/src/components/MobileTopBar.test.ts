import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import { MobileTopBar, formatMobileTitle } from './MobileTopBar'

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ authEnabled: false, user: null, expiresAt: null, logout: vi.fn() }),
  formatRemainingSession: () => null,
}))

vi.mock('./SourceSwitch', () => ({
  SourceSwitch: ({ compact }: { compact: boolean }) =>
    createElement('div', { 'data-source-switch': compact ? 'compact' : 'full' }),
}))

describe('MobileTopBar', () => {
  test('test_formatMobileTitle_mapSiteAndRack_formatsConciseHeading', () => {
    expect(formatMobileTitle('map', null, null)).toBe('net3d')
    expect(formatMobileTitle('site', 'AMS1', null)).toBe('AMS1')
    expect(formatMobileTitle('rack', 'AMS1', 'R01')).toBe('AMS1 / R01')
    expect(formatMobileTitle('rack', 'AMS1', null)).toBe('AMS1')
  })

  test('test_MobileTopBar_mapVsSite_rendersBackOnlyOffMapAndStatusDot', () => {
    const base = {
      liveActive: true,
      liveLabel: 'Live updates active',
      statusSummary: {
        overall: 'healthy' as const,
        checkedAt: '2026-08-19T00:00:00Z',
        sot: {
          backend: 'netbox' as const,
          reachable: true,
          version: '4.0',
          indexedSites: 4,
          totalSites: 4,
          indexedDevices: 40,
          napalmAvailable: true,
        },
        collector: {
          configured: true,
          reachable: true,
          version: '1.0',
          devicesLive: 10,
          devicesStale: 0,
          devicesUnknown: 0,
          devicesTotal: 10,
          healthLatencyMs: 5,
        },
        prometheus: { configured: false, powerTelemetryAvailable: false },
      },
      statusLoading: false,
      statusError: false,
      sitesMenuOpen: false,
      onToggleSitesMenu: vi.fn(),
      onBack: vi.fn(),
      onOpenSearch: vi.fn(),
      onOpenStatus: vi.fn(),
      onOpenHelp: vi.fn(),
    }

    const mapHtml = renderToStaticMarkup(
      createElement(MobileTopBar, { ...base, level: 'map', siteName: null, rackName: null }),
    )
    expect(mapHtml).toContain('☰')
    expect(mapHtml).toContain('net3d')
    expect(mapHtml).toContain('aria-label="Search sites and devices"')
    expect(mapHtml).toContain('aria-label="System and telemetry status: 10/10 live"')
    expect(mapHtml).toContain('data-source-switch="compact"')
    expect(mapHtml).not.toContain('aria-label="Back to map"')
    expect(mapHtml).not.toContain('aria-label="Back to site"')

    const siteHtml = renderToStaticMarkup(
      createElement(MobileTopBar, { ...base, level: 'site', siteName: 'AMS1', rackName: null }),
    )
    expect(siteHtml).toContain('aria-label="Back to map"')
    expect(siteHtml).toContain('AMS1')
    expect(siteHtml).not.toContain('data-source-switch')

    const rackHtml = renderToStaticMarkup(
      createElement(MobileTopBar, { ...base, level: 'rack', siteName: 'AMS1', rackName: 'R01' }),
    )
    expect(rackHtml).toContain('aria-label="Back to site"')
    expect(rackHtml).toContain('AMS1 / R01')
  })
})
