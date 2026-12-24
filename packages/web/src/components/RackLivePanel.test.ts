import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import { aggregateSitePowerTelemetry, type SiteDevicesTelemetry, type SiteTelemetry } from '@net3d/shared'
import type { SiteCable, SiteRack } from '../hooks/useSiteDetail'
import { summarizeRackTelemetry } from '../lib/liveTelemetry'
import { RackLivePanel } from './RackLivePanel'

const rack: SiteRack = {
  id: 'r1',
  name: 'AMS1-SRV-01',
  uHeight: 42,
  location: 'Hall A',
  devices: [
    {
      id: 'd-l1',
      name: 'AMS1-SRV-01-leaf-1',
      position: 42,
      face: 'FRONT',
      roleName: 'Leaf',
      roleColor: '2563eb',
      uHeight: 1,
      model: '7050SX3',
      manufacturer: 'Arista',
      isFullDepth: false,
      status: 'active',
    },
    {
      id: 'd-pp',
      name: 'AMS1-SRV-01-pp-1',
      position: 39,
      face: 'FRONT',
      roleName: 'Patch Panel',
      roleColor: '795548',
      uHeight: 1,
      model: 'PP-24',
      manufacturer: 'Corning',
      isFullDepth: false,
      status: 'active',
    },
    {
      id: 'd-s1',
      name: 'AMS1-SRV-01-srv-01',
      position: 20,
      face: 'FRONT',
      roleName: 'Server',
      roleColor: '0d9488',
      uHeight: 2,
      model: 'R750',
      manufacturer: 'Dell',
      isFullDepth: true,
      status: 'active',
      specs: { powerDrawW: 450 },
    },
    {
      id: 'd-pdu',
      name: 'AMS1-SRV-01-pdu-A',
      position: null,
      face: null,
      roleName: 'PDU',
      roleColor: 'b45309',
      uHeight: 0,
      model: 'AP8853',
      manufacturer: 'APC',
      isFullDepth: false,
      status: 'active',
    },
  ],
}

const cables: SiteCable[] = [
  {
    id: 'c-patch',
    type: 'smf-os2',
    status: 'CONNECTED',
    color: '',
    a: { kind: 'device', name: 'Ethernet1', deviceName: 'AMS1-SRV-01-leaf-1', rackName: 'AMS1-SRV-01', ifaceType: '100gbase-x-qsfp28', termType: 'interface' },
    b: { kind: 'device', name: 'Front1', deviceName: 'AMS1-SRV-01-pp-1', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'front-port', pairedPort: 'Rear1' },
  },
  {
    id: 'c-out',
    type: 'smf-os2',
    status: 'CONNECTED',
    color: '',
    a: { kind: 'device', name: 'Rear1', deviceName: 'AMS1-SRV-01-pp-1', rackName: 'AMS1-SRV-01', ifaceType: null, termType: 'rear-port' },
    b: { kind: 'device', name: 'Rear1', deviceName: 'AMS1-NET-01-xc-1', rackName: 'AMS1-NET-01', ifaceType: null, termType: 'rear-port' },
  },
  {
    id: 'c-srv',
    type: 'dac-passive',
    status: 'CONNECTED',
    color: '',
    a: { kind: 'device', name: 'Server-01', deviceName: 'AMS1-SRV-01-leaf-1', rackName: 'AMS1-SRV-01', ifaceType: '25gbase-x-sfp28', termType: 'interface' },
    b: { kind: 'device', name: 'eth0', deviceName: 'AMS1-SRV-01-srv-01', rackName: 'AMS1-SRV-01', ifaceType: '25gbase-x-sfp28', termType: 'interface' },
  },
]

const telemetry: SiteTelemetry = {
  devices: {
    'AMS1-SRV-01-leaf-1': {
      Ethernet1: { rxBps: 28e9, txBps: 19e9, capacityBps: 100e9, stale: false },
      'Server-01': { rxBps: 6e9, txBps: 14e9, capacityBps: 25e9, stale: false },
    },
  },
}

