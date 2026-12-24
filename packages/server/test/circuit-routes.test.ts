import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { loadCircuitRouteData, loadCircuitRoutes } from '../src/circuit-routes'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

const file = (content: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'routes-'))
  tempDirs.push(dir)
  const p = join(dir, 'circuit-routes.json')
  writeFileSync(p, content)
  return p
}

const ROUTE = [[52.37, 4.89], [51.5, 6.5], [50.11, 8.68]]

describe('loadCircuitRouteData', () => {
  test('keeps accepted geometry and projects only matching, valid source details', () => {
    const routes = { full: ROUTE, mixed: ROUTE, unknown: ROUTE }
    const full = { pointCount: 3, inferred: [], ambiguous: false }
    const gap = { start: 1, end: 2, kind: 'gap' }
    const p = file(JSON.stringify({
      version: 1,
      routes: { ...routes, invalid: [[0, 0], [1, 1], [91, 2]] },
      sources: {
        full,
        mixed: { ...full, ambiguous: true, inferred: [{ ...gap, note: 'hidden' }], folder: 'hidden' },
        unknown: { ...full, pointCount: 2 },
        invalid: full,
        orphan: full,
      },
    }))
    expect(loadCircuitRouteData(p)).toEqual({
      routes,
      sources: { full, mixed: { ...full, ambiguous: true, inferred: [gap] } },
    })
    expect(loadCircuitRoutes(p)).toEqual(routes)
  })

  test('legacy files have no sources field', () => {
    const routes = { legacy: ROUTE }
    expect(loadCircuitRouteData(file(JSON.stringify({ version: 1, routes })))).toStrictEqual({ routes })
  })

  test('ignores sources when the route map is absent', () => {
    const sources = { orphan: { pointCount: 3, inferred: [], ambiguous: false } }
    expect(loadCircuitRouteData(file(JSON.stringify({ sources })))).toStrictEqual({ routes: {} })
  })

  test('treats circuit IDs as data even when they match object properties', () => {
    const routes = { ['__proto__']: ROUTE }
    const sources = { ['__proto__']: { pointCount: 3, inferred: [], ambiguous: false } }
    const data = loadCircuitRouteData(file(JSON.stringify({ routes, sources })))
    expect(Object.keys(data.routes)).toEqual(['__proto__'])
    expect(Object.keys(data.sources!)).toEqual(['__proto__'])
  })
})

describe('loadCircuitRoutes', () => {
  test('test_loadCircuitRoutes_unsetPath_empty', () => {
    expect(loadCircuitRoutes(undefined)).toEqual({})
  })

  test('test_loadCircuitRoutes_missingFile_empty', () => {
    expect(loadCircuitRoutes('/nonexistent/circuit-routes.json')).toEqual({})
  })

  test('test_loadCircuitRoutes_invalidJson_empty', () => {
    expect(loadCircuitRoutes(file('{not json'))).toEqual({})
  })

  test('test_loadCircuitRoutes_validFile_routesByCid', () => {
    const p = file(JSON.stringify({ version: 1, routes: { 'PAR/AMS/DF-100001': ROUTE } }))
    expect(loadCircuitRoutes(p)).toEqual({ 'PAR/AMS/DF-100001': ROUTE })
  })

  test('test_loadCircuitRoutes_malformedEntries_droppedValidKept', () => {
    const p = file(
      JSON.stringify({
        version: 1,
        routes: {
          ok: ROUTE,
          onePoint: [[52, 4]],
          notArray: 'x',
          badPoint: [[52, 4], [52, 'x']],
          outOfRange: [[52, 4], [95, 4]],
          extraCoord: [[52, 4], [51, 5, 0]],
        },
      }),
    )
    expect(loadCircuitRoutes(p)).toEqual({ ok: ROUTE })
  })
})
