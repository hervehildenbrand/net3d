import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { seedReliabilityHistory, type DemoSeedOptions } from '../src/demo-seed'
import { createReliabilityStore, type StoredLinkMeta } from '../src/reliability-store'

const D = 86_400_000
const NOW = 20_000 * D
const link = (i: number): StoredLinkMeta => ({
  id: `cid:C-${i}`,
  cid: `C-${i}`,
  edgeId: `a${i}~z${i}`,
  siteA: 'A',
  siteZ: 'Z',
  provider: 'P',
  capacityBps: 1e11,
  ends: [
    { device: `a${i}`, port: 'et-0/0/0', site: 'A' },
    { device: `z${i}`, port: 'et-0/0/0', site: 'Z' },
  ],
})

describe('seedReliabilityHistory', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'net3d-demo-seed-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const opts = (): DemoSeedOptions => ({
    links: [link(0), link(1)],
    dir,
    fromMs: NOW - 30 * D,
    toMs: NOW,
    changePoints: () => [NOW - 10 * D, NOW - 9 * D],
    stateAt: (l, t) => (l.cid === 'C-1' && t >= NOW - 10 * D && t < NOW - 9 * D ? 'down' : 'up'),
  })
  const seededLinks = () => createReliabilityStore({ dir }).querySummary('30d', NOW).links

  it('test_seedReliabilityHistory_emptyFolder_shows30ObservedDays', () => {
    expect(seedReliabilityHistory(opts()).links).toBe(2)
    const links = seededLinks()
    expect(links).toHaveLength(2)
    for (const l of links) expect(l.unknownSec).toBeLessThan(600)
  })

  it('test_seedReliabilityHistory_oneDayDown_countsAsOneDayDown', () => {
    seedReliabilityHistory(opts())
    const l = seededLinks().find((x) => x.cid === 'C-1')!
    expect(l.downSec).toBeGreaterThan(0.99 * 86_400)
    expect(l.downSec).toBeLessThan(1.01 * 86_400)
    expect(l.grade).not.toBe('four-nines')
    expect(l.currentState).toBe('up')
    expect(l.flaps).toBe(1)
  })

  it('test_seedReliabilityHistory_done_stateFileAloneHoldsEverything', () => {
    seedReliabilityHistory(opts())
    expect(readdirSync(dir).sort()).toEqual(['state.json', 'transitions.ndjson'])
    expect(readFileSync(join(dir, 'transitions.ndjson'), 'utf8')).toBe('')
  })

  it('test_seedReliabilityHistory_folderWithHistory_refusesUnlessForced', () => {
    seedReliabilityHistory(opts())
    expect(() => seedReliabilityHistory(opts())).toThrow(/already/)
    expect(() => seedReliabilityHistory({ ...opts(), stateAt: () => 'maint', force: true })).not.toThrow()
    for (const l of seededLinks()) expect(l.currentState).toBe('maint')
  })
})
