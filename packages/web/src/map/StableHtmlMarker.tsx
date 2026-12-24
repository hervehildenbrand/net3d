import { useEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import { Marker } from 'react-leaflet'
import { divIcon, type DivIcon, type LeafletEventHandlerFnMap, type Marker as LeafletMarker } from 'leaflet'

export interface StableHtmlMarkerProps {
  position: [number, number]
  pane?: string
  html: string
  className?: string
  iconSize?: [number, number]
  iconAnchor?: [number, number]
  interactive?: boolean
  opacity?: number
  zIndexOffset?: number
  eventHandlers?: LeafletEventHandlerFnMap
  children?: ReactNode
}

interface PatchableElement {
  innerHTML: string
  firstElementChild?: {
    tagName?: string
    className?: string
    style?: { cssText: string }
    innerHTML: string
  } | null
}

/**
 * Patch a Leaflet DivIcon marker's DOM element in place without calling `marker.setIcon()`.
 * When the outer wrapper element keeps the same tag and CSS class (e.g. a pulsing alert pill
 * whose bandwidth text updated), patches its style/innerHTML in place so running CSS animations
 * never restart.
 */
export function patchMarkerHtmlInPlace(
  marker: { getElement?: () => PatchableElement | undefined } | null,
  prevHtml: string,
  nextHtml: string,
): boolean {
  if (prevHtml === nextHtml) return false
  const el = marker?.getElement?.()
  if (!el) return false

  if (typeof document !== 'undefined' && el.firstElementChild) {
    const tmp = document.createElement('div')
    tmp.innerHTML = nextHtml
    const nextChild = tmp.firstElementChild
    if (
      nextChild &&
      tmp.childElementCount === 1 &&
      el.firstElementChild.tagName === nextChild.tagName &&
      el.firstElementChild.className === nextChild.className
    ) {
      const nextCss = nextChild.getAttribute('style') ?? ''
      if (el.firstElementChild.style && el.firstElementChild.style.cssText !== nextCss) {
        el.firstElementChild.style.cssText = nextCss
      }
      if (el.firstElementChild.innerHTML !== nextChild.innerHTML) {
        el.firstElementChild.innerHTML = nextChild.innerHTML
      }
      return true
    }
  }

  el.innerHTML = nextHtml
  return true
}

/**
 * Thin react-leaflet `<Marker>` wrapper that allocates ONE `divIcon` once on initial mount
 * and patches `innerHTML` in place when `html` changes, avoiding Leaflet `setIcon()` DOM teardowns
 * and preserving CSS pulse phase and click reliability.
 */
export function StableHtmlMarker({
  position,
  pane,
  html,
  className = '',
  iconSize = [0, 0],
  iconAnchor,
  interactive,
  opacity,
  zIndexOffset,
  eventHandlers,
  children,
}: StableHtmlMarkerProps) {
  const iconRef = useRef<DivIcon | null>(null)
  if (iconRef.current === null) {
    iconRef.current = divIcon({
      className,
      iconSize,
      ...(iconAnchor ? { iconAnchor } : {}),
      html,
    })
  }
  const markerRef = useRef<LeafletMarker | null>(null)
  const lastHtmlRef = useRef(html)

  useEffect(() => {
    patchMarkerHtmlInPlace(markerRef.current as unknown as { getElement?: () => PatchableElement | undefined } | null, lastHtmlRef.current, html)
    lastHtmlRef.current = html
  }, [html])

  return (
    <Marker
      ref={markerRef}
      position={position}
      icon={iconRef.current}
      {...(pane !== undefined ? { pane } : {})}
      {...(interactive !== undefined ? { interactive } : {})}
      {...(opacity !== undefined ? { opacity } : {})}
      {...(zIndexOffset !== undefined ? { zIndexOffset } : {})}
      {...(eventHandlers !== undefined ? { eventHandlers } : {})}
    >
      {children}
    </Marker>
  )
}
