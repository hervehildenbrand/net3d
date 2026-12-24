import type { Capabilities } from '../hooks/useCapabilities'
import type { ViewLevel } from '../store/useAppStore'

export type HelpTab = ViewLevel | 'words'
export type HelpNeed =
  | 'telemetry' | 'history' | 'napalm' | 'power'
  | 'discovery' | 'anyPower' | 'layoutEdit' | 'physicalMap' | 'netbox' | 'signIn' | 'sourceSwitch'
export type HelpContext = Record<HelpNeed, boolean>
export interface HelpLine { text: string; needs: HelpNeed[] }
export interface HelpTopic {
  id: string
  title: string
  /** Small heading shown when it differs from the previous topic's. */
  group?: string
  /** All must hold. */
  needs?: HelpNeed[]
  lines: (string | HelpLine)[]
}
export interface VisibleTopic { id: string; title: string; group?: string; lines: string[] }
export interface HelpWord { term: string; meaning: string }
export interface HelpContent { topics: Record<ViewLevel, HelpTopic[]>; words: HelpWord[] }
export interface HelpPick { tab: HelpTab; atLevel: ViewLevel }

export function helpContext(
  caps: Capabilities,
  auth: { authEnabled: boolean; canViewPhysicalMap: boolean; sourceSwitch?: boolean },
): HelpContext {
  const telemetry = caps.telemetryAvailable
  const napalm = caps.napalmAvailable
  const power = caps.powerTelemetryAvailable
  return {
    telemetry,
    history: caps.historyAvailable,
    napalm,
    power,
    discovery: napalm || telemetry,
    anyPower: telemetry || power,
    layoutEdit: caps.layoutEditable === true || caps.layoutPreview === true,
    physicalMap: auth.canViewPhysicalMap,
    netbox: caps.backend === 'netbox',
    signIn: auth.authEnabled,
    sourceSwitch: auth.sourceSwitch === true,
  }
}

const met = (needs: readonly HelpNeed[] | undefined, ctx: HelpContext) => (needs ?? []).every((n) => ctx[n])

export function visibleTopics(topics: readonly HelpTopic[], ctx: HelpContext): VisibleTopic[] {
  const out: VisibleTopic[] = []
  for (const t of topics) {
    if (!met(t.needs, ctx)) continue
    const lines = t.lines
      .filter((l) => typeof l === 'string' || met(l.needs, ctx))
      .map((l) => (typeof l === 'string' ? l : l.text))
    if (lines.length === 0) continue
    out.push(t.group === undefined ? { id: t.id, title: t.title, lines } : { id: t.id, title: t.title, group: t.group, lines })
  }
  return out
}

export function activeHelpTab(level: ViewLevel, picked: HelpPick | null): HelpTab {
  return picked && picked.atLevel === level ? picked.tab : level
}
