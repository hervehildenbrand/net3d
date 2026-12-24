import { describe, expect, test } from 'vitest'
import { LayoutConflictError, conflictMessage, preconditionHeaders, throwIfConflict } from './layoutConflict'

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

describe('preconditionHeaders', () => {
  test('test_preconditionHeaders_base_ifMatchWithQuotedVersion', () => {
    expect(preconditionHeaders('2026-11-14T09:05:00.000Z')).toEqual({ 'If-Match': '"2026-11-14T09:05:00.000Z"' })
  })

  test('test_preconditionHeaders_nothingSaved_ifNoneMatchStar', () => {
    expect(preconditionHeaders(null)).toEqual({ 'If-None-Match': '*' })
  })
})

describe('throwIfConflict', () => {
  test('test_throwIfConflict_412_throwsConflictCarryingCurrentDoc', async () => {
    const current = { updatedAt: '2026-11-14T09:05:00.000Z' }
    const res = new Response(JSON.stringify({ error: 'conflict', current }), { status: 412 })
    const err = await throwIfConflict(res).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(LayoutConflictError)
    expect((err as LayoutConflictError<typeof current>).current).toEqual(current)
  })

  test('test_throwIfConflict_412DeletedOrUnreadable_currentNull', async () => {
    const deleted = new Response(JSON.stringify({ error: 'conflict', current: null }), { status: 412 })
    await expect(throwIfConflict(deleted)).rejects.toMatchObject({ current: null })
    // A proxy answering 412 with HTML still means "not saved, someone else's version"
    await expect(throwIfConflict(new Response('<html>412</html>', { status: 412 }))).rejects.toMatchObject({
      current: null,
    })
  })

  test('test_throwIfConflict_otherStatus_resolves', async () => {
    await expect(throwIfConflict(new Response('', { status: 500 }))).resolves.toBeUndefined()
    await expect(throwIfConflict(new Response('{}', { status: 200 }))).resolves.toBeUndefined()
  })
})

describe('conflictMessage', () => {
  test('test_conflictMessage_saved_namesTheDocAndTheirLocalSaveTime', () => {
    const at = '2026-11-14T09:05:00.000Z'
    expect(conflictMessage('floor plan', { updatedAt: at })).toBe(
      `Someone else saved this floor plan at ${hhmm(at)} since you started editing.`,
    )
  })

  test('test_conflictMessage_deleted_saysTheyDeletedIt', () => {
    expect(conflictMessage('rule set', null)).toBe('Someone else deleted this rule set since you started editing.')
  })
})
