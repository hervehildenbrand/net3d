import { beforeEach, describe, expect, test } from 'vitest'
import { useEditStore } from '../store/useEditStore'
import { clearDraft, hasDraft, saveDraft, takeDraft } from './draftStorage'

function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    get length() {
      return data.size
    },
  }
}
const BASE = '2026-12-17T10:00:00.000Z'
const editAms = () => {
  useEditStore.getState().enterEditMode('AMS1', [], [], { width: 20, depth: 20 }, BASE)
  useEditStore.getState().setFloor({ width: 77, depth: 20 })
}

let storage: Storage
beforeEach(() => {
  storage = memoryStorage()
  useEditStore.getState().exitEditMode()
})

describe('draftStorage', () => {
  test('test_takeDraft_sameUserAndSite_returnsItOnce', () => {
    editAms()
    saveDraft('alice', storage)
    expect(hasDraft('alice', 'AMS1', storage)).toBe(true)
    expect(takeDraft('alice', 'AMS1', storage)).toMatchObject({
      siteName: 'AMS1', baseUpdatedAt: BASE, layout: { racks: [], rooms: [], floor: { width: 77, depth: 20 } },
    })
    expect(takeDraft('alice', 'AMS1', storage)).toBeNull()
  })

  test('test_takeDraft_otherUserOrSite_returnsNullAndKeepsItForTheOwner', () => {
    editAms()
    saveDraft('alice', storage)
    expect(hasDraft('bob', 'AMS1', storage)).toBe(false)
    expect(takeDraft('bob', 'AMS1', storage)).toBeNull()
    expect(takeDraft('alice', 'FRA1', storage)).toBeNull()
    expect(takeDraft('alice', 'AMS1', storage)).not.toBeNull()
  })

  test('test_saveDraft_nothingUnsaved_keepsTheEarlierDraft', () => {
    editAms()
    saveDraft('alice', storage)
    useEditStore.getState().exitEditMode()
    saveDraft('alice', storage)
    expect(hasDraft('alice', 'AMS1', storage)).toBe(true)
    clearDraft(storage)
    expect(hasDraft('alice', 'AMS1', storage)).toBe(false)
  })

  test('test_takeDraft_damagedContent_returnsNull', () => {
    for (const raw of ['{', 'null', '{"user":"alice","siteName":"AMS1"}', JSON.stringify({
      user: 'alice', siteName: 'AMS1', baseUpdatedAt: null, layout: { racks: [{ rackId: 1 }], rooms: [], floor: null },
    })]) {
      storage.setItem('net3d:draft', raw)
      expect(takeDraft('alice', 'AMS1', storage)).toBeNull()
    }
  })

  test('test_draftStorage_storageUnavailable_neverThrows', () => {
    const denied = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('full') }, removeItem: () => { throw new Error('denied') } } as unknown as Storage
    editAms()
    expect(() => saveDraft('alice', denied)).not.toThrow()
    expect(takeDraft('alice', 'AMS1', denied)).toBeNull()
    expect(() => clearDraft(denied)).not.toThrow()
  })
})
