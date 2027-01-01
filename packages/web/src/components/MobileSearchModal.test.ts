import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type { Site } from '../hooks/useSites'
import type { DeviceIndexEntry } from '../lib/deviceSearch'
import { MobileSearchModal, filterMobileSites } from './MobileSearchModal'

const mkSite = (name: string, region: string | null): Site => ({
  id: `site-${name}`,
  name,
  latitude: 50,
  longitude: 5,
  region,
  status: 'active',
  physicalAddress: null,
  facility: null,
  role: 'compute',
  rackCount: 4,
  deviceCount: 12,
  hasActiveDevices: true,
})

const SITES: Site[] = [
  mkSite('FRA1', 'Europe'),
  mkSite('AMS1', 'Europe'),
  mkSite('NYC1', 'North America'),
  mkSite('TYO1', 'Asia'),
]

const DEVICES: DeviceIndexEntry[] = [
  {
    id: 'd1',
    name: 'ams1-core-01',
    siteName: 'AMS1',
    rackId: 'r1',
    rackName: 'R01',
    roleName: 'core',
    roleColor: 'dc2626',
    model: 'PTX10004',
  },
]

describe('MobileSearchModal', () => {
  test('test_filterMobileSites_matchesNameOrRegionAndSortsAlphabetically', () => {
    expect(filterMobileSites(SITES, '').map((s) => s.name)).toEqual(['AMS1', 'FRA1', 'NYC1', 'TYO1'])
    expect(filterMobileSites(SITES, 'europe').map((s) => s.name)).toEqual(['AMS1', 'FRA1'])
    expect(filterMobileSites(SITES, 'nyc').map((s) => s.name)).toEqual(['NYC1'])
    expect(filterMobileSites(SITES, '', 2).map((s) => s.name)).toEqual(['AMS1', 'FRA1'])
  })

  test('test_MobileSearchModal_openAndClosed_rendersUnifiedSectionsAnd16pxInput', () => {
    const baseProps = {
      sites: SITES,
      devices: DEVICES,
      indexedSites: 2,
      totalSites: 4,
      prewarmEnabled: true,
      deviceIndexLoading: false,
      deviceIndexError: false,
      onSelectSite: vi.fn(),
      onSelectDevice: vi.fn(),
      onClose: vi.fn(),
    }

    expect(renderToStaticMarkup(createElement(MobileSearchModal, { ...baseProps, open: false }))).toBe('')

    const html = renderToStaticMarkup(createElement(MobileSearchModal, { ...baseProps, open: true }))
    expect(html).toContain('role="dialog"')
    expect(html).toContain('net3d-mobile-input')
    expect(html).toContain('font-size:16px')
    expect(html).toContain('AMS1')
    expect(html).toContain('FRA1')
    expect(html).toContain('2/4')
    expect(html).toContain('Cancel')
  })
})
