import { accessSync, constants } from 'node:fs'
import { dirname, resolve } from 'node:path'

/**
 * Return the directories from `dirs` that cannot be written by this process.
 * For missing paths, check the nearest existing ancestor so a missing subfolder
 * under a read-only mount is still reported.
 */
export function unwritableDirs(dirs: readonly string[]): string[] {
  const unwritable: string[] = []
  for (const dir of dirs) {
    let current = resolve(dir)
    for (;;) {
      try {
        accessSync(current, constants.W_OK)
        break
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          unwritable.push(dir)
          break
        }
        const parent = dirname(current)
        if (parent === current) {
          break
        }
        current = parent
      }
    }
  }
  return unwritable
}
