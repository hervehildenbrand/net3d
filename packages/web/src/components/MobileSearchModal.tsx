import { useEffect, useMemo, useRef, useState } from 'react'
import type { Site } from '../hooks/useSites'
import type { SourceStatus } from '../hooks/useCapabilities'
import { deviceKey, filterDevices, type DeviceIndexEntry } from '../lib/deviceSearch'
import { sourceTag, sourceTagProps } from '../lib/sourceTag'
import { theme } from '../theme'

export function filterMobileSites(sites: readonly Site[], query: string, limit = 10): Site[] {
  const q = query.trim().toLowerCase()
  const filtered = q
    ? sites.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          (s.region != null && s.region.toLowerCase().includes(q)),
      )
    : sites
  return [...filtered].sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit)
}

export interface MobileSearchModalProps {
  open: boolean
  sites: Site[]
  sources?: readonly SourceStatus[]
  devices: DeviceIndexEntry[]
  indexedSites: number
  totalSites: number
  prewarmEnabled: boolean
  deviceIndexLoading: boolean
  deviceIndexError: boolean
  onSelectSite: (siteName: string) => void
  onSelectDevice: (entry: DeviceIndexEntry) => void
  onClose: () => void
}

export function MobileSearchModal({
  open,
  sites,
  sources,
  devices,
  indexedSites,
  totalSites,
  prewarmEnabled,
  deviceIndexLoading,
  deviceIndexError,
  onSelectSite,
  onSelectDevice,
  onClose,
}: MobileSearchModalProps) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    inputRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const matchedSites = useMemo(() => filterMobileSites(sites, query, 12), [sites, query])
  const matchedDevices = useMemo(() => filterDevices(devices, query, 20), [devices, query])

  if (!open) return null

  const trimmed = query.trim()
  const showPartialIndex = prewarmEnabled && totalSites > 0 && indexedSites < totalSites

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search sites and devices"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 55,
        display: 'flex',
        flexDirection: 'column',
        background: '#fafbfc',
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        boxSizing: 'border-box',
        fontFamily: 'ui-monospace, monospace',
      }}
    >
      <div
        style={{
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 10px',
          background: '#ffffff',
          borderBottom: `1px solid ${theme.hud.border}`,
        }}
      >
        <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search sites or devices…"
            aria-label="Search sites or devices"
            className="net3d-mobile-input"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              height: 40,
              padding: query ? '0 34px 0 12px' : '0 12px',
              borderRadius: 8,
              border: `1px solid ${theme.hud.border}`,
              background: '#f8fafc',
              color: theme.text.primary,
              fontFamily: 'ui-monospace, monospace',
              fontSize: 16,
              outline: 'none',
            }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              style={{
                position: 'absolute',
                right: 4,
                top: '50%',
                transform: 'translateY(-50%)',
                width: 32,
                height: 32,
                border: 'none',
                background: 'transparent',
                color: theme.text.muted,
                fontSize: 15,
                cursor: 'pointer',
              }}
            >
              ✕
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          style={{
            flexShrink: 0,
            minHeight: 40,
            padding: '0 10px',
            borderRadius: 8,
            border: `1px solid ${theme.hud.border}`,
            background: '#ffffff',
            color: theme.text.primary,
            fontFamily: 'ui-monospace, monospace',
            fontSize: 13,
            cursor: 'pointer',
          }}
        >
          Cancel
        </button>
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          WebkitOverflowScrolling: 'touch',
          padding: '10px 12px 16px',
        }}
      >
        {(showPartialIndex || deviceIndexLoading || deviceIndexError) && (
          <div
            style={{
              marginBottom: 10,
              padding: '8px 10px',
              borderRadius: 8,
              fontSize: 11,
              background: deviceIndexError ? theme.alert.warnBg : '#f1f5f9',
              color: deviceIndexError ? theme.alert.warnDark : theme.text.secondary,
              border: `1px solid ${theme.hud.border}`,
            }}
          >
            {deviceIndexError
              ? 'Device index temporarily unavailable; site search remains available.'
              : deviceIndexLoading
                ? 'Loading device index…'
                : `Device index warming: ${indexedSites}/${totalSites} sites indexed…`}
          </div>
        )}

        <div
          style={{
            fontSize: 11,
            fontWeight: 700,
            textTransform: 'uppercase',
            letterSpacing: '0.06em',
            color: theme.text.muted,
            marginBottom: 6,
          }}
        >
          Sites ({matchedSites.length})
        </div>
        {matchedSites.length === 0 ? (
          <div style={{ fontSize: 12, color: theme.text.muted, padding: '8px 2px 14px' }}>
            No matching sites.
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              background: '#ffffff',
              border: `1px solid ${theme.hud.border}`,
              borderRadius: 10,
              overflow: 'hidden',
              marginBottom: 14,
            }}
          >
            {matchedSites.map((site, idx) => {
              const tag = sourceTag(site, sources)
              const tagProps = tag ? sourceTagProps(tag) : null
              return (
                <button
                  key={site.id}
                  type="button"
                  onClick={() => {
                    onSelectSite(site.name)
                    onClose()
                  }}
                  style={{
                    width: '100%',
                    minHeight: 44,
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    textAlign: 'left',
                    background: '#ffffff',
                    border: 'none',
                    borderTop: idx > 0 ? '1px solid #f1f5f9' : 'none',
                    color: theme.text.primary,
                    fontFamily: 'ui-monospace, monospace',
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <strong>{site.name}</strong>
                    {tag && tagProps && <span {...tagProps}>{tag.label}</span>}
                  </span>
                  {site.region && (
                    <span style={{ flexShrink: 0, fontSize: 11, color: theme.text.muted }}>
                      {site.region}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}

        <div
          style={{
            fontSize: 11,
            fontWeight: 700,
            textTransform: 'uppercase',
            letterSpacing: '0.06em',
            color: theme.text.muted,
            marginBottom: 6,
          }}
        >
          Devices {trimmed ? `(${matchedDevices.length})` : ''}
        </div>
        {!trimmed ? (
          <div style={{ fontSize: 12, color: theme.text.muted, padding: '6px 2px' }}>
            Type a hostname, role, rack, or model to search devices.
          </div>
        ) : matchedDevices.length === 0 ? (
          <div style={{ fontSize: 12, color: theme.text.muted, padding: '6px 2px' }}>
            No matching devices.
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              background: '#ffffff',
              border: `1px solid ${theme.hud.border}`,
              borderRadius: 10,
              overflow: 'hidden',
            }}
          >
            {matchedDevices.map((entry, idx) => (
              <button
                key={deviceKey(entry)}
                type="button"
                onClick={() => {
                  onSelectDevice(entry)
                  onClose()
                }}
                style={{
                  width: '100%',
                  minHeight: 46,
                  padding: '8px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  textAlign: 'left',
                  background: '#ffffff',
                  border: 'none',
                  borderTop: idx > 0 ? '1px solid #f1f5f9' : 'none',
                  color: theme.text.primary,
                  fontFamily: 'ui-monospace, monospace',
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      flexShrink: 0,
                      background: entry.roleColor ? `#${entry.roleColor}` : theme.text.muted,
                    }}
                  />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {entry.name}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: theme.text.muted, paddingLeft: 14 }}>
                  {entry.siteName}
                  {entry.rackName ? ` · ${entry.rackName}` : entry.unracked ? ' · unracked' : ''}
                  {entry.roleName ? ` · ${entry.roleName}` : ''}
                  {entry.model ? ` · ${entry.model}` : ''}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
