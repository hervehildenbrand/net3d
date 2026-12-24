import { RELIABILITY_WINDOWS, type ReliabilityWindow } from '@net3d/shared'

/** World-map link display mode for the current session. */
export type LinkMode = 'traffic' | 'metric' | 'reliability' | 'plain'
export const LINK_MODES: readonly LinkMode[] = ['traffic', 'metric', 'reliability', 'plain']

export interface LinkModeFlags {
  liveHidden: boolean
  metricShown: boolean
  reliabilityShown: boolean
}

const WINDOW_KEY = 'net3d-reliability-window'

export function linkModeFlags(mode: LinkMode): LinkModeFlags {
  return {
    liveHidden: mode === 'plain',
    metricShown: mode === 'metric',
    reliabilityShown: mode === 'reliability',
  }
}

export function linkModeOf(f: LinkModeFlags): LinkMode {
  if (f.reliabilityShown) return 'reliability'
  if (f.metricShown) return 'metric'
  return f.liveHidden ? 'plain' : 'traffic'
}

export function loadReliabilityWindow(): ReliabilityWindow {
  try {
    const v = typeof localStorage === 'undefined' ? null : localStorage.getItem(WINDOW_KEY)
    return RELIABILITY_WINDOWS.find((w) => w === v) ?? '30d'
  } catch {
    return '30d'
  }
}

export function saveReliabilityWindow(w: ReliabilityWindow): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(WINDOW_KEY, w)
  } catch {
    /* ignore (private mode / disabled storage) */
  }
}
