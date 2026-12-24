import { describe, expect, test } from 'vitest'
import {
  CABLE_CORNER_RADIUS_M,
  routedCabinetCablePath,
  routedOutgoingTrunkPath,
  roundPolyline,
  spaceVertically,
} from '../src/cablepaths'
import { mapCableDirections, mapTelemetryToCables, type SiteTelemetry } from '../src/livestatus'
import { devicePortSlotLayout, portFaceForEnd, portSlotLayout } from '../src/ports'
import type { DeviceBox } from '../src/devices'

const box = (overrides: Partial<DeviceBox> = {}): DeviceBox => ({
  x: 0,
  y: 1.0,
  z: 0,
  w: 0.56,
  h: 0.04,
  d: 1.08,
  ...overrides,
})

describe('portFaceForEnd & face-aware portSlotLayout', () => {
  test('test_portFaceForEnd_patchPanelFrontAndRearPorts_honorsTermType', () => {
    const panel = { face: 'FRONT', isFullDepth: false }
    expect(portFaceForEnd({ termType: 'front-port' }, panel)).toBe('front')
    expect(portFaceForEnd({ termType: 'rear-port' }, panel)).toBe('rear')
  })

  test('test_portFaceForEnd_halfDepthFrontSwitch_returnsFront', () => {
    expect(portFaceForEnd({ termType: 'interface' }, { face: 'FRONT', isFullDepth: false })).toBe('front')
    expect(portFaceForEnd(null, { face: null, isFullDepth: false })).toBe('front')
  })

  test('test_portFaceForEnd_rearSwitchOrFullDepthServer_returnsRear', () => {
    expect(portFaceForEnd({ termType: 'interface' }, { face: 'REAR', isFullDepth: false })).toBe('rear')
    expect(portFaceForEnd({ termType: 'interface' }, { face: 'FRONT', isFullDepth: true })).toBe('rear')
  })

  test('test_portSlotLayout_frontFace_placesPortsOnPositiveZFace', () => {
    const b = box({ z: 0.3, d: 0.5 })
    const slot = portSlotLayout(b, ['Front1'], 'front').get('Front1')!
    expect(slot.z).toBeCloseTo(b.z + b.d / 2, 6)
  })

  test('test_devicePortSlotLayout_patchPanel_splitsFrontAndRearFaces', () => {
    const b = box({ z: 0.25, d: 0.4 })
    const panel = { face: 'FRONT', isFullDepth: false }
    const slots = devicePortSlotLayout(b, panel, [
      { name: 'Front1', termType: 'front-port' },
      { name: 'Front2', termType: 'front-port' },
      { name: 'Rear1', termType: 'rear-port' },
    ])
    expect(slots.get('Front1')?.face).toBe('front')
    expect(slots.get('Front1')?.z).toBeCloseTo(b.z + b.d / 2, 6)
    expect(slots.get('Rear1')?.face).toBe('rear')
    expect(slots.get('Rear1')?.z).toBeCloseTo(b.z - b.d / 2, 6)
  })
})

describe('roundPolyline', () => {
  test('test_roundPolyline_preservesEndpointsAndSmoothsCorner', () => {
    const raw = [
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 1, y: 1, z: 0 },
    ]
    const smooth = roundPolyline(raw, 0.1, 4)
    expect(smooth[0]).toEqual(raw[0])
    expect(smooth[smooth.length - 1]).toEqual(raw[2])
    expect(smooth.length).toBeGreaterThan(raw.length)
    // Mid-curve point should lie strictly inside the corner (x < 1, y > 0)
    const mid = smooth[Math.floor(smooth.length / 2)]!
    expect(mid.x).toBeLessThan(1)
    expect(mid.y).toBeGreaterThan(0)
  })

  test('test_roundPolyline_twoPointsOrShortSegments_returnsValidPolyline', () => {
    const two = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }]
    expect(roundPolyline(two)).toEqual(two)
    const tiny = [
      { x: 0, y: 0, z: 0 },
      { x: 0.01, y: 0, z: 0 },
      { x: 0.01, y: 0.01, z: 0 },
    ]
    const res = roundPolyline(tiny, CABLE_CORNER_RADIUS_M, 2)
    expect(res[0]).toEqual(tiny[0])
    expect(res[res.length - 1]).toEqual(tiny[2])
    for (const p of res) {
      expect(Number.isFinite(p.x)).toBe(true)
      expect(Number.isFinite(p.y)).toBe(true)
      expect(Number.isFinite(p.z)).toBe(true)
    }
  })
})

