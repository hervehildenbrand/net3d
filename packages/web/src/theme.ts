/** Single source of truth for the light visual style. */
export const theme = {
  map: {
    background: '#f4f6f8',
    // Site markers, coloured by DC role (matches the SiteTooltip role badge).
    marker: { color: '#0284c7', fill: '#38bdf8' }, // compute (default)
    markerPop: { color: '#c2410c', fill: '#f97316' }, // point of presence
    markerOther: { color: '#64748b', fill: '#94a3b8' }, // untyped
    circuit: '#0ea5e9',
  },
  scene: {
    background: '#fafbfc',
    floor: '#f1f5f9',
    buildingShell: '#cbd5e1',
    buildingShellOpacity: 0.18,
    rack: '#8aa5bd',
    rackHover: '#5d87ab',
    /** Non-matching racks when a role highlight is active — recede behind the markers. */
    rackDimmed: '#3c4a59',
    rackShell: '#dbe5ee',
    rackShellEdges: '#94a8bb',
  },
  text: {
    primary: '#1e293b',
    secondary: '#475569',
    muted: '#94a3b8',
    onScene: '#334155',
  },
  hud: {
    background: 'rgba(255, 255, 255, 0.94)',
    border: '#cbd5e1',
    shadow: '0 1px 3px rgba(15, 23, 42, 0.1)',
    accent: '#0891b2',
    /** Darker cyan for >= 4.5:1 WCAG AA text on light and tinted HUD surfaces. */
    accentText: '#0e7490',
  },
  // A/B redundant power: feed A = amber (the power-cable hue), feed B = blue for
  // a clear two-side contrast; PDU rails share their feed's color.
  power: {
    feedA: '#b45309',
    feedB: '#2563eb',
    panel: '#334155',
  },
  // Device-specs heatmap ramp: cool low -> warm high, with a distinct slate for
  // devices that carry no value for the active metric. Stops are exact so the
  // gradient endpoints/midpoint land on these colors verbatim.
  heatmap: {
    low: '#2563eb', // blue (low capacity)
    mid: '#facc15', // yellow (mid)
    high: '#dc2626', // red (high capacity)
    noData: '#475569', // slate (metric not populated)
  },
  cable: {
    fallback: '#0ea5e9',
    lldp: '#06b6d4',
    up: '#16a34a',
    down: '#dc2626',
    mgmt: '#d97706',
    // selected/hovered device's whole bundle, so it reads as one set
    highlight: '#f59e0b',
    // grouping by physical medium when NetBox gives no explicit color
    medium: {
      fiber: '#7c3aed', // violet
      copper: '#0ea5e9', // sky
      dac: '#0d9488', // teal
      power: '#b45309', // dark amber
      other: '#64748b', // slate
    },
    // grouping by interface line rate (bandwidth coloring), cool low → warm/bright high
    speed: {
      '1G': '#94a3b8', // slate
      '10G': '#0ea5e9', // sky
      '25G': '#14b8a6', // teal
      '40G': '#22c55e', // green
      '100G': '#8b5cf6', // violet
      '400G': '#ec4899', // magenta
    },
  },
  // Logical view tier colors
  tier: {
    remote: '#8b5cf6', // purple
    core: '#dc2626',   // red
    spine: '#f97316',  // orange
    leaf: '#22c55e',   // green
    end: '#64748b',    // slate
  },
  // Swimlanes protocol layers: the view's paths and the Layers panel toggles (its legend)
  swimlane: {
    isis: '#8b5cf6',
    ospf: '#16a34a',
    evpnBgp: '#9333ea',
    borderBgp: '#ea580c',
    vxlan: '#06b6d4',
  },
  // Two-tier link alert palette: crimson strictly for DOWN outages, warm amber-orange for
  // active errors / BFD DOWN / critical optics / active DDoS scrubbing, static amber for warnings.
  alert: {
    down: '#dc2626',
    downDark: '#b91c1c',
    downBg: '#fef2f2',
    downBorder: '#fca5a5',
    error: '#ea580c',
    errorGlow: '#f97316',
    errorDark: '#c2410c',
    errorBg: '#fff7ed',
    errorBorder: '#fdba74',
    warn: '#d97706',
    warnDark: '#b45309',
    warnBg: '#fffbeb',
  },
  // Backbone link reliability SLA grading palette
  reliability: {
    fourNines: '#16a34a',
    threeNines: '#0d9488',
    degraded: '#d97706',
    poor: '#ea580c',
    critical: '#dc2626',
    noData: '#94a3b8',
    maint: '#64748b',
  },
} as const
