/**
 * A switch's uplink strip: one cell per spine, then its total (or one spine's) rate text.
 */
import { compactBps, type DirLive } from '@net3d/shared'
import type { EdgeStyle, RiserLive } from '../lib/logicalView'

export interface StripCell {
  spineId: string
  edgeId: string | null
  state: 'none' | 'live' | 'down'
  color: string | null
  dim: boolean
  erroring: boolean
  down: boolean
}

export interface Strip {
  cells: StripCell[]
  text: string | null
  muted: boolean
  hasError: boolean
  hasDown: boolean
}

export const compactRate = (d: DirLive) => (d.bps === null ? '–' : compactBps(d.bps))

export function stripOf(
  spineOrder: readonly string[],
  uplinks: readonly { edgeId: string; spineId: string }[],
  styles: ReadonlyMap<string, EdgeStyle>, // the `colors` memo (colour of the busier direction, `dashed`)
  visible: ReadonlySet<string>, // the `visible` memo
  live: RiserLive | undefined,
  outArrow: '↑' | '↓', // flowArrow(node -> its spine row)
  lens: string | null, // focused spine id
): Strip {
  const link = (spineId: string) => uplinks.find((u) => u.spineId === spineId && visible.has(u.edgeId))
  const cells = spineOrder.map((spineId): StripCell => {
    const u = link(spineId)
    const style = u && styles.get(u.edgeId)
    return {
      spineId,
      edgeId: u?.edgeId ?? null,
      state: !u ? 'none' : style?.down || style?.dashed ? 'down' : 'live',
      color: style?.color ?? null,
      dim: lens !== null && lens !== spineId,
      erroring: Boolean(style?.erroring),
      down: Boolean(style?.down),
    }
  })
  const hasError = cells.some((c) => c.erroring)
  const hasDown = cells.some((c) => c.down)

  if (lens !== null && !link(lens)) return { cells, text: '–', muted: true, hasError, hasDown }
  const src = lens !== null ? live?.perSpine.find((p) => p.spineId === lens)?.dirs : live
  if (!src) return { cells, text: null, muted: false, hasError, hasDown }
  if (src.stale) return { cells, text: 'stale', muted: true, hasError, hasDown }
  if (src.out.bps === null && src.in.bps === null) return { cells, text: null, muted: false, hasError, hasDown }
  const [up, down] = outArrow === '↑' ? [src.out, src.in] : [src.in, src.out]
  return { cells, text: `↑${compactRate(up)} ↓${compactRate(down)}`, muted: false, hasError, hasDown }
}