describe('routedCabinetCablePath & routedOutgoingTrunkPath', () => {
  const opts = {
    channelX: 0.38,
    frontChannelZ: 0.64,
    rearChannelZ: -0.64,
    frontDuctX: -0.34,
    standoff: 0.04,
  }

  test('test_routedCabinetCablePath_frontToRear_wrapsAroundSideManagerWithoutClippingInterior', () => {
    const a = { x: 0.05, y: 1.82, z: 0.54, face: 'front' as const }
    const b = { x: 0.12, y: 0.72, z: -0.54, face: 'rear' as const }
    const pts = routedCabinetCablePath(a, b, opts)
    expect(pts[0]).toEqual({ x: a.x, y: a.y, z: a.z })
    expect(pts[pts.length - 1]).toEqual({ x: b.x, y: b.y, z: b.z })
    // Every segment spanning across the cabinet depth (-0.53..0.53) must run outside the rack width (x >= 0.34)
    const crossingSegs = []
    for (let i = 0; i < pts.length - 1; i++) {
      const p1 = pts[i]!
      const p2 = pts[i + 1]!
      if ((p1.z > 0.53 && p2.z < -0.53) || (p1.z < -0.53 && p2.z > 0.53)) {
        crossingSegs.push([p1, p2] as const)
      }
    }
    expect(crossingSegs.length).toBeGreaterThan(0)
    for (const [p1, p2] of crossingSegs) {
      expect(p1.x).toBeGreaterThanOrEqual(0.34)
      expect(p2.x).toBeGreaterThanOrEqual(0.34)
    }
  })

  test('test_routedCabinetCablePath_shortFrontToFrontPatchCord_staysInFrontPlane', () => {
    const a = { x: -0.1, y: 1.82, z: 0.54, face: 'front' as const }
    const b = { x: -0.1, y: 1.68, z: 0.54, face: 'front' as const }
    const pts = routedCabinetCablePath(a, b, opts)
    expect(pts[0]).toEqual({ x: a.x, y: a.y, z: a.z })
    expect(pts[pts.length - 1]).toEqual({ x: b.x, y: b.y, z: b.z })
    for (const p of pts) {
      expect(p.z).toBeGreaterThanOrEqual(0.54 - 1e-6)
    }
  })

  test('test_routedCabinetCablePath_rearToRear_staysBehindRearPlane', () => {
    const a = { x: 0.1, y: 1.6, z: -0.54, face: 'rear' as const }
    const b = { x: 0.05, y: 0.4, z: -0.54, face: 'rear' as const }
    const pts = routedCabinetCablePath(a, b, opts)
    for (const p of pts) {
      expect(p.z).toBeLessThanOrEqual(-0.54 + 1e-6)
    }
  })

  test('test_routedOutgoingTrunkPath_frontAndRearPorts_exitToLeftTrunkAnchor', () => {
    const rearPort = { x: -0.15, y: 1.68, z: -0.54, face: 'rear' as const }
    const rearPts = routedOutgoingTrunkPath(rearPort, {
      channelX: -0.38,
      exitX: -0.52,
      exitY: 1.72,
      exitZ: -0.1,
    })
    expect(rearPts[0]).toEqual({ x: rearPort.x, y: rearPort.y, z: rearPort.z })
    expect(rearPts[rearPts.length - 1]).toEqual({ x: -0.52, y: 1.72, z: -0.1 })

    const frontPort = { x: -0.15, y: 1.74, z: 0.54, face: 'front' as const }
    const frontPts = routedOutgoingTrunkPath(frontPort, {
      channelX: -0.38,
      exitX: -0.52,
      exitY: 1.35,
      exitZ: -0.1,
    })
    expect(frontPts[0]).toEqual({ x: frontPort.x, y: frontPort.y, z: frontPort.z })
    expect(frontPts[frontPts.length - 1]).toEqual({ x: -0.52, y: 1.35, z: -0.1 })
  })
})

