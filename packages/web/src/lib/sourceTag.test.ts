import { expect, test } from 'vitest'
import type { SourceStatus } from '../hooks/useCapabilities'
import { SOURCE_UNREACHABLE_HINT, sourceTag, sourceTagProps } from './sourceTag'

const two: SourceStatus[] = [
  { key: 'main', backend: 'netbox', version: '4.2', napalmAvailable: true, reachable: true },
  { key: 'lab', backend: 'infrahub', version: null, napalmAvailable: false, reachable: false },
]

test('test_sourceTag_singleSource_returnsNull', () => {
  expect(sourceTag({ source: 'main' }, [two[0]!])).toBeNull()
  expect(sourceTag({ source: 'main' }, undefined)).toBeNull()
  expect(sourceTag({}, two)).toBeNull()
})

test('test_sourceTag_twoSources_labelsWithTheKey', () => {
  expect(sourceTag({ source: 'main' }, two)).toEqual({ label: 'main', unreachable: false })
})

test('test_sourceTag_unreachableSource_isFlagged', () => {
  expect(sourceTag({ source: 'lab' }, two)).toEqual({ label: 'lab', unreachable: true })
})

test('test_sourceTag_sourceMissingFromTheStatusList_isShownAsReachable', () => {
  expect(sourceTag({ source: 'other' }, two)).toEqual({ label: 'other', unreachable: false })
})

test('test_SOURCE_UNREACHABLE_HINT_saysTheDataIsTheLastKnown', () => {
  expect(SOURCE_UNREACHABLE_HINT).toBe('source unreachable, showing last known data')
})

test('test_sourceTagProps_reachable_isMutedWithoutAHint', () => {
  expect(sourceTagProps({ unreachable: false })).toEqual({ style: { marginLeft: 6, fontSize: 10, color: '#94a3b8' } })
})

test('test_sourceTagProps_unreachable_isAmberWithTheHint', () => {
  expect(sourceTagProps({ unreachable: true })).toEqual({
    style: { marginLeft: 6, fontSize: 10, color: '#b45309' },
    title: SOURCE_UNREACHABLE_HINT,
  })
})
