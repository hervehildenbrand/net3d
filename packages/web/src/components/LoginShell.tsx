import type { ReactNode } from 'react'
import { theme } from '../theme'

type Pt = readonly [number, number]

// A generic drawing, not real topology: nothing about the network is shown before sign-in.
// Coordinates are in the 800x520 SVG viewBox; the left third stays empty for the panel.
/** Data-centre sites, each drawn as a row of three racks. */
export const BACKDROP_SITES: readonly Pt[] = [[430, 150], [585, 108], [722, 178], [492, 296], [650, 318], [560, 440]]
/** Points of presence, drawn as plain dots. */
export const BACKDROP_POPS: readonly Pt[] = [[748, 68], [768, 400], [404, 420]]
/** Backbone links, as index pairs into `[...BACKDROP_SITES, ...BACKDROP_POPS]`. */
export const BACKDROP_LINKS: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [0, 3], [3, 4], [2, 4], [1, 3], [3, 5], [4, 5],
  [6, 1], [6, 2], [7, 4], [7, 5], [8, 3], [8, 5],
]

const POINTS = [...BACKDROP_SITES, ...BACKDROP_POPS]
// One rack in the isometric view: depth, front width and height in SVG units.
const DEPTH = 14
const FRONT = 19
const HEIGHT = 42

const arc = ([x1, y1]: Pt, [x2, y2]: Pt): string =>
  `M${x1},${y1} Q${(x1 + x2) / 2 - (y2 - y1) * 0.16},${(y1 + y2) / 2 + (x2 - x1) * 0.16} ${x2},${y2}`

const points = (pts: Pt[]): string => pts.map((p) => p.join(',')).join(' ')

// indices are checked by LoginShell.test.ts
const LINK_PATHS = BACKDROP_LINKS.map(([a, b]) => arc(POINTS[a]!, POINTS[b]!))

/** One isometric rack whose front-bottom corner sits at (x, y). */
function Rack({ x, y, seed, delay }: { x: number; y: number; seed: number; delay: number }) {
  const front: Pt = [x, y]
  const right: Pt = [x + DEPTH, y - DEPTH / 2]
  const left: Pt = [x - FRONT, y - FRONT / 2]
  const back: Pt = [x + DEPTH - FRONT, y - (DEPTH + FRONT) / 2]
  const up = ([px, py]: Pt): Pt => [px, py - HEIGHT]
  return (
    <g className="login-rise" style={{ animationDelay: `${delay}s` }} stroke="#5f7f9a" strokeWidth={0.6} strokeLinejoin="round">
      <polygon points={points([front, right, up(right), up(front)])} fill="#6f8ea9" />
      <polygon points={points([front, left, up(left), up(front)])} fill={theme.scene.rack} />
      <polygon points={points([up(front), up(right), up(back), up(left)])} fill="#c3d2df" />
      {[1, 2, 3, 4, 5, 6, 7]
        .filter((row) => (row * 3 + seed) % 5 !== 0) // leave a few empty slots, different per rack
        .map((row) => {
          const rowY = y - (row * HEIGHT) / 8 + 2
          return (
            <line
              key={row}
              x1={x - 2.5}
              y1={rowY - 1.25}
              x2={x - FRONT + 2.5}
              y2={rowY - FRONT / 2 + 1.25}
              stroke={theme.scene.rackShell}
              strokeWidth={2.2}
            />
          )
        })}
    </g>
  )
}

/**
 * Pre-login page frame: the animated racks-on-a-map drawing with one floating panel.
 * Layout and animation classes (`login-*`) live in index.html. `busy` speeds the traffic up.
 */
export function LoginShell({ busy = false, children }: { busy?: boolean; children?: ReactNode }) {
  // sites further down the page are closer to the viewer: draw them last
  const sites = BACKDROP_SITES.map((p, i) => ({ p, i })).sort((a, b) => a.p[1] - b.p[1])
  return (
    <div
      className={busy ? 'login-shell login-busy' : 'login-shell'}
      style={{
        position: 'relative',
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        background: theme.map.background,
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
        color: theme.text.primary,
      }}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 800 520"
        preserveAspectRatio="none"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
        fill="none"
        stroke="#e1e7ed"
      >
        {[50, 120, 190, 260, 330, 400, 470].map((y) => (
          <path key={y} d={`M0,${y} Q400,${y - 30} 800,${y}`} vectorEffect="non-scaling-stroke" />
        ))}
        {[40, 140, 240, 340, 440, 540, 640, 740].map((x) => (
          <path key={x} d={`M${x},0 Q${x + 20},260 ${x},520`} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>

      <div className="login-stage">
        <svg aria-hidden="true" className="login-art" viewBox="0 0 800 520">
          {LINK_PATHS.map((d, i) => (
            <path
              key={i}
              className="login-draw"
              style={{ animationDelay: `${(1 + i * 0.06).toFixed(2)}s` }}
              pathLength={1}
              d={d}
              fill="none"
              stroke={theme.map.circuit}
              strokeOpacity={0.45}
              strokeWidth={1.5}
            />
          ))}
          <g className="login-traffic" fill="none" stroke={theme.map.marker.color} strokeWidth={2.5} strokeLinecap="round">
            {LINK_PATHS.map((d, i) => (
              <path key={i} className="login-flow" d={d} />
            ))}
          </g>
          {BACKDROP_POPS.map(([x, y], i) => (
            <circle
              key={i}
              className="login-pop"
              style={{ animationDelay: `${0.9 + i * 0.1}s` }}
              cx={x}
              cy={y}
              r={6}
              fill={theme.map.markerPop.fill}
              stroke={theme.map.markerPop.color}
              strokeWidth={1.5}
            />
          ))}
          {sites.map(({ p: [x, y], i }, order) => {
            const delay = 0.1 + order * 0.13
            return (
              <g key={i}>
                <ellipse
                  className="login-pad"
                  style={{ animationDelay: `${delay}s` }}
                  cx={x}
                  cy={y}
                  rx={52}
                  ry={24}
                  fill="#e6ecf2"
                  stroke={theme.hud.border}
                />
                {[2, 1, 0].map((slot) => (
                  <Rack
                    key={slot}
                    x={x + 22 - slot * (FRONT + 1)}
                    y={y + 12 - (slot * (FRONT + 1)) / 2}
                    seed={i * 2 + slot}
                    delay={delay + 0.12 + (2 - slot) * 0.07}
                  />
                ))}
              </g>
            )
          })}
        </svg>

        <div
          className="login-panel"
          style={{
            boxSizing: 'border-box',
            padding: '26px 26px 22px',
            background: theme.hud.background,
            border: `1px solid ${theme.hud.border}`,
            borderRadius: 8,
            boxShadow: theme.hud.shadow,
          }}
        >
          <h1 style={{ margin: 0, fontFamily: 'ui-monospace, monospace', fontSize: 24, fontWeight: 700, letterSpacing: '0.01em' }}>
            net3d
          </h1>
          {children}
        </div>
      </div>
    </div>
  )
}
