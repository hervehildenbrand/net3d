import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type {
  DeviceAlarmSummary,
  DeviceBgpSummary,
  DeviceEvpnSummary,
  DeviceForwardingSummary,
  DeviceLiveInfo,
  DeviceNtpSummary,
  DevicePipelineSummary,
  DeviceQoSSummary,
  DeviceResourcesSummary,
  DeviceVxlanSummary,
} from '@net3d/shared'
import type { SiteDevice } from '../hooks/useSiteDetail'
import {
  DeviceAlarmsSection,
  DeviceBgpSection,
  DeviceEvpnSection,
  DeviceForwardingSection,
  DeviceLiveFactsSection,
  DeviceLiveHardwareSection,
  DeviceNtpSection,
  DevicePanel,
  DevicePipelineSection,
  DeviceQoSSection,
  DeviceResourcesSection,
  DeviceVxlanSection,
} from './DevicePanel'

const NOW_MS = Date.parse('2026-12-06T20:00:00Z')

const DEVICE: SiteDevice = {
  id: 'dev-1',
  name: 'fra1-pe-1',
  position: 20,
  face: 'front',
  roleName: 'PE Router',
  roleColor: '3b82f6',
  uHeight: 2,
  model: 'ASR-9902',
  manufacturer: 'Cisco',
  isFullDepth: true,
  status: 'active',
  serial: 'SN-NB-1',
  assetTag: null,
  description: null,
  platform: 'cisco_iosxr',
  primaryIp: null,
  oobIp: null,
}

