import { describe, expect, test } from 'vitest'
import { scaleOf, toDiagram, type Box, type Size } from './viewBox'
import { computePinchStep, reanchorPanAfterPinch, stepZoomButton } from './touchPinch'

const VP: Size = { w: 400, h: 800 }
const VIEW: Box = { x: 0, y: 0, w: 400, h: 800 } // initial scale = 1

describe('touchPinch', () => {
  test('test_computePinchStep_spreadFingers_zoomsInAroundMidpoint', () => {
    const prevA = { x: 150, y: 400 }
    const prevB = { x: 250, y: 400 }
    // Spread fingers symmetrically from 100px apart to 200px apart around midpoint (200, 400)
    const nextA = { x: 100, y: 400 }
    const nextB = { x: 300, y: 400 }
    const beforeMid = toDiagram(VIEW, VP, 200, 400)

    const next = computePinchStep(prevA, prevB, nextA, nextB, VIEW, VP, 0.25, 12)

    expect(scaleOf(next, VP)).toBeCloseTo(2, 5)
    const afterMid = toDiagram(next, VP, 200, 400)
    expect(afterMid.x).toBeCloseTo(beforeMid.x, 5)
    expect(afterMid.y).toBeCloseTo(beforeMid.y, 5)
  })

  test('test_computePinchStep_parallelDrag_pansWithoutZooming', () => {
    const prevA = { x: 100, y: 300 }
    const prevB = { x: 200, y: 300 }
    const nextA = { x: 140, y: 360 }
    const nextB = { x: 240, y: 360 }

    const next = computePinchStep(prevA, prevB, nextA, nextB, VIEW, VP, 0.25, 12)

    expect(scaleOf(next, VP)).toBeCloseTo(1, 5)
    expect(next.x).toBeCloseTo(-40, 5)
    expect(next.y).toBeCloseTo(-60, 5)
  })

  test('test_computePinchStep_zeroDistanceOrExtremeSpread_clampsSafely', () => {
    const samePrev = computePinchStep(
      { x: 100, y: 100 },
      { x: 100, y: 100 },
      { x: 50, y: 100 },
      { x: 150, y: 100 },
      VIEW,
      VP,
      0.5,
      12,
    )
    expect(samePrev).toEqual(VIEW)

    const sameNext = computePinchStep(
      { x: 50, y: 100 },
      { x: 150, y: 100 },
      { x: 100, y: 100 },
      { x: 100, y: 100 },
      VIEW,
      VP,
      0.5,
      12,
    )
    expect(sameNext).toEqual(VIEW)

    const maxZoom = computePinchStep(
      { x: 199, y: 400 },
      { x: 201, y: 400 },
      { x: 0, y: 400 },
      { x: 400, y: 400 },
      VIEW,
      VP,
      0.5,
      12,
    )
    expect(scaleOf(maxZoom, VP)).toBeCloseTo(12, 5)
    expect(Number.isFinite(maxZoom.x) && Number.isFinite(maxZoom.y)).toBe(true)

    const minZoom = computePinchStep(
      { x: 0, y: 400 },
      { x: 400, y: 400 },
      { x: 199, y: 400 },
      { x: 201, y: 400 },
      VIEW,
      VP,
      0.5,
      12,
    )
    expect(scaleOf(minZoom, VP)).toBeCloseTo(0.5, 5)
    expect(Number.isFinite(minZoom.x) && Number.isFinite(minZoom.y)).toBe(true)
  })

  test('test_stepZoomButton_inAndOut_zoomsAroundViewportCenter', () => {
    const centerBefore = toDiagram(VIEW, VP, VP.w / 2, VP.h / 2)

    const zoomedIn = stepZoomButton(VIEW, VP, 'in', 0.5, 12)
    expect(scaleOf(zoomedIn, VP)).toBeCloseTo(1.35, 5)
    expect(toDiagram(zoomedIn, VP, VP.w / 2, VP.h / 2)).toEqual(centerBefore)

    const zoomedOut = stepZoomButton(VIEW, VP, 'out', 0.5, 12)
    expect(scaleOf(zoomedOut, VP)).toBeCloseTo(1 / 1.35, 5)
    expect(toDiagram(zoomedOut, VP, VP.w / 2, VP.h / 2)).toEqual(centerBefore)

    const clampedMin = stepZoomButton(VIEW, VP, 'out', 0.9, 12)
    expect(scaleOf(clampedMin, VP)).toBeCloseTo(0.9, 5)

    const clampedMax = stepZoomButton(VIEW, VP, 'in', 0.5, 1.1)
    expect(scaleOf(clampedMax, VP)).toBeCloseTo(1.1, 5)
  })

  test('test_reanchorPanAfterPinch_oneRemainingPointer_anchorsWithoutJump', () => {
    expect(reanchorPanAfterPinch(new Map(), VIEW)).toBeNull()
    expect(
      reanchorPanAfterPinch(
        new Map([
          [1, { x: 10, y: 20 }],
          [2, { x: 30, y: 40 }],
        ]),
        VIEW,
      ),
    ).toBeNull()
    expect(reanchorPanAfterPinch(new Map([[2, { x: 120, y: 240 }]]), VIEW)).toEqual({
      startX: 120,
      startY: 240,
      startView: VIEW,
      moved: true,
    })
  })
})
