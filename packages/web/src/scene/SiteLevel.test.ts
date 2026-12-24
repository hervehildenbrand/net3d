import { describe, expect, test } from 'vitest'
import { selectCorridorLodZoomedOut, shouldComputeSiteRollups } from './SiteLevel'
import { SiteHall } from './SiteHall'
import { Rooms } from './Rooms'
import { RackPower, RoomPower } from './power'

const REACT_MEMO_TYPE = Symbol.for('react.memo')

describe('SiteLevel hidden gating, LOD selector, and 3D memo boundaries', () => {
  test('test_siteLevel_hiddenInRackView_skipsSiteHallAndThermalRollups', () => {
    // Hidden SiteLevel in Rack View skips expensive rollups and SiteHall reconciliation
    expect(shouldComputeSiteRollups(false)).toBe(false)
    expect(shouldComputeSiteRollups(true)).toBe(true)

    // Discrete boolean LOD selector collapses continuous float camera distance into a single threshold
    expect(selectCorridorLodZoomedOut(null, 20)).toBe(true)
    expect(selectCorridorLodZoomedOut(18, 20)).toBe(true)
    expect(selectCorridorLodZoomedOut(17, 20)).toBe(false)
    expect(selectCorridorLodZoomedOut(12, 20)).toBe(false)

    // Static 3D subtrees carry React.memo boundaries
    for (const Comp of [SiteHall, Rooms, RoomPower, RackPower]) {
      expect((Comp as unknown as { $$typeof?: symbol }).$$typeof).toBe(REACT_MEMO_TYPE)
    }
  })
})