describe('DevicePanel health sections', () => {
  test('test_DeviceAlarmsSection_rendersSeverityPillsResourceAndText', () => {
    expect(DeviceAlarmsSection({ alarms: [] })).toBeNull()
    expect(renderToStaticMarkup(createElement(DeviceAlarmsSection, { alarms: [] }))).toBe('')

    const alarms: DeviceAlarmSummary[] = [
      {
        id: 'alarm-minor',
        resource: '0/FT0',
        severity: 'MINOR',
        text: 'Fan filter maintenance advisory',
        typeId: 'ENV_ADVISORY',
        timeCreated: '2026-12-06T19:30:00Z',
        stale: false,
      },
      {
        id: 'alarm-major',
        resource: '0/RP0/CPU0',
        severity: 'MAJOR',
        text: 'Smart Licensing communication failed',
        typeId: 'SMART_LIC_COMM_FAIL',
        timeCreated: '2026-12-06T18:00:00Z',
        stale: false,
      },
      {
        id: 'alarm-crit',
        resource: '0/PM0',
        severity: 'CRITICAL',
        text: 'Power shelf lost input feed',
        typeId: 'PSU_INPUT_LOST',
        timeCreated: '2026-12-06T19:50:00Z',
        stale: false,
      },
    ]

    const html = renderToStaticMarkup(
      createElement(DeviceAlarmsSection, { alarms, nowMs: NOW_MS }),
    )

    expect(html).toContain('Active Alarms (gNMI)')
    expect(html).toContain('CRITICAL')
    expect(html).toContain('MAJOR')
    expect(html).toContain('MINOR')
    expect(html).toContain('0/RP0/CPU0')
    expect(html).toContain('SMART_LIC_COMM_FAIL')
    expect(html).toContain('Smart Licensing communication failed')
    expect(html).toContain('2h ago')
    expect(html).toContain('30m ago')
    expect(html).toContain('10m ago')
    // Severity-first ordering: CRITICAL -> MAJOR -> MINOR
    expect(html.indexOf('CRITICAL')).toBeLessThan(html.indexOf('MAJOR'))
    expect(html.indexOf('MAJOR')).toBeLessThan(html.indexOf('MINOR'))

    // Alarms > 6 collapse behind a toggle button
    const manyAlarms: DeviceAlarmSummary[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `a-${idx + 1}`,
      resource: `0/${idx}/CPU0`,
      severity: 'MINOR',
      text: `Minor alarm #${idx + 1}`,
      typeId: null,
      timeCreated: '2026-12-06T19:00:00Z',
      stale: true,
    }))
    const collapsedMany = renderToStaticMarkup(
      createElement(DeviceAlarmsSection, { alarms: manyAlarms, nowMs: NOW_MS }),
    )
    expect(collapsedMany).toContain('Active Alarms (gNMI) (8)')
    expect(collapsedMany).toContain('STALE')
    expect(collapsedMany).toContain('show all 8 alarms')
    expect(collapsedMany).not.toContain('Minor alarm #8')

    const expandedMany = renderToStaticMarkup(
      createElement(DeviceAlarmsSection, { alarms: manyAlarms, nowMs: NOW_MS, showAll: true }),
    )
    expect(expandedMany).toContain('Minor alarm #8')
    expect(expandedMany).toContain('show fewer')
  })

  test('test_DeviceResourcesSection_eos428NullMemory_showsUsageNaWithoutReservedMisuse', () => {
    const resources: DeviceResourcesSummary = {
      cpuTotalPct: 23,
      componentCpus: [],
      memory: {
        totalBytes: 4_078_034_944,
        reservedBytes: 3_887_943_680,
        usedBytes: null,
        freeBytes: null,
        utilizationPct: null,
      },
      stale: false,
    }

    const html = renderToStaticMarkup(
      createElement(DeviceResourcesSection, { resources }),
    )

    expect(html).toContain('CPU &amp; Memory (gNMI)')
    expect(html).toContain('23%')
    expect(html).toContain('3.8 GiB total (usage n/a)')
    expect(html).not.toContain('95%')
    expect(html).not.toContain('0%')

    // Memory block specifically has no utilization bar and no warning colors
    const memHtml = html.slice(html.indexOf('>Memory<'))
    expect(memHtml).not.toContain('background:#e2e8f0')
    expect(memHtml).not.toContain('#dc2626')
    expect(memHtml).not.toContain('#f97316')
    expect(memHtml).not.toContain('#eab308')

    // Empty resources returns null
    expect(
      DeviceResourcesSection({
        resources: { cpuTotalPct: null, componentCpus: [], memory: null, stale: false },
      }),
    ).toBeNull()
  })

  test('test_DeviceResourcesSection_colorThresholds_greenAmberOrangeAndRed', () => {
    const renderPct = (cpuTotalPct: number) =>
      renderToStaticMarkup(
        createElement(DeviceResourcesSection, {
          resources: { cpuTotalPct, componentCpus: [], memory: null, stale: false },
        }),
      )

    expect(renderPct(42)).toContain('#22c55e')
    expect(renderPct(74)).toContain('#eab308')
    expect(renderPct(88)).toContain('#f97316')
    expect(renderPct(96)).toContain('#dc2626')
  })

  test('test_DeviceResourcesSection_iosxrNodeMemory_rendersUtilizationAndNodes', () => {
    const resources: DeviceResourcesSummary = {
      cpuTotalPct: 13,
      componentCpus: [
        { name: '0/RP0/CPU0', instantPct: 15, avgPct: 14.2, maxPct: 31 },
        { name: '0/0/CPU0', instantPct: 86, avgPct: 72, maxPct: 91 },
      ],
      memory: {
        totalBytes: 34_359_738_368,
        reservedBytes: 1_073_741_824,
        usedBytes: 7_387_343_872,
        freeBytes: 26_972_394_496,
        utilizationPct: 21.5,
      },
      nodeMemory: [
        {
          node: '0/RP0/CPU0',
          totalBytes: 34_359_738_368,
          usedBytes: 7_387_343_872,
          freeBytes: 26_972_394_496,
          freeAppBytes: 24_696_061_952,
          utilizationPct: 21.5,
        },
      ],
      stale: false,
    }

    const collapsedHtml = renderToStaticMarkup(
      createElement(DeviceResourcesSection, { resources }),
    )
    expect(collapsedHtml).toContain('13%')
    expect(collapsedHtml).toContain('21.5%')
    expect(collapsedHtml).toContain('0/RP0/CPU0')
    expect(collapsedHtml).toContain('6.9 GiB / 32 GiB')
    // Per-component CPUs are collapsed until expanded
    expect(collapsedHtml).not.toContain('86%')

    const expandedHtml = renderToStaticMarkup(
      createElement(DeviceResourcesSection, { resources, expanded: true }),
    )
    expect(expandedHtml).toContain('86%')
    expect(expandedHtml).toContain('0/0/CPU0')
  })

  test('test_DeviceNtpSection_syncedUnsyncedAndJunosNullStates', () => {
    expect(DeviceNtpSection({ ntp: null })).toBeNull()

    const synced: DeviceNtpSummary = {
      enabled: true,
      synchronized: true,
      stratum: 1,
      offsetSeconds: 3.6e-5,
      rootDelaySeconds: 0.0031,
      rootDispersionSeconds: 0.0018,
      serversTotal: 3,
      serversReachable: 3,
      stale: false,
    }
    const syncedHtml = renderToStaticMarkup(
      createElement(DeviceNtpSection, { ntp: synced }),
    )
    expect(syncedHtml).toContain('NTP (gNMI)')
    expect(syncedHtml).toContain('SYNCED')
    expect(syncedHtml).toContain('stratum 1')
    expect(syncedHtml).toContain('36 µs')
    expect(syncedHtml).toContain('3/3 reachable')

    const unsynced: DeviceNtpSummary = {
      enabled: true,
      synchronized: false,
      stratum: 16,
      offsetSeconds: null,
      rootDelaySeconds: null,
      rootDispersionSeconds: null,
      authMismatch: 2,
      serversTotal: 4,
      serversReachable: 0,
      activeNode: '0/RP0/CPU0',
      stale: false,
    }
    const unsyncedHtml = renderToStaticMarkup(
      createElement(DeviceNtpSection, { ntp: unsynced }),
    )
    expect(unsyncedHtml).toContain('UNSYNCED')
    expect(unsyncedHtml).toContain('0/RP0/CPU0')
    expect(unsyncedHtml).toContain('0/4 reachable')
    expect(unsyncedHtml).toContain('AUTH MISMATCH')

    const junosConfigOnly: DeviceNtpSummary = {
      enabled: true,
      synchronized: null,
      stratum: null,
      offsetSeconds: null,
      rootDelaySeconds: null,
      rootDispersionSeconds: null,
      serversTotal: 3,
      serversReachable: 0,
      stale: false,
    }
    const junosHtml = renderToStaticMarkup(
      createElement(DeviceNtpSection, { ntp: junosConfigOnly }),
    )
    expect(junosHtml).toContain('CONFIGURED')
    expect(junosHtml).toContain('0/3 reachable')
    expect(junosHtml).not.toContain('UNSYNCED')

    const disabled: DeviceNtpSummary = {
      enabled: false,
      synchronized: false,
      stratum: null,
      offsetSeconds: null,
      rootDelaySeconds: null,
      rootDispersionSeconds: null,
      serversTotal: 0,
      serversReachable: 0,
      stale: false,
    }
    const disabledHtml = renderToStaticMarkup(
      createElement(DeviceNtpSection, { ntp: disabled }),
    )
    expect(disabledHtml).toContain('DISABLED')
    expect(disabledHtml).not.toContain('UNSYNCED')
  })

  test('test_DevicePanel_factsAndHardware_rendersClockSkewLastConfigPsuAmpsAndModulesHa', () => {
    const liveDevice: DeviceLiveInfo = {
      stale: false,
      alarms: [
        {
          id: '0/0/CPU0:MISMATCH',
          resource: '0/0/CPU0',
          severity: 'MAJOR',
          text: 'Linecard equipment mismatch',
          typeId: 'EQPT_MISMATCH',
          timeCreated: '2026-12-06T19:00:00Z',
          stale: false,
        },
      ],
      facts: {
        hostname: 'fra1-pe-1.example.net',
        softwareVersion: '25.2.2',
        bootTime: '2026-11-20T04:00:00Z',
        vendor: 'Cisco',
        model: 'ASR-9902',
        hardwareVersion: '1.0',
        description: null,
        lastRebootReason: 'USER_INITIATED',
        lastRebootTime: '2026-11-20T04:00:00Z',
        clockSkewSeconds: 405.76,
        lastConfigChange: '2026-12-06T18:30:00Z',
        drift: {
          serialMismatch: false,
          modelDrift: false,
          recentlyRebooted: false,
          clockSkew: true,
        },
      },
      hardware: {
        totalPowerW: 240,
        powerCapacityW: 1500,
        maxTempC: 44.5,
        psuFaultCount: 0,
        fanFaultCount: 0,
        tempAlarmCount: 0,
        psus: [
          {
            name: 'PSU0',
            operStatus: 'ACTIVE',
            capacityW: 750,
            inputPowerW: 92,
            outputPowerW: 84,
            inputVoltageV: 230,
            outputVoltageV: 12,
            inputCurrentA: 0.42,
            outputCurrentA: 6.9,
            fault: false,
          },
        ],
        fans: [],
        tempSensors: [],
        modules: [
          {
            name: '0/RP0/CPU0',
            type: 'CONTROLLER_CARD',
            operStatus: 'ACTIVE',
            firmwareVersion: '25.2.2',
            memoryAvailableBytes: 34_359_738_368,
            memoryUtilizedBytes: 8_589_934_592,
            redundantRole: 'PRIMARY',
            switchoverReady: true,
            equipmentMismatch: false,
            lastSwitchoverTime: '2026-11-20T04:00:00Z',
            lastSwitchoverReason: 'USER_INITIATED',
          },
          {
            name: '0/0/CPU0',
            type: 'LINECARD',
            operStatus: 'FAILED',
            redundantRole: 'BACKUP',
            switchoverReady: false,
            equipmentMismatch: true,
          },
        ],
        equipmentMismatchCount: 1,
        stale: false,
      },
      resources: {
        cpuTotalPct: 34,
        componentCpus: [],
        memory: {
          totalBytes: 34_359_738_368,
          reservedBytes: null,
          usedBytes: 8_589_934_592,
          freeBytes: 25_769_803_776,
          utilizationPct: 25,
        },
        stale: false,
      },
      ntp: {
        enabled: true,
        synchronized: true,
        stratum: 2,
        offsetSeconds: -0.00042,
        rootDelaySeconds: 0.004,
        rootDispersionSeconds: 0.001,
        serversTotal: 3,
        serversReachable: 3,
        stale: false,
      },
    }

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(DevicePanel, {
          device: DEVICE,
          cables: [],
          napalmAvailable: false,
          liveDevice,
          nowMs: NOW_MS,
          onClose: vi.fn(),
        }),
      ),
    )

    // Facts
    expect(html).toContain('CLOCK SKEW')
    expect(html).toContain('+6m 46s')
    expect(html).toContain('last config')
    expect(html).toContain('06 Dec 18:30')
    expect(html).toContain('1h ago')

    // Hardware: PSU currents + Modules & HA
    expect(html).toContain('0.4A')
    expect(html).toContain('6.9A')
    expect(html).toContain('Modules &amp; HA')
    expect(html).toContain('PRIMARY')
    expect(html).toContain('BACKUP')
    expect(html).toContain('SW READY')
    expect(html).toContain('NOT READY')
    expect(html).toContain('MISMATCH')
    expect(html).toContain('25.2.2')
    expect(html).toContain('USER_INITIATED')

    // Section placement: Alarms right above Live Facts; Resources & NTP immediately after Live Hardware
    const alarmsIdx = html.indexOf('Active Alarms (gNMI)')
    const factsIdx = html.indexOf('Live Facts (gNMI)')
    const hwIdx = html.indexOf('Live Hardware (gNMI)')
    const resIdx = html.indexOf('CPU &amp; Memory (gNMI)')
    const ntpIdx = html.indexOf('NTP (gNMI)')
    expect(alarmsIdx).toBeGreaterThan(-1)
    expect(alarmsIdx).toBeLessThan(factsIdx)
    expect(factsIdx).toBeLessThan(hwIdx)
    expect(hwIdx).toBeLessThan(resIdx)
    expect(resIdx).toBeLessThan(ntpIdx)

    // Small clock skew (< 30s) displays formatted value without CLOCK SKEW pill
    const smallSkewHtml = renderToStaticMarkup(
      createElement(DeviceLiveFactsSection, {
        facts: {
          hostname: 'leaf-1',
          softwareVersion: '4.34.5M',
          bootTime: null,
          vendor: 'Arista',
          model: 'DCS-7050SX3',
          hardwareVersion: null,
          description: null,
          lastRebootReason: null,
          lastRebootTime: null,
          clockSkewSeconds: -6.54,
          drift: { serialMismatch: false, modelDrift: false, recentlyRebooted: false },
        },
        nowMs: NOW_MS,
      }),
    )
    expect(smallSkewHtml).toContain('-6.5s')
    expect(smallSkewHtml).not.toContain('CLOCK SKEW')

    // Hardware mismatchCount fallback when modules array is omitted
    const mismatchFallbackHtml = renderToStaticMarkup(
      createElement(DeviceLiveHardwareSection, {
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
          equipmentMismatchCount: 2,
          stale: false,
        },
      }),
    )
    expect(mismatchFallbackHtml).toContain('2 MISMATCH')

    client.clear()
  })

  test('test_DeviceLiveHardwareSection_standbyReadyEmptyPresentModules_doNotRenderRedFaultPill', () => {
    const healthyStandbyHtml = renderToStaticMarkup(
      createElement(DeviceLiveHardwareSection, {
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
            { name: '0/RP0/CPU0', type: 'RP', operStatus: 'ACTIVE', redundantRole: 'PRIMARY', switchoverReady: true },
            { name: '0/RP1/CPU0', type: 'RP', operStatus: 'STANDBY', redundantRole: 'SECONDARY', switchoverReady: true },
            { name: '0/0/CPU0', type: 'LC', operStatus: 'READY' },
            { name: '0/1/CPU0', type: 'LC', operStatus: 'EMPTY' },
            { name: '0/2/CPU0', type: 'LC', operStatus: 'PRESENT' },
          ],
          stale: false,
        },
      }),
    )
    expect(healthyStandbyHtml).toContain('SECONDARY')
    expect(healthyStandbyHtml).toContain('READY')
    expect(healthyStandbyHtml).toContain('EMPTY')
    expect(healthyStandbyHtml).toContain('PRESENT')
    expect(healthyStandbyHtml).not.toContain('#fee2e2')
    expect(healthyStandbyHtml).not.toContain('#b91c1c')

    const faultedHtml = renderToStaticMarkup(
      createElement(DeviceLiveHardwareSection, {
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
            { name: '0/0/CPU0', type: 'LC', operStatus: 'OFFLINE' },
            { name: '0/1/CPU0', type: 'LC', operStatus: 'FAILED' },
          ],
          stale: false,
        },
      }),
    )
    expect(faultedHtml).toContain('OFFLINE')
    expect(faultedHtml).toContain('FAILED')
    expect(faultedHtml).toContain('#fee2e2')
    expect(faultedHtml).toContain('#b91c1c')
  })

  test('test_DeviceAlarmsSection_mixedTimestampAndNullSameSeverity_sortsTimestampedNewestFirstAheadOfNull', () => {
    const mixed: DeviceAlarmSummary[] = [
      { id: 'a-old', resource: '0/0', severity: 'MAJOR', text: 'Old alarm', typeId: null, timeCreated: '2026-12-06T10:00:00Z', stale: false },
      { id: 'b-null', resource: '0/1', severity: 'MAJOR', text: 'Null time alarm', typeId: null, timeCreated: null, stale: false },
      { id: 'c-new', resource: '0/2', severity: 'MAJOR', text: 'New alarm', typeId: null, timeCreated: '2026-12-06T12:00:00Z', stale: false },
    ]
    const html1 = renderToStaticMarkup(createElement(DeviceAlarmsSection, { alarms: mixed, nowMs: NOW_MS }))
    const html2 = renderToStaticMarkup(
      createElement(DeviceAlarmsSection, { alarms: [mixed[1]!, mixed[2]!, mixed[0]!], nowMs: NOW_MS }),
    )
    for (const html of [html1, html2]) {
      const idxNew = html.indexOf('New alarm')
      const idxOld = html.indexOf('Old alarm')
      const idxNull = html.indexOf('Null time alarm')
      expect(idxNew).toBeGreaterThan(-1)
      expect(idxNew).toBeLessThan(idxOld)
      expect(idxOld).toBeLessThan(idxNull)
    }
  })

  test('test_DeviceResourcesSection_componentCpusAndHiddenNodes_mentionsBothInExpandButton', () => {
    const resources: DeviceResourcesSummary = {
      cpuTotalPct: 22,
      componentCpus: [
        { name: '0/RP0/CPU0', instantPct: 20, avgPct: 19 },
        { name: '0/0/CPU0', instantPct: 25, avgPct: 24 },
      ],
      memory: { totalBytes: 32e9, reservedBytes: null, usedBytes: 8e9, freeBytes: 24e9, utilizationPct: 25 },
      nodeMemory: Array.from({ length: 6 }, (_, i) => ({
        node: `0/${i}/CPU0`,
        totalBytes: 16e9,
        usedBytes: 4e9,
        freeBytes: 12e9,
        utilizationPct: 25,
      })),
      stale: false,
    }
    const html = renderToStaticMarkup(createElement(DeviceResourcesSection, { resources }))
    expect(html).toContain('CPU components (2)')
    expect(html).toContain('+2 memory nodes')
  })

  test('test_DeviceLiveHardwareSection_singleRpBareCpuAndZeroAvailMemory_omitsNoiseAndZeroBytes', () => {
    const evoHtml = renderToStaticMarkup(
      createElement(DeviceLiveHardwareSection, {
        hardware: {
          totalPowerW: 900,
          powerCapacityW: 6000,
          maxTempC: 55,
          psuFaultCount: 0,
          fanFaultCount: 0,
          tempAlarmCount: 0,
          psus: [],
          fans: [],
          tempSensors: [],
          modules: [
            { name: 'CHASSIS0', type: 'CHASSIS', operStatus: 'ACTIVE', switchoverReady: false, equipmentMismatch: false },
            { name: 'RE0', type: 'CONTROLLER_CARD', operStatus: 'ACTIVE', redundantRole: 'PRIMARY', switchoverReady: false },
            { name: 'RE0:CPU0', type: 'CPU', operStatus: null },
            { name: 'RE0:CPU1', type: 'CPU', operStatus: null },
            { name: 'RE0:CPU2', type: 'CPU', operStatus: null },
          ],
          stale: false,
        },
      }),
    )
    expect(evoHtml).toContain('Modules &amp; HA (2)')
    expect(evoHtml).toContain('RE0')
    expect(evoHtml).toContain('PRIMARY')
    expect(evoHtml).not.toContain('RE0:CPU0')
    expect(evoHtml).not.toContain('NOT READY')
    expect(evoHtml).not.toContain('HA NOT READY')
    expect(evoHtml).not.toContain('#fee2e2')

    const xrHtml = renderToStaticMarkup(
      createElement(DeviceLiveHardwareSection, {
        hardware: {
          totalPowerW: 111,
          powerCapacityW: 800,
          maxTempC: 46,
          psuFaultCount: 0,
          fanFaultCount: 0,
          tempAlarmCount: 0,
          psus: [],
          fans: [],
          tempSensors: [],
          modules: [
            {
              name: '0/RP0-Virtual processor for admin',
              type: 'CPU',
              operStatus: null,
              memoryUtilizedBytes: 380_633_088,
              memoryAvailableBytes: 0,
            },
          ],
          stale: false,
        },
      }),
    )
    expect(xrHtml).toContain('0/RP0-Virtual processor for admin')
    expect(xrHtml).toContain('mem 363 MiB used')
    expect(xrHtml).not.toContain('/ 0 B')
  })

  test('test_DeviceQoSSection_sortsDroppingQueuesFirstShowsPfcWatchdogAndCollapsesLargeLists', () => {
    expect(DeviceQoSSection({ qos: null })).toBeNull()
    expect(
      DeviceQoSSection({
        qos: {
          queues: [],
          pfc: [],
          totalDroppedPkts: null,
          totalDroppedPps: null,
          queuesWithDrops: 0,
          interfacesWithDrops: 0,
          stale: false,
        },
      }),
    ).toBeNull()

    const queues = [
      ...Array.from({ length: 8 }, (_, i) => ({
        interface: `Ethernet${i + 1}`,
        queue: 'UC0',
        droppedPkts: 0,
        droppedPps: 0,
      })),
      {
        interface: 'Ethernet49',
        queue: '3',
        droppedPkts: 420,
        wredDroppedPkts: 12,
        ecnMarkedPkts: 88,
        maxLenBytes: 16384,
        droppedPps: 14.5,
      },
    ]
    const qos: DeviceQoSSummary = {
      queues,
      pfc: [
        {
          interface: 'Ethernet49',
          priority: '3',
          rxPausePkts: 500,
          txPausePkts: 100,
          rxPausePps: 12,
          txPausePps: 2,
          watchdogDetected: 1,
        },
      ],
      totalDroppedPkts: 420,
      totalDroppedPps: 14.5,
      queuesWithDrops: 1,
      interfacesWithDrops: 1,
      pfcWatchdogDetectedCount: 1,
      stale: false,
    }

    const collapsed = renderToStaticMarkup(createElement(DeviceQoSSection, { qos }))
    expect(collapsed).toContain('QoS &amp; Queues (gNMI)')
    expect(collapsed).toContain('PFC WATCHDOG')
    expect(collapsed).toContain('Ethernet49 · q3')
    expect(collapsed).toContain('Ethernet1 · UC0')
    expect(collapsed).not.toContain('qUC0')
    expect(collapsed).toContain('14.5 pps')
    expect(collapsed).toContain('WRED 12')
    expect(collapsed).toContain('ECN 88')
    expect(collapsed).toContain('show all 9 queues')
    // Dropping queue sorts ahead of idle queues
    expect(collapsed.indexOf('Ethernet49')).toBeLessThan(collapsed.indexOf('Ethernet1'))
    expect(collapsed).not.toContain('Ethernet8')

    const expanded = renderToStaticMarkup(createElement(DeviceQoSSection, { qos, showAll: true }))
    expect(expanded).toContain('Ethernet8')
    expect(expanded).toContain('show fewer')

    // Sub-integer positive drop rate (<0.1 pps) and PFC-only expansion (>4 priorities)
    const tinyAndPfc = renderToStaticMarkup(
      createElement(DeviceQoSSection, {
        qos: {
          queues: [{ interface: 'et-0/0/0', queue: '0', droppedPkts: null, droppedPps: null }],
          pfc: Array.from({ length: 6 }, (_, i) => ({
            interface: 'et-0/0/0',
            priority: String(i),
            rxPausePkts: 0,
            txPausePkts: 0,
            rxPausePps: 0,
            txPausePps: 0,
          })),
          totalDroppedPkts: 1,
          totalDroppedPps: 0.03,
          queuesWithDrops: 1,
          interfacesWithDrops: 1,
          stale: false,
        },
      }),
    )
    expect(tinyAndPfc).toContain('DROP &lt;0.1 pps')
    expect(tinyAndPfc).toContain('show all (1 queues · 6 PFC)')
    expect(tinyAndPfc).not.toContain('— drops')

    // Clean device under ?drops_only=true (empty queues/pfc, queuesTotal > 0) still renders summary
    const cleanFiltered = renderToStaticMarkup(
      createElement(DeviceQoSSection, {
        qos: {
          queues: [],
          pfc: [],
          totalDroppedPkts: 0,
          totalDroppedPps: 0,
          queuesTotal: 896,
          queuesWithDrops: 0,
          interfacesWithDrops: 0,
          stale: false,
        },
      }),
    )
    expect(cleanFiltered).toContain('QoS &amp; Queues (gNMI)')
    expect(cleanFiltered).toContain('0 dropping / 896 (0 ifaces)')
  })

  test('test_DevicePipelineSection_rendersErrorsUtilThresholdsAndCollapsesResources', () => {
    expect(DevicePipelineSection({ pipeline: null })).toBeNull()
    expect(
      DevicePipelineSection({
        pipeline: {
          components: [],
          totalDropRate: null,
          totalErrorRate: null,
          maxResourceUtilizationPct: null,
          stale: false,
        },
      }),
    ).toBeNull()

    const pipeline: DevicePipelineSummary = {
      components: [
        {
          component: 'FPC0:NPU0',
          drops: [{ reason: 'no_route', count: 500, ratePerSec: 3.2 }],
          errors: [{ reason: 'lookup_parity_error', count: 2, ratePerSec: 0.1 }],
          controlPlane: [],
          fabric: [],
          resources: [
            ...Array.from({ length: 7 }, (_, i) => ({
              resource: `table_${i + 1}`,
              used: 100 + i,
              max: 1000,
              utilizationPct: 10 + i,
            })),
            { resource: 'tcam_acl', used: 960, max: 1000, utilizationPct: 96.0 },
          ],
        },
      ],
      totalDropRate: 3.2,
      totalErrorRate: 0.1,
      maxResourceUtilizationPct: 96.0,
      stale: false,
    }

    const collapsed = renderToStaticMarkup(createElement(DevicePipelineSection, { pipeline }))
    expect(collapsed).toContain('ASIC / Pipeline (gNMI)')
    expect(collapsed).toContain('HW ERRORS')
    expect(collapsed).toContain('TCAM CRIT')
    expect(collapsed).toContain('tcam_acl')
    expect(collapsed).toContain('96%')
    expect(collapsed).toContain('lookup_parity_error')
    expect(collapsed).toContain('no_route')
    expect(collapsed).toContain('#dc2626')
    expect(collapsed).toContain('show all')
    expect(collapsed).not.toContain('table_1')

    const expanded = renderToStaticMarkup(createElement(DevicePipelineSection, { pipeline, showAll: true }))
    expect(expanded).toContain('table_1')
    expect(expanded).toContain('show fewer')
  })

  test('test_DeviceForwardingSection_preservesNullAsDashShowsDesyncAndAnomaliesAndCollapsesVrfs', () => {
    expect(DeviceForwardingSection({ forwarding: null })).toBeNull()
    expect(
      DeviceForwardingSection({
        forwarding: {
          instances: [],
          vrfCount: 0,
          totalIpv4Entries: null,
          totalIpv6Entries: null,
          totalMplsEntries: null,
          totalNextHops: null,
          allSynced: null,
          fibAnomalies: null,
          stale: false,
        },
      }),
    ).toBeNull()

    // EOS/Junos inventory-only forwarding: null route counts must render '—', never '0'
    const inventoryOnly: DeviceForwardingSummary = {
      instances: [
        {
          name: 'DEFAULT',
          routeDistinguisher: null,
          aftStateSynced: null,
          ipv4UnicastEntries: null,
          ipv6UnicastEntries: null,
        },
      ],
      vrfCount: 1,
      totalIpv4Entries: null,
      totalIpv6Entries: null,
      totalMplsEntries: null,
      totalNextHops: null,
      allSynced: null,
      fibAnomalies: null,
      stale: false,
    }
    const invHtml = renderToStaticMarkup(createElement(DeviceForwardingSection, { forwarding: inventoryOnly }))
    expect(invHtml).toContain('Forwarding / FIB (gNMI)')
    expect(invHtml).toContain('INVENTORY')
    expect(invHtml).toContain('— / —')
    expect(invHtml).not.toContain('MPLS / NH')
    expect(invHtml).not.toContain('DESYNC')

    // EOS native FIB summary: IPv4/IPv6 counts populated, allSynced/MPLS/NH null -> FIB SUMMARY pill & hide empty MPLS / NH row
    const eosSummary: DeviceForwardingSummary = {
      instances: [
        {
          name: 'default',
          routeDistinguisher: null,
          aftStateSynced: null,
          ipv4UnicastEntries: 511,
          ipv6UnicastEntries: 0,
        },
      ],
      vrfCount: 1,
      totalIpv4Entries: 93776,
      totalIpv6Entries: 0,
      totalMplsEntries: null,
      totalNextHops: null,
      allSynced: null,
      fibAnomalies: null,
      stale: false,
    }
    const eosHtml = renderToStaticMarkup(createElement(DeviceForwardingSection, { forwarding: eosSummary }))
    expect(eosHtml).toContain('FIB SUMMARY')
    expect(eosHtml).toContain('93.8k / 0')
    expect(eosHtml).not.toContain('MPLS / NH')

    // Desynced + anomalies + 8 VRFs collapses to 6 with faulted VRF sorted first
    const faulted: DeviceForwardingSummary = {
      instances: [
        ...Array.from({ length: 7 }, (_, i) => ({
          name: `VRF_${i + 1}`,
          routeDistinguisher: `65001:${i + 1}`,
          aftStateSynced: true,
          ipv4UnicastEntries: 100,
          ipv6UnicastEntries: 10,
        })),
        {
          name: 'VRF_BROKEN',
          routeDistinguisher: '<redacted-addr>',
          aftStateSynced: false,
          ipv4UnicastEntries: 8400,
          ipv6UnicastEntries: 70,
          fibAnomalies: 3,
        },
      ],
      vrfCount: 8,
      totalIpv4Entries: 9100,
      totalIpv6Entries: 140,
      totalMplsEntries: 672,
      totalNextHops: 50,
      allSynced: false,
      fibAnomalies: 3,
      stale: false,
    }
    const collapsed = renderToStaticMarkup(createElement(DeviceForwardingSection, { forwarding: faulted }))
    expect(collapsed).toContain('DESYNC')
    expect(collapsed).toContain('3 FIB ANOMALIES')
    expect(collapsed).toContain('background:#fee2e2;color:#b91c1c;white-space:nowrap">⚠ DESYNC<')
    expect(collapsed).toContain('background:#fef3c7;color:#92400e;white-space:nowrap">⚠ 3 FIB ANOMALIES<')
    expect(collapsed).toContain('background:#fee2e2;color:#b91c1c;white-space:nowrap">DESYNC<')
    expect(collapsed).toContain('background:#fef3c7;color:#92400e;white-space:nowrap">ANOM 3<')
    expect(collapsed).toContain('MPLS / NH')
    expect(collapsed).toContain('672 / 50')
    expect(collapsed).toContain('VRF_BROKEN')
    expect(collapsed).toContain('show all 8 VRFs')
    expect(collapsed.indexOf('VRF_BROKEN')).toBeLessThan(collapsed.indexOf('VRF_1'))
    expect(collapsed).not.toContain('VRF_7')

    const expanded = renderToStaticMarkup(createElement(DeviceForwardingSection, { forwarding: faulted, showAll: true }))
    expect(expanded).toContain('VRF_7')
    expect(expanded).toContain('show fewer')

    // Synced device with FIB anomalies only renders amber warning pills and amber VRF name (no red)
    const anomOnly: DeviceForwardingSummary = {
      instances: [
        {
          name: 'VRF_ANOM',
          routeDistinguisher: '65001:42',
          aftStateSynced: true,
          ipv4UnicastEntries: 500,
          ipv6UnicastEntries: 20,
          fibAnomalies: 2,
        },
      ],
      vrfCount: 1,
      totalIpv4Entries: 500,
      totalIpv6Entries: 20,
      totalMplsEntries: null,
      totalNextHops: null,
      allSynced: true,
      fibAnomalies: 2,
      stale: false,
    }
    const anomHtml = renderToStaticMarkup(createElement(DeviceForwardingSection, { forwarding: anomOnly }))
    expect(anomHtml).toContain('⚠ 2 FIB ANOMALIES')
    expect(anomHtml).toContain('ANOM 2')
    expect(anomHtml).toContain('background:#fef3c7;color:#92400e')
    expect(anomHtml).toContain('color:#92400e;font-weight:700')
    expect(anomHtml).not.toContain('#fee2e2')
    expect(anomHtml).not.toContain('#b91c1c')
  })

  test('test_DeviceBgpSection_sortsFaultsAndDefaultFirstAndCollapsesHighScaleVrfs', () => {
    expect(DeviceBgpSection({ bgp: null })).toBeNull()
    expect(
      DeviceBgpSection({
        bgp: {
          established: 0,
          total: 0,
          down: 0,
          evpnEstablished: 0,
          evpnTotal: 0,
          prefixesReceived: null,
          vrfs: [],
          stale: false,
        },
      }),
    ).toBeNull()

    const bgp: DeviceBgpSummary = {
      established: 14,
      total: 16,
      down: 2,
      evpnEstablished: 3,
      evpnTotal: 4,
      prefixesReceived: null,
      vrfs: [
        ...Array.from({ length: 6 }, (_, i) => ({
          networkInstance: `VRF_CUST_${i + 1}`,
          established: 2,
          total: 2,
          down: 0,
          prefixesReceived: 120 + i,
          prefixesInstalled: 120 + i,
          evpnEstablished: 0,
          evpnTotal: 0,
        })),
        {
          networkInstance: 'default',
          established: 4,
          total: 4,
          down: 0,
          prefixesReceived: 450,
          prefixesInstalled: 450,
          evpnEstablished: 3,
          evpnTotal: 4,
        },
        {
          networkInstance: 'VRF_ALERT',
          established: 0,
          total: 2,
          down: 2,
          prefixesReceived: null,
          prefixesInstalled: null,
          evpnEstablished: 0,
          evpnTotal: 0,
        },
      ],
      stale: true,
    }

    const collapsed = renderToStaticMarkup(createElement(DeviceBgpSection, { bgp }))
    expect(collapsed).toContain('BGP (gNMI)')
    expect(collapsed).toContain('STALE')
    expect(collapsed).toContain('⚠ 2 DOWN')
    expect(collapsed).toContain('EVPN 3/4')
    expect(collapsed).toContain('14 / 16 est')
    expect(collapsed).toContain('3 / 4')
    expect(collapsed).toContain('VRF_ALERT')
    expect(collapsed).toContain('default')
    expect(collapsed).toContain('VRFs (8)')
    expect(collapsed).toContain('show all 8 VRFs')
    expect(collapsed.indexOf('VRF_ALERT')).toBeLessThan(collapsed.indexOf('default'))
    expect(collapsed).not.toContain('VRF_CUST_6')

    const expanded = renderToStaticMarkup(createElement(DeviceBgpSection, { bgp, showAll: true }))
    expect(expanded).toContain('VRF_CUST_6')
    expect(expanded).toContain('show fewer')

    const allUpHtml = renderToStaticMarkup(
      createElement(DeviceBgpSection, {
        bgp: {
          established: 4,
          total: 4,
          down: 0,
          evpnEstablished: 2,
          evpnTotal: 2,
          prefixesReceived: 2500,
          vrfs: [],
          stale: false,
        },
      }),
    )
    expect(allUpHtml).toContain('ALL UP')
    expect(allUpHtml).toContain('EVPN 2/2')
    expect(allUpHtml).toContain('2.5k')
  })

  test('test_DeviceEvpnSection_preservesNullCountsSortsDownEsisFirstAndCollapses', () => {
    expect(DeviceEvpnSection({ evpn: null })).toBeNull()
    expect(
      DeviceEvpnSection({
        evpn: {
          eviCount: 0,
          l2VniCount: 0,
          l3VniCount: 0,
          macCount: null,
          type2Routes: null,
          type3Routes: null,
          type5Routes: null,
          esiCount: 0,
          esiDownCount: 0,
          esis: [],
          stale: false,
        },
      }),
    ).toBeNull()

    const noRoutesNoMacs: DeviceEvpnSummary = {
      eviCount: 4,
      l2VniCount: 2,
      l3VniCount: 2,
      macCount: null,
      type2Routes: null,
      type3Routes: null,
      type5Routes: null,
      esiCount: 1,
      esiDownCount: 0,
      esis: [
        {
          esi: '00:11:22:33:44:55:66:00:01:01',
          interface: 'Port-Channel10',
          operState: 'UP',
          designatedForwarder: true,
          redundancyMode: 'ALL_ACTIVE',
        },
      ],
      stale: false,
    }
    const cleanHtml = renderToStaticMarkup(createElement(DeviceEvpnSection, { evpn: noRoutesNoMacs }))
    expect(cleanHtml).toContain('EVPN (gNMI)')
    expect(cleanHtml).toContain('2 / 2')
    expect(cleanHtml).toContain('Port-Channel10')
    expect(cleanHtml).toContain('>DF<')
    expect(cleanHtml).not.toContain('MACs')
    expect(cleanHtml).not.toContain('routes (T2/T3/T5)')

    const partialAndFaulted: DeviceEvpnSummary = {
      eviCount: 12,
      l2VniCount: 10,
      l3VniCount: 2,
      macCount: 4200,
      type2Routes: 1800,
      type3Routes: null,
      type5Routes: 95,
      esiCount: 8,
      esiDownCount: 1,
      esis: [
        ...Array.from({ length: 7 }, (_, i) => ({
          esi: `00:11:22:33:44:55:66:00:00:0${i + 1}`,
          interface: `Port-Channel${i + 1}`,
          operState: 'UP',
          designatedForwarder: i % 2 === 0 ? true : false,
          redundancyMode: 'ALL_ACTIVE',
        })),
        {
          esi: '00:11:22:33:44:55:66:00:00:99',
          interface: 'Port-Channel99',
          operState: 'DOWN',
          designatedForwarder: false,
          redundancyMode: 'ALL_ACTIVE',
        },
      ],
      stale: true,
    }

    const collapsed = renderToStaticMarkup(createElement(DeviceEvpnSection, { evpn: partialAndFaulted }))
    expect(collapsed).toContain('STALE')
    expect(collapsed).toContain('⚠ 1 ESI DOWN')
    expect(collapsed).toContain('4.2k')
    expect(collapsed).toContain('1.8k / — / 95')
    expect(collapsed).toContain('NON-DF')
    expect(collapsed).toContain('show all 8 ESIs')
    expect(collapsed.indexOf('00:11:22:33:44:55:66:00:00:99')).toBeLessThan(
      collapsed.indexOf('00:11:22:33:44:55:66:00:00:01'),
    )
    expect(collapsed).not.toContain('Port-Channel7')

    const expanded = renderToStaticMarkup(createElement(DeviceEvpnSection, { evpn: partialAndFaulted, showAll: true }))
    expect(expanded).toContain('Port-Channel7')
    expect(expanded).toContain('show fewer')
  })

  test('test_DeviceVxlanSection_sortsDownVnisFirstOmitsNullDropsAndCollapses', () => {
    expect(DeviceVxlanSection({ vxlan: null })).toBeNull()
    expect(
      DeviceVxlanSection({
        vxlan: {
          interface: null,
          operState: null,
          sourceInterface: null,
          udpPort: null,
          l2VniCount: 0,
          l3VniCount: 0,
          vniDownCount: 0,
          remoteVtepCount: 0,
          dropPkts: null,
          vnis: [],
          stale: false,
        },
      }),
    ).toBeNull()

    const vxlan: DeviceVxlanSummary = {
      interface: 'Vxlan1',
      operState: 'UP',
      sourceInterface: 'Loopback1',
      udpPort: 4789,
      l2VniCount: 6,
      l3VniCount: 2,
      vniDownCount: 1,
      remoteVtepCount: 14,
      dropPkts: null,
      vnis: [
        ...Array.from({ length: 7 }, (_, i) => ({
          vni: 10100 + i,
          type: 'l2' as const,
          vlan: String(100 + i),
          vrf: null,
          operState: 'UP',
          floodVtepCount: 4,
        })),
        {
          vni: 50002,
          type: 'l3' as const,
          vlan: null,
          vrf: 'TENANT-DEV',
          operState: 'DOWN',
          floodVtepCount: null,
        },
      ],
      stale: false,
    }

    const collapsed = renderToStaticMarkup(createElement(DeviceVxlanSection, { vxlan }))
    expect(collapsed).toContain('VXLAN (gNMI)')
    expect(collapsed).toContain('Vxlan1 UP')
    expect(collapsed).toContain('⚠ 1 VNI DOWN')
    expect(collapsed).toContain('Vxlan1 · src Loopback1 · UDP 4789')
    expect(collapsed).toContain('6 / 2')
    expect(collapsed).toContain('14')
    expect(collapsed).not.toContain('drops')
    expect(collapsed).toContain('VNI 50002')
    expect(collapsed).toContain('VRF TENANT-DEV')
    expect(collapsed).toContain('4 VTEPs')
    expect(collapsed).toContain('show all 8 VNIs')
    expect(collapsed.indexOf('VNI 50002')).toBeLessThan(collapsed.indexOf('VNI 10100'))
    expect(collapsed).not.toContain('VNI 10106')

    const expanded = renderToStaticMarkup(createElement(DeviceVxlanSection, { vxlan, showAll: true }))
    expect(expanded).toContain('VNI 10106')
    expect(expanded).toContain('show fewer')

    const downTunnelHtml = renderToStaticMarkup(
      createElement(DeviceVxlanSection, {
        vxlan: {
          ...vxlan,
          operState: 'DOWN',
          dropPkts: 2400,
          vnis: [],
          stale: true,
        },
      }),
    )
    expect(downTunnelHtml).toContain('STALE')
    expect(downTunnelHtml).toContain('Vxlan1 DOWN')
    expect(downTunnelHtml).toContain('2.4k')
  })

  test('test_DevicePanel_placesFabricSectionsAfterForwarding', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(DevicePanel, {
          device: DEVICE,
          cables: [],
          napalmAvailable: false,
          nowMs: NOW_MS,
          onClose: vi.fn(),
          liveDevice: {
            forwarding: {
              instances: [],
              vrfCount: 2,
              totalIpv4Entries: 100,
              totalIpv6Entries: 10,
              totalMplsEntries: null,
              totalNextHops: null,
              allSynced: true,
              fibAnomalies: 0,
              stale: false,
            },
            bgp: {
              established: 4,
              total: 4,
              down: 0,
              evpnEstablished: 2,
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
              esiCount: 1,
              esiDownCount: 0,
              esis: [],
              stale: false,
            },
            vxlan: {
              interface: 'Vxlan1',
              operState: 'UP',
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
        }),
      ),
    )

    const fwdIdx = html.indexOf('Forwarding / FIB (gNMI)')
    const bgpIdx = html.indexOf('BGP (gNMI)')
    const evpnIdx = html.indexOf('EVPN (gNMI)')
    const vxlanIdx = html.indexOf('VXLAN (gNMI)')
    expect(fwdIdx).toBeGreaterThan(-1)
    expect(fwdIdx).toBeLessThan(bgpIdx)
    expect(bgpIdx).toBeLessThan(evpnIdx)
    expect(evpnIdx).toBeLessThan(vxlanIdx)
    client.clear()
  })

  test('test_deviceFabricSections_whitespaceOperStateAndMissingSummaryArrays_renderSafely', () => {
    const blankOperHtml = renderToStaticMarkup(
      createElement(DeviceVxlanSection, {
        vxlan: {
          interface: 'Vxlan1',
          operState: '   ',
          sourceInterface: 'Loopback1',
          udpPort: 4789,
          l2VniCount: 2,
          l3VniCount: 1,
          vniDownCount: 0,
          remoteVtepCount: 2,
          dropPkts: null,
          vnis: [],
          stale: false,
        },
      }),
    )
    expect(blankOperHtml).toContain('VXLAN (gNMI)')
    expect(blankOperHtml).not.toContain('#fee2e2')

    const bgpSummaryHtml = renderToStaticMarkup(
      createElement(DeviceBgpSection, {
        bgp: {
          established: 2,
          total: 2,
          down: 0,
          evpnEstablished: 2,
          evpnTotal: 2,
          prefixesReceived: 100,
          vrfs: undefined as unknown as [],
          stale: false,
        },
      }),
    )
    expect(bgpSummaryHtml).toContain('BGP (gNMI)')

    const evpnSummaryHtml = renderToStaticMarkup(
      createElement(DeviceEvpnSection, {
        evpn: {
          eviCount: 3,
          l2VniCount: 2,
          l3VniCount: 1,
          macCount: null,
          type2Routes: null,
          type3Routes: null,
          type5Routes: null,
          esiCount: 1,
          esiDownCount: 0,
          esis: undefined as unknown as [],
          stale: false,
        },
      }),
    )
    expect(evpnSummaryHtml).toContain('EVPN (gNMI)')

    const vxlanSummaryHtml = renderToStaticMarkup(
      createElement(DeviceVxlanSection, {
        vxlan: {
          interface: 'Vxlan1',
          operState: 'UP',
          sourceInterface: 'Loopback1',
          udpPort: 4789,
          l2VniCount: 2,
          l3VniCount: 1,
          vniDownCount: 0,
          remoteVtepCount: 2,
          dropPkts: null,
          vnis: undefined as unknown as [],
          stale: false,
        },
      }),
    )
    expect(vxlanSummaryHtml).toContain('VXLAN (gNMI)')
  })

  test('test_DeviceLiveHardwareSection_rendersTemperatureGaugesDescriptionsHeadroomOrderAndToggle', () => {
    const html = renderToStaticMarkup(
      createElement(DeviceLiveHardwareSection, {
        hardware: {
          totalPowerW: 250,
          powerCapacityW: 1000,
          maxTempC: 78,
          psuFaultCount: 0,
          fanFaultCount: 0,
          tempAlarmCount: 0,
          psus: [],
          fans: [],
          tempSensors: [
            { name: 'ASICDie0', instantC: 78.0, alarm: false, highWarnC: 95, highAlarmC: 105 },
            {
              name: 'TempSensorP1/2',
              description: 'Front-panel inlet',
              instantC: 43.0,
              alarm: false,
              highWarnC: 45,
              highAlarmC: 50,
            },
            { name: 'BoardAmbient', instantC: 52.0, alarm: false },
            { name: 'TempSensor3', instantC: 39.0, alarm: false, highWarnC: 70, highAlarmC: 80 },
            { name: 'TempSensor4', instantC: 38.0, alarm: false, highWarnC: 70, highAlarmC: 80 },
            { name: 'BoardMid', instantC: 41.0, alarm: false },
            { name: 'BoardCool', instantC: 34.0, alarm: false },
          ],
          stale: false,
        },
      }),
    )

    expect(html).toContain('Temperature (7)')
    expect(html).toContain('Front-panel inlet')
    expect(html).toContain('role="meter"')
    expect(html.match(/role="meter"/g)).toHaveLength(4)
    expect(html).toContain('52.0°C')
    expect(html).toContain('show all 7 sensors')
    // Tight-headroom intake (43°C / 45°C warn -> 2°C headroom) must rank ahead of hotter ASIC (78°C / 95°C warn -> 17°C headroom)
    expect(html.indexOf('Front-panel inlet')).toBeLessThan(html.indexOf('ASICDie0'))
    expect(html).not.toContain('BoardCool')

    // Expanded view shows all 7 sensors and collapse button, while unthresholded sensor still has no gauge
    const expanded = renderToStaticMarkup(
      createElement(DeviceLiveHardwareSection, {
        hardware: {
          totalPowerW: 250,
          powerCapacityW: 1000,
          maxTempC: 78,
          psuFaultCount: 0,
          fanFaultCount: 0,
          tempAlarmCount: 0,
          psus: [],
          fans: [],
          tempSensors: [
            { name: 'ASICDie0', instantC: 78.0, alarm: false, highWarnC: 95, highAlarmC: 105 },
            { name: 'BoardAmbient', instantC: 52.0, alarm: false },
            { name: 'TempSensor3', instantC: 39.0, alarm: false, highWarnC: 70, highAlarmC: 80 },
            { name: 'TempSensor4', instantC: 38.0, alarm: false, highWarnC: 70, highAlarmC: 80 },
            { name: 'BoardMid', instantC: 41.0, alarm: false },
            { name: 'BoardCool', instantC: 34.0, alarm: false },
          ],
          stale: false,
        },
        showAllTemps: true,
      }),
    )
    expect(expanded).toContain('BoardCool')
    expect(expanded).toContain('show fewer')
  })
})
