import type { WanOutageCategory } from '@net3d/shared'

export interface WanCategoryBadgeColors {
  bg: string
  color: string
  border: string
}

const CATEGORY_BADGE_STYLES: Record<WanOutageCategory, WanCategoryBadgeColors> = {
  backbone: { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' },
  transit: { bg: '#f0fdf4', color: '#15803d', border: '#bbf7d0' },
  ixp: { bg: '#f5f3ff', color: '#6d28d9', border: '#ddd6fe' },
  pni: { bg: '#ecfeff', color: '#0e7490', border: '#a5f3fc' },
  scrub: { bg: '#fff7ed', color: '#c2410c', border: '#fed7aa' },
}

/** Category pill badge colors shared by MapAlarmsPanel and WanDownDashboard. */
export function wanCategoryBadgeStyle(category: WanOutageCategory): WanCategoryBadgeColors {
  return CATEGORY_BADGE_STYLES[category]
}
