import { memo, useMemo } from 'react'
import { Line, Text } from '@react-three/drei'
import type { ThreeEvent } from '@react-three/fiber'
import type { LayoutRoom, RackPlacement } from '@net3d/shared'
import { buildSavedRoomRenderables } from '../lib/siteHall'
import { theme } from '../theme'

const NOOP_RAYCAST = () => null

/**
 * Translucent floor rectangles for user-drawn rooms/zones, layered largest-first to
 * prevent Z-fighting between enclosing hall/cage plates and nested cold aisles.
 * Interactive only in edit mode (and not while drawing a new room) so clicking a
 * zone selects it; otherwise the planes never steal pointer events.
 */
function RoomsInner({
  rooms,
  placements = [],
  interactive = false,
  selectedId = null,
  onSelect,
}: {
  rooms: LayoutRoom[]
  placements?: readonly RackPlacement[]
  interactive?: boolean
  selectedId?: string | null
  onSelect?: (id: string) => void
}) {
  const renderables = useMemo(
    () => buildSavedRoomRenderables(rooms, placements),
    [rooms, placements],
  )

  return (
    <>
      {renderables.map((item) => {
        const r = item.room
        const selected = r.id === selectedId
        return (
          <group key={r.id}>
            <mesh
              position={[r.bounds.x, item.y, r.bounds.z]}
              rotation={[-Math.PI / 2, 0, 0]}
              raycast={interactive ? undefined : NOOP_RAYCAST}
              onClick={
                interactive
                  ? (e: ThreeEvent<MouseEvent>) => {
                      e.stopPropagation()
                      onSelect?.(r.id)
                    }
                  : undefined
              }
            >
              <planeGeometry args={[r.bounds.width, r.bounds.depth]} />
              <meshBasicMaterial
                color={item.color}
                transparent
                opacity={selected ? item.selectedOpacity : item.fillOpacity}
                depthWrite={false}
              />
            </mesh>
            <Line
              points={item.borderPoints}
              color={item.color}
              lineWidth={selected ? 2 : item.enclosesRacks ? 1.4 : 1}
              transparent
              opacity={selected ? 0.9 : item.enclosesRacks ? 0.55 : 0.45}
              raycast={NOOP_RAYCAST}
            />
            <Text
              position={item.labelPos}
              rotation={[-Math.PI / 2, 0, item.labelRotationZ]}
              fontSize={item.labelFontSize}
              color={item.enclosesRacks ? theme.text.primary : item.color}
              anchorX="center"
              anchorY={item.labelAnchorY}
              raycast={NOOP_RAYCAST}
            >
              {r.name}
            </Text>
          </group>
        )
      })}
    </>
  )
}

export const Rooms = memo(RoomsInner)
