import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useThree } from '@react-three/fiber'
import * as THREE from 'three'

export interface InstanceDatum {
  position: [number, number, number]
  scale: [number, number, number]
  rotation?: [number, number, number]
  color?: string
}

export interface PersistentInstancesProps {
  items: readonly InstanceDatum[]
  capacityHint: number
  material: THREE.Material
  /** Optional shared geometry; when omitted, a unit BoxGeometry(1,1,1) is created and disposed on unmount. */
  geometry?: THREE.BufferGeometry
  /** Enable per-instance color attribute (`instanceColor`). Default true. */
  useInstanceColor?: boolean
  /** Optional pointer interaction handlers (enables InstancedMesh raycasting when set). */
  onClickIndex?: (index: number) => void
  onHoverIndex?: (index: number | null) => void
}

const NOOP_RAYCAST: THREE.Object3D['raycast'] = () => {}

// Reusable module-level temporaries to avoid per-update allocations.
const _mat4 = new THREE.Matrix4()
const _pos = new THREE.Vector3()
const _quat = new THREE.Quaternion()
const _euler = new THREE.Euler()
const _scale = new THREE.Vector3()
const _color = new THREE.Color()

/**
 * Reusable InstancedMesh that updates `instanceMatrix` and `instanceColor` in place without
 * remounting on color or count changes, and disposes its GPU buffers cleanly on growth/unmount
 * while attributes remain attached (preventing R3F/drei `<Instances>` WebGLBuffer leaks).
 */
export function PersistentInstances({
  items,
  capacityHint,
  material,
  geometry,
  useInstanceColor = true,
  onClickIndex,
  onHoverIndex,
}: PersistentInstancesProps) {
  const invalidate = useThree((s) => s.invalidate)
  const interactive = Boolean(onClickIndex || onHoverIndex)

  const capacityRef = useRef(Math.max(1, capacityHint, items.length))
  if (items.length > capacityRef.current) {
    capacityRef.current = Math.max(items.length, capacityRef.current * 2)
  }
  const capacity = capacityRef.current

  const ownedGeometry = useMemo(() => (geometry ? null : new THREE.BoxGeometry(1, 1, 1)), [geometry])
  const activeGeometry = geometry ?? ownedGeometry!

  useEffect(() => {
    return () => {
      ownedGeometry?.dispose()
    }
  }, [ownedGeometry])

  const mesh = useMemo(() => {
    const inst = new THREE.InstancedMesh(activeGeometry, material, capacity)
    inst.frustumCulled = false
    if (!interactive) inst.raycast = NOOP_RAYCAST
    inst.count = 0
    if (useInstanceColor) {
      const colors = new Float32Array(capacity * 3)
      colors.fill(1)
      inst.instanceColor = new THREE.InstancedBufferAttribute(colors, 3)
    }
    return inst
  }, [activeGeometry, material, capacity, useInstanceColor, interactive])

  useEffect(() => {
    return () => {
      // Dispose while instanceMatrix & instanceColor are still attached so Three.js
      // WebGLRenderer removes both WebGLBuffers cleanly.
      mesh.dispose()
    }
  }, [mesh])

  useLayoutEffect(() => {
    const n = items.length
    mesh.count = n
    for (let i = 0; i < n; i++) {
      const item = items[i]!
      _pos.set(item.position[0], item.position[1], item.position[2])
      if (item.rotation) {
        _euler.set(item.rotation[0], item.rotation[1], item.rotation[2])
        _quat.setFromEuler(_euler)
      } else {
        _quat.identity()
      }
      _scale.set(item.scale[0], item.scale[1], item.scale[2])
      _mat4.compose(_pos, _quat, _scale)
      mesh.setMatrixAt(i, _mat4)
      if (useInstanceColor) {
        _color.set(item.color ?? '#ffffff')
        mesh.setColorAt(i, _color)
      }
    }
    mesh.instanceMatrix.needsUpdate = true
    if (useInstanceColor && mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true
    }
    if (interactive && n > 0) {
      mesh.computeBoundingSphere()
    }
    invalidate()
  }, [mesh, items, useInstanceColor, interactive, invalidate])

  if (!interactive) {
    return <primitive object={mesh} dispose={null} />
  }

  return (
    <primitive
      object={mesh}
      dispose={null}
      onClick={
        onClickIndex
          ? (e: { stopPropagation: () => void; instanceId?: number }) => {
              e.stopPropagation()
              if (e.instanceId !== undefined) onClickIndex(e.instanceId)
            }
          : undefined
      }
      onPointerMove={
        onHoverIndex
          ? (e: { stopPropagation: () => void; instanceId?: number }) => {
              e.stopPropagation()
              if (e.instanceId !== undefined) onHoverIndex(e.instanceId)
            }
          : undefined
      }
      onPointerOut={
        onHoverIndex
          ? () => {
              onHoverIndex(null)
            }
          : undefined
      }
    />
  )
}
