import { useState } from 'react'
import type { StatusSummaryResponse } from '@net3d/shared'
import { theme } from '../theme'

export interface StatusPillState {
  dotColor: string
  detail: string
  title: string
}

export function formatStatusPillState(
  summary: StatusSummaryResponse | undefined,
  isLoading: boolean,
  isError: boolean,
): StatusPillState {
  if (isLoading && !summary) {
    return {
      dotColor: '#94a3b8',
      detail: 'checking…',
      title: 'Checking system & telemetry status…',
    }
  }
  if (isError || !summary) {
    return {
      dotColor: theme.alert.down,
      detail: 'unreachable',
      title: 'System status endpoint unreachable — click to open Status page',
    }
  }
  if (summary.overall === 'disabled') {
    return {
      dotColor: summary.sot.reachable ? '#64748b' : theme.alert.warn,
      detail: summary.sot.reachable ? 'collector off' : 'SoT degraded',
      title: 'NetStateX collector disabled — click to inspect system status',
    }
  }
  if (summary.overall === 'unreachable') {
    return {
      dotColor: theme.alert.down,
      detail: 'collector down',
      title: 'NetStateX collector unreachable — click for diagnostics',
    }
  }
  const dotColor = summary.overall === 'healthy' ? theme.cable.up : theme.alert.warn
  const detail = `${summary.collector.devicesLive}/${summary.collector.devicesTotal} live`
  const staleNote = summary.collector.devicesStale > 0 ? ` (${summary.collector.devicesStale} stale)` : ''
  return {
    dotColor,
    detail,
    title: `System & telemetry status: ${summary.overall}${staleNote} — click for details`,
  }
}

export interface StatusButtonProps {
  summary: StatusSummaryResponse | undefined
  isLoading: boolean
  isError: boolean
  onOpen: () => void
}

/** Compact map HUD button; App places it top right, after the source switch. */
export function StatusButton({ summary, isLoading, isError, onOpen }: StatusButtonProps) {
  const [hovered, setHovered] = useState(false)
  const pill = formatStatusPillState(summary, isLoading, isError)

  return (
    <button
      type="button"
      onClick={onOpen}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={pill.title}
      aria-label={`System and telemetry status: ${pill.detail}`}
      style={{
        display: 'inline-flex',
        flexShrink: 0,
        alignItems: 'center',
        gap: 7,
        height: 34,
        padding: '0 11px',
        background: theme.hud.background,
        color: theme.text.primary,
        border: `1px solid ${hovered ? theme.hud.accent : theme.hud.border}`,
        borderRadius: 8,
        boxShadow: theme.hud.shadow,
        fontFamily: 'ui-monospace, monospace',
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: 7,
          height: 7,
          borderRadius: '50%',
          background: pill.dotColor,
          display: 'inline-block',
          flexShrink: 0,
        }}
      />
      <span>Status</span>
      <span style={{ color: '#64748b', fontWeight: 500 }}>{pill.detail}</span>
    </button>
  )
}
