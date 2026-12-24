/**
 * Writes the link history a demo fed by showcase/telemetry-sim would have recorded, by replaying the
 * simulator's failure timetable through the real reliability store. Demo only: never point it at the
 * history of a net3d that watches a real network.
 */
import { existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import type { LinkReliabilityResponse } from '@net3d/shared'
import { createReliabilityStore, type StoredLinkMeta } from './reliability-store'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

type LinkState = 'up' | 'down' | 'maint'

export interface DemoSeedOptions {
  /** As listed by GET /api/telemetry/reliability */
  links: readonly StoredLinkMeta[]
  stateAt: (link: StoredLinkMeta, tMs: number) => LinkState
  /** Every instant in the range at which some link may change state */
  changePoints: (fromMs: number, toMs: number) => number[]
  fromMs: number
  toMs: number
  dir: string
  /** Replace history already in dir */
  force?: boolean
}

export function seedReliabilityHistory(opts: DemoSeedOptions): { links: number; samples: number } {
  const { links, stateAt, fromMs, toMs, dir } = opts
  const files = ['state.json', 'transitions.ndjson'].map((name) => join(dir, name))
  if (files.some((f) => existsSync(f))) {
    if (!opts.force) throw new Error(`${dir} already holds link history; use --force to replace it`)
    for (const f of files) rmSync(f, { force: true })
  }

  const instants = new Set([fromMs, ...opts.changePoints(fromMs, toMs), toMs])
  for (let t = fromMs; t < toMs; t += HOUR_MS) instants.add(t)

  const store = createReliabilityStore({
    dir,
    gapThresholdMs: toMs - fromMs + 1, // samples are an hour apart here, which is no gap in the data
    onWarn: (msg) => {
      throw new Error(msg)
    },
  })
  for (const t of [...instants].sort((a, b) => a - b)) {
    store.recordSample(links.map((link) => ({ ...link, state: stateAt(link, t), upSince: null })), t)
  }
  store.flush()
  return { links: links.length, samples: instants.size }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'), // pnpm hands its own separator on
    options: {
      from: { type: 'string' },
      out: { type: 'string' },
      days: { type: 'string', default: '30' },
      force: { type: 'boolean', default: false },
    },
  })
  const days = Number(values.days)
  if (!values.from || !values.out || !(days > 0 && days <= 30)) {
    throw new Error('usage: seed:demo-history --from <net3d url> --out <dir> [--days 1..30] [--force]')
  }
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetch(values.from!.replace(/\/+$/, '') + path, { signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
    return (await res.json()) as T
  }

  const { links } = await get<LinkReliabilityResponse>('/api/telemetry/reliability')
  const { circuits } = await get<{ circuits: Record<string, unknown> }>('/api/telemetry/circuits')
  // The simulator's circuitRanks rule. A shorter list would rank, and so fail, other circuits than the simulator.
  const cids = [...new Set(links.flatMap((l) => l.cid ?? []))].sort()
  const expected = Object.keys(circuits).length
  if (!cids.length || cids.length !== expected) {
    throw new Error(`${cids.length} of ${expected} circuits have link data so far; try again in a few minutes`)
  }
  const ranks = new Map(cids.map((cid, rank) => [cid, rank]))

  // The simulator lives outside the server image, so it is loaded only here
  const model = (await import(new URL('../../../showcase/telemetry-sim/model.mjs', import.meta.url).href)) as {
    backboneLinkStateAt: (rank: number, n: number, tMs: number) => LinkState
    backboneChangePoints: (fromMs: number, toMs: number) => number[]
  }
  const dir = resolve(process.env.INIT_CWD ?? '.', values.out) // pnpm runs this in packages/server
  const toMs = Date.now()
  const done = seedReliabilityHistory({
    links,
    stateAt: (link, t) => (link.cid === null ? 'up' : model.backboneLinkStateAt(ranks.get(link.cid)!, ranks.size, t)),
    changePoints: model.backboneChangePoints,
    fromMs: toMs - days * DAY_MS,
    toMs,
    dir,
    force: values.force,
  })
  console.log(`${done.links} links, ${done.samples} samples over ${days} days written to ${join(dir, 'state.json')}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
}
