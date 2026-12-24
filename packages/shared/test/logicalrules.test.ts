import { describe, expect, test } from 'vitest'
import {
  LOGICAL_RULES_VERSION,
  MAX_LOGICAL_ROWS,
  MAX_ROW_LABEL,
  MAX_ROLE_RULES,
  BUILTIN_ROW_IDS,
  RESERVED_ROW_IDS,
  DEFAULT_ROWS,
  validateLogicalRules,
  asLogicalRules,
  type LogicalRulesInput,
  type LogicalRules,
} from '../src/logicalrules'

describe('validateLogicalRules', () => {
  test('test_validateLogicalRules_defaultRowsNoRoles_null', () => {
    const input: LogicalRulesInput = { rows: DEFAULT_ROWS, roles: {} }
    expect(validateLogicalRules(input)).toBeNull()
  })

  test('test_validateLogicalRules_documentAtEveryLimit_null', () => {
    // Exactly at each cap: 12 rows, a 24-character label, a 32-character row id
    const rows = [
      ...DEFAULT_ROWS,
      { id: 'r'.repeat(32), label: 'x'.repeat(24) },
      ...Array.from({ length: 9 }, (_, i) => ({ id: `row-${i}`, label: `row ${i}` })),
    ]
    expect(rows).toHaveLength(12)
    expect(validateLogicalRules({ rows, roles: { switch_leaf: 'r'.repeat(32) } })).toBeNull()
  })

  test.each([
    ['zero-width space', '\u200B'],
    ['word joiner', '\u2060'],
    ['soft hyphen', '\u00AD'],
    ['left-to-right mark', '\u200E'],
    ['no-break space only', '\u00A0'],
    ['newline inside', 'border\nleafs'],
    ['right-to-left override', '\u202Eborder'],
  ])('test_validateLogicalRules_labelInvisibleOrControl_error (%s)', (_what, label) => {
    const rows = [...DEFAULT_ROWS, { id: 'x', label }]
    expect(validateLogicalRules({ rows, roles: {} })).toMatch(/row\.label/)
  })

  test.each(['border leafs', 'cœur réseau', '漢字', '-', 'DMZ 1'])(
    'test_validateLogicalRules_labelVisible_null (%s)',
    label => {
      const rows = [...DEFAULT_ROWS, { id: 'x', label }]
      expect(validateLogicalRules({ rows, roles: {} })).toBeNull()
    },
  )

  test('test_validateLogicalRules_customRowsRolesAndEchoedStamps_null', () => {
    const input = {
      rows: [
        { id: 'core', label: 'core' },
        { id: 'spine', label: 'spines' },
        { id: 'border', label: 'border leafs' },
      ],
      roles: { switch_border_leaf: 'border', firewall_dmz: 'rack' },
      version: 999, // ignored
      updatedAt: '1999-01-01', // ignored
    }
    expect(validateLogicalRules(input)).toBeNull()
  })

  test('test_validateLogicalRules_notAPlainObject_error', () => {
    expect(validateLogicalRules(null)).toMatch(/object/)
    expect(validateLogicalRules([])).toMatch(/object/)
    expect(validateLogicalRules('x')).toMatch(/object/)
  })

  test('test_validateLogicalRules_unknownTopLevelProperty_error', () => {
    const input = {
      rows: DEFAULT_ROWS,
      roles: {},
      extra: true,
    }
    expect(validateLogicalRules(input)).toMatch(/unknown property.*extra/)
  })

  test('test_validateLogicalRules_rowsNotArrayOrOver12_error', () => {
    expect(validateLogicalRules({ rows: 'x', roles: {} })).toMatch(/rows must be an array/)
    const over12 = Array.from({ length: 13 }, (_, i) => ({
      id: i < 2 ? BUILTIN_ROW_IDS[i] : `row-${i}`,
      label: `row ${i}`,
    }))
    expect(validateLogicalRules({ rows: over12, roles: {} })).toMatch(/at most 12/)
  })

  test.each([
    ['', 'empty'],
    ['Core', 'uppercase'],
    ['a b', 'space'],
    ['-x', 'leading dash'],
    ['a'.repeat(33), '33 characters'],
    [42, 'number'],
    ['peer', 'reserved: peer'],
    ['rack', 'reserved: rack'],
    ['count', 'reserved: count'],
    ['default', 'reserved: default'],
  ])('test_validateLogicalRules_badRowId_error (%s: %s)', (id, _desc) => {
    const input = {
      rows: [
        { id: 'core', label: 'core' },
        { id: 'spine', label: 'spines' },
        { id, label: 'bad' },
      ],
      roles: {},
    }
    expect(validateLogicalRules(input)).not.toBeNull()
  })

  test('test_validateLogicalRules_duplicateRowId_error', () => {
    const input = {
      rows: [
        { id: 'core', label: 'core' },
        { id: 'spine', label: 'spines' },
        { id: 'core', label: 'duplicate' },
      ],
      roles: {},
    }
    expect(validateLogicalRules(input)).toMatch(/duplicate.*core/)
  })

  test('test_validateLogicalRules_labelBlankTooLongOrNotString_error', () => {
    const baseRows = () => [
      { id: 'core', label: 'core' },
      { id: 'spine', label: 'spines' },
    ]

    // blank
    expect(
      validateLogicalRules({
        rows: [...baseRows(), { id: 'row-1', label: '   ' }],
        roles: {},
      })
    ).toMatch(/label/)

    // too long
    expect(
      validateLogicalRules({
        rows: [...baseRows(), { id: 'row-1', label: 'x'.repeat(MAX_ROW_LABEL + 1) }],
        roles: {},
      })
    ).toMatch(/label/)

    // not string
    expect(
      validateLogicalRules({
        rows: [...baseRows(), { id: 'row-1', label: 123 }],
        roles: {},
      })
    ).toMatch(/label/)
  })

  test('test_validateLogicalRules_rowWithExtraProperty_error', () => {
    const input = {
      rows: [
        { id: 'core', label: 'core', extra: true },
        { id: 'spine', label: 'spines' },
      ],
      roles: {},
    }
    expect(validateLogicalRules(input)).toMatch(/exactly/)
  })

  test('test_validateLogicalRules_builtinRowMissing_error', () => {
    // missing core
    expect(
      validateLogicalRules({
        rows: [{ id: 'spine', label: 'spines' }],
        roles: {},
      })
    ).toMatch(/core.*missing/)

    // missing spine
    expect(
      validateLogicalRules({
        rows: [{ id: 'core', label: 'core' }],
        roles: {},
      })
    ).toMatch(/spine.*missing/)
  })

  test('test_validateLogicalRules_rolesNotPlainObject_error', () => {
    expect(validateLogicalRules({ rows: DEFAULT_ROWS, roles: [] })).toMatch(/roles must be an object/)
    expect(validateLogicalRules({ rows: DEFAULT_ROWS, roles: null })).toMatch(/roles must be an object/)
  })

  test('test_validateLogicalRules_roleTargetNotRowRackOrCount_error', () => {
    // unknown row id
    expect(
      validateLogicalRules({
        rows: DEFAULT_ROWS,
        roles: { switch_leaf: 'unknown' },
      })
    ).toMatch(/row id.*rack.*count/)

    // non-string
    expect(
      validateLogicalRules({
        rows: DEFAULT_ROWS,
        roles: { switch_leaf: 123 },
      })
    ).toMatch(/row id.*rack.*count/)
  })

  test('test_validateLogicalRules_roleKeyEmptyTooLongOrProto_error', () => {
    // empty
    expect(
      validateLogicalRules({
        rows: DEFAULT_ROWS,
        roles: { '': 'rack' },
      })
    ).toMatch(/role names/)

    // too long (101 characters)
    expect(
      validateLogicalRules({
        rows: DEFAULT_ROWS,
        roles: { ['x'.repeat(101)]: 'rack' },
      })
    ).toMatch(/role names/)

    // __proto__
    const protoRoles = JSON.parse('{"__proto__":"rack"}')
    expect(
      validateLogicalRules({
        rows: DEFAULT_ROWS,
        roles: protoRoles,
      })
    ).toMatch(/role names/)
  })

  test('test_validateLogicalRules_over300Roles_error', () => {
    const roles: Record<string, string> = {}
    for (let i = 0; i <= MAX_ROLE_RULES; i++) {
      roles[`role_${i}`] = 'rack'
    }
    expect(validateLogicalRules({ rows: DEFAULT_ROWS, roles })).toMatch(/at most 300/)
  })

  test('test_validateLogicalRules_maximalAsciiDocument_under64KiB', () => {
    // 300 roles with 100-character names
    const roles: Record<string, string> = {}
    for (let i = 0; i < MAX_ROLE_RULES; i++) {
      const name = `role_${'x'.repeat(95 - i.toString().length)}${i}`
      roles[name] = 'rack'
    }
    const doc = { rows: DEFAULT_ROWS, roles }
    expect(validateLogicalRules(doc)).toBeNull()
    // Verify it fits under 64 KiB
    const size = new TextEncoder().encode(JSON.stringify(doc)).length
    expect(size).toBeLessThan(65536)
  })
})

