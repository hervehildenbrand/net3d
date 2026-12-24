import { fileURLToPath } from 'node:url'
import { build, type Rollup } from 'vite'
import { describe, expect, test, vi, beforeAll } from 'vitest'
import * as lazyScene from './scene/lazySiteScene'
import { preloadSiteScene } from './scene/lazySiteScene'

const sceneImport = vi.hoisted(() => ({ attempts: 0 }))
vi.mock('./scene/SiteScene', () => {
  sceneImport.attempts += 1
  if (sceneImport.attempts === 1) throw new Error('transient chunk failure')
  return { default: () => null }
})

// Hoisted build for chunk analysis
let chunks: Map<string, Rollup.OutputChunk>
let entryChunk: Rollup.OutputChunk | undefined

beforeAll(async () => {
  const result = await build({
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'silent',
    build: { write: false },
  })
  const output = (Array.isArray(result) ? result[0] : result) as Rollup.RollupOutput
  chunks = new Map(
    output.output
      .filter((item): item is Rollup.OutputChunk => item.type === 'chunk')
      .map((chunk) => [chunk.fileName, chunk]),
  )
  entryChunk = [...chunks.values()].find((chunk) => chunk.isEntry)
}, 60_000)

describe('site scene bundle', () => {
  test('test_preload_scene_after_rejection_retries_successful_site_entry', async () => {
    void preloadSiteScene()
    await new Promise((resolve) => setTimeout(resolve, 0))

    await expect(preloadSiteScene()).resolves.toBeDefined()
    expect(sceneImport.attempts).toBe(2)
  })

  test('test_initial_map_without_scene_request_excludes_webgl_modules', async () => {
    expect(entryChunk).toBeDefined()

    const initialChunks = new Set<string>()
    const visit = (chunk: Rollup.OutputChunk) => {
      if (initialChunks.has(chunk.fileName)) return
      initialChunks.add(chunk.fileName)
      for (const imported of chunk.imports) {
        const dependency = chunks.get(imported)
        if (dependency) visit(dependency)
      }
    }
    visit(entryChunk!)

    const initialModules = [...initialChunks].flatMap((fileName) =>
      Object.keys(chunks.get(fileName)!.modules),
    )
    expect(
      initialModules.filter((id) =>
        /node_modules\/(?:three|@react-three\/fiber|@react-three\/drei)\//.test(id),
      ),
    ).toEqual([])
  })

  test('test_initial_map_excludes_site_diagram_modules', async () => {
    expect(entryChunk).toBeDefined()

    const initialChunks = new Set<string>()
    const visit = (chunk: Rollup.OutputChunk) => {
      if (initialChunks.has(chunk.fileName)) return
      initialChunks.add(chunk.fileName)
      for (const imported of chunk.imports) {
        const dependency = chunks.get(imported)
        if (dependency) visit(dependency)
      }
    }
    visit(entryChunk!)

    const initialModules = [...initialChunks].flatMap((fileName) =>
      Object.keys(chunks.get(fileName)!.modules),
    )
    // The entry chunk and its static imports should not include src/diagram/
    expect(
      initialModules.filter((id) => /\/src\/diagram\//.test(id)),
    ).toEqual([])
  })

  test('test_siteDiagram_chunk_excludes_webgl_modules', async () => {
    // Find the chunk containing SiteDiagram.tsx
    const diagramChunk = [...chunks.values()].find((chunk) =>
      Object.keys(chunk.modules).some((id) => /\/src\/diagram\/SiteDiagram\.tsx/.test(id)),
    )
    expect(diagramChunk).toBeDefined()

    // Collect all modules in this chunk and its static imports
    const diagramChunks = new Set<string>()
    const visit = (chunk: Rollup.OutputChunk) => {
      if (diagramChunks.has(chunk.fileName)) return
      diagramChunks.add(chunk.fileName)
      for (const imported of chunk.imports) {
        const dependency = chunks.get(imported)
        if (dependency) visit(dependency)
      }
    }
    visit(diagramChunk!)

    const diagramModules = [...diagramChunks].flatMap((fileName) =>
      Object.keys(chunks.get(fileName)!.modules),
    )

    // The diagram chunk should not include three or @react-three
    expect(
      diagramModules.filter((id) =>
        /node_modules\/(?:three|@react-three\/fiber|@react-three\/drei)\//.test(id),
      ),
    ).toEqual([])
  })

  test('test_siteWorkspace_chunk_excludes_fabricViewModel', () => {
    const workspaceChunk = [...chunks.values()].find((chunk) =>
      Object.keys(chunk.modules).some((id) => /\/src\/components\/SiteWorkspace\.tsx$/.test(id)),
    )
    expect(workspaceChunk).toBeDefined()

    const staticChunks = new Set<string>()
    const visit = (chunk: Rollup.OutputChunk) => {
      if (staticChunks.has(chunk.fileName)) return
      staticChunks.add(chunk.fileName)
      for (const imported of chunk.imports) {
        const dependency = chunks.get(imported)
        if (dependency) visit(dependency)
      }
    }
    visit(workspaceChunk!)

    // Every site entry (3D and PoP included) loads these; the fabric model stays in the diagram chunks
    const modules = [...staticChunks].flatMap((fileName) => Object.keys(chunks.get(fileName)!.modules))
    expect(modules.filter((id) => /\/src\/lib\/(?:fabricPlane|siteDiagramLayout)\.ts$/.test(id))).toEqual([])
  })

  test('test_swimlane_chunk_excludes_splitView', () => {
    const swimlaneChunk = [...chunks.values()].find((chunk) =>
      Object.keys(chunk.modules).some((id) => /\/src\/diagram\/FabricSwimlaneView\.tsx$/.test(id)),
    )
    expect(swimlaneChunk).toBeDefined()
    const staticChunks = new Set<string>()
    const visit = (chunk: Rollup.OutputChunk) => {
      if (staticChunks.has(chunk.fileName)) return
      staticChunks.add(chunk.fileName)
      for (const imported of chunk.imports) {
        const dependency = chunks.get(imported)
        if (dependency) visit(dependency)
      }
    }
    visit(swimlaneChunk!)
    const modules = [...staticChunks].flatMap((fileName) => Object.keys(chunks.get(fileName)!.modules))
    expect(modules.filter((id) => /\/src\/diagram\/FabricSplitView\.tsx$/.test(id))).toEqual([])
  })

  test('test_initial_map_excludes_offInitialPanels_statusDeviceAndEditToolbars', () => {
    expect(entryChunk).toBeDefined()

    const initialChunks = new Set<string>()
    const visit = (chunk: Rollup.OutputChunk) => {
      if (initialChunks.has(chunk.fileName)) return
      initialChunks.add(chunk.fileName)
      for (const imported of chunk.imports) {
        const dependency = chunks.get(imported)
        if (dependency) visit(dependency)
      }
    }
    visit(entryChunk!)

    const initialModules = [...initialChunks].flatMap((fileName) =>
      Object.keys(chunks.get(fileName)!.modules),
    )
    expect(
      initialModules.filter((id) =>
        /\/src\/components\/(?:StatusPage|DevicePanel|SiteLivePanel|RackLivePanel|BgpDetailPanel|LinkDetailPanel|EditToolbar|LogicalEditToolbar|LayersPanel|SiteWorkspace)\.tsx$/.test(
          id,
        ),
      ),
    ).toEqual([])
  })

  test('test_LazyMultiLinkPanel_ownLazyChunk_excludedFromInitialMap', () => {
    expect(lazyScene.LazyMultiLinkPanel).toBeDefined()
    const isPanel = (id: string) => /\/src\/components\/MultiLinkPanel\.tsx$/.test(id)
    expect([...chunks.values()].some((chunk) => Object.keys(chunk.modules).some(isPanel))).toBe(true)

    const initialChunks = new Set<string>()
    const visit = (chunk: Rollup.OutputChunk) => {
      if (initialChunks.has(chunk.fileName)) return
      initialChunks.add(chunk.fileName)
      for (const imported of chunk.imports) {
        const dependency = chunks.get(imported)
        if (dependency) visit(dependency)
      }
    }
    visit(entryChunk!)
    const initialModules = [...initialChunks].flatMap((fileName) => Object.keys(chunks.get(fileName)!.modules))
    expect(initialModules.filter(isPanel)).toEqual([])
  })
})
