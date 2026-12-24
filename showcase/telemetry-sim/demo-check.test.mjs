// node --test showcase/telemetry-sim/demo-check.test.mjs
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('./demo-check.mjs', import.meta.url))

/** Run the check against a stand-in that answers `{ backend }` on every path and records what was asked. */
async function run(args, backend = 'netbox') {
  const paths = []
  const server = createServer((req, res) => {
    paths.push(req.url)
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ backend }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const result = await new Promise((resolve) =>
    execFile(process.execPath, [SCRIPT, url, ...args], (err, stdout, stderr) =>
      resolve({ code: err ? err.code : 0, stdout, stderr }),
    ),
  )
  server.closeAllConnections()
  server.close()
  return { ...result, paths }
}

test('test_demoCheck_noPrefix_asksUnderApiWithoutASourceCheck', async () => {
  const { stdout, paths, code } = await run([])
  assert.ok(paths.length > 0)
  assert.deepEqual(paths.filter((p) => !p.startsWith('/api/')), [])
  assert.doesNotMatch(stdout, /source/)
  assert.match(stdout, /DEMO_CHECK_FAIL: 19 of 19/)
  assert.equal(code, 1)
})

test('test_demoCheck_infrahubPrefix_replacesTheLeadingApiOfEveryPath', async () => {
  const { stdout, paths } = await run(['--seeded', '--prefix', '/api-infrahub'], 'infrahub')
  assert.ok(paths.length > 0)
  assert.deepEqual(paths.filter((p) => !p.startsWith('/api-infrahub/')), [])
  assert.match(stdout, /of 21$/m)
})

test('test_demoCheck_infrahubPrefix_sourceCheckPassesOnlyOnInfrahub', async () => {
  assert.match((await run(['--prefix', '/api-infrahub'], 'infrahub')).stdout, /^PASS source$/m)
  assert.match((await run(['--prefix', '/api-infrahub'], 'netbox')).stdout, /^FAIL source: backend netbox$/m)
})

test('test_demoCheck_prefixWithoutAValue_printsUsageAndExits2', async () => {
  const { code, stderr, paths } = await run(['--prefix'])
  assert.equal(code, 2)
  assert.match(stderr, /usage/)
  assert.deepEqual(paths, [])
})
