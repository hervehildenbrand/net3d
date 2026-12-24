import type { FastifyReply } from 'fastify'

export interface InvalidateEvent {
  type: 'invalidate'
  scope: 'site' | 'all'
  site?: string
}

export interface SseClientSession {
  sid: string
  sub: string
  expMs: number
}

interface TrackedClient {
  reply: FastifyReply
  session?: SseClientSession
}

export interface SseBroadcasterOptions {
  /** Optional async check called on heartbeats to evict SSE streams after LDAP group revocation. */
  isAuthorized?: (username: string) => Promise<boolean>
}

/** Fan-out of invalidation events to connected SSE clients. Single-process. */
export class SseBroadcaster {
  private clients = new Map<FastifyReply, TrackedClient>()
  private heartbeat: NodeJS.Timeout
  private closed = false

  constructor(opts?: SseBroadcasterOptions) {
    // comment frames defeat idle timeouts in nginx/vite-proxy between events;
    // also evict expired or revoked authenticated sessions.
    this.heartbeat = setInterval(() => {
      void this.tickHeartbeat(opts?.isAuthorized)
    }, 25_000)
    this.heartbeat.unref?.()
  }

  private endClient(reply: FastifyReply): void {
    this.clients.delete(reply)
    try {
      reply.raw.end?.()
    } catch {
      // ignore already-closed sockets
    }
  }

  private async tickHeartbeat(isAuthorized?: (username: string) => Promise<boolean>): Promise<void> {
    const now = Date.now()
    const users = new Set<string>()
    // Every stream gets its frame first: a slow LDAP must not let proxies time the others out.
    for (const { reply, session } of [...this.clients.values()]) {
      if (session && session.expMs <= now) {
        this.endClient(reply)
        continue
      }
      reply.raw.write(': hb\n\n')
      if (session) users.add(session.sub)
    }
    if (!isAuthorized) return
    await Promise.all(
      [...users].map(async (user) => {
        // Transient LDAP outage: keep existing streams alive until the next tick or expMs.
        if (await isAuthorized(user).catch(() => true)) return
        for (const { reply, session } of [...this.clients.values()]) {
          if (session?.sub === user) this.endClient(reply)
        }
      }),
    )
  }

  get clientCount(): number {
    return this.clients.size
  }

  addClient(reply: FastifyReply, session?: SseClientSession): void {
    this.clients.set(reply, { reply, session })
    if (this.closed) return this.endClient(reply)
    reply.raw.on('close', () => this.clients.delete(reply))
  }

  /** Immediately close all SSE connections belonging to a logged-out session. */
  disconnectSession(sid: string): void {
    for (const client of [...this.clients.values()]) {
      if (client.session?.sid === sid) {
        this.endClient(client.reply)
      }
    }
  }

  broadcast(event: InvalidateEvent): void {
    const frame = `data: ${JSON.stringify(event)}\n\n`
    for (const reply of this.clients.keys()) reply.raw.write(frame)
  }

  /** End every stream, also one that connects from now on: an open one blocks the server's shutdown. */
  close(): void {
    this.closed = true
    clearInterval(this.heartbeat)
    for (const reply of [...this.clients.keys()]) this.endClient(reply)
  }
}
