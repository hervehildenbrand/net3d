import { useRef, type ComponentProps, type ComponentRef } from 'react'
import { Line } from '@react-three/drei'
import { computePulseSample, usePulseSubscriber, type PulseKind } from './errorPulse'

type DreiLineProps = ComponentProps<typeof Line>
type DreiLineRef = ComponentRef<typeof Line>

export interface PulsingLineProps extends DreiLineProps {
  /** When set, renders a synchronized breathing core + outer halo with zero React re-renders. */
  pulseKind?: PulseKind | null
}

/**
 * Demand-safe 3D line wrapper around `@react-three/drei`'s `<Line>`.
 * Renders a plain `<Line>` with zero overhead when `pulseKind` is null/undefined.
 */
export function PulsingLine({ pulseKind = null, ...lineProps }: PulsingLineProps) {
  const coreRef = useRef<DreiLineRef | null>(null)
  const haloRef = useRef<DreiLineRef | null>(null)
  const baseOpacity = typeof lineProps.opacity === 'number' ? lineProps.opacity : 1

  usePulseSubscriber(
    (elapsedMs, reducedMotion) => {
      if (!pulseKind) return
      const sample = computePulseSample(elapsedMs, pulseKind, reducedMotion)
      const coreMat = coreRef.current?.material
      if (coreMat) {
        coreMat.opacity = sample.coreOpacity * baseOpacity
        coreMat.color?.set(sample.coreColorHex)
      }
      const haloMat = haloRef.current?.material
      if (haloMat) {
        haloMat.opacity = sample.haloOpacity * baseOpacity
        haloMat.color?.set(sample.haloColorHex)
      }
    },
    pulseKind !== null,
    `${pulseKind ?? ''}:${baseOpacity}`,
  )

  const initial = pulseKind ? computePulseSample(0, pulseKind, true) : null
  const baseWidth = typeof lineProps.lineWidth === 'number' ? lineProps.lineWidth : 2

  return (
    <group>
      {pulseKind && initial && (
        <Line
          key="halo"
          ref={haloRef}
          points={lineProps.points}
          color={initial.haloColorHex}
          lineWidth={baseWidth + 4.5}
          transparent
          opacity={initial.haloOpacity * baseOpacity}
          depthWrite={false}
          dashed={lineProps.dashed}
          dashSize={lineProps.dashSize}
          gapSize={lineProps.gapSize}
          raycast={() => null}
        />
      )}
      <Line
        key="core"
        ref={coreRef}
        {...lineProps}
        color={initial ? (lineProps.color ?? initial.coreColorHex) : lineProps.color}
        transparent={initial ? true : lineProps.transparent}
        opacity={initial ? initial.coreOpacity * baseOpacity : lineProps.opacity}
      />
    </group>
  )
}
