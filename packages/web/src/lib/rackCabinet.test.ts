import { describe, expect, test } from 'vitest'
import { DEFAULT_THRESHOLDS, U_METERS, type DeviceBox, type RackPlacement } from '@net3d/shared'
import {
  assignCableLanes,
  assignTrunkChannelX,
  buildCabinetFrame,
  buildDeviceBezelMeter,
  buildURulerTicks,
  computeRackCameraPose,
  createBezelMeterAnimState,
  selectVisibleTrunkBadges,
  stepBezelMeterAnim,
} from './rackCabinet'
import type { RackView } from '../store/useAppStore'

const placement: RackPlacement = {
  rackId: 'r1',
  name: 'AMS1-SRV-01',
  location: 'Hall A',
  x: 2,
  z: -1,
  width: 0.6,
  depth: 1.2,
  height: 42 * U_METERS,
}

describe('buildCabinetFrame', () => {
  test('test_buildCabinetFrame_createsPostsCollarsManagersAndOverheadLadder', () => {
    const frame = buildCabinetFrame(placement)
    // 4 vertical posts + 4 top rails + 4 bottom rails + 1 overhead ladder = 13 structural members
    expect(frame.members.length).toBe(13)
    // Left and right external vertical cable managers sit outside cabinet width
    expect(frame.managers).toHaveLength(2)
    const xs = frame.managers.map((m) => m.position[0]).sort((a, b) => a - b)
    expect(xs[0]!).toBeLessThan(placement.x - placement.width / 2)
    expect(xs[1]!).toBeGreaterThan(placement.x + placement.width / 2)
  })
})

describe('buildURulerTicks', () => {
  test('test_buildURulerTicks_generatesEveryUTickAndMajorLabels', () => {
    const { ticks, labels } = buildURulerTicks(placement, 42)
    expect(ticks).toHaveLength(42)
    expect(labels.map((l) => l.u)).toEqual([1, 5, 10, 15, 20, 25, 30, 35, 40, 42])
    expect(labels[0]!.text).toBe('U1')
    expect(labels[labels.length - 1]!.text).toBe('U42')
  })

  test('test_buildURulerTicks_handlesNonStandardRackHeightWithoutDuplicateTop', () => {
    const { labels } = buildURulerTicks(placement, 20)
    // 20 is already a multiple of 5 so it shouldn't duplicate
    expect(labels.map((l) => l.u)).toEqual([1, 5, 10, 15, 20])
  })
})

describe('buildDeviceBezelMeter', () => {
  const box: DeviceBox = { x: 2, y: 1.5, z: -1, w: 0.56, h: 0.04, d: 1.08 }

  test('test_buildDeviceBezelMeter_returnsNullWhenNoLiveTelemetry', () => {
    expect(
      buildDeviceBezelMeter(box, {
        rxBps: null,
        txBps: null,
        maxPct: null,
        stale: false,
        monitoredPorts: 0,
        totalPorts: 2,
        color: null,
      }),
    ).toBeNull()
  })

  test('test_buildDeviceBezelMeter_returnsFrontAndRearStripsProudOfFaces', () => {
    const meter = buildDeviceBezelMeter(box, {
      rxBps: 10e9,
      txBps: 5e9,
      maxPct: 40,
      stale: false,
      monitoredPorts: 2,
      totalPorts: 2,
      color: '#f59e0b',
    })
    expect(meter).not.toBeNull()
    expect(meter!.frontZ).toBeGreaterThan(box.z + box.d / 2)
    expect(meter!.rearZ).toBeLessThan(box.z - box.d / 2)
    expect(meter!.fillW).toBeGreaterThan(0)
    expect(meter!.fillW).toBeLessThanOrEqual(meter!.trackW)
    expect(meter!.color).toBe('#f59e0b')
  })
})

