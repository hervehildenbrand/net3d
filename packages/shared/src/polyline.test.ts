import { describe, expect, test } from 'vitest'
import { decodePolyline5, encodePolyline5 } from './polyline'

describe('polyline5', () => {
  test('test_polyline5_roundTrip5DecimalCoords_isExactZeroError', () => {
    const samples: [number, number][][] = [
      [],
      [[0, 0]],
      [[48.85341, 2.3488]],
      [
        [48.85341, 2.3488],
        [48.85123, 2.36871],
        [48.84217, 2.39004],
        [52.3676, 4.9041],
        [-33.86882, 151.20929],
        [37.77493, -122.41942],
        [-0.00001, -0.00001],
        [0, 0],
      ],
    ]

    for (const coords of samples) {
      const encoded = encodePolyline5(coords)
      expect(typeof encoded).toBe('string')
      const decoded = decodePolyline5(encoded)
      expect(decoded).toEqual(coords)
    }

    // Standard Google Encoded Polyline Algorithm example
    expect(
      encodePolyline5([
        [38.5, -120.2],
        [40.7, -120.95],
        [43.252, -126.453],
      ]),
    ).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@')
    expect(decodePolyline5('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([
      [38.5, -120.2],
      [40.7, -120.95],
      [43.252, -126.453],
    ])
  })
})
