import { describe, expect, test } from 'vitest'
import {
  RESERVED_SOURCE_KEYS,
  createSoTClient,
  getSoTConfigFromEnv,
  parseSourcesJson,
  sourceChecks,
  sourcesCacheIdentity,
  usesComposite,
} from '../../src/sot/factory'
import { NapalmUnreachableError } from '../../src/sot/errors'

const two = JSON.stringify([
  { key: 'main', backend: 'netbox', url: 'http://nb/', token: ' t1 ' },
  { key: 'lab', backend: 'infrahub', url: 'http://ih', token: 't2', branch: 'dev', tlsVerify: false, sites: ['LAB1'] },
])

describe('parseSourcesJson', () => {
  test('test_parseSourcesJson_unset_returnsEmptyList', () => {
    expect(parseSourcesJson(undefined)).toEqual([])
    expect(parseSourcesJson('  ')).toEqual([])
  })
  test('test_parseSourcesJson_twoSources_keepsOrderAndAppliesDefaults', () => {
    expect(parseSourcesJson(two)).toEqual([
      { key: 'main', backend: 'netbox', url: 'http://nb', token: 't1', tlsVerify: true, branch: 'main' },
      { key: 'lab', backend: 'infrahub', url: 'http://ih', token: 't2', tlsVerify: false, branch: 'dev', sites: ['LAB1'] },
    ])
  })
  test('test_parseSourcesJson_disabledEntry_isSkipped', () => {
    const raw = JSON.stringify([
      { key: 'a', backend: 'netbox', url: 'http://a', token: 't', enabled: false },
      { key: 'b', backend: 'netbox', url: 'http://b', token: 't' },
    ])
    expect(parseSourcesJson(raw).map((s) => s.key)).toEqual(['b'])
  })
  test.each([
    ['notJson', '{', /must be valid JSON/],
    ['notAnArray', '{"main":{}}', /must be a JSON array/],
    ['empty', '[]', /at least one enabled source/],
    ['allDisabled', '[{"key":"a","backend":"netbox","url":"http://a","token":"t","enabled":false}]', /at least one enabled source/],
    ['entryNotAnObject', '["main"]', /source #1/],
    ['badKey', '[{"key":"a b","backend":"netbox","url":"http://a","token":"t"}]', /source #1/],
    ['reservedKey', '[{"key":"site","backend":"netbox","url":"http://a","token":"t"}]', /source #1/],
    ['reservedKeyUpperCase', '[{"key":"SITE","backend":"netbox","url":"http://a","token":"t"}]', /source #1/],
    ['badBackend', '[{"key":"a","backend":"other","url":"http://a","token":"t"}]', /source #1/],
    ['emptyUrl', '[{"key":"a","backend":"netbox","url":"","token":"t"}]', /source #1/],
    ['blankToken', '[{"key":"a","backend":"netbox","url":"http://a","token":"  "}]', /source #1/],
    ['sitesNotAList', '[{"key":"a","backend":"netbox","url":"http://a","token":"t","sites":"DC1"}]', /source #1/],
    ['sitesWithAnEmptyName', '[{"key":"a","backend":"netbox","url":"http://a","token":"t","sites":["DC1",""]}]', /source #1/],
    [
      'keysDifferOnlyByCase',
      '[{"key":"Lab","backend":"netbox","url":"http://a","token":"t"},{"key":"lab","backend":"netbox","url":"http://b","token":"t"}]',
      /source #2/,
    ],
  ])('test_parseSourcesJson_%s_throws', (_label, raw, re) => {
    expect(() => parseSourcesJson(raw)).toThrow(re)
  })
  test('test_parseSourcesJson_error_neverShowsTheToken', () => {
    let message = ''
    try {
      parseSourcesJson('[{"key":"a","backend":"netbox","url":"","token":"s3cret-token"}]')
    } catch (err) {
      message = (err as Error).message
    }
    expect(message).toMatch(/source #1/)
    expect(message).not.toContain('s3cret-token')
  })
  test('test_parseSourcesJson_notJson_neverShowsTheRawSetting', () => {
    let message = ''
    try {
      parseSourcesJson('[{"token":"s3cret-token"')
    } catch (err) {
      message = (err as Error).message
    }
    expect(message).toBe('SOT_SOURCES_JSON must be valid JSON')
  })
  test('test_RESERVED_SOURCE_KEYS_holdsExactlyTheIdPrefixesInUse', () => {
    expect([...RESERVED_SOURCE_KEYS].sort()).toEqual(
      ['bgp', 'cid', 'circuit', 'desc', 'device', 'ext', 'igp', 'lldp', 'pair', 'port', 'site'],
    )
  })
  test('test_usesComposite_cases', () => {
    const [main, lab] = parseSourcesJson(two)
    expect(usesComposite([])).toBe(false)
    expect(usesComposite([main!])).toBe(false)
    expect(usesComposite([lab!])).toBe(true) // one source with a sites list
    expect(usesComposite([main!, lab!])).toBe(true)
  })
})

describe('getSoTConfigFromEnv', () => {
  test('test_getSoTConfigFromEnv_sourceList_firstSourceFillsLegacyBlock', () => {
    const cfg = getSoTConfigFromEnv({ SOT_BACKEND: 'infrahub', SOT_SOURCES_JSON: two })
    expect(cfg.backend).toBe('netbox')
    expect(cfg.netbox).toEqual({ url: 'http://nb', token: 't1', tlsVerify: true })
    expect(cfg.sources).toHaveLength(2)
  })
  test('test_getSoTConfigFromEnv_sourceListStartingWithInfrahub_fillsTheInfrahubBlock', () => {
    const one = JSON.stringify([{ key: 'lab', backend: 'infrahub', url: 'http://ih', token: 'k', branch: 'dev' }])
    const cfg = getSoTConfigFromEnv({ SOT_BACKEND: 'mystery', SOT_SOURCES_JSON: one })
    expect(cfg.backend).toBe('infrahub')
    expect(cfg.infrahub).toEqual({ url: 'http://ih', token: 'k', branch: 'dev', tlsVerify: true })
  })
  test('test_getSoTConfigFromEnv_noSourceList_sourcesIsEmpty', () => {
    expect(getSoTConfigFromEnv({ NETBOX_URL: 'http://nb', NETBOX_TOKEN: 't' }).sources).toEqual([])
  })

  test('test_getSoTConfigFromEnv_topology_timeout_defaults_to_120_seconds', () => {
    expect(getSoTConfigFromEnv({}).topologyTimeoutMs).toBe(120_000)
  })

  test('test_getSoTConfigFromEnv_valid_topology_timeout_uses_override', () => {
    expect(getSoTConfigFromEnv({ TOPOLOGY_TIMEOUT_MS: '2500' }).topologyTimeoutMs).toBe(2_500)
  })

  test.each(['0', '-1', '1.5', 'abc', '2147483648'])(
    'test_getSoTConfigFromEnv_invalid_topology_timeout_%s_throws',
    (value) => {
      expect(() => getSoTConfigFromEnv({ TOPOLOGY_TIMEOUT_MS: value })).toThrow(/TOPOLOGY_TIMEOUT_MS/)
    },
  )

  test('defaults to the netbox backend when SOT_BACKEND is unset', () => {
    const cfg = getSoTConfigFromEnv({ NETBOX_URL: 'http://nb', NETBOX_TOKEN: 't' })
    expect(cfg.backend).toBe('netbox')
    expect(cfg.netbox.url).toBe('http://nb')
    expect(cfg.netbox.token).toBe('t')
  })

  test('selects infrahub and reads its connection vars', () => {
    const cfg = getSoTConfigFromEnv({
      SOT_BACKEND: 'infrahub',
      INFRAHUB_URL: 'http://ih:8000',
      INFRAHUB_TOKEN: 'k',
    })
    expect(cfg.backend).toBe('infrahub')
    expect(cfg.infrahub.url).toBe('http://ih:8000')
    expect(cfg.infrahub.token).toBe('k')
    expect(cfg.infrahub.branch).toBe('main')
  })

  test('reads the INFRAHUB_BRANCH override', () => {
    const cfg = getSoTConfigFromEnv({ SOT_BACKEND: 'infrahub', INFRAHUB_BRANCH: 'staging' })
    expect(cfg.infrahub.branch).toBe('staging')
  })

  test('tlsVerify defaults true and is false only on the literal "false"', () => {
    expect(getSoTConfigFromEnv({}).netbox.tlsVerify).toBe(true)
    expect(getSoTConfigFromEnv({ NETBOX_TLS_VERIFY: 'false' }).netbox.tlsVerify).toBe(false)
    expect(getSoTConfigFromEnv({ INFRAHUB_TLS_VERIFY: 'false' }).infrahub.tlsVerify).toBe(false)
  })

  test('throws on an unrecognized SOT_BACKEND', () => {
    expect(() => getSoTConfigFromEnv({ SOT_BACKEND: 'mystery' })).toThrow(/SOT_BACKEND/)
  })
})

describe('createSoTClient', () => {
  test('test_createSoTClient_twoSources_buildsTheMergedClient', async () => {
    const client = createSoTClient(getSoTConfigFromEnv({ SOT_SOURCES_JSON: two }))
    await expect(client.napalm('nope:1', 'get_facts')).rejects.toBeInstanceOf(NapalmUnreachableError)
    await expect(client.napalm('nope:1', 'get_facts')).rejects.toThrow('unknown source')
  })

  test('test_createSoTClient_oneSourceWithoutSites_isThePlainClient', async () => {
    const one = JSON.stringify([{ key: 'main', backend: 'infrahub', url: 'http://ih', token: 'k' }])
    const status = await createSoTClient(getSoTConfigFromEnv({ SOT_SOURCES_JSON: one })).getStatus()
    expect(status.backend).toBe('infrahub')
    expect(status.sources).toBeUndefined()
  })

  test('test_createSoTClient_oneSourceWithASitesList_isTheMergedClient', async () => {
    const one = JSON.stringify([{ key: 'lab', backend: 'infrahub', url: 'http://ih', token: 'k', sites: ['LAB1'] }])
    const status = await createSoTClient(getSoTConfigFromEnv({ SOT_SOURCES_JSON: one })).getStatus()
    expect(status.sources?.map((s) => [s.key, s.backend])).toEqual([['lab', 'infrahub']])
  })

  test('builds a NetBox client when configured for netbox', () => {
    const client = createSoTClient(getSoTConfigFromEnv({ NETBOX_URL: 'http://nb', NETBOX_TOKEN: 't' }))
    expect(typeof client.getSites).toBe('function')
    expect(typeof client.getStatus).toBe('function')
  })

  test('throws a clear error when netbox url/token are missing', () => {
    expect(() => createSoTClient(getSoTConfigFromEnv({ SOT_BACKEND: 'netbox' }))).toThrow(/NETBOX_URL/)
  })

  test('builds an Infrahub client that reports the infrahub backend', async () => {
    const client = createSoTClient(
      getSoTConfigFromEnv({ SOT_BACKEND: 'infrahub', INFRAHUB_URL: 'http://ih', INFRAHUB_TOKEN: 'k' }),
    )
    expect((await client.getStatus()).backend).toBe('infrahub')
  })

  test('throws a clear error when infrahub url/token are missing', () => {
    expect(() => createSoTClient(getSoTConfigFromEnv({ SOT_BACKEND: 'infrahub' }))).toThrow(/INFRAHUB_URL/)
  })

  test('Infrahub has no live device queries: napalm rejects as unreachable', async () => {
    const client = createSoTClient(
      getSoTConfigFromEnv({ SOT_BACKEND: 'infrahub', INFRAHUB_URL: 'http://ih', INFRAHUB_TOKEN: 'k' }),
    )
    await expect(client.napalm('1', 'get_facts')).rejects.toBeInstanceOf(NapalmUnreachableError)
  })
})

describe('sourcesCacheIdentity', () => {
  test('test_sourcesCacheIdentity_tokenChange_keepsTheIdentity', () => {
    const a = parseSourcesJson(two)
    const b = a.map((s) => ({ ...s, token: 'other' }))
    expect(sourcesCacheIdentity(b)).toBe(sourcesCacheIdentity(a))
    expect(sourcesCacheIdentity(a)).not.toContain('t1')
  })
  test('test_sourcesCacheIdentity_orderOrSiteListChange_changesTheIdentity', () => {
    const a = parseSourcesJson(two)
    expect(sourcesCacheIdentity([a[1]!, a[0]!])).not.toBe(sourcesCacheIdentity(a))
    expect(sourcesCacheIdentity([a[0]!, { ...a[1]!, sites: ['LAB2'] }])).not.toBe(sourcesCacheIdentity(a))
  })
  test('test_sourcesCacheIdentity_siteListOrder_doesNotMatter', () => {
    const [main, lab] = parseSourcesJson(two)
    expect(sourcesCacheIdentity([main!, { ...lab!, sites: ['B', 'A'] }])).toBe(
      sourcesCacheIdentity([main!, { ...lab!, sites: ['A', 'B'] }]),
    )
  })
  test('test_sourcesCacheIdentity_plainSingleSource_isUndefined', () => {
    expect(sourcesCacheIdentity([parseSourcesJson(two)[0]!])).toBeUndefined()
    expect(sourcesCacheIdentity([])).toBeUndefined()
  })
})

describe('sourceChecks', () => {
  const answering = (async (url: string | URL) =>
    String(url).includes('/graphql')
      ? Response.json({ data: { InfrahubInfo: { version: '1.3' } } })
      : Response.json({ 'netbox-version': '4.2', plugins: {} })) as unknown as typeof fetch
  const refusing = (async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
  }) as unknown as typeof fetch

  test('test_sourceChecks_answeringSources_describeEachSourceByKind', async () => {
    const checks = sourceChecks(parseSourcesJson(two), answering)
    expect(checks.map((c) => c.key)).toEqual(['main', 'lab'])
    expect(await checks[0]!.check()).toBe('NetBox 4.2, NAPALM not installed')
    expect(await checks[1]!.check()).toBe('Infrahub 1.3 (branch dev)')
  })
  test('test_sourceChecks_netboxRefusing_rejectsWithoutTheTokenOrTheAddress', async () => {
    const [main] = sourceChecks(parseSourcesJson(two), refusing)
    const err = await main!.check().then(
      () => null,
      (e: Error) => e,
    )
    expect(err?.message).toMatch(/refused/)
    expect(err?.message).not.toContain('t1')
    expect(err?.message).not.toContain('http://nb')
  })
})
