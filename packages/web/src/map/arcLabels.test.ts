import { describe, expect, it } from 'vitest'
import { halfCandidates } from './arcHalves'
import { labelBox, outwardLabel, placeSlidingLabels, stableRateBoxText, contrastText, wcagContrast, circlesClearOfBoxes, MARKER_RADIUS, type SlidingLabel, type LabelBox, type PlacementMemory } from './arcLabels'
import { specsColor } from '../lib/specsHeatmap'
import { theme } from '../theme'

describe('labelBox', () => {
  it('test_labelBox_width_grows_with_text', () => {
    const short = labelBox('short', '1G', 0, 0)
    const long = labelBox('long', '100.0G', 0, 0)
    expect(long.w).toBeGreaterThan(short.w)
  })

  it('test_labelBox_covers_the_painted_pill_plus_margin', () => {
    // Painted in Chrome at 11 px (600-weight value, 400-weight unit): "13.6 Gbps" is 80 px wide, "2 Gbps" 60.3 px.
    expect(labelBox('k', '13.6 Gbps', 0, 0).w).toBeGreaterThanOrEqual(80 + 4)
    expect(labelBox('k', '2 Gbps', 0, 0).w).toBeGreaterThanOrEqual(60.3 + 4)
    // …without wasting space: no more than 6 px slack beyond pill + margin
    expect(labelBox('k', '13.6 Gbps', 0, 0).w).toBeLessThanOrEqual(80 + 4 + 6)
  })

  it('test_labelBox_is_center_anchored', () => {
    // Box at (100, 50) should have x/y offset so the center is at 100,50
    const box = labelBox('k', '10G', 100, 50)
    // Center of box: x + w/2, y + h/2 should equal the input coords
    expect(box.x + box.w / 2).toBeCloseTo(100, 1)
    expect(box.y + box.h / 2).toBeCloseTo(50, 1)
  })
})

describe('contrastText', () => {
  it('test_contrastText_dark_on_yellow', () => {
    // Yellow is bright, needs dark (black) text
    expect(contrastText('#facc15')).toBe('#000000')
  })

  it('test_contrastText_white_on_blue', () => {
    // Blue is dark, needs white text
    expect(contrastText('#2563eb')).toBe('#ffffff')
  })

  it('test_contrastText_white_on_red', () => {
    // Red is dark, needs white text
    expect(contrastText('#dc2626')).toBe('#ffffff')
  })

  it('test_contrastText_white_on_grey', () => {
    // Grey (stale) is dark, needs white text
    expect(contrastText('#475569')).toBe('#ffffff')
  })

  it('test_contrastText_meets_wcag_aa_across_entire_ramp', () => {
    // Sample utilColor ramp from 0% to 100% plus stale grey and cable.up
    let worstRatio = Infinity

    // Iterate integers to guarantee t=1 is hit (float accumulation skips it)
    for (let i = 0; i <= 100; i++) {
      const t = i / 100
      const bg = specsColor(t, 0, 1)
      const text = contrastText(bg)
      const ratio = wcagContrast(bg, text)
      if (ratio < worstRatio) worstRatio = ratio
      expect(ratio, `t=${t} bg=${bg} text=${text}`).toBeGreaterThanOrEqual(4.5)
    }

    // Special cases: stale grey and up green
    for (const bg of [theme.heatmap.noData, theme.cable.up]) {
      const text = contrastText(bg)
      const ratio = wcagContrast(bg, text)
      if (ratio < worstRatio) worstRatio = ratio
      expect(ratio, `special bg=${bg} text=${text}`).toBeGreaterThanOrEqual(4.5)
    }

    // Worst ratio across entire ramp still meets AA
    expect(worstRatio).toBeGreaterThanOrEqual(4.5)
  })
})

