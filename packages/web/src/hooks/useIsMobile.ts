import { useEffect, useState } from 'react'
import { MOBILE_BREAKPOINT, isMobileViewport } from '../lib/mobileLayout'

export const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`

export type ViewportWindow = {
  innerWidth: number
  matchMedia?: (query: string) => {
    matches: boolean
    addEventListener?: (type: 'change', listener: (ev: { matches: boolean }) => void) => void
    removeEventListener?: (type: 'change', listener: (ev: { matches: boolean }) => void) => void
  }
}

export function readIsMobile(win?: ViewportWindow): boolean {
  if (!win) return false
  if (typeof win.matchMedia === 'function') {
    return win.matchMedia(MOBILE_MEDIA_QUERY).matches
  }
  return isMobileViewport(win.innerWidth)
}

export function subscribeIsMobile(
  onChange: (mobile: boolean) => void,
  win?: ViewportWindow,
): () => void {
  if (!win || typeof win.matchMedia !== 'function') return () => {}
  const mql = win.matchMedia(MOBILE_MEDIA_QUERY)
  onChange(mql.matches)
  const handler = (ev: { matches: boolean }) => onChange(ev.matches)
  mql.addEventListener?.('change', handler)
  return () => mql.removeEventListener?.('change', handler)
}

export function useIsMobile(): boolean {
  const win = typeof window !== 'undefined' ? window : undefined
  const [mobile, setMobile] = useState(() => readIsMobile(win))
  useEffect(() => subscribeIsMobile(setMobile, win), [win])
  return mobile
}
