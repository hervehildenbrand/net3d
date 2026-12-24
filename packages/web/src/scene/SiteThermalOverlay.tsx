import { useEffect, useMemo, useRef } from 'react'
import { Html, Line, Text } from '@react-three/drei'
import * as THREE from 'three'
import {
  renderRadialGlowRgba,
  renderThermalFieldRgba,
  renderUnmonitoredHatchRgba,
  type SiteThermalModel,
  type ThermalCage,
  type ThermalCorridor,
  type ThermalHotZone,
  type ThermalMetric,
  type ThermalPlume,
  type ThermalScale,
} from '@net3d/shared'
import { describeHotZone } from '../lib/siteHall'
import { theme } from '../theme'
import { PersistentInstances, type InstanceDatum } from './PersistentInstances'

const MAX_CALLOUT_PINS = 3
const DIMMED_PLUME_HEX = '#cbd5e1'

function makeDataTexture(
  data: Uint8Array,
  width: number,
  height: number,
  opts?: { repeatX?: number; repeatY?: number },
): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  // Buffer row 0 represents bounds.z - depth/2 (north); on a PlaneGeometry rotated -PI/2 around X,
  // north lies at v = 1, so flipY = true aligns row 0 with world north.
  tex.flipY = true
  if (opts?.repeatX || opts?.repeatY) {
    tex.wrapS = THREE.RepeatWrapping
    tex.wrapT = THREE.RepeatWrapping
    tex.repeat.set(opts.repeatX ?? 1, opts.repeatY ?? 1)
  }
  tex.needsUpdate = true
  return tex
}

function CageThermalFloor({
  cage,
  floorY,
  domain,
}: {
  cage: ThermalCage
  floorY: number
  domain: SiteThermalModel['domain']
}) {
  const texture = useMemo(() => {
    if (cage.unmonitored) {
      const { width, height, data } = renderUnmonitoredHatchRgba(64, 64)
      return makeDataTexture(data, width, height, {
        repeatX: Math.max(1, Math.round(cage.bounds.width / 2)),
        repeatY: Math.max(1, Math.round(cage.bounds.depth / 2)),
      })
    }
    const { width, height, data } = renderThermalFieldRgba(cage, domain, 96)
    return makeDataTexture(data, width, height)
  }, [cage, domain])

  useEffect(() => {
    return () => {
      texture.dispose()
    }
  }, [texture])

  return (
    <group>
      <mesh
        position={[cage.bounds.x, floorY, cage.bounds.z]}
        rotation={[-Math.PI / 2, 0, 0]}
        raycast={() => null}
      >
        <planeGeometry args={[cage.bounds.width, cage.bounds.depth]} />
        <meshBasicMaterial map={texture} transparent depthWrite={false} toneMapped={false} />
      </mesh>
      {cage.unmonitored && (
        <Text
          position={[cage.bounds.x, floorY + 0.012, cage.bounds.z]}
          rotation={[-Math.PI / 2, 0, 0]}
          fontSize={Math.min(0.24, Math.max(0.14, Math.min(cage.bounds.width, cage.bounds.depth) * 0.055))}
          color={theme.text.muted}
          anchorX="center"
          anchorY="middle"
          raycast={() => null}
        >
          No thermal sensors
        </Text>
      )}
    </group>
  )
}

function ThermalPlumesLayer({
  plumes,
  focusedRackIds,
}: {
  plumes: readonly ThermalPlume[]
  focusedRackIds: ReadonlySet<string> | null
}) {
  const radialTex = useMemo(() => {
    const { width, height, data } = renderRadialGlowRgba(64)
    return makeDataTexture(data, width, height)
  }, [])

  useEffect(() => {
    return () => {
      radialTex.dispose()
    }
  }, [radialTex])

  const resources = useMemo(() => {
    const planeGeom = new THREE.PlaneGeometry(1, 1)
    const sphereGeom = new THREE.SphereGeometry(1, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.52)
    const glowMat = new THREE.MeshBasicMaterial({
      map: radialTex,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      toneMapped: false,
    })
    const shellMats = [0.22, 0.13, 0.07].map(
      (opacity) =>
        new THREE.MeshBasicMaterial({
          transparent: true,
          opacity,
          depthWrite: false,
          toneMapped: false,
        }),
    )
    return { planeGeom, sphereGeom, glowMat, shellMats }
  }, [radialTex])

  useEffect(() => {
    return () => {
      resources.planeGeom.dispose()
      resources.sphereGeom.dispose()
      resources.glowMat.dispose()
      for (const m of resources.shellMats) m.dispose()
    }
  }, [resources])

  const { glowItems, shellItems } = useMemo(() => {
    const glow: InstanceDatum[] = []
    const shells: [InstanceDatum[], InstanceDatum[], InstanceDatum[]] = [[], [], []]
    for (const p of plumes) {
      const dimmed = focusedRackIds !== null && !focusedRackIds.has(p.rackId)
      const color = dimmed ? DIMMED_PLUME_HEX : p.color
      const diam = p.baseGlowRadius * 2
      glow.push({
        position: [p.x, p.baseY + 0.04, p.z],
        rotation: [-Math.PI / 2, 0, 0],
        scale: [diam, diam, 1],
        color,
      })
      for (let idx = 0 as 0 | 1 | 2; idx < 3; idx = (idx + 1) as 0 | 1 | 2) {
        const shell = p.shells[idx]
        shells[idx].push({
          position: [p.x, shell.posY, p.z],
          scale: [shell.radiusXZ, shell.heightY, shell.radiusXZ],
          color,
        })
      }
    }
    return { glowItems: glow, shellItems: shells }
  }, [plumes, focusedRackIds])

  const cap = Math.max(64, plumes.length)
  return (
    <group>
      {/* Soft radial base glow atop each hot rack merging adjacent plumes into cohesive clouds */}
      <PersistentInstances
        items={glowItems}
        capacityHint={cap}
        geometry={resources.planeGeom}
        material={resources.glowMat}
        useInstanceColor
      />

      {/* Three concentric translucent rising half-dome shells visible from 3/4, Top, Front & Side */}
      {shellItems.map((items, idx) => (
        <PersistentInstances
          key={`plume-shell-${idx}`}
          items={items}
          capacityHint={cap}
          geometry={resources.sphereGeom}
          material={resources.shellMats[idx]!}
          useInstanceColor
        />
      ))}
    </group>
  )
}