function makeProps(
  overrides: Partial<ComponentProps<typeof RackLivePanel>> = {},
  tel: SiteTelemetry | null = telemetry,
): ComponentProps<typeof RackLivePanel> {
  return {
    rack,
    allSiteRacks: [rack],
    cables,
    summary: summarizeRackTelemetry(rack, cables, tel ?? undefined),
    open: true,
    onToggleOpen: vi.fn(),
    telemetryAvailable: !!tel,
    cableColorMode: tel ? 'live' : 'medium',
    onCableColorMode: vi.fn(),
    colorMode: 'none',
    onColorMode: vi.fn(),
    highlightedRoles: new Set<string>(),
    onToggleRole: vi.fn(),
    onClearRoles: vi.fn(),
    specsMetric: null,
    onSpecsMetric: vi.fn(),
    hiddenStatuses: new Set<string>(),
    onToggleHiddenStatus: vi.fn(),
    subnets: [],
    powerVisible: false,
    onTogglePower: vi.fn(),
    connectivityVisible: true,
    onToggleConnectivity: vi.fn(),
    ipLabelsVisible: false,
    onToggleIpLabels: vi.fn(),
    hoveredDeviceId: null,
    onHoverDevice: vi.fn(),
    hoveredCableId: null,
    onHoverCable: vi.fn(),
    activeTraceCableIds: null,
    onSelectDevice: vi.fn(),
    onClickCable: vi.fn(),
    onJumpToRack: vi.fn(),
    ...overrides,
  }
}

