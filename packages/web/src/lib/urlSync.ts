import type { ViewLevel, ViewMode } from '../store/useAppStore'

export interface NavRoute {
  level: ViewLevel
  viewMode: ViewMode
  selectedSiteName: string | null
  selectedRackId: string | null
  selectedDeviceId: string | null
}

const DEFAULT_MAP_ROUTE: NavRoute = {
  level: 'map',
  viewMode: 'physical',
  selectedSiteName: null,
  selectedRackId: null,
  selectedDeviceId: null,
}

function safeDecode(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment)
    return decoded.length > 0 ? decoded : null
  } catch {
    return null
  }
}

export function parseNavRoute(pathname: string, search: string): NavRoute {
  const params = new URLSearchParams(search)
  const viewMode: ViewMode = params.get('mode') === 'logical' ? 'logical' : 'physical'
  const rawDevice = params.get('device')
  const selectedDeviceId = rawDevice && rawDevice.length > 0 ? rawDevice : null
  const parts = pathname.split('/').filter(Boolean)

  if (parts.length === 0) {
    return {
      level: 'map',
      viewMode,
      selectedSiteName: null,
      selectedRackId: null,
      selectedDeviceId: null,
    }
  }

  if (parts.length === 2 && parts[0] === 'site') {
    const siteName = safeDecode(parts[1]!)
    if (!siteName) return { ...DEFAULT_MAP_ROUTE }
    return {
      level: 'site',
      viewMode,
      selectedSiteName: siteName,
      selectedRackId: null,
      selectedDeviceId: viewMode === 'logical' ? selectedDeviceId : null,
    }
  }

  if (parts.length === 4 && parts[0] === 'site' && parts[2] === 'rack') {
    const siteName = safeDecode(parts[1]!)
    const rackId = safeDecode(parts[3]!)
    if (!siteName || !rackId) return { ...DEFAULT_MAP_ROUTE }
    return {
      level: 'rack',
      viewMode: 'physical',
      selectedSiteName: siteName,
      selectedRackId: rackId,
      selectedDeviceId,
    }
  }

  return { ...DEFAULT_MAP_ROUTE }
}

export function serializeNavRoute(route: NavRoute): string {
  const params = new URLSearchParams()

  if (route.level === 'rack' && route.selectedSiteName && route.selectedRackId) {
    if (route.selectedDeviceId) params.set('device', route.selectedDeviceId)
    const qs = params.toString()
    const path = `/site/${encodeURIComponent(route.selectedSiteName)}/rack/${encodeURIComponent(route.selectedRackId)}`
    return qs ? `${path}?${qs}` : path
  }

  if (route.level === 'site' && route.selectedSiteName) {
    if (route.viewMode === 'logical') {
      params.set('mode', 'logical')
      if (route.selectedDeviceId) params.set('device', route.selectedDeviceId)
    }
    const qs = params.toString()
    const path = `/site/${encodeURIComponent(route.selectedSiteName)}`
    return qs ? `${path}?${qs}` : path
  }

  if (route.viewMode === 'logical') params.set('mode', 'logical')
  const qs = params.toString()
  return qs ? `/?${qs}` : '/'
}

export function currentNavUrl(loc: Pick<Location, 'pathname' | 'search'>): string {
  return `${loc.pathname || '/'}${loc.search || ''}`
}

export function resolveHistorySyncAction(opts: {
  currentUrl: string
  nextUrl: string
  pendingDeviceFocus: boolean
  isPopstate: boolean
}): 'none' | 'push' {
  if (opts.pendingDeviceFocus || opts.isPopstate) return 'none'
  if (opts.currentUrl === opts.nextUrl) return 'none'
  return 'push'
}
