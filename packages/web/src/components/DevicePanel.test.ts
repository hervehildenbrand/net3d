import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, test, vi } from 'vitest'
import type { CircuitGroup, SiteTelemetry } from '@net3d/shared'
import {
  buildPortNeighborNavMap,
  DevicePanel,
  DEVICE_PANEL_HEADER_STYLE,
  formatDevicePosition,
  lldpPortMismatchLabel,
  MemoDeviceAlarmsSection,
  MemoDeviceBgpSection,
  MemoDeviceEvpnSection,
  MemoDeviceForwardingSection,
  MemoDeviceLiveFactsSection,
  MemoDeviceLiveHardwareSection,
  MemoDeviceNtpSection,
  MemoDevicePipelineSection,
  MemoDeviceQoSSection,
  MemoDeviceResourcesSection,
  MemoDeviceVxlanSection,
  resolvePortNeighborNavigation,
} from './DevicePanel'
import { nextMobileSiteSheetState, resolveSelectedSiteDevice, resolveSiteHudRightOffset, SITE_STATUS_LINE_STYLE } from './SiteWorkspace'
import { SitesMenu } from './SitesMenu'
import { LinkDetailPanel } from './LinkDetailPanel'
import { BgpDetailPanel } from './BgpDetailPanel'
import { MapAlarmsPanel } from './MapAlarmsPanel'
import { DeviceSearch } from './DeviceSearch'
import { SiteSearch } from './SiteSearch'
import { StatusPage } from './StatusPage'
import { resolveSelectedSiteDcLink, summarizeSiteTelemetry } from '../lib/siteTelemetry'

const REACT_MEMO_TYPE = Symbol.for('react.memo')

describe('panel memoization and selectedLink stability', () => {
  test('test_deviceLiveHardwareSection_2sTelemetryParentUpdate_skipsRerenderWhenLiveDeviceUnchanged', () => {
    // All 11 15s/30s gNMI DevicePanel sub-sections must be wrapped in React.memo so 2s interface polls bail out
    for (const Comp of [
      MemoDeviceAlarmsSection,
      MemoDeviceLiveFactsSection,
      MemoDeviceLiveHardwareSection,
      MemoDeviceResourcesSection,
      MemoDeviceNtpSection,
      MemoDeviceQoSSection,
      MemoDevicePipelineSection,
      MemoDeviceForwardingSection,
      MemoDeviceBgpSection,
      MemoDeviceEvpnSection,
      MemoDeviceVxlanSection,
    ]) {
      expect((Comp as unknown as { $$typeof?: symbol }).$$typeof).toBe(REACT_MEMO_TYPE)
    }

    // Heavy top-level panels must also carry React.memo boundaries
    for (const Comp of [
      StatusPage,
      SitesMenu,
      LinkDetailPanel,
      BgpDetailPanel,
      MapAlarmsPanel,
      DeviceSearch,
      SiteSearch,
    ]) {
      expect((Comp as unknown as { $$typeof?: symbol }).$$typeof).toBe(REACT_MEMO_TYPE)
    }
  })

  test('test_selectedLinkInSiteView_2sInternalTelemetryUpdate_preservesReferenceWhenCircuitUnchanged', () => {
    const groups: CircuitGroup[] = [
      {
        siteA: 'ams1',
        siteZ: 'fra1',
        count: 1,
        circuitIds: ['CID-1'],
        maxCommitRate: 100_000_000,
        circuits: [
          {
            id: 'c1',
            cid: 'CID-1',
            provider: 'Carrier',
            siteA: 'ams1',
            siteZ: 'fra1',
            commitRate: 100_000_000,
            status: 'active',
            description: null,
          },
        ],
      },
    ]

    const resolved1 = resolveSelectedSiteDcLink('ams1', groups, null, 'dc:fra1')
    expect(resolved1).not.toBeNull()
    expect(resolved1!.siteA).toBe('ams1')
    expect(resolved1!.siteZ).toBe('fra1')

    // Even when 2s site interface telemetry changes, resolveSelectedSiteDcLink has no dependency on it
    // and preserves the previous ArcLine reference when the circuit link is unchanged.
    const poll1: SiteTelemetry = {
      devices: { 'ams1-r1': { 'et-0/0/0': { rxBps: 1e9, txBps: 1e9, capacityBps: 100e9, stale: false } } },
    }
    const poll2: SiteTelemetry = {
      devices: { 'ams1-r1': { 'et-0/0/0': { rxBps: 9e9, txBps: 9e9, capacityBps: 100e9, stale: false } } },
    }
    const sum1 = summarizeSiteTelemetry({
      siteName: 'ams1',
      sites: [],
      racks: [],
      cables: [],
      lldpSegments: [],
      circuitGroups: groups,
      telemetry: poll1,
    })
    const sum2 = summarizeSiteTelemetry({
      siteName: 'ams1',
      sites: [],
      racks: [],
      cables: [],
      lldpSegments: [],
      circuitGroups: groups,
      telemetry: poll2,
    })
    // Confirm the baseline problem: summarizeSiteTelemetry builds fresh arcLine objects per 2s poll
    expect(sum1.dcLinks[0]!.arcLine).not.toBe(sum2.dcLinks[0]!.arcLine)
    // Whereas resolveSelectedSiteDcLink returns an identical ArcLine and preserves reference when cached
    const resolved2 = resolveSelectedSiteDcLink('ams1', groups, null, 'dc:fra1', resolved1)
    expect(resolved2).toBe(resolved1)
    expect(resolved1!.key).toBe(sum1.dcLinks[0]!.arcLine.key)
  })
})

