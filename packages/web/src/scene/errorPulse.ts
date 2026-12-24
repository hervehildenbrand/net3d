import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react'
import { useThree } from '@react-three/fiber'

export type PulseKind = 'error' | 'down'

export interface PulseSample {
  /** Smooth 0..1 cosine wave (0.75 when reducedMotion is active). */
  t: number
  coreOpacity: number
  haloOpacity: number
  coreColorHex: string
  haloColorHex: string
  emissiveIntensity: number
}

export const ERROR_PULSE_PERIOD_MS = 1800
export const DOWN_PULSE_PERIOD_MS = 900
export const PULSE_TICK_MS = 33

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  const n = parseInt(clean, 16)
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  const toHex = (v: number) => clamp(v).toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function hexLerp(hexA: string, hexB: string, rawT: number): string {
  const t = Math.max(0, Math.min(1, rawT))
  const [r1, g1, b1] = hexToRgb(hexA)
  const [r2, g2, b2] = hexToRgb(hexB)
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t)
}

/**
 * Pure cosine breathing pulse sample for 3D scene elements.
 * - 'error': calm 1.8s warm amber-orange breath that never vanishes (0.64..1.0)
 * - 'down': faster 0.9s urgent crimson pulse (0.30..1.0)
 * - reducedMotion: static high-contrast highlight (t = 0.75) with zero oscillation
 */
export function computePulseSample(
  elapsedMs: number,
  kind: PulseKind,
  reducedMotion = false,
): PulseSample {
  const period = kind === 'down' ? DOWN_PULSE_PERIOD_MS : ERROR_PULSE_PERIOD_MS
  const t = reducedMotion ? 0.75 : 0.5 - 0.5 * Math.cos((elapsedMs / period) * Math.PI * 2)

  if (kind === 'down') {
    return {
      t,
      coreOpacity: 0.30 + 0.70 * t,
      haloOpacity: 0.08 + 0.48 * t,
      coreColorHex: hexLerp('#991b1b', '#ef4444', t),
      haloColorHex: '#dc2626',
      emissiveIntensity: 0.45 + 1.15 * t,
    }
  }

  return {
    t,
    coreOpacity: 0.64 + 0.36 * t,
    haloOpacity: 0.10 + 0.32 * t,
    coreColorHex: hexLerp('#c2410c', '#fb923c', t),
    haloColorHex: '#f97316',
    emissiveIntensity: 0.55 + 0.75 * t,
  }
}

export type PulseSubscriber = (elapsedMs: number, reducedMotion: boolean) => void

export interface PulseClockOptions {
  invalidate: () => void
  now?: () => number
  isVisible?: () => boolean
  isReducedMotion?: () => boolean
  setIntervalFn?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void
  tickMs?: number
}

export interface PulseClock {
  subscribe: (fn: PulseSubscriber) => () => void
  sync: () => void
  dispose: () => void
  invalidate: () => void
}

/**
 * Ref-counted pulse scheduler for R3F `<Canvas frameloop="demand">`.
 * Runs a single ~30 fps timer ONLY while at least one subscriber is mounted,
 * the document is visible, and prefers-reduced-motion is inactive.
 */
export function createPulseClock(opts: PulseClockOptions): PulseClock {
  const now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
  const isVisible =
    opts.isVisible ?? (() => (typeof document === 'undefined' ? true : document.visibilityState === 'visible'))
  const isReducedMotion =
    opts.isReducedMotion ??
    (() =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const setIntervalFn = opts.setIntervalFn ?? ((cb, ms) => setInterval(cb, ms))
  const clearIntervalFn = opts.clearIntervalFn ?? ((id) => clearInterval(id))
  const tickMs = opts.tickMs ?? PULSE_TICK_MS

  const subscribers = new Set<PulseSubscriber>()
  let timerId: ReturnType<typeof setInterval> | null = null
  let lastReduced = isReducedMotion()

  const stopTimer = () => {
    if (timerId !== null) {
      clearIntervalFn(timerId)
      timerId = null
    }
  }

  const runAll = (reduced: boolean) => {
    const t = now()
    for (const fn of subscribers) fn(t, reduced)
    opts.invalidate()
  }

  const sync = () => {
    const reduced = isReducedMotion()
    const shouldRun = subscribers.size > 0 && isVisible() && !reduced
    if (!shouldRun) {
      stopTimer()
      if (reduced && !lastReduced && subscribers.size > 0) {
        runAll(true)
      }
      lastReduced = reduced
      return
    }
    lastReduced = reduced
    if (timerId === null) {
      timerId = setIntervalFn(() => {
        if (subscribers.size === 0 || !isVisible() || isReducedMotion()) {
          sync()
          return
        }
        runAll(false)
      }, tickMs)
    }
  }

  const subscribe = (fn: PulseSubscriber): (() => void) => {
    subscribers.add(fn)
    const reduced = isReducedMotion()
    fn(now(), reduced)
    opts.invalidate()
    sync()
    return () => {
      subscribers.delete(fn)
      if (subscribers.size === 0) stopTimer()
    }
  }

  const dispose = () => {
    stopTimer()
    subscribers.clear()
  }

  return { subscribe, sync, dispose, invalidate: opts.invalidate }
}

const PulseClockContext = createContext<PulseClock | null>(null)

export function PulseClockProvider({ children }: { children: ReactNode }) {
  const invalidate = useThree((s) => s.invalidate)
  const invalidateRef = useRef(invalidate)
  invalidateRef.current = invalidate

  const clock = useMemo(
    () =>
      createPulseClock({
        invalidate: () => invalidateRef.current(),
      }),
    [],
  )

  useEffect(() => {
    const onSync = () => clock.sync()
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onSync)
    }
    const mq =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null
    mq?.addEventListener?.('change', onSync)
    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onSync)
      }
      mq?.removeEventListener?.('change', onSync)
      clock.dispose()
    }
  }, [clock])

  return createElement(PulseClockContext.Provider, { value: clock }, children)
}