describe('placeSlidingLabels', () => {
  const box = (key: string, x: number, y: number, priority: number) =>
    ({ key, x, y, w: 30, h: 20, priority })

  it('test_placeSlidingLabels_first_candidate_free_index_0', () => {
    const labels: SlidingLabel[] = [
      { key: 'a', priority: 10, candidates: [box('a', 0, 0, 10), box('a', 100, 0, 10)] },
    ]
    const result = placeSlidingLabels(labels)
    expect(result.get('a')).toBe(0)
  })

  it('test_placeSlidingLabels_first_on_marker_second_free_index_1', () => {
    const labels: SlidingLabel[] = [
      { key: 'a', priority: 10, candidates: [box('a', 0, 0, 10), box('a', 100, 0, 10)] },
    ]
    const markers = [{ x: 10, y: 10, r: 15 }] // overlaps first candidate
    const result = placeSlidingLabels(labels, markers)
    expect(result.get('a')).toBe(1)
  })

  it('test_placeSlidingLabels_busier_label_claims_spot_other_slides', () => {
    // Both labels want (0,0) as first choice; busy wins that spot, light slides to its second
    const labels: SlidingLabel[] = [
      { key: 'busy', priority: 100, candidates: [box('busy', 0, 0, 100), box('busy', 200, 0, 100)] },
      { key: 'light', priority: 10, candidates: [box('light', 0, 0, 10), box('light', 100, 0, 10)] },
    ]
    const result = placeSlidingLabels(labels)
    expect(result.get('busy')).toBe(0)
    expect(result.get('light')).toBe(1)
  })

  it('test_placeSlidingLabels_no_free_candidate_key_absent', () => {
    const labels: SlidingLabel[] = [
      { key: 'blocked', priority: 10, candidates: [box('blocked', 0, 0, 10)] },
    ]
    const markers = [{ x: 10, y: 10, r: 20 }]
    const result = placeSlidingLabels(labels, markers)
    expect(result.has('blocked')).toBe(false)
  })

  it('test_placeSlidingLabels_ties_keep_input_order', () => {
    // Same priority: first in input order gets placed first
    const labels: SlidingLabel[] = [
      { key: 'first', priority: 50, candidates: [box('first', 0, 0, 50)] },
      { key: 'second', priority: 50, candidates: [box('second', 10, 0, 50)] }, // overlaps first
    ]
    const result = placeSlidingLabels(labels)
    expect(result.get('first')).toBe(0)
    expect(result.has('second')).toBe(false) // all candidates blocked by 'first'
  })

  it('test_placeSlidingLabels_blockedBox_skipsOverlappingCandidate', () => {
    // A label with first candidate overlapping a blocked box takes its second candidate
    const labels: SlidingLabel[] = [
      { key: 'a', priority: 10, candidates: [box('a', 0, 0, 10), box('a', 100, 0, 10)] },
    ]
    // Blocked box at (0, 0) that overlaps the first candidate
    const blocked: LabelBox[] = [{ key: 'pill', x: 0, y: 0, w: 30, h: 20, priority: 0 }]
    const result = placeSlidingLabels(labels, [], blocked)
    expect(result.get('a')).toBe(1) // Takes second candidate
  })

  it('test_placeArcLabels_digitWidthBoundaryFlip_keepsNeighborLabelPlaced', () => {
    // "10 Mbps" and "10.1 Mbps" must reserve the same collision width so ".0"-stripping doesn't evict a neighbor
    expect(labelBox('a', stableRateBoxText('10 Mbps'), 0, 0).w).toBe(
      labelBox('a', stableRateBoxText('10.1 Mbps'), 0, 0).w,
    )
    const w = labelBox('a', stableRateBoxText('10 Mbps'), 0, 0).w
    const poll1: SlidingLabel[] = [
      { key: 'a', priority: 10_000_000, candidates: [labelBox('a', stableRateBoxText('10 Mbps'), 0, 0, 10_000_000)] },
      { key: 'b', priority: 5_000_000, candidates: [labelBox('b', stableRateBoxText('5 Mbps'), w + 2, 0, 5_000_000)] },
    ]
    const p1 = placeSlidingLabels(poll1)
    expect(p1.get('a')).toBe(0)
    expect(p1.get('b')).toBe(0)

    const poll2: SlidingLabel[] = [
      { key: 'a', priority: 10_100_000, candidates: [labelBox('a', stableRateBoxText('10.1 Mbps'), 0, 0, 10_100_000)] },
      { key: 'b', priority: 5_000_000, candidates: [labelBox('b', stableRateBoxText('5 Mbps'), w + 2, 0, 5_000_000)] },
    ]
    const p2 = placeSlidingLabels(poll2, [], [], { prevSlots: p1 })
    expect(p2.get('a')).toBe(0)
    expect(p2.get('b')).toBe(0)
  })

  it('test_placeArcLabels_lowBpsControlPlaneJitter_preservesStickySlot', () => {
    // Two colliding low-bps labels (12 kbps vs 15 kbps): once 'a' is placed at slot 0, minor noise where 'b' ticks
    // to 18 kbps must NOT evict 'a' or hop 'a' to another slot.
    const poll1: SlidingLabel[] = [
      { key: 'a', priority: 15_000, candidates: [box('a', 0, 0, 15_000), box('a', 100, 0, 15_000)] },
      { key: 'b', priority: 12_000, candidates: [box('b', 0, 0, 12_000), box('b', 100, 0, 12_000)] },
    ]
    const p1 = placeSlidingLabels(poll1)
    expect(p1.get('a')).toBe(0)
    expect(p1.get('b')).toBe(1)

    const poll2: SlidingLabel[] = [
      { key: 'a', priority: 14_000, candidates: [box('a', 0, 0, 14_000), box('a', 100, 0, 14_000)] },
      { key: 'b', priority: 18_000, candidates: [box('b', 0, 0, 18_000), box('b', 100, 0, 18_000)] },
    ]
    const mem: PlacementMemory = { prevSlots: p1 }
    const p2 = placeSlidingLabels(poll2, [], [], mem)
    expect(p2.get('a')).toBe(0)
    expect(p2.get('b')).toBe(1)
  })
})