describe('DevicePanel position formatting', () => {
  test('test_DevicePanel_zeroUConsoleServer_rendersZeroURearPosition', () => {
    expect(
      formatDevicePosition({ position: null, face: 'REAR', isFullDepth: false, roleName: 'console_server' }),
    ).toBe('0U · rear (unpositioned)')
    expect(
      formatDevicePosition({ position: null, face: null, isFullDepth: false, roleName: 'console_server' }),
    ).toBe('0U · rear (unpositioned)')
    expect(
      formatDevicePosition({ position: null, face: 'REAR', isFullDepth: false, roleName: 'pdu' }),
    ).toBe('unpositioned')
    expect(
      formatDevicePosition({ position: 41, face: 'REAR', isFullDepth: false, roleName: 'switch_tor_oob' }),
    ).toBe('U41 · rear')
  })

  test('test_DevicePanel_unrackedConsoleServer_rendersPlainUnpositioned', () => {
    expect(
      formatDevicePosition({ position: null, face: null, isFullDepth: false, roleName: 'console_server' }, false),
    ).toBe('unpositioned')
  })
})

describe('Port allocation peer navigation', () => {
  test('test_resolvePortNeighborNavigation_otherRackDevice_returnsDeviceFocusTarget', () => {
    const detail = {
      racks: [
        { id: 'r-0501', name: '0501', devices: [{ id: 'd1', name: 'ams-core-1' }] },
        { id: 'r-0601', name: '0601', devices: [{ id: 'd2', name: 'ams-core-2' }] },
      ],
      unrackedDevices: [{ id: 'd3', name: 'ams-oob-1' }],
    }
    expect(resolvePortNeighborNavigation({ remoteDeviceName: 'ams-core-2', remoteRackName: '0601' }, 'ams', detail)).toEqual({
      kind: 'device',
      target: { siteName: 'ams', rackId: 'r-0601', deviceId: 'd2' },
    })
    expect(resolvePortNeighborNavigation({ remoteDeviceName: 'ams-oob-1', remoteRackName: null }, 'ams', detail)).toEqual({
      kind: 'device',
      target: { siteName: 'ams', rackId: '', deviceId: 'd3' },
    })
    expect(resolvePortNeighborNavigation({ remoteDeviceName: 'unknown-dev', remoteRackName: '0601' }, 'ams', detail)).toEqual({
      kind: 'rack',
      rackId: 'r-0601',
    })
    expect(resolvePortNeighborNavigation({ remoteDeviceName: 'ext-peer', remoteRackName: null }, 'ams', detail)).toBeNull()
    expect(resolvePortNeighborNavigation({ remoteDeviceName: 'ams-core-2', remoteRackName: '0601' }, null, detail)).toBeNull()
  })

  test('test_devicePanelHeaderAndSiteHudRightOffset_preventClippingAndScrollOut', () => {
    expect(DEVICE_PANEL_HEADER_STYLE.position).toBe('sticky')
    expect(DEVICE_PANEL_HEADER_STYLE.top).toBe(0)
    expect(DEVICE_PANEL_HEADER_STYLE.background).toBe('#ffffff')
    expect(
      resolveSiteHudRightOffset({
        hasDetailDrawer: false,
        hasDevicePanel: true,
        showRackPanel: false,
        showSitePanel: false,
        showLogicalLayers: false,
      }),
    ).toBe(396)
    expect(
      resolveSiteHudRightOffset({
        hasDetailDrawer: false,
        hasDevicePanel: false,
        showRackPanel: true,
        showSitePanel: false,
        showLogicalLayers: false,
      }),
    ).toBe(344)
    expect(
      resolveSiteHudRightOffset({
        hasDetailDrawer: false,
        hasDevicePanel: false,
        showRackPanel: false,
        showSitePanel: false,
        showLogicalLayers: false,
      }),
    ).toBe(16)
  })

  test('test_buildPortNeighborNavMap_preindexesAllPeersAndSuppressesSelfLoop', () => {
    const detail = {
      racks: [
        { id: 'r-0501', name: '0501', devices: [{ id: 'd1', name: 'ams-core-1' }] },
        { id: 'r-0601', name: '0601', devices: [{ id: 'd2', name: 'ams-core-2' }] },
      ],
      unrackedDevices: [{ id: 'd3', name: 'ams-oob-1' }],
    }
    const nav = buildPortNeighborNavMap(
      [
        { cableId: 'c-self', remoteDeviceName: 'ams-core-1', remoteRackName: '0501' },
        { cableId: 'c-dev', remoteDeviceName: 'ams-core-2', remoteRackName: '0601' },
        { cableId: 'c-unracked', remoteDeviceName: 'ams-oob-1', remoteRackName: null },
        { cableId: 'c-rack', remoteDeviceName: 'unknown-dev', remoteRackName: '0601' },
        { cableId: 'c-ext', remoteDeviceName: 'ext-peer', remoteRackName: null },
      ],
      'ams-core-1',
      'ams',
      detail,
    )
    expect(nav.get('c-self')).toBeNull()
    expect(nav.get('c-dev')).toEqual({ kind: 'device', target: { siteName: 'ams', rackId: 'r-0601', deviceId: 'd2' } })
    expect(nav.get('c-unracked')).toEqual({ kind: 'device', target: { siteName: 'ams', rackId: '', deviceId: 'd3' } })
    expect(nav.get('c-rack')).toEqual({ kind: 'rack', rackId: 'r-0601' })
    expect(nav.get('c-ext')).toBeNull()
    expect(buildPortNeighborNavMap([], 'ams-core-1', null, detail).size).toBe(0)
  })

  test('test_siteWorkspace_statusLineShrinkWrapsAndRackLevelNeverSearchesOtherRacks', () => {
    expect(SITE_STATUS_LINE_STYLE.display).toBe('inline-block')
    expect(SITE_STATUS_LINE_STYLE.maxWidth).toBe('100%')
    expect(SITE_STATUS_LINE_STYLE.pointerEvents).toBe('auto')

    const dev = (id: string, name: string) => ({
      id,
      name,
      position: 1,
      face: 'front',
      roleName: 'switch',
      roleColor: '#3b82f6',
      uHeight: 1,
      model: 'QFX',
      manufacturer: 'Juniper',
      isFullDepth: true,
      status: 'active',
    })
    const detail = {
      racks: [
        { id: 'r-0501', name: '0501', uHeight: 42, location: null, devices: [dev('d1', 'dev-1')] },
        { id: 'r-0601', name: '0601', uHeight: 42, location: null, devices: [dev('d2', 'dev-2')] },
      ],
      cables: [],
    }

    // In rack view, even if viewMode is still 'logical', never resolve a device from another rack
    expect(resolveSelectedSiteDevice(detail, 'rack', 'logical', 'r-0601', 'd1')).toBeUndefined()
    expect(resolveSelectedSiteDevice(detail, 'rack', 'logical', 'r-0601', 'd2')?.device.id).toBe('d2')
    // In logical site view, searching across all racks still works
    expect(resolveSelectedSiteDevice(detail, 'site', 'logical', null, 'd1')?.device.id).toBe('d1')
  })

  test('test_DevicePanel_mobileMode_rendersFullWidthWithoutRightDrawer', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(DevicePanel, {
          device: {
            id: 'd1',
            name: 'ams-leaf-01',
            roleName: 'switch_leaf',
            roleColor: '2563eb',
            manufacturer: 'Arista',
            model: 'DCS-7050SX3',
            position: 40,
            face: 'FRONT',
            uHeight: 1,
            isFullDepth: true,
            status: 'active',
          },
          cables: [],
          napalmAvailable: false,
          onClose: vi.fn(),
          mobile: true,
        }),
      ),
    )
    const rootTag = html.match(/^<div\b[^>]*>/)?.[0] ?? ''
    expect(rootTag).toContain('width:100%')
    expect(rootTag).not.toContain('width:380px')
    expect(rootTag).not.toContain('position:absolute')
    expect(rootTag).not.toContain('right:0')
    expect(html).not.toContain('aria-label="Close device inspector"')
    expect(html).toContain('ams-leaf-01')
  })

  test('test_nextMobileSiteSheetState_selectCloseAndBackTransitions', () => {
    const withLegendAndOverview = {
      siteOverviewOpen: true,
      rackOverviewOpen: false,
      legendOpen: true,
      layersOpen: true,
    }
    // Selecting a detail closes blocking Legend and Layers so the detail sheet surfaces immediately
    expect(nextMobileSiteSheetState(withLegendAndOverview, 'select-detail')).toEqual({
      siteOverviewOpen: true,
      rackOverviewOpen: false,
      legendOpen: false,
      layersOpen: false,
    })
    // Pressing X Close clears overview too so closing detail never re-opens Overview or Layers
    expect(nextMobileSiteSheetState(withLegendAndOverview, 'close-detail')).toEqual({
      siteOverviewOpen: false,
      rackOverviewOpen: false,
      legendOpen: false,
      layersOpen: false,
    })
    // Explicit back actions reopen the target overview only
    expect(nextMobileSiteSheetState(withLegendAndOverview, 'back-to-site-overview')).toEqual({
      siteOverviewOpen: true,
      rackOverviewOpen: false,
      legendOpen: false,
      layersOpen: false,
    })
    expect(nextMobileSiteSheetState(withLegendAndOverview, 'back-to-rack-overview')).toEqual({
      siteOverviewOpen: false,
      rackOverviewOpen: true,
      legendOpen: false,
      layersOpen: false,
    })
  })

  test('test_lldpPortMismatchLabel_fqdnNeighbour_showsShortNameAndBothPorts', () => {
    expect(
      lldpPortMismatchLabel({
        cableId: 'f1',
        localInterface: 'Ethernet49',
        neighbor: 'sp1.example.net',
        neighborPort: 'Ethernet8',
        documentedPort: 'Ethernet7',
      }),
    ).toBe('sees sp1:Ethernet8, documented port Ethernet7')
  })
})
