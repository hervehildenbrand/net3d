import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type { LinkOpticSummary } from '@net3d/shared'
import type { SiteCable, SiteDevice } from '../hooks/useSiteDetail'
import { deviceOpticsQueryOptions } from '../hooks/useDeviceOptics'
import { DevicePanel, mergeRetainedAdminStates, rankOpticEntries } from './DevicePanel'

const DEVICE: SiteDevice = {
  id: '1',
  name: 'sof-leaf-1',
  position: 10,
  face: 'front',
  roleName: 'Leaf',
  roleColor: '3b82f6',
  uHeight: 1,
  model: 'DCS-7050SX3-48YC8',
  manufacturer: 'Arista',
  isFullDepth: true,
  status: 'active',
  serial: null,
  assetTag: null,
  description: null,
  platform: 'arista_eos',
  primaryIp: null,
  oobIp: null,
}

const CABLES: SiteCable[] = [
  {
    id: 'c1',
    type: 'smf',
    color: '3b82f6',
    status: 'connected',
    a: {
      kind: 'device',
      deviceName: 'sof-leaf-1',
      name: 'ethernet49',
      termType: 'interface',
      rackName: 'R1',
      ifaceType: '100gbase-x-qsfp28',
      pairedPort: null,
    },
    b: {
      kind: 'device',
      deviceName: 'sof-spine-1',
      name: 'Ethernet1/1',
      termType: 'interface',
      rackName: 'R2',
      ifaceType: '100gbase-x-qsfp28',
      pairedPort: null,
    },
  },
]

const SAMPLE_OPTICS: Record<string, LinkOpticSummary> = {
  'Ethernet49/1': {
    pmd: 'QSFP-100G-SWDM4',
    vendorPart: 'QSFP-100G-SWDM4',
    lanes: 4,
    rxMinDbm: -2.4,
    rxMaxDbm: -1.9,
    txMinDbm: -0.9,
    txMaxDbm: -0.4,
    rxLos: false,
    txFault: false,
    thresholds: null,
    alarms: [],
    severity: 'ok',
  },
  'Ethernet1': {
    pmd: 'SFP-25G-SR',
    vendorPart: 'SFP-25G-SR',
    lanes: 1,
    rxMinDbm: -15.2,
    rxMaxDbm: -15.2,
    txMinDbm: -1.8,
    txMaxDbm: -1.8,
    rxLos: false,
    txFault: false,
    thresholds: null,
    alarms: ['rx-low-alarm'],
    severity: 'crit',
  },
  'Ethernet2': {
    pmd: '1G-SFP-1000BASE-T',
    vendorPart: 'GLC-TE',
    lanes: 1,
    rxMinDbm: null,
    rxMaxDbm: null,
    txMinDbm: null,
    txMaxDbm: null,
    rxLos: false,
    txFault: false,
    domSupported: false,
    thresholds: null,
    alarms: [],
    severity: 'ok',
  },
}

