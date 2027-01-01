import { QueryClient } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  buildDeviceHealthAlarm,
  summarizeMapAlarms,
  wanAlarmCategory,
  WAN_OUTAGES_VERSION,
  type FleetDeviceAlarmsResponse,
  type MapAlarm,
  type WanOutageRecord,
  type WanOutagesResponse,
} from '@net3d/shared'
import {
  fleetAlarmsQueryOptions,
  resolveDeviceAlarmInspect,
  toFleetAlarmsState,
} from '../hooks/useFleetAlarms'
import type { DeviceIndexEntry } from '../lib/deviceSearch'
import {
  deriveTelemetryStatusBanner,
  filterDownAlarmsByCategory,
  filterMapAlarms,
  MapAlarmsPanel,
  missingTelemetryParts,
  resolveEffectiveAlarmFilter,
  type TelemetryFeedStatus,
} from './MapAlarmsPanel'
import { toCircuitTelemetryState } from '../hooks/useCircuitTelemetry'

afterEach(() => vi.unstubAllGlobals())

const ALL_OK: TelemetryFeedStatus = { circuits: 'ok', bgp: 'ok', topology: 'ok' }
const ALL_LOADING: TelemetryFeedStatus = { circuits: 'loading', bgp: 'loading', topology: 'loading' }
const ALL_ERROR: TelemetryFeedStatus = { circuits: 'error', bgp: 'error', topology: 'error' }
const PARTIAL_CIRCUITS: TelemetryFeedStatus = { circuits: 'error', bgp: 'ok', topology: 'ok' }

const DOWN_LINK_ALARM: MapAlarm = {
  id: 'link:ams~fra',
  kind: 'down',
  severity: 'crit',
  isDown: true,
  title: 'ams-core-1 ↔ fra-core-1',
  subtitle: 'ams ↔ fra · 100G',
  reasons: ['Port DOWN (ams-core-1:et-0/0/1)', 'IS-IS adjacency down'],
  target: {
    type: 'link',
    linkKey: 'ams~fra',
    siteA: 'ams',
    siteZ: 'fra',
    paths: [[[52.37, 4.89], [50.11, 8.68]]],
    requiredLayers: ['physical', 'isis'],
  },
}

const CRIT_SCRUB_ALARM: MapAlarm = {
  id: 'bgp:tls:scrub:64400',
  kind: 'scrub',
  severity: 'crit',
  isDown: false,
  title: 'tls · SCRUB-NET',
  subtitle: 'SCRUB · 1/1 up',
  reasons: ['DDoS scrubbing active'],
  target: {
    type: 'bgp',
    stubId: 'tls:scrub:64400',
    site: 'tls',
    category: 'scrub',
    latLng: [48.86, 2.35],
  },
}

const WARN_BGP_ALARM: MapAlarm = {
  id: 'bgp:fra2:ixp:DE-CIX',
  kind: 'bgp',
  severity: 'warn',
  isDown: false,
  title: 'fra2 · DE-CIX',
  subtitle: 'IXP · 1/2 up',
  reasons: ['BGP 1/2 sessions UP'],
  target: {
    type: 'bgp',
    stubId: 'fra2:ixp:DE-CIX',
    site: 'fra2',
    category: 'ixp',
    latLng: [50.11, 8.68],
  },
}

const DEVICE_WARN_ALARM: MapAlarm = {
  id: 'device:rtr-pe-bru02',
  kind: 'device',
  severity: 'warn',
  isDown: false,
  title: 'rtr-pe-bru02',
  subtitle: 'bru02',
  reasons: ['2 MAJOR alarms · NTP unsynchronized (0/4 reachable)'],
  target: {
    type: 'device',
    device: 'rtr-pe-bru02',
    site: 'bru02',
    latLng: [47.37, 8.54],
  },
}

const DEVICE_CRIT_ALARM: MapAlarm = {
  id: 'device:ams-core-1',
  kind: 'device',
  severity: 'crit',
  isDown: false,
  title: 'ams-core-1',
  subtitle: 'ams1',
  reasons: ['1 CRITICAL alarm', '1 PSU fault'],
  target: {
    type: 'device',
    device: 'ams-core-1',
    site: 'ams1',
    latLng: [52.37, 4.89],
  },
}