describe('asLogicalRules', () => {
  test('test_asLogicalRules_validCurrentDocument_returnsIt', () => {
    const doc: LogicalRules = {
      version: LOGICAL_RULES_VERSION,
      updatedAt: '2026-10-08T12:00:00Z',
      rows: DEFAULT_ROWS,
      roles: { switch_leaf: 'rack' },
    }
    const result = asLogicalRules(doc)
    expect(result).toEqual(doc)
    expect(result).toBe(doc) // same object identity
  })

  test('test_asLogicalRules_wrongVersionMissingStampOrInvalid_null', () => {
    // wrong version
    expect(
      asLogicalRules({
        version: 999,
        updatedAt: '2026-10-08T12:00:00Z',
        rows: DEFAULT_ROWS,
        roles: {},
      })
    ).toBeNull()

    // missing updatedAt
    expect(
      asLogicalRules({
        version: LOGICAL_RULES_VERSION,
        rows: DEFAULT_ROWS,
        roles: {},
      })
    ).toBeNull()

    // updatedAt not a string
    expect(
      asLogicalRules({
        version: LOGICAL_RULES_VERSION,
        updatedAt: 123,
        rows: DEFAULT_ROWS,
        roles: {},
      })
    ).toBeNull()

    // invalid structure (no stamp, rejected by version check)
    expect(asLogicalRules({ rows: 'invalid', roles: {} })).toBeNull()

    // invalid role target WITH correct stamps - only the validator can reject this
    expect(
      asLogicalRules({
        version: LOGICAL_RULES_VERSION,
        updatedAt: '2026-10-08T12:00:00Z',
        rows: DEFAULT_ROWS,
        roles: { switch_leaf: 'gone' },
      })
    ).toBeNull()

    // invalid row shape WITH correct stamps - only the validator can reject this
    expect(
      asLogicalRules({
        version: LOGICAL_RULES_VERSION,
        updatedAt: '2026-10-08T12:00:00Z',
        rows: [{ id: 1, label: 'x' }],
        roles: {},
      })
    ).toBeNull()
  })
})
