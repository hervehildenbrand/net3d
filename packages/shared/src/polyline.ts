/**
 * Standard Google Encoded Polyline Algorithm (precision 1e-5, lossless for 5-decimal lat/lng).
 * Zero dependencies; used by `/api/circuit-routes?encoding=polyline5`.
 */

function encodeSigned(value: number): string {
  let v = value < 0 ? ~(value << 1) : value << 1
  let out = ''
  while (v >= 0x20) {
    out += String.fromCharCode((0x20 | (v & 0x1f)) + 63)
    v >>>= 5
  }
  out += String.fromCharCode(v + 63)
  return out
}

/** Encode an array of `[lat, lng]` coordinates into a lossless 5-decimal polyline string. */
export function encodePolyline5(coords: readonly [number, number][]): string {
  let lastLat = 0
  let lastLng = 0
  let out = ''
  for (let i = 0; i < coords.length; i++) {
    const [lat, lng] = coords[i]!
    const iLat = Math.round(lat * 1e5)
    const iLng = Math.round(lng * 1e5)
    out += encodeSigned(iLat - lastLat)
    out += encodeSigned(iLng - lastLng)
    lastLat = iLat
    lastLng = iLng
  }
  return out
}

/** Decode a 5-decimal Google Encoded Polyline string back into `[lat, lng][]`. */
export function decodePolyline5(encoded: string): [number, number][] {
  const coords: [number, number][] = []
  let index = 0
  let lat = 0
  let lng = 0
  const len = encoded.length

  while (index < len) {
    let shift = 0
    let result = 0
    let byte: number
    do {
      byte = encoded.charCodeAt(index++) - 63
      result |= (byte & 0x1f) << shift
      shift += 5
    } while (byte >= 0x20 && index < len)
    lat += (result & 1) !== 0 ? ~(result >> 1) : result >> 1

    shift = 0
    result = 0
    do {
      byte = encoded.charCodeAt(index++) - 63
      result |= (byte & 0x1f) << shift
      shift += 5
    } while (byte >= 0x20 && index < len)
    lng += (result & 1) !== 0 ? ~(result >> 1) : result >> 1

    coords.push([lat / 1e5, lng / 1e5])
  }

  return coords
}