describe('MARKER_RADIUS', () => {
  it('test_MARKER_RADIUS_is10', () => {
    expect(MARKER_RADIUS).toBe(10)
  })
})

describe('circlesClearOfBoxes', () => {
  const mkBox = (x: number, y: number, w = 40, h = 20): LabelBox => ({ key: 'b', x, y, w, h, priority: 0 })
  const mkCircle = (key: string, x: number, y: number, r = 10) => ({ key, x, y, r })

  it('test_circlesClearOfBoxes_inside_box_dropped', () => {
    // Circle center inside the box => dropped
    const boxes = [mkBox(0, 0, 40, 20)]
    const circles = [mkCircle('c1', 20, 10, 5)]
    expect(circlesClearOfBoxes(circles, boxes).has('c1')).toBe(false)
  })

  it('test_circlesClearOfBoxes_touching_edge_within_r_dropped', () => {
    // Box [0,0 -> 40,20]; circle at (45, 10) with r=10 touches right edge within r
    const boxes = [mkBox(0, 0, 40, 20)]
    const circles = [mkCircle('c1', 45, 10, 10)] // dist to box edge = 5, r=10
    expect(circlesClearOfBoxes(circles, boxes).has('c1')).toBe(false)
  })

  it('test_circlesClearOfBoxes_clear_of_all_kept', () => {
    // Box [0,0 -> 40,20]; circle far away at (100, 100) r=5
    const boxes = [mkBox(0, 0, 40, 20)]
    const circles = [mkCircle('c1', 100, 100, 5)]
    expect(circlesClearOfBoxes(circles, boxes).has('c1')).toBe(true)
  })

  it('test_circlesClearOfBoxes_no_boxes_all_kept', () => {
    const circles = [mkCircle('c1', 0, 0, 10), mkCircle('c2', 50, 50, 10)]
    expect(circlesClearOfBoxes(circles, []).size).toBe(2)
  })
})

describe('outwardLabel', () => {
  it('test_outwardLabel_lineRunsLeft_labelToTheRightAnchoredOnItsLeftEdge', () => {
    expect(outwardLabel({ x: 100, y: 100 }, { x: 50, y: 100 })).toEqual({ dx: 14, dy: 0, tx: '0%', ty: '-50%' })
  })

  it('test_outwardLabel_lineRunsDownRight_labelUpLeftAnchoredOnItsBottomRight', () => {
    const p = outwardLabel({ x: 0, y: 0 }, { x: 10, y: 10 })
    expect(p.dx).toBeCloseTo(-9.9, 1)
    expect(p.dy).toBeCloseTo(-9.9, 1)
    expect([p.tx, p.ty]).toEqual(['-100%', '-100%'])
  })

  it('test_outwardLabel_noDirection_labelAbove', () => {
    expect(outwardLabel({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual({ dx: 0, dy: -14, tx: '-50%', ty: '-100%' })
  })
})

describe('lazy placeSlidingLabels on dense routes', () => {
  it('test_arcLabelsProjection_dense4000PointRoute_projectsLazilyWhilePreservingExactPlacement', () => {
    // 4000-point KMZ route -> first half is indices [0..2000], midpoint is 1000
    const denseIndices = halfCandidates(0, 2000, 2000)
    expect(denseIndices[0]).toBe(1000)

    // Unobstructed: evaluates only 1 candidate instead of all 1,999 vertices
    let projections = 0
    const placed = placeSlidingLabels([
      {
        key: 'dense-kmz',
        priority: 100,
        candidates: [],
        candidateCount: denseIndices.length,
        getCandidate: (idx) => {
          projections += 1
          return labelBox('dense-kmz', '10 Gbps', denseIndices[idx]!, 100, 100)
        },
      },
    ])
    expect(placed.get('dense-kmz')).toBe(0)
    expect(projections).toBe(1)

    // Obstructed at midpoint: matches eager candidates identically without projecting tail vertices
    const obstacle = [{ x: 1000, y: 100, r: 20 }]
    const eager = placeSlidingLabels(
      [
        {
          key: 'dense-kmz',
          priority: 100,
          candidates: denseIndices.map((v) => labelBox('dense-kmz', '10 Gbps', v, 100, 100)),
        },
      ],
      obstacle,
    )
    let obstructedProjections = 0
    const lazy = placeSlidingLabels(
      [
        {
          key: 'dense-kmz',
          priority: 100,
          candidates: [],
          candidateCount: denseIndices.length,
          getCandidate: (idx) => {
            obstructedProjections += 1
            return labelBox('dense-kmz', '10 Gbps', denseIndices[idx]!, 100, 100)
          },
        },
      ],
      obstacle,
    )
    expect(lazy.get('dense-kmz')).toBe(eager.get('dense-kmz'))
    expect(obstructedProjections).toBeLessThan(150)
  })
})
