import type { Insets } from './viewBox'

export const MOBILE_BREAKPOINT = 768
export const COMPACT_BREAKPOINT = 1280
export const MOBILE_TOP_BAR_HEIGHT = 48
export const MOBILE_CONTROL_STRIP_HEIGHT = 44
export const MOBILE_HEADER_CLEARANCE = 96

export type MobileDockKind = 'none' | 'alarms' | 'bgp-external' | 'site-overview' | 'rack-overview'

export type MobileOverlayKind =
  | 'none'
  | 'sites'
  | 'search'
  | 'alarms'
  | 'bgp-external'
  | 'layers'
  | 'legend'
  | 'site-overview'
  | 'rack-overview'
  | 'detail'
  | 'help'

export interface MobileOverlayInput {
  sitesOpen: boolean
  searchOpen: boolean
  detailOpen: boolean
  helpOpen: boolean
  legendOpen: boolean
  layersOpen: boolean
  dockOpen: MobileDockKind
}

export function isMobileViewport(width: number): boolean {
  return width < MOBILE_BREAKPOINT
}

export function isCompactViewport(width: number): boolean {
  return width < COMPACT_BREAKPOINT
}

export function initialPanelOpenOnViewport(desktopDefault: boolean, isMobile: boolean): boolean {
  return isMobile ? false : desktopDefault
}

export function resolveMobileOverlay(state: MobileOverlayInput): MobileOverlayKind {
  if (state.sitesOpen) return 'sites'
  if (state.searchOpen) return 'search'
  if (state.helpOpen) return 'help'
  if (state.legendOpen) return 'legend'
  if (state.layersOpen) return 'layers'
  if (state.detailOpen) return 'detail'
  return state.dockOpen
}

export function mobileDiagramInsets(hasControlStrip: boolean): Insets {
  return {
    top: hasControlStrip ? MOBILE_HEADER_CLEARANCE : MOBILE_TOP_BAR_HEIGHT + 4,
    right: 8,
    bottom: 16,
    left: 8,
  }
}

export function shouldAutoExitEditOnMobile(editActive: boolean, dirty: boolean, isMobile: boolean): boolean {
  return isMobile && editActive && !dirty
}

/** Transparent hit-target dimensions for site circles and link click strips (enlarged on touch). */
export function mapHitSizes(isMobile: boolean): { markerHitRadius: number; lineHitWeight: number } {
  return isMobile ? { markerHitRadius: 22, lineHitWeight: 26 } : { markerHitRadius: 16, lineHitWeight: 14 }
}

export function shouldPauseLinkReliability(opts: {
  inScene: boolean
  downDashboardOpen: boolean
  statusOpen: boolean
  statusTab: string
}): boolean {
  return (
    (opts.inScene && !(opts.statusOpen && opts.statusTab === 'reliability')) ||
    opts.downDashboardOpen ||
    (opts.statusOpen && opts.statusTab !== 'reliability')
  )
}

export function canLocateReliabilityLink(level: 'map' | 'site' | 'rack'): boolean {
  return level === 'map'
}

export function isMobileBgpExternalAvailable(
  telemetryAvailable: boolean,
  bgpVisible: boolean,
  stubCount: number,
): boolean {
  return telemetryAvailable && bgpVisible && stubCount > 0
}
