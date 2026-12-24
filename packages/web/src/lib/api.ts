import { getAuthEpoch, notifyAuthEvent } from './authEvents'

/** The two source-of-truth backends net3d can read from. */
export type Backend = 'netbox' | 'infrahub'

/**
 * API path prefix per backend. Each backend is served by its own server
 * instance behind a different prefix (vite proxy in dev, nginx in prod):
 * NetBox at `/api`, Infrahub at `/api-infrahub` (rewritten to `/api` upstream).
 * The UI switch flips which prefix the data hooks call.
 */
export const API_PREFIX: Record<Backend, string> = {
  netbox: '/api',
  infrahub: '/api-infrahub',
}

/** The inventory system's product name, as shown on screen. */
export function sourceName(backend: Backend): 'NetBox' | 'Infrahub' {
  return backend === 'infrahub' ? 'Infrahub' : 'NetBox'
}

/** Build an API URL for `backend`. `path` is the route after `/api`, e.g. `/sites`. */
export function apiUrl(backend: Backend, path: string): string {
  return `${API_PREFIX[backend]}${path}`
}

/**
 * Same-origin API fetch wrapper that notifies the AuthGate whenever a session
 * expires (`401`) or LDAP access is revoked (`403 access_denied`).
 * Captures the auth epoch before issuing `fetch` so slow responses from a prior
 * session never log out a newly authenticated user, and awaits `403` JSON inspection
 * before returning so callers never race the lockout transition.
 */
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const reqEpoch = getAuthEpoch()
  const res = init === undefined ? await fetch(input) : await fetch(input, init)
  if (res.status === 401) {
    notifyAuthEvent('unauthorized', reqEpoch)
  } else if (res.status === 403 && typeof res.clone === 'function') {
    try {
      const body = (await res.clone().json()) as unknown
      if (body && typeof body === 'object' && (body as { error?: unknown }).error === 'access_denied') {
        notifyAuthEvent('access_denied', reqEpoch)
      }
    } catch {
      // non-JSON 403 (e.g. proxy error) — not an access_denied lockout
    }
  }
  return res
}
