export interface TopBarSearchLayout {
  left: number
  width: number
}

/** Room (px) the NetBox/Infrahub switch takes left of the Status button, gap included. */
export const SOURCE_SWITCH_WIDTH = { full: 200, compact: 84 } as const

/**
 * Right-edge clearance (px) for the top-bar DeviceSearch input so it never slips behind
 * top-anchored right panels (site link/BGP drawers, DevicePanel, LogicalRulesPanel, etc.).
 */
export function resolveSearchRightClearance(opts: {
  level: 'map' | 'site' | 'rack'
  logical: boolean
  floorEditing: boolean
  logicalEditing: boolean
  hasSelectedDevice: boolean
  hasSiteDetailDrawer: boolean
  /** Width of the source switch when it is shown; it sits on the map only. */
  sourceSwitchWidth?: number
}): number {
  if (opts.level === 'map') return 226 + (opts.sourceSwitchWidth ?? 0)
  if (opts.hasSelectedDevice) return 380
  if (opts.level === 'rack') return 332
  if (opts.logical) return opts.logicalEditing ? 322 : 240
  if (!opts.floorEditing && opts.hasSiteDetailDrawer) return 450
  return 352
}

/**
 * Compute horizontal placement and width for the top-bar DeviceSearch input so it stays
 * centered on wide viewports and shifts/shrinks smoothly between the left HUD/UserMenu and
 * right-hand drawers/Status button on narrower screens (1024–1440px).
 */
export function computeDeviceSearchLayout(opts: {
  viewportWidth: number
  leftClearance: number
  rightClearance: number
  idealWidth?: number
  minWidth?: number
  gap?: number
}): TopBarSearchLayout {
  const idealWidth = opts.idealWidth ?? 320
  const minWidth = opts.minWidth ?? 140
  const gap = opts.gap ?? 12
  const rawSpan = opts.viewportWidth - opts.leftClearance - opts.rightClearance
  const effectiveGap = rawSpan >= minWidth + 2 * gap ? gap : Math.max(0, Math.floor((rawSpan - minWidth) / 2))
  const availLeft = opts.leftClearance + effectiveGap
  const availRight = opts.viewportWidth - opts.rightClearance - effectiveGap
  const availWidth = Math.max(0, availRight - availLeft)
  const width = Math.round(
    availWidth >= minWidth
      ? Math.min(idealWidth, availWidth)
      : Math.min(minWidth, Math.max(64, availWidth)),
  )
  const centeredLeft = (opts.viewportWidth - width) / 2
  const left = Math.round(Math.max(availLeft, Math.min(centeredLeft, availRight - width)))
  return { left, width }
}