describe('deriveTelemetryStatusBanner', () => {
  test('test_deriveTelemetryStatusBanner_loadingUnreachablePartialAndOk', () => {
    expect(deriveTelemetryStatusBanner(ALL_LOADING)).toEqual({
      mode: 'loading',
      label: 'Checking alarms…',
    })
    expect(deriveTelemetryStatusBanner(ALL_ERROR)).toEqual({
      mode: 'unreachable',
      label: '⚠ Telemetry unreachable',
    })
    expect(deriveTelemetryStatusBanner(PARTIAL_CIRCUITS)).toEqual({
      mode: 'partial',
      label: '⚠ Partial telemetry: circuits unavailable',
    })
    expect(deriveTelemetryStatusBanner({ circuits: 'error', bgp: 'error', topology: 'ok' })).toEqual({
      mode: 'partial',
      label: '⚠ Partial telemetry: circuits, bgp unavailable',
    })
    expect(deriveTelemetryStatusBanner(ALL_OK)).toEqual({
      mode: 'ok',
      label: null,
    })
  })

  test('test_deriveTelemetryStatusBanner_missingParts_areNamed', () => {
    expect(deriveTelemetryStatusBanner({ ...ALL_OK, missingParts: ['device alarms'] })).toEqual({
      mode: 'partial',
      label: '⚠ Partial telemetry: device alarms unavailable',
    })
    expect(deriveTelemetryStatusBanner({ ...PARTIAL_CIRCUITS, missingParts: ['BFD'] }).label).toBe(
      '⚠ Partial telemetry: circuits, BFD unavailable',
    )
    expect(deriveTelemetryStatusBanner({ ...ALL_ERROR, missingParts: ['BFD'] }).mode).toBe('unreachable')
    expect(deriveTelemetryStatusBanner({ ...ALL_OK, missingParts: [] }).mode).toBe('ok')
  })

  test('test_missingTelemetryParts_answersWithGaps_giveReadableNamesOnce', () => {
    expect(missingTelemetryParts(['alarms', 'bgp'], ['bfd'], undefined, ['isis', 'alarms', 'new-part'])).toEqual([
      'device alarms', 'device BGP sessions', 'BFD', 'IS-IS adjacencies', 'new-part',
    ])
    expect(missingTelemetryParts(undefined)).toEqual([])
  })

  test('test_telemetryStates_answerWithGaps_passThemOn', () => {
    expect(toFleetAlarmsState({ alarms: [], updatedAt: '', unavailable: ['alarms'] }, false, false).unavailable).toEqual(['alarms'])
    expect(toCircuitTelemetryState({ circuits: {}, unavailable: ['bfd'] }, false, false).unavailable).toEqual(['bfd'])
  })

  test('test_deriveTelemetryStatusBanner_optionalDevicesFeedError_reportsPartial', () => {
    expect(
      deriveTelemetryStatusBanner({ circuits: 'ok', bgp: 'ok', topology: 'ok', devices: 'error' }),
    ).toEqual({
      mode: 'partial',
      label: '⚠ Partial telemetry: devices unavailable',
    })
    expect(
      deriveTelemetryStatusBanner({ circuits: 'error', bgp: 'error', topology: 'error', devices: 'error' }),
    ).toEqual({
      mode: 'unreachable',
      label: '⚠ Telemetry unreachable',
    })
    expect(
      deriveTelemetryStatusBanner({ circuits: 'ok', bgp: 'ok', topology: 'ok', devices: 'loading' }),
    ).toEqual({
      mode: 'loading',
      label: 'Checking alarms…',
    })
    expect(deriveTelemetryStatusBanner(ALL_OK)).toEqual({
      mode: 'ok',
      label: null,
    })
  })

  test('test_deriveTelemetryStatusBanner_optionalOutagesFeed_handlesLoadingErrorAndOmitted', () => {
    expect(
      deriveTelemetryStatusBanner({ circuits: 'ok', bgp: 'ok', topology: 'ok', outages: 'error' }),
    ).toEqual({
      mode: 'partial',
      label: '⚠ Partial telemetry: outages unavailable',
    })
    expect(
      deriveTelemetryStatusBanner({ circuits: 'ok', bgp: 'ok', topology: 'ok', outages: 'loading' }),
    ).toEqual({
      mode: 'loading',
      label: 'Checking alarms…',
    })
    expect(
      deriveTelemetryStatusBanner({
        circuits: 'error',
        bgp: 'error',
        topology: 'error',
        outages: 'error',
      }),
    ).toEqual({
      mode: 'unreachable',
      label: '⚠ Telemetry unreachable',
    })
    expect(deriveTelemetryStatusBanner(ALL_OK)).toEqual({
      mode: 'ok',
      label: null,
    })
  })
})

describe('filterMapAlarms', () => {
  test('test_filterMapAlarms_filtersAllDownCritAndWarn', () => {
    const alarms = [DOWN_LINK_ALARM, CRIT_SCRUB_ALARM, WARN_BGP_ALARM]
    expect(filterMapAlarms(alarms, 'all').map((a) => a.id)).toEqual([
      'link:ams~fra',
      'bgp:tls:scrub:64400',
      'bgp:fra2:ixp:DE-CIX',
    ])
    expect(filterMapAlarms(alarms, 'down').map((a) => a.id)).toEqual(['link:ams~fra'])
    expect(filterMapAlarms(alarms, 'crit').map((a) => a.id)).toEqual([
      'link:ams~fra',
      'bgp:tls:scrub:64400',
    ])
    expect(filterMapAlarms(alarms, 'warn').map((a) => a.id)).toEqual(['bgp:fra2:ixp:DE-CIX'])
  })

  test('test_filterMapAlarms_deviceFilter_returnsOnlyDeviceKind', () => {
    const alarms = [DOWN_LINK_ALARM, DEVICE_CRIT_ALARM, WARN_BGP_ALARM, DEVICE_WARN_ALARM]
    const counts = summarizeMapAlarms(alarms)
    expect(filterMapAlarms(alarms, 'all')).toHaveLength(counts.total)
    expect(filterMapAlarms(alarms, 'crit')).toHaveLength(counts.crit)
    expect(filterMapAlarms(alarms, 'warn')).toHaveLength(counts.warn)
    expect(filterMapAlarms(alarms, 'device').map((a) => a.id)).toEqual([
      'device:ams-core-1',
      'device:rtr-pe-bru02',
    ])
  })

  test('test_resolveEffectiveAlarmFilter_resetsHiddenDeviceFilterWhenZeroDeviceAlarms', () => {
    expect(resolveEffectiveAlarmFilter('device', 0)).toBe('all')
    expect(resolveEffectiveAlarmFilter('device', 2)).toBe('device')
    expect(resolveEffectiveAlarmFilter('down', 0)).toBe('down')
    expect(resolveEffectiveAlarmFilter('crit', 0)).toBe('crit')
    expect(resolveEffectiveAlarmFilter('warn', 0)).toBe('warn')
  })
})

