import { describe, expect, test } from 'vitest'
import type {
  LogicalEdge,
  LogicalGraph,
  LogicalLayer,
  LogicalNode,
  CircuitGroup,
  SiteTelemetry,
  TopologyCable,
  LinkDirs,
} from '@net3d/shared'
import { buildLogicalGraph, linkDirections } from '@net3d/shared'
import type { SiteDevice, SiteRack } from '../hooks/useSiteDetail'
import type { ViewLevel, ViewMode, ColorMode, CableColorMode } from '../store/useAppStore'
import type { Capabilities } from '../hooks/useCapabilities'
import { theme } from '../theme'
import { utilColor } from './liveTelemetry'
import {
  isLogicalActive,
  viewFlags,
  effectiveRackCableMode,
  effectiveSiteCableMode,
  findDevice,
  graphInput,
  siteEdgeDirs,
  siteEdgeLive,
  riserLive,
  edgeStyle,
  edgeTooltip,
  edgeTooltipRows,
  riserTooltipRows,
  nodeClickAction,
  visibleLayers,
  isEdgeHidden,
  nodeTooltipRows,
} from './logicalView'

// ─────────────────────────────────────────────────────────────────────────────
// Test fixtures
// ─────────────────────────────────────────────────────────────────────────────

const NO_CAPS: Capabilities = {
  backend: 'netbox',
  version: null,
  napalmAvailable: false,
  liveUpdatesAvailable: false,
  telemetryAvailable: false,
  historyAvailable: false,
  powerTelemetryAvailable: false,
}

const NAPALM_ONLY: Capabilities = { ...NO_CAPS, napalmAvailable: true }
const TELEMETRY_ONLY: Capabilities = { ...NO_CAPS, telemetryAvailable: true }
const BOTH_CAPS: Capabilities = { ...NO_CAPS, napalmAvailable: true, telemetryAvailable: true }

function dev(name: string, rackId = 'r1'): { id: string; name: string } {
  return { id: `dev-${name}`, name }
}

function rack(id: string, ...devices: { id: string; name: string }[]): SiteRack {
  return {
    id,
    name: `rack-${id}`,
    uHeight: 42,
    location: null,
    devices: devices.map((d) => ({
      ...d,
      position: 1,
      face: 'FRONT',
      roleName: 'router',
      roleColor: 'cccccc',
      uHeight: 1,
      model: 'test',
      manufacturer: 'test',
      isFullDepth: false,
      status: 'active',
    })),
  }
}

interface StateInput {
  viewMode?: ViewMode
  level?: ViewLevel
  siteDetail?: { racks: SiteRack[] } | null
  selectedDevice?: { id: string } | null
  editModeActive?: boolean
  logicalEditActive?: boolean
  cableColorMode?: CableColorMode
  dcLinksVisible?: boolean
  colorMode?: ColorMode
  physicalMapAllowed?: boolean
  isMobile?: boolean
}

