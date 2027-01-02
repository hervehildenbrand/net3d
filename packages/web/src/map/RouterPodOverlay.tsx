import { Fragment, useMemo } from 'react'
import { CircleMarker, Pane, Tooltip } from './leafletReact'
import { StableHtmlMarker } from './StableHtmlMarker'
import { theme } from '../theme'
import { outwardLabel } from './arcLabels'
import { escapeHtml } from './bgpStubs'
import { LOGICAL_ROUTER_LABEL_MIN_ZOOM, type RouterPodNode, type SitePod } from './logicalCurves'
import { markerColorsForRole } from './markerColors'

export interface RouterPodOverlayProps {
  pods: readonly SitePod[]
  zoom: number
  hoveredRouterId: string | null
  pinnedRouterId: string | null
  onHoverRouter: (id: string | null) => void
  onTogglePinRouter: (id: string) => void
  onSelectSite: (siteName: string) => void
  onPrefetchSite?: (siteName: string) => void
}

const SITE_TAG_STYLE =
  'position:absolute;left:0;top:0;width:max-content;padding:1px 6px;border-radius:4px;' +
  'background:rgba(255,255,255,0.95);border:1px solid rgba(15,23,42,0.22);' +
  'font-family:ui-monospace,monospace;font-size:10px;font-weight:700;color:#0f172a;' +
  'white-space:nowrap;line-height:1.25;box-shadow:0 1px 3px rgba(15,23,42,0.12)'

const ROUTER_LABEL_STYLE =
  'position:absolute;width:max-content;' +
  'font-family:ui-monospace,monospace;font-size:9.5px;font-weight:600;color:#0f172a;' +
  'white-space:nowrap;line-height:1.15;pointer-events:none;' +
  'text-shadow:0 0 3px #ffffff,0 0 3px #ffffff,0 0 2px #ffffff'

/** Site under the pointer on a shared pod tag; anything else falls back to the pod's primary site. */
function tagSite(pod: SitePod, e?: { originalEvent?: Event }): string {
  const name = (e?.originalEvent?.target as Element | null | undefined)?.closest?.('[data-site]')?.getAttribute('data-site')
  return name && pod.sites.includes(name) ? name : pod.primarySite
}

/** Mega metro pods (> 8 routers) wait until z9 for short labels so z8 stays uncluttered. */
const DENSE_POD_ROUTER_LIMIT = 8

function makeRouterHtml(router: RouterPodNode, showLabel: boolean, pinned: boolean): string {
  const fill = router.isCore ? '#0f172a' : '#0e7490'
  const ring = pinned
    ? 'box-shadow:0 0 0 2.5px #0891b2,0 1px 4px rgba(15,23,42,0.35);'
    : 'box-shadow:0 1px 3px rgba(15,23,42,0.28);'
  let labelHtml = ''
  if (showLabel) {
    const o = outwardLabel(
      { x: Math.cos(router.angleRad), y: Math.sin(router.angleRad) },
      { x: 0, y: 0 },
      10,
    )
    const lx = (8.5 + o.dx).toFixed(1)
    const ly = (8.5 + o.dy).toFixed(1)
    labelHtml = `<div style="${ROUTER_LABEL_STYLE};left:${lx}px;top:${ly}px;transform:translate(${o.tx},${o.ty})">${escapeHtml(router.shortName)}</div>`
  }
  // Square stays centered at (0,0) regardless of whether the label is visible so curves
  // terminate dead-center on the square at every zoom level.
  return (
    `<div class="router-pod-btn" style="position:relative;width:17px;height:17px;transform:translate(-50%,-50%);display:flex;align-items:center;justify-content:center;cursor:pointer;">` +
    `<div class="router-pod-sq" style="width:9px;height:9px;border-radius:2px;background:${fill};border:1.5px solid #ffffff;${ring}"></div>` +
    labelHtml +
    `</div>`
  )
}

/**
 * Memoized router square marker. Keeping `divIcon` stable across renders avoids Leaflet
 * recreating the marker DOM element on updates or mouseover, which would otherwise swallow clicks.
 */
function RouterSquareMarker({
  router,
  showLabel,
  pinned,
  onHoverRouter,
  onTogglePinRouter,
}: {
  router: RouterPodNode
  showLabel: boolean
  pinned: boolean
  onHoverRouter: (id: string | null) => void
  onTogglePinRouter: (id: string) => void
}) {
  const html = useMemo(
    () => makeRouterHtml(router, showLabel, pinned),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on visual icon fields only
    [router.shortName, router.isCore, router.angleRad, showLabel, pinned],
  )

  return (
    <StableHtmlMarker
      position={router.at}
      pane="routerPods"
      html={html}
      iconSize={[0, 0]}
      iconAnchor={[0, 0]}
      eventHandlers={{
        mouseover: () => onHoverRouter(router.id),
        mouseout: () => onHoverRouter(null),
        click: (e) => {
          e.originalEvent?.stopPropagation()
          onTogglePinRouter(router.id)
        },
      }}
    >
      <Tooltip direction="top" offset={[0, -8]} pane="tooltipPane">
        <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11, lineHeight: 1.45 }}>
          <div style={{ fontWeight: 700, color: theme.text.primary }}>{router.id}</div>
          <div style={{ color: theme.text.secondary }}>
            {router.siteName} · {router.roleName}
            {router.sid !== null && ` · SID ${router.sid}`}
          </div>
          <div style={{ color: theme.text.muted }}>
            {router.adjacencyCount} inter-site {router.adjacencyCount === 1 ? 'link' : 'links'}
            {router.downCount > 0 && (
              <span style={{ color: '#dc2626', fontWeight: 700 }}> · {router.downCount} down</span>
            )}
          </div>
          <div style={{ color: theme.text.muted, fontSize: 10 }}>
            {`click to isolate links · click ${router.siteName} tag to open`}
          </div>
        </div>
      </Tooltip>
    </StableHtmlMarker>
  )
}

