import { sourceName, type Backend } from '../lib/api'
import { useInfrahubServer } from '../hooks/useInfrahubServer'
import { useAppStore } from '../store/useAppStore'
import { theme } from '../theme'
import netboxLogo from '../assets/netbox.svg'
import infrahubLogo from '../assets/infrahub.svg'

const SOURCES: { id: Backend; logo: string }[] = [
  { id: 'netbox', logo: netboxLogo },
  { id: 'infrahub', logo: infrahubLogo },
]

/**
 * The switch shows when a real Infrahub server answers. It also stays while the visitor is
 * on Infrahub, even if that server stops answering, so they can always go back to NetBox.
 */
export function sourceSwitchVisible(backend: Backend, infrahubUp: boolean): boolean {
  return infrahubUp || backend === 'infrahub'
}

export interface SourceSwitchViewProps {
  backend: Backend
  infrahubUp: boolean
  /** Narrow screens: logos only. */
  compact: boolean
  onSwitch: (backend: Backend) => void
}

export function SourceSwitchView({ backend, infrahubUp, compact, onSwitch }: SourceSwitchViewProps) {
  if (!sourceSwitchVisible(backend, infrahubUp)) return null
  return (
    <div
      role="group"
      aria-label="Data source"
      style={{
        display: 'flex',
        gap: 2,
        height: 34,
        padding: 3,
        boxSizing: 'border-box',
        flexShrink: 0,
        background: theme.hud.background,
        border: `1px solid ${theme.hud.border}`,
        borderRadius: 8,
        boxShadow: theme.hud.shadow,
        fontFamily: 'ui-monospace, monospace',
        fontSize: 12,
        fontWeight: 600,
      }}
    >
      {SOURCES.map(({ id, logo }) => {
        const label = sourceName(id)
        const active = id === backend
        return (
          <button
            key={id}
            type="button"
            onClick={() => onSwitch(id)}
            title={`View data from ${label}`}
            aria-label={label}
            aria-pressed={active}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '0 8px',
              borderRadius: 6,
              border: 'none',
              cursor: 'pointer',
              background: active ? theme.hud.accent : 'transparent',
              color: active ? '#ffffff' : theme.text.primary,
              fontFamily: 'inherit',
              fontSize: 'inherit',
              fontWeight: 'inherit',
            }}
          >
            <img src={logo} alt="" width={16} height={16} style={{ display: 'block' }} />
            {!compact && label}
          </button>
        )
      })}
    </div>
  )
}

/** Pick the inventory the app reads from. Switching returns to the map. */
export function SourceSwitch({ compact }: { compact: boolean }) {
  const backend = useAppStore((s) => s.backend)
  const setBackend = useAppStore((s) => s.setBackend)
  const infrahubUp = useInfrahubServer()
  return <SourceSwitchView backend={backend} infrahubUp={infrahubUp} compact={compact} onSwitch={setBackend} />
}
