import { sourceName, type Backend } from './lib/api'

// Turn a raw query error from the data hooks into an actionable HUD line.
// The proxy answers 502 when it cannot reach the inventory (see server app.ts); a
// failed fetch means the net3d server itself is unreachable.
export function connectionErrorMessage(error: unknown, backend: Backend = 'netbox'): string {
  const detail = error instanceof Error ? error.message : String(error)
  if (/HTTP 502/.test(detail)) {
    const env = backend === 'infrahub' ? 'INFRAHUB_URL / INFRAHUB_TOKEN' : 'NETBOX_URL / NETBOX_TOKEN'
    return `Can’t reach ${sourceName(backend)} — check the net3d server logs and your .env (${env}).`
  }
  if (/failed to fetch|networkerror|fetch failed/i.test(detail)) {
    return 'Can’t reach the net3d server — is it running on the API port?'
  }
  return `Couldn’t load sites: ${detail}`
}