function HotZonePins({
  zones,
  metric,
  scale,
  corridors,
  focusedZoneId,
  onSelectZone,
}: {
  zones: readonly ThermalHotZone[]
  metric: ThermalMetric
  scale: ThermalScale
  corridors: readonly ThermalCorridor[]
  focusedZoneId: string | null
  onSelectZone: (zoneId: string | null) => void
}) {
  const pointsCacheRef = useRef<Map<string, { key: string; points: [number, number, number][] }>>(new Map())
  const topZonesWithPoints = useMemo(() => {
    const topZones = zones.slice(0, MAX_CALLOUT_PINS)
    const nextCache = new Map<string, { key: string; points: [number, number, number][] }>()
    const out = topZones.map((z) => {
      const [cx, cz] = z.centroid
      const stemBaseY = Math.max(0.5, z.pinHeight - 1.4)
      const coordKey = `${cx},${stemBaseY},${cz},${z.pinHeight}`
      const prev = pointsCacheRef.current.get(z.id)
      const points: [number, number, number][] =
        prev && prev.key === coordKey
          ? prev.points
          : [
              [cx, stemBaseY, cz],
              [cx, z.pinHeight, cz],
            ]
      nextCache.set(z.id, { key: coordKey, points })
      return { z, points }
    })
    pointsCacheRef.current = nextCache
    return out
  }, [zones])

  if (topZonesWithPoints.length === 0) return null

  return (
    <group>
      {topZonesWithPoints.map(({ z, points }) => {
        const active = focusedZoneId === z.id
        const text = describeHotZone(z, metric, corridors, scale)
        const dimmed = focusedZoneId !== null && !active
        const accent = z.severity === 'crit' ? theme.alert.down : theme.alert.error
        const [cx, cz] = z.centroid
        return (
          <group key={z.id}>
            <Line
              points={points}
              color={accent}
              lineWidth={active ? 2.2 : 1.4}
              transparent
              opacity={dimmed ? 0.25 : 0.85}
              raycast={() => null}
            />
            <Html position={[cx, z.pinHeight, cz]} zIndexRange={[88, 0]}>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onSelectZone(active ? null : z.id)
                }}
                title={`Click to ${active ? 'clear focus on' : 'highlight'} ${text.title}`}
                style={{
                  pointerEvents: 'auto',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  transform: 'translate(-50%, -105%)',
                  background: active ? '#fff7ed' : 'rgba(255,255,255,0.96)',
                  border: `1.5px solid ${accent}`,
                  borderRadius: 6,
                  boxShadow: active
                    ? '0 3px 12px rgba(234,88,12,0.28)'
                    : '0 2px 6px rgba(15,23,42,0.14)',
                  padding: '3px 8px',
                  fontFamily: 'ui-monospace, monospace',
                  fontSize: 10,
                  lineHeight: 1.35,
                  textAlign: 'center',
                  opacity: dimmed ? 0.35 : 1,
                }}
              >
                <div style={{ fontWeight: 700, color: accent }}>
                  {`▲ ${text.value} · ${text.title}`}
                </div>
                <div style={{ color: theme.text.secondary, fontSize: 9 }}>
                  {text.detail}
                </div>
              </button>
            </Html>
          </group>
        )
      })}
    </group>
  )
}

/**
 * Datacenter 3D Volumetric Thermal Plume overlay:
 * room-clipped floor thermal wash, unmonitored cage diagonal hatch, 3-shell instanced rising
 * translucent heat domes + radial base glow, and clickable top-3 hot-zone callout pins.
 * Zero useFrame animation loops (frameloop="demand" safe) and raycast-transparent meshes.
 */
export function SiteThermalOverlay({
  model,
  focusedZoneId,
  onSelectZone,
}: {
  model: SiteThermalModel
  focusedZoneId: string | null
  onSelectZone: (zoneId: string | null) => void
}) {
  const focusedRackIds = useMemo<ReadonlySet<string> | null>(() => {
    if (!focusedZoneId) return null
    const zone = model.hotZones.find((z) => z.id === focusedZoneId)
    return zone ? new Set(zone.rackIds) : null
  }, [model.hotZones, focusedZoneId])

  return (
    <group>
      {model.cages.map((cage) => (
        <CageThermalFloor key={cage.id} cage={cage} floorY={model.floorY} domain={model.domain} />
      ))}
      <ThermalPlumesLayer plumes={model.plumes} focusedRackIds={focusedRackIds} />
      <HotZonePins
        zones={model.hotZones}
        metric={model.metric}
        scale={model.scale}
        corridors={model.corridors}
        focusedZoneId={focusedZoneId}
        onSelectZone={onSelectZone}
      />
    </group>
  )
}
