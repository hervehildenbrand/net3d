/**
 * TRUST_PROXY: the proxies whose X-Forwarded-For is believed; undefined keeps buildApp's default.
 * A hop count fails the boot: fastify trusts nobody for a number since 5.12.1 (GHSA-3m5p-2c4r-xxw2),
 * which would silently put all visitors into one rate limit.
 */
export function trustProxyFromEnv(value: string | undefined): string | undefined {
  if (!value) return undefined
  if (/^\s*\d+\s*$/.test(value)) {
    throw new Error(
      'TRUST_PROXY no longer accepts a hop count. Set the address or range of the proxy, or "uniquelocal" for a proxy in another container',
    )
  }
  return value
}
