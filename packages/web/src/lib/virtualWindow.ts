export interface VirtualWindow {
  start: number
  end: number
  topSpacerPx: number
  bottomSpacerPx: number
}

const DEFAULT_OVERSCAN_ROWS = 6

/** Compute visible row slice + spacer heights for fixed-row-height table virtualization. */
export function computeVirtualWindow({
  totalCount,
  scrollTop,
  viewportHeight,
  rowHeight,
  overscan = DEFAULT_OVERSCAN_ROWS,
}: {
  totalCount: number
  scrollTop: number
  viewportHeight: number
  rowHeight: number
  overscan?: number
}): VirtualWindow {
  if (totalCount <= 0 || rowHeight <= 0) {
    return { start: 0, end: 0, topSpacerPx: 0, bottomSpacerPx: 0 }
  }
  const safeScroll = Math.max(0, scrollTop)
  const safeViewport = Math.max(rowHeight, viewportHeight)
  const firstVisible = Math.floor(safeScroll / rowHeight)
  const visibleCount = Math.ceil(safeViewport / rowHeight)
  const start = Math.max(0, firstVisible - overscan)
  const end = Math.min(totalCount, firstVisible + visibleCount + overscan)
  return {
    start,
    end,
    topSpacerPx: start * rowHeight,
    bottomSpacerPx: Math.max(0, totalCount - end) * rowHeight,
  }
}
