import type { SourceStatus } from '../hooks/useCapabilities'

export const SOURCE_UNREACHABLE_HINT = 'source unreachable, showing last known data'

/** The small tag naming a site's inventory; null unless several inventories are merged. */
export function sourceTag(
  site: { source?: string },
  sources: readonly SourceStatus[] | undefined,
): { label: string; unreachable: boolean } | null {
  if (!site.source || !sources || sources.length < 2) return null
  return { label: site.source, unreachable: sources.find((s) => s.key === site.source)?.reachable === false }
}

/** How the tag is drawn after a site name: muted, amber with a hint when its inventory does not answer. */
export function sourceTagProps(tag: { unreachable: boolean }): { style: React.CSSProperties; title?: string } {
  return {
    style: { marginLeft: 6, fontSize: 10, color: tag.unreachable ? '#b45309' : '#94a3b8' },
    ...(tag.unreachable ? { title: SOURCE_UNREACHABLE_HINT } : {}),
  }
}
