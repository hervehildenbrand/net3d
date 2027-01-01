import { memo, useMemo } from 'react'
import type { SourceStatus } from '../hooks/useCapabilities'
import type { Site } from '../hooks/useSites'
import { confirmSiteChange } from '../lib/leaveGuard'
import { sourceTag, sourceTagProps } from '../lib/sourceTag'
import { useAppStore } from '../store/useAppStore'
import { theme } from '../theme'

/** Group label for sites whose backend has no region set. */
export const NO_REGION = '(no region)'

/** Group sites by region; regions alphabetical (NO_REGION last), sites alphabetical within. */
export function groupSitesByRegion(sites: Site[]): Map<string, Site[]> {
  const groups = new Map<string, Site[]>()
  for (const s of sites) {
    const key = s.region ?? NO_REGION
    const arr = groups.get(key)
    if (arr) arr.push(s)
    else groups.set(key, [s])
  }
  const keys = [...groups.keys()].sort((a, b) =>
    a === NO_REGION ? 1 : b === NO_REGION ? -1 : a.localeCompare(b),
  )
  const sorted = new Map<string, Site[]>()
  for (const k of keys)
    sorted.set(k, groups.get(k)!.sort((a, b) => a.name.localeCompare(b.name)))
  return sorted
}

/** Sites worth listing: drops those known to have no active device (unknown stays). */
export function menuSites(sites: Site[]): Site[] {
  return sites.filter((s) => s.hasActiveDevices !== false)
}

/** Panel width; App offsets its left-stacked HUD elements by this when open. */
export const SITES_MENU_WIDTH = 220
/** Left offset clearing the collapsed ☰ button (8 + 28 + 20). */
export const SITES_MENU_COLLAPSED_OFFSET = 56

const menuStyle: React.CSSProperties = {
  position: 'absolute',
  top: 0,
  left: 0,
  bottom: 0,
  width: SITES_MENU_WIDTH,
  zIndex: 20,
  display: 'flex',
  flexDirection: 'column',
  background: theme.hud.background,
  borderRight: `1px solid ${theme.hud.border}`,
  boxShadow: theme.hud.shadow,
  fontFamily: 'ui-monospace, monospace',
  fontSize: 13,
}

const headerStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '12px 12px 8px',
  borderBottom: `1px solid ${theme.hud.border}`,
  fontWeight: 600,
  color: theme.text.primary,
}

const regionStyle: React.CSSProperties = {
  padding: '8px 12px 3px',
  color: theme.text.secondary,
  fontSize: 11,
  textTransform: 'uppercase',
  letterSpacing: '0.5px',
}

const siteRowStyle = (active: boolean): React.CSSProperties => ({
  padding: '4px 12px 4px 20px',
  cursor: 'pointer',
  color: active ? theme.hud.accentText : theme.text.primary,
  background: active ? '#e0f2fe' : 'transparent',
})

const openBtnStyle: React.CSSProperties = {
  position: 'absolute',
  top: 16,
  left: 8,
  width: 28,
  height: 28,
  zIndex: 20,
  background: theme.hud.background,
  border: `1px solid ${theme.hud.border}`,
  borderRadius: 6,
  boxShadow: theme.hud.shadow,
  cursor: 'pointer',
  color: theme.text.primary,
  fontSize: 14,
  lineHeight: 1,
}

/** Close the mobile slide-over drawer without overwriting desktop localStorage preference. */
export function closeSitesMenuForMobile(
  setSitesMenuOpen: (open: boolean, persist?: boolean) => void,
  onClose?: () => void,
): void {
  setSitesMenuOpen(false, false)
  onClose?.()
}

/** Left sidebar: sites with active devices, by region; clicking one flies into its floor plan. */
function SitesMenuInner({
  sites,
  canSaveLayout = false,
  sources,
  mobile = false,
  onClose,
}: {
  sites: Site[]
  canSaveLayout?: boolean
  /** The merged inventories; with two or more, each site row names its own. */
  sources?: readonly SourceStatus[]
  /** Below 768 px: render as slide-over drawer owned by MobileTopBar, never persisting close. */
  mobile?: boolean
  onClose?: () => void
}) {
  const open = useAppStore((s) => s.sitesMenuOpen)
  const toggle = useAppStore((s) => s.toggleSitesMenu)
  const setSitesMenuOpen = useAppStore((s) => s.setSitesMenuOpen)
  const zoomToSite = useAppStore((s) => s.zoomToSite)
  const selectedSiteName = useAppStore((s) => s.selectedSiteName)

  const regionEntries = useMemo(() => [...groupSitesByRegion(menuSites(sites)).entries()], [sites])

  if (!open) {
    if (mobile) return null
    return (
      <button
        type="button"
        onClick={toggle}
        style={openBtnStyle}
        title="Show sites menu"
        aria-label="Show sites menu"
        aria-expanded={false}
      >
        ☰
      </button>
    )
  }

  const handleClose = () => {
    if (mobile) closeSitesMenuForMobile(setSitesMenuOpen, onClose)
    else toggle()
  }

  const tagOf = (s: Site) => {
    const tag = sourceTag(s, sources)
    return tag && <span {...sourceTagProps(tag)}>{tag.label}</span>
  }

  const siteRow = (s: Site) => (
    <div
      key={s.id}
      onClick={() => {
        if (confirmSiteChange(s.name, canSaveLayout)) {
          zoomToSite(s.name)
          if (mobile) closeSitesMenuForMobile(setSitesMenuOpen, onClose)
        }
      }}
      style={
        mobile
          ? { ...siteRowStyle(selectedSiteName === s.name), padding: '10px 16px' }
          : siteRowStyle(selectedSiteName === s.name)
      }
      onMouseEnter={(e) => {
        if (selectedSiteName !== s.name) e.currentTarget.style.background = '#f1f5f9'
      }}
      onMouseLeave={(e) => {
        if (selectedSiteName !== s.name) e.currentTarget.style.background = 'transparent'
      }}
    >
      {s.name}
      {tagOf(s)}
    </div>
  )

  const drawerStyle: React.CSSProperties = mobile
    ? {
        ...menuStyle,
        position: 'fixed',
        width: 280,
        maxWidth: '85vw',
        background: '#ffffff',
        zIndex: 45,
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        boxSizing: 'border-box',
      }
    : menuStyle

  const panel = (
    <div style={drawerStyle}>
      <div style={headerStyle}>
        <span>sites</span>
        <button
          type="button"
          onClick={handleClose}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            color: theme.text.secondary,
            fontSize: 15,
            lineHeight: 1,
            padding: mobile ? 8 : 2,
          }}
          title="Hide sites menu"
          aria-label="Hide sites menu"
        >
          ✕
        </button>
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '4px 0 8px' }}>
        {regionEntries.map(([region, group]) => (
          <div key={region}>
            <div style={regionStyle}>{region}</div>
            {group.map(siteRow)}
          </div>
        ))}
      </div>
    </div>
  )

  if (!mobile) return panel

  return (
    <>
      <div
        data-sites-backdrop="true"
        onClick={handleClose}
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.32)',
          zIndex: 44,
        }}
      />
      {panel}
    </>
  )
}

export const SitesMenu = memo(SitesMenuInner)
