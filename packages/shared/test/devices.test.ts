import { describe, expect, test } from 'vitest'
import {
  deviceTransform,
  isRenderableInRack,
  isZeroUConsoleServer,
  shortName,
  U_METERS,
  zeroUConsoleBoxes,
  type RackPlacement,
} from '../src'

const rack: RackPlacement = {
  rackId: '376',
  name: 'rack-a01',
  location: null,
  x: 10,
  z: -4,
  width: 0.6,
  depth: 1.2,
  height: 47 * U_METERS,
}

const dev = (over: Partial<Parameters<typeof deviceTransform>[1]> = {}) => ({
  position: 20 as number | null,
  face: 'FRONT' as string | null,
  uHeight: 1,
  isFullDepth: false,
  ...over,
})

describe('deviceTransform', () => {
  test('1U device at position 20 sits centered on its U slot', () => {
    const t = deviceTransform(rack, dev())!
    // NetBox position is the lowest occupied U, 1-based
    expect(t.y).toBeCloseTo((19 + 0.5) * U_METERS, 6)
    expect(t.h).toBeLessThanOrEqual(U_METERS)
  })

  test('multi-U device occupies its span upward from position', () => {
    const t = deviceTransform(rack, dev({ position: 10, uHeight: 4 }))!
    expect(t.y).toBeCloseTo((9 + 2) * U_METERS, 6)
    expect(t.h).toBeGreaterThan(3.5 * U_METERS)
  })

  test('device is horizontally centered on the rack', () => {
    const t = deviceTransform(rack, dev())!
    expect(t.x).toBeCloseTo(rack.x, 6)
    expect(t.w).toBeLessThan(rack.width)
  })

  test('FRONT half-depth device sits in the +z half, REAR in the -z half', () => {
    const front = deviceTransform(rack, dev({ face: 'FRONT' }))!
    const rear = deviceTransform(rack, dev({ face: 'REAR' }))!
    expect(front.z).toBeGreaterThan(rack.z)
    expect(rear.z).toBeLessThan(rack.z)
  })

  test('full-depth device is centered in z and nearly rack-deep', () => {
    const t = deviceTransform(rack, dev({ isFullDepth: true }))!
    expect(t.z).toBeCloseTo(rack.z, 6)
    expect(t.d).toBeGreaterThan(rack.depth * 0.8)
  })

  test('unpositioned device returns null', () => {
    expect(deviceTransform(rack, dev({ position: null }))).toBeNull()
  })

  test('test_deviceTransform_positionedZeroUHeight_clampsToOneU', () => {
    const t = deviceTransform(rack, dev({ position: 10, uHeight: 0 }))!
    expect(t.h).toBeCloseTo(U_METERS - 0.004, 6)
    expect(t.y).toBeCloseTo((9 + 0.5) * U_METERS, 6)
  })
})