function state(s: StateInput) {
  return {
    viewMode: s.viewMode ?? 'physical',
    level: s.level ?? 'map',
    siteDetail: s.siteDetail ?? null,
    selectedDevice: s.selectedDevice ?? null,
    editModeActive: s.editModeActive ?? false,
    logicalEditActive: s.logicalEditActive ?? false,
    cableColorMode: (s.cableColorMode ?? 'medium') as CableColorMode,
    dcLinksVisible: s.dcLinksVisible ?? false,
    colorMode: (s.colorMode ?? 'none') as ColorMode,
    ...(s.physicalMapAllowed !== undefined ? { physicalMapAllowed: s.physicalMapAllowed } : {}),
    ...(s.isMobile !== undefined ? { isMobile: s.isMobile } : {}),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// isLogicalActive
// ─────────────────────────────────────────────────────────────────────────────

describe('isLogicalActive', () => {
  test('test_isLogicalActive_noCapabilities_false', () => {
    expect(isLogicalActive('logical', 'site', NO_CAPS)).toBe(false)
    expect(isLogicalActive('logical', 'map', NO_CAPS)).toBe(false)
  })

  test('test_isLogicalActive_rack_false', () => {
    // Rack level is always physical
    expect(isLogicalActive('physical', 'rack', BOTH_CAPS)).toBe(false)
    expect(isLogicalActive('logical', 'rack', BOTH_CAPS)).toBe(false)
  })

  test('test_isLogicalActive_napalmOnlySite_true', () => {
    // Site: either capability suffices
    expect(isLogicalActive('logical', 'site', NAPALM_ONLY)).toBe(true)
  })

  test('test_isLogicalActive_napalmOnlyMap_false', () => {
    // Map: telemetryAvailable only (NAPALM is never queried at map level)
    expect(isLogicalActive('logical', 'map', NAPALM_ONLY)).toBe(false)
    expect(isLogicalActive('logical', 'map', TELEMETRY_ONLY)).toBe(true)
  })

  test('test_isLogicalActive_physicalMapRestricted_forcesLogicalOnMapOnly', () => {
    expect(isLogicalActive('physical', 'map', BOTH_CAPS, false)).toBe(true)
    expect(isLogicalActive('physical', 'map', NO_CAPS, false)).toBe(true)
    expect(isLogicalActive('physical', 'site', BOTH_CAPS, false)).toBe(false)
    expect(isLogicalActive('logical', 'site', BOTH_CAPS, false)).toBe(true)
    expect(isLogicalActive('physical', 'rack', BOTH_CAPS, false)).toBe(false)
    expect(isLogicalActive('physical', 'map', BOTH_CAPS, true)).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// viewFlags
// ─────────────────────────────────────────────────────────────────────────────

describe('viewFlags', () => {
  test('test_viewFlags_physical_matchesLegacy', () => {
    // Map level, physical mode
    const mapPhysical = viewFlags(state({ level: 'map', viewMode: 'physical' }), BOTH_CAPS)
    expect(mapPhysical.logical).toBe(false)
    expect(mapPhysical.inScene).toBe(false)
    expect(mapPhysical.viewSwitch).toBe(true) // shown at map level
    // one merged world map: the backbone layers draw whatever the switch says
    expect(mapPhysical.logicalMap).toBe(true)
    expect(mapPhysical.logicalLayers).toBe(true)
    expect(mapPhysical.siteSearch).toBe(true)
    expect(mapPhysical.layersPanel).toBe(false) // not at map
    expect(mapPhysical.powerLegend).toBe(false) // only at site
    expect(mapPhysical.editToolbar).toBe(false) // only at site
    expect(mapPhysical.poll.circuits).toBe(true)
    expect(mapPhysical.poll.siteTelemetry).toBe(false)
    expect(mapPhysical.poll.siteTopology).toBe(false)
    expect(mapPhysical.poll.backboneTopology).toBe(true)

    // Site level, physical mode with loaded site detail
    const sitePhysical = viewFlags(
      state({ level: 'site', viewMode: 'physical', siteDetail: { racks: [rack('r1')] } }),
      BOTH_CAPS,
    )
    expect(sitePhysical.logical).toBe(false)
    expect(sitePhysical.inScene).toBe(true)
    expect(sitePhysical.viewSwitch).toBe(true)
    expect(sitePhysical.logicalLayers).toBe(false)
    expect(sitePhysical.siteSearch).toBe(false) // only at map
    expect(sitePhysical.layersPanel).toBe(false) // replaced by docked SiteLivePanel at physical site level
    expect(sitePhysical.editToolbar).toBe(true)
    // Physical site auto-polls siteTelemetry and circuits when telemetryAvailable is true (zero-click live DC + internal)
    expect(sitePhysical.poll.siteTelemetry).toBe(true)
    expect(sitePhysical.poll.circuits).toBe(true)

    // Rack level, physical mode
    const rackPhysical = viewFlags(
      state({ level: 'rack', viewMode: 'physical', siteDetail: { racks: [rack('r1')] } }),
      BOTH_CAPS,
    )
    expect(rackPhysical.logical).toBe(false)
    expect(rackPhysical.inScene).toBe(true)
    expect(rackPhysical.viewSwitch).toBe(false) // hidden at rack
    expect(rackPhysical.layersPanel).toBe(false) // replaced by docked RackLivePanel at rack level
    expect(rackPhysical.powerLegend).toBe(false) // only at site
    // Rack level auto-polls site telemetry whenever telemetryAvailable is true (zero-click live bandwidth)
    expect(rackPhysical.poll.siteTelemetry).toBe(true)
  })

  test('test_viewFlags_physicalSiteWithoutTelemetry_doesNotPollSiteTelemetryOrCircuits', () => {
    const siteNoTel = viewFlags(
      state({ level: 'site', viewMode: 'physical', siteDetail: { racks: [rack('r1')] } }),
      NAPALM_ONLY,
    )
    expect(siteNoTel.poll.siteTelemetry).toBe(false)
    expect(siteNoTel.poll.circuits).toBe(false)
    expect(siteNoTel.poll.backboneTopology).toBe(false)
  })

  test('test_effectiveSiteCableMode_defaultsToLiveWithTelemetryUnlessUserOverrode', () => {
    expect(effectiveSiteCableMode('medium', false, true)).toBe('live')
    expect(effectiveSiteCableMode('medium', true, true)).toBe('medium')
    expect(effectiveSiteCableMode('speed', true, true)).toBe('speed')
    expect(effectiveSiteCableMode('medium', false, false)).toBe('medium')
  })

  test('test_viewFlags_rackWithoutTelemetry_doesNotPollSiteTelemetry', () => {
    const rackNoTel = viewFlags(
      state({ level: 'rack', viewMode: 'physical', siteDetail: { racks: [rack('r1')] } }),
      NAPALM_ONLY,
    )
    expect(rackNoTel.poll.siteTelemetry).toBe(false)
  })

  test('test_effectiveRackCableMode_defaultsToLiveWithTelemetryUnlessUserOverrode', () => {
    expect(effectiveRackCableMode('medium', false, true)).toBe('live')
    expect(effectiveRackCableMode('medium', true, true)).toBe('medium')
    expect(effectiveRackCableMode('speed', true, true)).toBe('speed')
    expect(effectiveRackCableMode('medium', false, false)).toBe('medium')
  })

  test('test_viewFlags_physicalMapWithoutTelemetry_plainCircuitMap', () => {
    const flags = viewFlags(state({ level: 'map', viewMode: 'physical' }), NAPALM_ONLY)
    expect(flags.logicalMap).toBe(false)
    expect(flags.logicalLayers).toBe(false)
    expect(flags.poll.backboneTopology).toBe(false)
    expect(flags.poll.circuits).toBe(false)
  })

  test('test_viewFlags_physicalMode_mapMergedButSiteStays3D', () => {
    // the switch now only decides what a site opens
    const site = viewFlags(state({ level: 'site', viewMode: 'physical', siteDetail: { racks: [rack('r1')] } }), BOTH_CAPS)
    expect(site.siteDiagram).toBe(false)
    expect(site.logicalLayers).toBe(false)
    expect(site.poll.backboneTopology).toBe(false)
  })

  test('test_viewFlags_featureOff_matchesLegacy', () => {
    // When the feature is unavailable (no caps), everything reverts to physical behavior
    const mapNoCaps = viewFlags(state({ level: 'map', viewMode: 'logical' }), NO_CAPS)
    expect(mapNoCaps.logical).toBe(false)
    expect(mapNoCaps.viewSwitch).toBe(false) // switch hidden when unavailable
    expect(mapNoCaps.poll.backboneTopology).toBe(false)

    const siteNoCaps = viewFlags(
      state({ level: 'site', viewMode: 'logical', siteDetail: { racks: [rack('r1')] } }),
      NO_CAPS,
    )
    expect(siteNoCaps.logical).toBe(false)
    expect(siteNoCaps.viewSwitch).toBe(false)
    expect(siteNoCaps.poll.siteTopology).toBe(false)
  })

  test('test_viewFlags_logicalMap_keepsSiteSearchAndCircuitPoll', () => {
    const flags = viewFlags(state({ level: 'map', viewMode: 'logical' }), TELEMETRY_ONLY)
    expect(flags.logical).toBe(true)
    expect(flags.siteSearch).toBe(true)
    expect(flags.poll.circuits).toBe(true)
    expect(flags.poll.backboneTopology).toBe(true)
    expect(flags.poll.siteTelemetry).toBe(false)
    expect(flags.poll.siteTopology).toBe(false)
  })

  test('test_viewFlags_logicalSiteNotLoaded_noTopologyPoll', () => {
    // Site detail not loaded yet
    const flags = viewFlags(state({ level: 'site', viewMode: 'logical', siteDetail: null }), BOTH_CAPS)
    expect(flags.logical).toBe(true)
    expect(flags.poll.siteTopology).toBe(false) // needs siteDetail
    expect(flags.poll.siteTelemetry).toBe(false) // needs siteDetail
  })

  test('test_viewFlags_napalmOnly_noCollectorPolls', () => {
    const flags = viewFlags(
      state({ level: 'site', viewMode: 'logical', siteDetail: { racks: [rack('r1')] } }),
      NAPALM_ONLY,
    )
    expect(flags.logical).toBe(true)
    expect(flags.poll.siteTopology).toBe(false) // no telemetry
    expect(flags.poll.siteTelemetry).toBe(false) // no telemetry
    expect(flags.poll.backboneTopology).toBe(false)
  })

  test('test_viewFlags_editMode_hidesSwitch', () => {
    const flags = viewFlags(
      state({ level: 'site', viewMode: 'physical', siteDetail: { racks: [rack('r1')] }, editModeActive: true }),
      BOTH_CAPS,
    )
    expect(flags.viewSwitch).toBe(false)
  })

  test('test_viewFlags_logicalMap_keepsLeafletVisible', () => {
    // At map+logical, the Leaflet map stays up (inScene false), backbone drawn on it
    const flags = viewFlags(state({ level: 'map', viewMode: 'logical' }), TELEMETRY_ONLY)
    expect(flags.logical).toBe(true)
    expect(flags.logicalMap).toBe(true)
    expect(flags.siteDiagram).toBe(false)
    expect(flags.inScene).toBe(false) // Leaflet visible
  })

  test('test_viewFlags_logicalSite_mountsDiagramHidesEditToolbarAndPowerLegend', () => {
    // At site+logical: siteDiagram true, inScene true (scene mount), editToolbar/powerLegend false
    const flags = viewFlags(
      state({ level: 'site', viewMode: 'logical', siteDetail: { racks: [rack('r1')] } }),
      BOTH_CAPS,
    )
    expect(flags.logical).toBe(true)
    expect(flags.logicalMap).toBe(false)
    expect(flags.siteDiagram).toBe(true)
    expect(flags.inScene).toBe(true)
    expect(flags.editToolbar).toBe(false) // hidden in logical
    expect(flags.powerLegend).toBe(false) // hidden in logical
    expect(flags.poll.siteTopology).toBe(true)
  })

  test('test_viewFlags_napalmOnlyMap_physicalMap', () => {
    // NAPALM-only at map level: logical is unavailable (map requires telemetry)
    const flags = viewFlags(state({ level: 'map', viewMode: 'logical' }), NAPALM_ONLY)
    expect(flags.logical).toBe(false)
    expect(flags.logicalMap).toBe(false)
    expect(flags.siteDiagram).toBe(false)
    // Physical behavior
    expect(flags.poll.backboneTopology).toBe(false)
  })

  test('test_viewFlags_featureOff_noLogicalSurfaces', () => {
    // With NO_CAPS and viewMode logical: logicalMap and siteDiagram stay false
    const mapFlags = viewFlags(state({ level: 'map', viewMode: 'logical' }), NO_CAPS)
    expect(mapFlags.logicalMap).toBe(false)
    expect(mapFlags.siteDiagram).toBe(false)

    // At site, editToolbar/powerLegend are true (legacy behavior)
    const siteFlags = viewFlags(
      state({ level: 'site', viewMode: 'logical', siteDetail: { racks: [rack('r1')] } }),
      NO_CAPS,
    )
    expect(siteFlags.logicalMap).toBe(false)
    expect(siteFlags.siteDiagram).toBe(false)
    expect(siteFlags.editToolbar).toBe(true) // legacy behavior
    expect(siteFlags.powerLegend).toBe(true) // legacy behavior
  })

  test('test_viewFlags_logicalSite_logicalEditToolbarOnly', () => {
    // At site level in logical mode, logicalEditToolbar is true
    const flags = viewFlags(
      state({ level: 'site', viewMode: 'logical', siteDetail: { racks: [rack('r1')] } }),
      BOTH_CAPS,
    )
    expect(flags.logicalEditToolbar).toBe(true)
    expect(flags.editToolbar).toBe(false) // physical editor hidden
  })

  test('test_viewFlags_physicalSite_noLogicalEditToolbar', () => {
    // At site level in physical mode, logicalEditToolbar is false
    const flags = viewFlags(
      state({ level: 'site', viewMode: 'physical', siteDetail: { racks: [rack('r1')] } }),
      BOTH_CAPS,
    )
    expect(flags.logicalEditToolbar).toBe(false)
    expect(flags.editToolbar).toBe(true) // physical editor shown
  })

  test('test_viewFlags_logicalEditActive_hidesSwitchAndLayers', () => {
    // While the logical editor is active, the Physical/Logical switch and
    // logicalLayers are hidden so the mode cannot change under the session
    const flags = viewFlags(
      state({ level: 'site', viewMode: 'logical', siteDetail: { racks: [rack('r1')] }, logicalEditActive: true }),
      BOTH_CAPS,
    )
    expect(flags.viewSwitch).toBe(false)
    expect(flags.logicalLayers).toBe(false)
    expect(flags.logicalEditToolbar).toBe(true) // toolbar stays
  })

  test('test_viewFlags_logicalEditActiveSiteLoading_keepsToolbar', () => {
    // The toolbar stays mounted while the next site loads during an edit session
    const flags = viewFlags(
      state({ level: 'site', viewMode: 'logical', siteDetail: null, logicalEditActive: true }),
      BOTH_CAPS,
    )
    expect(flags.logicalEditToolbar).toBe(true)

    // Without a session there is nothing to keep: no toolbar until the site has loaded
    const idle = viewFlags(state({ level: 'site', viewMode: 'logical', siteDetail: null }), BOTH_CAPS)
    expect(idle.logicalEditToolbar).toBe(false)
  })

  test('test_viewFlags_everyState_neverBothEditToolbarsAndLogicalSiteHasOne', () => {
    // Loop over every mode, level and capability; assert the two toolbars
    // are never both true, and that a logical site always has one
    const levels: ViewLevel[] = ['map', 'site', 'rack']
    const modes: ViewMode[] = ['physical', 'logical']
    const capSets: Capabilities[] = [NO_CAPS, NAPALM_ONLY, TELEMETRY_ONLY, BOTH_CAPS]
    const editStates = [false, true]

    for (const level of levels) {
      for (const viewMode of modes) {
        for (const caps of capSets) {
          for (const editModeActive of editStates) {
            for (const logicalEditActive of editStates) {
              const s = state({
                level,
                viewMode,
                siteDetail: level !== 'map' ? { racks: [rack('r1')] } : null,
                editModeActive,
                logicalEditActive,
              })
              const flags = viewFlags(s, caps)

              // The two edit toolbars are never both true
              expect(flags.editToolbar && flags.logicalEditToolbar).toBe(false)
              // The logical one only ever exists on the site diagram
              if (level !== 'site' || viewMode !== 'logical') expect(flags.logicalEditToolbar).toBe(false)

              // At site level in logical mode with capabilities, logicalEditToolbar is true
              if (level === 'site' && viewMode === 'logical' && (caps.napalmAvailable || caps.telemetryAvailable)) {
                expect(flags.logicalEditToolbar).toBe(true)
              }
            }
          }
        }
      }
    }
  })

  test('test_viewFlags_physicalMapRestrictedWithTelemetry_forcesLogicalMapAndHidesMapSwitch', () => {
    const flags = viewFlags(state({ level: 'map', viewMode: 'physical', physicalMapAllowed: false }), BOTH_CAPS)
    expect(flags.logical).toBe(true)
    expect(flags.logicalMap).toBe(true)
    expect(flags.viewSwitch).toBe(false)
    expect(flags.logicalLayers).toBe(true)
    expect(flags.poll.circuits).toBe(true)
    expect(flags.poll.backboneTopology).toBe(true)
  })

  test('test_viewFlags_physicalMapRestrictedWithoutTelemetry_forcesLogicalMapWithoutLayersPanelOrPolls', () => {
    const flags = viewFlags(state({ level: 'map', viewMode: 'physical', physicalMapAllowed: false }), NO_CAPS)
    expect(flags.logical).toBe(true)
    expect(flags.logicalMap).toBe(false)
    expect(flags.viewSwitch).toBe(false)
    expect(flags.logicalLayers).toBe(false)
    expect(flags.poll.circuits).toBe(false)
    expect(flags.poll.backboneTopology).toBe(false)
  })

  test('test_viewFlags_physicalMapRestricted_siteAndRackRemainUnrestricted', () => {
    const sitePhysical = viewFlags(
      state({ level: 'site', viewMode: 'physical', siteDetail: { racks: [rack('r1')] }, physicalMapAllowed: false }),
      BOTH_CAPS,
    )
    expect(sitePhysical.logical).toBe(false)
    expect(sitePhysical.siteDiagram).toBe(false)
    expect(sitePhysical.viewSwitch).toBe(true)
    expect(sitePhysical.editToolbar).toBe(true)

    const siteLogical = viewFlags(
      state({ level: 'site', viewMode: 'logical', siteDetail: { racks: [rack('r1')] }, physicalMapAllowed: false }),
      BOTH_CAPS,
    )
    expect(siteLogical.logical).toBe(true)
    expect(siteLogical.siteDiagram).toBe(true)
    expect(siteLogical.viewSwitch).toBe(true)
    expect(siteLogical.logicalLayers).toBe(true)

    const rackPhysical = viewFlags(
      state({ level: 'rack', viewMode: 'physical', siteDetail: { racks: [rack('r1')] }, physicalMapAllowed: false }),
      BOTH_CAPS,
    )
    expect(rackPhysical.logical).toBe(false)
    expect(rackPhysical.inScene).toBe(true)
    expect(rackPhysical.viewSwitch).toBe(false)
    expect(rackPhysical.poll.siteTelemetry).toBe(true)
  })

  test('test_viewFlags_logicalSiteWithSelectedDevice_hidesLogicalLayersPanel', () => {
    const flags = viewFlags(
      state({ level: 'site', viewMode: 'logical', siteDetail: { racks: [rack('r1')] }, selectedDevice: { id: 'd1' } }),
      BOTH_CAPS,
    )
    expect(flags.siteDiagram).toBe(true)
    expect(flags.logicalLayers).toBe(false)
  })

  test('test_viewFlags_mobileViewport_hidesEditToolbars', () => {
    const physMobile = viewFlags(
      state({ level: 'site', viewMode: 'physical', siteDetail: { racks: [rack('r1')] }, isMobile: true }),
      BOTH_CAPS,
    )
    expect(physMobile.editToolbar).toBe(false)
    expect(physMobile.logicalEditToolbar).toBe(false)

    const logMobile = viewFlags(
      state({ level: 'site', viewMode: 'logical', siteDetail: { racks: [rack('r1')] }, isMobile: true }),
      BOTH_CAPS,
    )
    expect(logMobile.editToolbar).toBe(false)
    expect(logMobile.logicalEditToolbar).toBe(false)

    const physDesktop = viewFlags(
      state({ level: 'site', viewMode: 'physical', siteDetail: { racks: [rack('r1')] }, isMobile: false }),
      BOTH_CAPS,
    )
    expect(physDesktop.editToolbar).toBe(true)

    const logDesktop = viewFlags(
      state({ level: 'site', viewMode: 'logical', siteDetail: { racks: [rack('r1')] }, isMobile: false }),
      BOTH_CAPS,
    )
    expect(logDesktop.logicalEditToolbar).toBe(true)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// findDevice
// ─────────────────────────────────────────────────────────────────────────────

describe('findDevice', () => {
  const r1 = rack('r1', dev('d1'))
  const r2 = rack('r2', dev('d2'))
  const racks = [r1, r2]

  test('test_findDevice_physicalWithoutRack_undefined', () => {
    // In physical mode, if no rack is selected, findDevice returns undefined
    const result = findDevice(racks, null, 'dev-d1', false)
    expect(result).toBeUndefined()
  })

  test('test_findDevice_logical_returnsOwningRack', () => {
    // In logical mode, search all racks
    const result = findDevice(racks, null, 'dev-d2', true)
    expect(result).toBeDefined()
    expect(result!.device.id).toBe('dev-d2')
    expect(result!.rack?.id).toBe('r2')
  })

  test('test_findDevice_unrackedDevice_foundOnlyInLogicalMode', () => {
    const unracked: SiteDevice = {
      id: 'dev-xr1',
      name: 'xr1',
      position: null,
      face: null,
      roleName: 'router_pe',
      roleColor: '9c27b0',
      uHeight: 1,
      model: 'n540-24z8q2c-m',
      manufacturer: 'Cisco',
      isFullDepth: true,
      status: 'active',
    }
    expect(findDevice(racks, 'r1', 'dev-xr1', false, [unracked])).toBeUndefined()
    const logical = findDevice(racks, null, 'dev-xr1', true, [unracked])
    expect(logical).toEqual({ device: unracked, rack: undefined })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// graphInput
// ─────────────────────────────────────────────────────────────────────────────

describe('graphInput', () => {
  test('test_graphInput_noTopology_circuitStubsFromCables', () => {
    const cables = [
      {
        id: 'c1',
        type: null,
        status: 'connected',
        color: '',
        a: { kind: 'circuit' as const, name: 'cid-1', deviceName: null, rackName: null, ifaceType: null },
        b: { kind: 'device' as const, name: 'et-0/0/0', deviceName: 'edge-router-1', rackName: 'r1', ifaceType: '100gbase' },
      },
    ]
    const circuitGroups: CircuitGroup[] = [
      {
        siteA: 'site-a',
        siteZ: 'site-b',
        count: 1,
        circuitIds: ['1'], // NetBox numeric id
        circuits: [{ id: '1', cid: 'cid-1', provider: null, siteA: 'site-a', siteZ: 'site-b', commitRate: null, status: 'active', description: null }],
        maxCommitRate: null,
      },
    ]

    const input = graphInput('site', 'site-a', cables, circuitGroups, undefined)

    // Without topology, circuits come from circuitLinks(cables)
    expect(input.circuits.length).toBeGreaterThan(0)
    expect(input.circuits[0]!.id).toBe('cid-1')
    expect(input.circuitSites['cid-1']).toEqual(['site-a', 'site-b'])
  })

  test('test_graphInput_circuitSites_keyedByCid', () => {
    // Regression: circuitIds holds NetBox numeric IDs (e.g. "25"),
    // but topology and edges use string CIDs (e.g. "PROVIDER-SITE-A-SITE-B-001").
    // circuitSites must be keyed by cid, not numeric id.
    const cables: Parameters<typeof graphInput>[2] = []
    const circuitGroups: CircuitGroup[] = [
      {
        siteA: 'site-a',
        siteZ: 'site-b',
        count: 2,
        circuitIds: ['25', '26'], // numeric NetBox IDs
        circuits: [
          { id: '25', cid: 'PROVIDER-SITE-A-SITE-B-001', provider: 'provider-1', siteA: 'site-a', siteZ: 'site-b', commitRate: null, status: 'active', description: null },
          { id: '26', cid: 'PROVIDER-SITE-A-SITE-B-002', provider: 'provider-1', siteA: 'site-a', siteZ: 'site-b', commitRate: null, status: 'active', description: null },
        ],
        maxCommitRate: null,
      },
    ]

    const input = graphInput('map', null, cables, circuitGroups, undefined)

    // Must be keyed by cid, NOT numeric id
    expect(input.circuitSites['PROVIDER-SITE-A-SITE-B-001']).toEqual(['site-a', 'site-b'])
    expect(input.circuitSites['PROVIDER-SITE-A-SITE-B-002']).toEqual(['site-a', 'site-b'])
    // Numeric IDs must NOT appear as keys
    expect(input.circuitSites['25']).toBeUndefined()
    expect(input.circuitSites['26']).toBeUndefined()
  })

  test('test_graphInput_stubWithoutActiveCircuit_dropped', () => {
    // /api/circuits only carries active circuits; a cable-derived stub for any other cid
    // (decommissioned, provisioning) must not become a logical edge.
    const circuitGroups: CircuitGroup[] = [
      {
        siteA: 'site-a',
        siteZ: 'site-b',
        count: 1,
        circuitIds: ['1'],
        circuits: [{ id: '1', cid: 'live-1', provider: null, siteA: 'site-a', siteZ: 'site-b', commitRate: null, status: 'active', description: null }],
        maxCommitRate: null,
      },
    ]
    const topology = {
      facts: [],
      nodeSids: {},
      circuits: [m('live-1', 'r1', 'et-0/0/1', 'r2', 'et-0/0/1'), m('gone-1', 'r1', 'et-0/0/2', 'r2', 'et-0/0/2')],
    }

    const input = graphInput('map', null, [], circuitGroups, topology)

    expect(input.circuits.map((c) => c.id)).toEqual(['live-1'])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// siteEdgeDirs test helpers
// ─────────────────────────────────────────────────────────────────────────────

const R = (txBps: number | null, rxBps: number | null, capacityBps: number | null = 10e9, stale = false) => ({
  txBps,
  rxBps,
  capacityBps,
  stale,
})
const m = (id: string, ad: string, an: string, bd: string | null, bn = '') => ({
  id,
  a: { deviceName: ad, name: an },
  b: bd === null ? null : { deviceName: bd, name: bn },
})
const D = (bps: number | null, pct: number | null) => ({ bps, pct })
const E = (a: string, b: string, members: TopologyCable[]): LogicalEdge => ({
  id: `${a}~${b}`,
  a,
  b,
  layers: {},
  members,
})
const dupT = { devices: { 'leaf-1': { 'Ethernet49/1': R(4e9, 1e9, 100e9) } } }
const c1 = m('c1', 'leaf-1', 'p1', 'spine-1', 'p9')
const c2 = m('c2', 'leaf-1', 'p2', 'spine-1', 'p10')
const dup = [
  m('c1', 'leaf-1', 'ethernet49', 'spine-1', 'Ethernet3/1/1'),
  m('lldp:leaf-1:Ethernet49/1', 'leaf-1', 'Ethernet49/1', 'spine-1', 'Ethernet1/1'),
]

// ─────────────────────────────────────────────────────────────────────────────
// siteEdgeDirs
// ─────────────────────────────────────────────────────────────────────────────

describe('siteEdgeDirs', () => {
  test('test_siteEdgeDirs_unitNamedPortOnly_foundByBaseRetry', () => {
    const edge = E('edge-router-1', 'edge-router-2', [
      m('igp:edge-router-1:et-0/0/0.0', 'edge-router-1', 'et-0/0/0.0', 'edge-router-2', 'et-0/0/9.0'),
    ])
    const t: SiteTelemetry = { devices: { 'edge-router-1': { 'et-0/0/0': R(2e9, 1e9) } } }

    const result = siteEdgeDirs(edge, t)
    expect(result).toEqual({ ab: D(2e9, 20), ba: D(1e9, 10), stale: false })
    // Prove the exact pass finds nothing
    expect(linkDirections(t, edge.a, edge.members)).toBeNull()
  })

  test('test_siteEdgeDirs_laneOneName_foundInTheFirstPass', () => {
    const edge = E('leaf-1', 'spine-1', [m('c1', 'leaf-1', 'ethernet49', 'spine-1', 'Ethernet3/1/1')])
    const result = siteEdgeDirs(edge, dupT)
    expect(result).toEqual({ ab: D(4e9, 4), ba: D(1e9, 1), stale: false })
    // No retry involved: linkDirections returns the same result
    expect(linkDirections(dupT, 'leaf-1', edge.members)).toEqual(result)
  })

  test('test_siteEdgeDirs_circuitToRemoteSite_abLeavesTheSiteNode', () => {
    const edge = E('site:PEER', 'core-1', [m('CID-1', 'core-1', 'et-0/0/1', null)])
    const t: SiteTelemetry = { devices: { 'core-1': { 'et-0/0/1': R(2e9, 6e9) } } }
    const result = siteEdgeDirs(edge, t)
    // ab leaves site:PEER toward core-1, which is core-1's rx = 6e9
    expect(result).toEqual({ ab: D(6e9, 60), ba: D(2e9, 20), stale: false })
  })

  test('test_siteEdgeDirs_documentedAndObservedMemberOfOnePort_countedOnce', () => {
    const graph = buildLogicalGraph(
      {
        devices: [
          { id: 'd1', name: 'leaf-1', siteName: 'S1', roleName: 'switch_leaf', roleColor: 'aaaaaa' },
          { id: 'd2', name: 'leaf-2', siteName: 'S1', roleName: 'switch_leaf', roleColor: 'aaaaaa' },
        ],
        links: [{ id: 'c9', a: { deviceName: 'leaf-1', name: 'ethernet55' }, b: { deviceName: 'leaf-2', name: 'ethernet55' } }],
        circuits: [],
        circuitSites: {},
        lldp: { 'leaf-1': { 'Ethernet55/1': [{ hostname: 'leaf-2', port: 'Ethernet55/1' }] } },
      },
      'S1',
    )
    const edge = graph.edges.find((e) => e.id === 'leaf-1~leaf-2')
    expect(edge).toBeDefined()
    // Root-cause fix: canonicalPortName reconciles ethernet55 <-> Ethernet55/1 inside buildLogicalGraph.
    expect(edge!.members.map((m) => m.id)).toEqual(['c9'])

    const t: SiteTelemetry = {
      devices: {
        'leaf-1': { 'Ethernet55/1': R(4e9, 1e9, 100e9) },
        'leaf-2': { 'Ethernet55/1': R(1e9, 4e9, 100e9) },
      },
    }
    expect(siteEdgeDirs(edge!, t)).toEqual({ ab: D(4e9, 4), ba: D(1e9, 1), stale: false })

    // Defense-in-depth: even if an edge carries both documented and observed members for the same port, count once.
    const dupEdge = E('leaf-1', 'leaf-2', [
      m('c9', 'leaf-1', 'ethernet55', 'leaf-2', 'ethernet55'),
      m('lldp:leaf-1:Ethernet55/1', 'leaf-1', 'Ethernet55/1', 'leaf-2', 'Ethernet55/1'),
    ])
    expect(siteEdgeDirs(dupEdge, t)).toEqual({ ab: D(4e9, 4), ba: D(1e9, 1), stale: false })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// siteEdgeLive
// ─────────────────────────────────────────────────────────────────────────────

describe('siteEdgeLive', () => {
  test('test_siteEdgeLive_igpMemberWithUnit_fallsBackToBase', () => {
    // Member interface is 'et-0/0/0.0' but telemetry has 'et-0/0/0' (no far end telemetry)
    const edge: LogicalEdge = {
      id: 'a~b',
      a: 'edge-router-1',
      b: 'edge-router-2',
      layers: {},
      members: [
        { id: 'lldp:edge-router-1:et-0/0/0.0', a: { deviceName: 'edge-router-1', name: 'et-0/0/0.0' }, b: { deviceName: 'edge-router-2', name: 'et-0/0/0' } },
      ],
    }
    const telemetry: SiteTelemetry = {
      devices: {
        'edge-router-1': { 'et-0/0/0': { rxBps: 1e9, txBps: 2e9, capacityBps: 10e9, stale: false } },
      },
    }

    const live = siteEdgeLive(edge, telemetry)
    expect(live).toEqual({ pct: 20, bps: 2e9, stale: false })
  })

  test('test_siteEdgeLive_oneStaleMemberOfTwo_notStale', () => {
    const edge = E('leaf-1', 'spine-1', [c1, c2])
    const t: SiteTelemetry = {
      devices: { 'leaf-1': { p1: R(5e9, 2e9), p2: R(7e9, 7e9, 10e9, true) } },
    }
    expect(siteEdgeLive(edge, t)).toEqual({ pct: 50, bps: 5e9, stale: false })
  })

  test('test_siteEdgeLive_allMembersStale_stale', () => {
    const edge = E('leaf-1', 'spine-1', [c1, c2])
    const t: SiteTelemetry = {
      devices: { 'leaf-1': { p1: R(7e9, 7e9, 10e9, true), p2: R(null, null, null, true) } },
    }
    expect(siteEdgeLive(edge, t)).toEqual({ pct: null, bps: null, stale: true })
  })

  test('test_siteEdgeLive_opposedMembers_bpsIsTheBusierDirection', () => {
    const edge = E('leaf-1', 'spine-1', [c1, c2])
    const t: SiteTelemetry = {
      devices: { 'leaf-1': { p1: R(9e9, 1e9), p2: R(1e9, 9e9) } },
    }
    expect(siteEdgeLive(edge, t)).toEqual({ pct: 90, bps: 10e9, stale: false })
  })

  test('test_siteEdgeLive_samePortInTwoMembers_countedOnce', () => {
    const edge = E('leaf-1', 'spine-1', dup)
    expect(siteEdgeLive(edge, dupT)).toEqual({ pct: 4, bps: 4e9, stale: false })
  })

  test('test_siteEdgeLive_idlePort_null', () => {
    const edge = E('leaf-1', 'spine-1', [c1])
    const t: SiteTelemetry = { devices: { 'leaf-1': { p1: R(null, null) } } }
    expect(siteEdgeLive(edge, t)).toBeNull()
  })

  test('test_siteEdgeLive_and_edgeStyle_highlight_active_errorRate', () => {
    const edge = E('leaf-1', 'spine-1', [c1])
    const t: SiteTelemetry = {
      devices: {
        'leaf-1': { p1: { ...R(1e9, 1e9, 100e9), rxErrorsRate: 8.2 } },
      },
    }
    const live = siteEdgeLive(edge, t)
    expect(live).toEqual({ pct: 1, bps: 1e9, stale: false, errorRate: 8.2 })
    const style = edgeStyle(edge, live)
    expect(style).toEqual({ color: '#ea580c', width: 3.5, dashed: false, erroring: true, errorRate: 8.2 })
  })

  test('test_siteEdgeLive_and_edgeStyle_operDown_crimsonDashedOverridesError', () => {
    const edge = E('leaf-1', 'spine-1', [c1])
    const t: SiteTelemetry = {
      devices: {
        'leaf-1': { p1: { ...R(0, 0, 100e9), operState: 'NOT_PRESENT', rxErrorsRate: 4.0 } },
        'spine-1': { p9: { ...R(0, 0, 100e9), operState: 'DOWN' } },
      },
    }
    const live = siteEdgeLive(edge, t)
    expect(live).toEqual({ pct: 0, bps: 0, stale: false, down: true, errorRate: 4.0 })
    const style = edgeStyle(edge, live)
    expect(style).toEqual({ color: '#dc2626', width: 3.5, dashed: true, down: true })
  })

  test('test_siteEdgeLive_and_edgeStyle_activeDiscards_staticAmberNoErrorFlag', () => {
    const edge = E('leaf-1', 'spine-1', [c1])
    const t: SiteTelemetry = {
      devices: {
        'leaf-1': { p1: { ...R(1e9, 1e9, 100e9), txDiscardsRate: 953 } },
      },
    }
    const live = siteEdgeLive(edge, t)
    expect(live).toEqual({ pct: 1, bps: 1e9, stale: false, discardRate: 953 })
    const style = edgeStyle(edge, live)
    expect(style).toEqual({ color: '#d97706', width: 1, dashed: false, discardRate: 953 })
    expect(style.down).toBeUndefined()
    expect(style.erroring).toBeUndefined()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// riserLive
// ─────────────────────────────────────────────────────────────────────────────

describe('riserLive', () => {
  // Four uplinks
  const ups = [
    E('leaf-1', 'spine-1', [m('c1', 'leaf-1', 'p1', 'spine-1', 'p9')]),
    E('leaf-1', 'spine-2', [m('lldp:spine-2:p9', 'spine-2', 'p9', 'leaf-1', 'p2')]),
    E('leaf-1', 'spine-3', [m('c3', 'leaf-1', 'p3', 'spine-3', 'p9')]),
    E('leaf-1', 'spine-4', [m('c4', 'leaf-1', 'p4', 'spine-4', 'p9')]),
  ]
  const rt: SiteTelemetry = {
    devices: {
      'leaf-1': {
        p1: R(8e9, 2e9, 40e9),
        p2: R(4e9, 6e9, 40e9),
        p3: R(9e9, 9e9, 40e9, true),
      },
    },
  }

  test('test_riserLive_fourUplinks_sumsFreshRowsInGivenOrder', () => {
    expect(riserLive('leaf-1', ups, rt)).toEqual({
      out: D(12e9, 20),
      in: D(8e9, 15),
      stale: false,
      perSpine: [
        { edgeId: 'leaf-1~spine-1', spineId: 'spine-1', dirs: { out: D(8e9, 20), in: D(2e9, 5), stale: false } },
        { edgeId: 'leaf-1~spine-2', spineId: 'spine-2', dirs: { out: D(4e9, 10), in: D(6e9, 15), stale: false } },
        { edgeId: 'leaf-1~spine-3', spineId: 'spine-3', dirs: { out: D(null, null), in: D(null, null), stale: true } },
        { edgeId: 'leaf-1~spine-4', spineId: 'spine-4', dirs: null },
      ],
    })
  })

  test('test_riserLive_nodeIsEdgeB_outIsBa', () => {
    expect(
      riserLive('tor-1', [E('spine-1', 'tor-1', [m('c1', 'tor-1', 'p1', 'spine-1', 'p9')])], {
        devices: { 'tor-1': { p1: R(3e9, 1e9) } },
      }),
    ).toEqual({
      out: D(3e9, 30),
      in: D(1e9, 10),
      stale: false,
      perSpine: [{ edgeId: 'spine-1~tor-1', spineId: 'spine-1', dirs: { out: D(3e9, 30), in: D(1e9, 10), stale: false } }],
    })
  })

  test('test_riserLive_noUplinkWithTelemetry_null', () => {
    expect(riserLive('leaf-1', ups, { devices: {} })).toBeNull()
    expect(riserLive('leaf-1', [], rt)).toBeNull()
  })

  test('test_riserLive_onlyStaleUplinks_staleWithNullRates', () => {
    expect(riserLive('leaf-1', [ups[2]!], rt)).toEqual({
      out: D(null, null),
      in: D(null, null),
      stale: true,
      perSpine: [{ edgeId: 'leaf-1~spine-3', spineId: 'spine-3', dirs: { out: D(null, null), in: D(null, null), stale: true } }],
    })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// visibleLayers
// ─────────────────────────────────────────────────────────────────────────────

describe('visibleLayers', () => {
  const edge = (layers: LogicalEdge['layers']): LogicalEdge => ({
    id: 'a~b',
    a: 'a',
    b: 'b',
    layers,
    members: [],
  })

  test('test_visibleLayers_noHidden_returnsAll', () => {
    const e = edge({ isis: { up: 1, total: 1, label: 'L2' }, sr: { up: 1, total: 1, label: '' } })
    const visible = visibleLayers(e, new Set())
    expect(visible).toEqual(['isis', 'sr'])
  })

  test('test_visibleLayers_isisHidden_omitsIsis', () => {
    const e = edge({ isis: { up: 1, total: 1, label: '' }, sr: { up: 1, total: 1, label: '' }, physical: { up: 1, total: 1, label: '' } })
    const visible = visibleLayers(e, new Set(['isis']))
    expect(visible).toEqual(['physical', 'sr'])
    expect(visible).not.toContain('isis')
  })

  test('test_visibleLayers_allHidden_returnsEmpty', () => {
    const e = edge({ isis: { up: 1, total: 1, label: '' } })
    const visible = visibleLayers(e, new Set(['isis']))
    expect(visible).toEqual([])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// isEdgeHidden
// ─────────────────────────────────────────────────────────────────────────────

describe('isEdgeHidden', () => {
  const node = (id: string, tier: 'core' | 'end' = 'core'): LogicalNode => ({
    id,
    name: id,
    tier,
    siteName: 'site-a',
    device: null,
    sid: null,
  })

  const edge = (a: string, b: string, layers: LogicalEdge['layers']): LogicalEdge => ({
    id: `${a}~${b}`,
    a,
    b,
    layers,
    members: [],
  })

  const tierOf = (nodes: LogicalNode[]): ReadonlyMap<string, string> =>
    new Map(nodes.map((n) => [n.id, n.tier]))

  test('test_isEdgeHidden_allLayersHidden_true', () => {
    const nodes = [node('a'), node('b')]
    const e = edge('a', 'b', { isis: { up: 1, total: 1, label: '' } })
    expect(isEdgeHidden(e, tierOf(nodes), new Set(['isis']))).toBe(true)
  })

  test('test_isEdgeHidden_oneLayerStillShown_false', () => {
    const nodes = [node('a'), node('b')]
    const e = edge('a', 'b', { isis: { up: 1, total: 1, label: '' }, physical: { up: 1, total: 1, label: '' } })
    // isis hidden, physical visible -> edge shown
    expect(isEdgeHidden(e, tierOf(nodes), new Set(['isis']))).toBe(false)
  })

  test('test_isEdgeHidden_endHidden_hidesEndEdges', () => {
    const nodes = [node('core', 'core'), node('server', 'end')]
    const e = edge('core', 'server', { physical: { up: 1, total: 1, label: '' } })
    expect(isEdgeHidden(e, tierOf(nodes), new Set(['end']))).toBe(true)
  })

  test('test_isEdgeHidden_layerlessEdge_followsPhysical', () => {
    const nodes = [node('a'), node('b')]
    const e = edge('a', 'b', {}) // no layers
    // No layers = physical-only implied; hidden when physical hidden
    expect(isEdgeHidden(e, tierOf(nodes), new Set(['physical']))).toBe(true)
    expect(isEdgeHidden(e, tierOf(nodes), new Set())).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// edgeStyle
// ─────────────────────────────────────────────────────────────────────────────

describe('edgeStyle', () => {
  const edge = (layers: LogicalEdge['layers']): LogicalEdge => ({
    id: 'a~b',
    a: 'a',
    b: 'b',
    layers,
    members: [],
  })

  test('test_edgeStyle_igpPartlyDown_dashed', () => {
    const e = edge({ isis: { up: 1, total: 2, label: 'L2' } })
    const style = edgeStyle(e, { pct: 30, bps: 3e9, stale: false })
    expect(style.dashed).toBe(true)
    expect(style.width).toBe(2) // has IGP layer
    expect(style.color).toBe(utilColor(30))
  })

  test('test_edgeStyle_staleLink_grey', () => {
    const e = edge({ physical: { up: 1, total: 1, label: '' } })
    const style = edgeStyle(e, { pct: 50, bps: 5e9, stale: true })
    expect(style.color).toBe(theme.heatmap.noData)
    expect(style.dashed).toBe(false) // physical fully up
  })

  test('test_edgeStyle_srAdjacencyDown_dashed', () => {
    // SR layer with up < total should dash (same as IGP)
    const e = edge({ sr: { up: 0, total: 1, label: 'adj-SID 24712' } })
    const style = edgeStyle(e, null)
    expect(style.dashed).toBe(true)
  })

  test('test_edgeStyle_hiddenLayerNeverDashes', () => {
    // ISIS is down but hidden - should NOT dash
    const e = edge({ isis: { up: 0, total: 1, label: 'L2' }, physical: { up: 1, total: 1, label: '' } })
    const hidden = new Set<LogicalLayer>(['isis'])
    const style = edgeStyle(e, null, hidden)
    expect(style.dashed).toBe(false)
  })

  test('test_edgeStyle_activeErrors_warmOrangeAndExposesErrorRate', () => {
    const e = edge({ physical: { up: 1, total: 1, label: '' } })
    const style = edgeStyle(e, { pct: 10, bps: 1e9, stale: false, errorRate: 4.5 })
    expect(style).toEqual({
      color: '#ea580c',
      width: 3.5,
      dashed: false,
      erroring: true,
      errorRate: 4.5,
    })
    const staleStyle = edgeStyle(e, { pct: 10, bps: 1e9, stale: true, errorRate: 4.5 })
    expect(staleStyle.erroring).toBeUndefined()
    expect(staleStyle.errorRate).toBeUndefined()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// edgeTooltip
// ─────────────────────────────────────────────────────────────────────────────

describe('edgeTooltip', () => {
  test('test_edgeTooltip_layersListed', () => {
    const edge: LogicalEdge = {
      id: 'a~b',
      a: 'a',
      b: 'b',
      layers: {
        isis: { up: 2, total: 2, label: 'L2 UP metric 10' },
        ospf: { up: 1, total: 1, label: 'area 0 FULL' },
      },
      members: [],
    }
    const tooltip = edgeTooltip(edge)
    expect(tooltip).toContain('IS-IS')
    expect(tooltip).toContain('2/2')
    expect(tooltip).toContain('OSPF')
    expect(tooltip).toContain('1/1')
  })

  test('test_edgeTooltip_includesLayerLabel_listed', () => {
    // Each layer segment carries its label when non-empty
    const edge: LogicalEdge = {
      id: 'a~b',
      a: 'a',
      b: 'b',
      layers: {
        sr: { up: 1, total: 1, label: 'adj-SID 24712/24572' },
        isis: { up: 2, total: 2, label: 'L2 UP' },
      },
      members: [],
    }
    const tooltip = edgeTooltip(edge)
    // e.g. 'IS-IS: 2/2 · L2 UP'
    expect(tooltip).toContain('IS-IS: 2/2')
    expect(tooltip).toContain('L2 UP')
    expect(tooltip).toContain('SR: 1/1')
    expect(tooltip).toContain('adj-SID 24712/24572')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// nodeClickAction
// ─────────────────────────────────────────────────────────────────────────────

describe('nodeClickAction', () => {
  const siteNode: LogicalNode = {
    id: 'site:site-a',
    name: 'site-a',
    tier: 'remote',
    siteName: 'site-a',
    device: null,
    sid: null,
  }

  const deviceNode: LogicalNode = {
    id: 'edge-router-1',
    name: 'edge-router-1',
    tier: 'core',
    siteName: 'site-a',
    device: { id: 'd1', name: 'edge-router-1', siteName: 'site-a', roleName: 'router', roleColor: 'cccccc' },
    sid: null,
  }

  const extNode: LogicalNode = {
    id: 'ext:unknown-device',
    name: 'unknown-device',
    tier: 'end',
    siteName: null,
    device: null,
    sid: null,
  }

  const remotePeerNode: LogicalNode = {
    id: 'FRA1-core-01',
    name: 'FRA1-core-01',
    tier: 'remote',
    siteName: 'FRA1',
    device: null,
    sid: null,
  }

  test('test_nodeClickAction_siteNode_entersSite', () => {
    // site: nodes enter the site at any level, not just map
    const action = nodeClickAction(siteNode, 'site')
    expect(action).toEqual({ kind: 'site', name: 'site-a' })
    // Also works at map level
    const mapAction = nodeClickAction(siteNode, 'map')
    expect(mapAction).toEqual({ kind: 'site', name: 'site-a' })
  })

  test('test_nodeClickAction_remotePeerAtSite_entersPeerSite', () => {
    // tier 'remote' with a siteName enters that site (e.g. FRA1-core-01 -> FRA1)
    const action = nodeClickAction(remotePeerNode, 'site')
    expect(action).toEqual({ kind: 'site', name: 'FRA1' })
  })

  test('test_nodeClickAction_deviceAtSite_selects', () => {
    const action = nodeClickAction(deviceNode, 'site')
    expect(action).toEqual({ kind: 'select', id: 'd1' })
  })

  test('test_nodeClickAction_extNode_null', () => {
    const action = nodeClickAction(extNode, 'site')
    expect(action).toBeNull()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// nodeTooltipRows
// ─────────────────────────────────────────────────────────────────────────────

describe('nodeTooltipRows', () => {
  test('test_nodeTooltipRows_device_nameAndRole', () => {
    const node: LogicalNode = {
      id: 'AMS1-core-01',
      name: 'AMS1-core-01',
      tier: 'core',
      siteName: 'AMS1',
      device: { id: 'd1', name: 'AMS1-core-01', siteName: 'AMS1', roleName: 'Core Router', roleColor: 'dc2626' },
      sid: null,
    }
    const rows = nodeTooltipRows(node)
    expect(rows[0]).toBe('AMS1-core-01')
    expect(rows[1]).toBe('Core Router')
  })

  test('test_nodeTooltipRows_extNode_lldpNeighbourNote', () => {
    const node: LogicalNode = {
      id: 'ext:unknown-host',
      name: 'unknown-host',
      tier: 'end',
      siteName: null,
      device: null,
      sid: null,
    }
    const rows = nodeTooltipRows(node)
    expect(rows[0]).toBe('unknown-host')
    expect(rows[1]).toBe('LLDP neighbour, not in source of truth')
  })

  test('test_nodeTooltipRows_siteNode_remoteSiteNote', () => {
    const node: LogicalNode = {
      id: 'site:FRA1',
      name: 'FRA1',
      tier: 'remote',
      siteName: 'FRA1',
      device: null,
      sid: null,
    }
    const rows = nodeTooltipRows(node)
    expect(rows[0]).toBe('FRA1')
    expect(rows[1]).toBe('remote site')
  })

  test('test_nodeTooltipRows_remoteDevice_siteFRA1', () => {
    const node: LogicalNode = {
      id: 'FRA1-core-01',
      name: 'FRA1-core-01',
      tier: 'remote',
      siteName: 'FRA1',
      device: null,
      sid: null,
    }
    const rows = nodeTooltipRows(node)
    expect(rows[0]).toBe('FRA1-core-01')
    expect(rows).toContain('site FRA1')
  })

  test('test_nodeTooltipRows_withSid_showsSID', () => {
    const node: LogicalNode = {
      id: 'AMS1-core-01',
      name: 'AMS1-core-01',
      tier: 'core',
      siteName: 'AMS1',
      device: { id: 'd1', name: 'AMS1-core-01', siteName: 'AMS1', roleName: 'Core Router', roleColor: 'dc2626' },
      sid: 16001,
    }
    const rows = nodeTooltipRows(node)
    expect(rows).toContain('SID 16001')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// edgeTooltipRows
// ─────────────────────────────────────────────────────────────────────────────

describe('edgeTooltipRows', () => {
  // Fixture: le = edge leaf-1~spine-1 with isis layer
  const le: LogicalEdge = {
    id: 'leaf-1~spine-1',
    a: 'leaf-1',
    b: 'spine-1',
    layers: { isis: { up: 2, total: 2, label: 'L2 UP' } },
    members: [],
  }

  test('test_edgeTooltipRows_layerLineThenOneRowPerDirection', () => {
    const rows = edgeTooltipRows(le, { ab: D(3e9, 30), ba: D(1.1e9, 11), stale: false }, (id) => id.toUpperCase())
    expect(rows).toEqual(['IS-IS: 2/2 · L2 UP', 'LEAF-1 → SPINE-1 3 Gbps · 30%', 'SPINE-1 → LEAF-1 1.1 Gbps · 11%'])
  })

  test('test_edgeTooltipRows_unknownDirectionAndPctOmitted', () => {
    const edge: LogicalEdge = { ...le, layers: {} }
    const rows = edgeTooltipRows(edge, { ab: D(null, null), ba: D(750e6, null), stale: false }, (id) => id)
    expect(rows).toEqual(['spine-1 → leaf-1 750 Mbps'])
  })

  test('test_edgeTooltipRows_stale_oneStaleRow', () => {
    const edge: LogicalEdge = { ...le, layers: { physical: { up: 1, total: 1, label: '' } } }
    const rows = edgeTooltipRows(edge, { ab: D(null, null), ba: D(null, null), stale: true }, (id) => id)
    expect(rows).toEqual(['Physical: 1/1', 'stale'])
  })

  test('test_edgeTooltipRows_noTelemetry_layerLineOnly', () => {
    expect(edgeTooltipRows(le, null, (id) => id)).toEqual(['IS-IS: 2/2 · L2 UP'])
    const edge: LogicalEdge = { ...le, layers: {} }
    expect(edgeTooltipRows(edge, null, (id) => id)).toEqual([])
  })

  test('test_edgeTooltipRows_siteNode_usesTheGivenLabel', () => {
    const edge: LogicalEdge = { id: 'site:PEER~core-1', a: 'site:PEER', b: 'core-1', layers: {}, members: [] }
    const rows = edgeTooltipRows(edge, { ab: D(6e9, 60), ba: D(2e9, 20), stale: false }, (id) => id.replace(/^site:/, ''))
    expect(rows).toEqual(['PEER → core-1 6 Gbps · 60%', 'core-1 → PEER 2 Gbps · 20%'])
  })

  test('test_edgeTooltipRows_downAndDiscards_includesAlertLines', () => {
    const downRows = edgeTooltipRows(le, { ab: D(0, 0), ba: D(0, 0), stale: false, down: true }, (id) => id)
    expect(downRows).toContain('⚠ Link DOWN')

    const discRows = edgeTooltipRows(le, { ab: D(1e9, 10), ba: D(500e6, 5), stale: false, discardRate: 953 }, (id) => id)
    expect(discRows).toContain('⚠ Active discards (953 disc/s)')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// riserTooltipRows
// ─────────────────────────────────────────────────────────────────────────────

describe('riserTooltipRows', () => {
  // Four-uplink riserLive result from the previous test
  const fourUplinkResult = {
    out: D(12e9, 20),
    in: D(8e9, 15),
    stale: false,
    perSpine: [
      { edgeId: 'leaf-1~spine-1', spineId: 'spine-1', dirs: { out: D(8e9, 20), in: D(2e9, 5), stale: false } },
      { edgeId: 'leaf-1~spine-2', spineId: 'spine-2', dirs: { out: D(4e9, 10), in: D(6e9, 15), stale: false } },
      { edgeId: 'leaf-1~spine-3', spineId: 'spine-3', dirs: { out: D(null, null), in: D(null, null), stale: true } },
      { edgeId: 'leaf-1~spine-4', spineId: 'spine-4', dirs: null },
    ],
  }

  // Only-stale result
  const onlyStaleResult = {
    out: D(null, null),
    in: D(null, null),
    stale: true,
    perSpine: [{ edgeId: 'leaf-1~spine-3', spineId: 'spine-3', dirs: { out: D(null, null), in: D(null, null), stale: true } }],
  }

  // tor-1 result (single uplink, all fresh)
  const torResult = {
    out: D(3e9, 30),
    in: D(1e9, 10),
    stale: false,
    perSpine: [{ edgeId: 'spine-1~tor-1', spineId: 'spine-1', dirs: { out: D(3e9, 30), in: D(1e9, 10), stale: false } }],
  }

  test('test_riserTooltipRows_totalThenOneRowPerSpine', () => {
    const rows = riserTooltipRows('leaf-1', fourUplinkResult, (id) => id)
    expect(rows).toEqual([
      'leaf-1 ↑ 12 Gbps · 20% ↓ 8 Gbps · 15% (2/4 uplinks)',
      'spine-1 ↑ 8 Gbps · 20% ↓ 2 Gbps · 5.0%',
      'spine-2 ↑ 4 Gbps · 10% ↓ 6 Gbps · 15%',
      'spine-3 stale',
      'spine-4 no data',
    ])
  })

  test('test_riserTooltipRows_allStale_noUplinkCount', () => {
    const rows = riserTooltipRows('leaf-1', onlyStaleResult, (id) => id)
    expect(rows).toEqual(['leaf-1 stale', 'spine-3 stale'])
  })

  test('test_riserTooltipRows_allFresh_noUplinkCount', () => {
    const rows = riserTooltipRows('tor-1', torResult, (id) => id)
    expect(rows).toEqual(['tor-1 ↑ 3 Gbps · 30% ↓ 1 Gbps · 10%', 'spine-1 ↑ 3 Gbps · 30% ↓ 1 Gbps · 10%'])
  })
})
