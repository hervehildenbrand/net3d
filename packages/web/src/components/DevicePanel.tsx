import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ALARM_SEVERITY_RANK,
  BREAKER_WARN_AMPS,
  CLOCK_SKEW_WARN_SECONDS,
  CPU_CRIT_PCT,
  CPU_WARN_PCT,
  MEM_CRIT_PCT,
  MEM_WARN_PCT,
  PIPELINE_UTIL_CRIT_PCT,
  PIPELINE_UTIL_WARN_PCT,
  activeQosDropPps,
  buildCablePath,
  buildCablePathThrough,
  deviceBestLivePower,
  documentedOnly,
  extractFrontRearPairs,
  faceLabel,
  formatBgpTimestamp,
  formatBytesCompact,
  formatClockSkew,
  formatCountCompact,
  formatKwCompact,
  formatNtpOffset,
  formatOpticPower,
  formatRateCompact,
  formatUptimeCompact,
  getCablesForDevice,
  hasPipelineHardwareErrors,
  hasQosPfcWatchdog,
  interfaceSpeedBucket,
  isDescribedId,
  isPortAdminDown,
  isZeroUConsoleServer,
  liveIface,
  lldpDiff,
  lookupOptic,
  naturalCompare,
  type DeviceAlarmSeverity,
  type DeviceAlarmSummary,
  type DeviceBgpSummary,
  type DeviceEvpnSummary,
  type DeviceForwardingSummary,
  type DeviceHardwareSummary,
  type DeviceLiveFacts,
  type DeviceLiveInfo,
  type DeviceModuleSummary,
  type DeviceNtpSummary,
  type DevicePipelineSummary,
  type DeviceQoSSummary,
  type DeviceResourcesSummary,
  type DeviceVxlanSummary,
  type LiveIface,
  type HistoryRange,
  type LinkOpticSummary,
  type LldpNeighbor,
  type LldpPortMismatch,
  groupTraceHops,
  isInterfaceEnd,
  portLive,
  rankTempSensors,
  sanitizeTempSensorThresholds,
  switchoverNotReadyModules,
  tempSensorSeverity,
  thermalColor,
  type DevicePowerSource,
  type SitePowerTelemetry,
  type SiteTelemetry,
  type TraceCable,
  type TracePath,
} from '@net3d/shared'
import { useCapabilities } from '../hooks/useCapabilities'
import { sourceName } from '../lib/api'
import { useDeviceOptics } from '../hooks/useDeviceOptics'
import { useDeviceDetailTelemetryState } from '../hooks/useSiteDevicesTelemetry'
import { BusyError, deviceNapalmTargets, UnreachableError, useNapalm } from '../hooks/useNapalm'
import { useSiteDetail, type SiteCable, type SiteDevice, type SiteRack } from '../hooks/useSiteDetail'
import { useInterfaceHistory } from '../hooks/useTrafficHistory'
import { ifaceLive } from '../lib/liveTelemetry'
import { deriveRedundancy, deviceFeedSides } from '../lib/powerOverlay'
import { useAppStore, type DeviceFocusTarget } from '../store/useAppStore'
import { theme } from '../theme'
import { Row, Section } from './detailChrome'
import { formatOpticDomEnvParts, formatOpticTooltip, opticBadge } from './PortHealthDetails'
import { PowerHistoryChart } from './PowerHistoryChart'
import { THRESHOLD_VALUE_COLOR, TemperatureGauge } from './ThresholdGauge'
import { TrafficHistoryChart } from './TrafficHistoryChart'

interface Facts {
  vendor: string
  model: string
  serial_number: string
  os_version: string
  hostname: string
  fqdn: string
  uptime: number
}

interface EnvSensor {
  [name: string]: Record<string, unknown>
}
interface Environment {
  temperature?: EnvSensor
  fans?: EnvSensor
  power?: EnvSensor
  cpu?: Record<string, { '%usage'?: number }>
  memory?: { available_ram?: number; used_ram?: number }
}

export interface NapalmInterface {
  is_up: boolean
  is_enabled: boolean
  speed?: number
  description?: string
}

const panel: React.CSSProperties = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  width: 380,
  // Above the 3D <Canvas> (zIndex 2) and HUD (zIndex 20); without this the
  // canvas paints over the panel and swallows every click — incl. the ✕.
  zIndex: 30,
  overflowY: 'auto',
  background: '#ffffff',
  borderLeft: '1px solid #cbd5e1',
  color: '#334155',
  fontFamily: 'ui-monospace, monospace',
  fontSize: 12,
  padding: 0,
}

export const DEVICE_PANEL_HEADER_STYLE: React.CSSProperties = {
  position: 'sticky',
  top: 0,
  zIndex: 2,
  background: '#ffffff',
  padding: '14px 18px 12px',
  borderBottom: '1px solid #e2e8f0',
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
}

export function Status({ query, label }: { query: { isLoading: boolean; error: unknown }; label: string }) {
  if (query.isLoading)
    return <div style={{ color: '#94a3b8' }}>connecting to device… (live SSH, can take ~30 s)</div>
  if (query.error instanceof UnreachableError)
    return <div style={{ color: '#d97706' }}>⚠ device unreachable via NAPALM</div>
  if (query.error instanceof BusyError)
    return <div style={{ color: '#d97706' }}>NAPALM busy (shared by all users) — try again in a moment</div>
  if (query.error) return <div style={{ color: '#dc2626' }}>error loading {label}</div>
  return null
}

/** Drop the CIDR mask for display: "10.0.0.5/24" → "10.0.0.5". */
function stripMask(addr: string): string {
  return addr.split('/')[0]!
}

function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86_400)
  const h = Math.floor((seconds % 86_400) / 3_600)
  return `${d}d ${h}h`
}

const GNMI_LOGICAL_OR_PSEUDO_IFACE_RE =
  /^(vlan|loopback|lo\d*|irb|bme|vme|em\d*|fxp|jsrv|dsc|esi|gre|ipip|lsi|mtun|pimd|pime|pip\d*|tap|vtep|vxlan|null|cpu|pfh|pfe|fti|cbp|rbeb|cb\d|lc\d|re\d|sp-)|\.[0-9]+$/i

export interface PanelInterfaceRow {
  name: string
  status: 'up' | 'down' | 'disabled'
  capacityBps: number | null
}

/** Project gNMI SiteTelemetry interfaces for DevicePanel: drop logical/pseudo ports, map oper/admin state, sort naturally. */
export function gnmiInterfacesForPanel(
  deviceIfaces: Record<string, LiveIface> | undefined,
): PanelInterfaceRow[] {
  if (!deviceIfaces) return []
  return Object.entries(deviceIfaces)
    .filter(([name]) => !GNMI_LOGICAL_OR_PSEUDO_IFACE_RE.test(name))
    .sort(([a], [b]) => naturalCompare(a, b))
    .slice(0, 40)
    .map(([name, i]) => {
      const adminDown = i.adminState?.toUpperCase() === 'DOWN'
      const operDown = Boolean(i.operState && i.operState.toUpperCase() !== 'UP')
      return {
        name,
        status: adminDown ? 'disabled' : operDown ? 'down' : 'up',
        capacityBps: typeof i.capacityBps === 'number' && i.capacityBps > 0 ? i.capacityBps : null,
      }
    })
}

/** Label for a documented cable whose expected device answers on another port. */
export function lldpPortMismatchLabel(m: LldpPortMismatch): string {
  return `sees ${m.neighbor.split('.')[0]}:${m.neighborPort}, documented port ${m.documentedPort}`
}

export function LldpAudit({
  device,
  cables,
  gnmiLldp,
  napalmAvailable = true,
  defaultOpen = false,
}: {
  device: SiteDevice
  cables: SiteCable[]
  gnmiLldp?: Record<string, LldpNeighbor[]>
  napalmAvailable?: boolean
  defaultOpen?: boolean
}) {
  const [enabled, setEnabled] = useState(defaultOpen)
  const source = sourceName(useCapabilities().backend)
  const useGnmi = gnmiLldp !== undefined
  const lldp = useNapalm<Record<string, LldpNeighbor[]>>(
    enabled && !useGnmi && napalmAvailable ? device.id : null,
    'get_lldp_neighbors',
  )

  if (!enabled) {
    return (
      <button
        onClick={() => setEnabled(true)}
        style={{
          background: '#f8fafc',
          color: '#1e293b',
          border: '1px solid #cbd5e1',
          borderRadius: 6,
          padding: '5px 10px',
          cursor: 'pointer',
          fontFamily: 'inherit',
          fontSize: 11,
        }}
      >
        {useGnmi ? 'run audit (live LLDP · gNMI)' : 'run audit (live LLDP, ~30 s)'}
      </button>
    )
  }

  if (!useGnmi && (lldp.isLoading || lldp.error)) return <Status query={lldp} label="LLDP" />

  const diff = lldpDiff(useGnmi ? gnmiLldp : (lldp.data ?? {}), cables, device.name)
  return (
    <>
      {diff.matches.map((m) => (
        <Row
          key={m.cableId}
          k={m.localInterface}
          v={<span style={{ color: '#16a34a' }}>✓ {m.neighbor.split('.')[0]}:{m.neighborPort}</span>}
        />
      ))}
      {diff.portMismatches.map((m) => (
        <Row
          key={m.cableId}
          k={m.localInterface}
          v={<span style={{ color: '#d97706' }}>⚠ {lldpPortMismatchLabel(m)}</span>}
        />
      ))}
      {diff.cableOnly.map((c) => (
        <Row
          key={c.cableId}
          k={c.localInterface}
          v={
            <span style={{ color: '#d97706' }}>
              ⚠ documented {c.documentedNeighbor ?? '?'} — not seen by LLDP
            </span>
          }
        />
      ))}
      {diff.lldpOnly.map((l, i) => (
        <Row
          key={`${l.localInterface}-${i}`}
          k={l.localInterface}
          v={
            <span style={{ color: '#dc2626' }}>
              ＋ LLDP sees {l.neighbor.split('.')[0]}:{l.neighborPort} — no cable in {source}
            </span>
          }
        />
      ))}
      {diff.matches.length + diff.portMismatches.length + diff.cableOnly.length + diff.lldpOnly.length === 0 && (
        <div style={{ color: '#94a3b8' }}>no LLDP neighbors and no documented interface cables</div>
      )}
    </>
  )
}

const traceBtn: React.CSSProperties = {
  background: '#f8fafc',
  color: '#64748b',
  border: '1px solid #cbd5e1',
  borderRadius: 4,
  padding: '3px 8px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 10,
}

/** Patch-panel accent — matches the panel role colour in the racks. */
const PANEL_BROWN = '#795548'

/**
 * The traced path as a vertical route diagram: amber nodes for the two
 * interface endpoints, brown squares for each patch panel passed through,
 * one amber spine connecting them (same hue as the highlighted cables in 3D).
 */