describe('stepBezelMeterAnim', () => {
  test('test_stepBezelMeterAnim_movesSmoothlyTowardTargetWidthAndColor', () => {
    const start = createBezelMeterAnimState(0.05, '#2563eb')
    const step = stepBezelMeterAnim(start, 0.4, '#dc2626', 1 / 60)

    expect(step.settled).toBe(false)
    expect(step.state.fillW).toBeGreaterThan(0.05)
    expect(step.state.fillW).toBeLessThan(0.4)
    expect(step.state.r).toBeGreaterThan(start.r)
    expect(step.state.b).toBeLessThan(start.b)
    expect(step.colorHex).toMatch(/^#[0-9a-f]{6}$/)
    expect(step.colorHex).not.toBe('#2563eb')
    expect(step.colorHex).not.toBe('#dc2626')
  })

  test('test_stepBezelMeterAnim_convergesAndSettlesWithinOneAndAHalfSeconds', () => {
    let state = createBezelMeterAnimState(0.04, '#2563eb')
    let settled = false
    let colorHex = '#2563eb'
    for (let i = 0; i < 90; i++) {
      const next = stepBezelMeterAnim(state, 0.42, '#facc15', 1 / 60)
      state = next.state
      colorHex = next.colorHex
      if (next.settled) {
        settled = true
        break
      }
    }

    expect(settled).toBe(true)
    expect(state.fillW).toBe(0.42)
    expect(colorHex).toBe('#facc15')
  })

  test('test_stepBezelMeterAnim_snapsImmediatelyUnderReducedMotion', () => {
    const start = createBezelMeterAnimState(0.05, '#2563eb')
    const step = stepBezelMeterAnim(start, 0.4, '#dc2626', 1 / 60, true)

    expect(step.settled).toBe(true)
    expect(step.state.fillW).toBe(0.4)
    expect(step.colorHex).toBe('#dc2626')
  })

  test('test_stepBezelMeterAnim_clampsLargeDeltaTimeAndPreservesStateOnZeroDt', () => {
    const start = createBezelMeterAnimState(0.05, '#2563eb')
    const zero = stepBezelMeterAnim(start, 0.4, '#dc2626', 0)
    expect(zero.settled).toBe(false)
    expect(zero.state.fillW).toBe(0.05)

    const hugeDt = stepBezelMeterAnim(start, 0.4, '#dc2626', 5.0)
    expect(hugeDt.settled).toBe(false)
    expect(hugeDt.state.fillW).toBeGreaterThan(0.05)
    expect(hugeDt.state.fillW).toBeLessThan(0.25)
  })

  test('test_stepBezelMeterAnim_redirectsSmoothlyWhenTargetChangesMidFlight', () => {
    let state = createBezelMeterAnimState(0.05, '#2563eb')
    for (let i = 0; i < 10; i++) {
      state = stepBezelMeterAnim(state, 0.45, '#dc2626', 1 / 60).state
    }
    const midFillW = state.fillW
    expect(midFillW).toBeGreaterThan(0.15)
    expect(midFillW).toBeLessThan(0.45)

    const reversed = stepBezelMeterAnim(state, 0.1, '#2563eb', 1 / 60)
    expect(reversed.settled).toBe(false)
    expect(reversed.state.fillW).toBeLessThan(midFillW)
    expect(reversed.state.fillW).toBeGreaterThan(0.1)
  })

  test('test_stepBezelMeterAnim_subPixelDeltaUnder1mm_settlesImmediately', () => {
    // 0.8 mm difference (< 1e-3 m ~0.5 px) and 0.9 RGB diff (< 1.0 RGB) must settle immediately
    const start = createBezelMeterAnimState(0.2, '#2563eb')
    const step = stepBezelMeterAnim(start, 0.2008, '#2563ec', 0)
    expect(step.settled).toBe(true)
    expect(step.state.fillW).toBe(0.2008)
    expect(step.colorHex).toBe('#2563ec')
  })

  test('test_stepBezelMeterAnim_visibleStepAbove1mm_glidesWithSameSpeed', () => {
    // 5 mm step (> 1e-3 m) must NOT snap on dt=0 and must glide smoothly at BEZEL_METER_SMOOTH_SPEED=6.0
    const start = createBezelMeterAnimState(0.2, '#2563eb')
    const probe = stepBezelMeterAnim(start, 0.205, '#2563eb', 0)
    expect(probe.settled).toBe(false)

    const dt = 1 / 60
    const step = stepBezelMeterAnim(start, 0.205, '#2563eb', dt)
    const expectedAlpha = 1 - Math.exp(-6.0 * dt)
    expect(step.settled).toBe(false)
    expect(step.state.fillW).toBeCloseTo(0.2 + 0.005 * expectedAlpha, 6)
  })
})

describe('assignCableLanes', () => {
  test('test_assignCableLanes_groupsBySwitchOutsideRightPost', () => {
    const lanes = assignCableLanes(placement, [
      { id: 'c1', groupKey: 'leaf-1', frontOnly: false },
      { id: 'c2', groupKey: 'leaf-1', frontOnly: false },
      { id: 'c3', groupKey: 'leaf-2', frontOnly: false },
      { id: 'p1', groupKey: 'leaf-1', frontOnly: true },
    ])
    const rEdge = placement.x + placement.width / 2
    expect(lanes.get('c1')!.channelX).toBeGreaterThan(rEdge)
    // Same switch shares a tight lane band; different switches separate
    expect(lanes.get('c3')!.channelX).not.toBeCloseTo(lanes.get('c1')!.channelX, 4)
    // Front-only patch cord uses left front duct
    expect(lanes.get('p1')!.frontDuctX).toBeLessThan(placement.x - placement.width / 2)
  })
})

describe('computeRackCameraPose', () => {
  const views: RackView[] = ['iso', 'front', 'rear', 'left', 'right']

  test.each(views)('test_computeRackCameraPose_%s_staysSafelyInsideRackExitRearm', (view) => {
    for (const panelOpen of [false, true]) {
      const pose = computeRackCameraPose(placement, view, panelOpen)
      const dist = Math.hypot(
        pose.position[0] - placement.x,
        pose.position[1] - placement.height / 2,
        pose.position[2] - placement.z,
      )
      expect(dist).toBeLessThan(DEFAULT_THRESHOLDS.rackExitRearm - 0.15)
    }
  })

  test('test_computeRackCameraPose_panelOpenShiftsTargetHorizontally', () => {
    const closed = computeRackCameraPose(placement, 'front', false)
    const open = computeRackCameraPose(placement, 'front', true)
    expect(open.target[0]).toBeGreaterThan(closed.target[0])
  })

  test('test_computeRackCameraPose_tall47URackStaysInsideExitRearmAndFramesFurtherBack', () => {
    const tall: RackPlacement = { ...placement, height: 47 * U_METERS }
    for (const view of views) {
      for (const panelOpen of [false, true]) {
        const pose = computeRackCameraPose(tall, view, panelOpen)
        const dist = Math.hypot(
          pose.position[0] - tall.x,
          pose.position[1] - tall.height / 2,
          pose.position[2] - tall.z,
        )
        expect(dist).toBeLessThan(DEFAULT_THRESHOLDS.rackExitRearm - 0.15)
      }
    }
    const iso42 = computeRackCameraPose(placement, 'iso', true)
    const iso47 = computeRackCameraPose(tall, 'iso', true)
    const d42 = Math.hypot(iso42.position[0] - placement.x, iso42.position[2] - placement.z)
    const d47 = Math.hypot(iso47.position[0] - tall.x, iso47.position[2] - tall.z)
    expect(d47).toBeGreaterThan(d42)
  })

  test('test_computeRackCameraPose_sitesMenuOpen_shiftsTargetLeftAndClearsTopHeader', () => {
    const closedMenu = computeRackCameraPose(placement, 'iso', true, false)
    const openMenu = computeRackCameraPose(placement, 'iso', true, true)
    // Shifting target left moves the 3D cabinet rightward, clearing left-side trunk pills from SitesMenu
    expect(openMenu.target[0]).toBeLessThan(closedMenu.target[0])
    // Raised look-at target pushes the top of the rack downward clear of the top-left HUD
    expect(openMenu.target[1]).toBeGreaterThanOrEqual(placement.height * 0.56)
    // Still safely inside rackExitRearm across all 5 views even on a 47U rack with menu open
    const tall: RackPlacement = { ...placement, height: 47 * U_METERS }
    for (const view of views) {
      for (const panelOpen of [false, true]) {
        const pose = computeRackCameraPose(tall, view, panelOpen, true)
        const dist = Math.hypot(pose.position[0] - tall.x, pose.position[1] - tall.height / 2, pose.position[2] - tall.z)
        expect(dist).toBeLessThan(DEFAULT_THRESHOLDS.rackExitRearm - 0.15)
      }
    }
  })
})

describe('selectVisibleTrunkBadges', () => {
  const mk = (i: number, localDevices: string[], count = 2, rxBps: number | null = null) => ({
    id: `dest_${i}`,
    localDevice: localDevices[0]!,
    localDevices,
    count,
    cableIds: [`c-${i}`],
    chainCableIds: [`c-${i}`],
    rxBps,
    txBps: null,
  })

  test('test_selectVisibleTrunkBadges_returnsAllWhenWithinBudget', () => {
    const trunks = [mk(1, ['leaf-1']), mk(2, ['leaf-2'])]
    const res = selectVisibleTrunkBadges(trunks, { maxBadges: 8 })
    expect(res.visible).toHaveLength(2)
    expect(res.overflowCount).toBe(0)
    expect(res.overflowLinkCount).toBe(0)
  })

  test('test_selectVisibleTrunkBadges_capsHighFanoutAndPromotesFocusedDevice', () => {
    const trunks = Array.from({ length: 30 }, (_, i) =>
      mk(i, [i === 25 ? 'sw655' : 'sp601'], i === 0 ? 5 : 2),
    )
    const res = selectVisibleTrunkBadges(trunks, {
      maxBadges: 8,
      highlightDeviceName: 'sw655',
    })
    // Reserves 1 slot for the "+N more" summary badge => 7 visible + 23 overflow
    expect(res.visible).toHaveLength(7)
    expect(res.visible[0]!.id).toBe('dest_25')
    expect(res.overflowCount).toBe(23)
    expect(res.overflowLinkCount).toBe(46)
  })

  test('test_selectVisibleTrunkBadges_promotesErroringTrunksAheadOfTracedAndFocused', () => {
    const trunks = Array.from({ length: 30 }, (_, i) => ({
      ...mk(i, [i === 25 ? 'sw655' : 'sp601'], 2),
      errorRate: i === 29 ? 8.5 : 0,
    }))
    const res = selectVisibleTrunkBadges(trunks, {
      maxBadges: 8,
      highlightDeviceName: 'sw655',
      tracedCableIds: new Set(['c-12']),
    })
    expect(res.visible[0]!.id).toBe('dest_29')
    expect(res.visible[1]!.id).toBe('dest_12')
    expect(res.visible[2]!.id).toBe('dest_25')
  })

  test('test_selectVisibleTrunkBadges_promotesDownTrunksAheadOfErroringTrunks', () => {
    const trunks = Array.from({ length: 30 }, (_, i) => ({
      ...mk(i, ['sp601'], 2),
      errorRate: i === 29 ? 8.5 : 0,
      downCount: i === 28 ? 1 : 0,
    }))
    const res = selectVisibleTrunkBadges(trunks, { maxBadges: 8 })
    expect(res.visible[0]!.id).toBe('dest_28')
    expect(res.visible[1]!.id).toBe('dest_29')
  })

  test('test_selectVisibleTrunkBadges_prevVisibleOrder_keepsStickyBadgesAcrossMinorBpsFlip', () => {
    const poll1 = Array.from({ length: 12 }, (_, i) =>
      mk(i, ['sp601'], 2, (200 - i * 5) * 1_000_000),
    )
    const sel1 = selectVisibleTrunkBadges(poll1, { maxBadges: 8 })
    const prevVisibleOrder = sel1.visible.map((t) => t.id)
    expect(prevVisibleOrder).toEqual(['dest_0', 'dest_1', 'dest_2', 'dest_3', 'dest_4', 'dest_5', 'dest_6'])

    // On poll 2, overflow trunk dest_7 edges slightly ahead of dest_6 (175M vs 170M < 1.5x)
    const poll2 = poll1.map((t) =>
      t.id === 'dest_7' ? { ...t, rxBps: 175_000_000 } : t.id === 'dest_6' ? { ...t, rxBps: 168_000_000 } : t,
    )
    // Even if caller passes trunks reordered by live bps, sticky memory keeps dest_6 visible
    const poll2ByBps = [...poll2].sort((a, b) => (b.rxBps ?? 0) - (a.rxBps ?? 0))
    const sel2 = selectVisibleTrunkBadges(poll2ByBps, { maxBadges: 8, prevVisibleOrder })
    expect(sel2.visible.map((t) => t.id)).toEqual(prevVisibleOrder)
  })
})

describe('assignTrunkChannelX', () => {
  test('test_rackCables_channelX_staysConstantWhenTrunkBpsOrderFlips', () => {
    const leftChannelX = -0.36
    const poll1 = [{ id: 'rack-c' }, { id: 'rack-a' }, { id: 'rack-d' }, { id: 'rack-b' }]
    const poll2 = [{ id: 'rack-b' }, { id: 'rack-d' }, { id: 'rack-a' }, { id: 'rack-c' }]
    const lanes1 = assignTrunkChannelX(poll1, leftChannelX)
    const lanes2 = assignTrunkChannelX(poll2, leftChannelX)
    for (const { id } of poll1) {
      expect(lanes2.get(id)).toBe(lanes1.get(id))
    }
    // Verify 4 distinct lanes separated by 0.014m
    expect(new Set(lanes1.values()).size).toBe(4)
  })
})
