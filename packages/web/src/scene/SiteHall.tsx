import { memo, useMemo } from 'react'
import { Line, Text } from '@react-three/drei'
import { computeRoomStats, type Bounds, type LayoutRoom, type RackPlacement } from '@net3d/shared'
import type { SiteRack } from '../hooks/useSiteDetail'
import { buildFloorGridLines, buildRoomFloorPlates } from '../lib/siteHall'
import { theme } from '../theme'

const NOOP_RAYCAST = () => null

interface SiteHallProps {
  bounds: Bounds
  floorCx: number
  floorCz: number
  floorSizeX: number
  floorSizeZ: number
  racks: SiteRack[]
  placements: RackPlacement[]
  savedRooms: LayoutRoom[]
  editModeActive: boolean
}

/**
 * Architectural 3D data center hall: matte floor slab, subtle 2 m tile grid,
 * crisp low-profile perimeter curb (no foggy translucent glass cube), and
 * floor-anchored room/location zone plates with non-colliding aisle-edge labels.
 */
function SiteHallInner({
  bounds,
  floorCx,
  floorCz,
  floorSizeX,
  floorSizeZ,
  racks,
  placements,
  savedRooms,
  editModeActive,
}: SiteHallProps) {
  const effectiveBounds = useMemo<Bounds>(
    () => ({
      min: { x: floorCx - floorSizeX / 2, y: 0, z: floorCz - floorSizeZ / 2 },
      max: { x: floorCx + floorSizeX / 2, y: bounds.max.y, z: floorCz + floorSizeZ / 2 },
    }),
    [floorCx, floorCz, floorSizeX, floorSizeZ, bounds.max.y],
  )

  const gridLines = useMemo(() => buildFloorGridLines(effectiveBounds, 2), [effectiveBounds])
  const roomPlates = useMemo(
    () =>
      editModeActive
        ? []
        : buildRoomFloorPlates(placements, savedRooms).map((plate) => {
            const hw = plate.width / 2
            const hd = plate.depth / 2
            const borderPts: [number, number, number][] = [
              [plate.x - hw, 0.012, plate.z - hd],
              [plate.x + hw, 0.012, plate.z - hd],
              [plate.x + hw, 0.012, plate.z + hd],
              [plate.x - hw, 0.012, plate.z + hd],
              [plate.x - hw, 0.012, plate.z - hd],
            ]
            return { plate, borderPts }
          }),
    [editModeActive, placements, savedRooms],
  )
  const roomStats = useMemo(
    () => new Map(computeRoomStats(racks).map((s) => [s.location || 'unassigned', s])),
    [racks],
  )

  const perimeterPoints = useMemo<[number, number, number][]>(() => {
    const { min, max } = effectiveBounds
    const y = 0.015
    return [
      [min.x, y, min.z],
      [max.x, y, min.z],
      [max.x, y, max.z],
      [min.x, y, max.z],
      [min.x, y, min.z],
    ]
  }, [effectiveBounds])

  const cornerPosts = useMemo<[number, number, number][]>(() => {
    const { min, max } = effectiveBounds
    const h = 0.35
    return [
      [min.x, h / 2, min.z],
      [max.x, h / 2, min.z],
      [max.x, h / 2, max.z],
      [min.x, h / 2, max.z],
    ]
  }, [effectiveBounds])

  return (
    <group>
      {/* Matte architectural raised floor */}
      <mesh position={[floorCx, -0.015, floorCz]} rotation={[-Math.PI / 2, 0, 0]} raycast={NOOP_RAYCAST}>
        <planeGeometry args={[floorSizeX, floorSizeZ]} />
        <meshStandardMaterial color={theme.scene.floor} roughness={0.92} metalness={0.05} />
      </mesh>

      {/* Subtle 2 m raised-floor tile grid */}
      {gridLines.map((pts, i) => (
        <Line
          key={`grid-${i}`}
          points={pts}
          color="#cbd5e1"
          lineWidth={0.8}
          transparent
          opacity={0.45}
          raycast={NOOP_RAYCAST}
        />
      ))}

      {/* Crisp low-profile perimeter curb & corner markers */}
      <Line points={perimeterPoints} color="#94a3b8" lineWidth={1.6} transparent opacity={0.75} raycast={NOOP_RAYCAST} />
      {cornerPosts.map((pos, i) => (
        <mesh key={`corner-${i}`} position={pos} raycast={NOOP_RAYCAST}>
          <boxGeometry args={[0.14, 0.35, 0.14]} />
          <meshStandardMaterial color="#94a3b8" roughness={0.6} metalness={0.3} />
        </mesh>
      ))}

      {/* Auto-derived room/location floor zone plates with non-colliding aisle-edge labels */}
      {roomPlates.map(({ plate, borderPts }) => {
        const st = roomStats.get(plate.name)
        const label = st
          ? `${plate.name}  ·  ${st.rackCount} racks  ·  ${st.activeDeviceCount}/${st.deviceCount} active`
          : `${plate.name}  ·  ${plate.rackCount} racks`
        return (
          <group key={plate.id}>
            <mesh
              position={[plate.x, 0.008, plate.z]}
              rotation={[-Math.PI / 2, 0, 0]}
              raycast={NOOP_RAYCAST}
            >
              <planeGeometry args={[plate.width, plate.depth]} />
              <meshBasicMaterial color={plate.color} transparent opacity={0.075} depthWrite={false} />
            </mesh>
            <Line
              points={borderPts}
              color={plate.color}
              lineWidth={1.2}
              transparent
              opacity={0.42}
              raycast={NOOP_RAYCAST}
            />
            <Text
              position={plate.labelPos}
              rotation={[-Math.PI / 2, 0, 0]}
              fontSize={0.28}
              color={theme.text.secondary}
              anchorX="center"
              anchorY="top"
              raycast={NOOP_RAYCAST}
            >
              {label}
            </Text>
          </group>
        )
      })}
    </group>
  )
}

export const SiteHall = memo(SiteHallInner)