describe('DevicePanel optics & useDeviceOptics', () => {
  test('test_deviceOpticsQueryOptions_buildsExpectedKeyAndStopsPollingWhenEmpty', () => {
    const opts = deviceOpticsQueryOptions('netbox', 'sof', 'rtr-pe-sof05')
    expect(opts.queryKey).toEqual(['telemetry-device-optics', 'netbox', 'sof', 'rtr-pe-sof05'])
    const refetch = opts.refetchInterval as (q: { state: { data?: { optics: Record<string, LinkOpticSummary> } } }) => number | false
    expect(refetch({ state: { data: { optics: {} } } })).toBe(false)
    expect(refetch({ state: { data: { optics: SAMPLE_OPTICS } } })).toBe(30_000)
  })

  test('test_DevicePanel_rendersInlinePortOpticTypesAndOpticsInventorySection', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(DevicePanel, {
          device: DEVICE,
          cables: CABLES,
          napalmAvailable: false,
          deviceOptics: SAMPLE_OPTICS,
          onClose: vi.fn(),
        }),
      ),
    )

    // Inline match for NetBox 'ethernet49' against collector 'Ethernet49/1'
    expect(html).toContain('QSFP-100G-SWDM4')
    expect(html).toContain('-2.4..-1.9 dBm')
    // Dedicated Optics (gNMI) section shows all transceivers including uncabled ports
    expect(html).toContain('Optics (gNMI) (3)')
    expect(html).toContain('SFP-25G-SR')
    expect(html).toContain('1G-SFP-1000BASE-T')
    expect(html).toContain('DOM n/a')
    expect(html).toContain('RX LOW ALM')
    // Alarming port (Ethernet1, crit) sorts before healthy port (Ethernet2) in the Optics inventory
    const opticsSection = html.slice(html.indexOf('Optics (gNMI)'))
    expect(opticsSection.indexOf('Ethernet1')).toBeLessThan(opticsSection.indexOf('Ethernet2'))

    // Admin-down ports suppress red optic alarm badge and display muted ADMIN DOWN
    const adminDownHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(DevicePanel, {
          device: DEVICE,
          cables: CABLES,
          napalmAvailable: false,
          telemetry: {
            devices: {
              'sof-leaf-1': {
                Ethernet1: { rxBps: null, txBps: null, capacityBps: 25e9, stale: false, operState: 'DOWN', adminState: 'DOWN' },
              },
            },
          },
          deviceOptics: SAMPLE_OPTICS,
          onClose: vi.fn(),
        }),
      ),
    )
    expect(adminDownHtml).toContain('ADMIN DOWN')
    expect(adminDownHtml).not.toContain('RX LOW ALM')

    // Without optics, the Optics (gNMI) section is omitted cleanly
    const emptyHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(DevicePanel, {
          device: DEVICE,
          cables: CABLES,
          napalmAvailable: false,
          deviceOptics: {},
          onClose: vi.fn(),
        }),
      ),
    )
    expect(emptyHtml).not.toContain('Optics (gNMI)')
    client.clear()
  })

  test('test_DevicePanelOptics_showsTempVoltageAndCdrLolBadge', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const extendedOptics: Record<string, LinkOpticSummary> = {
      'Ethernet49/1': {
        pmd: 'QSFP-100G-LR4',
        vendorPart: 'QSFP-100G-LR4',
        lanes: 4,
        rxMinDbm: -2.1,
        rxMaxDbm: -1.8,
        txMinDbm: 0.2,
        txMaxDbm: 0.5,
        rxLos: false,
        txFault: false,
        rxCdrLol: true,
        temperatureC: 34.5,
        supplyVoltageV: 3.31,
        fecMode: 'FEC_RS',
        fecStatus: 'FEC_STATUS_LOCKED',
        fecCorrectedBits: 120,
        fecUncorrectableBlocks: 0,
        thresholds: null,
        alarms: [],
        severity: 'crit',
      },
      'Ethernet50/1': {
        pmd: 'QSFP-100G-SR4',
        vendorPart: 'QSFP-100G-SR4',
        lanes: 4,
        rxMinDbm: -3.0,
        rxMaxDbm: -2.5,
        txMinDbm: -0.5,
        txMaxDbm: -0.2,
        rxLos: false,
        txFault: false,
        faultCondition: true,
        temperatureC: 41.2,
        supplyVoltageV: 3.29,
        thresholds: null,
        alarms: [],
        severity: 'crit',
      },
    }

    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(DevicePanel, {
          device: DEVICE,
          cables: CABLES,
          napalmAvailable: false,
          deviceOptics: extendedOptics,
          onClose: vi.fn(),
        }),
      ),
    )

    const opticsSection = html.slice(html.indexOf('Optics (gNMI)'))
    const visibleOpticsText = opticsSection.replace(/\stitle="[^"]*"/g, '')
    expect(visibleOpticsText).toContain('34.5°C')
    expect(visibleOpticsText).toContain('3.31V')
    expect(visibleOpticsText).toContain('CDR LOL')
    expect(visibleOpticsText).toContain('41.2°C')
    expect(visibleOpticsText).toContain('3.29V')
    expect(visibleOpticsText).toContain('FAULT')

    // Admin-down port suppresses CDR LOL badge while retaining inline DOM telemetry
    const adminDownHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(DevicePanel, {
          device: DEVICE,
          cables: CABLES,
          napalmAvailable: false,
          telemetry: {
            devices: {
              'sof-leaf-1': {
                'Ethernet49/1': { rxBps: null, txBps: null, capacityBps: 100e9, stale: false, operState: 'DOWN', adminState: 'DOWN' },
              },
            },
          },
          deviceOptics: { 'Ethernet49/1': extendedOptics['Ethernet49/1']! },
          onClose: vi.fn(),
        }),
      ),
    )
    const adminVisibleOptics = adminDownHtml.slice(adminDownHtml.indexOf('Optics (gNMI)')).replace(/\stitle="[^"]*"/g, '')
    expect(adminVisibleOptics).toContain('ADMIN DOWN')
    expect(adminVisibleOptics).toContain('34.5°C')
    expect(adminVisibleOptics).not.toContain('CDR LOL')
    client.clear()
  })

  test('test_devicePanel_missingDeviceTelemetryPoll_preservesAdminDownOpticRank', () => {
    const initial = mergeRetainedAdminStates(
      new Map(),
      {
        'Ethernet1': { rxBps: null, txBps: null, capacityBps: 25e9, stale: false, operState: 'DOWN', adminState: 'DOWN' },
        'Ethernet49/1': { rxBps: 100, txBps: 100, capacityBps: 100e9, stale: false, operState: 'UP', adminState: 'UP' },
      },
    )
    // Transient partial poll omits this device (deviceIfaces === undefined): retained map stays intact
    const afterMissingPoll = mergeRetainedAdminStates(initial, undefined)
    expect(afterMissingPoll.get('ethernet1')).toBe('DOWN')

    const ranked = rankOpticEntries(
      {
        'Ethernet1': { ...SAMPLE_OPTICS['Ethernet1']!, rxLos: true, severity: 'crit' },
        'Ethernet49/1': { ...SAMPLE_OPTICS['Ethernet49/1']!, severity: 'warn' },
      },
      undefined,
      afterMissingPoll,
    )
    // Ethernet49/1 (active warn, rank 1) must stay ahead of Ethernet1 (admin-down, rank 2)
    expect(ranked.map(([name]) => name)).toEqual(['Ethernet49/1', 'Ethernet1'])
  })
})
