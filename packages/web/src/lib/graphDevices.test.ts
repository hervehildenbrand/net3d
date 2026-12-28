import { expect, test } from 'vitest'
import type { GraphDevice } from '@net3d/shared'
import { mergeGraphDevices } from './graphDevices'

const g = (id: string, name: string, siteName: string): GraphDevice => ({ id, name, siteName, roleName: 'leaf', roleColor: '' })

test('test_mergeGraphDevices_sameNameElsewhere_keepsTheSitesOwnDevice', () => {
  expect(mergeGraphDevices([g('lab:1', 'sw1', 'LAB1')], [g('1', 'sw1', 'DC1'), g('2', 'sw2', 'DC1')]))
    .toEqual([g('lab:1', 'sw1', 'LAB1'), g('2', 'sw2', 'DC1')])
})

test('test_mergeGraphDevices_sameIdInIndex_isNotRepeated', () => {
  expect(mergeGraphDevices([g('1', 'sw1', 'DC1')], [g('1', 'sw1', 'DC1')])).toHaveLength(1)
})

test('test_mergeGraphDevices_noSiteOpen_firstIndexEntryPerNameWins', () => {
  expect(mergeGraphDevices([], [g('1', 'sw1', 'DC1'), g('lab:1', 'sw1', 'LAB1')])).toEqual([g('1', 'sw1', 'DC1')])
})

test('test_mergeGraphDevices_sameIdUnderAnotherName_isNotRepeated', () => {
  expect(mergeGraphDevices([g('1', 'sw1', 'DC1')], [g('1', 'sw1-renamed', 'DC1')])).toEqual([g('1', 'sw1', 'DC1')])
})

test('test_mergeGraphDevices_inputs_areNotChanged', () => {
  const site = [g('1', 'sw1', 'DC1')]
  const index = [g('2', 'sw2', 'DC1')]
  expect(mergeGraphDevices(site, index)).toEqual([...site, ...index])
  expect([site, index]).toEqual([[g('1', 'sw1', 'DC1')], [g('2', 'sw2', 'DC1')]])
})

test('test_mergeGraphDevices_indexEntryThatDoesNotOwnItsName_isLeftOut', () => {
  // the server gave the name to LAB1's device (its address is the collector's): its links must not land on DC1's
  expect(mergeGraphDevices([], [{ ...g('1', 'sw1', 'DC1'), shadowed: true }, g('lab:1', 'sw1', 'LAB1')])).toEqual([
    g('lab:1', 'sw1', 'LAB1'),
  ])
  // the open site's own device is kept even when it does not own the name
  expect(mergeGraphDevices([g('lab:1', 'sw1', 'LAB1')], [g('1', 'sw1', 'DC1')])).toEqual([g('lab:1', 'sw1', 'LAB1')])
})
