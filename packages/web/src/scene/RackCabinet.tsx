import { useEffect, useMemo } from 'react'
import { FrontSide, MeshStandardMaterial } from 'three'
import { Edges, Text } from '@react-three/drei'
import type { RackPlacement } from '@net3d/shared'
import type { SiteRack } from '../hooks/useSiteDetail'
import { buildCabinetFrame, buildURulerTicks } from '../lib/rackCabinet'
import { buildPduRails, pduDevices } from '../lib/powerOverlay'
import { theme } from '../theme'
import { PersistentInstances } from './PersistentInstances'

/**
 * Physical 4-post 19" server cabinet frame, external left/right vertical cable managers,
 * overhead cable waterfall ladder, 1U–42U numbered posts, and clickable 0U PDU rails.
 */
export function RackCabinet({
  rack,
  placement,
  powerVisible,
  selectedDeviceId,
  hoveredDeviceId,
  onDeviceClick,
  onHoverDevice,
}: {
  rack: SiteRack
  placement: RackPlacement
  powerVisible: boolean
  selectedDeviceId: string | null
  hoveredDeviceId: string | null
  onDeviceClick: (deviceId: string) => void
  onHoverDevice: (deviceId: string | null) => void
}) {
  const frame = useMemo(() => buildCabinetFrame(placement), [placement])
  const ruler = useMemo(() => buildURulerTicks(placement, rack.uHeight), [placement, rack.uHeight])
  const pdus = useMemo(() => pduDevices(rack), [rack])
  const pduRails = useMemo(() => buildPduRails(placement, pdus), [placement, pdus])
  const frameMaterial = useMemo(
    () => new MeshStandardMaterial({ color: '#64748b', roughness: 0.55, metalness: 0.45 }),
    [],
  )
  const tickMaterial = useMemo(() => new MeshStandardMaterial({ color: '#94a3b8' }), [])
  useEffect(() => {
    return () => {
      frameMaterial.dispose()
      tickMaterial.dispose()
    }
  }, [frameMaterial, tickMaterial])

  return (
    <group>
      {/* Subtle grounded floor footprint under the cabinet */}
      <mesh
        position={[placement.x, 0.001, placement.z]}
        rotation={[-Math.PI / 2, 0, 0]}
        raycast={() => null}
      >
        <planeGeometry args={[placement.width + 0.42, placement.depth + 0.28]} />
        <meshStandardMaterial color={theme.scene.floor} roughness={0.95} />
      </mesh>

      {/* 4-post steel frame, top/bottom collars, and overhead rear cable ladder */}
      <PersistentInstances
        items={frame.members}
        capacityHint={Math.max(16, frame.members.length)}
        material={frameMaterial}
        useInstanceColor={false}
      />

      {/* Left (outgoing trunks) & right (intra-rack cabling) external vertical cable managers */}
      {frame.managers.map((m, i) => (
        <mesh key={`mgr-${i}`} position={m.position} raycast={() => null}>
          <boxGeometry args={m.scale} />
          <meshStandardMaterial
            color={theme.scene.rackShell}
            transparent
            opacity={0.12}
            depthWrite={false}
          />
          <Edges color={theme.scene.rackShellEdges} />
        </mesh>
      ))}

      {/* Every-U tick marks along the front-left mounting post */}
      <PersistentInstances
        items={ruler.ticks}
        capacityHint={Math.max(48, ruler.ticks.length)}
        material={tickMaterial}
        useInstanceColor={false}
      />

      {/* Major U-number labels on front-left and rear-right posts (FrontSide prevents mirrored bleed-through) */}
      {ruler.labels.map((l) => (
        <group key={`u-${l.u}`}>
          <Text
            position={l.frontPos}
            fontSize={0.024}
            color={theme.text.muted}
            anchorX="right"
            anchorY="middle"
            material-side={FrontSide}
          >
            {l.text}
          </Text>
          <Text
            position={l.rearPos}
            rotation={[0, Math.PI, 0]}
            fontSize={0.024}
            color={theme.text.muted}
            anchorX="right"
            anchorY="middle"
            material-side={FrontSide}
          >
            {l.text}
          </Text>
        </group>
      ))}

      {/* Clickable 0U vertical PDU rails at the rear corners (always inspectable, colored by Feed A/B when Power is on) */}
      {pduRails.map((r, i) => {
        const pdu = pdus[i]
        if (!pdu) return null
        const active = selectedDeviceId === pdu.device.id
        const hover = hoveredDeviceId === pdu.device.id
        const railCol = powerVisible || active || hover ? r.color : '#64748b'
        return (
          <mesh
            key={`pdu-rail-${pdu.device.id}`}
            position={r.position}
            onClick={(e) => {
              e.stopPropagation()
              onDeviceClick(pdu.device.id)
            }}
            onPointerOver={(e) => {
              e.stopPropagation()
              onHoverDevice(pdu.device.id)
              document.body.style.cursor = 'pointer'
            }}
            onPointerOut={() => {
              onHoverDevice(null)
              document.body.style.cursor = 'auto'
            }}
          >
            <boxGeometry args={r.scale} />
            <meshStandardMaterial
              color={railCol}
              emissive={railCol}
              emissiveIntensity={active ? 0.85 : hover ? 0.6 : powerVisible ? 0.45 : 0.08}
              roughness={0.5}
              metalness={0.35}
            />
          </mesh>
        )
      })}
    </group>
  )
}
