import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query'
import { asLogicalRules, type LogicalRules, type LogicalRulesInput } from '@net3d/shared'
import { preconditionHeaders, throwIfConflict } from '../lib/layoutConflict'
import { apiFetch } from '../lib/api'

/**
 * The logical layout is ONE document of role rules for every site and both
 * backends. Like floor plans it is ALWAYS served via the `/api` prefix (never
 * apiUrl(backend)), so in the dual-backend deploy only the NetBox app instance
 * stores it and only one proxy location has to allow writes.
 */
const LOGICAL_LAYOUT_URL = '/api/logical-layout'

/** No backend and no site in the key. */
export const LOGICAL_RULES_KEY = ['logicalRules'] as const

export function logicalRulesQueryOptions() {
  return queryOptions({
    queryKey: LOGICAL_RULES_KEY,
    queryFn: async ({ signal }): Promise<LogicalRules | null> => {
      const res = await reach('logical layout', { signal })
      if (res.status === 204 || res.status === 404) return null
      if (!res.ok) throw new Error(`logical layout: HTTP ${res.status}`)
      const json = await res.json()
      const rules = asLogicalRules(json)
      if (!rules) throw new Error('logical layout: unreadable document')
      return rules
    },
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  })
}

/** TRI-STATE query result: data undefined = not settled or failed, null = nothing saved, document = saved. */
export function useLogicalRules(enabled: boolean): UseQueryResult<LogicalRules | null, Error> {
  return useQuery({ ...logicalRulesQueryOptions(), enabled })
}

/** Forced refetch (fetchQuery with staleTime 0) to seed the editor; REJECTS when the server cannot be read. */
export function fetchFreshLogicalRules(qc: QueryClient): Promise<LogicalRules | null> {
  return qc.fetchQuery({ ...logicalRulesQueryOptions(), staleTime: 0 })
}

/** fetch that names the action when the server cannot be reached; browsers only say "Failed to fetch" or "Load failed". */
async function reach(what: string, init?: RequestInit): Promise<Response> {
  try {
    return await apiFetch(LOGICAL_LAYOUT_URL, init)
  } catch (err) {
    if (init?.signal?.aborted) throw err // a cancelled query is not a failure
    throw new Error(`${what}: cannot reach the server (${(err as Error).message})`)
  }
}

/**
 * Error whose message carries everything: `${what}: HTTP ${status}: ${detail ?? message ?? error ?? (405 ? 'the reverse proxy blocks writes' : '')}`.
 */
export async function writeError(what: string, res: Response): Promise<Error> {
  let body: { detail?: string; message?: string; error?: string } = {}
  try {
    body = ((await res.json()) as typeof body | null) ?? {}
  } catch {
    // not JSON: a proxy answered, not net3d
  }
  const said =
    body.detail ?? body.message ?? body.error ?? (res.status === 405 ? 'the reverse proxy blocks writes' : undefined)
  return new Error(said ? `${what}: HTTP ${res.status}: ${said}` : `${what}: HTTP ${res.status}`)
}

/**
 * Racks for the site diagram, withheld until the rules query has settled ONCE so
 * the built-in rows never flash before a saved document. After that they are
 * always passed: a failed GET goes back to 'pending' on every refetch, and a
 * diagram that is already drawn must not blank for it.
 */
export function racksOnceRulesSettled<T>(rules: { isFetched: boolean }, racks: T | undefined): T | undefined {
  return rules.isFetched ? racks : undefined
}

/**
 * PUT the rules for all sites, refused with LayoutConflictError (412) when someone
 * else saved or reset since `base` (null = nothing was saved). Cancels any
 * in-flight query, then caches the server's stamped copy.
 */
export async function saveLogicalRules(
  qc: QueryClient,
  input: LogicalRulesInput,
  base: string | null,
): Promise<LogicalRules> {
  const res = await reach('save failed', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...preconditionHeaders(base) },
    body: JSON.stringify({ rows: input.rows, roles: input.roles }),
  })
  await throwIfConflict<LogicalRules>(res)
  if (!res.ok) throw await writeError('save failed', res)
  const saved = asLogicalRules(await res.json().catch(() => null))
  if (!saved) throw new Error('save failed: unreadable reply')
  await qc.cancelQueries({ queryKey: LOGICAL_RULES_KEY })
  qc.setQueryData(LOGICAL_RULES_KEY, saved)
  return saved
}

/** DELETE the saved document (back to the built-in rows), conditional on `base` like a save. 404 means it is already default. */
export async function resetLogicalRules(qc: QueryClient, base: string | null): Promise<void> {
  const res = await reach('reset failed', { method: 'DELETE', headers: preconditionHeaders(base) })
  await throwIfConflict<LogicalRules>(res)
  if (!res.ok && res.status !== 404) throw await writeError('reset failed', res)
  await qc.cancelQueries({ queryKey: LOGICAL_RULES_KEY })
  qc.setQueryData(LOGICAL_RULES_KEY, null)
}

// networkMode 'always': react-query would otherwise PAUSE a mutation while the
// browser is offline, freezing the toolbar and sending an old snapshot later.
// A save or reset must fail at once so it can be retried.
export interface SaveRulesVars {
  input: LogicalRulesInput
  /** updatedAt the edit started from; null = nothing was saved. */
  base: string | null
}

export interface ResetRulesVars {
  base: string | null
}

export function saveMutationOptions(qc: QueryClient) {
  return {
    mutationFn: ({ input, base }: SaveRulesVars) => saveLogicalRules(qc, input, base),
    networkMode: 'always' as const,
  }
}

export function resetMutationOptions(qc: QueryClient) {
  return { mutationFn: ({ base }: ResetRulesVars) => resetLogicalRules(qc, base), networkMode: 'always' as const }
}

export function useSaveLogicalRules(): UseMutationResult<LogicalRules, Error, SaveRulesVars> {
  return useMutation(saveMutationOptions(useQueryClient()))
}

export function useResetLogicalRules(): UseMutationResult<void, Error, ResetRulesVars> {
  return useMutation(resetMutationOptions(useQueryClient()))
}
