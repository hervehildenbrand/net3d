import { describe, expect, it } from 'vitest'
import { boardGrid, perRow } from './boardGrid'

const grid = (sizes: number[], tileW = 92) => boardGrid(sizes, tileW, 232, 16)
const rowsOf = (g: ReturnType<typeof grid>, i: number) => new Set(g.groups[i]!.tiles.map((t) => t.y)).size

describe('perRow', () => {
  it('test_perRow_balancedRows_neverWiderThanCols', () => {
    expect(perRow(37, 12)).toBe(10)
    expect(perRow(11, 12)).toBe(11)
    expect(perRow(36, 9)).toBe(9)
  })
  it('test_perRow_emptyGroup_isZero', () => {
    expect(perRow(0, 12)).toBe(0)
  })
})

describe('boardGrid', () => {
  it('test_boardGrid_36Tiles_picksNineColumnsFourRows', () => {
    const g = grid([36])
    expect(g.perRowMax).toBe(9)
    expect(rowsOf(g, 0)).toBe(4)
    expect(g.w).toBe(876)
    expect(g.h).toBe(294)
  })

  it('test_boardGrid_37And11_widestRowThirteenSecondHeadBelowFirst', () => {
    const g = grid([37, 11])
    expect(g.perRowMax).toBe(13)
    expect(rowsOf(g, 0)).toBe(3)
    expect(rowsOf(g, 1)).toBe(1)
    expect(g.w).toBe(1268)
    expect(g.groups[0]!.headY).toBe(0)
    expect(g.groups[1]!.headY).toBe(234)
    expect(g.h).toBe(318)
  })

  it('test_boardGrid_48Tiles_twelveColumnsFourRows', () => {
    const g = grid([48])
    expect(g.perRowMax).toBe(12)
    expect(rowsOf(g, 0)).toBe(4)
  })

  it('test_boardGrid_30Tiles_threeRowsOfTen', () => {
    const g = grid([30])
    expect(g.perRowMax).toBe(10)
    expect(rowsOf(g, 0)).toBe(3)
  })

  it('test_boardGrid_6Tiles_singleRow', () => {
    const g = grid([6])
    expect(g.perRowMax).toBe(6)
    expect(rowsOf(g, 0)).toBe(1)
    expect(g.w).toBe(582)
    expect(g.h).toBe(84)
  })

  it('test_boardGrid_threeGroupsWideTiles_elevenColumns', () => {
    // tileWidth(8) = 125, pitch 131. 11 columns: 22 in 2 rows of 11, 24 in 3 rows of 8,
    // min(1172 / 1467, 560 / 746) = 0.751; 12 columns: min(1172 / 1598, 560 / 676) = 0.733
    const g = grid([2, 24, 22], 125)
    expect(g.perRowMax).toBe(11)
    expect([0, 1, 2].map((i) => rowsOf(g, i))).toEqual([1, 3, 2])
    expect(g.w).toBe(1435)
    expect(g.h).toBe(482)
  })

  it('test_boardGrid_noGroups_isEmpty', () => {
    expect(grid([])).toEqual({ perRowMax: 0, w: 0, h: 0, groups: [] })
  })

  it('test_boardGrid_tilePositions_followTheGridFormula', () => {
    const sizes = [37, 11]
    const g = grid(sizes)
    g.groups.forEach((grp, gi) => {
      const p = perRow(sizes[gi]!, 13)
      expect(grp.tiles).toHaveLength(sizes[gi]!)
      grp.tiles.forEach((t, i) => {
        expect(t.x).toBe((i % p) * (92 + 6))
        expect(t.y).toBe(grp.headY + 20 + Math.floor(i / p) * 70)
      })
    })
  })
})
