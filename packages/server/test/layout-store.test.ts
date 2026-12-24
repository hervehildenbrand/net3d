import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  DEFAULT_ROWS,
  LOGICAL_RULES_VERSION,
  SITE_LAYOUT_VERSION,
  type LogicalRules,
  type SiteLayout,
} from '@net3d/shared'
import { createLayoutStore, createLogicalRulesStore, VersionConflictError } from '../src/layout-store'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'net3d-layouts-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const layout = (over: Partial<SiteLayout> = {}): SiteLayout => ({
  version: SITE_LAYOUT_VERSION,
  updatedAt: '2026-06-21T00:00:00.000Z',
  racks: [{ rackId: 'A1', x: 5, z: 7, rotationDeg: 90 }],
  rooms: [],
  floor: null,
  ...over,
})

describe('createLayoutStore', () => {
  test('get returns null when no layout exists', () => {
    const store = createLayoutStore(dir)
    expect(store.get('AMS1')).toBeNull()
  })

  test('put then get round-trips the layout', async () => {
    const store = createLayoutStore(dir)
    await store.put('AMS1', layout())
    expect(store.get('AMS1')).toEqual(layout())
  })

  test('put creates the directory if it is missing', async () => {
    const nested = join(dir, 'does', 'not', 'exist', 'yet')
    const store = createLayoutStore(nested)
    await store.put('AMS1', layout())
    expect(store.get('AMS1')).toEqual(layout())
  })

  test('put leaves no temp files behind', async () => {
    const store = createLayoutStore(dir)
    await store.put('AMS1', layout())
    expect(readdirSync(dir).every((f) => f.endsWith('.json'))).toBe(true)
  })

  test('get returns null for corrupt JSON', () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'AMS1.json'), '{ not json')
    expect(createLayoutStore(dir).get('AMS1')).toBeNull()
  })

  test('get returns null for an incompatible schema version', () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'AMS1.json'), JSON.stringify({ ...layout(), version: 999 }))
    expect(createLayoutStore(dir).get('AMS1')).toBeNull()
  })

  test('site names with unusual characters round-trip', async () => {
    const store = createLayoutStore(dir)
    await store.put('site/a b', layout())
    expect(store.get('site/a b')).toEqual(layout())
  })

  test('list returns the site names that have a saved layout', async () => {
    const store = createLayoutStore(dir)
    await store.put('AMS1', layout())
    await store.put('LON2', layout())
    expect(store.list().sort()).toEqual(['AMS1', 'LON2'])
  })

  test('delete removes the layout and reports whether it existed', async () => {
    const store = createLayoutStore(dir)
    await store.put('AMS1', layout())
    expect(await store.delete('AMS1')).toBe(true)
    expect(store.get('AMS1')).toBeNull()
    expect(existsSync(join(dir, 'AMS1.json'))).toBe(false)
    expect(await store.delete('AMS1')).toBe(false)
  })
})

// --- Logical rules store tests ---

const rules = (over: Partial<LogicalRules> = {}): LogicalRules => ({
  version: LOGICAL_RULES_VERSION,
  updatedAt: '2026-10-08T12:00:00.000Z',
  rows: [...DEFAULT_ROWS],
  roles: { switch_border_leaf: 'spine' },
  ...over,
})

const rulesFile = () => join(dir, 'logical', 'rules.json')

