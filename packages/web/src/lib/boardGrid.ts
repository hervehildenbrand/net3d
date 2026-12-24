export const REF_W = 1172 // diagram area of a 1440 x 900 window, sites menu open
export const REF_H = 560
export const BOARD_COLS_MIN = 6
export const BOARD_COLS_MAX = 16
export const TILE_GAP = 6
export const TILE_H = 64
export const GROUP_HEAD_H = 20
export const HALL_GAP = 10 // between hall groups

export interface BoardGrid {
  perRowMax: number // widest row actually used
  w: number // perRowMax * (tileW + TILE_GAP) - TILE_GAP; 0 when no tiles
  h: number // first header top to last tile bottom
  groups: { headY: number; tiles: { x: number; y: number }[] }[] // relative to the grid's top-left
}

/** rows = ceil(n / cols); perRow = ceil(n / rows): balanced rows, never wider than cols. */
export const perRow = (n: number, cols: number) => (n === 0 ? 0 : Math.ceil(n / Math.ceil(n / cols)))

const sizeAt = (sizes: readonly number[], tileW: number, cols: number) => {
  const perRowMax = Math.max(...sizes.map((n) => perRow(n, cols)))
  const h = sizes.reduce(
    (sum, n, i) =>
      sum + (i ? HALL_GAP : 0) + GROUP_HEAD_H + Math.ceil(n / cols) * (TILE_H + TILE_GAP) - TILE_GAP,
    0,
  )
  return { perRowMax, w: perRowMax * (tileW + TILE_GAP) - TILE_GAP, h }
}

/** Pick the column count whose grid best fills the reference frame, then place every tile. */
export function boardGrid(groupSizes: readonly number[], tileW: number, top: number, margin: number): BoardGrid {
  if (groupSizes.length === 0) return { perRowMax: 0, w: 0, h: 0, groups: [] }

  let best = { score: -Infinity, cols: BOARD_COLS_MIN }
  for (let cols = BOARD_COLS_MIN; cols <= BOARD_COLS_MAX; cols++) {
    const { w, h } = sizeAt(groupSizes, tileW, cols)
    const score = Math.min(REF_W / (w + 2 * margin), REF_H / (top + h + 2 * margin))
    if (score > best.score) best = { score, cols } // strict: ties keep the smaller cols
  }

  const { perRowMax, w, h } = sizeAt(groupSizes, tileW, best.cols)
  let headY = 0
  const groups = groupSizes.map((n) => {
    const per = perRow(n, best.cols)
    const tiles = Array.from({ length: n }, (_, i) => ({
      x: (i % per) * (tileW + TILE_GAP),
      y: headY + GROUP_HEAD_H + Math.floor(i / per) * (TILE_H + TILE_GAP),
    }))
    const group = { headY, tiles }
    headY += GROUP_HEAD_H + Math.ceil(n / best.cols) * (TILE_H + TILE_GAP) - TILE_GAP + HALL_GAP
    return group
  })
  return { perRowMax, w, h, groups }
}
