import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import * as THREE from 'three'

const { primitiveSpy, invalidateSpy, memoStore, effectControl, refStore } = vi.hoisted(() => {
  return {
    primitiveSpy: vi.fn(),
    invalidateSpy: vi.fn(),
    memoStore: { cursor: 0, entries: [] as Array<{ val: unknown; deps: readonly unknown[] }> },
    effectControl: {
      cursor: 0,
      records: [] as Array<{ deps: readonly unknown[] | undefined; cleanup: (() => void) | void }>,
      pending: [] as Array<{ idx: number; fn: () => (() => void) | void; deps: readonly unknown[] | undefined }>,
    },
    refStore: { cursor: 0, refs: [] as Array<{ current: unknown }> },
  }
})

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  const trackEffect = (fn: () => (() => void) | void, deps?: readonly unknown[]) => {
    const idx = effectControl.cursor++
    const prev = effectControl.records[idx]
    const changed =
      !prev ||
      !deps ||
      !prev.deps ||
      deps.length !== prev.deps.length ||
      deps.some((d, i) => !Object.is(d, prev.deps![i]))
    if (changed) {
      effectControl.pending.push({ idx, fn, deps })
    }
  }
  return {
    ...actual,
    useRef: <T,>(init: T) => {
      const idx = refStore.cursor++
      if (!refStore.refs[idx]) refStore.refs[idx] = { current: init }
      return refStore.refs[idx] as { current: T }
    },
    useMemo: <T,>(factory: () => T, deps: readonly unknown[]) => {
      const idx = memoStore.cursor++
      const prev = memoStore.entries[idx]
      if (
        prev &&
        prev.deps.length === deps.length &&
        deps.every((d, i) => Object.is(d, prev.deps[i]))
      ) {
        return prev.val as T
      }
      const val = factory()
      memoStore.entries[idx] = { val, deps }
      return val
    },
    useEffect: trackEffect,
    useLayoutEffect: trackEffect,
  }
})

vi.mock('@react-three/fiber', () => ({
  useThree: (sel: (s: { invalidate: () => void }) => unknown) => sel({ invalidate: invalidateSpy }),
}))

import { PersistentInstances, type InstanceDatum } from './PersistentInstances'

function renderAndFlush(props: Parameters<typeof PersistentInstances>[0]) {
  memoStore.cursor = 0
  effectControl.cursor = 0
  refStore.cursor = 0
  const el = PersistentInstances(props)
  if (el) {
    primitiveSpy((el as unknown as { props: { object: THREE.InstancedMesh; dispose: unknown } }).props)
  }
  for (const p of effectControl.pending) {
    const prev = effectControl.records[p.idx]
    if (prev && typeof prev.cleanup === 'function') prev.cleanup()
    const cleanup = p.fn()
    effectControl.records[p.idx] = { deps: p.deps, cleanup }
  }
  effectControl.pending = []
  return el
}

function unmountAll() {
  for (const rec of effectControl.records) {
    if (typeof rec.cleanup === 'function') rec.cleanup()
  }
  effectControl.records = []
  effectControl.pending = []
}

beforeEach(() => {
  primitiveSpy.mockClear()
  invalidateSpy.mockClear()
  memoStore.cursor = 0
  memoStore.entries = []
  effectControl.cursor = 0
  effectControl.records = []
  effectControl.pending = []
  refStore.cursor = 0
  refStore.refs = []
})

describe('PersistentInstances', () => {
  test('test_persistentInstances_colorAndCountUpdates_reuseSingleInstancedMeshWithoutLeak', () => {
    const mat = new THREE.MeshStandardMaterial()
    const items1: InstanceDatum[] = [
      { position: [1, 2, 3], scale: [1, 1, 1], color: '#22c55e' },
      { position: [4, 5, 6], scale: [1, 1, 1], color: '#f59e0b' },
    ]
    renderAndFlush({ items: items1, capacityHint: 16, material: mat, useInstanceColor: true })
    const firstProps = primitiveSpy.mock.calls[0]![0]
    const mesh1: THREE.InstancedMesh = firstProps.object
    expect(mesh1).toBeInstanceOf(THREE.InstancedMesh)
    expect(firstProps.dispose).toBeNull()
    expect(mesh1.count).toBe(2)
    expect(mesh1.instanceColor).not.toBeNull()

    // Update colors and item count (within capacityHint) -> must reuse EXACT same InstancedMesh!
    const items2: InstanceDatum[] = [
      { position: [1, 2, 3], scale: [2, 1, 1], color: '#ef4444' },
      { position: [4, 5, 6], scale: [1, 2, 1], color: '#3b82f6' },
      { position: [7, 8, 9], scale: [1, 1, 2], color: '#a855f7' },
    ]
    renderAndFlush({ items: items2, capacityHint: 16, material: mat, useInstanceColor: true })
    const mesh2: THREE.InstancedMesh = primitiveSpy.mock.calls[1]![0].object
    expect(mesh2).toBe(mesh1)
    expect(mesh2.count).toBe(3)
    expect(invalidateSpy).toHaveBeenCalled()

    unmountAll()
    mat.dispose()
  })

  test('test_persistentInstances_unmount_disposesGeometryAndInstanceAttributes', () => {
    const mat = new THREE.MeshStandardMaterial()
    renderAndFlush({
      items: [{ position: [0, 0, 0], scale: [1, 1, 1], color: '#22c55e' }],
      capacityHint: 8,
      material: mat,
      useInstanceColor: true,
    })
    const mesh: THREE.InstancedMesh = primitiveSpy.mock.calls[0]![0].object
    const geomDisposeSpy = vi.spyOn(mesh.geometry, 'dispose')
    let meshDisposedWithAttributesIntact = false
    mesh.addEventListener('dispose', () => {
      // Three.js WebGLRenderer deletes instanceMatrix/instanceColor WebGLBuffers ONLY if still attached!
      meshDisposedWithAttributesIntact =
        mesh.instanceMatrix !== null && mesh.instanceColor !== null
    })

    unmountAll()
    expect(meshDisposedWithAttributesIntact).toBe(true)
    expect(geomDisposeSpy).toHaveBeenCalledTimes(1)
    mat.dispose()
  })
})
void createElement
void renderToStaticMarkup
