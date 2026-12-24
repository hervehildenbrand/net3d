import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { SseBroadcaster } from '../src/events'
import type { FastifyReply } from 'fastify'

function fakeReply() {
  const writes: string[] = []
  let ended = false
  const handlers: Record<string, () => void> = {}
  const reply = {
    raw: {
      write: (s: string) => writes.push(s),
      end: () => {
        ended = true
      },
      on: (ev: string, cb: () => void) => {
        handlers[ev] = cb
      },
    },
  } as unknown as FastifyReply
  return { reply, writes, isEnded: () => ended, close: () => handlers['close']?.() }
}

describe('SseBroadcaster', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  test('broadcast writes an SSE data frame to every client', () => {
    const b = new SseBroadcaster()
    const a = fakeReply()
    const c = fakeReply()
    b.addClient(a.reply)
    b.addClient(c.reply)
    b.broadcast({ type: 'invalidate', scope: 'site', site: 'AMS1' })
    const frame = 'data: {"type":"invalidate","scope":"site","site":"AMS1"}\n\n'
    expect(a.writes).toContain(frame)
    expect(c.writes).toContain(frame)
    b.close()
  })

  test('drops a client when its connection closes', () => {
    const b = new SseBroadcaster()
    const a = fakeReply()
    b.addClient(a.reply)
    expect(b.clientCount).toBe(1)
    a.close()
    expect(b.clientCount).toBe(0)
    b.close()
  })

  test('sends heartbeat comments to keep proxies from timing out', () => {
    const b = new SseBroadcaster()
    const a = fakeReply()
    b.addClient(a.reply)
    vi.advanceTimersByTime(30_000)
    expect(a.writes.some((w) => w.startsWith(':'))).toBe(true)
    b.close()
  })

  test('disconnectSession ends matching SSE streams immediately and heartbeat evicts expired sessions', async () => {
    vi.setSystemTime(1_700_000_000_000)
    let authorized = true
    const b = new SseBroadcaster({ isAuthorized: async () => authorized })
    const s1 = fakeReply()
    const s2 = fakeReply()
    const s3 = fakeReply()
    b.addClient(s1.reply, { sid: 'sid-1', sub: 'alice', expMs: 1_700_000_100_000 })
    b.addClient(s2.reply, { sid: 'sid-2', sub: 'bob', expMs: 1_700_000_010_000 })
    b.addClient(s3.reply, { sid: 'sid-3', sub: 'carol', expMs: 1_700_000_100_000 })
    expect(b.clientCount).toBe(3)

    // Logout revokes sid-1 immediately
    b.disconnectSession('sid-1')
    expect(s1.isEnded()).toBe(true)
    expect(b.clientCount).toBe(2)

    // Next heartbeat evicts expired sid-2 and revoked-role sid-3
    authorized = false
    await vi.advanceTimersByTimeAsync(25_000)
    expect(s2.isEnded()).toBe(true)
    expect(s3.isEnded()).toBe(true)
    expect(b.clientCount).toBe(0)
    b.close()
  })

  test('test_heartbeat_slowLdap_writesToAllClientsFirst', async () => {
    const checks: string[] = []
    const b = new SseBroadcaster({
      isAuthorized: (user) => {
        checks.push(user)
        return new Promise(() => {}) // LDAP does not answer
      },
    })
    const tabs = ['alice', 'alice', 'bob'].map((sub, i) => {
      const tab = fakeReply()
      b.addClient(tab.reply, { sid: `sid-${i}`, sub, expMs: Date.now() + 3_600_000 })
      return tab
    })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(tabs.map((t) => t.writes.length)).toEqual([1, 1, 1])
    expect(checks).toEqual(['alice', 'bob']) // one check per user, not per tab, and not one after the other
    b.close()
  })

  test('test_heartbeat_ldapFails_keepsTheStream', async () => {
    const b = new SseBroadcaster({ isAuthorized: async () => { throw new Error('LDAP down') } })
    const tab = fakeReply()
    b.addClient(tab.reply, { sid: 's', sub: 'alice', expMs: Date.now() + 3_600_000 })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(tab.isEnded()).toBe(false)
    b.close()
  })

  test('test_close_endsEveryClient_andLateOnes', () => {
    const b = new SseBroadcaster()
    const early = fakeReply()
    const late = fakeReply()
    b.addClient(early.reply)
    b.close()
    b.addClient(late.reply) // connected while the server was already stopping
    expect([early.isEnded(), late.isEnded(), b.clientCount]).toEqual([true, true, 0])
  })
})