describe('0U console server helpers', () => {
  test('test_isZeroUConsoleServer_matchesOnlyUnpositionedConsoleServer', () => {
    expect(isZeroUConsoleServer({ position: null, roleName: 'console_server' })).toBe(true)
    expect(isZeroUConsoleServer({ position: null, roleName: 'Console_Server' })).toBe(true)
    expect(isZeroUConsoleServer({ position: 40, roleName: 'console_server' })).toBe(false)
    expect(isZeroUConsoleServer({ position: null, roleName: 'pdu' })).toBe(false)
    expect(isZeroUConsoleServer({ position: null, roleName: 'lock' })).toBe(false)
    expect(isZeroUConsoleServer({ position: null, roleName: 'server_blade' })).toBe(false)
  })

  test('test_isRenderableInRack_trueForPositionedOrZeroUConsole', () => {
    expect(isRenderableInRack({ position: 1, roleName: 'leaf' })).toBe(true)
    expect(isRenderableInRack({ position: 40, roleName: 'console_server' })).toBe(true)
    expect(isRenderableInRack({ position: null, roleName: 'console_server' })).toBe(true)
    expect(isRenderableInRack({ position: null, roleName: 'pdu' })).toBe(false)
    expect(isRenderableInRack({ position: null, roleName: 'server_blade' })).toBe(false)
  })

  test('test_zeroUConsoleBoxes_singlePod_sitsOnRearTopCollarClearOfFrameAndPdus', () => {
    const list = [
      { id: 'c0', name: 'con601', position: null, roleName: 'console_server' },
      { id: 'c1', name: 'gcac-1u', position: 40, roleName: 'console_server' },
      { id: 'p1', name: 'pdu601', position: null, roleName: 'pdu' },
    ]
    const placed = zeroUConsoleBoxes(rack, list)
    expect(placed).toHaveLength(1)
    expect(placed[0]!.device.id).toBe('c0')
    const { box } = placed[0]!
    expect(box.x).toBeCloseTo(rack.x, 6)
    expect(box.w).toBeCloseTo(0.16, 6)
    expect(box.h).toBeCloseTo(0.036, 6)
    expect(box.d).toBeCloseTo(0.075, 6)
    // Rests on top-rear collar (height + 0.026) and clears overhead waterfall bar (height + 0.070)
    expect(box.y - box.h / 2).toBeCloseTo(rack.height + 0.026, 6)
    expect(box.y + box.h / 2).toBeLessThan(rack.height + 0.07)
    expect(box.z).toBeCloseTo(rack.z - rack.depth / 2 - 0.015, 6)
    // Strictly inside rear-corner PDU rails (inner edge at width/2 - 0.035)
    expect(box.x - box.w / 2).toBeGreaterThan(rack.x - rack.width / 2 + 0.035)
    expect(box.x + box.w / 2).toBeLessThan(rack.x + rack.width / 2 - 0.035)
  })

  test('test_zeroUConsoleBoxes_multiplePods_fanDeterministicallyWithoutOverlap', () => {
    const two = zeroUConsoleBoxes(rack, [
      { id: '2', name: 'con-b', position: null, roleName: 'console_server' },
      { id: '1', name: 'con-a', position: null, roleName: 'console_server' },
    ])
    expect(two.map((p) => p.device.name)).toEqual(['con-a', 'con-b'])
    expect(two[0]!.box.x + two[0]!.box.w / 2).toBeLessThan(two[1]!.box.x - two[1]!.box.w / 2)
    expect(two[0]!.box.x - two[0]!.box.w / 2).toBeGreaterThan(rack.x - rack.width / 2 + 0.035)
    expect(two[1]!.box.x + two[1]!.box.w / 2).toBeLessThan(rack.x + rack.width / 2 - 0.035)

    // 4 pods shrink cleanly to fit within the clear span with positive gaps
    const four = zeroUConsoleBoxes(rack, [
      { id: '1', name: 'con-1', position: null, roleName: 'console_server' },
      { id: '2', name: 'con-2', position: null, roleName: 'console_server' },
      { id: '3', name: 'con-3', position: null, roleName: 'console_server' },
      { id: '4', name: 'con-4', position: null, roleName: 'console_server' },
    ])
    expect(four).toHaveLength(4)
    const minX = rack.x - (rack.width - 0.12) / 2 - 1e-6
    const maxX = rack.x + (rack.width - 0.12) / 2 + 1e-6
    for (let i = 0; i < four.length; i++) {
      const b = four[i]!.box
      expect(b.w).toBeGreaterThan(0)
      expect(b.x - b.w / 2).toBeGreaterThanOrEqual(minX)
      expect(b.x + b.w / 2).toBeLessThanOrEqual(maxX)
      if (i > 0) {
        const prev = four[i - 1]!.box
        expect(prev.x + prev.w / 2).toBeLessThan(b.x - b.w / 2)
      }
    }
  })
})

describe('shortName', () => {
  test.each([
    ['AMS1-BLF-01.Example.NET.', 'ams1-blf-01'],
    ['ams1-blf-01', 'ams1-blf-01'],
    ['Leaf-1.', 'leaf-1'],
    ['', ''],
  ])('test_shortName_%s_isTheLowercaseHostPart', (host, short) => {
    expect(shortName(host)).toBe(short)
  })
})