describe('RackLivePanel', () => {
  test('test_RackLivePanel_powerFromDevices_offersRackPowerHistory', () => {
    const sitePowerTelemetry = aggregateSitePowerTelemetry({
      site: 'AMS1',
      pdus: [],
      devices: [{ deviceName: 'AMS1-SRV-01-leaf-1', source: 'netstatex', totalPowerW: 160, capacityW: null, psus: [] }],
      rackDevicesByRack: new Map([['AMS1-SRV-01', ['AMS1-SRV-01-leaf-1']]]),
    })
    const html = renderToStaticMarkup(createElement(RackLivePanel, makeProps({ siteName: 'AMS1', sitePowerTelemetry })))
    expect(html).toContain('⚡ 160 W')
    expect(html).toContain('Show rack power history')
  })

  test('test_RackLivePanel_openWithTelemetry_showsLiveTotalsTrunksAndLinks', () => {
    const html = renderToStaticMarkup(createElement(RackLivePanel, makeProps()))
    expect(html).toContain('AMS1-SRV-01')
    expect(html).toContain('4/4 dev')
    expect(html).toContain('28 Gbps')
    expect(html).toContain('19 Gbps')
    expect(html).toContain('AMS1-NET-01')
    expect(html).toContain('Server-01')
    expect(html).toContain('>live<')
    expect(html).toContain('100 %')
  })

  test('test_RackLivePanel_withoutTelemetry_hidesLiveBannerAndLiveButton', () => {
    const html = renderToStaticMarkup(createElement(RackLivePanel, makeProps({}, null)))
    expect(html).toContain('AMS1-SRV-01')
    expect(html).not.toContain('>live<')
    expect(html).not.toContain('100 %')
    expect(html).toContain('AMS1-NET-01')
  })

  test('test_RackLivePanel_collapsed_rendersSlimPillWithLiveRates', () => {
    const html = renderToStaticMarkup(createElement(RackLivePanel, makeProps({ open: false })))
    expect(html).toContain('AMS1-SRV-01')
    expect(html).toContain('28G')
    expect(html).not.toContain('Outgoing trunks')
  })

  test('test_RackLivePanel_devicesTab_listsMountedAndZeroUDevices', () => {
    const html = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices' })),
    )
    expect(html).toContain('U42')
    expect(html).toContain('leaf-1')
    expect(html).toContain('0U / unpositioned')
    expect(html).toContain('pdu-A')
  })

  test('test_RackLivePanel_with_historyAvailable_renders_port_history_buttons', () => {
    const htmlOff = renderToStaticMarkup(createElement(RackLivePanel, makeProps()))
    expect(htmlOff).not.toContain('Traffic history for')

    const htmlOn = renderToStaticMarkup(
      createElement(
        RackLivePanel,
        makeProps({ historyAvailable: true, onInspectPortHistory: vi.fn() }),
      ),
    )
    expect(htmlOn).toContain('Traffic history for')
  })

  test('test_RackLivePanel_activeErrors_showsErrorChipPulsingDotAndOrangeHighlights', () => {
    const errTel: SiteTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          Ethernet1: { rxBps: 28e9, txBps: 19e9, capacityBps: 100e9, stale: false, rxErrorsRate: 4.5 },
          'Server-01': { rxBps: 6e9, txBps: 14e9, capacityBps: 25e9, stale: false, txErrorsRate: 1.5 },
        },
      },
    }
    const linksHtml = renderToStaticMarkup(createElement(RackLivePanel, makeProps({}, errTel)))
    expect(linksHtml).toContain('Errors (3)')
    expect(linksHtml).toContain('⚠ 2 err (6.0 err/s)')
    expect(linksHtml).toContain('link-error-pulse-cell')
    expect(linksHtml).toContain('⚠ 4.5 err/s')
    expect(linksHtml).toContain('⚠ 1.5 err/s')
    expect(linksHtml).toContain('background:#fff7ed')
    expect(linksHtml).toContain('#ea580c')

    const devicesHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices' }, errTel)),
    )
    expect(devicesHtml).toContain('⚠ 6.0 err/s')
    expect(devicesHtml).toContain('background:#fff7ed')

    const collapsedHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ open: false }, errTel)),
    )
    expect(collapsedHtml).toContain('link-error-pulse-cell')
    expect(collapsedHtml).toContain('2 err')
  })

  test('test_RackLivePanel_downUplinkServerNoiseAndStaleSwitch_rendersCorrectTiers', () => {
    // 1. Spine uplink DOWN + server port DOWN + stale switch in rack
    const downTel: SiteTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          Ethernet1: { rxBps: 0, txBps: 0, capacityBps: 100e9, stale: false, operState: 'NOT_PRESENT' },
          'Server-01': { rxBps: 0, txBps: 0, capacityBps: 25e9, stale: false, operState: 'DOWN' },
        },
      },
    }
    const staleDevices = {
      devices: {
        'AMS1-SRV-01-leaf-1': { stale: true },
      },
    }

    const linksHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ deviceTelemetry: staleDevices }, downTel)),
    )
    expect(linksHtml).toContain('Down (3)')
    expect(linksHtml).toContain('⚠ 1 down')
    expect(linksHtml).toContain('link-down-blink-pill')
    expect(linksHtml).toContain('1 device stale')

    const collapsedHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ open: false, deviceTelemetry: staleDevices }, downTel)),
    )
    expect(collapsedHtml).toContain('link-down-blink-pill')
    expect(collapsedHtml).toContain('1 down')

    const devicesHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: staleDevices }, downTel)),
    )
    expect(devicesHtml).toContain('STALE')
    expect(devicesHtml).toContain('⚠ 1 DOWN')

    // 2. Server-only DOWN (uplink healthy): no blinking alarm, only static DOWN tag
    const srvOnlyTel: SiteTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          Ethernet1: { rxBps: 10e9, txBps: 10e9, capacityBps: 100e9, stale: false },
          'Server-01': { rxBps: 0, txBps: 0, capacityBps: 25e9, stale: false, operState: 'DOWN' },
        },
      },
    }
    const srvOnlyHtml = renderToStaticMarkup(createElement(RackLivePanel, makeProps({}, srvOnlyTel)))
    expect(srvOnlyHtml).toContain('Down (1)')
    expect(srvOnlyHtml).toContain('>DOWN<')
    expect(srvOnlyHtml).not.toContain('link-down-blink-pill')
  })

  test('test_RackLivePanel_devicesTab_rendersAlarmCpuMemNtpAndHaBadges', () => {
    const devTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          alarms: [
            {
              id: 'alm-1',
              resource: 'Chassis',
              severity: 'MINOR',
              text: 'Management interface link down',
              typeId: null,
              timeCreated: null,
              stale: false,
            },
          ],
          resources: {
            cpuTotalPct: 88,
            componentCpus: [],
            memory: {
              totalBytes: 8_000_000_000,
              reservedBytes: 1_000_000_000,
              usedBytes: 4_160_000_000,
              freeBytes: 3_840_000_000,
              utilizationPct: 52,
            },
            stale: false,
          },
          ntp: {
            enabled: true,
            synchronized: false,
            stratum: null,
            offsetSeconds: null,
            rootDelaySeconds: null,
            rootDispersionSeconds: null,
            serversTotal: 2,
            serversReachable: 0,
            stale: false,
          },
          hardware: {
            totalPowerW: null,
            powerCapacityW: null,
            maxTempC: null,
            psuFaultCount: 0,
            fanFaultCount: 0,
            tempAlarmCount: 0,
            psus: [],
            fans: [],
            tempSensors: [],
            modules: [
              {
                name: 'FPC0',
                type: 'MPC',
                operStatus: 'ONLINE',
                equipmentMismatch: true,
              },
            ],
            stale: false,
          },
        },
      },
    }

    const html = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: devTel })),
    )
    expect(html).toContain('1 ALM')
    expect(html).toContain('CPU 88%')
    expect(html).toContain('MEM 52%')
    expect(html).toContain('NTP!')
    expect(html).toContain('HA!')

    // Non-critical MAJOR alarms (FPD upgrade, Smart Licensing comm fail) use amber ALM pill, not red
    const nonCritMajorTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          alarms: [
            {
              id: 'fpd-1',
              resource: '0/RP0',
              severity: 'MAJOR',
              text: 'One Or More FPDs Need Upgrade Or Not In Current State',
              typeId: 'FPD_NEED_UPGRADE_ALARM',
              timeCreated: '2026-11-10T00:00:00Z',
              stale: false,
            },
            {
              id: 'lic-1',
              resource: '0/RP0/CPU0',
              severity: 'MAJOR',
              text: 'Communications Failure With Cisco Licensing Cloud',
              typeId: 'SMART_LIC_COMM_FAIL',
              timeCreated: '2026-11-10T00:00:00Z',
              stale: false,
            },
            {
              id: 'fpd-2',
              resource: '0/RP0',
              severity: 'MAJOR',
              text: 'One Or More FPDs Need Upgrade Or Not In Current State',
              typeId: 'FPD_NEED_UPGRADE_ALARM',
              timeCreated: '2026-11-10T00:00:00Z',
              stale: false,
            },
          ],
        },
      },
    }
    const nonCritHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: nonCritMajorTel })),
    )
    expect(nonCritHtml).toContain('3 ALM')
    expect(nonCritHtml).toContain('background:#fef3c7')
    expect(nonCritHtml).not.toContain('background:#fee2e2')

    // EOS 4.28 null memory + Junos MX config-only NTP (synchronized: null)
    const eosAndMxTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          resources: {
            cpuTotalPct: 14,
            componentCpus: [],
            memory: {
              totalBytes: 4_000_000_000,
              reservedBytes: 1_200_000_000,
              usedBytes: null,
              freeBytes: null,
              utilizationPct: null,
            },
            stale: false,
          },
          ntp: {
            enabled: true,
            synchronized: null,
            stratum: null,
            offsetSeconds: null,
            rootDelaySeconds: null,
            rootDispersionSeconds: null,
            serversTotal: 2,
            serversReachable: 0,
            stale: false,
          },
        },
      },
    }

    const eosHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: eosAndMxTel })),
    )
    expect(eosHtml).toContain('CPU 14%')
    expect(eosHtml).not.toContain('MEM')
    expect(eosHtml).not.toContain('NTP!')
  })

  test('test_RackLivePanel_devicesTab_clockSkewOnlyDeviceRendersClockBadgeNotModel', () => {
    const clockOnlyTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          facts: {
            hostname: 'AMS1-SRV-01-leaf-1',
            softwareVersion: '4.34.5M',
            bootTime: null,
            vendor: 'Arista',
            model: '7050SX3',
            hardwareVersion: null,
            description: null,
            lastRebootReason: null,
            lastRebootTime: null,
            clockSkewSeconds: 45.2,
            drift: {
              serialMismatch: false,
              modelDrift: false,
              recentlyRebooted: false,
              clockSkew: true,
            },
          },
        },
      },
    }
    const clockHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: clockOnlyTel })),
    )
    expect(clockHtml).toContain('>CLOCK<')
    expect(clockHtml).not.toContain('>MODEL<')

    const modelDriftTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          facts: {
            ...clockOnlyTel.devices['AMS1-SRV-01-leaf-1']!.facts!,
            drift: {
              serialMismatch: false,
              modelDrift: true,
              recentlyRebooted: false,
              clockSkew: true,
            },
          },
        },
      },
    }
    const modelHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: modelDriftTel })),
    )
    expect(modelHtml).toContain('>MODEL<')
  })

  test('test_RackLivePanel_devicesTab_rendersQosAsicAndFibPillsAndHidesWhenHealthyOrStale', () => {
    const faultedTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          qos: {
            queues: [],
            pfc: [],
            totalDroppedPkts: 500,
            totalDroppedPps: 12.5,
            queuesWithDrops: 1,
            interfacesWithDrops: 1,
            pfcWatchdogDetectedCount: 1,
            stale: false,
          },
          pipeline: {
            components: [
              {
                component: 'IC0',
                drops: [],
                errors: [{ reason: 'parity_error', count: 1, ratePerSec: 0 }],
                controlPlane: [],
                fabric: [],
                resources: [],
              },
            ],
            totalDropRate: 0,
            totalErrorRate: 0,
            maxResourceUtilizationPct: 90,
            stale: false,
          },
          forwarding: {
            instances: [],
            vrfCount: 4,
            totalIpv4Entries: 500,
            totalIpv6Entries: null,
            totalMplsEntries: null,
            totalNextHops: null,
            allSynced: false,
            fibAnomalies: 0,
            stale: false,
          },
        },
      },
    }
    const faultHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: faultedTel })),
    )
    expect(faultHtml).toContain('>QOS<')
    expect(faultHtml).toContain('>ASIC!<')
    expect(faultHtml).toContain('>FIB!<')
    expect(faultHtml).toContain('title="FIB/AFT out of sync"')
    expect(faultHtml).toContain('background:#fee2e2;color:#b91c1c">FIB!<')

    // Synced device with FIB anomalies only renders amber FIB! badge, not red
    const fibAnomOnlyTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          forwarding: {
            instances: [],
            vrfCount: 4,
            totalIpv4Entries: 500,
            totalIpv6Entries: null,
            totalMplsEntries: null,
            totalNextHops: null,
            allSynced: true,
            fibAnomalies: 2,
            stale: false,
          },
        },
      },
    }
    const fibAnomHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: fibAnomOnlyTel })),
    )
    expect(fibAnomHtml).toContain('>FIB!<')
    expect(fibAnomHtml).toContain('title="FIB anomalies detected"')
    expect(fibAnomHtml).toContain('background:#fef3c7;color:#92400e">FIB!<')
    expect(fibAnomHtml).not.toContain('background:#fee2e2')

    // Stale or healthy data-plane payloads must NOT render QOS/ASIC!/FIB! pills
    const staleTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          qos: { ...faultedTel.devices['AMS1-SRV-01-leaf-1']!.qos!, stale: true },
          pipeline: { ...faultedTel.devices['AMS1-SRV-01-leaf-1']!.pipeline!, stale: true },
          forwarding: { ...faultedTel.devices['AMS1-SRV-01-leaf-1']!.forwarding!, stale: true },
        },
      },
    }
    const staleHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: staleTel })),
    )
    expect(staleHtml).not.toContain('>QOS<')
    expect(staleHtml).not.toContain('>ASIC!<')
    expect(staleHtml).not.toContain('>FIB!<')
  })

  test('test_RackLivePanel_devicesTab_appliesSmoothTransitionToDeviceLoadMeterBar', () => {
    const html = renderToStaticMarkup(createElement(RackLivePanel, makeProps({ initialTab: 'devices' })))
    expect(html).toContain('class="device-meter-fill"')
    expect(html).toContain('transition:transform ')
    expect(html).toContain('transform:scaleX(')
    expect(html).toContain('background-color ')
  })

  test('test_RackLivePanel_devicesTab_rendersScalarFabricPillsAndHidesWhenHealthyOrStale', () => {
    const faultedTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          bgp: {
            established: 2,
            total: 4,
            down: 2,
            evpnEstablished: 1,
            evpnTotal: 2,
            prefixesReceived: 1200,
            vrfs: [],
            stale: false,
          },
          evpn: {
            eviCount: 4,
            l2VniCount: 2,
            l3VniCount: 2,
            macCount: null,
            type2Routes: null,
            type3Routes: null,
            type5Routes: null,
            esiCount: 2,
            esiDownCount: 1,
            esis: [],
            stale: false,
          },
          vxlan: {
            interface: 'Vxlan1',
            operState: 'DOWN',
            sourceInterface: 'Loopback1',
            udpPort: 4789,
            l2VniCount: 2,
            l3VniCount: 2,
            vniDownCount: 0,
            remoteVtepCount: 3,
            dropPkts: null,
            vnis: [],
            stale: false,
          },
        },
      },
    }

    const faultHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: faultedTel })),
    )
    expect(faultHtml).toContain('>BGP!<')
    expect(faultHtml).toContain('2 BGP session(s) down')
    expect(faultHtml).toContain('>EVPN!<')
    expect(faultHtml).toContain('1 EVPN ESI(s) down')
    expect(faultHtml).toContain('>VXLAN!<')
    expect(faultHtml).toContain('VXLAN interface or VNI down')

    // VNI down alone (with tunnel UP) also triggers VXLAN!
    const vniDownTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          vxlan: {
            ...faultedTel.devices['AMS1-SRV-01-leaf-1']!.vxlan!,
            operState: 'UP',
            vniDownCount: 2,
          },
        },
      },
    }
    const vniDownHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: vniDownTel })),
    )
    expect(vniDownHtml).toContain('>VXLAN!<')

    // Healthy fabric summaries must NOT render BGP!/EVPN!/VXLAN!
    const healthyTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          bgp: { ...faultedTel.devices['AMS1-SRV-01-leaf-1']!.bgp!, established: 4, down: 0 },
          evpn: { ...faultedTel.devices['AMS1-SRV-01-leaf-1']!.evpn!, esiDownCount: 0 },
          vxlan: { ...faultedTel.devices['AMS1-SRV-01-leaf-1']!.vxlan!, operState: 'UP', vniDownCount: 0 },
        },
      },
    }
    const healthyHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: healthyTel })),
    )
    expect(healthyHtml).not.toContain('>BGP!<')
    expect(healthyHtml).not.toContain('>EVPN!<')
    expect(healthyHtml).not.toContain('>VXLAN!<')

    // Stale fabric summaries must NEVER render BGP!/EVPN!/VXLAN!
    const staleTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          bgp: { ...faultedTel.devices['AMS1-SRV-01-leaf-1']!.bgp!, stale: true },
          evpn: { ...faultedTel.devices['AMS1-SRV-01-leaf-1']!.evpn!, stale: true },
          vxlan: { ...faultedTel.devices['AMS1-SRV-01-leaf-1']!.vxlan!, stale: true },
        },
      },
    }
    const staleHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: staleTel })),
    )
    expect(staleHtml).not.toContain('>BGP!<')
    expect(staleHtml).not.toContain('>EVPN!<')
    expect(staleHtml).not.toContain('>VXLAN!<')

    // Whitespace-only VXLAN operState must NOT trigger a false VXLAN! pill
    const blankVxlanTel: SiteDevicesTelemetry = {
      devices: {
        'AMS1-SRV-01-leaf-1': {
          vxlan: {
            ...faultedTel.devices['AMS1-SRV-01-leaf-1']!.vxlan!,
            operState: '   ',
            vniDownCount: 0,
          },
        },
      },
    }
    const blankVxlanHtml = renderToStaticMarkup(
      createElement(RackLivePanel, makeProps({ initialTab: 'devices', deviceTelemetry: blankVxlanTel })),
    )
    expect(blankVxlanHtml).not.toContain('>VXLAN!<')
  })
})