/** Subscribe to the shared 3D pulse clock when `enabled` is true; no-op outside a Canvas provider. */
export function usePulseSubscriber(fn: PulseSubscriber, enabled: boolean, resnapKey?: string): void {
  const clock = useContext(PulseClockContext)
  const fnRef = useRef(fn)
  fnRef.current = fn

  useEffect(() => {
    if (!clock || !enabled) return
    return clock.subscribe((elapsedMs, reducedMotion) => fnRef.current(elapsedMs, reducedMotion))
  }, [clock, enabled, resnapKey])
}

export interface PulsableMaterial {
  opacity: number
  color?: { set: (hex: string) => void }
  emissive?: { set: (hex: string) => void }
  emissiveIntensity?: number
}

export interface PulsableMaterialRest {
  color?: string
  emissive?: string
  emissiveIntensity?: number
}

/** Apply a single pulse sample in-place to a Three.js material without React re-renders. */
export function applyPulseToMaterial(
  mat: PulsableMaterial,
  kind: PulseKind,
  elapsedMs: number,
  reducedMotion: boolean,
  baseOpacity = 1,
): void {
  const sample = computePulseSample(elapsedMs, kind, reducedMotion)
  mat.color?.set(sample.coreColorHex)
  mat.emissive?.set(sample.coreColorHex)
  if (typeof mat.emissiveIntensity === 'number') {
    mat.emissiveIntensity = sample.emissiveIntensity
  }
  mat.opacity = baseOpacity * sample.coreOpacity
}

/** Restore resting material properties when pulsing stops (R3F skips unchanged JSX props). */
export function resetPulsedMaterial(
  mat: PulsableMaterial,
  baseOpacity = 1,
  rest?: PulsableMaterialRest,
): void {
  mat.opacity = baseOpacity
  if (rest?.color !== undefined) mat.color?.set(rest.color)
  if (rest?.emissive !== undefined) mat.emissive?.set(rest.emissive)
  if (rest?.emissiveIntensity !== undefined && typeof mat.emissiveIntensity === 'number') {
    mat.emissiveIntensity = rest.emissiveIntensity
  }
}

/** Mutates a Three.js material ref in-place on each pulse tick and restores resting props on heal. */
export function usePulseMaterialRef(
  ref: RefObject<PulsableMaterial | null>,
  kind: PulseKind | null,
  baseOpacity = 1,
  rest?: PulsableMaterialRest,
): void {
  const clock = useContext(PulseClockContext)
  const restRef = useRef({ baseOpacity, rest })
  restRef.current = { baseOpacity, rest }
  const isPulsing = kind !== null

  usePulseSubscriber(
    (elapsedMs, reducedMotion) => {
      const mat = ref.current
      if (!mat || !kind) return
      applyPulseToMaterial(mat, kind, elapsedMs, reducedMotion, baseOpacity)
    },
    isPulsing,
    `${kind ?? ''}:${baseOpacity}`,
  )

  useEffect(() => {
    if (!isPulsing) return
    return () => {
      const mat = ref.current
      if (!mat) return
      const cur = restRef.current
      resetPulsedMaterial(mat, cur.baseOpacity, cur.rest)
      clock?.invalidate()
    }
  }, [clock, ref, isPulsing])
}