describe('spaceVertically', () => {
  test('test_spaceVertically_overlappingAdjacentSwitches_enforcesMinGapWithinBounds', () => {
    const placed = spaceVertically(
      [
        { id: 'u42', idealY: 1.84 },
        { id: 'u41', idealY: 1.80 },
        { id: 'u40', idealY: 1.75 },
        { id: 'u39', idealY: 1.71 },
      ],
      0.2,
      1.86,
      0.16,
    )
    const ys = ['u42', 'u41', 'u40', 'u39'].map((id) => placed.get(id)!)
    for (let i = 0; i < ys.length; i++) {
      expect(ys[i]!).toBeGreaterThanOrEqual(0.2 - 1e-6)
      expect(ys[i]!).toBeLessThanOrEqual(1.86 + 1e-6)
    }
    for (let i = 1; i < ys.length; i++) {
      expect(ys[i - 1]! - ys[i]!).toBeGreaterThanOrEqual(0.16 - 1e-6)
    }
  })

  test('test_spaceVertically_alreadySpacedItems_preservesIdealY', () => {
    const placed = spaceVertically(
      [
        { id: 'top', idealY: 1.7 },
        { id: 'bot', idealY: 0.6 },
      ],
      0.2,
      1.86,
      0.16,
    )
    expect(placed.get('top')).toBeCloseTo(1.7, 6)
    expect(placed.get('bot')).toBeCloseTo(0.6, 6)
  })
})

describe('patch-panel telemetry propagation', () => {
  const patchChain = [
    {
      id: 'c1',
      a: { deviceName: 'leaf-1', name: 'Ethernet1', termType: 'interface' },
      b: { deviceName: 'pp-1', name: 'Front1', termType: 'front-port', pairedPort: 'Rear1' },
    },
    {
      id: 'c2',
      a: { deviceName: 'pp-1', name: 'Rear1', termType: 'rear-port' },
      b: { deviceName: 'xc-1', name: 'Rear1', termType: 'rear-port' },
    },
    {
      id: 'c3',
      a: { deviceName: 'xc-1', name: 'Front1', termType: 'front-port', pairedPort: 'Rear1' },
      b: { deviceName: 'spine-01', name: 'leaf1-1', termType: 'interface' },
    },
  ]

  test('test_mapTelemetryToCables_throughTwoPatchPanels_propagatesToPassiveTrunk', () => {
    const telemetry: SiteTelemetry = {
      devices: {
        'leaf-1': { Ethernet1: { txBps: 28e9, rxBps: 19e9, capacityBps: 100e9, stale: false } },
      },
    }
    const m = mapTelemetryToCables(telemetry, patchChain)
    expect(m.get('c1')).toEqual({ pct: 28, bps: 28e9, stale: false })
    expect(m.get('c2')).toEqual({ pct: 28, bps: 28e9, stale: false })
    expect(m.get('c3')).toEqual({ pct: 28, bps: 28e9, stale: false })
  })

  test('test_mapCableDirections_throughPatchPanels_preservesTrueDirectionality', () => {
    const telemetry: SiteTelemetry = {
      devices: {
        'leaf-1': { Ethernet1: { txBps: 28e9, rxBps: 19e9, capacityBps: 100e9, stale: false } },
        'spine-01': { 'leaf1-1': { txBps: 19e9, rxBps: 28e9, capacityBps: 100e9, stale: false } },
      },
    }
    const dirs = mapCableDirections(telemetry, patchChain)
    // On c2: a = pp-1:Rear1 (connected back to leaf-1), b = xc-1:Rear1 (connected forward to spine-01)
    // So a -> b carries leaf-1.tx (28G) and b -> a carries spine-01.tx (19G)
    expect(dirs.get('c2')).toEqual({
      ab: { bps: 28e9, pct: 28 },
      ba: { bps: 19e9, pct: 19 },
      stale: false,
      capacityBps: 100e9,
    })
  })

  test('test_mapTelemetryToCables_patchPanelCycle_terminatesWithoutHanging', () => {
    const cyclic = [
      {
        id: 'cyc1',
        a: { deviceName: 'pp-a', name: 'Front1', termType: 'front-port', pairedPort: 'Rear1' },
        b: { deviceName: 'pp-b', name: 'Front1', termType: 'front-port', pairedPort: 'Rear1' },
      },
      {
        id: 'cyc2',
        a: { deviceName: 'pp-a', name: 'Rear1', termType: 'rear-port' },
        b: { deviceName: 'pp-b', name: 'Rear1', termType: 'rear-port' },
      },
    ]
    expect(mapTelemetryToCables({ devices: {} }, cyclic).size).toBe(0)
  })
})
