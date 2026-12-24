export type AuthEvent = 'unauthorized' | 'access_denied'

type Listener = (event: AuthEvent, epoch: number) => void

const listeners = new Set<Listener>()
let authEpoch = 0

/** Current session epoch; bumped on login, logout, and lockout so stale responses are ignored. */
export function getAuthEpoch(): number {
  return authEpoch
}

/** Advance the session epoch and return the new value. */
export function bumpAuthEpoch(): number {
  authEpoch += 1
  return authEpoch
}

/** Subscribe to mid-session auth failures detected on API responses. */
export function onAuthEvent(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Notify subscribers that an API response indicated session expiry or group revocation. */
export function notifyAuthEvent(event: AuthEvent, epoch = authEpoch): void {
  for (const listener of listeners) {
    listener(event, epoch)
  }
}
