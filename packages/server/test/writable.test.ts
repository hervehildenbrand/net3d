import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { unwritableDirs } from '../src/writable'

const asRoot = process.getuid?.() === 0

let tmp: string
let ro: string

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'net3d-writable-'))
  ro = join(tmp, 'read-only')
  mkdirSync(ro)
})

afterEach(() => {
  chmodSync(ro, 0o755)
  rmSync(tmp, { recursive: true, force: true })
})

test('test_unwritableDirs_writableAndMissingDirs_reportsNone', () => {
  expect(unwritableDirs([tmp, join(tmp, 'not-there'), join(tmp, 'a', 'b')])).toEqual([])
})

// chmod does not deny root, so this cannot fail for the right reason as root
test.skipIf(asRoot)('test_unwritableDirs_readOnlyDir_isReported', () => {
  chmodSync(ro, 0o555)
  expect(unwritableDirs([tmp, ro, join(ro, 'net3d')])).toEqual([ro, join(ro, 'net3d')])
})
