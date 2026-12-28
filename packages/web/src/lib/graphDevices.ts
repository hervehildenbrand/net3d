import type { GraphDevice } from '@net3d/shared'

/**
 * The logical diagram's device list: site devices first, then index devices; an entry
 * whose id or name is already taken is skipped. The diagram keys devices by name, so a
 * same-named device of another inventory must never replace the open site's own.
 */
export function mergeGraphDevices(siteDevices: readonly GraphDevice[], indexDevices: readonly GraphDevice[]): GraphDevice[] {
  const ids = new Set<string>()
  const names = new Set<string>()
  const result: GraphDevice[] = []
  for (const d of [...siteDevices, ...indexDevices]) {
    if (ids.has(d.id) || names.has(d.name)) continue
    ids.add(d.id)
    names.add(d.name)
    result.push(d)
  }
  return result
}
