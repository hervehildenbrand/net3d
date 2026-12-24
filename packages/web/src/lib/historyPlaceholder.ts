/** True when two history query keys address the same target: their first `targetLength` parts are equal. */
export function isSameTarget(
  prevKey: readonly unknown[] | undefined,
  nextKey: readonly unknown[],
  targetLength: number,
): boolean {
  return nextKey.slice(0, targetLength).every((part, i) => prevKey?.[i] === part)
}

/**
 * `placeholderData` for a history chart: while `nextKey` loads, keep the old curve only if it belongs to
 * the same target. Range and error columns come after the target in the key, so changing them keeps it.
 */
export const sameTargetPlaceholder =
  (nextKey: readonly unknown[], targetLength: number) =>
  <T>(prev: T | undefined, prevQuery?: { queryKey: readonly unknown[] }): T | undefined =>
    isSameTarget(prevQuery?.queryKey, nextKey, targetLength) ? prev : undefined
