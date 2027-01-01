import { useMemo, useState } from 'react'
import {
  formatKwCompact,
  hasRackPowerSignal,
  powerRampHex,
  roomPowerRollups,
  SKEW_WARN_RATIO,
  type PowerDomain,
  type PowerScale,
  type SitePowerTelemetry,
} from '@net3d/shared'
import type { SiteCable, SitePower, SiteRack } from '../hooks/useSiteDetail'
import { collectSitePower, hasRoomPowerOverlays, railColor, sitePowerLoad } from '../lib/powerOverlay'
import { theme } from '../theme'
import { PowerHistoryChart } from './PowerHistoryChart'
import { HEAT_RAMP_GRADIENT, legendSegBtnStyle, legendSegWrapStyle } from './SiteThermalLegend'

export interface SitePowerLegendProps {
  siteName: string
  sitePower: SitePowerTelemetry | undefined
  /** Whether Prometheus live power metering is configured (defaults to true). */
  powerTelemetryAvailable?: boolean
  racks: SiteRack[]
  power?: SitePower
  cables?: SiteCable[]
  scale: PowerScale
  domain: PowerDomain
  focusedRoom: string | null
  /** Whether 3D A/B PDU strips and panels are currently shown (defaults to true). */
  feedsVisible?: boolean
  onToggleFeeds?: () => void
  /** Active panel chain trace impact set. */
  chain?: { sourceName: string; rackCount: number; deviceCount: number } | null
  onClearChain?: () => void
  onScaleChange: (scale: PowerScale) => void
  onSelectRoom: (room: string | null) => void
  onSelectRack: (rackId: string) => void
  rightOffset?: number
  bottomOffset?: number
  mobile?: boolean
}

const feedSwatchStyle = (color: string): React.CSSProperties => ({
  width: 7,
  height: 7,
  borderRadius: 2,
  flexShrink: 0,
  display: 'inline-block',
  background: color,
})

