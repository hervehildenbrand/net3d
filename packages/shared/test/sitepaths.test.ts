import { describe, expect, test } from 'vitest'
import {
  routedDcGatewayPath,
  routedSiteTrayPath,
  spaceRadialAngles,
} from '../src/cablepaths'
import type { Vec3 } from '../src/types'

function circularDiffDeg(a: number, b: number): number {
  const raw = Math.abs((((a - b) % 360) + 360) % 360)
  return Math.min(raw, 360 - raw)
}

describe('routedSiteTrayPath', () => {
  const rackA: Vec3 = { x: -3, y: 1.9, z: -2 }
  const rackB: Vec3 = { x: 4, y: 1.9, z: 2 }

  test('test_routedSiteTrayPath_crossRowRacks_routesOrthogonallyWithoutDiagonalCut', () => {
    const pts = routedSiteTrayPath(rackA, rackB, {
      trayY: 2.35,
      aisleZ: 0,
      cornerRadius: 0, // inspect exact orthogonal control legs
    })
    expect(pts[0]).toEqual(rackA)
    expect(pts[pts.length - 1]).toEqual(rackB)
    // Every horizontal segment at trayY must move strictly along X or strictly along Z (orthogonal!)
    for (let i = 1; i < pts.length; i++) {
      const p0 = pts[i - 1]!
      const p1 = pts[i]!
      const dx = Math.abs(p1.x - p0.x)
      const dy = Math.abs(p1.y - p0.y)
      const dz = Math.abs(p1.z - p0.z)
      // Only one axis changes per orthogonal leg
      const axesMoved = [dx > 1e-4, dy > 1e-4, dz > 1e-4].filter(Boolean).length
      expect(axesMoved).toBeLessThanOrEqual(1)
    }
  })

  test('test_routedSiteTrayPath_preservesExactEndpointsWithRoundedCorners', () => {
    const pts = routedSiteTrayPath(rackA, rackB, {
      trayY: 2.35,
      aisleZ: 0,
      cornerRadius: 0.14,
    })
    expect(pts[0]).toEqual(rackA)
    expect(pts[pts.length - 1]).toEqual(rackB)
    // Rounded bends produce more intermediate points than the 6-vertex raw polyline
    expect(pts.length).toBeGreaterThan(6)
    // Maximum height never drops below trayY on the overhead run
    expect(Math.max(...pts.map((p) => p.y))).toBeCloseTo(2.35, 3)
  })

  test('test_routedSiteTrayPath_sameRowRacks_risesCleanlyAlongRowBusway', () => {
    const left: Vec3 = { x: -2, y: 1.9, z: 1.5 }
    const right: Vec3 = { x: 3, y: 1.9, z: 1.5 }
    const pts = routedSiteTrayPath(left, right, {
      trayY: 2.35,
      aisleZ: 0,
      laneOffset: 0.12,
      cornerRadius: 0,
    })
    expect(pts[0]).toEqual(left)
    expect(pts[pts.length - 1]).toEqual(right)
    // Runs along z = 1.5 + 0.12 without detouring all the way to a distant aisle
    const runZs = pts.slice(1, -1).map((p) => p.z)
    expect(Math.max(...runZs.map((z) => Math.abs(z - 1.5)))).toBeLessThan(0.25)
  })

  test('test_routedSiteTrayPath_elevationAndLaneOffset_separatesParallelTrays', () => {
    const p1 = routedSiteTrayPath(rackA, rackB, { trayY: 2.35, aisleZ: 0, laneOffset: -0.1, elevationOffset: 0, cornerRadius: 0 })
    const p2 = routedSiteTrayPath(rackA, rackB, { trayY: 2.35, aisleZ: 0, laneOffset: 0.1, elevationOffset: 0.08, cornerRadius: 0 })
    const mid1 = p1[Math.floor(p1.length / 2)]!
    const mid2 = p2[Math.floor(p2.length / 2)]!
    expect(mid2.y - mid1.y).toBeCloseTo(0.08, 3)
    expect(Math.abs(mid2.z - mid1.z)).toBeCloseTo(0.2, 3)
  })
})