describe('MapAlarmsPanel', () => {
  test('test_MapAlarmsPanel_neverShowsAllClearWhenLoadingOrUnreachable', () => {
    const base = {
      alarms: [] as MapAlarm[],
      open: true,
      onToggleOpen: vi.fn(),
      focusedAlarmId: null,
      onZoomAlarm: vi.fn(),
      onInspectAlarm: vi.fn(),
    }

    const loadingHtml = renderToStaticMarkup(createElement(MapAlarmsPanel, { ...base, feedStatus: ALL_LOADING }))
    expect(loadingHtml).toContain('Checking alarms…')
    expect(loadingHtml).not.toContain('All clear')

    const unreachableHtml = renderToStaticMarkup(createElement(MapAlarmsPanel, { ...base, feedStatus: ALL_ERROR }))
    expect(unreachableHtml).toContain('Telemetry unreachable')
    expect(unreachableHtml).not.toContain('All clear')

    const partialHtml = renderToStaticMarkup(createElement(MapAlarmsPanel, { ...base, feedStatus: PARTIAL_CIRCUITS }))
    expect(partialHtml).toContain('Telemetry partial')
    expect(partialHtml).not.toContain('All clear')

    const okHtml = renderToStaticMarkup(createElement(MapAlarmsPanel, { ...base, feedStatus: ALL_OK }))
    expect(okHtml).toContain('All clear')
  })

  test('test_MapAlarmsPanel_defaultsToCritFilterShowingCritAndHidingWarn', () => {
    const html = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [DOWN_LINK_ALARM, CRIT_SCRUB_ALARM, WARN_BGP_ALARM, DEVICE_WARN_ALARM],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
      }),
    )

    // Summary chips reflect all alarms, with Crit active by default
    expect(html).toContain('All (4)')
    expect(html).toContain('Crit (2)')
    expect(html).toContain('Warn (2)')
    expect(html).toContain('Devices (1)')
    // Critical/down alarms are rendered by default
    expect(html).toContain('ams-core-1 ↔ fra-core-1')
    expect(html).toContain('tls · SCRUB-NET')
    // Warn-only alarms are hidden until the user switches away from Crit
    expect(html).not.toContain('fra2 · DE-CIX')
    expect(html).not.toContain('rtr-pe-bru02')

    const warnOnlyHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [WARN_BGP_ALARM],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
      }),
    )
    expect(warnOnlyHtml).toContain('No crit alarms')
    expect(warnOnlyHtml).toContain('Show all')
    expect(warnOnlyHtml).not.toContain('fra2 · DE-CIX')
  })

  test('test_MapAlarmsPanel_rendersExpandedCardsCollapsedCountsAndPartialBanner', () => {
    const alarms = [DOWN_LINK_ALARM, WARN_BGP_ALARM]
    const expandedHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms,
        feedStatus: PARTIAL_CIRCUITS,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: 'link:ams~fra',
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
        initialFilter: 'all',
      }),
    )

    expect(expandedHtml).toContain('top:98px')
    expect(expandedHtml).toContain('max-height:max(140px, calc(100vh - 440px))')
    expect(expandedHtml).toContain('ALARMS')
    expect(expandedHtml).toContain('1 DOWN')
    expect(expandedHtml).toContain('1 WARN')
    expect(expandedHtml).toContain('Partial telemetry: circuits unavailable')
    expect(expandedHtml).toContain('ams-core-1 ↔ fra-core-1')
    expect(expandedHtml).toContain('Port DOWN (ams-core-1:et-0/0/1)')
    expect(expandedHtml).toContain('fra2 · DE-CIX')
    expect(expandedHtml).toContain('BGP 1/2 sessions UP')
    expect(expandedHtml).toContain('Zoom')
    expect(expandedHtml).toContain('Inspect')

    const collapsedHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms,
        feedStatus: ALL_OK,
        open: false,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
      }),
    )
    expect(collapsedHtml).toContain('1 DOWN')
    expect(collapsedHtml).toContain('1 WARN')
    expect(collapsedHtml).toContain('link-down-blink-pill')
  })

  test('test_MapAlarmsPanel_rendersOpticalThresholdGaugeInsideAlarmCard', () => {
    const opticAlarm: MapAlarm = {
      id: 'link:rom1~bud1',
      kind: 'optic',
      severity: 'crit',
      isDown: false,
      title: 'rom1 ↔ bud1',
      subtitle: 'rom1 ↔ bud1',
      reasons: ['rom-core-2:et-0/0/4 RX high alarm (-5.5 dBm · thr: warn -7.0 / alm -6.0 dBm)'],
      opticTypes: ['100GBASE-ER4'],
      opticGauges: [
        {
          label: 'rom-core-2:et-0/0/4 RX',
          pmd: '100GBASE-ER4',
          axis: 'rx',
          minDbm: -8.04,
          maxDbm: -5.56,
          severity: 'crit',
          lowAlarmDbm: -20.5,
          lowWarnDbm: -19.5,
          highWarnDbm: -7.02,
          highAlarmDbm: -5.99,
        },
      ],
      target: DOWN_LINK_ALARM.target,
    }
    const html = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [opticAlarm],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
      }),
    )
    expect(html).toContain('role="meter"')
    expect(html).toContain('100GBASE-ER4')
    expect(html).toContain('-20.5/-19.5')
    expect(html).toContain('-7.0/-6.0 dBm')
    expect(html).toContain('link-error-pulse-pill')
    expect(html).toContain('#ea580c')
  })

  test('test_MapAlarmsPanel_rendersScrubAlarmInWarmOrangeDistinctFromCrimsonDown', () => {
    const html = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [DOWN_LINK_ALARM, CRIT_SCRUB_ALARM],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
      }),
    )
    expect(html).toContain('link-down-blink-pill')
    expect(html).toContain('link-error-pulse-pill')
    expect(html).toContain('background:#ea580c')
  })

  test('test_MapAlarmsPanel_rendersDevBadgeAndDevicesChipWhenDeviceAlarmsPresent', () => {
    const withDeviceHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [DOWN_LINK_ALARM, DEVICE_WARN_ALARM],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
        initialFilter: 'all',
      }),
    )
    expect(withDeviceHtml).toContain('DEV')
    expect(withDeviceHtml).toContain('Devices (1)')
    expect(withDeviceHtml).toContain('rtr-pe-bru02')
    expect(withDeviceHtml).toContain('NTP unsynchronized')

    const withoutDeviceHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [DOWN_LINK_ALARM, WARN_BGP_ALARM],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
      }),
    )
    expect(withoutDeviceHtml).not.toContain('Devices (')
  })

  test('test_MapAlarmsPanel_rendersCritDeviceBadgeWithOrangePulse', () => {
    const html = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [DEVICE_CRIT_ALARM],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
      }),
    )
    expect(html).toContain('DEV')
    expect(html).toContain('link-error-pulse-pill')
    expect(html).toContain('color:#c2410c')
    expect(html).toContain('border:1px solid #ea580c')
  })

  test('test_MapAlarmsPanel_rendersFabricDeviceHealthAlarmsUnderDevBadgeAndDevicesChip', () => {
    const critFabricAlarm = buildDeviceHealthAlarm('ams1-lf-01', 'AMS1', {
      vxlan: {
        interface: 'Vxlan1',
        operState: 'DOWN',
        sourceInterface: 'Loopback1',
        udpPort: 4789,
        l2VniCount: 2,
        l3VniCount: 2,
        vniDownCount: 1,
        remoteVtepCount: 3,
        dropPkts: null,
        vnis: [],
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
      bgp: {
        established: 2,
        total: 4,
        down: 2,
        evpnEstablished: 1,
        evpnTotal: 2,
        prefixesReceived: null,
        vrfs: [],
        stale: false,
      },
    })
    expect(critFabricAlarm).not.toBeNull()

    const mapAlarm: MapAlarm = {
      id: `device:${critFabricAlarm!.device}`,
      kind: 'device',
      severity: critFabricAlarm!.severity,
      isDown: false,
      title: critFabricAlarm!.device,
      subtitle: critFabricAlarm!.site,
      reasons: critFabricAlarm!.reasons,
      target: {
        type: 'device',
        device: critFabricAlarm!.device,
        site: critFabricAlarm!.site,
        latLng: [52.37, 4.89],
      },
    }

    const html = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [mapAlarm],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
      }),
    )

    expect(html).toContain('DEV')
    expect(html).toContain('Devices (1)')
    expect(html).toContain('ams1-lf-01')
    expect(html).toContain('Vxlan1 DOWN')
    expect(html).toContain('1 VXLAN VNI down')
    expect(html).toContain('1 EVPN ESI down')
    expect(html).toContain('2 BGP sessions down')
    expect(html).toContain('link-error-pulse-pill')
  })

  test('test_filterDownAlarmsByCategory_filtersBackboneTransitIxAndPni', () => {
    const backboneDown: MapAlarm = {
      ...DOWN_LINK_ALARM,
      target: {
        type: 'link',
        linkKey: 'ams~fra',
        siteA: 'ams',
        siteZ: 'fra',
        paths: [[[52.37, 4.89], [50.11, 8.68]]],
        requiredLayers: ['physical', 'isis'],
        cids: ['CID-AMS-FRA-1'],
      },
    }
    const transitDown: MapAlarm = {
      id: 'bgp:ams:transit:1299',
      kind: 'down',
      severity: 'crit',
      isDown: true,
      title: 'ams · Arelion · AS1299',
      subtitle: 'TRANSIT · 0/2 up',
      reasons: ['All BGP sessions down (0/2)'],
      target: {
        type: 'bgp',
        stubId: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        latLng: [52.37, 4.89],
      },
    }
    const ixDown: MapAlarm = {
      id: 'bgp:fra2:ixp:DE-CIX',
      kind: 'down',
      severity: 'crit',
      isDown: true,
      title: 'fra2 · DE-CIX',
      subtitle: 'IXP · 0/2 up',
      reasons: ['Port DOWN (fra-peering-1:et-0/0/2)'],
      target: {
        type: 'bgp',
        stubId: 'fra2:ixp:DE-CIX',
        site: 'fra2',
        category: 'ixp',
        latLng: [50.11, 8.68],
      },
    }
    const pniDown: MapAlarm = {
      id: 'bgp:dc1:pni:13335',
      kind: 'down',
      severity: 'crit',
      isDown: true,
      title: 'dc1 · Cloudflare · AS13335',
      subtitle: 'PNI · 0/2 up',
      reasons: ['All BGP sessions down (0/2)'],
      target: {
        type: 'bgp',
        stubId: 'dc1:pni:13335',
        site: 'dc1',
        category: 'pni',
        latLng: [48.86, 2.35],
      },
    }
    // Fabric device alarms (Vxlan1 DOWN, EVPN ESI down, fabric BGP)
    // must return null from wanAlarmCategory and never enter any WAN Down category chip.
    const fabricDeviceAlarm: MapAlarm = {
      id: 'device:ams1-lf-01',
      kind: 'device',
      severity: 'crit',
      isDown: false,
      title: 'ams1-lf-01',
      subtitle: 'AMS1',
      reasons: ['Vxlan1 DOWN', '1 EVPN ESI down', '2 BGP sessions down'],
      target: {
        type: 'device',
        device: 'ams1-lf-01',
        site: 'AMS1',
        latLng: [52.37, 4.89],
      },
    }
    const syntheticDownDeviceAlarm: MapAlarm = {
      ...fabricDeviceAlarm,
      id: 'device:ams1-lf-02',
      isDown: true,
    }

    expect(wanAlarmCategory(fabricDeviceAlarm)).toBeNull()
    expect(wanAlarmCategory(syntheticDownDeviceAlarm)).toBeNull()

    const mixed = [backboneDown, transitDown, ixDown, pniDown, fabricDeviceAlarm, syntheticDownDeviceAlarm]
    expect(filterDownAlarmsByCategory(mixed, 'all').map((a) => a.id)).toEqual(mixed.map((a) => a.id))
    expect(filterDownAlarmsByCategory(mixed, 'backbone').map((a) => a.id)).toEqual(['link:ams~fra'])
    expect(filterDownAlarmsByCategory(mixed, 'transit').map((a) => a.id)).toEqual(['bgp:ams:transit:1299'])
    expect(filterDownAlarmsByCategory(mixed, 'ixp').map((a) => a.id)).toEqual(['bgp:fra2:ixp:DE-CIX'])
    expect(filterDownAlarmsByCategory(mixed, 'pni').map((a) => a.id)).toEqual(['bgp:dc1:pni:13335'])
    expect(filterDownAlarmsByCategory(mixed, 'scrub')).toEqual([])
  })

  test('test_MapAlarmsPanel_downViewShowsCategoryBadgesDurationFlapsAndDashboardButton', () => {
    const nowMs = Date.parse('2026-12-08T12:00:00Z')
    const backboneDown: MapAlarm = {
      ...DOWN_LINK_ALARM,
      target: {
        type: 'link',
        linkKey: 'ams~fra',
        siteA: 'ams',
        siteZ: 'fra',
        paths: [[[52.37, 4.89], [50.11, 8.68]]],
        requiredLayers: ['physical', 'isis'],
        cids: ['CID-AMS-FRA-1'],
      },
    }
    const transitDown: MapAlarm = {
      id: 'bgp:ams:transit:1299',
      kind: 'down',
      severity: 'crit',
      isDown: true,
      title: 'ams · Arelion · AS1299',
      subtitle: 'TRANSIT · 0/2 up',
      reasons: ['All BGP sessions down (0/2)'],
      target: {
        type: 'bgp',
        stubId: 'ams:transit:1299',
        site: 'ams',
        category: 'transit',
        latLng: [52.37, 4.89],
      },
    }
    const pniDown: MapAlarm = {
      id: 'bgp:dc1:pni:13335',
      kind: 'down',
      severity: 'crit',
      isDown: true,
      title: 'dc1 · Cloudflare · AS13335',
      subtitle: 'PNI · 0/2 up',
      reasons: ['All BGP sessions down (0/2)'],
      target: {
        type: 'bgp',
        stubId: 'dc1:pni:13335',
        site: 'dc1',
        category: 'pni',
        latLng: [48.86, 2.35],
      },
    }

    const activeBackbone: WanOutageRecord = {
      id: 'circuit:CID-AMS-FRA-1',
      category: 'backbone',
      status: 'down',
      title: 'ams-core-1 ↔ fra-core-1',
      subtitle: 'AMS1 ↔ FRA1 · 100G',
      sites: ['AMS1', 'FRA1'],
      devices: ['ams-core-1', 'fra-core-1'],
      interfaces: ['ams-core-1:et-0/0/1'],
      cids: ['CID-AMS-FRA-1'],
      provider: 'Telia',
      asn: null,
      capacityBps: 100e9,
      reasons: ['Port DOWN'],
      startedAt: '2026-12-08T09:45:00Z', // 2h 15m before nowMs
      lastSeenAt: '2026-12-08T12:00:00Z',
      recoveredAt: null,
      durationSec: null,
      target: { type: 'circuit', cid: 'CID-AMS-FRA-1', siteA: 'AMS1', siteZ: 'FRA1' },
    }
    const activeTransit: WanOutageRecord = {
      id: 'bgp:ams:transit:1299',
      category: 'transit',
      status: 'down',
      title: 'ams · Arelion · AS1299',
      subtitle: 'TRANSIT · 0/2 up',
      sites: ['ams'],
      devices: ['ams-peering-1'],
      interfaces: ['ams-peering-1:et-0/0/3'],
      cids: [],
      provider: 'Arelion',
      asn: 1299,
      capacityBps: 100e9,
      reasons: ['All BGP sessions down (0/2)'],
      startedAt: '2026-12-08T11:30:00Z', // 30m before nowMs
      lastSeenAt: '2026-12-08T12:00:00Z',
      recoveredAt: null,
      durationSec: null,
      target: { type: 'bgp', stubId: 'ams:transit:1299', site: 'ams', category: 'transit' },
    }
    const priorFlap1: WanOutageRecord = {
      ...activeBackbone,
      status: 'recovered',
      startedAt: '2026-12-08T02:00:00Z',
      lastSeenAt: '2026-12-08T02:10:00Z',
      recoveredAt: '2026-12-08T02:10:00Z',
      durationSec: 600,
    }
    const priorFlap2: WanOutageRecord = {
      ...activeBackbone,
      status: 'recovered',
      startedAt: '2026-12-08T06:00:00Z',
      lastSeenAt: '2026-12-08T06:05:00Z',
      recoveredAt: '2026-12-08T06:05:00Z',
      durationSec: 300,
    }
    const otherRecovered: WanOutageRecord = {
      ...activeTransit,
      id: 'bgp:fra2:ixp:DE-CIX',
      category: 'ixp',
      status: 'recovered',
      startedAt: '2026-12-08T04:00:00Z',
      lastSeenAt: '2026-12-08T04:15:00Z',
      recoveredAt: '2026-12-08T04:15:00Z',
      durationSec: 900,
      target: { type: 'bgp', stubId: 'fra2:ixp:DE-CIX', site: 'fra2', category: 'ixp' },
    }
    const wanOutages: WanOutagesResponse = {
      version: WAN_OUTAGES_VERSION,
      active: [activeBackbone, activeTransit],
      adminDown: [],
      history: [priorFlap1, priorFlap2, otherRecovered],
      summary: {
        activeTotal: 2,
        adminDownTotal: 0,
        recovered24h: 3,
        byCategory: { backbone: 1, transit: 1, ixp: 0, pni: 0, scrub: 0 },
        adminDownByCategory: { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 },
      },
      lastPolledAt: '2026-12-08T12:00:00Z',
      updatedAt: '2026-12-08T12:00:00Z',
    }

    const html = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [backboneDown, transitDown, pniDown, WARN_BGP_ALARM],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
        wanOutages,
        onOpenDownDashboard: vi.fn(),
        initialFilter: 'down',
        nowMs,
      }),
    )

    // Category pills on down cards
    expect(html).toContain('WAN')
    expect(html).toContain('TRANSIT')
    expect(html).toContain('PNI')
    // Category sub-filter toolbar chips + Dashboard button
    expect(html).toContain('Transit')
    expect(html).toContain('IX')
    expect(html).toContain('Dashboard ⤢')
    // Scrub has 0 down alarms so Scrub chip should be omitted
    expect(html).not.toContain('Scrub')
    // Duration and flaps (> 1 only)
    expect(html).toContain('Down 2h 15m')
    expect(html).toContain('3× / 24h')
    expect(html).toContain('Down 30m')
    expect(html).not.toContain('1× / 24h')
    // Recovered 24h footer
    expect(html).toContain('3 recovered (24h) · Open Dashboard ⤢')
  })

  test('test_MapAlarmsPanel_downViewSeparatesAdminDownSectionWithoutInflatingDownCount', () => {
    const nowMs = Date.parse('2026-12-08T12:00:00Z')
    const adminDownCircuit: WanOutageRecord = {
      id: 'circuit:CID-MAINT-1',
      category: 'backbone',
      status: 'admin_down',
      title: 'ams-core-2 ↔ lon-core-1',
      subtitle: 'AMS1 ↔ LON1 · 100G',
      sites: ['AMS1', 'LON1'],
      devices: ['ams-core-2', 'lon-core-1'],
      interfaces: ['ams-core-2:et-0/0/8'],
      cids: ['CID-MAINT-1'],
      provider: 'Zayo',
      asn: null,
      capacityBps: 100e9,
      reasons: ['Admin shut (maintenance window)'],
      startedAt: '2026-12-08T08:00:00Z', // 4h before nowMs
      lastSeenAt: '2026-12-08T12:00:00Z',
      recoveredAt: null,
      durationSec: null,
      target: { type: 'circuit', cid: 'CID-MAINT-1', siteA: 'AMS1', siteZ: 'LON1' },
    }
    const adminDownTransit: WanOutageRecord = {
      id: 'bgp:lon1:transit:3356',
      category: 'transit',
      status: 'admin_down',
      title: 'lon1 · Lumen · AS3356',
      subtitle: 'TRANSIT · admin shut',
      sites: ['lon1'],
      devices: ['lon-peering-1'],
      interfaces: ['lon-peering-1:et-0/0/4'],
      cids: [],
      provider: 'Lumen',
      asn: 3356,
      capacityBps: 100e9,
      reasons: ['Admin shut'],
      startedAt: '2026-12-08T10:30:00Z', // 1h 30m before nowMs
      lastSeenAt: '2026-12-08T12:00:00Z',
      recoveredAt: null,
      durationSec: null,
      target: { type: 'bgp', stubId: 'lon1:transit:3356', site: 'lon1', category: 'transit' },
    }
    const wanOutages: WanOutagesResponse = {
      version: WAN_OUTAGES_VERSION,
      active: [],
      adminDown: [adminDownCircuit, adminDownTransit],
      history: [],
      summary: {
        activeTotal: 0,
        adminDownTotal: 2,
        recovered24h: 0,
        byCategory: { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 },
        adminDownByCategory: { backbone: 1, transit: 1, ixp: 0, pni: 0, scrub: 0 },
      },
      lastPolledAt: '2026-12-08T12:00:00Z',
      updatedAt: '2026-12-08T12:00:00Z',
    }

    const expandedHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [DOWN_LINK_ALARM],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
        wanOutages,
        onZoomOutage: vi.fn(),
        onInspectOutage: vi.fn(),
        initialFilter: 'down',
        initialShowAdminDown: true,
        nowMs,
      }),
    )

    // The header and Down tab MUST stay at 1, never inflated by 2 adminDown records
    expect(expandedHtml).toContain('1 DOWN')
    expect(expandedHtml).toContain('Down (1)')
    expect(expandedHtml).not.toContain('3 DOWN')
    expect(expandedHtml).not.toContain('Down (3)')

    // Collapsible Admin Down section contents
    const adminSectionStart = expandedHtml.indexOf('Admin Down (2)')
    expect(adminSectionStart).toBeGreaterThan(-1)
    const adminSectionHtml = expandedHtml.slice(adminSectionStart)
    expect(adminSectionHtml).toContain('ADMIN DOWN')
    expect(adminSectionHtml).toContain('Shut 4h')
    expect(adminSectionHtml).toContain('Shut 1h 30m')
    expect(adminSectionHtml).toContain('ams-core-2 ↔ lon-core-1')
    expect(adminSectionHtml).toContain('lon1 · Lumen · AS3356')
    expect(adminSectionHtml).toContain('Zoom')
    expect(adminSectionHtml).toContain('Inspect')
    // Zero blinking classes in Admin Down section
    expect(adminSectionHtml).not.toContain('link-down-blink-pill')

    // Collapsed by default when initialShowAdminDown is false/omitted
    const collapsedAdminHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [DOWN_LINK_ALARM],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
        wanOutages,
        initialFilter: 'down',
        nowMs,
      }),
    )
    expect(collapsedAdminHtml).toContain('Admin Down (2)')
    expect(collapsedAdminHtml).not.toContain('ams-core-2 ↔ lon-core-1')

    // Collapsed panel pill also never inflates DOWN count
    const collapsedPillHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [DOWN_LINK_ALARM],
        feedStatus: ALL_OK,
        open: false,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
        wanOutages,
        nowMs,
      }),
    )
    expect(collapsedPillHtml).toContain('1 DOWN')
    expect(collapsedPillHtml).not.toContain('3 DOWN')
  })

  test('test_MapAlarmsPanel_zeroActiveAlarmsWithAdminDownOrHistory_keepsAllClearWithDashboardAction', () => {
    const adminDownRec: WanOutageRecord = {
      id: 'circuit:CID-MAINT-1',
      category: 'backbone',
      status: 'admin_down',
      title: 'ams-core-2 ↔ lon-core-1',
      subtitle: 'AMS1 ↔ LON1',
      sites: ['AMS1', 'LON1'],
      devices: ['ams-core-2', 'lon-core-1'],
      interfaces: [],
      cids: ['CID-MAINT-1'],
      provider: null,
      asn: null,
      capacityBps: 100e9,
      reasons: ['Admin shut'],
      startedAt: '2026-12-08T08:00:00Z',
      lastSeenAt: '2026-12-08T12:00:00Z',
      recoveredAt: null,
      durationSec: null,
      target: { type: 'circuit', cid: 'CID-MAINT-1', siteA: 'AMS1', siteZ: 'LON1' },
    }
    const recoveredRec: WanOutageRecord = {
      ...adminDownRec,
      id: 'circuit:CID-REC-1',
      status: 'recovered',
      recoveredAt: '2026-12-08T11:00:00Z',
      durationSec: 600,
    }
    const withBoth: WanOutagesResponse = {
      version: WAN_OUTAGES_VERSION,
      active: [],
      adminDown: [adminDownRec, { ...adminDownRec, id: 'circuit:CID-MAINT-2' }],
      history: [recoveredRec, { ...recoveredRec, id: 'circuit:CID-REC-2' }, { ...recoveredRec, id: 'circuit:CID-REC-3' }],
      summary: {
        activeTotal: 0,
        adminDownTotal: 2,
        recovered24h: 3,
        byCategory: { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 },
        adminDownByCategory: { backbone: 2, transit: 0, ixp: 0, pni: 0, scrub: 0 },
      },
      lastPolledAt: '2026-12-08T12:00:00Z',
      updatedAt: '2026-12-08T12:00:00Z',
    }
    const emptyOutages: WanOutagesResponse = {
      ...withBoth,
      adminDown: [],
      history: [],
      summary: {
        activeTotal: 0,
        adminDownTotal: 0,
        recovered24h: 0,
        byCategory: { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 },
        adminDownByCategory: { backbone: 0, transit: 0, ixp: 0, pni: 0, scrub: 0 },
      },
    }

    const base = {
      alarms: [] as MapAlarm[],
      feedStatus: ALL_OK,
      open: true,
      onToggleOpen: vi.fn(),
      focusedAlarmId: null,
      onZoomAlarm: vi.fn(),
      onInspectAlarm: vi.fn(),
    }

    // With adminDown + history + onOpenDownDashboard: clickable button preserving ✓ All clear + secondary counts
    const clickableHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        ...base,
        wanOutages: withBoth,
        onOpenDownDashboard: vi.fn(),
      }),
    )
    expect(clickableHtml).toContain('<button')
    expect(clickableHtml).toContain('✓ All clear')
    expect(clickableHtml).toContain('· 2 shut')
    expect(clickableHtml).toContain('· 3 rec')
    expect(clickableHtml).not.toContain('link-down-blink-pill')

    // With history only (no adminDown) + onOpenDownDashboard
    const historyOnlyHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        ...base,
        wanOutages: {
          ...withBoth,
          adminDown: [],
          summary: { ...withBoth.summary, adminDownTotal: 0 },
        },
        onOpenDownDashboard: vi.fn(),
      }),
    )
    expect(historyOnlyHtml).toContain('<button')
    expect(historyOnlyHtml).toContain('✓ All clear')
    expect(historyOnlyHtml).not.toContain('shut')
    expect(historyOnlyHtml).toContain('· 3 rec')

    // With empty adminDown & history: exact existing non-button ✓ All clear pill
    const emptyHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        ...base,
        wanOutages: emptyOutages,
        onOpenDownDashboard: vi.fn(),
      }),
    )
    expect(emptyHtml).toContain('role="status"')
    expect(emptyHtml).toContain('✓ All clear')
    expect(emptyHtml).not.toContain('<button')
    expect(emptyHtml).not.toContain('shut')
    expect(emptyHtml).not.toContain('rec')

    // Without onOpenDownDashboard: exact existing non-button ✓ All clear pill
    const noHandlerHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        ...base,
        wanOutages: withBoth,
      }),
    )
    expect(noHandlerHtml).toContain('role="status"')
    expect(noHandlerHtml).toContain('✓ All clear')
    expect(noHandlerHtml).not.toContain('<button')
  })
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