/**
 * Regional-zoom (`z >= 7`) router satellite pods for Logical world-map mode:
 * dashed site halos (click to open site diagram) + bearing-ordered router squares (hover/click to spotlight links).
 */
export function RouterPodOverlay({
  pods,
  zoom,
  hoveredRouterId: _hoveredRouterId,
  pinnedRouterId,
  onHoverRouter,
  onTogglePinRouter,
  onSelectSite,
  onPrefetchSite,
}: RouterPodOverlayProps) {
  if (pods.length === 0) {
    // Keep Leaflet vector panes mounted unconditionally so zooming across LOGICAL_POD_MIN_ZOOM never leaks L.SVG renderers.
    return (
      <>
        <Pane name="routerPodHalos" pane="mapPane" style={{ zIndex: 398 }} />
        <Pane name="routerPods" pane="mapPane" style={{ zIndex: 403 }} />
      </>
    )
  }
  const showLabels = zoom >= LOGICAL_ROUTER_LABEL_MIN_ZOOM

  return (
    <>
      {/* Halos sit below circuits (399) so metro cross-connects stay vivid & clickable; router squares sit above (403). */}
      <Pane name="routerPodHalos" pane="mapPane" style={{ zIndex: 398 }}>
        {pods.map((pod) => {
          const mc = markerColorsForRole(pod.role)
          return (
            <CircleMarker
              key={`pod-halo:${pod.key}`}
              center={pod.center}
              radius={pod.radiusPx}
              pane="routerPodHalos"
              bubblingMouseEvents={false}
              pathOptions={{
                color: mc.color,
                weight: 1.5,
                dashArray: '3 2.5',
                fillColor: '#ffffff',
                fillOpacity: 0.78,
              }}
              eventHandlers={{
                mouseover: () => onPrefetchSite?.(pod.primarySite),
                click: () => onSelectSite(pod.primarySite),
              }}
            >
              <Tooltip direction="top" offset={[0, -pod.radiusPx]} pane="tooltipPane">
                <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11, lineHeight: 1.45 }}>
                  <div style={{ fontWeight: 700, color: theme.text.primary }}>{pod.label}</div>
                  <div style={{ color: theme.text.secondary }}>{pod.routers.length} routers</div>
                  <div style={{ color: theme.text.muted, fontSize: 10 }}>
                    {pod.sites.length > 1 ? 'click a name to open that site' : `click ring to open ${pod.primarySite}`}
                  </div>
                </div>
              </Tooltip>
            </CircleMarker>
          )
        })}
      </Pane>
      <Pane name="routerPods" pane="mapPane" style={{ zIndex: 403 }}>
        {pods.map((pod) => {
          const showPodLabels =
            showLabels && (pod.routers.length <= DENSE_POD_ROUTER_LIMIT || zoom >= LOGICAL_ROUTER_LABEL_MIN_ZOOM + 1)
          const tagOffsetPx = pod.radiusPx + (showPodLabels ? 18 : 5)
          const tagNames = pod.sites
            .map((name) => `<span class="router-pod-site" data-site="${escapeHtml(name)}">${escapeHtml(name)}</span>`)
            .join(' / ')
          return (
            <Fragment key={`pod-nodes:${pod.key}`}>
              <StableHtmlMarker
                position={pod.center}
                pane="routerPods"
                iconSize={[0, 0]}
                iconAnchor={[0, 0]}
                html={`<div class="router-pod-tag" style="${SITE_TAG_STYLE};cursor:pointer;transform:translate(-50%,calc(-100% - ${tagOffsetPx}px))">${tagNames}</div>`}
                eventHandlers={{
                  mouseover: (e) => onPrefetchSite?.(tagSite(pod, e)),
                  click: (e) => {
                    e.originalEvent?.stopPropagation()
                    const site = tagSite(pod, e)
                    onSelectSite(site)
                  },
                }}
              />
              {pod.routers.map((router) => (
                <RouterSquareMarker
                  key={router.id}
                  router={router}
                  showLabel={showPodLabels}
                  pinned={pinnedRouterId === router.id}
                  onHoverRouter={onHoverRouter}
                  onTogglePinRouter={onTogglePinRouter}
                />
              ))}
            </Fragment>
          )
        })}
      </Pane>
    </>
  )
}