describe('routedDcGatewayPath', () => {
  const borderTop: Vec3 = { x: -1.5, y: 1.9, z: -2.0 }
  const portal: Vec3 = { x: -9.0, y: 3.4, z: -7.5 }

  test('test_routedDcGatewayPath_borderRackToPortal_archesAboveBothEndpoints', () => {
    const pts = routedDcGatewayPath(borderTop, portal, 1.2, 12)
    expect(pts.length).toBe(13)
    expect(pts[0]).toEqual(borderTop)
    expect(pts[pts.length - 1]).toEqual(portal)
    const mid = pts[6]!
    expect(mid.y).toBeGreaterThan(Math.max(borderTop.y, portal.y) * 0.5)
    // Peak of curve exceeds linear interpolation height
    const linearMidY = (borderTop.y + portal.y) / 2
    expect(mid.y).toBeGreaterThan(linearMidY + 0.4)
  })

  test('test_routedDcGatewayPath_customSegments_returnsExactPointCount', () => {
    const pts = routedDcGatewayPath(borderTop, portal, 0.8, 8)
    expect(pts).toHaveLength(9)
    expect(pts[0]).toEqual(borderTop)
    expect(pts[8]).toEqual(portal)
  })
})

describe('spaceRadialAngles', () => {
  test('test_spaceRadialAngles_emptyInput_returnsEmptyMap', () => {
    expect(spaceRadialAngles([], 22).size).toBe(0)
  })

  test('test_spaceRadialAngles_alreadySpaced_preservesIdealAngles', () => {
    const res = spaceRadialAngles(
      [
        { id: 'FRA1', idealDeg: 90 },
        { id: 'LHR1', idealDeg: 270 },
        { id: 'DC1', idealDeg: 180 },
      ],
      22,
    )
    expect(res.get('FRA1')).toBeCloseTo(90, 2)
    expect(res.get('LHR1')).toBeCloseTo(270, 2)
    expect(res.get('DC1')).toBeCloseTo(180, 2)
  })

  test('test_spaceRadialAngles_clusteredPeers_enforcesMinGapDeg', () => {
    const res = spaceRadialAngles(
      [
        { id: 'FRA1', idealDeg: 140 },
        { id: 'MUC1', idealDeg: 141 },
        { id: 'ZRH1', idealDeg: 143 },
        { id: 'MIL1', idealDeg: 145 },
      ],
      22,
    )
    const vals = [...res.values()]
    for (let i = 0; i < vals.length; i++) {
      for (let j = i + 1; j < vals.length; j++) {
        expect(circularDiffDeg(vals[i]!, vals[j]!)).toBeGreaterThanOrEqual(21.9)
      }
    }
  })

  test('test_spaceRadialAngles_wrapAroundZero_separates358And2DegCleanly', () => {
    const res = spaceRadialAngles(
      [
        { id: 'ARN1', idealDeg: 358 },
        { id: 'OSL1', idealDeg: 2 },
      ],
      24,
    )
    const a = res.get('ARN1')!
    const b = res.get('OSL1')!
    expect(a).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(360)
    expect(b).toBeGreaterThanOrEqual(0)
    expect(b).toBeLessThan(360)
    expect(circularDiffDeg(a, b)).toBeGreaterThanOrEqual(23.9)
  })

  test('test_spaceRadialAngles_overSubscribedPeers_distributesAroundCircle', () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ id: `P${i}`, idealDeg: i * 3 }))
    const res = spaceRadialAngles(items, 30) // 20 * 30 = 600 > 360 → clamps to 18°
    const vals = [...res.values()]
    expect(vals).toHaveLength(20)
    for (let i = 0; i < vals.length; i++) {
      for (let j = i + 1; j < vals.length; j++) {
        expect(circularDiffDeg(vals[i]!, vals[j]!)).toBeGreaterThanOrEqual(17.5)
      }
    }
  })
})
