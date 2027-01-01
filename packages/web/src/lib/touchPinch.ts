import { panBy, zoomAt, type Box, type Size } from './viewBox'

export interface TouchPoint {
  x: number
  y: number
}

const MIN_PINCH_DIST = 1e-3
const BUTTON_ZOOM_FACTOR = 1.35

/**
 * Apply one incremental two-finger pinch + pan step to a diagram viewBox.
 * Coincident fingers (dist < 1e-3) leave the view unchanged so scale never becomes NaN/Infinity.
 */
export function computePinchStep(
  prevA: TouchPoint,
  prevB: TouchPoint,
  nextA: TouchPoint,
  nextB: TouchPoint,
  view: Box,
  viewport: Size,
  minScale: number,
  maxScale: number,
): Box {
  const prevDist = Math.hypot(prevB.x - prevA.x, prevB.y - prevA.y)
  const nextDist = Math.hypot(nextB.x - nextA.x, nextB.y - nextA.y)
  if (prevDist < MIN_PINCH_DIST || nextDist < MIN_PINCH_DIST) return view

  const prevMidX = (prevA.x + prevB.x) / 2
  const prevMidY = (prevA.y + prevB.y) / 2
  const nextMidX = (nextA.x + nextB.x) / 2
  const nextMidY = (nextA.y + nextB.y) / 2

  const panned = panBy(view, viewport, nextMidX - prevMidX, nextMidY - prevMidY)
  return zoomAt(panned, viewport, nextDist / prevDist, nextMidX, nextMidY, minScale, maxScale)
}

/** Step zoom around the viewport center for on-screen mobile +/- diagram controls. */
export function stepZoomButton(
  view: Box,
  viewport: Size,
  direction: 'in' | 'out',
  minScale: number,
  maxScale: number,
): Box {
  const factor = direction === 'in' ? BUTTON_ZOOM_FACTOR : 1 / BUTTON_ZOOM_FACTOR
  return zoomAt(view, viewport, factor, viewport.w / 2, viewport.h / 2, minScale, maxScale)
}

/** Re-anchor a single-finger pan immediately when one of two pinch fingers lifts, avoiding a jump. */
export function reanchorPanAfterPinch(
  remainingPointers: ReadonlyMap<number, TouchPoint>,
  currentView: Box,
): { startX: number; startY: number; startView: Box; moved: boolean } | null {
  if (remainingPointers.size !== 1) return null
  const pt = remainingPointers.values().next().value
  if (!pt) return null
  return { startX: pt.x, startY: pt.y, startView: currentView, moved: true }
}
