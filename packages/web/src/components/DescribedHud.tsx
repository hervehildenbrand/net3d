import type { DescribedLinks } from '../hooks/useDescribedCables'

export function DescribedHud({ links }: { links: DescribedLinks }) {
  if (links.total === 0) return null

  const { total, ok, failed, discovering, cables } = links
  const n = cables.length

  if (discovering) {
    return <div style={{ color: '#0891b2' }}>{`◐ leaf ports ${ok + failed}/${total}…`}</div>
  }

  const linksText = ok > 0 ? ` — ${n} described link${n === 1 ? '' : 's'}` : ''
  const failedText = failed > 0 ? ` — ${failed} failed` : ''

  return (
    <div style={{ color: failed > 0 ? '#b45309' : '#0891b2' }}>
      {`▣ leaf ports ${ok}/${total}${linksText}${failedText}`}
    </div>
  )
}
