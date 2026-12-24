/** Snap a value to the nearest grid line; a pitch <= 0 disables snapping. */
export function snapToGrid(value: number, gridPitch: number): number {
  if (gridPitch <= 0) return value
  return Math.round(value / gridPitch) * gridPitch
}

/**
 * Effective footprint after a yaw rotation. 0/180 keep width x depth;
 * 90/270 swap them. Angle is normalized to [0, 360).
 */
export function rotatedFootprint(
  width: number,
  depth: number,
  rotationDeg: number,
): { width: number; depth: number } {
  const norm = ((rotationDeg % 360) + 360) % 360
  return norm === 90 || norm === 270 ? { width: depth, depth: width } : { width, depth }
}