const SAMPLE_FLEET_RESPONSE: FleetDeviceAlarmsResponse = {
  alarms: [
    {
      device: 'rtr-pe-bru02',
      site: 'bru02',
      severity: 'warn',
      criticalAlarmCount: 0,
      majorAlarmCount: 2,
      minorAlarmCount: 0,
      reasons: ['2 MAJOR alarms', 'NTP unsynchronized (0/4 reachable)'],
    },
  ],
  updatedAt: '2026-12-06T20:00:00Z',
}

describe('useFleetAlarms helpers', () => {
  test('test_fleetAlarmsQueryOptions_pollsEvery15sAndHandles404And503', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(SAMPLE_FLEET_RESPONSE))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const options = fleetAlarmsQueryOptions('netbox')
    expect(options.queryKey).toEqual(['fleet-alarms', 'netbox'])
    const data = await client.fetchQuery(options)
    expect(data).toEqual(SAMPLE_FLEET_RESPONSE)
    expect(fetchMock).toHaveBeenCalledWith('/api/telemetry/alarms', expect.anything())
    const query = client.getQueryCache().find({ queryKey: ['fleet-alarms', 'netbox'], exact: true })!
    const interval = options.refetchInterval
    expect(typeof interval === 'function' ? interval(query as never) : interval).toBe(15_000)
    expect(options.refetchIntervalInBackground).toBe(false)
    expect(options.retry).toBe(false)

    await client.fetchQuery(fleetAlarmsQueryOptions('infrahub'))
    expect(fetchMock).toHaveBeenCalledWith('/api-infrahub/telemetry/alarms', expect.anything())

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'not found' }, 404)))
    expect(await client.fetchQuery({ ...fleetAlarmsQueryOptions('netbox'), staleTime: 0 })).toEqual({
      alarms: [],
      updatedAt: '',
    })

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, 503)))
    await expect(client.fetchQuery({ ...fleetAlarmsQueryOptions('netbox'), staleTime: 0 })).rejects.toThrow('HTTP 503')
    client.clear()
  })

  test('test_toFleetAlarmsState_reportsLoadingErrorAndAlarms', () => {
    expect(toFleetAlarmsState(undefined, true, false)).toEqual({
      alarms: [],
      isLoading: true,
      isError: false,
    })
    expect(toFleetAlarmsState(SAMPLE_FLEET_RESPONSE, false, true)).toEqual({
      alarms: [],
      isLoading: false,
      isError: true,
    })
    expect(toFleetAlarmsState(SAMPLE_FLEET_RESPONSE, false, false)).toEqual({
      alarms: SAMPLE_FLEET_RESPONSE.alarms,
      isLoading: false,
      isError: false,
    })
  })

  test('test_resolveDeviceAlarmInspect_resolvesRackedDeviceAndFallsBackToSite', () => {
    const entries: DeviceIndexEntry[] = [
      {
        id: 'dev-1',
        name: 'rtr-pe-bru02',
        siteName: 'bru02',
        rackId: 'rack-a1',
        rackName: 'A1',
        position: 42,
        roleName: 'Core Router',
        roleColor: '2563eb',
        model: 'MX204',
        status: 'active',
      },
      {
        id: 'dev-2',
        name: 'unracked-edge-01',
        siteName: 'ams1',
        rackId: '',
        rackName: '',
        position: null,
        roleName: 'Router',
        roleColor: '2563eb',
        model: 'NCS540',
        status: 'active',
        unracked: true,
      },
    ]

    expect(resolveDeviceAlarmInspect({ device: 'rtr-pe-bru02', site: 'bru02' }, entries)).toEqual({
      kind: 'device',
      target: { siteName: 'bru02', rackId: 'rack-a1', deviceId: 'dev-1' },
    })
    expect(resolveDeviceAlarmInspect({ device: 'unracked-edge-01', site: 'ams1' }, entries)).toEqual({
      kind: 'device',
      target: { siteName: 'ams1', rackId: '', deviceId: 'dev-2' },
    })
    expect(resolveDeviceAlarmInspect({ device: 'rtr-pe-bru', site: 'bru02' }, entries)).toEqual({
      kind: 'site',
      siteName: 'bru02',
    })
    expect(resolveDeviceAlarmInspect({ device: 'rtr-pe-bru02', site: 'bru02' }, undefined)).toEqual({
      kind: 'site',
      siteName: 'bru02',
    })
  })

  test('test_resolveDeviceAlarmInspect_duplicateHostnameAcrossSites_matchesTargetSite', () => {
    const entries: DeviceIndexEntry[] = [
      {
        id: 'ams-unracked',
        name: 'edge-01',
        siteName: 'AMS1',
        rackId: '',
        rackName: '',
        position: null,
        roleName: 'Router',
        roleColor: '2563eb',
        model: 'NCS540',
        status: 'active',
        unracked: true,
      },
      {
        id: 'fra-racked',
        name: 'edge-01',
        siteName: 'FRA1',
        rackId: 'fra-r1',
        rackName: 'FRA-R1',
        position: 10,
        roleName: 'Router',
        roleColor: '2563eb',
        model: 'NCS540',
        status: 'active',
      },
    ]

    expect(resolveDeviceAlarmInspect({ device: 'edge-01', site: 'FRA1' }, entries)).toEqual({
      kind: 'device',
      target: { siteName: 'FRA1', rackId: 'fra-r1', deviceId: 'fra-racked' },
    })
    expect(resolveDeviceAlarmInspect({ device: 'edge-01', site: 'AMS1' }, entries)).toEqual({
      kind: 'device',
      target: { siteName: 'AMS1', rackId: '', deviceId: 'ams-unracked' },
    })
  })

  test('test_resolveEffectiveAlarmFilter_deviceFeedError_preservesDeviceFilter', () => {
    expect(resolveEffectiveAlarmFilter('device', 0, false)).toBe('all')
    expect(resolveEffectiveAlarmFilter('device', 0, true)).toBe('device')
  })

  test('test_toFleetAlarmsState_transientErrorWithCachedData_retainsAlarmsAndFlagsError', () => {
    const sample: FleetDeviceAlarmsResponse = {
      alarms: [
        {
          device: 'ams-core-1',
          site: 'ams1',
          severity: 'crit',
          reasons: ['1 PSU fault'],
          criticalAlarmCount: 1,
          majorAlarmCount: 0,
          minorAlarmCount: 0,
        },
      ],
      updatedAt: '2026-12-08T00:00:00Z',
    }
    const retained = toFleetAlarmsState(sample, false, true, true)
    expect(retained.alarms).toHaveLength(1)
    expect(retained.isError).toBe(true)
    const cleared = toFleetAlarmsState(sample, false, true, false)
    expect(cleared.alarms).toEqual([])
    expect(cleared.isError).toBe(true)
  })

  test('test_MapAlarmsPanel_rendersDeviceTempAlarmGauges', () => {
    const tempAlarm: MapAlarm = {
      id: 'device:bl631',
      kind: 'device',
      severity: 'warn',
      isDown: false,
      title: 'bl631',
      subtitle: 'ams1',
      reasons: ['1 temp warning'],
      tempGauges: [
        {
          label: 'TempSensorP1/2',
          description: 'Front-panel inlet',
          tempC: 47.5,
          severity: 'warn',
          lowAlarmC: null,
          lowWarnC: null,
          highWarnC: 45,
          highAlarmC: 55,
          highShutdownC: 65,
        },
      ],
      target: {
        type: 'device',
        device: 'bl631',
        site: 'ams1',
        latLng: [52.37, 4.9],
      },
    }
    const html = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [tempAlarm],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
        initialFilter: 'all',
      }),
    )
    expect(html).toContain('role="meter"')
    expect(html).toContain('Front-panel inlet')
    expect(html).toContain('47.5°C')
    expect(html).toContain('45/55 °C')
    expect(html).toContain('shutdown 65°C')
  })

  test('test_MapAlarmsPanel_mobileMode_rendersInlineInsideBottomSheet', () => {
    const html = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [DOWN_LINK_ALARM],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
        initialFilter: 'all',
        mobile: true,
      }),
    )
    expect(html).toContain('width:100%')
    expect(html).not.toContain('top:98px')
    expect(html).not.toContain('position:absolute')
    expect(html).not.toContain('aria-label="Collapse map alarms"')
    expect(html).toContain('ams-core-1 ↔ fra-core-1')

    const emptyHtml = renderToStaticMarkup(
      createElement(MapAlarmsPanel, {
        alarms: [],
        feedStatus: ALL_OK,
        open: true,
        onToggleOpen: vi.fn(),
        focusedAlarmId: null,
        onZoomAlarm: vi.fn(),
        onInspectAlarm: vi.fn(),
        mobile: true,
      }),
    )
    expect(emptyHtml).not.toContain('top:98px')
    expect(emptyHtml).toContain('All clear')
  })
})