describe('createLogicalRulesStore', () => {
  test('test_createLogicalRulesStore_nothingSaved_getReturnsNull', () => {
    const store = createLogicalRulesStore(dir)
    expect(store.get()).toBeNull()
  })

  test('test_createLogicalRulesStore_put_writesLogicalRulesJson', async () => {
    const store = createLogicalRulesStore(dir)
    await store.put(rules())
    expect(existsSync(rulesFile())).toBe(true)
    expect(store.get()).toEqual(rules())
    expect(readdirSync(join(dir, 'logical'))).toEqual(['rules.json'])
  })

  test('test_createLogicalRulesStore_put_perSiteListIgnoresIt', async () => {
    const rulesStore = createLogicalRulesStore(dir)
    const siteStore = createLayoutStore(dir)
    expect(siteStore.list()).toEqual([])
    await rulesStore.put(rules())
    expect(siteStore.list()).toEqual([])
    await siteStore.put('AMS1', layout())
    expect(siteStore.list()).toEqual(['AMS1'])
  })

  test('test_createLogicalRulesStore_siteNamedLogical_noCollision', async () => {
    const rulesStore = createLogicalRulesStore(dir)
    const siteStore = createLayoutStore(dir)
    await siteStore.put('logical', layout())
    await rulesStore.put(rules())
    expect(siteStore.get('logical')).toEqual(layout())
    expect(rulesStore.get()).toEqual(rules())
  })

  test('test_createLogicalRulesStore_corruptJson_getReturnsNull', () => {
    mkdirSync(join(dir, 'logical'), { recursive: true })
    writeFileSync(rulesFile(), '{ not json')
    expect(createLogicalRulesStore(dir).get()).toBeNull()
  })

  test('test_createLogicalRulesStore_otherVersion_getReturnsNull', () => {
    mkdirSync(join(dir, 'logical'), { recursive: true })
    writeFileSync(rulesFile(), JSON.stringify({ ...rules(), version: 999 }))
    expect(createLogicalRulesStore(dir).get()).toBeNull()
  })

  test('test_createLogicalRulesStore_shallowValidDeepInvalid_getReturnsNull', () => {
    // Shallow-valid but deep-invalid: row.id is a number, not a string
    mkdirSync(join(dir, 'logical'), { recursive: true })
    writeFileSync(
      rulesFile(),
      JSON.stringify({
        version: LOGICAL_RULES_VERSION,
        updatedAt: '2026-10-08T12:00:00.000Z',
        rows: [{ id: 1, label: 'x' }],
        roles: {},
      }),
    )
    expect(createLogicalRulesStore(dir).get()).toBeNull()
  })

  test('test_createLogicalRulesStore_deleteFailsOnDisk_rejects', async () => {
    // Something that exists but cannot be removed is a failure, not "nothing saved"
    mkdirSync(join(rulesFile(), 'blocker'), { recursive: true })
    await expect(createLogicalRulesStore(dir).delete()).rejects.toThrow()
    expect(existsSync(rulesFile())).toBe(true)
  })

  test('test_createLogicalRulesStore_delete_reportsWhetherItExisted', async () => {
    const store = createLogicalRulesStore(dir)
    await store.put(rules())
    expect(await store.delete()).toBe(true)
    expect(store.get()).toBeNull()
    expect(existsSync(rulesFile())).toBe(false)
    expect(await store.delete()).toBe(false)
  })
})

describe('conditional writes', () => {
  const v1 = '2026-06-21T00:00:00.000Z'
  const v2 = '2026-06-22T00:00:00.000Z'

  test('put with a stale expected version throws VersionConflictError carrying the stored doc', async () => {
    const store = createLayoutStore(dir)
    await store.put('AMS1', layout({ updatedAt: v2 }))
    const err = await store.put('AMS1', layout(), v1).catch((e) => e)
    expect(err).toBeInstanceOf(VersionConflictError)
    expect(err.current).toEqual(layout({ updatedAt: v2 }))
    expect(store.get('AMS1')?.updatedAt).toBe(v2)
  })

  test('put with expected null fails when a doc exists and succeeds when none does', async () => {
    const store = createLayoutStore(dir)
    await store.put('AMS1', layout(), null)
    await expect(store.put('AMS1', layout({ updatedAt: v2 }), null)).rejects.toBeInstanceOf(VersionConflictError)
  })

  test('put without expected overwrites', async () => {
    const store = createLayoutStore(dir)
    await store.put('AMS1', layout())
    await store.put('AMS1', layout({ updatedAt: v2 }))
    expect(store.get('AMS1')?.updatedAt).toBe(v2)
  })

  test('delete honours expected', async () => {
    const store = createLayoutStore(dir)
    await store.put('AMS1', layout())
    await expect(store.delete('AMS1', v2)).rejects.toBeInstanceOf(VersionConflictError)
    expect(store.get('AMS1')).not.toBeNull()
    expect(await store.delete('AMS1', v1)).toBe(true)
  })

  test('two back-to-back conditional puts on the same version: the second is refused', async () => {
    const store = createLayoutStore(dir)
    await store.put('AMS1', layout())
    const a = store.put('AMS1', layout({ updatedAt: v2 }), v1)
    const b = store.put('AMS1', layout({ updatedAt: '2026-06-23T00:00:00.000Z' }), v1)
    const results = await Promise.allSettled([a, b])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(store.get('AMS1')?.updatedAt).toBe(v2)
  })

  test('logical rules store honours expected too', async () => {
    const store = createLogicalRulesStore(dir)
    await expect(store.put(rules(), '"nope"')).rejects.toBeInstanceOf(VersionConflictError)
  })
})