function plural(n: number, singular: string, pluralWord = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralWord}`
}

export function SitePowerLegend({
  siteName,
  sitePower,
  powerTelemetryAvailable = true,
  racks,
  power,
  cables = [],
  scale,
  domain,
  focusedRoom,
  feedsVisible = true,
  onToggleFeeds,
  chain = null,
  onClearChain,
  onScaleChange,
  onSelectRoom,
  onSelectRack,
  rightOffset = 16,
  bottomOffset = 16,
  mobile = false,
}: SitePowerLegendProps) {
  const [showHistory, setShowHistory] = useState(false)

  const rooms = useMemo(() => roomPowerRollups(racks, sitePower), [racks, sitePower])
  const rackIdByName = useMemo(() => new Map(racks.map((r) => [r.name, r.id])), [racks])
  const infra = useMemo(() => collectSitePower(racks, power), [racks, power])
  const staticLoad = useMemo(() => sitePowerLoad(racks, cables), [racks, cables])
  const has3dFeeds = useMemo(() => hasRoomPowerOverlays(racks, power), [racks, power])

  const topRacks = useMemo(() => {
    if (!sitePower) return []
    return Object.values(sitePower.racks)
      .filter((r) => hasRackPowerSignal(r))
      .sort((a, b) => Number(b.breakerTripped) - Number(a.breakerTripped) || b.totalPowerW - a.totalPowerW)
      .slice(0, 5)
  }, [sitePower])

  const hasInfra = infra.pduCount > 0 || infra.panelCount > 0 || infra.feedCount > 0
  const effectiveFeedsVisible = !powerTelemetryAvailable || feedsVisible
  const monitoredRacks = sitePower?.monitoredRackCount ?? 0
  const liveTotalActive = Boolean(sitePower && sitePower.totalPowerW > 0)
  const useStaticLoad = !liveTotalActive && monitoredRacks === 0
  const totalW = liveTotalActive ? sitePower!.totalPowerW : useStaticLoad ? staticLoad.totalW : 0

  const liveLegSum = (sitePower?.legAW ?? 0) + (sitePower?.legBW ?? 0)
  const useLiveLegs = liveLegSum > 0 && Boolean(sitePower)
  const legA = useLiveLegs ? sitePower!.legAW : useStaticLoad ? staticLoad.legA : 0
  const legB = useLiveLegs ? sitePower!.legBW : useStaticLoad ? staticLoad.legB : 0
  const legSum = legA + legB
  const imbalance = useLiveLegs ? sitePower!.imbalance : useStaticLoad ? staticLoad.imbalance : 0
  const aPct = legSum > 0 ? Math.round((legA / legSum) * 100) : 50

  const span = Math.max(1e-6, domain.maxW - domain.minW)
  const showFixedTicks = scale === 'fixed'

  const spec =
    infra.voltage != null
      ? `${infra.voltage}V${infra.phase ? ` ${infra.phase}` : ''}${infra.amperage != null ? ` · ${infra.amperage}A` : ''}`
      : null

  const infraCounts =
    infra.panelCount > 0 || infra.feedCount > 0
      ? [
          infra.panelCount > 0 ? plural(infra.panelCount, 'panel') : null,
          infra.feedCount > 0 ? plural(infra.feedCount, 'feed') : null,
          infra.pduCount > 0 ? plural(infra.pduCount, 'PDU') : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : plural(infra.pduCount, 'vertical PDU')

  const show3dFeedsToggle = powerTelemetryAvailable && has3dFeeds && Boolean(onToggleFeeds)

  return (
    <div
      aria-label="Datacenter power legend"
      style={
        mobile
          ? {
              width: '100%',
              boxSizing: 'border-box',
              padding: '12px 14px',
              fontFamily: 'ui-monospace, monospace',
              fontSize: 11,
              color: theme.text.primary,
            }
          : {
              position: 'absolute',
              bottom: bottomOffset,
              right: rightOffset,
              zIndex: 20,
              width: 260,
              maxHeight: 'calc(100vh - 96px)',
              overflowY: 'auto',
              background: theme.hud.background,
              border: `1px solid ${theme.hud.border}`,
              borderRadius: 8,
              boxShadow: theme.hud.shadow,
              padding: 10,
              fontFamily: 'ui-monospace, monospace',
              fontSize: 11,
              color: theme.text.primary,
            }
      }
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 5 }}>
          <span style={{ fontWeight: 700 }}>Power</span>
          {liveTotalActive ? (
            <span style={{ fontSize: 9.5, color: theme.text.muted }}>live</span>
          ) : useStaticLoad && staticLoad.totalW > 0 ? (
            <span style={{ fontSize: 9.5, color: theme.text.muted }}>rated</span>
          ) : null}
        </span>
        <span
          style={{
            color: liveTotalActive ? '#ea580c' : theme.text.secondary,
            fontSize: 12,
            fontWeight: 700,
          }}
        >
          {totalW > 0 ? formatKwCompact(totalW) : '—'}
        </span>
      </div>

      {legSum > 0 && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ display: 'flex', height: 7, borderRadius: 3, overflow: 'hidden', marginBottom: 2 }}>
            <div style={{ width: `${aPct}%`, background: railColor('A') }} />
            <div style={{ width: `${100 - aPct}%`, background: railColor('B') }} />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 9.5, color: theme.text.muted }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span style={feedSwatchStyle(railColor('A'))} />
              {`A ${aPct}% (${formatKwCompact(legA)})`}
            </span>
            <span
              style={{
                color: imbalance > SKEW_WARN_RATIO ? '#b45309' : theme.text.muted,
                fontWeight: imbalance > SKEW_WARN_RATIO ? 700 : 400,
              }}
            >
              {imbalance > SKEW_WARN_RATIO ? `⚠ ${Math.round(imbalance * 100)}% skew` : 'balanced'}
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {`B ${100 - aPct}%`}
              <span style={feedSwatchStyle(railColor('B'))} />
            </span>
          </div>
        </div>
      )}

      {powerTelemetryAvailable && (
        <>
          <div role="group" aria-label="Power color scale" style={{ ...legendSegWrapStyle, marginBottom: 7 }}>
            <button type="button" onClick={() => onScaleChange('fixed')} style={legendSegBtnStyle(scale === 'fixed')}>
              Fixed (0–10 kW)
            </button>
            <button type="button" onClick={() => onScaleChange('relative')} style={legendSegBtnStyle(scale === 'relative')}>
              Relative
            </button>
          </div>

          <div
            style={{
              height: 9,
              borderRadius: 4,
              background: HEAT_RAMP_GRADIENT,
              position: 'relative',
              marginBottom: 3,
            }}
          >
            {showFixedTicks &&
              [domain.warnW, domain.critW].map((mark) => (
                <span
                  key={mark}
                  style={{
                    position: 'absolute',
                    top: -2,
                    left: `${(((mark - domain.minW) / span) * 100).toFixed(1)}%`,
                    width: 1.5,
                    height: 13,
                    background: '#0f172a',
                    opacity: 0.75,
                  }}
                />
              ))}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: theme.text.muted, fontSize: 9.5, marginBottom: 7 }}>
            {showFixedTicks ? (
              <>
                <span>0</span>
                <span>6 kW warn</span>
                <span>8 kW crit</span>
                <span>10 kW+</span>
              </>
            ) : (
              <>
                <span>{formatKwCompact(domain.minW)}</span>
                <span>{formatKwCompact((domain.minW + domain.maxW) / 2)}</span>
                <span>{formatKwCompact(domain.maxW)}</span>
              </>
            )}
          </div>

          {monitoredRacks === 0 ? (
            <div style={{ borderTop: `1px solid ${theme.hud.border}`, paddingTop: 6, marginBottom: 6, color: theme.text.muted, fontSize: 10 }}>
              No power telemetry reported for this site
            </div>
          ) : (
            <>
              {/* Per-Room ("deck"/hall) Rollups */}
              {rooms.length > 0 && (
                <div style={{ borderTop: `1px solid ${theme.hud.border}`, paddingTop: 6, marginBottom: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: theme.text.muted, marginBottom: 4 }}>
                    <span>{`Rooms / Decks (${rooms.length})`}</span>
                    {focusedRoom && (
                      <button
                        type="button"
                        onClick={() => onSelectRoom(null)}
                        style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: theme.hud.accent, fontFamily: 'inherit', fontSize: 10, fontWeight: 600, textTransform: 'none' }}
                      >
                        clear
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 84, overflowY: 'auto' }}>
                    {rooms.map((rm) => {
                      const active = focusedRoom === rm.roomName
                      return (
                        <button
                          key={rm.roomName}
                          type="button"
                          onClick={() => onSelectRoom(active ? null : rm.roomName)}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 6,
                            width: '100%',
                            textAlign: 'left',
                            font: 'inherit',
                            fontSize: 10,
                            padding: '3px 5px',
                            borderRadius: 4,
                            cursor: 'pointer',
                            background: active ? '#fff7ed' : 'transparent',
                            border: `1px solid ${active ? '#ea580c' : 'transparent'}`,
                            color: theme.text.primary,
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {`${rm.roomName} (${rm.monitoredRacks}/${rm.totalRacks})`}
                          </span>
                          <span style={{ fontWeight: 700, whiteSpace: 'nowrap', color: rm.breakerTrippedCount > 0 ? theme.alert.error : theme.text.primary }}>
                            {rm.totalPowerW > 0 ? formatKwCompact(rm.totalPowerW) : rm.breakerTrippedCount > 0 ? 'TRIP' : '—'}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Top Loaded / Alerting Racks */}
              {topRacks.length > 0 && (
                <div style={{ borderTop: `1px solid ${theme.hud.border}`, paddingTop: 6, marginBottom: 6 }}>
                  <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: theme.text.muted, marginBottom: 4 }}>
                    Top Loaded Racks
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 112, overflowY: 'auto' }}>
                    {topRacks.map((rk) => {
                      const color = powerRampHex(rk.totalPowerW, domain)
                      const rackId = rackIdByName.get(rk.rackName)
                      return (
                        <button
                          key={rk.rackName}
                          type="button"
                          disabled={!rackId}
                          onClick={() => rackId && onSelectRack(rackId)}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 6,
                            width: '100%',
                            textAlign: 'left',
                            font: 'inherit',
                            fontSize: 10,
                            padding: '2px 5px',
                            borderRadius: 4,
                            cursor: rackId ? 'pointer' : 'default',
                            background: 'transparent',
                            border: '1px solid transparent',
                            color: theme.text.primary,
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                            <span style={{ width: 7, height: 7, borderRadius: '50%', background: color, flexShrink: 0 }} />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rk.rackName}</span>
                            {rk.breakerTripped && (
                              <span style={{ color: theme.alert.error, fontWeight: 700, fontSize: 9 }}>TRIP</span>
                            )}
                          </span>
                          <span style={{ fontWeight: 700, color, whiteSpace: 'nowrap' }}>
                            {formatKwCompact(rk.totalPowerW)}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Expandable Site Power Trend */}
              {sitePower && sitePower.monitoredRackCount > 0 && (
                <div style={{ borderTop: `1px solid ${theme.hud.border}`, paddingTop: 5, marginBottom: 5 }}>
                  <button
                    type="button"
                    onClick={() => setShowHistory((v) => !v)}
                    style={{
                      width: '100%',
                      display: 'flex',
                      justifyContent: 'space-between',
                      background: 'none',
                      border: 0,
                      padding: 0,
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                      fontSize: 10,
                      fontWeight: 600,
                      color: theme.hud.accent,
                    }}
                  >
                    <span>Site power trend</span>
                    <span>{showHistory ? '▴' : '▾'}</span>
                  </button>
                  {showHistory && <PowerHistoryChart scope="site" site={siteName} />}
                </div>
              )}
            </>
          )}
        </>
      )}

      {hasInfra && (
        <div style={{ borderTop: `1px solid ${theme.hud.border}`, paddingTop: 6, marginBottom: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <span style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', color: theme.text.muted }}>
              A/B Feeds
            </span>
            {show3dFeedsToggle && (
              <button
                type="button"
                aria-pressed={feedsVisible}
                onClick={onToggleFeeds}
                style={{
                  fontFamily: 'inherit',
                  fontSize: 9.5,
                  fontWeight: 600,
                  padding: '1px 6px',
                  borderRadius: 4,
                  cursor: 'pointer',
                  border: `1px solid ${feedsVisible ? '#ea580c' : theme.hud.border}`,
                  background: feedsVisible ? '#fff7ed' : 'transparent',
                  color: feedsVisible ? '#ea580c' : theme.text.muted,
                }}
              >
                3D feeds
              </button>
            )}
          </div>

          {legSum === 0 && (
            <div style={{ display: 'flex', gap: 10, marginBottom: 4, fontSize: 10, color: theme.text.secondary }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span style={feedSwatchStyle(railColor('A'))} /> Feed A
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span style={feedSwatchStyle(railColor('B'))} /> Feed B
              </span>
            </div>
          )}

          {spec && (
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: theme.text.primary, marginBottom: 2 }}>
              <span style={{ color: theme.text.muted }}>feed spec</span>
              <span>{spec}</span>
            </div>
          )}

          <div style={{ fontSize: 10, color: theme.text.secondary, marginBottom: chain || (infra.panelCount > 0 && effectiveFeedsVisible) ? 4 : 0 }}>
            {infraCounts}
          </div>

          {chain ? (
            <div style={{ borderTop: `1px solid ${theme.hud.border}`, paddingTop: 4, marginTop: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10, fontWeight: 600, color: theme.text.primary, marginBottom: 2 }}>
                <span>{`⚡ ${chain.sourceName}`}</span>
                {onClearChain && (
                  <button
                    type="button"
                    onClick={onClearChain}
                    style={{
                      background: 'none',
                      border: 0,
                      padding: 0,
                      cursor: 'pointer',
                      color: theme.hud.accent,
                      fontFamily: 'inherit',
                      fontSize: 10,
                      fontWeight: 600,
                    }}
                  >
                    clear
                  </button>
                )}
              </div>
              <div style={{ fontSize: 9.5, color: theme.text.muted }}>
                {`${plural(chain.rackCount, 'rack')} fed · ${plural(chain.deviceCount, 'device')} affected`}
              </div>
            </div>
          ) : infra.panelCount > 0 && effectiveFeedsVisible ? (
            <div style={{ fontSize: 9.5, color: theme.text.muted }}>
              Click a panel in 3D to trace its power chain
            </div>
          ) : null}
        </div>
      )}

      <div
        style={{
          borderTop: `1px solid ${theme.hud.border}`,
          paddingTop: 5,
          fontSize: 9.5,
          color: theme.text.muted,
          display: 'flex',
          justifyContent: 'space-between',
          gap: 4,
        }}
      >
        {powerTelemetryAvailable ? (
          <>
            <span>{`${monitoredRacks}/${racks.length} racks`}</span>
            <span>{`${sitePower?.pduCount ?? 0} PDUs · ${sitePower?.measuredDeviceCount ?? 0} devices`}</span>
          </>
        ) : (
          <>
            <span>{infra.racksFed > 0 ? `${infra.racksFed}/${racks.length} racks fed` : `${racks.length} racks`}</span>
            <span>{`${infra.pduCount} PDUs`}</span>
          </>
        )}
      </div>
    </div>
  )
}