function TracePathDiagram({ trace, onJump }: { trace: TracePath; onJump?: (deviceName: string) => void }) {
  const rows = groupTraceHops(trace)
  return (
    <div>
      {rows.map((r, i) => {
        const crossed = i > 0 && r.rackName !== rows[i - 1]!.rackName
        const jump = onJump && r.deviceName ? () => onJump(r.deviceName!) : undefined
        return (
          <div key={i} style={{ display: 'flex', gap: 8 }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 10 }}>
              {r.panel ? (
                <span style={{ width: 8, height: 8, background: '#fff', border: `2px solid ${PANEL_BROWN}`, borderRadius: 2, marginTop: 3, flexShrink: 0 }} />
              ) : (
                <span style={{ width: 8, height: 8, background: theme.cable.highlight, borderRadius: '50%', marginTop: 3, flexShrink: 0 }} />
              )}
              {i < rows.length - 1 && (
                <span style={{ flex: 1, width: 2, background: theme.cable.highlight, minHeight: 12, opacity: 0.5 }} />
              )}
            </div>
            <div style={{ flex: 1, minWidth: 0, paddingBottom: i < rows.length - 1 ? 8 : 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <button
                  type="button"
                  disabled={!jump}
                  onClick={jump}
                  title={jump ? 'go to this device' : undefined}
                  style={{
                    border: 0,
                    padding: 0,
                    background: 'transparent',
                    font: 'inherit',
                    textAlign: 'left',
                    color: '#1e293b',
                    fontWeight: 600,
                    overflowWrap: 'anywhere',
                    cursor: jump ? 'pointer' : undefined,
                    textDecoration: jump ? 'underline dotted #cbd5e1' : undefined,
                    textUnderlineOffset: 3,
                  }}
                >
                  {r.deviceName ?? '?'}
                </button>
                <span style={{ color: '#64748b', whiteSpace: 'nowrap' }}>{r.ports.join(' ⇄ ')}</span>
              </div>
              <div style={{ color: '#94a3b8', fontSize: 10 }}>
                {r.panel ? 'patch panel · ' : ''}
                {r.rackName ?? ''}
                {crossed && <span style={{ color: '#d97706' }}> — crosses racks</span>}
              </div>
            </div>
          </div>
        )
      })}
      {!trace.complete && (
        <div style={{ color: '#d97706', fontSize: 10, marginTop: 4 }}>
          ⚠ path incomplete — the far side isn't fully documented
        </div>
      )}
    </div>
  )
}

function ChartIcon({ active }: { active: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ display: 'block' }}>
      <path
        d="M1 9.5 L4 6 L6.5 7.8 L11 2.5"
        fill="none"
        stroke={active ? '#1d4ed8' : '#64748b'}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function PortInlineHistory({
  deviceName,
  iface,
  fallbackDevice,
  fallbackIface,
  capacityBps,
}: {
  deviceName: string
  iface: string
  fallbackDevice?: string | null
  fallbackIface?: string | null
  capacityBps?: number | null
}) {
  const [range, setRange] = useState<HistoryRange>('24h')
  const [includeErrors, setIncludeErrors] = useState(false)
  const history = useInterfaceHistory(
    {
      device: deviceName,
      iface,
      fallbackDevice,
      fallbackIface,
      range,
      includeErrors,
    },
    true,
  )
  return (
    <div style={{ margin: '4px 0 8px' }}>
      <TrafficHistoryChart
        data={history.data}
        isLoading={history.isLoading}
        isFetching={history.isFetching}
        isError={history.isError}
        onRetry={() => void history.refetch()}
        range={range}
        onRangeChange={setRange}
        includeErrors={includeErrors}
        onToggleErrors={() => setIncludeErrors((v) => !v)}
        capacityBps={capacityBps}
        compact
      />
    </div>
  )
}

const DEFAULT_ALARM_LIMIT = 6
const DEFAULT_NODE_MEMORY_LIMIT = 4
const NORMAL_MODULE_OPER_STATUSES = new Set(['ACTIVE', 'OK', 'ONLINE'])
const NEUTRAL_MODULE_OPER_STATUSES = new Set(['STANDBY', 'READY', 'EMPTY', 'PRESENT'])

function pillStyle(bg: string, color: string, compact = false): React.CSSProperties {
  return compact
    ? { fontSize: 9, fontWeight: 700, padding: '0 4px', borderRadius: 3, background: bg, color, whiteSpace: 'nowrap' }
    : { fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 4, background: bg, color, whiteSpace: 'nowrap' }
}

function alarmSeverityStyle(severity: DeviceAlarmSeverity): { bg: string; color: string } {
  if (severity === 'CRITICAL') return { bg: '#dc2626', color: '#ffffff' }
  if (severity === 'MAJOR') return { bg: '#fee2e2', color: '#b91c1c' }
  if (severity === 'MINOR' || severity === 'WARNING') return { bg: '#fef3c7', color: '#92400e' }
  return { bg: '#f1f5f9', color: '#475569' }
}

function formatPctLabel(pct: number): string {
  const rounded = Math.round(pct * 10) / 10
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`
}

function utilizationPalette(pct: number, warnPct: number, critPct: number): { bar: string; text: string } {
  if (pct >= critPct) return { bar: '#dc2626', text: '#b91c1c' }
  if (pct >= warnPct) return { bar: '#f97316', text: '#c2410c' }
  if (pct >= 70) return { bar: '#eab308', text: '#b45309' }
  return { bar: '#22c55e', text: '#166534' }
}

function finitePct(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function formatModuleMemory(m: DeviceModuleSummary): string | null {
  const used =
    typeof m.memoryUtilizedBytes === 'number' && m.memoryUtilizedBytes > 0
      ? formatBytesCompact(m.memoryUtilizedBytes)
      : null
  const avail =
    typeof m.memoryAvailableBytes === 'number' && m.memoryAvailableBytes > 0
      ? formatBytesCompact(m.memoryAvailableBytes)
      : null
  if (used && avail) return `mem ${used} / ${avail}`
  if (used) return `mem ${used} used`
  if (avail) return `mem ${avail} avail`
  return null
}

function isBareCpuModule(m: DeviceModuleSummary): boolean {
  if (m.type?.trim().toUpperCase() !== 'CPU') return false
  return (
    !m.operStatus &&
    !m.firmwareVersion &&
    formatModuleMemory(m) === null &&
    !m.redundantRole &&
    m.switchoverReady == null &&
    !m.equipmentMismatch &&
    !m.lastSwitchoverTime &&
    !m.lastSwitchoverReason
  )
}

function UsageBar({ pct, color }: { pct: number; color: string }) {
  const clamped = Math.min(100, Math.max(0, pct))
  return (
    <div style={{ height: 5, borderRadius: 3, background: '#e2e8f0', overflow: 'hidden', marginTop: 2 }}>
      <div style={{ width: `${clamped}%`, height: 5, background: color, borderRadius: 3 }} />
    </div>
  )
}

export interface DeviceAlarmsSectionProps {
  alarms?: DeviceAlarmSummary[] | null
  nowMs?: number
  showAll?: boolean
  onToggleShowAll?: () => void
}

function DeviceAlarmsBody({
  alarms,
  nowMs,
  showAll,
  onToggleShowAll,
}: {
  alarms: DeviceAlarmSummary[]
  nowMs?: number
  showAll?: boolean
  onToggleShowAll?: () => void
}) {
  const [localShowAll, setLocalShowAll] = useState(false)
  const expanded = showAll ?? localShowAll
  const toggle = onToggleShowAll ?? (() => setLocalShowAll((v) => !v))

  const sorted = useMemo(
    () =>
      [...alarms].sort((a, b) => {
        const rankDiff = (ALARM_SEVERITY_RANK[a.severity] ?? 99) - (ALARM_SEVERITY_RANK[b.severity] ?? 99)
        if (rankDiff !== 0) return rankDiff
        const aMs = a.timeCreated ? Date.parse(a.timeCreated) : NaN
        const bMs = b.timeCreated ? Date.parse(b.timeCreated) : NaN
        const aHas = Number.isFinite(aMs)
        const bHas = Number.isFinite(bMs)
        if (aHas !== bHas) return aHas ? -1 : 1
        if (aHas && bHas && aMs !== bMs) return bMs - aMs
        return a.id.localeCompare(b.id)
      }),
    [alarms],
  )

  const shown = expanded ? sorted : sorted.slice(0, DEFAULT_ALARM_LIMIT)
  const allStale = sorted.every((a) => a.stale)

  return (
    <Section
      title={`Active Alarms (gNMI) (${sorted.length})`}
      right={allStale ? <span style={pillStyle('#f1f5f9', '#475569', true)}>STALE</span> : undefined}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {shown.map((a) => {
          const sev = alarmSeverityStyle(a.severity)
          const ts = formatBgpTimestamp(a.timeCreated, nowMs)
          const showTypeId = Boolean(a.typeId && a.typeId !== a.text)
          return (
            <div
              key={a.id}
              style={{
                border: '1px solid #e2e8f0',
                borderRadius: 5,
                padding: '5px 7px',
                background: a.stale ? '#f8fafc' : '#ffffff',
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, flexWrap: 'wrap' }}>
                  <span style={pillStyle(sev.bg, sev.color, true)}>{a.severity}</span>
                  {a.resource && (
                    <span style={{ fontSize: 10.5, fontWeight: 700, color: '#0f172a', overflowWrap: 'anywhere' }}>
                      {a.resource}
                    </span>
                  )}
                  {showTypeId && (
                    <span style={{ fontSize: 9.5, color: '#64748b', overflowWrap: 'anywhere' }}>{a.typeId}</span>
                  )}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  {a.stale && !allStale && <span style={pillStyle('#f1f5f9', '#475569', true)}>STALE</span>}
                  {ts && (
                    <span title={ts.fullUtc} style={{ fontSize: 9.5, color: '#64748b', whiteSpace: 'nowrap' }}>
                      {ts.relative}
                    </span>
                  )}
                </span>
              </div>
              {a.text && (
                <div style={{ fontSize: 10.5, color: '#334155', overflowWrap: 'anywhere' }}>{a.text}</div>
              )}
            </div>
          )
        })}
        {sorted.length > DEFAULT_ALARM_LIMIT && (
          <button type="button" onClick={toggle} style={{ ...traceBtn, alignSelf: 'flex-start' }}>
            {expanded ? 'show fewer' : `show all ${sorted.length} alarms`}
          </button>
        )}
      </div>
    </Section>
  )
}

/** Active OpenConfig chassis alarms ordered severity-first (hidden when empty). */
export function DeviceAlarmsSection(props: DeviceAlarmsSectionProps) {
  if (!props.alarms || props.alarms.length === 0) return null
  return <DeviceAlarmsBody {...props} alarms={props.alarms} />
}

export interface DeviceResourcesSectionProps {
  resources?: DeviceResourcesSummary | null
  expanded?: boolean
  onToggleExpand?: () => void
}

function DeviceResourcesBody({
  resources,
  expanded,
  onToggleExpand,
}: {
  resources: DeviceResourcesSummary
  expanded?: boolean
  onToggleExpand?: () => void
}) {
  const [localExpanded, setLocalExpanded] = useState(false)
  const isExpanded = expanded ?? localExpanded
  const toggle = onToggleExpand ?? (() => setLocalExpanded((v) => !v))

  const cpuPct = finitePct(resources.cpuTotalPct)
  const mem = resources.memory
  // Never infer utilization from reservedBytes when utilizationPct is null (EOS 4.28).
  const memPct = finitePct(mem?.utilizationPct)
  const memPal = memPct !== null ? utilizationPalette(memPct, MEM_WARN_PCT, MEM_CRIT_PCT) : null
  const memTotalLabel = formatBytesCompact(mem?.totalBytes)
  const memUsedLabel = formatBytesCompact(mem?.usedBytes)
  const nodeMemory = resources.nodeMemory ?? []
  const componentCpus = resources.componentCpus ?? []
  const visibleNodes = isExpanded ? nodeMemory : nodeMemory.slice(0, DEFAULT_NODE_MEMORY_LIMIT)
  const hiddenNodeCount = Math.max(0, nodeMemory.length - DEFAULT_NODE_MEMORY_LIMIT)
  const hasCollapsibleDetails = componentCpus.length > 0 || hiddenNodeCount > 0

  return (
    <Section
      title="CPU & Memory (gNMI)"
      right={resources.stale ? <span style={pillStyle('#f1f5f9', '#475569', true)}>STALE</span> : undefined}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {cpuPct !== null && (() => {
          const pal = utilizationPalette(cpuPct, CPU_WARN_PCT, CPU_CRIT_PCT)
          return (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                <span style={{ color: '#64748b' }}>CPU</span>
                <span style={{ color: pal.text, fontWeight: 700 }}>{formatPctLabel(cpuPct)}</span>
              </div>
              <UsageBar pct={cpuPct} color={pal.bar} />
            </div>
          )
        })()}

        {mem && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, gap: 8 }}>
              <span style={{ color: '#64748b' }}>Memory</span>
              {memPct !== null && memPal ? (
                <span style={{ color: memPal.text, fontWeight: 700, textAlign: 'right' }}>
                  {memUsedLabel && memTotalLabel
                    ? `${memUsedLabel} / ${memTotalLabel} · ${formatPctLabel(memPct)}`
                    : memTotalLabel
                      ? `${memTotalLabel} · ${formatPctLabel(memPct)}`
                      : formatPctLabel(memPct)}
                </span>
              ) : (
                <span style={{ color: '#64748b', textAlign: 'right' }}>
                  {memTotalLabel ? `${memTotalLabel} total (usage n/a)` : 'usage n/a'}
                </span>
              )}
            </div>
            {memPct !== null && memPal && <UsageBar pct={memPct} color={memPal.bar} />}
          </div>
        )}

        {visibleNodes.length > 0 && (
          <div style={{ marginTop: 2, display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
              {`Node Memory (${nodeMemory.length})`}
            </div>
            {visibleNodes.map((n) => {
              const nPct = finitePct(n.utilizationPct)
              const nUsed = formatBytesCompact(n.usedBytes)
              const nTotal = formatBytesCompact(n.totalBytes)
              const nAppFree = formatBytesCompact(n.freeAppBytes)
              const pal = nPct !== null ? utilizationPalette(nPct, MEM_WARN_PCT, MEM_CRIT_PCT) : null
              return (
                <div key={n.node} style={{ fontSize: 10.5 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ color: '#334155', fontWeight: 600 }}>{n.node}</span>
                    <span style={{ color: pal?.text ?? '#64748b', fontWeight: nPct !== null ? 600 : 400, textAlign: 'right' }}>
                      {nUsed && nTotal ? `${nUsed} / ${nTotal}` : nTotal ? `${nTotal} total` : ''}
                      {nPct !== null ? `${nUsed || nTotal ? ' · ' : ''}${formatPctLabel(nPct)}` : ' (usage n/a)'}
                    </span>
                  </div>
                  {nAppFree && (
                    <div style={{ fontSize: 9.5, color: '#64748b', textAlign: 'right' }}>{`app free ${nAppFree}`}</div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {hasCollapsibleDetails && (
          <div>
            <button type="button" onClick={toggle} style={{ ...traceBtn, marginTop: 2 }}>
              {isExpanded
                ? 'Hide CPU & node details ▴'
                : componentCpus.length > 0 && hiddenNodeCount > 0
                  ? `CPU components (${componentCpus.length}) & +${hiddenNodeCount} memory nodes ▾`
                  : componentCpus.length > 0
                    ? `CPU components (${componentCpus.length}) ▾`
                    : `Show all ${nodeMemory.length} nodes ▾`}
            </button>
            {isExpanded && componentCpus.length > 0 && (
              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
                <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                  {`Component CPUs (${componentCpus.length})`}
                </div>
                {componentCpus.map((c) => {
                  const pct = finitePct(c.instantPct) ?? finitePct(c.avgPct)
                  const avg = finitePct(c.avgPct)
                  const max = finitePct(c.maxPct)
                  const pal = pct !== null ? utilizationPalette(pct, CPU_WARN_PCT, CPU_CRIT_PCT) : null
                  const extras: string[] = []
                  if (avg !== null && c.instantPct !== null) extras.push(`avg ${formatPctLabel(avg)}`)
                  if (max !== null) extras.push(`max ${formatPctLabel(max)}`)
                  return (
                    <div key={c.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontSize: 10.5 }}>
                      <span style={{ color: '#334155', overflowWrap: 'anywhere' }}>{c.name}</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                        {extras.length > 0 && (
                          <span style={{ fontSize: 9.5, color: '#64748b' }}>{extras.join(' · ')}</span>
                        )}
                        <span style={{ color: pal?.text ?? '#64748b', fontWeight: pct !== null ? 600 : 400 }}>
                          {pct !== null ? formatPctLabel(pct) : 'n/a'}
                        </span>
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </Section>
  )
}

/** CPU & memory utilization bars with EOS 4.28 null-safe memory display and IOS-XR node memory. */
export function DeviceResourcesSection(props: DeviceResourcesSectionProps) {
  const r = props.resources
  if (!r) return null
  const hasAny =
    finitePct(r.cpuTotalPct) !== null ||
    r.memory !== null ||
    r.componentCpus.length > 0 ||
    (r.nodeMemory?.length ?? 0) > 0
  if (!hasAny) return null
  return <DeviceResourcesBody {...props} resources={r} />
}

export interface DeviceNtpSectionProps {
  ntp?: DeviceNtpSummary | null
}

/** Browser-safe NTP synchronization summary (zero NTP server IPs rendered). */
export function DeviceNtpSection({ ntp }: DeviceNtpSectionProps) {
  if (!ntp) return null

  // Config-only Junos MX/ACX (enabled !== false, synchronized === null) must stay neutral CONFIGURED, never UNSYNCED.
  const statusPill =
    ntp.enabled === false
      ? { label: 'DISABLED', bg: '#f1f5f9', color: '#475569' }
      : ntp.synchronized === true
        ? { label: 'SYNCED', bg: '#dcfce7', color: '#166534' }
        : ntp.synchronized === false
          ? { label: 'UNSYNCED', bg: '#fee2e2', color: '#b91c1c' }
          : { label: 'CONFIGURED', bg: '#f1f5f9', color: '#475569' }

  const offset = formatNtpOffset(ntp.offsetSeconds)
  const delay = formatNtpOffset(ntp.rootDelaySeconds)
  const disp = formatNtpOffset(ntp.rootDispersionSeconds)
  const hasMismatch = typeof ntp.authMismatch === 'number' && Number.isFinite(ntp.authMismatch) && ntp.authMismatch > 0
  const reachableAlert = ntp.enabled !== false && ntp.synchronized === false && ntp.serversReachable === 0 && ntp.serversTotal > 0

  return (
    <Section
      title="NTP (gNMI)"
      right={ntp.stale ? <span style={pillStyle('#f1f5f9', '#475569', true)}>STALE</span> : undefined}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginBottom: 6 }}>
        <span style={pillStyle(statusPill.bg, statusPill.color)}>{statusPill.label}</span>
        {typeof ntp.stratum === 'number' && Number.isFinite(ntp.stratum) && (
          <span style={{ fontSize: 10.5, color: '#334155', fontWeight: 600 }}>{`stratum ${ntp.stratum}`}</span>
        )}
        {hasMismatch && (
          <span style={pillStyle('#fee2e2', '#b91c1c')}>{`AUTH MISMATCH (${ntp.authMismatch})`}</span>
        )}
      </div>
      {offset && <Row k="offset" v={offset} />}
      {delay && <Row k="root delay" v={delay} />}
      {disp && <Row k="dispersion" v={disp} />}
      {(ntp.serversTotal > 0 || ntp.serversReachable > 0) && (
        <Row
          k="servers"
          v={
            <span style={reachableAlert ? { color: '#b91c1c', fontWeight: 600 } : undefined}>
              {`${ntp.serversReachable}/${ntp.serversTotal} reachable`}
            </span>
          }
        />
      )}
      {ntp.activeNode && <Row k="active node" v={ntp.activeNode} />}
      {ntp.authEnabled === true && !hasMismatch && <Row k="auth" v="enabled" />}
    </Section>
  )
}

const DEFAULT_DATA_PLANE_ROW_LIMIT = 6

function formatNullableCount(v: number | null | undefined): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—'
  return v >= 1000 ? formatCountCompact(v) : String(Math.round(v))
}

function formatNullablePps(v: number | null | undefined, unit = ' pps'): string {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return '—'
  if (v === 0) return `0${unit}`
  if (v < 0.1) return `<0.1${unit}`
  if (v < 100) return `${v.toFixed(1)}${unit}`
  if (v < 1000) return `${Math.round(v)}${unit}`
  return formatRateCompact(v, unit)
}

export interface DeviceQoSSectionProps {
  qos?: DeviceQoSSummary | null
  showAll?: boolean
  onToggleShowAll?: () => void
}

function DeviceQoSBody({
  qos,
  showAll,
  onToggleShowAll,
}: {
  qos: DeviceQoSSummary
  showAll?: boolean
  onToggleShowAll?: () => void
}) {
  const [localShowAll, setLocalShowAll] = useState(false)
  const expanded = showAll ?? localShowAll
  const toggle = onToggleShowAll ?? (() => setLocalShowAll((v) => !v))

  const sortedQueues = useMemo(
    () =>
      [...qos.queues].sort((a, b) => {
        const aPps = typeof a.droppedPps === 'number' && Number.isFinite(a.droppedPps) ? a.droppedPps : -1
        const bPps = typeof b.droppedPps === 'number' && Number.isFinite(b.droppedPps) ? b.droppedPps : -1
        if (bPps !== aPps) return bPps - aPps
        const aDrop = (a.droppedPkts ?? 0) + (a.wredDroppedPkts ?? 0)
        const bDrop = (b.droppedPkts ?? 0) + (b.wredDroppedPkts ?? 0)
        if (bDrop !== aDrop) return bDrop - aDrop
        const aEcn = a.ecnMarkedPkts ?? 0
        const bEcn = b.ecnMarkedPkts ?? 0
        if (bEcn !== aEcn) return bEcn - aEcn
        return naturalCompare(a.interface, b.interface) || naturalCompare(a.queue, b.queue)
      }),
    [qos.queues],
  )

  const sortedPfc = useMemo(
    () =>
      [...qos.pfc].sort((a, b) => {
        const wdDiff = (b.watchdogDetected ?? 0) - (a.watchdogDetected ?? 0)
        if (wdDiff !== 0) return wdDiff
        const pauseDiff = (b.rxPausePps ?? 0) + (b.txPausePps ?? 0) - ((a.rxPausePps ?? 0) + (a.txPausePps ?? 0))
        if (pauseDiff !== 0) return pauseDiff
        return naturalCompare(a.interface, b.interface) || naturalCompare(a.priority, b.priority)
      }),
    [qos.pfc],
  )

  const shownQueues = expanded ? sortedQueues : sortedQueues.slice(0, DEFAULT_DATA_PLANE_ROW_LIMIT)
  const shownPfc = expanded ? sortedPfc : sortedPfc.slice(0, 4)
  const hasWatchdog = !qos.stale && hasQosPfcWatchdog(qos)
  const dropPps = !qos.stale ? (activeQosDropPps(qos) ?? 0) : 0
  const totalQueues = qos.queuesTotal ?? qos.queues.length
  const hasCollapsible = sortedQueues.length > DEFAULT_DATA_PLANE_ROW_LIMIT || sortedPfc.length > 4

  return (
    <Section
      title="QoS & Queues (gNMI)"
      right={qos.stale ? <span style={pillStyle('#f1f5f9', '#475569', true)}>STALE</span> : undefined}
    >
      {(hasWatchdog || dropPps > 0) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
          {hasWatchdog && <span style={pillStyle('#fee2e2', '#b91c1c')}>⚠ PFC WATCHDOG</span>}
          {dropPps > 0 && (
            <span style={pillStyle('#fef3c7', '#92400e')}>{`DROP ${formatNullablePps(dropPps)}`}</span>
          )}
        </div>
      )}
      <Row k="drop rate" v={formatNullablePps(qos.totalDroppedPps)} />
      {qos.totalDroppedPkts !== null && <Row k="dropped pkts" v={formatNullableCount(qos.totalDroppedPkts)} />}
      {totalQueues > 0 && (
        <Row
          k="queues"
          v={`${qos.queuesWithDrops} dropping / ${totalQueues} (${qos.interfacesWithDrops} ifaces)`}
        />
      )}

      {shownPfc.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
            {`PFC Priorities (${sortedPfc.length})`}
          </div>
          {shownPfc.map((p) => {
            const wd = p.watchdogDetected ?? 0
            return (
              <div
                key={`${p.interface}:${p.priority}`}
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 10.5 }}
              >
                <span style={{ color: '#334155', overflowWrap: 'anywhere' }}>{`${p.interface} · p${p.priority}`}</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  <span style={{ color: '#64748b', fontSize: 9.5 }}>
                    {`rx ${formatNullableCount(p.rxPausePkts)} / tx ${formatNullableCount(p.txPausePkts)}`}
                  </span>
                  {wd > 0 && <span style={pillStyle('#fee2e2', '#b91c1c', true)}>{`WD ${wd}`}</span>}
                </span>
              </div>
            )
          })}
        </div>
      )}

      {shownQueues.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
            {`Output Queues (${sortedQueues.length})`}
          </div>
          {shownQueues.map((q) => {
            const dropping = (q.droppedPps ?? 0) > 0 || (q.droppedPkts ?? 0) > 0 || (q.wredDroppedPkts ?? 0) > 0
            const extras: string[] = []
            if (typeof q.wredDroppedPkts === 'number' && q.wredDroppedPkts > 0) {
              extras.push(`WRED ${formatNullableCount(q.wredDroppedPkts)}`)
            }
            if (typeof q.ecnMarkedPkts === 'number' && q.ecnMarkedPkts > 0) {
              extras.push(`ECN ${formatNullableCount(q.ecnMarkedPkts)}`)
            }
            const maxLen = formatBytesCompact(q.maxLenBytes)
            if (maxLen) extras.push(`max ${maxLen}`)
            const queueLabel = /^\d+$/.test(q.queue) ? `q${q.queue}` : q.queue
            return (
              <div key={`${q.interface}:${q.queue}`} style={{ fontSize: 10.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span style={{ color: '#334155', fontWeight: dropping ? 600 : 400, overflowWrap: 'anywhere' }}>
                    {`${q.interface} · ${queueLabel}`}
                  </span>
                  <span
                    style={{
                      color: (q.droppedPps ?? 0) > 0 ? '#b45309' : dropping ? '#334155' : '#64748b',
                      fontWeight: (q.droppedPps ?? 0) > 0 ? 700 : 400,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {q.droppedPps !== null
                      ? formatNullablePps(q.droppedPps)
                      : q.droppedPkts !== null
                        ? `${formatNullableCount(q.droppedPkts)} drops`
                        : '—'}
                  </span>
                </div>
                {extras.length > 0 && (
                  <div style={{ fontSize: 9.5, color: '#64748b', textAlign: 'right' }}>{extras.join(' · ')}</div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {hasCollapsible && (
        <button type="button" aria-expanded={expanded} onClick={toggle} style={{ ...traceBtn, marginTop: 6 }}>
          {expanded
            ? 'show fewer'
            : sortedPfc.length > 4
              ? `show all (${sortedQueues.length} queues · ${sortedPfc.length} PFC)`
              : `show all ${sortedQueues.length} queues`}
        </button>
      )}
    </Section>
  )
}

/** Per-interface QoS output queue drops, WRED/ECN, and PFC pause/watchdog status. */
export function DeviceQoSSection(props: DeviceQoSSectionProps) {
  const q = props.qos
  if (!q || (q.queues.length === 0 && q.pfc.length === 0 && !(q.queuesTotal && q.queuesTotal > 0))) return null
  return <DeviceQoSBody {...props} qos={q} />
}

export interface DevicePipelineSectionProps {
  pipeline?: DevicePipelineSummary | null
  showAll?: boolean
  onToggleShowAll?: () => void
}

function DevicePipelineBody({
  pipeline,
  showAll,
  onToggleShowAll,
}: {
  pipeline: DevicePipelineSummary
  showAll?: boolean
  onToggleShowAll?: () => void
}) {
  const [localShowAll, setLocalShowAll] = useState(false)
  const expanded = showAll ?? localShowAll
  const toggle = onToggleShowAll ?? (() => setLocalShowAll((v) => !v))

  const resources = useMemo(() => {
    const list: { component: string; resource: string; used: number | null; max: number | null; utilizationPct: number | null }[] = []
    for (const c of pipeline.components) {
      for (const r of c.resources) {
        list.push({ component: c.component, ...r })
      }
    }
    return list.sort((a, b) => {
      const aPct = finitePct(a.utilizationPct) ?? -1
      const bPct = finitePct(b.utilizationPct) ?? -1
      if (bPct !== aPct) return bPct - aPct
      return naturalCompare(a.component, b.component) || naturalCompare(a.resource, b.resource)
    })
  }, [pipeline.components])

  const counters = useMemo(() => {
    const list: { component: string; kind: 'error' | 'drop' | 'cp' | 'fabric'; reason: string; count: number | null; ratePerSec: number | null }[] = []
    for (const c of pipeline.components) {
      for (const e of c.errors) list.push({ component: c.component, kind: 'error', ...e })
      for (const d of c.drops) list.push({ component: c.component, kind: 'drop', ...d })
      for (const cp of c.controlPlane) list.push({ component: c.component, kind: 'cp', ...cp })
      for (const f of c.fabric) list.push({ component: c.component, kind: 'fabric', ...f })
    }
    const kindRank = { error: 0, drop: 1, fabric: 2, cp: 3 } as const
    return list.sort((a, b) => {
      if (kindRank[a.kind] !== kindRank[b.kind]) return kindRank[a.kind] - kindRank[b.kind]
      const rateDiff = (b.ratePerSec ?? -1) - (a.ratePerSec ?? -1)
      if (rateDiff !== 0) return rateDiff
      const cntDiff = (b.count ?? -1) - (a.count ?? -1)
      if (cntDiff !== 0) return cntDiff
      return naturalCompare(a.component, b.component) || naturalCompare(a.reason, b.reason)
    })
  }, [pipeline.components])

  const shownResources = expanded ? resources : resources.slice(0, DEFAULT_DATA_PLANE_ROW_LIMIT)
  const shownCounters = expanded ? counters : counters.slice(0, DEFAULT_DATA_PLANE_ROW_LIMIT)
  const hasErrors = !pipeline.stale && hasPipelineHardwareErrors(pipeline)
  const rawMaxUtil = finitePct(pipeline.maxResourceUtilizationPct)
  const maxUtil = rawMaxUtil !== null ? Math.round(rawMaxUtil * 10) / 10 : null
  const utilCrit = !pipeline.stale && maxUtil !== null && maxUtil >= PIPELINE_UTIL_CRIT_PCT
  const utilWarn = !pipeline.stale && !utilCrit && maxUtil !== null && maxUtil >= PIPELINE_UTIL_WARN_PCT
  const maxUtilPal = maxUtil !== null ? utilizationPalette(maxUtil, PIPELINE_UTIL_WARN_PCT, PIPELINE_UTIL_CRIT_PCT) : null
  const hasCollapsible = resources.length > DEFAULT_DATA_PLANE_ROW_LIMIT || counters.length > DEFAULT_DATA_PLANE_ROW_LIMIT

  return (
    <Section
      title="ASIC / Pipeline (gNMI)"
      right={pipeline.stale ? <span style={pillStyle('#f1f5f9', '#475569', true)}>STALE</span> : undefined}
    >
      {(hasErrors || utilCrit || utilWarn) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
          {hasErrors && <span style={pillStyle('#fee2e2', '#b91c1c')}>⚠ HW ERRORS</span>}
          {utilCrit && <span style={pillStyle('#fee2e2', '#b91c1c')}>⚠ TCAM CRIT</span>}
          {utilWarn && <span style={pillStyle('#fef3c7', '#92400e')}>⚠ TCAM WARN</span>}
        </div>
      )}
      <Row k="components" v={pipeline.components.length} />
      <Row k="drop rate" v={formatNullablePps(pipeline.totalDropRate, '/s')} />
      {pipeline.totalErrorRate !== null && (
        <Row
          k="error rate"
          v={
            <span style={pipeline.totalErrorRate > 0 ? { color: '#b91c1c', fontWeight: 700 } : undefined}>
              {formatNullablePps(pipeline.totalErrorRate, '/s')}
            </span>
          }
        />
      )}
      {maxUtil !== null && maxUtilPal && (
        <Row
          k="peak table util"
          v={<span style={{ color: maxUtilPal.text, fontWeight: 700 }}>{formatPctLabel(maxUtil)}</span>}
        />
      )}

      {shownResources.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
            {`ASIC Tables (${resources.length})`}
          </div>
          {shownResources.map((r) => {
            const rawPct = finitePct(r.utilizationPct)
            const pct = rawPct !== null ? Math.round(rawPct * 10) / 10 : null
            const pal = pct !== null ? utilizationPalette(pct, PIPELINE_UTIL_WARN_PCT, PIPELINE_UTIL_CRIT_PCT) : null
            const label = pipeline.components.length > 1 ? `${r.component} · ${r.resource}` : r.resource
            return (
              <div key={`${r.component}:${r.resource}`} style={{ fontSize: 10.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ color: '#334155', overflowWrap: 'anywhere' }}>{label}</span>
                  <span style={{ color: pal?.text ?? '#64748b', fontWeight: pct !== null ? 600 : 400, whiteSpace: 'nowrap' }}>
                    {r.used !== null && r.max !== null
                      ? `${formatNullableCount(r.used)} / ${formatNullableCount(r.max)}${pct !== null ? ` · ${formatPctLabel(pct)}` : ''}`
                      : pct !== null
                        ? formatPctLabel(pct)
                        : r.used !== null
                          ? `${formatNullableCount(r.used)} used`
                          : '—'}
                  </span>
                </div>
                {pct !== null && pal && <UsageBar pct={pct} color={pal.bar} />}
              </div>
            )
          })}
        </div>
      )}

      {shownCounters.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
            {`Pipeline Counters (${counters.length})`}
          </div>
          {shownCounters.map((c) => {
            const isErr = c.kind === 'error' && ((c.count ?? 0) > 0 || (c.ratePerSec ?? 0) > 0)
            const label = pipeline.components.length > 1 ? `${c.component} · ${c.reason}` : c.reason
            return (
              <div
                key={`${c.component}:${c.kind}:${c.reason}`}
                style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontSize: 10.5 }}
              >
                <span style={{ color: isErr ? '#b91c1c' : '#334155', fontWeight: isErr ? 700 : 400, overflowWrap: 'anywhere' }}>
                  {label}
                </span>
                <span style={{ color: isErr ? '#b91c1c' : '#475569', whiteSpace: 'nowrap' }}>
                  {c.ratePerSec !== null && c.ratePerSec > 0
                    ? `${formatNullablePps(c.ratePerSec, '/s')} (${formatNullableCount(c.count)})`
                    : formatNullableCount(c.count)}
                </span>
              </div>
            )
          })}
        </div>
      )}

      {hasCollapsible && (
        <button type="button" aria-expanded={expanded} onClick={toggle} style={{ ...traceBtn, marginTop: 6 }}>
          {expanded ? 'show fewer' : `show all (${resources.length} tables · ${counters.length} counters)`}
        </button>
      )}
    </Section>
  )
}

/** ASIC/NPU hardware drop, error, and table/TCAM utilization diagnostics. */
export function DevicePipelineSection(props: DevicePipelineSectionProps) {
  const p = props.pipeline
  if (!p || p.components.length === 0) return null
  return <DevicePipelineBody {...props} pipeline={p} />
}

export interface DeviceForwardingSectionProps {
  forwarding?: DeviceForwardingSummary | null
  showAll?: boolean
  onToggleShowAll?: () => void
}

function DeviceForwardingBody({
  forwarding,
  showAll,
  onToggleShowAll,
}: {
  forwarding: DeviceForwardingSummary
  showAll?: boolean
  onToggleShowAll?: () => void
}) {
  const [localShowAll, setLocalShowAll] = useState(false)
  const expanded = showAll ?? localShowAll
  const toggle = onToggleShowAll ?? (() => setLocalShowAll((v) => !v))

  const sortedInstances = useMemo(
    () =>
      [...forwarding.instances].sort((a, b) => {
        const aBad = (a.aftStateSynced === false ? 2 : 0) + ((a.fibAnomalies ?? 0) > 0 ? 1 : 0)
        const bBad = (b.aftStateSynced === false ? 2 : 0) + ((b.fibAnomalies ?? 0) > 0 ? 1 : 0)
        if (bBad !== aBad) return bBad - aBad
        const aDef = a.name.toUpperCase() === 'DEFAULT' ? 1 : 0
        const bDef = b.name.toUpperCase() === 'DEFAULT' ? 1 : 0
        if (bDef !== aDef) return bDef - aDef
        const v4Diff = (b.ipv4UnicastEntries ?? -1) - (a.ipv4UnicastEntries ?? -1)
        if (v4Diff !== 0) return v4Diff
        return naturalCompare(a.name, b.name)
      }),
    [forwarding.instances],
  )

  const shown = expanded ? sortedInstances : sortedInstances.slice(0, DEFAULT_DATA_PLANE_ROW_LIMIT)
  const hasFibCounts =
    forwarding.totalIpv4Entries !== null ||
    forwarding.totalIpv6Entries !== null ||
    forwarding.totalMplsEntries !== null ||
    forwarding.totalNextHops !== null
  const syncPill =
    forwarding.allSynced === true
      ? { bg: '#dcfce7', color: '#166534', label: 'SYNCED' }
      : forwarding.allSynced === false
        ? { bg: '#fee2e2', color: '#b91c1c', label: '⚠ DESYNC' }
        : hasFibCounts
          ? { bg: '#f1f5f9', color: '#475569', label: 'FIB SUMMARY' }
          : { bg: '#f1f5f9', color: '#475569', label: 'INVENTORY' }
  const hasAnomalies = forwarding.fibAnomalies !== null && forwarding.fibAnomalies > 0
  const showMplsNh = forwarding.totalMplsEntries !== null || forwarding.totalNextHops !== null

  return (
    <Section
      title="Forwarding / FIB (gNMI)"
      right={forwarding.stale ? <span style={pillStyle('#f1f5f9', '#475569', true)}>STALE</span> : undefined}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
        <span style={pillStyle(syncPill.bg, syncPill.color)}>{syncPill.label}</span>
        {hasAnomalies && (
          <span style={pillStyle('#fef3c7', '#92400e')}>{`⚠ ${forwarding.fibAnomalies} FIB ANOMALIES`}</span>
        )}
      </div>
      <Row k="VRFs" v={forwarding.vrfCount} />
      <Row
        k="IPv4 / IPv6"
        v={`${formatNullableCount(forwarding.totalIpv4Entries)} / ${formatNullableCount(forwarding.totalIpv6Entries)}`}
      />
      {showMplsNh && (
        <Row
          k="MPLS / NH"
          v={`${formatNullableCount(forwarding.totalMplsEntries)} / ${formatNullableCount(forwarding.totalNextHops)}`}
        />
      )}

      {shown.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
            {`Network Instances (${sortedInstances.length})`}
          </div>
          {shown.map((inst) => {
            const desync = inst.aftStateSynced === false
            const anom = (inst.fibAnomalies ?? 0) > 0
            return (
              <div key={inst.name} style={{ fontSize: 10.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span
                    style={{
                      color: desync ? '#b91c1c' : anom ? '#92400e' : '#334155',
                      fontWeight: desync || anom ? 700 : 600,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {inst.name}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    {desync && <span style={pillStyle('#fee2e2', '#b91c1c', true)}>DESYNC</span>}
                    {anom && <span style={pillStyle('#fef3c7', '#92400e', true)}>{`ANOM ${inst.fibAnomalies}`}</span>}
                    <span style={{ color: '#475569', whiteSpace: 'nowrap' }}>
                      {`v4 ${formatNullableCount(inst.ipv4UnicastEntries)} · v6 ${formatNullableCount(inst.ipv6UnicastEntries)}`}
                    </span>
                  </span>
                </div>
                {inst.routeDistinguisher && (
                  <div style={{ fontSize: 9.5, color: '#64748b' }}>{`RD ${inst.routeDistinguisher}`}</div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {sortedInstances.length > DEFAULT_DATA_PLANE_ROW_LIMIT && (
        <button type="button" aria-expanded={expanded} onClick={toggle} style={{ ...traceBtn, marginTop: 6 }}>
          {expanded ? 'show fewer' : `show all ${sortedInstances.length} VRFs`}
        </button>
      )}
    </Section>
  )
}

/** VRF inventory, AFT sync state, FIB route scale, and anomaly diagnostics. */
export function DeviceForwardingSection(props: DeviceForwardingSectionProps) {
  const f = props.forwarding
  if (!f || (f.vrfCount === 0 && f.instances.length === 0)) return null
  return <DeviceForwardingBody {...props} forwarding={f} />
}

export interface DeviceBgpSectionProps {
  bgp?: DeviceBgpSummary | null
  showAll?: boolean
  onToggleShowAll?: () => void
}

function DeviceBgpBody({
  bgp,
  showAll,
  onToggleShowAll,
}: {
  bgp: DeviceBgpSummary
  showAll?: boolean
  onToggleShowAll?: () => void
}) {
  const [localShowAll, setLocalShowAll] = useState(false)
  const expanded = showAll ?? localShowAll
  const toggle = onToggleShowAll ?? (() => setLocalShowAll((v) => !v))

  const sortedVrfs = useMemo(
    () =>
      [...(bgp.vrfs ?? [])].sort((a, b) => {
        const aFault = a.down > 0 ? 1 : 0
        const bFault = b.down > 0 ? 1 : 0
        if (bFault !== aFault) return bFault - aFault
        if (b.down !== a.down) return b.down - a.down
        const aDef = a.networkInstance.toUpperCase() === 'DEFAULT' ? 1 : 0
        const bDef = b.networkInstance.toUpperCase() === 'DEFAULT' ? 1 : 0
        if (bDef !== aDef) return bDef - aDef
        if (b.total !== a.total) return b.total - a.total
        return naturalCompare(a.networkInstance, b.networkInstance)
      }),
    [bgp.vrfs],
  )

  const shown = expanded ? sortedVrfs : sortedVrfs.slice(0, DEFAULT_DATA_PLANE_ROW_LIMIT)
  const allDown = bgp.established === 0 && bgp.total > 0

  return (
    <Section
      title="BGP (gNMI)"
      right={bgp.stale ? <span style={pillStyle('#f1f5f9', '#475569', true)}>STALE</span> : undefined}
    >
      {(bgp.total > 0 || bgp.down > 0 || bgp.evpnTotal > 0) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
          {bgp.down > 0 ? (
            <span style={pillStyle(allDown ? '#fee2e2' : '#fef3c7', allDown ? '#b91c1c' : '#92400e')}>
              {`⚠ ${bgp.down} DOWN`}
            </span>
          ) : (
            bgp.total > 0 && <span style={pillStyle('#dcfce7', '#166534')}>ALL UP</span>
          )}
          {bgp.evpnTotal > 0 && (
            <span
              style={pillStyle(
                bgp.evpnEstablished === bgp.evpnTotal ? '#dcfce7' : '#fef3c7',
                bgp.evpnEstablished === bgp.evpnTotal ? '#166534' : '#92400e',
              )}
            >
              {`EVPN ${bgp.evpnEstablished}/${bgp.evpnTotal}`}
            </span>
          )}
        </div>
      )}
      <Row k="sessions" v={`${bgp.established} / ${bgp.total} est`} />
      {bgp.evpnTotal > 0 && <Row k="EVPN peers" v={`${bgp.evpnEstablished} / ${bgp.evpnTotal}`} />}
      <Row k="rx prefixes" v={formatNullableCount(bgp.prefixesReceived)} />

      {shown.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
            {`VRFs (${sortedVrfs.length})`}
          </div>
          {shown.map((v) => {
            const hasDown = v.down > 0
            return (
              <div
                key={v.networkInstance}
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 10.5 }}
              >
                <span
                  style={{
                    color: hasDown ? '#b91c1c' : '#334155',
                    fontWeight: hasDown || v.networkInstance.toUpperCase() === 'DEFAULT' ? 700 : 600,
                    overflowWrap: 'anywhere',
                  }}
                >
                  {v.networkInstance}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  {v.evpnTotal > 0 && <span style={pillStyle('#e0f2fe', '#0369a1', true)}>EVPN</span>}
                  <span style={{ color: hasDown ? '#b91c1c' : '#334155', fontWeight: hasDown ? 700 : 600, whiteSpace: 'nowrap' }}>
                    {`${v.established}/${v.total}`}
                    {hasDown ? ` (${v.down} down)` : ''}
                  </span>
                  <span style={{ color: '#64748b', whiteSpace: 'nowrap' }}>
                    {`rx ${formatNullableCount(v.prefixesReceived)}`}
                  </span>
                </span>
              </div>
            )
          })}
        </div>
      )}

      {sortedVrfs.length > DEFAULT_DATA_PLANE_ROW_LIMIT && (
        <button type="button" aria-expanded={expanded} onClick={toggle} style={{ ...traceBtn, marginTop: 6 }}>
          {expanded ? 'show fewer' : `show all ${sortedVrfs.length} VRFs`}
        </button>
      )}
    </Section>
  )
}

/** Browser-safe per-device multi-VRF BGP & EVPN session summary (zero neighbor IPs). */
export function DeviceBgpSection(props: DeviceBgpSectionProps) {
  const b = props.bgp
  if (!b || (b.total === 0 && (b.vrfs ?? []).length === 0)) return null
  return <DeviceBgpBody {...props} bgp={b} />
}

export interface DeviceEvpnSectionProps {
  evpn?: DeviceEvpnSummary | null
  showAll?: boolean
  onToggleShowAll?: () => void
}

function DeviceEvpnBody({
  evpn,
  showAll,
  onToggleShowAll,
}: {
  evpn: DeviceEvpnSummary
  showAll?: boolean
  onToggleShowAll?: () => void
}) {
  const [localShowAll, setLocalShowAll] = useState(false)
  const expanded = showAll ?? localShowAll
  const toggle = onToggleShowAll ?? (() => setLocalShowAll((v) => !v))

  const sortedEsis = useMemo(
    () =>
      [...(evpn.esis ?? [])].sort((a, b) => {
        const aDown = a.operState?.trim().toUpperCase() !== 'UP' ? 1 : 0
        const bDown = b.operState?.trim().toUpperCase() !== 'UP' ? 1 : 0
        if (bDown !== aDown) return bDown - aDown
        return naturalCompare(a.esi, b.esi)
      }),
    [evpn.esis],
  )

  const shown = expanded ? sortedEsis : sortedEsis.slice(0, DEFAULT_DATA_PLANE_ROW_LIMIT)
  const hasRoutes = evpn.type2Routes !== null || evpn.type3Routes !== null || evpn.type5Routes !== null

  return (
    <Section
      title="EVPN (gNMI)"
      right={evpn.stale ? <span style={pillStyle('#f1f5f9', '#475569', true)}>STALE</span> : undefined}
    >
      {evpn.esiDownCount > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
          <span style={pillStyle('#fee2e2', '#b91c1c')}>{`⚠ ${evpn.esiDownCount} ESI DOWN`}</span>
        </div>
      )}
      <Row k="EVIs" v={evpn.eviCount} />
      <Row k="VNIs (L2 / L3)" v={`${evpn.l2VniCount} / ${evpn.l3VniCount}`} />
      <Row
        k="ESIs"
        v={
          evpn.esiDownCount > 0 ? (
            <span style={{ color: '#b91c1c', fontWeight: 700 }}>{`${evpn.esiCount} (${evpn.esiDownCount} down)`}</span>
          ) : (
            evpn.esiCount
          )
        }
      />
      {evpn.macCount !== null && <Row k="MACs" v={formatNullableCount(evpn.macCount)} />}
      {hasRoutes && (
        <Row
          k="routes (T2/T3/T5)"
          v={`${formatNullableCount(evpn.type2Routes)} / ${formatNullableCount(evpn.type3Routes)} / ${formatNullableCount(evpn.type5Routes)}`}
        />
      )}

      {shown.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
            {`ESIs (${sortedEsis.length})`}
          </div>
          {shown.map((e) => {
            const operUpper = e.operState?.trim().toUpperCase() ?? null
            const isUp = operUpper === 'UP'
            return (
              <div key={`${e.esi}:${e.interface ?? ''}`} style={{ fontSize: 10.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span
                    style={{
                      color: operUpper && !isUp ? '#b91c1c' : '#334155',
                      fontWeight: 600,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {e.esi}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    {e.designatedForwarder !== null && (
                      <span
                        style={pillStyle(
                          e.designatedForwarder ? '#e0f2fe' : '#f1f5f9',
                          e.designatedForwarder ? '#0369a1' : '#475569',
                          true,
                        )}
                      >
                        {e.designatedForwarder ? 'DF' : 'NON-DF'}
                      </span>
                    )}
                    {e.operState && (
                      <span
                        style={pillStyle(
                          isUp ? '#dcfce7' : '#fee2e2',
                          isUp ? '#166534' : '#b91c1c',
                          true,
                        )}
                      >
                        {e.operState}
                      </span>
                    )}
                  </span>
                </div>
                {e.interface && (
                  <div style={{ fontSize: 9.5, color: '#64748b', overflowWrap: 'anywhere' }}>{e.interface}</div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {sortedEsis.length > DEFAULT_DATA_PLANE_ROW_LIMIT && (
        <button type="button" aria-expanded={expanded} onClick={toggle} style={{ ...traceBtn, marginTop: 6 }}>
          {expanded ? 'show fewer' : `show all ${sortedEsis.length} ESIs`}
        </button>
      )}
    </Section>
  )
}

/** Browser-safe per-device EVPN EVI, VNI, route scale, and ESI multihoming summary. */
export function DeviceEvpnSection(props: DeviceEvpnSectionProps) {
  const e = props.evpn
  if (!e || (e.eviCount === 0 && e.l2VniCount === 0 && e.l3VniCount === 0 && e.esiCount === 0 && (e.esis ?? []).length === 0)) {
    return null
  }
  return <DeviceEvpnBody {...props} evpn={e} />
}

export interface DeviceVxlanSectionProps {
  vxlan?: DeviceVxlanSummary | null
  showAll?: boolean
  onToggleShowAll?: () => void
}

function DeviceVxlanBody({
  vxlan,
  showAll,
  onToggleShowAll,
}: {
  vxlan: DeviceVxlanSummary
  showAll?: boolean
  onToggleShowAll?: () => void
}) {
  const [localShowAll, setLocalShowAll] = useState(false)
  const expanded = showAll ?? localShowAll
  const toggle = onToggleShowAll ?? (() => setLocalShowAll((v) => !v))

  const sortedVnis = useMemo(
    () =>
      [...(vxlan.vnis ?? [])].sort((a, b) => {
        const aDown = a.operState != null && a.operState.trim().toUpperCase() !== 'UP' ? 1 : 0
        const bDown = b.operState != null && b.operState.trim().toUpperCase() !== 'UP' ? 1 : 0
        if (bDown !== aDown) return bDown - aDown
        return a.vni - b.vni
      }),
    [vxlan.vnis],
  )

  const shown = expanded ? sortedVnis : sortedVnis.slice(0, DEFAULT_DATA_PLANE_ROW_LIMIT)
  const tunnelSummary =
    [
      vxlan.interface,
      vxlan.sourceInterface ? `src ${vxlan.sourceInterface}` : null,
      vxlan.udpPort != null ? `UDP ${vxlan.udpPort}` : null,
    ]
      .filter(Boolean)
      .join(' · ') || '—'

  const vxlanOper = vxlan.operState?.trim() || null

  return (
    <Section
      title="VXLAN (gNMI)"
      right={vxlan.stale ? <span style={pillStyle('#f1f5f9', '#475569', true)}>STALE</span> : undefined}
    >
      {(vxlanOper || vxlan.vniDownCount > 0) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
          {vxlanOper && (() => {
            const isUp = vxlanOper.toUpperCase() === 'UP'
            return (
              <span style={pillStyle(isUp ? '#dcfce7' : '#fee2e2', isUp ? '#166534' : '#b91c1c')}>
                {`${vxlan.interface ?? 'VXLAN'} ${vxlanOper}`}
              </span>
            )
          })()}
          {vxlan.vniDownCount > 0 && (
            <span style={pillStyle('#fee2e2', '#b91c1c')}>{`⚠ ${vxlan.vniDownCount} VNI DOWN`}</span>
          )}
        </div>
      )}
      <Row k="tunnel" v={tunnelSummary} />
      <Row k="VNIs (L2 / L3)" v={`${vxlan.l2VniCount} / ${vxlan.l3VniCount}`} />
      <Row k="remote VTEPs" v={vxlan.remoteVtepCount} />
      {vxlan.dropPkts !== null && <Row k="drops" v={formatNullableCount(vxlan.dropPkts)} />}

      {shown.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
            {`VNIs (${sortedVnis.length})`}
          </div>
          {shown.map((v) => {
            const operUpper = v.operState?.trim().toUpperCase() ?? null
            const isDown = operUpper !== null && operUpper !== 'UP'
            const scopeLabel = v.vlan ? `VLAN ${v.vlan}` : v.vrf ? `VRF ${v.vrf}` : null
            return (
              <div
                key={`${v.type}:${v.vni}`}
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 10.5 }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0, flexWrap: 'wrap' }}>
                  <span style={{ color: isDown ? '#b91c1c' : '#334155', fontWeight: isDown ? 700 : 600 }}>
                    {`VNI ${v.vni}`}
                  </span>
                  <span
                    style={pillStyle(
                      v.type === 'l3' ? '#e0f2fe' : '#f1f5f9',
                      v.type === 'l3' ? '#0369a1' : '#475569',
                      true,
                    )}
                  >
                    {v.type.toUpperCase()}
                  </span>
                  {scopeLabel && <span style={{ color: '#64748b', fontSize: 9.5 }}>{scopeLabel}</span>}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  {v.floodVtepCount !== null && (
                    <span style={{ color: '#64748b', fontSize: 9.5, whiteSpace: 'nowrap' }}>
                      {`${v.floodVtepCount} VTEPs`}
                    </span>
                  )}
                  {v.operState && (
                    <span
                      style={pillStyle(
                        isDown ? '#fee2e2' : '#dcfce7',
                        isDown ? '#b91c1c' : '#166534',
                        true,
                      )}
                    >
                      {v.operState}
                    </span>
                  )}
                </span>
              </div>
            )
          })}
        </div>
      )}

      {sortedVnis.length > DEFAULT_DATA_PLANE_ROW_LIMIT && (
        <button type="button" aria-expanded={expanded} onClick={toggle} style={{ ...traceBtn, marginTop: 6 }}>
          {expanded ? 'show fewer' : `show all ${sortedVnis.length} VNIs`}
        </button>
      )}
    </Section>
  )
}

/** Browser-safe per-device VXLAN tunnel & VNI overlay summary (zero VTEP IPs). */
export function DeviceVxlanSection(props: DeviceVxlanSectionProps) {
  const x = props.vxlan
  if (!x || (!x.interface && x.l2VniCount === 0 && x.l3VniCount === 0 && x.remoteVtepCount === 0 && (x.vnis ?? []).length === 0)) {
    return null
  }
  return <DeviceVxlanBody {...props} vxlan={x} />
}

/** Live device identity, NetBox drift flags, clock skew, and last config change. */
export function DeviceLiveFactsSection({
  facts,
  nowMs,
}: {
  facts?: DeviceLiveFacts | null
  nowMs?: number
}) {
  if (!facts) return null
  const skewLabel = formatClockSkew(facts.clockSkewSeconds)
  const hasClockSkew =
    facts.drift.clockSkew ??
    (typeof facts.clockSkewSeconds === 'number' &&
      Number.isFinite(facts.clockSkewSeconds) &&
      Math.abs(facts.clockSkewSeconds) >= CLOCK_SKEW_WARN_SECONDS)
  const lastConfigTs = facts.lastConfigChange ? formatBgpTimestamp(facts.lastConfigChange, nowMs) : null

  return (
    <Section title="Live Facts (gNMI)">
      {(facts.drift.serialMismatch ||
        facts.drift.modelDrift ||
        facts.drift.recentlyRebooted ||
        hasClockSkew) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
          {facts.drift.serialMismatch && (
            <span style={pillStyle('#fee2e2', '#b91c1c')}>⚠ SERIAL DRIFT</span>
          )}
          {facts.drift.modelDrift && (
            <span style={pillStyle('#fef3c7', '#92400e')}>⚠ MODEL DRIFT</span>
          )}
          {facts.drift.recentlyRebooted && (
            <span style={pillStyle('#fef3c7', '#92400e')}>↻ REBOOTED &lt;24h</span>
          )}
          {hasClockSkew && (
            <span style={pillStyle('#fef3c7', '#92400e')}>⚠ CLOCK SKEW</span>
          )}
        </div>
      )}
      {facts.hostname && <Row k="hostname" v={facts.hostname} />}
      {facts.softwareVersion && <Row k="os" v={facts.softwareVersion} />}
      {(facts.model || facts.description) && (
        <Row k="chassis" v={facts.model || facts.description} />
      )}
      {facts.hardwareVersion && <Row k="hw rev" v={facts.hardwareVersion} />}
      {facts.bootTime && (
        <Row k="uptime" v={formatUptimeCompact(facts.bootTime, nowMs) ?? facts.bootTime} />
      )}
      {skewLabel && (
        <Row
          k="clock skew"
          v={
            <span style={hasClockSkew ? { color: '#b45309', fontWeight: 600 } : undefined}>
              {skewLabel}
            </span>
          }
        />
      )}
      {facts.lastConfigChange && (
        <Row
          k="last config"
          v={
            lastConfigTs ? (
              <span title={lastConfigTs.fullUtc}>{`${lastConfigTs.dateTime} (${lastConfigTs.relative})`}</span>
            ) : (
              facts.lastConfigChange
            )
          }
        />
      )}
      {facts.lastRebootReason && <Row k="last reboot" v={facts.lastRebootReason} />}
    </Section>
  )
}

const DEFAULT_TEMP_SENSOR_LIMIT = 5

/** Live chassis PSUs (with input/output currents), fans, temperatures, and Modules & HA state. */
export function DeviceLiveHardwareSection({
  hardware,
  hasPromPower = false,
  nowMs,
  showAllTemps,
  onToggleShowAllTemps,
}: {
  hardware?: DeviceHardwareSummary | null
  hasPromPower?: boolean
  nowMs?: number
  showAllTemps?: boolean
  onToggleShowAllTemps?: () => void
}) {
  const [localShowAllTemps, setLocalShowAllTemps] = useState(false)
  const tempsExpanded = showAllTemps ?? localShowAllTemps
  const toggleTemps = onToggleShowAllTemps ?? (() => setLocalShowAllTemps((v) => !v))
  const { modules, mismatchCount, notReadySet, notReadyCount, visibleModules } = useMemo(() => {
    if (!hardware) {
      return {
        modules: [] as NonNullable<DeviceHardwareSummary['modules']>,
        mismatchCount: 0,
        notReadySet: new Set<NonNullable<DeviceHardwareSummary['modules']>[number]>(),
        notReadyCount: 0,
        visibleModules: [] as NonNullable<DeviceHardwareSummary['modules']>,
      }
    }
    const mods = hardware.modules ?? []
    const mismatch =
      mods.length > 0
        ? mods.filter((m) => m.equipmentMismatch === true).length
        : typeof hardware.equipmentMismatchCount === 'number' && Number.isFinite(hardware.equipmentMismatchCount)
          ? hardware.equipmentMismatchCount
          : 0
    const nrSet = new Set(switchoverNotReadyModules(mods))
    return {
      modules: mods,
      mismatchCount: mismatch,
      notReadySet: nrSet,
      notReadyCount: nrSet.size,
      visibleModules: mods.filter((m) => !isBareCpuModule(m)),
    }
  }, [hardware])

  const sortedFans = useMemo(() => {
    if (!hardware || hardware.fans.length === 0) return []
    return [...hardware.fans].sort(
      (a, b) => Number(b.fault) - Number(a.fault) || Number(!!a.empty) - Number(!!b.empty) || a.name.localeCompare(b.name),
    )
  }, [hardware])

  const rankedTempSensors = useMemo(() => {
    if (!hardware || hardware.tempSensors.length === 0) return []
    return rankTempSensors(hardware.tempSensors)
  }, [hardware])

  const shownTempSensors = tempsExpanded ? rankedTempSensors : rankedTempSensors.slice(0, DEFAULT_TEMP_SENSOR_LIMIT)

  if (!hardware) return null
  void modules

  return (
    <Section title="Live Hardware (gNMI)">
      {(hardware.psuFaultCount > 0 ||
        hardware.fanFaultCount > 0 ||
        hardware.tempAlarmCount > 0 ||
        mismatchCount > 0 ||
        notReadyCount > 0 ||
        hardware.stale) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
          {hardware.stale && <span style={pillStyle('#f1f5f9', '#475569')}>STALE</span>}
          {hardware.psuFaultCount > 0 && (
            <span style={pillStyle('#fee2e2', '#b91c1c')}>{`⚠ ${hardware.psuFaultCount} PSU FAULT`}</span>
          )}
          {hardware.fanFaultCount > 0 && (
            <span style={pillStyle('#fee2e2', '#b91c1c')}>{`⚠ ${hardware.fanFaultCount} FAN FAULT`}</span>
          )}
          {hardware.tempAlarmCount > 0 && (
            <span style={pillStyle('#fee2e2', '#b91c1c')}>{`⚠ ${hardware.tempAlarmCount} TEMP ALARM`}</span>
          )}
          {mismatchCount > 0 && (
            <span style={pillStyle('#fee2e2', '#b91c1c')}>{`⚠ ${mismatchCount} MISMATCH`}</span>
          )}
          {notReadyCount > 0 && (
            <span style={pillStyle('#fef3c7', '#92400e')}>⚠ HA NOT READY</span>
          )}
        </div>
      )}
      {!hasPromPower && hardware.totalPowerW !== null && (
        <Row
          k="power draw"
          v={
            hardware.powerCapacityW
              ? `${hardware.totalPowerW.toFixed(1)} W / ${Math.round(hardware.powerCapacityW)} W`
              : `${hardware.totalPowerW.toFixed(1)} W`
          }
        />
      )}
      {hardware.maxTempC !== null && (
        <Row
          k="peak temp"
          v={
            <span style={{ color: thermalColor(hardware.maxTempC), fontWeight: 700 }}>
              {`${hardware.maxTempC.toFixed(1)} °C`}
            </span>
          }
        />
      )}
      {(!hasPromPower || hardware.psuFaultCount > 0) && hardware.psus.length > 0 && (
        <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
            {`PSUs (${hardware.psus.length})`}
          </div>
          {hardware.psus.map((p) => {
            const pw = p.inputPowerW ?? p.outputPowerW ?? p.usedPowerW ?? null
            const inA = typeof p.inputCurrentA === 'number' && Number.isFinite(p.inputCurrentA) ? `${p.inputCurrentA.toFixed(1)}A` : null
            const outA = typeof p.outputCurrentA === 'number' && Number.isFinite(p.outputCurrentA) ? `${p.outputCurrentA.toFixed(1)}A` : null
            const ampsLabel = inA && outA ? `${inA} / ${outA}` : inA ? `in ${inA}` : outA ? `out ${outA}` : null
            return (
              <div key={p.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontSize: 10.5 }}>
                <span style={{ color: '#334155' }}>{p.name}</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  {pw !== null && <span style={{ color: '#475569' }}>{`${pw.toFixed(0)} W`}</span>}
                  {p.inputVoltageV !== null && <span style={{ color: '#64748b' }}>{`${Math.round(p.inputVoltageV)}V`}</span>}
                  {ampsLabel && (
                    <span title="PSU input / output current" style={{ color: '#64748b' }}>
                      {ampsLabel}
                    </span>
                  )}
                  <span
                    style={pillStyle(
                      p.fault ? '#fee2e2' : p.empty ? '#f1f5f9' : '#dcfce7',
                      p.fault ? '#b91c1c' : p.empty ? '#64748b' : '#166534',
                      true,
                    )}
                  >
                    {p.fault ? 'FAULT' : p.empty ? 'EMPTY' : p.operStatus ?? 'OK'}
                  </span>
                </span>
              </div>
            )
          })}
        </div>
      )}
      {sortedFans.length > 0 && (() => {
        const shownFans = sortedFans.slice(0, 8)
        return (
          <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
              {`Fans (${hardware.fans.length})`}
            </div>
            {shownFans.map((f) => (
              <div key={f.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontSize: 10.5 }}>
                <span style={{ color: '#334155' }}>{f.name}</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  {f.speedRpm !== null && <span style={{ color: '#475569' }}>{`${f.speedRpm} RPM`}</span>}
                  <span
                    style={pillStyle(
                      f.fault ? '#fee2e2' : f.empty ? '#f1f5f9' : '#dcfce7',
                      f.fault ? '#b91c1c' : f.empty ? '#64748b' : '#166534',
                      true,
                    )}
                  >
                    {f.fault ? 'FAULT' : f.empty ? 'EMPTY' : 'OK'}
                  </span>
                </span>
              </div>
            ))}
            {sortedFans.length > shownFans.length && (
              <div style={{ fontSize: 9.5, color: '#64748b' }}>
                {`+${sortedFans.length - shownFans.length} more`}
              </div>
            )}
          </div>
        )
      })()}
      {shownTempSensors.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
            {`Temperature (${hardware.tempSensors.length})`}
          </div>
          {shownTempSensors.map((t) => {
            const thr = sanitizeTempSensorThresholds(t)
            const hasThresholds =
              thr.lowAlarmC !== null || thr.lowWarnC !== null || thr.highWarnC !== null || thr.highAlarmC !== null
            const sev = tempSensorSeverity(t)
            const desc = t.description?.trim()
            const displayLabel = desc || t.name
            const showRawName = Boolean(desc && desc !== t.name)
            const tempColor = hasThresholds || sev !== 'ok' ? THRESHOLD_VALUE_COLOR[sev] : thermalColor(t.instantC)
            return (
              <div key={t.name} style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 10.5 }}>
                  <span
                    title={showRawName ? `${displayLabel} (${t.name})` : displayLabel}
                    style={{ color: '#334155', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {displayLabel}
                    {showRawName && (
                      <span style={{ marginLeft: 4, fontSize: 9.5, color: '#94a3b8' }}>{t.name}</span>
                    )}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap', flexShrink: 0 }}>
                    <span style={{ color: tempColor, fontWeight: 600 }}>
                      {`${t.instantC.toFixed(1)}°C`}
                    </span>
                    {sev === 'crit' && <span style={pillStyle('#fee2e2', '#b91c1c', true)}>ALARM</span>}
                    {sev === 'warn' && <span style={pillStyle('#fef3c7', '#b45309', true)}>WARN</span>}
                  </span>
                </div>
                {hasThresholds && (
                  <TemperatureGauge
                    label={t.name}
                    description={t.description}
                    showHeader={false}
                    tempC={t.instantC}
                    severity={sev}
                    lowAlarmC={thr.lowAlarmC}
                    lowWarnC={thr.lowWarnC}
                    highWarnC={thr.highWarnC}
                    highAlarmC={thr.highAlarmC}
                    highShutdownC={thr.highShutdownC}
                  />
                )}
              </div>
            )
          })}
          {rankedTempSensors.length > DEFAULT_TEMP_SENSOR_LIMIT && (
            <button type="button" onClick={toggleTemps} style={{ ...traceBtn, alignSelf: 'flex-start' }}>
              {tempsExpanded ? 'show fewer' : `show all ${rankedTempSensors.length} sensors`}
            </button>
          )}
        </div>
      )}
      {visibleModules.length > 0 && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
            {`Modules & HA (${visibleModules.length})`}
          </div>
          {visibleModules.map((m) => {
            const roleUpper = m.redundantRole?.trim().toUpperCase()
            const roleBadge = roleUpper
              ? roleUpper === 'PRIMARY' || roleUpper === 'ACTIVE'
                ? { bg: '#dcfce7', color: '#166534' }
                : { bg: '#f1f5f9', color: '#475569' }
              : null
            const operUpper = m.operStatus?.trim().toUpperCase()
            const isNeutralOper = Boolean(operUpper && NEUTRAL_MODULE_OPER_STATUSES.has(operUpper))
            const suppressStandby = operUpper === 'STANDBY' && (roleUpper === 'SECONDARY' || roleUpper === 'STANDBY')
            const showOperBadge =
              Boolean(m.operStatus) &&
              !NORMAL_MODULE_OPER_STATUSES.has(operUpper ?? '') &&
              !suppressStandby
            const operPill = isNeutralOper ? { bg: '#f1f5f9', color: '#475569' } : { bg: '#fee2e2', color: '#b91c1c' }
            const metaParts: string[] = []
            if (m.firmwareVersion) metaParts.push(`fw ${m.firmwareVersion}`)
            const memLabel = formatModuleMemory(m)
            if (memLabel) metaParts.push(memLabel)
            if (m.lastSwitchoverTime || m.lastSwitchoverReason) {
              const swTs = formatBgpTimestamp(m.lastSwitchoverTime, nowMs)
              const when = swTs ? `${swTs.dateTime} (${swTs.relative})` : m.lastSwitchoverTime
              const why = m.lastSwitchoverReason
              metaParts.push(
                `switchover ${[when, why].filter(Boolean).join(' · ')}`,
              )
            }
            return (
              <div key={m.name} style={{ display: 'flex', flexDirection: 'column', gap: 1, fontSize: 10.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span style={{ color: '#334155', fontWeight: 600, overflowWrap: 'anywhere' }}>{m.name}</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {roleUpper && roleBadge && (
                      <span style={pillStyle(roleBadge.bg, roleBadge.color, true)}>{roleUpper}</span>
                    )}
                    {m.switchoverReady === true && (
                      <span style={pillStyle('#dcfce7', '#166534', true)}>SW READY</span>
                    )}
                    {notReadySet.has(m) && (
                      <span style={pillStyle('#fee2e2', '#b91c1c', true)}>NOT READY</span>
                    )}
                    {m.equipmentMismatch === true && (
                      <span style={pillStyle('#fee2e2', '#b91c1c', true)}>MISMATCH</span>
                    )}
                    {showOperBadge && (
                      <span style={pillStyle(operPill.bg, operPill.color, true)}>{m.operStatus}</span>
                    )}
                  </span>
                </div>
                {metaParts.length > 0 && (
                  <div style={{ fontSize: 9.5, color: '#64748b', overflowWrap: 'anywhere' }}>
                    {metaParts.join(' · ')}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </Section>
  )
}

/** Memoized wrappers for all 11 15s/30s gNMI sub-sections so 2s interface polls bail out when liveDevice is unchanged. */
export const MemoDeviceAlarmsSection = memo(DeviceAlarmsSection)
export const MemoDeviceLiveFactsSection = memo(DeviceLiveFactsSection)
export const MemoDeviceLiveHardwareSection = memo(DeviceLiveHardwareSection)
export const MemoDeviceResourcesSection = memo(DeviceResourcesSection)
export const MemoDeviceNtpSection = memo(DeviceNtpSection)
export const MemoDeviceQoSSection = memo(DeviceQoSSection)
export const MemoDevicePipelineSection = memo(DevicePipelineSection)
export const MemoDeviceForwardingSection = memo(DeviceForwardingSection)
export const MemoDeviceBgpSection = memo(DeviceBgpSection)
export const MemoDeviceEvpnSection = memo(DeviceEvpnSection)
export const MemoDeviceVxlanSection = memo(DeviceVxlanSection)

/** Merge per-interface adminState from the latest poll into the retained map (retaining prior values when a poll drops the device). */
export function mergeRetainedAdminStates(
  prev: ReadonlyMap<string, string | null | undefined>,
  deviceIfaces: Record<string, LiveIface> | undefined,
): Map<string, string | null | undefined> {
  if (!deviceIfaces) return new Map(prev)
  const next = new Map(prev)
  for (const [ifName, iface] of Object.entries(deviceIfaces)) {
    if (iface.adminState !== undefined) {
      next.set(ifName.toLowerCase(), iface.adminState)
    }
  }
  return next
}

/** Rank optic entries by alert severity while demoting admin-down ports (using retained adminState when telemetry briefly omits this device). */
export function rankOpticEntries(
  deviceOptics: Record<string, LinkOpticSummary> | undefined,
  deviceIfaces: Record<string, LiveIface> | undefined,
  retainedAdminStates?: ReadonlyMap<string, string | null | undefined>,
): [string, LinkOpticSummary][] {
  if (!deviceOptics) return []
  const sevRank = { crit: 0, warn: 1, ok: 2 } as const
  const rankOf = (ifName: string, op: LinkOpticSummary): number => {
    const adminState =
      liveIface(deviceIfaces, ifName)?.adminState ?? retainedAdminStates?.get(ifName.toLowerCase())
    if (isPortAdminDown(adminState)) return 2
    if (op.rxCdrLol || op.faultCondition) return 0
    return sevRank[op.severity]
  }
  return Object.entries(deviceOptics).sort(
    ([aName, a], [bName, b]) => rankOf(aName, a) - rankOf(bName, b) || naturalCompare(aName, bName),
  )
}

export function formatDevicePosition(
  device: {
    position: number | null
    face: string | null
    isFullDepth: boolean
    roleName: string
  },
  hasRack = true,
): string {
  if (device.position !== null) return `U${device.position} · ${faceLabel(device.face, device.isFullDepth)}`
  if (hasRack && isZeroUConsoleServer(device)) return `0U · ${faceLabel(device.face ?? 'REAR', false)} (unpositioned)`
  return 'unpositioned'
}

export type PortNeighborNavigation =
  | { kind: 'device'; target: DeviceFocusTarget }
  | { kind: 'rack'; rackId: string }
  | null

/** Resolve a port allocation row's remote end to a local device or rack navigation target. */
export function resolvePortNeighborNavigation(
  port: { remoteDeviceName: string | null; remoteRackName: string | null },
  siteName: string | null,
  siteDetail:
    | {
        racks: readonly { id: string; name: string; devices: readonly { id: string; name: string }[] }[]
        unrackedDevices?: readonly { id: string; name: string }[]
      }
    | undefined,
): PortNeighborNavigation {
  if (!siteName || !siteDetail) return null
  if (port.remoteDeviceName) {
    for (const r of siteDetail.racks) {
      const dev = r.devices.find((d) => d.name === port.remoteDeviceName)
      if (dev) return { kind: 'device', target: { siteName, rackId: r.id, deviceId: dev.id } }
    }
    const unracked = siteDetail.unrackedDevices?.find((d) => d.name === port.remoteDeviceName)
    if (unracked) return { kind: 'device', target: { siteName, rackId: '', deviceId: unracked.id } }
  }
  if (port.remoteRackName) {
    const rack = siteDetail.racks.find((r) => r.name === port.remoteRackName)
    if (rack) return { kind: 'rack', rackId: rack.id }
  }
  return null
}

/** Pre-index port allocation peer targets in O(ports + devices) so hover re-renders do O(1) lookups. */
export function buildPortNeighborNavMap(
  ports: readonly { cableId: string; remoteDeviceName: string | null; remoteRackName: string | null }[],
  currentDeviceName: string,
  siteName: string | null,
  siteDetail:
    | {
        racks: readonly { id: string; name: string; devices: readonly { id: string; name: string }[] }[]
        unrackedDevices?: readonly { id: string; name: string }[]
      }
    | undefined,
  deviceLocator?: ReadonlyMap<string, { rackId: string; deviceId: string }>,
): Map<string, PortNeighborNavigation> {
  const nav = new Map<string, PortNeighborNavigation>()
  if (!siteName || !siteDetail) return nav
  let devices = deviceLocator
  if (!devices) {
    const m = new Map<string, { rackId: string; deviceId: string }>()
    for (const r of siteDetail.racks)
      for (const d of r.devices) m.set(d.name, { rackId: r.id, deviceId: d.id })
    for (const d of siteDetail.unrackedDevices ?? [])
      if (!m.has(d.name)) m.set(d.name, { rackId: '', deviceId: d.id })
    devices = m
  }
  const rackIdByName = new Map(siteDetail.racks.map((r) => [r.name, r.id]))
  for (const p of ports) {
    if (p.remoteDeviceName === currentDeviceName) {
      nav.set(p.cableId, null)
      continue
    }
    const loc = p.remoteDeviceName ? devices.get(p.remoteDeviceName) : undefined
    if (loc) {
      nav.set(p.cableId, { kind: 'device', target: { siteName, rackId: loc.rackId, deviceId: loc.deviceId } })
      continue
    }
    const rackId = p.remoteRackName ? rackIdByName.get(p.remoteRackName) : undefined
    nav.set(p.cableId, rackId ? { kind: 'rack', rackId } : null)
  }
  return nav
}

export function DevicePanel({
  device,
  cables,
  rack,
  napalmAvailable = true,
  telemetry,
  telemetryPending = false,
  liveDevice,
  gnmiLldp,
  sitePowerTelemetry,
  deviceOptics: deviceOpticsOverride,
  historyAvailable = false,
  initialHistoryPort = null,
  nowMs,
  onClose,
  mobile = false,
}: {
  device: SiteDevice
  cables: SiteCable[]
  /** The device's rack, used to derive A/B power redundancy from its power cords. */
  rack?: SiteRack
  /** When the NetBox NAPALM plugin is absent, only NetBox + gNMI sections render. */
  napalmAvailable?: boolean
  /** Live gNMI telemetry for the site (used to show peer rates on unmonitored devices). */
  telemetry?: SiteTelemetry
  /** True only during the initial site-telemetry fetch (false on error/outage so NAPALM fallback activates). */
  telemetryPending?: boolean
  /** Live device-level gNMI facts, NetBox drift flags, and hardware health. */
  liveDevice?: DeviceLiveInfo
  /** Preloaded gNMI LLDP neighbors for this device (bypasses SSH NAPALM LLDP audit when defined). */
  gnmiLldp?: Record<string, LldpNeighbor[]>
  /** Live Prometheus PDU, rack, and per-device power telemetry. */
  sitePowerTelemetry?: SitePowerTelemetry
  /** Optional preloaded per-port optics map (bypasses live query when provided). */
  deviceOptics?: Record<string, LinkOpticSummary>
  /** When Prometheus history is configured, show per-port history chart buttons. */
  historyAvailable?: boolean
  /** Optional port name to expand immediately with its traffic history chart. */
  initialHistoryPort?: string | null
  /** Optional clock override for deterministic timestamp tests. */
  nowMs?: number
  onClose: () => void
  /** Embedded inside MobileBottomSheet below 768 px. */
  mobile?: boolean
}) {
  const [expandedHistoryPort, setExpandedHistoryPort] = useState<string | null>(initialHistoryPort)
  const [showAllOptics, setShowAllOptics] = useState(false)
  const [showPowerHistory, setShowPowerHistory] = useState(false)
  const [showAllTemps, setShowAllTemps] = useState(false)
  const [showAllAlarms, setShowAllAlarms] = useState(false)
  const [showCpuNodes, setShowCpuNodes] = useState(false)
  const [showAllQos, setShowAllQos] = useState(false)
  const [showAllPipeline, setShowAllPipeline] = useState(false)
  const [showAllForwarding, setShowAllForwarding] = useState(false)
  const [showAllBgp, setShowAllBgp] = useState(false)
  const [showAllEvpn, setShowAllEvpn] = useState(false)
  const [showAllVxlan, setShowAllVxlan] = useState(false)
  const toggleShowAllTemps = useCallback(() => setShowAllTemps((v) => !v), [])
  const toggleShowAllAlarms = useCallback(() => setShowAllAlarms((v) => !v), [])
  const toggleShowCpuNodes = useCallback(() => setShowCpuNodes((v) => !v), [])
  const toggleShowAllQos = useCallback(() => setShowAllQos((v) => !v), [])
  const toggleShowAllPipeline = useCallback(() => setShowAllPipeline((v) => !v), [])
  const toggleShowAllForwarding = useCallback(() => setShowAllForwarding((v) => !v), [])
  const toggleShowAllBgp = useCallback(() => setShowAllBgp((v) => !v), [])
  const toggleShowAllEvpn = useCallback(() => setShowAllEvpn((v) => !v), [])
  const toggleShowAllVxlan = useCallback(() => setShowAllVxlan((v) => !v), [])
  const pduLive = sitePowerTelemetry?.pdus[device.name]
  const promDevicePower = useMemo(
    () => (pduLive ? null : deviceBestLivePower(device.name, sitePowerTelemetry, null, null)),
    [pduLive, device.name, sitePowerTelemetry],
  )
  const hasPromDevicePower = Boolean(
    promDevicePower && promDevicePower.watts !== null && promDevicePower.source.startsWith('prom-'),
  )
  const hasPromPower = Boolean(pduLive) || hasPromDevicePower
  useEffect(() => {
    setExpandedHistoryPort(initialHistoryPort ?? null)
    setShowAllOptics(false)
    setShowPowerHistory(false)
    setShowAllTemps(false)
    setShowAllAlarms(false)
    setShowCpuNodes(false)
    setShowAllQos(false)
    setShowAllPipeline(false)
    setShowAllForwarding(false)
    setShowAllBgp(false)
    setShowAllEvpn(false)
    setShowAllVxlan(false)
  }, [device.id, initialHistoryPort])
  const { backend, telemetryAvailable } = useCapabilities()
  const activeTrace = useAppStore((s) => s.activeTrace)
  const hoveredCableId = useAppStore((s) => s.hoveredCableId)
  const setHoveredCable = useAppStore((s) => s.setHoveredCable)
  const level = useAppStore((s) => s.level)
  const siteName = useAppStore((s) => s.selectedSiteName)
  const { data: detailedLiveDevice, isPending: deviceDetailPending } = useDeviceDetailTelemetryState(
    siteName,
    device.name,
    Boolean(siteName && telemetryAvailable),
  )
  const effectiveLiveDevice = detailedLiveDevice ?? liveDevice
  const deviceIfaces = telemetry?.devices[device.name]
  const napalmTargets = deviceNapalmTargets({
    deviceId: device.id,
    napalmAvailable,
    telemetryAvailable,
    telemetryPending,
    deviceDetailPending,
    liveDevice: effectiveLiveDevice,
    deviceIfaces,
  })
  const facts = useNapalm<Facts>(napalmTargets.factsId, 'get_facts')
  const env = useNapalm<Environment>(napalmTargets.envId, 'get_environment')
  const adminStatesRef = useRef<{ deviceId: string; map: Map<string, string | null | undefined> }>({
    deviceId: device.id,
    map: new Map(),
  })
  const retainedAdminStates = useMemo(() => {
    const base = adminStatesRef.current.deviceId === device.id ? adminStatesRef.current.map : new Map<string, string | null | undefined>()
    return mergeRetainedAdminStates(base, deviceIfaces)
  }, [device.id, deviceIfaces])
  useEffect(() => {
    adminStatesRef.current = { deviceId: device.id, map: retainedAdminStates }
  }, [device.id, retainedAdminStates])
  const ifaces = useNapalm<Record<string, NapalmInterface>>(napalmTargets.ifacesId, 'get_interfaces', {
    poll: !napalmTargets.useGnmiIfaces,
  })
  const gnmiIfaceRows = useMemo(
    () => (napalmTargets.useGnmiIfaces ? gnmiInterfacesForPanel(deviceIfaces) : []),
    [napalmTargets.useGnmiIfaces, deviceIfaces],
  )
  const ports = useMemo(() => getCablesForDevice(cables, device.name), [cables, device.name])
  const documented = useMemo(() => documentedOnly(cables), [cables])
  const queriedOptics = useDeviceOptics(
    siteName,
    device.name,
    telemetryAvailable && deviceOpticsOverride === undefined,
  )
  const deviceOptics = deviceOpticsOverride ?? queriedOptics
  const opticEntries = useMemo(
    () => rankOpticEntries(deviceOptics, deviceIfaces, retainedAdminStates),
    [deviceOptics, deviceIfaces, retainedAdminStates],
  )
  const opticTypeSummary = useMemo(() => {
    const counts = new Map<string, number>()
    for (const [, op] of opticEntries) {
      if (!op.pmd) continue
      counts.set(op.pmd, (counts.get(op.pmd) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }, [opticEntries])
  const focusDevice = useAppStore((s) => s.focusDevice)
  const zoomToRack = useAppStore((s) => s.zoomToRack)
  const zoomToSite = useAppStore((s) => s.zoomToSite)
  const { data: siteDetail } = useSiteDetail(siteName)
  // trace-diagram rows jump to their device: name -> (rack, device) ids
  const deviceLocator = useMemo(() => {
    const m = new Map<string, { rackId: string; deviceId: string }>()
    for (const r of siteDetail?.racks ?? [])
      for (const d of r.devices) m.set(d.name, { rackId: r.id, deviceId: d.id })
    for (const d of siteDetail?.unrackedDevices ?? [])
      if (!m.has(d.name)) m.set(d.name, { rackId: '', deviceId: d.id })
    return m
  }, [siteDetail])
  const peerNavByCable = useMemo(
    () => buildPortNeighborNavMap(ports, device.name, siteName, siteDetail, deviceLocator),
    [ports, device.name, siteName, siteDetail, deviceLocator],
  )
  const jumpToDevice = (name: string) => {
    const loc = deviceLocator.get(name)
    if (loc && siteName) focusDevice({ siteName, rackId: loc.rackId, deviceId: loc.deviceId })
  }
  const setTrace = useAppStore((s) => s.setTrace)
  const clearTrace = useAppStore((s) => s.clearTrace)

  // ponytail: TraceCable is a structural subset of SiteCable, cast is safe
  const traceCables = documented as unknown as TraceCable[]
  const pairs = useMemo(() => extractFrontRearPairs(traceCables), [traceCables])
  // traceable: interfaces OR front/rear ports (power cords PSU->outlet excluded)
  const traceableCables = useMemo(() => {
    const s = new Set<string>()
    for (const c of traceCables) {
      const local = c.a?.deviceName === device.name ? c.a : c.b?.deviceName === device.name ? c.b : null
      if (local && (isInterfaceEnd(local) || local.termType === 'front-port' || local.termType === 'rear-port')) {
        s.add(c.id)
      }
    }
    return s
  }, [traceCables, device.name])

  const handleTrace = (portName: string, cableId: string) => {
    // Find local end to detect if panel port
    const cable = traceCables.find((c) => c.id === cableId)
    const local = cable?.a?.deviceName === device.name ? cable.a : cable?.b?.deviceName === device.name ? cable?.b : null
    const isPanel = local?.termType === 'front-port' || local?.termType === 'rear-port'
    const path = isPanel
      ? buildCablePathThrough(traceCables, pairs, device.name, portName)
      : buildCablePath(traceCables, pairs, device.name, portName)
    if (path) setTrace(path)
  }
  // cableId -> this device's interface line rate, so the port list can show speeds
  const speedByCable = useMemo(() => {
    const m = new Map<string, string>()
    for (const c of cables) {
      const local = c.a?.deviceName === device.name ? c.a : c.b?.deviceName === device.name ? c.b : null
      const bucket = interfaceSpeedBucket(local?.ifaceType ?? null)
      if (bucket) m.set(c.id, bucket)
    }
    return m
  }, [cables, device.name])
  // A/B power redundancy from the device's power cords (needs the rack for its PDUs).
  const redundancy = useMemo(() => (rack ? deriveRedundancy(device.name, rack, documented) : 'none'), [rack, device.name, documented])
  const feedSides = useMemo(
    () => (rack ? [...deviceFeedSides(device.name, rack, documented)].sort() : []),
    [rack, device.name, documented],
  )
  const active = device.status === 'active'

  return (
    <div
      style={
        mobile
          ? {
              width: '100%',
              boxSizing: 'border-box',
              color: '#334155',
              fontFamily: 'ui-monospace, monospace',
              fontSize: 12,
              padding: 0,
            }
          : panel
      }
    >
      <div
        style={
          mobile
            ? {
                padding: '10px 14px 8px',
                borderBottom: '1px solid #e2e8f0',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
              }
            : DEVICE_PANEL_HEADER_STYLE
        }
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <strong style={{ color: '#1e293b', fontSize: 14, overflowWrap: 'anywhere' }}>{device.name}</strong>
          <span
            style={{
              fontSize: 10,
              padding: '1px 6px',
              borderRadius: 4,
              whiteSpace: 'nowrap',
              background: active ? '#dcfce7' : '#fef3c7',
              color: active ? '#166534' : '#92400e',
            }}
          >
            {device.status}
          </span>
        </span>
        {!mobile && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {level === 'rack' && rack && (
              <button
                type="button"
                onClick={onClose}
                title="Back to rack live overview"
                style={{
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  borderRadius: 4,
                  color: '#475569',
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  fontSize: 10,
                  padding: '2px 6px',
                }}
              >
                ← rack
              </button>
            )}
            <button
              type="button"
              aria-label="Close device inspector"
              onClick={onClose}
              style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer', fontSize: 16 }}
            >
              ✕
            </button>
          </span>
        )}
      </div>

      <div style={{ padding: mobile ? '12px 14px 16px' : '14px 18px 16px' }}>
      <Section title={sourceName(backend)}>
        <Row k="role" v={device.roleName} />
        <Row k="model" v={`${device.manufacturer} ${device.model}`} />
        {device.platform && <Row k="platform" v={device.platform} />}
        <Row k="position" v={formatDevicePosition(device, Boolean(rack))} />
        {device.primaryIp && <Row k="mgmt ip" v={stripMask(device.primaryIp)} />}
        {device.oobIp && <Row k="oob ip" v={stripMask(device.oobIp)} />}
        {device.serial && <Row k="serial" v={device.serial} />}
        {device.assetTag && <Row k="asset tag" v={device.assetTag} />}
        {device.description && <Row k="notes" v={device.description} />}
      </Section>

      <MemoDeviceAlarmsSection
        alarms={effectiveLiveDevice?.alarms}
        nowMs={nowMs}
        showAll={showAllAlarms}
        onToggleShowAll={toggleShowAllAlarms}
      />

      <MemoDeviceLiveFactsSection facts={effectiveLiveDevice?.facts} nowMs={nowMs} />

      {pduLive && (
        <Section title="Live PDU Power">
          <Row k="active power" v={<strong style={{ color: '#c2410c' }}>{formatKwCompact(pduLive.activePowerW)}</strong>} />
          {pduLive.apparentPowerVA !== null && <Row k="apparent power" v={`${Math.round(pduLive.apparentPowerVA)} VA`} />}
          {pduLive.currentA !== null && <Row k="inlet current" v={`${pduLive.currentA.toFixed(1)} A`} />}
          {pduLive.voltageV !== null && <Row k="inlet voltage" v={`${pduLive.voltageV.toFixed(1)} V`} />}
          {pduLive.powerFactor !== null && <Row k="power factor" v={pduLive.powerFactor.toFixed(2)} />}
          {(pduLive.side || pduLive.pduPair) && (
            <Row
              k="feed"
              v={`${pduLive.side ? `Feed ${pduLive.side}` : ''}${pduLive.pduPair ? `${pduLive.side ? ' · ' : ''}Pair ${pduLive.pduPair}` : ''}`}
            />
          )}
          {pduLive.breakers.length > 0 && (
            <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                {`Breakers (${pduLive.breakers.length})`}
              </div>
              {pduLive.breakers.map((b) => (
                <div key={b.label} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5 }}>
                  <span style={{ color: '#334155' }}>{b.label}</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ color: b.currentA >= BREAKER_WARN_AMPS ? '#b45309' : '#475569', fontWeight: b.currentA >= BREAKER_WARN_AMPS ? 700 : 400 }}>
                      {`${b.currentA.toFixed(1)} A`}
                    </span>
                    <span
                      style={{
                        fontSize: 9,
                        fontWeight: 700,
                        padding: '0 4px',
                        borderRadius: 3,
                        background: b.tripped ? '#fee2e2' : b.currentA >= BREAKER_WARN_AMPS ? '#fef3c7' : '#dcfce7',
                        color: b.tripped ? '#b91c1c' : b.currentA >= BREAKER_WARN_AMPS ? '#92400e' : '#166534',
                      }}
                    >
                      {b.tripped ? 'TRIP' : b.currentA >= BREAKER_WARN_AMPS ? 'HIGH' : 'OK'}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
          {(siteName || sitePowerTelemetry?.site) && (
            <div style={{ marginTop: 6 }}>
              <button
                type="button"
                onClick={() => setShowPowerHistory((v) => !v)}
                style={{
                  background: 'none',
                  border: 0,
                  padding: 0,
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  fontSize: 10,
                  fontWeight: 600,
                  color: '#0891b2',
                }}
              >
                {showPowerHistory ? 'Hide PDU power trend ▴' : 'Show PDU power trend ▾'}
              </button>
              {showPowerHistory && (
                <PowerHistoryChart scope="pdu" site={siteName ?? sitePowerTelemetry?.site ?? null} target={device.name} />
              )}
            </div>
          )}
        </Section>
      )}

      {hasPromDevicePower && promDevicePower && promDevicePower.watts !== null && (() => {
        const promSource = promDevicePower.source.slice('prom-'.length) as DevicePowerSource
        const sourceLabel = promSource === 'netstatex' ? 'Prometheus · NetStateX' : 'Prometheus · hwmon'
        return (
          <Section title={`Live Power (${sourceLabel})`}>
            <Row
              k="power draw"
              v={
                <strong style={{ color: '#c2410c' }}>
                  {promDevicePower.capacityW
                    ? `${promDevicePower.watts.toFixed(1)} W / ${Math.round(promDevicePower.capacityW)} W`
                    : `${promDevicePower.watts.toFixed(1)} W`}
                </strong>
              }
            />
            {promDevicePower.psus.length > 0 && (
              <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                  {`PSUs (${promDevicePower.psus.length})`}
                </div>
                {promDevicePower.psus.map((p) => (
                  <div key={p.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontSize: 10.5 }}>
                    <span style={{ color: '#334155' }}>{p.name}</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      {p.inputPowerW !== null && <span style={{ color: '#475569' }}>{`in ${p.inputPowerW.toFixed(1)} W`}</span>}
                      {p.outputPowerW !== null && <span style={{ color: '#64748b' }}>{`out ${p.outputPowerW.toFixed(1)} W`}</span>}
                      {p.fault && (
                        <span style={{ fontSize: 9, fontWeight: 700, padding: '0 4px', borderRadius: 3, background: '#fee2e2', color: '#b91c1c' }}>
                          FAULT
                        </span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {(siteName || sitePowerTelemetry?.site) && (
              <div style={{ marginTop: 6 }}>
                <button
                  type="button"
                  onClick={() => setShowPowerHistory((v) => !v)}
                  style={{
                    background: 'none',
                    border: 0,
                    padding: 0,
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    fontSize: 10,
                    fontWeight: 600,
                    color: '#0891b2',
                  }}
                >
                  {showPowerHistory ? 'Hide power trend ▴' : 'Show power trend ▾'}
                </button>
                {showPowerHistory && (
                  <PowerHistoryChart
                    scope="device"
                    site={siteName ?? sitePowerTelemetry?.site ?? null}
                    target={device.name}
                    source={promSource}
                  />
                )}
              </div>
            )}
          </Section>
        )
      })()}

      <MemoDeviceLiveHardwareSection
        hardware={effectiveLiveDevice?.hardware}
        hasPromPower={hasPromPower}
        nowMs={nowMs}
        showAllTemps={showAllTemps}
        onToggleShowAllTemps={toggleShowAllTemps}
      />

      <MemoDeviceResourcesSection
        resources={effectiveLiveDevice?.resources}
        expanded={showCpuNodes}
        onToggleExpand={toggleShowCpuNodes}
      />

      <MemoDeviceNtpSection ntp={effectiveLiveDevice?.ntp} />

      <MemoDeviceQoSSection
        qos={effectiveLiveDevice?.qos}
        showAll={showAllQos}
        onToggleShowAll={toggleShowAllQos}
      />

      <MemoDevicePipelineSection
        pipeline={effectiveLiveDevice?.pipeline}
        showAll={showAllPipeline}
        onToggleShowAll={toggleShowAllPipeline}
      />

      <MemoDeviceForwardingSection
        forwarding={effectiveLiveDevice?.forwarding}
        showAll={showAllForwarding}
        onToggleShowAll={toggleShowAllForwarding}
      />

      <MemoDeviceBgpSection
        bgp={effectiveLiveDevice?.bgp}
        showAll={showAllBgp}
        onToggleShowAll={toggleShowAllBgp}
      />

      <MemoDeviceEvpnSection
        evpn={effectiveLiveDevice?.evpn}
        showAll={showAllEvpn}
        onToggleShowAll={toggleShowAllEvpn}
      />

      <MemoDeviceVxlanSection
        vxlan={effectiveLiveDevice?.vxlan}
        showAll={showAllVxlan}
        onToggleShowAll={toggleShowAllVxlan}
      />

      {device.specs && (
        <Section title="Hardware">
          {device.specs.cpuModel && <Row k="cpu" v={device.specs.cpuModel} />}
          {device.specs.cpuCores !== undefined && <Row k="cores" v={device.specs.cpuCores} />}
          {device.specs.ramGb !== undefined && <Row k="memory" v={`${device.specs.ramGb} GB`} />}
          {device.specs.storageTb !== undefined && <Row k="storage" v={`${device.specs.storageTb} TB`} />}
          {device.specs.powerDrawW !== undefined && <Row k="power draw" v={`${device.specs.powerDrawW} W`} />}
        </Section>
      )}

      {redundancy !== 'none' && (
        <Section title="Power">
          <Row
            k="redundancy"
            v={
              <span style={{ color: redundancy === 'dual' ? '#166534' : '#b45309', fontWeight: 600 }}>
                {redundancy === 'dual'
                  ? '⚡ A + B redundant'
                  : `⚠ single feed (${feedSides.join('')} only)`}
              </span>
            }
          />
        </Section>
      )}

      <Section title={`Port allocation${ports.length ? ` (${ports.length})` : ''}`}>
        {ports.length === 0 && <div style={{ color: '#94a3b8' }}>no documented cables</div>}
        {ports.map((p) => {
          const traceable = backend === 'netbox' && traceableCables.has(p.cableId)
          const isTraced = !!activeTrace && activeTrace.cableIds.includes(p.cableId)
          const described = isDescribedId(p.cableId)
          const peerNav = peerNavByCable.get(p.cableId) ?? null
          const rowClickable = peerNav !== null || traceable
          const rowTitle = peerNav
            ? `Jump to ${p.remoteRackName ? `${p.remoteRackName} / ` : ''}${p.remoteDeviceName ?? 'rack'}`
            : described
              ? `from the leaf port description, not in ${sourceName(backend)}`
              : traceable
                ? 'trace this cable end-to-end, through patch panels'
                : undefined
          const handleRowClick = () => {
            if (peerNav?.kind === 'device') focusDevice(peerNav.target)
            else if (peerNav?.kind === 'rack') zoomToRack(peerNav.rackId)
            else if (traceable) {
              if (isTraced) clearTrace()
              else handleTrace(p.interfaceName, p.cableId)
            }
          }
          // server rx = leaf tx
          const rawLive = portLive(telemetry, device.name, p)
          const live = ifaceLive(rawLive)
          const portOptic = lookupOptic(deviceOptics, p.interfaceName)?.summary ?? null
          const portAdminDown = isPortAdminDown(liveIface(deviceIfaces, p.interfaceName)?.adminState)
          const portOpticBadge = portOptic && !portAdminDown ? opticBadge(portOptic) : null
          const canGraph = historyAvailable && !p.nonNetwork
          const histKey = `alloc:${p.interfaceName}`
          const histOpen =
            canGraph && (expandedHistoryPort === histKey || expandedHistoryPort === p.interfaceName)

          // Resolve far-end switch port through patch panels so unmonitored servers mirror peer history
          let fallbackDevice = p.remoteDeviceName
          let fallbackIface = p.remoteInterfaceName
          if (histOpen && backend === 'netbox' && traceable) {
            const path = buildCablePath(traceCables, pairs, device.name, p.interfaceName)
            const far = path?.hops[path.hops.length - 1]
            if (far && far.kind === 'interface' && far.deviceName && far.deviceName !== device.name && far.portName) {
              fallbackDevice = far.deviceName
              fallbackIface = far.portName
            }
          }

          return (
            <div key={p.cableId}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, margin: '0 -6px' }}>
                <button
                  type="button"
                  disabled={!rowClickable}
                  onClick={rowClickable ? handleRowClick : undefined}
                  onMouseEnter={() => {
                    setHoveredCable(p.cableId)
                  }}
                  onMouseLeave={() => {
                    setHoveredCable(null)
                  }}
                  title={rowTitle}
                  style={{
                    border: 0,
                    font: 'inherit',
                    color: 'inherit',
                    textAlign: 'left',
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '3px 6px',
                    borderRadius: 4,
                    cursor: rowClickable ? 'pointer' : undefined,
                    background: isTraced ? '#fef3c7' : rowClickable && hoveredCableId === p.cableId ? '#f1f5f9' : 'transparent',
                  }}
                >
                  <span style={{ flex: 1, display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                    <span style={{ color: p.kind === 'mgmt' ? theme.cable.mgmt : '#64748b' }}>
                      {p.interfaceName}
                      {described && (
                        <span style={{ color: theme.cable.lldp, marginLeft: 6 }}>described</span>
                      )}
                      {speedByCable.has(p.cableId) && (
                        <span style={{ color: '#94a3b8', marginLeft: 6 }}>{speedByCable.get(p.cableId)}</span>
                      )}
                      {portOptic && (
                        <span
                          title={formatOpticTooltip(portOptic)}
                          style={{ marginLeft: 6, display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}
                        >
                          {portOptic.pmd && (
                            <span
                              style={{
                                fontSize: 9,
                                fontWeight: 700,
                                padding: '0 4px',
                                borderRadius: 3,
                                background: '#eef2ff',
                                color: '#3730a3',
                                border: '1px solid #c7d2fe',
                              }}
                            >
                              {portOptic.pmd}
                            </span>
                          )}
                          {portOpticBadge ? (
                            <span
                              style={{
                                fontSize: 9,
                                fontWeight: 700,
                                padding: '0 4px',
                                borderRadius: 3,
                                background: portOpticBadge.bg,
                                color: portOpticBadge.color,
                              }}
                            >
                              {portOpticBadge.label}
                            </span>
                          ) : portOptic.domSupported === false ? (
                            <span style={{ fontSize: 9.5, color: '#94a3b8' }}>DOM n/a</span>
                          ) : (
                            portOptic.rxMinDbm !== null && (
                              <span style={{ fontSize: 9.5, color: '#64748b' }}>
                                {formatOpticPower(portOptic.rxMinDbm, portOptic.rxMaxDbm)}
                              </span>
                            )
                          )}
                        </span>
                      )}
                      {live && (
                        <span style={{ marginLeft: 6, color: theme.text.secondary }}>
                          <span style={{ color: live.color }}>●</span> {live.text}
                        </span>
                      )}
                      {rawLive?.lag?.degraded && (
                        <span style={{ marginLeft: 6, fontSize: 9.5, fontWeight: 700, padding: '0 4px', borderRadius: 3, background: '#fef3c7', color: '#92400e' }}>
                          {`LAG ${rawLive.lag.activeMembers}/${rawLive.lag.members.length}`}
                        </span>
                      )}
                      {rawLive?.lacp && rawLive.lacp.syncState && rawLive.lacp.syncState !== 'IN_SYNC' && (
                        <span style={{ marginLeft: 6, fontSize: 9.5, fontWeight: 700, padding: '0 4px', borderRadius: 3, background: '#fef3c7', color: '#92400e' }}>
                          {`LACP ${rawLive.lacp.syncState}`}
                        </span>
                      )}
                    </span>
                    <span style={{ textAlign: 'right', wordBreak: 'break-all' }}>
                      {`→ ${p.remoteRackName ? `${p.remoteRackName} / ` : ''}${p.remoteDeviceName ?? '?'} : ${p.remoteInterfaceName ?? '?'}`}
                    </span>
                  </span>
                </button>
                {traceable && (
                  <button
                    type="button"
                    aria-label={`Trace cable for ${p.interfaceName}`}
                    title={isTraced ? 'Clear cable trace' : 'Trace cable end-to-end through patch panels'}
                    onClick={() => (isTraced ? clearTrace() : handleTrace(p.interfaceName, p.cableId))}
                    style={{
                      flexShrink: 0,
                      border: `1px solid ${isTraced ? '#f59e0b' : '#e2e8f0'}`,
                      background: isTraced ? '#fef3c7' : '#ffffff',
                      color: isTraced ? theme.cable.highlight : '#64748b',
                      borderRadius: 4,
                      padding: '2px 5px',
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                      fontSize: 11,
                      lineHeight: '14px',
                    }}
                  >
                    ↯
                  </button>
                )}
                {canGraph && (
                  <button
                    type="button"
                    aria-label={`Traffic history for ${p.interfaceName}`}
                    title={histOpen ? 'Hide traffic history' : 'Show traffic history'}
                    onClick={() => setExpandedHistoryPort((cur) => (cur === histKey || cur === p.interfaceName ? null : histKey))}
                    style={{
                      flexShrink: 0,
                      border: `1px solid ${histOpen ? '#93c5fd' : '#e2e8f0'}`,
                      background: histOpen ? '#eff6ff' : '#ffffff',
                      borderRadius: 4,
                      padding: '3px 4px',
                      cursor: 'pointer',
                    }}
                  >
                    <ChartIcon active={histOpen} />
                  </button>
                )}
              </div>
              {histOpen && (
                <PortInlineHistory
                  deviceName={device.name}
                  iface={p.interfaceName}
                  fallbackDevice={fallbackDevice}
                  fallbackIface={fallbackIface}
                  capacityBps={rawLive?.capacityBps ?? null}
                />
              )}
            </div>
          )
        })}
      </Section>

      {opticEntries.length > 0 && (
        <Section title={`Optics (gNMI) (${opticEntries.length})`}>
          {opticTypeSummary.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
              {opticTypeSummary.map(([pmd, count]) => (
                <span
                  key={pmd}
                  style={{
                    fontSize: 9.5,
                    fontWeight: 600,
                    padding: '1px 5px',
                    borderRadius: 4,
                    background: '#eef2ff',
                    color: '#3730a3',
                    border: '1px solid #c7d2fe',
                  }}
                >
                  {`${count}× ${pmd}`}
                </span>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            {(showAllOptics ? opticEntries : opticEntries.slice(0, 12)).map(([ifName, op]) => {
              const adminDown = isPortAdminDown(
                liveIface(deviceIfaces, ifName)?.adminState ?? retainedAdminStates.get(ifName.toLowerCase()),
              )
              const badge = adminDown ? null : opticBadge(op)
              const extraTip = formatOpticTooltip(op)
              const tipParts: string[] = []
              if (op.txMinDbm !== null) tipParts.push(`TX ${formatOpticPower(op.txMinDbm, op.txMaxDbm)}`)
              if (extraTip) tipParts.push(extraTip)
              const effectiveSev = adminDown ? 'ok' : op.rxCdrLol || op.faultCondition ? 'crit' : op.severity
              const envParts = formatOpticDomEnvParts(op)
              return (
                <div
                  key={ifName}
                  title={tipParts.length > 0 ? tipParts.join(' · ') : undefined}
                  style={{ display: 'flex', flexDirection: 'column', gap: 1, fontSize: 10.5 }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span style={{ color: '#334155', display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ifName}</span>
                      {op.pmd && (
                        <span
                          style={{
                            fontSize: 9,
                            fontWeight: 700,
                            padding: '0 4px',
                            borderRadius: 3,
                            background: '#eef2ff',
                            color: '#3730a3',
                            border: '1px solid #c7d2fe',
                            flexShrink: 0,
                          }}
                        >
                          {op.pmd}
                        </span>
                      )}
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                      {op.domSupported === false ? (
                        <span style={{ color: '#94a3b8', fontSize: 9.5 }}>DOM n/a</span>
                      ) : (
                        <span
                          style={{
                            color:
                              effectiveSev === 'crit'
                                ? '#b91c1c'
                                : effectiveSev === 'warn'
                                  ? '#b45309'
                                  : '#475569',
                            fontWeight: effectiveSev !== 'ok' ? 600 : undefined,
                            fontSize: 10,
                          }}
                        >
                          {formatOpticPower(op.rxMinDbm, op.rxMaxDbm)}
                        </span>
                      )}
                      {adminDown ? (
                        <span
                          style={{
                            fontSize: 8.5,
                            fontWeight: 700,
                            padding: '0 4px',
                            borderRadius: 3,
                            background: '#f1f5f9',
                            color: '#64748b',
                          }}
                        >
                          ADMIN DOWN
                        </span>
                      ) : (
                        badge && (
                          <span
                            style={{
                              fontSize: 8.5,
                              fontWeight: 700,
                              padding: '0 4px',
                              borderRadius: 3,
                              background: badge.bg,
                              color: badge.color,
                            }}
                          >
                            {badge.label}
                          </span>
                        )
                      )}
                    </span>
                  </div>
                  {envParts.length > 0 && (
                    <div style={{ fontSize: 9.5, color: '#64748b', textAlign: 'right' }}>
                      {envParts.join(' · ')}
                    </div>
                  )}
                </div>
              )
            })}
            {opticEntries.length > 12 && (
              <button
                type="button"
                onClick={() => setShowAllOptics((v) => !v)}
                style={{ ...traceBtn, alignSelf: 'flex-start', marginTop: 4 }}
              >
                {showAllOptics ? 'show fewer' : `show all ${opticEntries.length} optics`}
              </button>
            )}
          </div>
        </Section>
      )}

      {backend === 'infrahub' && (
        <div style={{ color: '#94a3b8', fontSize: 11, marginBottom: 14 }}>
          Cable trace through patch panels — not available on this backend
        </div>
      )}

      {backend === 'netbox' && activeTrace && (
        <Section title="Cable trace">
          <TracePathDiagram trace={activeTrace} onJump={jumpToDevice} />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
            <span style={{ color: '#64748b', fontSize: 10 }}>
              {activeTrace.cableIds.length} cable{activeTrace.cableIds.length !== 1 ? 's' : ''}
              {activeTrace.panelCount > 0 && ` · through ${activeTrace.panelCount} patch panel${activeTrace.panelCount !== 1 ? 's' : ''}`}
            </span>
            <span style={{ display: 'flex', gap: 6 }}>
              {siteName && (
                <button onClick={() => zoomToSite(siteName)} title="zoom out to the room — the traced run glows on the tray" style={traceBtn}>
                  view in site
                </button>
              )}
              <button onClick={clearTrace} style={traceBtn}>
                clear
              </button>
            </span>
          </div>
        </Section>
      )}

      {!napalmAvailable && !effectiveLiveDevice && !napalmTargets.useGnmiIfaces && gnmiLldp === undefined && (
        <div style={{ color: '#94a3b8', marginBottom: 14 }}>
          live data unavailable{backend === 'netbox' && ' — NetBox NAPALM plugin not detected'}
        </div>
      )}

      {napalmTargets.showFactsSection && (
        <Section title="Facts (NAPALM)">
          <Status query={facts} label="facts" />
          {facts.data && (
            <>
              <Row k="hostname" v={facts.data.fqdn || facts.data.hostname} />
              <Row k="os" v={facts.data.os_version} />
              <Row k="serial" v={facts.data.serial_number} />
              <Row k="uptime" v={formatUptime(facts.data.uptime)} />
            </>
          )}
        </Section>
      )}

      {napalmTargets.showEnvSection && (
        <Section title="Environment">
          <Status query={env} label="environment" />
          {env.data?.cpu &&
            Object.entries(env.data.cpu).slice(0, 4).map(([cpu, v]) => (
              <Row key={cpu} k={`cpu ${cpu}`} v={`${v['%usage'] ?? '?'}%`} />
            ))}
          {env.data?.memory?.used_ram !== undefined && env.data.memory.available_ram !== undefined && (
            <Row
              k="memory"
              v={`${Math.round((env.data.memory.used_ram / env.data.memory.available_ram) * 100)}% used`}
            />
          )}
          {env.data?.temperature &&
            Object.entries(env.data.temperature)
              .filter(([, v]) => typeof v.temperature === 'number')
              .slice(0, 6)
              .map(([sensor, v]) => <Row key={sensor} k={sensor} v={`${v.temperature}°C`} />)}
        </Section>
      )}

      {(napalmAvailable || gnmiLldp !== undefined) && (
        <Section title={`LLDP audit — ${sourceName(backend)} vs reality`}>
          <LldpAudit
            key={device.id}
            device={device}
            cables={documented}
            gnmiLldp={gnmiLldp}
            napalmAvailable={napalmAvailable}
          />
        </Section>
      )}

      {napalmTargets.useGnmiIfaces ? (
        <Section title={`Interfaces (gNMI) (${gnmiIfaceRows.length})`}>
          {gnmiIfaceRows.map((i) => {
            const histKey = `gnmi:${i.name}`
            const histOpen = historyAvailable && expandedHistoryPort === histKey
            return (
              <Fragment key={i.name}>
                <Row
                  k={i.name}
                  v={
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span
                        style={{
                          color: i.status === 'up' ? '#16a34a' : i.status === 'down' ? '#dc2626' : '#cbd5e1',
                        }}
                      >
                        {i.status === 'up' ? '● up' : i.status === 'down' ? '● down' : '○ disabled'}
                      </span>
                      {historyAvailable && (
                        <button
                          type="button"
                          aria-label={`Traffic history for ${i.name}`}
                          title={histOpen ? 'Hide traffic history' : 'Show traffic history'}
                          onClick={() => setExpandedHistoryPort((cur) => (cur === histKey ? null : histKey))}
                          style={{
                            border: `1px solid ${histOpen ? '#93c5fd' : '#e2e8f0'}`,
                            background: histOpen ? '#eff6ff' : '#ffffff',
                            borderRadius: 4,
                            padding: '2px 4px',
                            cursor: 'pointer',
                          }}
                        >
                          <ChartIcon active={histOpen} />
                        </button>
                      )}
                    </span>
                  }
                />
                {histOpen && (
                  <PortInlineHistory deviceName={device.name} iface={i.name} capacityBps={i.capacityBps} />
                )}
              </Fragment>
            )
          })}
        </Section>
      ) : (
        napalmTargets.ifacesId !== null && (
          <Section title={`Interfaces${ifaces.data ? ` (${Object.keys(ifaces.data).length})` : ''}`}>
            <Status query={ifaces} label="interfaces" />
            {ifaces.data &&
              Object.entries(ifaces.data)
                .filter(([name]) => !/^(lo|pfh|pfe|em|fxp|fti|cbp|pip|irb|vtep|esi|tap|dsc|gre|ipip|jsrv|lsi|mtun|pimd|pime|rbeb|vme)/.test(name))
                .slice(0, 40)
                .map(([name, i]) => {
                  const histKey = `napalm:${name}`
                  const histOpen = historyAvailable && expandedHistoryPort === histKey
                  const capBps = i.speed && i.speed > 0 ? i.speed * 1_000_000 : null
                  return (
                    <Fragment key={name}>
                      <Row
                        k={name}
                        v={
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ color: i.is_up ? '#16a34a' : i.is_enabled ? '#dc2626' : '#cbd5e1' }}>
                              {i.is_up ? '● up' : i.is_enabled ? '● down' : '○ disabled'}
                            </span>
                            {historyAvailable && (
                              <button
                                type="button"
                                aria-label={`Traffic history for ${name}`}
                                title={histOpen ? 'Hide traffic history' : 'Show traffic history'}
                                onClick={() => setExpandedHistoryPort((cur) => (cur === histKey ? null : histKey))}
                                style={{
                                  border: `1px solid ${histOpen ? '#93c5fd' : '#e2e8f0'}`,
                                  background: histOpen ? '#eff6ff' : '#ffffff',
                                  borderRadius: 4,
                                  padding: '2px 4px',
                                  cursor: 'pointer',
                                }}
                              >
                                <ChartIcon active={histOpen} />
                              </button>
                            )}
                          </span>
                        }
                      />
                      {histOpen && (
                        <PortInlineHistory deviceName={device.name} iface={name} capacityBps={capBps} />
                      )}
                    </Fragment>
                  )
                })}
          </Section>
        )
      )}
      </div>
    </div>
  )
}
