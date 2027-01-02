// Pure, deterministic traffic model for the showcase telemetry simulator: no I/O, no clock and no
// randomness, so every run, every net3d instance and every test sees the same rate for a (link, time).

/** Showcase seed role names (NetBox + Infrahub) whose ports are monitored: switches and routers only. */
export const MONITORED_ROLES = new Set(['Core', 'Spine', 'Leaf', 'OOB']) // ponytail: showcase names only; make it an env list if pointed at another SoT

/** FNV-1a, 32-bit unsigned. */
export function hash(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193)
  return h >>> 0
}

const unit = (str) => hash(str) / 2 ** 32 // uniform in [0, 1)

/** Port line rate in bps from a NetBox/Infrahub interface type slug; null when unknown (LAG, virtual, ...). */
export function capacityFromIfaceType(type) {
  const g = /^(\d+)gbase/i.exec(type ?? '')
  if (g) return Number(g[1]) * 1e9
  return /^1000base/i.test(type ?? '') ? 1e9 : null
}

/**
 * bps for one direction of one link at tMs: a hashed log-uniform base (0.05 %–60 % of capacity, so the
 * whole 0.01–100 % colour scale is used) × a day/night swing on the sender's local solar hour
 * × two hashed 20–120 s sines (±15 % together), clamped to capacity.
 */
export function rateBps(key, tMs, lonDeg, capBps) {
  const cap = capBps ?? 1e9 // unknown port type: bps only, never a % (capacity_bps stays null)
  const base = 0.0005 * 1200 ** unit(key)
  const hour = tMs / 3.6e6 + lonDeg / 15
  const day = 0.65 + 0.35 * Math.sin((2 * Math.PI * (hour - 9)) / 24) // 0.3 at 03:00, 1.0 at 15:00 local
  let wobble = 1
  for (const n of [1, 2]) {
    const periodMs = 20_000 + 100_000 * unit(`${key}#p${n}`)
    wobble += 0.075 * Math.sin(2 * Math.PI * (tMs / periodMs + unit(`${key}#f${n}`)))
  }
  return Math.round(Math.min(cap, cap * base * day * wobble))
}

/** ~1.5 % of devices (hashed) report STALE for 60 s of every 10 min, each at its own hashed offset. */
export function isStale(device, tMs) {
  if (unit(`${device}#stale`) >= 0.015) return false
  const s = (tMs / 1000 - 600 * unit(`${device}#phase`)) % 600
  return (s < 0 ? s + 600 : s) < 60
}

const isPort = (e) => e?.kind === 'device' && e.termType === 'interface' && !!e.deviceName && !!e.name
const portId = (e) => `${e.deviceName}|${e.name}`
// one traffic direction; both ends of a link hold the same object, so a.tx === b.rx by construction
const flow = (key, lon, ...ends) => {
  const caps = ends.map((e) => capacityFromIfaceType(e.ifaceType)).filter((c) => c !== null)
  return { key, lon, capBps: caps.length ? Math.min(...caps) : null }
}

/**
 * sites: [{ lon, detail }] with detail = net3d's GET /api/sites/:name payload. Returns
 * Map<deviceName, Map<ifaceName, { capBps, tx, rx, description, cid }>> for monitored devices' cabled
 * interfaces, plus the edge routers' uncabled BGP peer ports (allSites: every known site, so those stay
 * on the routers bgpFor picks when this round misses one).
 * Direct device↔device cables share per-cable flows; circuit cables share per-cid flows with the ends
 * ordered by device name (A and Z agree whichever site loads first); anything else (patch-panel
 * routed, dangling) gets its own per-port flows.
 */
export function buildInventory(sites, monitoredRoles = MONITORED_ROLES, allSites = sites) {
  const monitored = new Set(
    sites.flatMap(({ detail }) =>
      detail.racks.flatMap((r) => r.devices).filter((d) => monitoredRoles.has(d.roleName)).map((d) => d.name),
    ),
  )
  const inv = new Map()
  const add = (e, tx, rx, description, cid) => {
    if (!monitored.has(e.deviceName)) return
    if (!inv.has(e.deviceName)) inv.set(e.deviceName, new Map())
    const ports = inv.get(e.deviceName)
    // ponytail: several NET3D_URLS union by device+port name, first URL wins; backends that cable different circuits to the same port names need one sim each
    if (!ports.has(e.name)) ports.set(e.name, { capBps: capacityFromIfaceType(e.ifaceType), tx, rx, description, cid })
  }
  const circuits = new Map() // cid -> [{ e, lon }]
  for (const { lon, detail } of sites) {
    for (const { id, a, b } of detail.cables) {
      const cid = [a, b].find((e) => e?.kind === 'circuit' && e.name)?.name
      if (cid) {
        const e = [a, b].find(isPort)
        if (!e) continue
        if (!circuits.has(cid)) circuits.set(cid, [])
        const ends = circuits.get(cid)
        if (!ends.some((x) => portId(x.e) === portId(e))) ends.push({ e, lon })
      } else if (isPort(a) && isPort(b)) {
        const ab = flow(`${id}>`, lon, a, b)
        const ba = flow(`${id}<`, lon, a, b)
        add(a, ab, ba, `${b.deviceName}:${b.name}`)
        add(b, ba, ab, `${a.deviceName}:${a.name}`)
      } else {
        // ponytail: panel-routed ends move independently; follow the cable trace if both ends must agree
        for (const e of [a, b].filter(isPort)) add(e, flow(`${portId(e)}>`, lon, e), flow(`${portId(e)}<`, lon, e))
      }
    }
  }
  for (const [cid, ends] of circuits) {
    const [x, y = x] = ends.sort((p, q) => (portId(p.e) < portId(q.e) ? -1 : 1))
    const ab = flow(`${cid}>`, x.lon, x.e, y.e) // each direction follows its sender's sun
    const ba = flow(`${cid}<`, y.lon, x.e, y.e)
    add(x.e, ab, ba, `CORE: ${cid}`, cid)
    add(y.e, ba, ab, `CORE: ${cid}`, cid)
  }
  for (const { device, name, ifaceType, lon, description } of edgePortsFor(allSites, monitoredRoles)) {
    const e = { deviceName: device, name, ifaceType }
    add(e, flow(`${portId(e)}>`, lon, e), flow(`${portId(e)}<`, lon, e), description)
  }
  return inv
}

/** True for JunOS/core router names using token boundaries so site codes like NRT1 are not matched as rt. */
export const isCoreDevice = (name) => /(?:^|[-_.])(?:core|rt[a-z]*|pe|inet|rr)(?:$|[-_.\d])/i.test(name)

/** True for OOB management switches. */
export const isOobDevice = (name) => /(?:^|[-_.])oob(?:$|[-_.\d])/i.test(name)

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** Rank of each circuit on the failure timetable: its place in the sorted list of circuit ids. */
export function circuitRanks(inv) {
  const cids = new Set([...inv.values()].flatMap((ports) => [...ports.values()].flatMap((p) => p.cid ?? [])))
  return new Map([...cids].sort().map((cid, rank) => [cid, rank]))
}

const shortOutageMinutes = (slot) => 5 + (hash(`dur${slot}`) % 41)

/**
 * State of the circuit of this rank (of n) at tMs: a timetable in UTC, so live data, charts and generated
 * history agree. One circuit is in maintenance each day. Of every fifth circuit, one is cut for the first
 * 3 of every 4 days and one drops for 5–45 min in every 6 h. The circuit of rank 1 drops for a minute
 * every half hour.
 */
export function backboneLinkStateAt(rank, n, tMs) {
  if (tMs <= 0) return 'up'
  if (rank === Math.floor(tMs / DAY_MS) % n) return 'maint'
  const pick = (key) => 5 * (hash(key) % Math.ceil(n / 5)) // ranks 0, 5, 10, … can fail
  if (tMs % (4 * DAY_MS) < 3 * DAY_MS && rank === pick(`cut${Math.floor(tMs / (4 * DAY_MS))}`)) return 'down'
  const slot = Math.floor(tMs / (6 * HOUR_MS))
  const minutesIn = (tMs % (6 * HOUR_MS)) / MINUTE_MS - 30
  if (minutesIn >= 0 && minutesIn < shortOutageMinutes(slot) && rank === pick(`short${slot}`)) return 'down'
  if (rank === 1 && tMs % (30 * MINUTE_MS) < MINUTE_MS) return 'down'
  return 'up'
}

const noErrors = () => ({ count: 0, rate: 0 })

/**
 * Receive errors of the circuit of this rank at tMs: rank 2, which the timetable above never cuts, gets 3
 * at each full hour (UTC). The count starts again every 30 days; the rate shows for the first 10 seconds.
 */
export function occasionalErrorsAt(rank, tMs) {
  if (rank !== 2) return noErrors()
  return { count: 3 * Math.floor((tMs % (30 * DAY_MS)) / HOUR_MS), rate: tMs % HOUR_MS < 10_000 ? 0.3 : 0 }
}

/** Every instant from fromMs to toMs at which some circuit may change state, in order. */
export function backboneChangePoints(fromMs, toMs) {
  const points = new Set()
  const every = (periodMs, offsetsOf) => {
    for (let k = Math.floor(fromMs / periodMs); k * periodMs <= toMs; k++) {
      for (const offset of offsetsOf(k)) points.add(k * periodMs + offset)
    }
  }
  every(DAY_MS, () => [0]) // maintenance, and both ends of a long cut
  every(6 * HOUR_MS, (slot) => [30 * MINUTE_MS, (30 + shortOutageMinutes(slot)) * MINUTE_MS])
  every(30 * MINUTE_MS, () => [0, MINUTE_MS])
  return [...points].filter((t) => t >= fromMs && t <= toMs).sort((a, b) => a - b)
}

const alwaysUp = () => 'up'

/** Each device's catalogue model and manufacturer, from the same site payloads as buildInventory. */
export const deviceMetaOf = (sites) =>
  new Map(
    sites.flatMap(({ detail }) =>
      detail.racks.flatMap((r) => r.devices).map((d) => [d.name, { model: d.model, manufacturer: d.manufacturer }]),
    ),
  )

/**
 * Deterministic synthetic DeviceDTO.facts for showcase devices at tMs. sot: the device's catalogue
 * model and manufacturer; about 1 % report another model, so net3d's model check has something to show.
 */
export function deviceFactsAt(name, tMs, sot = {}) {
  const h = unit(`${name}#facts`)
  const isJunos = isCoreDevice(name)
  const recentlyRebooted = h < 0.06
  const ageMs = recentlyRebooted ? Math.round((1 + h * 80) * 3_600_000) : Math.round((15 + h * 180) * 86_400_000)
  const bootTime = new Date(tMs - ageMs).toISOString()
  const cfgAgeMs = Math.max(60_000, Math.min(ageMs - 60_000, Math.round((2 + h * 72) * 3_600_000)))
  const clockSkewSeconds = h >= 0.99
    ? Math.round((45 + (h - 0.92) * 400) * 10) / 10
    : Math.round(((h - 0.45) * 0.2) * 1000) / 1000
  const replaced = !!sot.model && unit(`${name}#drift`) < 0.01
  const model = replaced ? 'SIM-REPLACED-UNIT' : sot.model
  return {
    hostname: `${name}.lab.example`,
    software_version: isJunos ? '24.4R2-S4.11-EVO' : '4.34.5M',
    boot_time: bootTime,
    last_config_change: new Date(tMs - cfgAgeMs).toISOString(),
    clock_skew_seconds: clockSkewSeconds,
    vendor: sot.manufacturer || (isJunos ? 'Juniper Networks' : 'Arista Networks'),
    model: model || (isJunos ? 'PTX10001-36MR' : 'DCS-7050SX3-48YC8'),
    serial_no: `SIM-${hash(name).toString(16).toUpperCase().padStart(8, '0')}`,
    hardware_version: '1.0',
    description: model || (isJunos ? 'PTX10001-36MR' : '48x25G + 8x100G leaf'),
    last_reboot_reason: recentlyRebooted ? 'REBOOT_POWER_FAILURE' : 'REBOOT_USER_INITIATED',
    last_reboot_time: bootTime,
  }
}

/**
 * Contract rows for GET /api/v1/devices/{device}/interfaces at tMs; null for an unknown device.
 * linkStateOf(device, port): 'up', 'down' or 'maint' (shut by an operator); no traffic unless up.
 * errorsOf(device, port): extra receive errors, as occasionalErrorsAt gives them; null while not known yet.
 */
export function interfacesAt(inv, device, tMs, linkStateOf = alwaysUp, errorsOf = noErrors) {
  const ports = inv.get(device)
  if (!ports) return null
  const stale = isStale(device, tMs)
  if (stale) {
    return [...ports].map(([name, p]) => ({
      interface: name,
      ...(p.description ? { description: p.description } : {}),
      telemetry_state: 'STALE',
      capacity_bps: p.capBps,
      rx_bps: null,
      tx_bps: null,
    }))
  }
  const isJunos = isCoreDevice(device)
  const bundle = isJunos ? 'ae0' : 'Port-Channel1'
  return [...ports].map(([name, p], portIdx) => {
    const linkState = linkStateOf(device, name)
    const isUp = linkState === 'up'
    const rxBps = isUp ? rateBps(p.rx.key, tMs, p.rx.lon, p.rx.capBps) : 0
    const txBps = isUp ? rateBps(p.tx.key, tMs, p.tx.lon, p.tx.capBps) : 0
    const hPort = hash(`${device}|${name}#w1`)
    const avgBytes = 350 + (hash(`${device}|${name}#pkt`) % 500)
    const rxPps = Math.round(rxBps / (8 * avgBytes))
    const txPps = Math.round(txBps / (8 * avgBytes))
    const rxMcast = Math.round(rxPps * 0.01)
    const rxBcast = Math.round(rxPps * 0.002)
    const txMcast = Math.round(txPps * 0.01)
    const txBcast = Math.round(txPps * 0.002)
    const hasFcs = hPort % 47 === 0
    const hasPause = !hasFcs && hPort % 31 === 0
    const fcsCount = hasFcs ? 12 + (hPort % 40) : 0
    const errors = errorsOf(device, name)
    const hasLacp = (p.capBps ?? 0) >= 1e10 && (hPort % 5 === 0 || (portIdx === 0 && ports.size > 1))
    const degradedLacp = hPort % 53 === 0
    return {
      interface: name,
      ...(p.description ? { description: p.description } : {}),
      oper_state: isUp ? 'UP' : 'DOWN',
      admin_state: linkState === 'maint' ? 'DOWN' : 'UP',
      mtu: (p.capBps ?? 0) >= 1e10 ? 9000 : 1500,
      telemetry_state: 'LIVE',
      rate_state: 'OK',
      capacity_bps: p.capBps,
      rx_bps: rxBps,
      tx_bps: txBps,
      rx_pps: rxPps,
      tx_pps: txPps,
      rx_errors: errors && fcsCount + errors.count,
      tx_errors: 0,
      rx_discards: 0,
      tx_discards: 0,
      rx_errors_rate: errors?.rate ?? 0,
      tx_errors_rate: 0,
      rx_discards_rate: 0,
      tx_discards_rate: 0,
      rx_fcs_errors: fcsCount,
      rx_fcs_errors_rate: hasFcs && isUp ? 0.2 : 0,
      rx_pause_packets: hasPause ? 150 + (hPort % 200) : 0,
      tx_pause_packets: 0,
      rx_pause_pps: hasPause && isUp ? 1.5 : 0,
      tx_pause_pps: 0,
      rx_unicast_pps: Math.max(0, rxPps - rxMcast - rxBcast),
      tx_unicast_pps: Math.max(0, txPps - txMcast - txBcast),
      rx_multicast_pps: rxMcast,
      tx_multicast_pps: txMcast,
      rx_broadcast_pps: rxBcast,
      tx_broadcast_pps: txBcast,
      carrier_transitions: hPort % 3,
      ...(hasLacp
        ? {
            aggregate_id: bundle,
            lacp: {
              bundle,
              sync_state: degradedLacp ? 'OUT_SYNC' : 'IN_SYNC',
              activity: 'ACTIVE',
              collecting: !degradedLacp,
              distributing: !degradedLacp,
              lacp_errors: degradedLacp ? 3 : 0,
              lacp_rx_errors: degradedLacp ? 2 : 0,
              lacp_tx_errors: degradedLacp ? 1 : 0,
              actor_sync_transitions: degradedLacp ? 4 : 1,
              partner_sync_transitions: degradedLacp ? 3 : 1,
              selected: !degradedLacp,
              timeout: 'FAST',
            },
          }
        : {}),
    }
  })
}

const OPTIC_SPEC_BY_BPS = [
  { minBps: 4e11, formFactor: 'QSFP-DD', vendorPart: 'QSFP-400G-DR4', pmd: 'ETH_400GBASE_DR4', lanes: 4, fecMode: 'FEC_RS' },
  { minBps: 1e11, formFactor: 'QSFP28', vendorPart: 'QSFP-100G-LR4-S', pmd: 'ETH_100GBASE_LR4', lanes: 4, fecMode: 'FEC_RS' },
  { minBps: 2.5e10, formFactor: 'SFP28', vendorPart: 'SFP-25G-SR-S', pmd: 'ETH_25GBASE_SR', lanes: 1, fecMode: 'FEC_RS' },
  { minBps: 1e10, formFactor: 'SFP+', vendorPart: 'SFP-10G-LR', pmd: 'ETH_10GBASE_LR', lanes: 1, fecMode: 'FEC_NONE' },
]

/** Contract rows for GET /api/v1/devices/{device}/optics at tMs; null for an unknown device. */
export function opticsAt(inv, device, tMs = Date.now()) {
  const ports = inv.get(device)
  if (!ports) return null
  const ts = new Date(tMs).toISOString()
  const stale = isStale(device, tMs)
  const out = []
  for (const [name, p] of ports) {
    if (p.capBps === null || p.capBps < 1e10) continue
    const spec = OPTIC_SPEC_BY_BPS.find((s) => p.capBps >= s.minBps) ?? OPTIC_SPEC_BY_BPS[OPTIC_SPEC_BY_BPS.length - 1]
    const h = hash(`${device}|${name}#optic`)
    const channels = Array.from({ length: spec.lanes }, (_, lane) => {
      const cdrLol = h % 73 === 0 && lane === 0
      return {
        index: lane,
        rx_power_dbm: cdrLol ? -30.0 : Math.round((-2.4 + ((h + lane * 17) % 20) * 0.1) * 100) / 100,
        tx_power_dbm: Math.round((0.4 + ((h + lane * 13) % 12) * 0.1) * 100) / 100,
        laser_bias_ma: Math.round((34.5 + ((h + lane * 7) % 10) * 0.4) * 10) / 10,
        rx_los: false,
        tx_fault: false,
        rx_cdr_lol: cdrLol,
      }
    })
    out.push({
      device,
      interface: name,
      present: true,
      form_factor: spec.formFactor,
      vendor: 'FINISAR CORP.',
      vendor_part: spec.vendorPart,
      serial_no: `OPT-${h.toString(16).toUpperCase().padStart(8, '0')}`,
      ethernet_pmd: spec.pmd,
      temperature_c: Math.round((33 + (h % 14) + Math.sin(tMs / 30_000) * 0.8) * 10) / 10,
      supply_voltage_v: Math.round((3.3 + ((h % 5) - 2) * 0.01) * 100) / 100,
      fec_mode: spec.fecMode,
      fec_status: 'FEC_STATUS_LOCKED',
      fec_corrected_bits: 120 + (h % 5000),
      fec_uncorrectable_blocks: h % 61 === 0 ? 1 : 0,
      fault_condition: h % 79 === 0,
      thresholds: {
        rx_high_alarm_dbm: 4.5,
        rx_high_warn_dbm: 2.4,
        rx_low_warn_dbm: -10.3,
        rx_low_alarm_dbm: -13.3,
        tx_high_alarm_dbm: 4.5,
        tx_high_warn_dbm: 2.4,
        tx_low_warn_dbm: -8.4,
        tx_low_alarm_dbm: -11.4,
      },
      channels,
      telemetry_state: stale ? 'STALE' : 'LIVE',
      last_update: ts,
    })
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// Protocol fabrication for /links, /isis/adjacencies, /isis/topology, /ospf/adjacencies
// ─────────────────────────────────────────────────────────────────────────────

/** Locally administered MAC from hash (private, deterministic). */
const localMac = (str) => {
  const h = hash(str)
  // Locally administered unicast: second-lowest bit of first byte = 1, lowest bit = 0
  const bytes = [(h >>> 24) | 0x02, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff, hash(`${str}#4`) & 0xff, hash(`${str}#5`) & 0xff]
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join(':')
}

/** IS-IS system-id from device name (deterministic, three groups of four hex digits). */
const systemId = (name) => {
  const h = hash(name)
  const h2 = hash(`${name}#sid`)
  // Contract: three dot-separated groups of four lowercase hex digits (0000.0000.0001)
  return [h >>> 16, h & 0xffff, h2 >>> 16]
    .map((w) => w.toString(16).padStart(4, '0'))
    .join('.')
}

/** RFC 5737 address from device name (deterministic, within 192.0.2.x). */
const rfc5737Addr = (name, suffix = 0) => `192.0.2.${(hash(`${name}#${suffix}`) % 254) + 1}`

const unitInterface = (iface) => `${iface}.0`

/** Fixed timestamp for deterministic protocol output (the simulator serves fabricated data). */
const FIXED_TS = '2026-01-01T00:00:00.000Z'

/** True for Arista fabric switches (Spine/Leaf/Border-Leaf); excludes Core/router and OOB devices. */
export const isFabricSwitch = (name) => !isCoreDevice(name) && !isOobDevice(name)

const isSpineRole = (role) => role === 'Spine' || /spine/i.test(role ?? '')
const isLeafRole = (role) =>
  role === 'Leaf' || (/leaf|border/i.test(role ?? '') && !/core|oob|spine/i.test(role ?? ''))

/** Unmonitored far end port_id: hashed share gets MAC-like, rest omit it (null). */
const unmonitoredPortId = (deviceName) => hash(deviceName) % 2 === 0 ? localMac(`${deviceName}#port`) : null

/**
 * Fabricate /links, /isis/adjacencies, /isis/topology, /ospf/adjacencies from SoT data.
 * @param sites - [{ lon, detail }] from net3d's /api/sites/:name
 * @param opts - { lsdb: boolean, ospf: boolean }
 * @param monitoredRoles - Set of role names to consider monitored (default: MONITORED_ROLES)
 */
export function protocolsFor(sites, { lsdb = true, ospf = true }, monitoredRoles = MONITORED_ROLES) {
  const links = []
  const isisAdjacencies = []
  const ospfAdjacencies = []

  // Build device-to-role map and monitored set
  const deviceRole = new Map()
  for (const { detail } of sites) {
    for (const rack of detail.racks) {
      for (const d of rack.devices) {
        deviceRole.set(d.name, d.roleName)
      }
    }
  }
  const monitored = new Set([...deviceRole].filter(([, r]) => monitoredRoles.has(r)).map(([n]) => n))

  // Find server racks (racks containing non-monitored devices, no monitored devices)
  const serverRacks = new Set()
  for (const { detail } of sites) {
    for (const rack of detail.racks) {
      const hasMonitored = rack.devices.some((d) => monitored.has(d.name))
      const hasUnmonitored = rack.devices.some((d) => !monitored.has(d.name) && !['Patch-panel', 'PDU'].includes(deviceRole.get(d.name)))
      if (!hasMonitored && hasUnmonitored) serverRacks.add(rack.name)
    }
  }

  // Track which monitored devices have been connected to BMC
  const bmcAssigned = new Set()

  // Track emitted link keys to emit confirmed pairs once
  const emittedLinkKeys = new Set()

  const pushOspfPair = (a, b, networkInstance) => {
    for (const [local, remote] of [[a, b], [b, a]]) {
      ospfAdjacencies.push({
        device: local.deviceName,
        network_instance: networkInstance,
        process: '1',
        area: '0.0.0.0',
        interface: local.name,
        neighbor_router_id: rfc5737Addr(remote.deviceName),
        state: 'FULL',
        neighbor_address: rfc5737Addr(remote.deviceName, 1),
        priority: 1,
        designated_router: '0.0.0.0',
        backup_designated_router: '0.0.0.0',
        up_since: FIXED_TS,
        telemetry_state: 'LIVE',
        last_update: FIXED_TS,
      })
    }
  }

  const emitOspfIfPair = (aEnd, bEnd) => {
    if (!ospf) return
    if (!monitored.has(aEnd.deviceName) || !monitored.has(bEnd.deviceName)) return
    const aRole = deviceRole.get(aEnd.deviceName)
    const bRole = deviceRole.get(bEnd.deviceName)
    if ((aRole === 'Core' && isSpineRole(bRole)) || (isSpineRole(aRole) && bRole === 'Core')) {
      pushOspfPair(aEnd, bEnd, 'DEFAULT')
    } else if ((isSpineRole(aRole) && isLeafRole(bRole)) || (isLeafRole(aRole) && isSpineRole(bRole))) {
      pushOspfPair(aEnd, bEnd, 'default')
    }
  }

  // Track cabled ports for BMC assignment
  const cabledPorts = new Map() // device -> Set of port names

  // Collect circuit terminations for cross-site join (cid -> [{iface, role, monitored}])
  const circuitEnds = new Map()
  // Track core pairs joined over circuits for LSDB links
  const circuitCorePairs = []

  // ponytail: follow front/rear-port pairs for panel-routed cables (FrontPort exposes pairedPort; mirror to RearPort)
  const pairedPorts = new Map() // (deviceName, portName) -> pairedPortName
  for (const { detail } of sites) {
    for (const c of detail.cables) {
      for (const e of [c.a, c.b]) {
        if ((e?.termType === 'front-port' || e?.termType === 'rear-port') && e.pairedPort) {
          pairedPorts.set(`${e.deviceName}|${e.name}`, e.pairedPort)
          const revKey = `${e.deviceName}|${e.pairedPort}`
          if (!pairedPorts.has(revKey)) pairedPorts.set(revKey, e.name)
        }
      }
    }
  }

  // Build cable index for panel routing
  const cableIndex = new Map() // (deviceName|portName) -> cable
  for (const { detail } of sites) {
    for (const c of detail.cables) {
      if (c.a?.deviceName && c.a?.name) cableIndex.set(`${c.a.deviceName}|${c.a.name}`, { cable: c, end: 'a' })
      if (c.b?.deviceName && c.b?.name) cableIndex.set(`${c.b.deviceName}|${c.b.name}`, { cable: c, end: 'b' })
    }
  }

  // Follow panel route to find far end
  const followPanel = (fromDevice, fromPort, maxDepth = 5) => {
    const visited = new Set()
    let depth = 0
    let currentDevice = fromDevice
    let currentPort = fromPort

    while (depth < maxDepth) {
      const key = `${currentDevice}|${currentPort}`
      if (visited.has(key)) return null
      visited.add(key)

      // Find the cable at this port
      const entry = cableIndex.get(key)
      if (!entry) return null

      const farEnd = entry.end === 'a' ? entry.cable.b : entry.cable.a
      if (!farEnd) return null

      // If far end is a device interface, we're done
      if (farEnd.termType === 'interface' && farEnd.deviceName) {
        return farEnd
      }

      // If far end is a front/rear port, follow the paired port
      if ((farEnd.termType === 'front-port' || farEnd.termType === 'rear-port') && farEnd.deviceName) {
        const paired = pairedPorts.get(`${farEnd.deviceName}|${farEnd.name}`)
        if (!paired) return null
        currentDevice = farEnd.deviceName
        currentPort = paired
        depth++
        continue
      }

      return null
    }
    return null
  }

  // Process cables
  for (const { detail } of sites) {
    for (const c of detail.cables) {
      const a = c.a
      const b = c.b

      // Skip power cables (both ends are 'other'), but not circuit cables (circuit ends are 'other' but one end is an interface)
      const isPowerCable = a?.termType === 'other' && b?.termType === 'other'
      if (isPowerCable) continue

      // Direct device-to-device cable
      if (a?.kind === 'device' && a?.termType === 'interface' && b?.kind === 'device' && b?.termType === 'interface') {
        const aMonitored = monitored.has(a.deviceName)
        const bMonitored = monitored.has(b.deviceName)

        // Track cabled ports
        if (a.deviceName && a.name) {
          if (!cabledPorts.has(a.deviceName)) cabledPorts.set(a.deviceName, new Set())
          cabledPorts.get(a.deviceName).add(a.name)
        }
        if (b.deviceName && b.name) {
          if (!cabledPorts.has(b.deviceName)) cabledPorts.set(b.deviceName, new Set())
          cabledPorts.get(b.deviceName).add(b.name)
        }

        if (aMonitored || bMonitored) {
          // At least one end is monitored
          const emitter = aMonitored && (!bMonitored || a.deviceName < b.deviceName) ? a : b
          const far = emitter === a ? b : a
          const farMonitored = monitored.has(far.deviceName)

          // Confirmed pair key: emit once from lower end
          const pairKey = [a.deviceName, b.deviceName].sort().join('~')
          if (farMonitored && emittedLinkKeys.has(pairKey)) continue
          if (farMonitored) emittedLinkKeys.add(pairKey)

          links.push({
            a: { device: emitter.deviceName, interface: emitter.name, chassis_id: localMac(emitter.deviceName), port_id: emitter.name, system_name: `${emitter.deviceName}.example.net` },
            b: farMonitored
              ? { device: far.deviceName, interface: far.name, chassis_id: localMac(far.deviceName), port_id: far.name, system_name: `${far.deviceName}.example.net` }
              : { device: null, interface: null, chassis_id: localMac(far.deviceName), port_id: unmonitoredPortId(far.deviceName), system_name: `${far.deviceName}.example.net` },
            state: 'PRESENT',
            confirmed: farMonitored,
            last_seen: FIXED_TS,
          })

          // OSPF for Core-to-Spine ('DEFAULT') and Spine-to-Leaf ('default') cables
          emitOspfIfPair(a, b)
        }
        continue
      }

      // Panel-routed cable: interface <-> front-port/rear-port
      const isIfaceToPanel = (x, y) =>
        x?.kind === 'device' && x?.termType === 'interface' &&
        y?.kind === 'device' && (y?.termType === 'front-port' || y?.termType === 'rear-port')
      if (isIfaceToPanel(a, b) || isIfaceToPanel(b, a)) {
        const emitter = isIfaceToPanel(a, b) ? a : b
        const panelEnd = emitter === a ? b : a
        if (!monitored.has(emitter.deviceName)) continue

        // Track cabled port
        if (!cabledPorts.has(emitter.deviceName)) cabledPorts.set(emitter.deviceName, new Set())
        cabledPorts.get(emitter.deviceName).add(emitter.name)

        // Follow panel route to find far end
        const paired = pairedPorts.get(`${panelEnd.deviceName}|${panelEnd.name}`)
        if (!paired) continue
        const farEnd = followPanel(panelEnd.deviceName, paired)
        if (farEnd && farEnd.deviceName) {
          const farMonitored = monitored.has(farEnd.deviceName)

          const pairKey = [emitter.deviceName, farEnd.deviceName].sort().join('~')
          if (farMonitored && emittedLinkKeys.has(pairKey)) continue
          if (farMonitored) emittedLinkKeys.add(pairKey)

          links.push({
            a: { device: emitter.deviceName, interface: emitter.name, chassis_id: localMac(emitter.deviceName), port_id: emitter.name, system_name: `${emitter.deviceName}.example.net` },
            b: farMonitored
              ? { device: farEnd.deviceName, interface: farEnd.name, chassis_id: localMac(farEnd.deviceName), port_id: farEnd.name, system_name: `${farEnd.deviceName}.example.net` }
              : { device: null, interface: null, chassis_id: localMac(farEnd.deviceName), port_id: unmonitoredPortId(farEnd.deviceName), system_name: `${farEnd.deviceName}.example.net` },
            state: 'PRESENT',
            confirmed: farMonitored,
            last_seen: FIXED_TS,
          })

          emitOspfIfPair(emitter, farEnd)
        }
        continue
      }

      // Circuit cable: interface -> circuit - collect for cross-site join
      if ((a?.kind === 'device' && a?.termType === 'interface' && b?.kind === 'circuit') ||
          (b?.kind === 'device' && b?.termType === 'interface' && a?.kind === 'circuit')) {
        const iface = a?.termType === 'interface' ? a : b
        const ckt = a?.kind === 'circuit' ? a : b
        const cid = ckt.name
        if (!cid) continue

        // Track cabled port
        if (!cabledPorts.has(iface.deviceName)) cabledPorts.set(iface.deviceName, new Set())
        cabledPorts.get(iface.deviceName).add(iface.name)

        // Collect circuit terminations for cross-site join (like circuitLinks in livestatus.ts)
        if (!circuitEnds.has(cid)) circuitEnds.set(cid, [])
        circuitEnds.get(cid).push({ iface, role: deviceRole.get(iface.deviceName), monitored: monitored.has(iface.deviceName) })
      }
    }
  }

  // Join circuit terminations across all sites by cid
  for (const [cid, ends] of circuitEnds) {
    if (ends.length !== 2) continue // need exactly two ends
    const [e1, e2] = ends
    if (!e1.monitored && !e2.monitored) continue // at least one end must be monitored

    // Emit link row (confirmed when both monitored, from lower device)
    const both = e1.monitored && e2.monitored
    const [emitter, far] = both && e1.iface.deviceName < e2.iface.deviceName
      ? [e1, e2]
      : both && e2.iface.deviceName < e1.iface.deviceName
        ? [e2, e1]
        : e1.monitored ? [e1, e2] : [e2, e1]

    links.push({
      a: { device: emitter.iface.deviceName, interface: emitter.iface.name, chassis_id: localMac(emitter.iface.deviceName), port_id: emitter.iface.name, system_name: `${emitter.iface.deviceName}.example.net` },
      b: both
        ? { device: far.iface.deviceName, interface: far.iface.name, chassis_id: localMac(far.iface.deviceName), port_id: far.iface.name, system_name: `${far.iface.deviceName}.example.net` }
        : { device: null, interface: null, chassis_id: localMac(far.iface.deviceName), port_id: unmonitoredPortId(far.iface.deviceName), system_name: `${far.iface.deviceName}.example.net` },
      state: 'PRESENT',
      confirmed: both,
      last_seen: FIXED_TS,
    })

    // IS-IS adjacencies for Core-to-Core circuits (both ends must be Core and monitored)
    if (e1.role === 'Core' && e2.role === 'Core' && both) {
      for (const [local, remote] of [[e1, e2], [e2, e1]]) {
        isisAdjacencies.push({
          device: local.iface.deviceName,
          interface: unitInterface(local.iface.name),
          level: 2,
          system_id: systemId(remote.iface.deviceName),
          state: 'UP',
          type: 'LEVEL_2',
          neighbor_ipv4: rfc5737Addr(remote.iface.deviceName),
          neighbor_ipv6: null,
          neighbor_hostname: lsdb ? remote.iface.deviceName : null,
          area_addresses: ['49.0001'],
          up_since: FIXED_TS,
          telemetry_state: 'LIVE',
          last_update: FIXED_TS,
        })
      }
      // Track for LSDB links
      circuitCorePairs.push([e1.iface.deviceName, e2.iface.deviceName])
    }
  }

  // Add BMC links for server racks (one BMC per server rack, on first uncabled leaf port)
  for (const { detail } of sites) {
    for (const rack of detail.racks) {
      if (!serverRacks.has(rack.name)) continue

      // Find a leaf in another rack with an uncabled port
      for (const otherRack of detail.racks) {
        if (serverRacks.has(otherRack.name)) continue
        for (const d of otherRack.devices) {
          if (!monitored.has(d.name)) continue
          if (deviceRole.get(d.name) !== 'Leaf') continue
          if (bmcAssigned.has(rack.name)) break

          // Pick an uncabled port
          const usedPorts = cabledPorts.get(d.name) ?? new Set()
          const bmcPort = `Ethernet${hash(rack.name) % 48}`
          if (usedPorts.has(bmcPort)) continue

          links.push({
            a: { device: d.name, interface: bmcPort, chassis_id: localMac(d.name), port_id: bmcPort, system_name: `${d.name}.example.net` },
            b: { device: null, interface: null, chassis_id: localMac(`${rack.name}-bmc`), port_id: null, system_name: `${rack.name}-bmc.example.net` },
            state: 'PRESENT',
            confirmed: false,
            last_seen: FIXED_TS,
          })
          bmcAssigned.add(rack.name)
          break
        }
        if (bmcAssigned.has(rack.name)) break
      }
    }
  }

  // IS-IS adjacencies for Core-to-Core cables
  for (const { detail } of sites) {
    for (const c of detail.cables) {
      const a = c.a
      const b = c.b
      if (a?.kind !== 'device' || a?.termType !== 'interface') continue
      if (b?.kind !== 'device' || b?.termType !== 'interface') continue

      const aRole = deviceRole.get(a.deviceName)
      const bRole = deviceRole.get(b.deviceName)
      if (aRole !== 'Core' || bRole !== 'Core') continue
      if (!monitored.has(a.deviceName) || !monitored.has(b.deviceName)) continue

      // IS-IS on both ends
      for (const [local, remote] of [[a, b], [b, a]]) {
        isisAdjacencies.push({
          device: local.deviceName,
          interface: unitInterface(local.name),
          level: 2,
          system_id: systemId(remote.deviceName),
          state: 'UP',
          type: 'LEVEL_2',
          neighbor_ipv4: rfc5737Addr(remote.deviceName),
          neighbor_ipv6: null,
          neighbor_hostname: lsdb ? remote.deviceName : null,
          area_addresses: ['49.0001'],
          up_since: FIXED_TS,
          telemetry_state: 'LIVE',
          last_update: FIXED_TS,
        })
      }
    }
  }

  // Build IS-IS topology (LSDB)
  let isisTopology
  if (lsdb) {
    const nodes = []
    const lsdbLinks = []
    const coreDevices = [...monitored].filter((d) => deviceRole.get(d) === 'Core')

    for (const name of coreDevices) {
      const prefixSid = (hash(name) % 1000) + 16000
      nodes.push({
        level: 2,
        system_id: systemId(name),
        hostname: name,
        router_id: rfc5737Addr(name),
        srgb: [{ base: 16000, range: 8000 }],
        sr_flags: ['IPV4_MPLS'],
        sr_algorithms: ['SPF', 'STRICT_SPF'],
        prefix_sids: [{
          prefix: `${rfc5737Addr(name)}/32`,
          index: prefixSid - 16000,
          label: prefixSid,
          flags: ['NODE'],
          algorithm: 0,
        }],
        sources: [name],
        last_update: FIXED_TS,
      })
    }

    // Add LSDB links for Core-to-Core cables and circuit-connected core pairs
    const lsdbLinkKeys = new Set()
    const addLsdbLink = (first, second) => {
      const pairKey = [first, second].sort().join('~')
      if (lsdbLinkKeys.has(pairKey)) return
      lsdbLinkKeys.add(pairKey)
      const [a, b] = [first, second].sort()
      lsdbLinks.push({
        level: 2,
        two_way: true,
        a: {
          system_id: systemId(a),
          hostname: a,
          metric: 10,
          addresses: [rfc5737Addr(a, 10)],
          neighbor_addresses: [rfc5737Addr(b, 10)],
          adj_sids: [{ value: hash(`${a}-${b}`) % 1000 + 24000, label: null, flags: ['VALUE', 'LOCAL'], weight: 0 }],
        },
        b: {
          system_id: systemId(b),
          hostname: b,
          metric: 10,
          addresses: [rfc5737Addr(b, 10)],
          neighbor_addresses: [rfc5737Addr(a, 10)],
          adj_sids: [{ value: hash(`${b}-${a}`) % 1000 + 24000, label: null, flags: ['VALUE', 'LOCAL'], weight: 0 }],
        },
      })
    }

    // From direct Core-to-Core cables
    for (const { detail } of sites) {
      for (const c of detail.cables) {
        const a = c.a
        const b = c.b
        if (a?.kind !== 'device' || b?.kind !== 'device') continue
        const aRole = deviceRole.get(a.deviceName)
        const bRole = deviceRole.get(b.deviceName)
        if (aRole !== 'Core' || bRole !== 'Core') continue
        addLsdbLink(a.deviceName, b.deviceName)
      }
    }

    // From circuit-connected core pairs
    for (const [a, b] of circuitCorePairs) {
      addLsdbLink(a, b)
    }

    isisTopology = {
      sources: coreDevices.map((name) => ({ device: name, telemetry_state: 'LIVE', synced_at: FIXED_TS })),
      nodes,
      links: lsdbLinks,
    }
  } else {
    isisTopology = { sources: [], nodes: [], links: [] }
  }

  return { links, isisAdjacencies, isisTopology, ospfAdjacencies }
}

const ISIS_UP_AGE_BUCKETS_MS = [
  64 * DAY_MS,
  19 * DAY_MS,
  18 * HOUR_MS,
  4 * HOUR_MS,
]
const ISIS_FLAP_PERIOD_MS = 300_000
const ISIS_FLAP_WINDOW_START_MS = 240_000
const ISIS_FLAP_WINDOW_END_MS = 270_000

const coreSitePrefix = (name) => {
  const m = /^(.+?)[-_](?:core|rt[a-z]*|pe|inet|rr)(?:$|[-_.\d])/i.exec(name)
  if (m) return m[1].toLowerCase()
  const idx = name.indexOf('-')
  return (idx > 0 ? name.slice(0, idx) : name).toLowerCase()
}

/**
 * Overlay deterministic varied `up_since` ages (64d, 19d, 18h, 4h) and a deterministic 30 s
 * periodic IS-IS flap every 300 s ([240s, 270s)) on one designated Core-to-Core backbone circuit.
 * An adjacency is also DOWN while linkStateOf(device, port) says its circuit is not up.
 * Preserves `neighbor_hostname` (including null when lsdb=false) and keeps nowMs=0 UP & deterministic.
 */
export function isisAdjacenciesAt(baseAdjacencies, nowMs = Date.now(), linkStateOf = alwaysUp) {
  if (!Array.isArray(baseAdjacencies) || baseAdjacencies.length === 0) return []
  const ts = new Date(nowMs).toISOString()

  const deviceToSysId = new Map()
  const sysIdToDevice = new Map()
  for (const adj of baseAdjacencies) {
    if (adj.neighbor_hostname && adj.system_id) {
      deviceToSysId.set(adj.neighbor_hostname, adj.system_id)
      sysIdToDevice.set(adj.system_id, adj.neighbor_hostname)
    }
  }
  for (const adj of baseAdjacencies) {
    if (!adj.device) continue
    const sid = deviceToSysId.get(adj.device) ?? systemId(adj.device)
    deviceToSysId.set(adj.device, sid)
    if (!sysIdToDevice.has(sid)) sysIdToDevice.set(sid, adj.device)
  }

  const pairs = new Map()
  const adjPairKeys = baseAdjacencies.map((adj) => {
    const localSid = deviceToSysId.get(adj.device) ?? systemId(adj.device)
    const remoteSid = adj.system_id ?? ''
    const pairKey = localSid < remoteSid ? `${localSid}~${remoteSid}` : `${remoteSid}~${localSid}`
    if (!pairs.has(pairKey)) {
      const devA = adj.device ?? ''
      const devB = adj.neighbor_hostname ?? sysIdToDevice.get(remoteSid) ?? null
      const sortKey = devB ? (devA < devB ? `${devA}~${devB}` : `${devB}~${devA}`) : pairKey
      const bothCore = !!devA && !!devB && isCoreDevice(devA) && isCoreDevice(devB)
      const interSiteCore = bothCore && coreSitePrefix(devA) !== coreSitePrefix(devB)
      pairs.set(pairKey, { sortKey, interSiteCore, bothCore })
    }
    return pairKey
  })

  const sortedPairEntries = [...pairs.entries()].sort((a, b) => a[1].sortKey.localeCompare(b[1].sortKey))
  const ageByPair = new Map()
  sortedPairEntries.forEach(([pairKey], idx) => {
    ageByPair.set(pairKey, ISIS_UP_AGE_BUCKETS_MS[idx % ISIS_UP_AGE_BUCKETS_MS.length])
  })

  const flapEntry =
    sortedPairEntries.find(([, meta]) => meta.interSiteCore) ??
    sortedPairEntries.find(([, meta]) => meta.bothCore) ??
    sortedPairEntries[0]
  const flapPairKey = flapEntry ? flapEntry[0] : null

  const phaseMs = ((nowMs % ISIS_FLAP_PERIOD_MS) + ISIS_FLAP_PERIOD_MS) % ISIS_FLAP_PERIOD_MS
  const inFlapWindow = phaseMs >= ISIS_FLAP_WINDOW_START_MS && phaseMs < ISIS_FLAP_WINDOW_END_MS

  return baseAdjacencies.map((adj, idx) => {
    const pairKey = adjPairKeys[idx]
    const ageMs = ageByPair.get(pairKey) ?? ISIS_UP_AGE_BUCKETS_MS[0]
    const isFailed =
      (inFlapWindow && pairKey === flapPairKey) || linkStateOf(adj.device, (adj.interface ?? '').replace(/\.\d+$/, '')) !== 'up'
    const isDown = isFailed || adj.state !== 'UP'
    return {
      ...adj,
      state: isFailed ? 'DOWN' : adj.state,
      up_since: isDown ? null : new Date(nowMs - ageMs).toISOString(),
      last_update: ts,
    }
  })
}

const SIM_TRANSITS = [
  { asn: 1299, name: 'ARELION SWEDEN', v4Rx: 1, v6Rx: 230000, v4Tx: 120 },
  { asn: 3356, name: 'LUMEN TECHNOLOGIES', v4Rx: 1, v6Rx: 228000, v4Tx: 120 },
  { asn: 2914, name: 'NTT EUROPE', v4Rx: 1, v6Rx: 231000, v4Tx: 120 },
  { asn: 174, name: 'COGENT', v4Rx: 170000, v6Rx: 25000, v4Tx: 120 },
]

const SIM_IXPS = [
  { name: 'AMS-IX', v4Rx: 260000, v4Inst: 60000, v6Rx: 150000, v6Inst: 50000 },
  { name: 'DE-CIX-FRA', v4Rx: 700000, v4Inst: 180000, v6Rx: 200000, v6Inst: 80000 },
  { name: 'FRANCE-IX', v4Rx: 410000, v4Inst: 90000, v6Rx: 180000, v6Inst: 54000 },
  { name: 'LINX-LON1', v4Rx: 140000, v4Inst: 23000, v6Rx: 80000, v6Inst: 1600 },
]

const SIM_IXP_PEERS = [
  { asn: 13335, name: 'CLOUDFLARE' },
  { asn: 16509, name: 'AMAZON' },
  { asn: 16276, name: 'OVH' },
  { asn: 714, name: 'APPLE' },
]

const withBgpExtended = (base, { down = false, notifRx = 0, notifTx = 0, queueIn = 0, updatesRx = 1240, updatesTx = 410 } = {}) => ({
  ...base,
  updates_received: updatesRx,
  updates_sent: updatesTx,
  notifications_received: notifRx,
  notifications_sent: notifTx,
  ...(notifRx > 0
    ? {
        last_notification_error_code_received: 'CEASE',
        last_notification_error_subcode_received: 'ADMINISTRATIVE_RESET',
        last_notification_time_received: '2025-12-31T18:15:00.000Z',
      }
    : {}),
  ...(notifTx > 0
    ? {
        last_notification_error_code_sent: 'HOLD_TIMER_EXPIRED',
        last_notification_error_subcode_sent: 'UNSPECIFIC',
        last_notification_time_sent: '2025-12-31T23:50:00.000Z',
      }
    : {}),
  queue_input: queueIn,
  queue_output: 0,
  negotiated_hold_time: down ? 0 : 90,
})

/** Ports of an edge router that face the outside. The seed cables none of them. */
export const EDGE_PORTS = { transit: ['et-0/2/0', 'et-0/2/1'], ixp: 'et-0/2/2', pni: 'xe-0/1/5', scrub: 'xe-0/1/7' }

/** The first core router of the first four sites, with the peers it has: [{ router, lon, idx, transits, ix, hasPniAndScrub }]. */
const edgeRoutersOf = (sites, monitoredRoles) =>
  [...sites]
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
    .flatMap(({ lon, detail }) => {
      const cores = detail.racks
        .flatMap((r) => r.devices)
        .filter((d) => d.roleName === 'Core' && monitoredRoles.has(d.roleName))
        .map((d) => d.name)
        .sort()
      return cores.length ? [{ router: cores[0], lon }] : []
    })
    .slice(0, 4)
    .map((edge, idx) => ({
      ...edge,
      idx,
      transits: EDGE_PORTS.transit.map((_, t) => SIM_TRANSITS[(idx + t) % SIM_TRANSITS.length]),
      ix: SIM_IXPS[idx % SIM_IXPS.length],
      hasPniAndScrub: idx < 2,
    }))

/** The peer-facing ports of the routers bgpFor picks. net3d finds a peer's port by its description. */
export function edgePortsFor(sites, monitoredRoles = MONITORED_ROLES) {
  return edgeRoutersOf(sites, monitoredRoles).flatMap(({ router, lon, transits, ix, hasPniAndScrub }) =>
    [
      ...transits.map((tr, t) => [EDGE_PORTS.transit[t], `TRANSIT: AS${tr.asn} - ${tr.name}`]),
      [EDGE_PORTS.ixp, `IXP: ${ix.name}`],
      ...(hasPniAndScrub ? [[EDGE_PORTS.pni, 'PNI: AS15169 - GOOGLE'], [EDGE_PORTS.scrub, 'TRANSIT: AS64400 - SCRUB-NET']] : []),
    ].map(([name, description]) => {
      const ifaceType = name.startsWith('et-') ? '100gbase-x-qsfp28' : '10gbase-x-sfpp'
      return { device: router, name, ifaceType, capBps: capacityFromIfaceType(ifaceType), description, lon }
    }),
  )
}

/**
 * Generate deterministic synthetic BGP neighbors and peer-groups for showcase core
 * routers using RFC 5737 / RFC 3849 documentation addresses only.
 */
export function bgpFor(sites, monitoredRoles = MONITORED_ROLES) {
  const bgpNeighbors = []
  const bgpPeerGroups = []
  const sortedSites = [...sites].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
  let octet = 1

  const nextV4 = () => `198.51.100.${(octet++ % 250) + 1}`
  const nextV6 = () => `2001:db8:bgp::${octet++}`

  for (const { router, idx, transits, ix, hasPniAndScrub } of edgeRoutersOf(sites, monitoredRoles)) {
    // 2 Transit providers per edge PoP
    for (const [t, tr] of transits.entries()) {
      const pg4 = `IPV4-AS${tr.asn}-TRANSIT`
      const pg6 = `IPV6-AS${tr.asn}-TRANSIT`
      const desc = `TRANSIT: AS${tr.asn} - ${tr.name}`
      bgpPeerGroups.push({
        device: router, network_instance: 'INET', peer_group: pg4, peer_type: 'EXTERNAL', peer_as: tr.asn,
        afi_safis: { IPV4_UNICAST: { received: tr.v4Rx, accepted: tr.v4Rx, installed: tr.v4Rx, sent: tr.v4Tx } },
        interfaces: [EDGE_PORTS.transit[t]], telemetry_state: 'LIVE', last_update: FIXED_TS,
      })
      bgpPeerGroups.push({
        device: router, network_instance: 'INET', peer_group: pg6, peer_type: 'EXTERNAL', peer_as: tr.asn,
        afi_safis: { IPV6_UNICAST: { received: tr.v6Rx, accepted: tr.v6Rx, installed: Math.round(tr.v6Rx * 0.1), sent: 0 } },
        interfaces: [EDGE_PORTS.transit[t]], telemetry_state: 'LIVE', last_update: FIXED_TS,
      })
      bgpNeighbors.push(withBgpExtended({
        device: router, network_instance: 'INET', neighbor_address: nextV4(), peer_as: tr.asn, local_as: 65000,
        peer_type: 'EXTERNAL', peer_group: pg4, description: desc, session_state: 'ESTABLISHED',
        last_established: FIXED_TS, established_transitions: 1,
        afi_safis: { IPV4_UNICAST: { received: tr.v4Rx, accepted: tr.v4Rx, installed: tr.v4Rx, sent: tr.v4Tx } },
        telemetry_state: 'LIVE', last_update: FIXED_TS,
      }, { notifRx: t === 0 ? 1 : 0, queueIn: idx === 0 && t === 1 ? 4 : 0 }))
      bgpNeighbors.push(withBgpExtended({
        device: router, network_instance: 'INET', neighbor_address: nextV6(), peer_as: tr.asn, local_as: 65000,
        peer_type: 'EXTERNAL', peer_group: pg6, description: desc, session_state: 'ESTABLISHED',
        last_established: FIXED_TS, established_transitions: 1,
        afi_safis: { IPV6_UNICAST: { received: tr.v6Rx, accepted: tr.v6Rx, installed: Math.round(tr.v6Rx * 0.1), sent: 0 } },
        telemetry_state: 'LIVE', last_update: FIXED_TS,
      }))
    }

    // 1 IXP per edge PoP
    const ixPg4 = `IPV4-${ix.name}`
    const ixPg6 = `IPV6-${ix.name}`
    bgpPeerGroups.push({
      device: router, network_instance: 'INET', peer_group: ixPg4, peer_type: 'EXTERNAL', peer_as: null,
      afi_safis: { IPV4_UNICAST: { received: ix.v4Rx, accepted: ix.v4Rx, installed: ix.v4Inst, sent: 120 } },
      interfaces: [EDGE_PORTS.ixp], telemetry_state: 'LIVE', last_update: FIXED_TS,
    })
    bgpPeerGroups.push({
      device: router, network_instance: 'INET', peer_group: ixPg6, peer_type: 'EXTERNAL', peer_as: null,
      afi_safis: { IPV6_UNICAST: { received: ix.v6Rx, accepted: ix.v6Rx, installed: ix.v6Inst, sent: 0 } },
      interfaces: [EDGE_PORTS.ixp], telemetry_state: 'LIVE', last_update: FIXED_TS,
    })
    for (let p = 0; p < SIM_IXP_PEERS.length; p++) {
      const peer = SIM_IXP_PEERS[p]
      const down = idx === 1 && p === 1
      const desc = `PEERING: AS${peer.asn} - ${peer.name}`
      bgpNeighbors.push(withBgpExtended({
        device: router, network_instance: 'INET', neighbor_address: nextV4(), peer_as: peer.asn, local_as: 65000,
        peer_type: 'EXTERNAL', peer_group: ixPg4, description: desc, session_state: down ? 'ACTIVE' : 'ESTABLISHED',
        last_established: FIXED_TS, established_transitions: down ? 4 : 1,
        afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: down ? 0 : 120 } },
        telemetry_state: 'LIVE', last_update: FIXED_TS,
      }, { down, notifRx: down ? 2 : 0, notifTx: down ? 1 : 0 }))
      bgpNeighbors.push(withBgpExtended({
        device: router, network_instance: 'INET', neighbor_address: nextV6(), peer_as: peer.asn, local_as: 65000,
        peer_type: 'EXTERNAL', peer_group: ixPg6, description: desc, session_state: 'ESTABLISHED',
        last_established: FIXED_TS, established_transitions: 1,
        afi_safis: { IPV6_UNICAST: { received: 0, accepted: 0, installed: 0, sent: 0 } },
        telemetry_state: 'LIVE', last_update: FIXED_TS,
      }))
    }

    // 1 PNI on first two PoPs
    if (hasPniAndScrub) {
      const pniPg = 'IPV4-PEER-AS15169'
      bgpPeerGroups.push({
        device: router, network_instance: 'INET', peer_group: pniPg, peer_type: 'EXTERNAL', peer_as: 15169,
        afi_safis: { IPV4_UNICAST: { received: 200, accepted: 200, installed: 40, sent: 10 } },
        interfaces: [EDGE_PORTS.pni], telemetry_state: 'LIVE', last_update: FIXED_TS,
      })
      bgpNeighbors.push(withBgpExtended({
        device: router, network_instance: 'INET', neighbor_address: nextV4(), peer_as: 15169, local_as: 65000,
        peer_type: 'EXTERNAL', peer_group: pniPg, description: 'PEERING: AS15169 - GOOGLE', session_state: 'ESTABLISHED',
        last_established: FIXED_TS, established_transitions: 1,
        afi_safis: { IPV4_UNICAST: { received: 200, accepted: 200, installed: 40, sent: 10 } },
        telemetry_state: 'LIVE', last_update: FIXED_TS,
      }))
    }

    // DDoS Scrubbing VRF on first two PoPs (standby 0/0 on idx 0; active demo on idx 1)
    if (hasPniAndScrub) {
      const scrubPg = 'IPV4-SCRUB-AS64400'
      const active = idx === 1
      bgpPeerGroups.push({
        device: router, network_instance: 'VRF_SCRUB', peer_group: scrubPg, peer_type: 'EXTERNAL', peer_as: 64400,
        afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: active ? 2 : 0 } },
        interfaces: ['lo0', EDGE_PORTS.scrub], telemetry_state: 'LIVE', last_update: FIXED_TS,
      })
      bgpNeighbors.push(withBgpExtended({
        device: router, network_instance: 'VRF_SCRUB', neighbor_address: nextV4(), peer_as: 64400, local_as: 65000,
        peer_type: 'EXTERNAL', peer_group: scrubPg, description: 'TRANSIT: AS64400 - SCRUB-NET', session_state: 'ESTABLISHED',
        last_established: FIXED_TS, established_transitions: 1,
        afi_safis: { IPV4_UNICAST: { received: 0, accepted: 0, installed: 0, sent: active ? 2 : 0 } },
        telemetry_state: 'LIVE', last_update: FIXED_TS,
      }))
    }
  }

  // Arista fabric EVPN overlay & tenant VRF BGP sessions across ALL sites (independent of Core loop)
  const addEvpnOverlayNeighbor = (device, peerDesc) => {
    const h = hash(`${device}|${peerDesc}#evpn`)
    const rx = 120 + (h % 80)
    const sent = 64 + (h % 40)
    bgpNeighbors.push(withBgpExtended({
      device,
      network_instance: 'default',
      neighbor_address: nextV4(),
      peer_as: 65100,
      local_as: 65100,
      peer_type: 'INTERNAL',
      peer_group: 'EVPN-OVERLAY-PEERS',
      description: peerDesc,
      session_state: 'ESTABLISHED',
      last_established: FIXED_TS,
      established_transitions: 1,
      afi_safis: {
        L2VPN_EVPN: { active: true, received: rx, accepted: rx, installed: rx, sent },
        IPV4_UNICAST: { active: false, received: 0, accepted: 0, installed: 0, sent: 0 },
      },
      telemetry_state: 'LIVE',
      last_update: FIXED_TS,
    }))
  }

  for (const s of sortedSites) {
    const devs = s.detail.racks.flatMap((r) => r.devices).filter((d) => monitoredRoles.has(d.roleName))
    const spines = [...new Set(devs.filter((d) => isSpineRole(d.roleName)).map((d) => d.name))].sort()
    const leaves = [...new Set(devs.filter((d) => isLeafRole(d.roleName)).map((d) => d.name))].sort()
    if (!spines.length && !leaves.length) continue

    const evpnDevices = new Set()
    if (spines.length && leaves.length) {
      const pairedSpines = new Set()
      const pairs = []
      for (let li = 0; li < leaves.length; li++) {
        const targets = spines.length <= 2 ? spines : [spines[li % spines.length], spines[(li + 1) % spines.length]]
        for (const spine of targets) {
          pairs.push([leaves[li], spine])
          pairedSpines.add(spine)
        }
      }
      for (let si = 0; si < spines.length; si++) {
        if (!pairedSpines.has(spines[si])) pairs.push([leaves[si % leaves.length], spines[si]])
      }
      for (const [leaf, spine] of pairs) {
        addEvpnOverlayNeighbor(leaf, `EVPN: ${spine}`)
        addEvpnOverlayNeighbor(spine, `EVPN: ${leaf}`)
        evpnDevices.add(leaf)
        evpnDevices.add(spine)
      }
    } else if (spines.length === 1) {
      addEvpnOverlayNeighbor(spines[0], 'EVPN: RR-01')
      evpnDevices.add(spines[0])
    } else if (spines.length >= 2) {
      for (let si = 0; si < spines.length; si++) {
        addEvpnOverlayNeighbor(spines[si], `EVPN: ${spines[(si + 1) % spines.length]}`)
        evpnDevices.add(spines[si])
      }
    } else if (leaves.length === 1) {
      addEvpnOverlayNeighbor(leaves[0], 'EVPN: SPINE-01')
      evpnDevices.add(leaves[0])
    } else {
      for (let li = 0; li < leaves.length; li++) {
        addEvpnOverlayNeighbor(leaves[li], `EVPN: ${leaves[(li + 1) % leaves.length]}`)
        evpnDevices.add(leaves[li])
      }
    }

    for (const device of [...evpnDevices].sort()) {
      bgpPeerGroups.push({
        device,
        network_instance: 'default',
        peer_group: 'EVPN-OVERLAY-PEERS',
        peer_type: 'INTERNAL',
        peer_as: 65100,
        afi_safis: {
          L2VPN_EVPN: { active: true, received: 160, accepted: 160, installed: 160, sent: 80 },
          IPV4_UNICAST: { active: false, received: 0, accepted: 0, installed: 0, sent: 0 },
        },
        interfaces: ['Loopback0'],
        telemetry_state: 'LIVE',
        last_update: FIXED_TS,
      })
    }

    for (const leaf of leaves) {
      for (const [vrf, peerAs, isDev] of [['TENANT-PROD', 65201, false], ['TENANT-DEV', 65202, true]]) {
        const down = isDev && leaves.length >= 2 && leaf === leaves[1]
        const h = hash(`${leaf}|${vrf}#tenant`)
        const rx = down ? 0 : 48 + (h % 32)
        const sent = down ? 0 : 24 + (h % 16)
        const afiSafis = {
          IPV4_UNICAST: { active: true, received: rx, accepted: rx, installed: rx, sent },
          L2VPN_EVPN: { active: false, received: 0, accepted: 0, installed: 0, sent: 0 },
        }
        bgpPeerGroups.push({
          device: leaf,
          network_instance: vrf,
          peer_group: 'TENANT-PEERS',
          peer_type: 'EXTERNAL',
          peer_as: peerAs,
          afi_safis: afiSafis,
          interfaces: [isDev ? 'Vlan200' : 'Vlan100'],
          telemetry_state: 'LIVE',
          last_update: FIXED_TS,
        })
        bgpNeighbors.push(withBgpExtended({
          device: leaf,
          network_instance: vrf,
          neighbor_address: nextV4(),
          peer_as: peerAs,
          local_as: 65100,
          peer_type: 'EXTERNAL',
          peer_group: 'TENANT-PEERS',
          description: `TENANT: ${vrf}`,
          session_state: down ? 'ACTIVE' : 'ESTABLISHED',
          last_established: FIXED_TS,
          established_transitions: down ? 4 : 1,
          afi_safis: afiSafis,
          telemetry_state: 'LIVE',
          last_update: FIXED_TS,
        }, { down, notifRx: down ? 1 : 0 }))
      }
    }
  }

  return { bgpNeighbors, bgpPeerGroups }
}

/** Deterministic BFD sessions on WAN circuit endpoints (with one recent flap for demo visibility). */
export function bfdSessionsFor(sites, nowMs = Date.now(), monitoredRoles = MONITORED_ROLES) {
  const sessions = []
  const seen = new Set()
  let idx = 0
  for (const { detail } of sites) {
    const monitored = new Set()
    for (const r of detail.racks) {
      for (const d of r.devices) {
        if (monitoredRoles.has(d.roleName)) monitored.add(d.name)
      }
    }
    for (const c of detail.cables) {
      const sides = [c.a, c.b].filter(Boolean)
      const circ = sides.find((s) => s.kind === 'circuit' && s.name)
      const dev = sides.find((s) => s.kind === 'device' && s.deviceName && monitored.has(s.deviceName))
      if (!circ || !dev) continue
      const key = `${dev.deviceName}|${dev.name}`
      if (seen.has(key)) continue
      seen.add(key)
      const flapped = idx === 1
      const lastFail = flapped ? new Date(nowMs - 4 * 60 * 1000).toISOString() : null
      sessions.push({
        device: dev.deviceName,
        interface: `${dev.name}.0`,
        local_discriminator: String(1000 + idx),
        session_state: 'UP',
        remote_session_state: 'UP',
        local_diagnostic_code: flapped ? 'CONTROL_DETECTION_TIME_EXPIRED' : 'NO_DIAGNOSTIC',
        remote_diagnostic_code: 'NO_DIAGNOSTIC',
        failure_transitions: flapped ? 2 : 0,
        last_failure_time: lastFail,
        subscribed_protocols: ['ISIS'],
        desired_min_tx_interval: idx % 2 === 0 ? 100_000 : 50_000,
        remote_min_rx_interval: idx % 2 === 0 ? 100_000 : 150_000,
        detection_multiplier: 3,
        telemetry_state: 'LIVE',
        last_update: new Date(nowMs).toISOString(),
      })
      idx++
    }
  }
  return sessions
}

/** Deterministic state-transition journal entries matching the simulated BFD flap, alarm, and NTP events. */
export function eventsAt(sites, nowMs = Date.now(), monitoredRoles = MONITORED_ROLES) {
  const bfd = bfdSessionsFor(sites, nowMs, monitoredRoles)
  const events = []
  let seq = 1
  for (const s of bfd) {
    if (s.failure_transitions > 0 && s.last_failure_time) {
      events.push({
        seq: seq++,
        timestamp: s.last_failure_time,
        type: 'bfd',
        device: s.device,
        interface: s.interface,
        change: 'changed',
        field: 'failure_transitions',
        from: String(s.failure_transitions - 1),
        to: String(s.failure_transitions),
      })
    }
  }

  const devices = [...buildInventory(sites, monitoredRoles).keys()]
  if (devices[0]) {
    events.push({
      seq: seq++,
      timestamp: new Date(nowMs - 5 * 60 * 1000).toISOString(),
      type: 'alarm',
      device: devices[0],
      domain: 'alarms',
      neighbor_id: 'CHASSIS:PSU_FAULT',
      change: 'appeared',
      field: 'severity',
      to: 'MAJOR',
    })
    events.push({
      seq: seq++,
      timestamp: new Date(nowMs - 3 * 60 * 1000).toISOString(),
      type: 'ntp',
      device: devices[0],
      domain: 'ntp',
      change: 'changed',
      field: 'system_peer',
      from: '192.0.2.124',
      to: '192.0.2.123',
    })
  }
  const unsyncedDev = devices[devices.length >= 4 ? 3 : 1]
  if (unsyncedDev) {
    events.push({
      seq: seq++,
      timestamp: new Date(nowMs - 2 * 60 * 1000).toISOString(),
      type: 'ntp',
      device: unsyncedDev,
      domain: 'ntp',
      change: 'changed',
      field: 'synchronized',
      from: 'true',
      to: 'false',
    })
  }
  const fabricDevices = devices.filter(isFabricSwitch).sort()
  if (fabricDevices.length > 0) {
    const evpnDev = fabricDevices.find((d) => !/spine/i.test(d)) ?? fabricDevices[0]
    const vxlanDev = fabricDevices[fabricDevices.length - 1]
    events.push({
      seq: seq++,
      timestamp: new Date(nowMs - 90 * 1000).toISOString(),
      type: 'evpn',
      device: evpnDev,
      interface: 'Port-Channel10',
      domain: 'evpn',
      change: 'changed',
      field: 'esi_df',
      from: 'false',
      to: 'true',
    })
    events.push({
      seq: seq++,
      timestamp: new Date(nowMs - 60 * 1000).toISOString(),
      type: 'vxlan',
      device: vxlanDev,
      interface: 'Vxlan1',
      domain: 'vxlan',
      change: 'appeared',
      field: 'vtep_appeared',
      to: '192.0.2.50',
    })
  }

  return {
    events,
    oldest: events.length ? events[0].seq : 0,
    newest: events.length ? events[events.length - 1].seq : 0,
    gap: false,
  }
}

/** Deterministic live PSU, fan, chassis temperature, and module HA telemetry for demo 3D heatmaps & fault beacons. */
export function hardwareAt(inv, nowMs = Date.now()) {
  const ts = new Date(nowMs).toISOString()
  const wave = Math.sin(nowMs / 30_000)
  const out = []
  let idx = 0
  for (const name of inv.keys()) {
    const h = hash(name)
    const isCore = isCoreDevice(name)
    const capPerPsu = isCore ? 3000 : 500
    const baseW = isCore ? 650 + (h % 350) : 95 + (h % 140)
    const totalW = Math.round((baseW + wave * 12) * 10) / 10
    // Deterministically fault one PSU on the 3rd monitored switch so the 3D fault beacon is showcased.
    const psuFault = idx === 2
    const p1W = psuFault ? totalW : Math.round((totalW * 0.48) * 10) / 10
    const p2W = psuFault ? 0 : Math.round((totalW - p1W) * 10) / 10
    const baseTemp = isCore ? 48 + (h % 26) : 32 + (h % 22)
    const peakTemp = Math.round((baseTemp + wave * 1.5) * 10) / 10
    const intakeTemp = Math.round((peakTemp - 14) * 10) / 10
    const modAvail = (isCore ? 32 : 8) * 1024 ** 3
    const modUtil = Math.round(modAvail * (0.28 + (h % 25) / 100))
    const fw = isCore ? '24.4R2-S4.11-EVO' : '4.34.5M'
    const switchoverNotReady = idx === 3
    const equipMismatch = idx === 4
    const switchoverTs = switchoverNotReady ? new Date(nowMs - 72 * 3_600_000).toISOString() : null
    const modules = isCore
      ? [
          {
            name: 'Routing Engine 0',
            type: 'CONTROLLER_CARD',
            oper_status: 'ACTIVE',
            firmware_version: fw,
            memory_available_bytes: modAvail,
            memory_utilized_bytes: modUtil,
            redundant_role: 'PRIMARY',
            switchover_ready: !switchoverNotReady,
            equipment_mismatch: false,
            ...(switchoverTs ? { last_switchover_time: switchoverTs, last_switchover_reason: 'USER_INITIATED' } : {}),
            last_update: ts,
          },
          {
            name: 'Routing Engine 1',
            type: 'CONTROLLER_CARD',
            oper_status: 'STANDBY',
            firmware_version: fw,
            memory_available_bytes: modAvail,
            memory_utilized_bytes: Math.round(modUtil * 0.65),
            redundant_role: 'SECONDARY',
            switchover_ready: !switchoverNotReady,
            equipment_mismatch: equipMismatch,
            last_update: ts,
          },
          {
            name: 'FPC 0',
            type: 'LINECARD',
            oper_status: 'ACTIVE',
            firmware_version: fw,
            memory_available_bytes: Math.round(modAvail / 2),
            memory_utilized_bytes: Math.round(modUtil * 0.4),
            redundant_role: 'PRIMARY',
            switchover_ready: true,
            equipment_mismatch: false,
            last_update: ts,
          },
        ]
      : [
          {
            name: 'Chassis',
            type: 'CHASSIS',
            oper_status: 'ACTIVE',
            firmware_version: fw,
            memory_available_bytes: modAvail,
            memory_utilized_bytes: modUtil,
            redundant_role: 'PRIMARY',
            switchover_ready: !switchoverNotReady,
            equipment_mismatch: equipMismatch,
            ...(switchoverTs ? { last_switchover_time: switchoverTs, last_switchover_reason: 'USER_INITIATED' } : {}),
            last_update: ts,
          },
        ]
    out.push({
      device: name,
      total_power_w: totalW,
      power_capacity_w: capPerPsu * 2,
      max_temp_c: peakTemp,
      temp_alarm_count: 0,
      psu_fault_count: psuFault ? 1 : 0,
      fan_fault_count: 0,
      psus: [
        {
          name: isCore ? 'PSM0' : 'PowerSupply1',
          oper_status: 'ACTIVE',
          enabled: true,
          capacity_w: capPerPsu,
          input_power_w: null,
          output_power_w: p1W,
          input_voltage_v: 231,
          output_voltage_v: 12.0,
          input_current_a: Math.round((p1W / 231) * 100) / 100,
          output_current_a: Math.round((p1W / 12.0) * 10) / 10,
          fault: false,
          last_update: ts,
        },
        {
          name: isCore ? 'PSM1' : 'PowerSupply2',
          oper_status: psuFault ? 'INACTIVE' : 'ACTIVE',
          enabled: !psuFault,
          capacity_w: capPerPsu,
          input_power_w: null,
          output_power_w: p2W,
          input_voltage_v: psuFault ? 0 : 230,
          output_voltage_v: psuFault ? 0 : 12.0,
          input_current_a: psuFault ? 0 : Math.round((p2W / 230) * 100) / 100,
          output_current_a: psuFault ? 0 : Math.round((p2W / 12.0) * 10) / 10,
          fault: psuFault,
          last_update: ts,
        },
      ],
      fans: [
        { name: 'Fan1/1', oper_status: 'ACTIVE', speed_rpm: 7800 + (h % 1400), fault: false, last_update: ts },
        { name: 'Fan1/2', oper_status: 'ACTIVE', speed_rpm: 7750 + (h % 1400), fault: false, last_update: ts },
      ],
      temp_sensors: (() => {
        const s2Warn = idx === 1 ? Math.max(10, Math.floor(intakeTemp) - 2) : (isCore ? 65 : 45)
        const s2Alarm = idx === 1 ? s2Warn + 10 : (isCore ? 75 : 55)
        return [
          {
            name: isCore ? 'CHASSIS0:CB0:EXHAUST' : 'TempSensor1',
            description: isCore ? 'Chassis exhaust sensor' : 'Switch ASIC sensor',
            instant_c: peakTemp,
            max_c: peakTemp + 3,
            alarm: false,
            high_warn_c: 85,
            high_alarm_c: 95,
            alarm_threshold_c: 95,
            last_update: ts,
          },
          {
            name: isCore ? 'CHASSIS0:RE0:CPU' : 'TempSensor2',
            description: isCore ? 'Routing engine inlet' : 'Front-panel inlet',
            instant_c: intakeTemp,
            max_c: intakeTemp + 2,
            alarm: false,
            high_warn_c: s2Warn,
            high_alarm_c: s2Alarm,
            alarm_threshold_c: s2Alarm,
            last_update: ts,
          },
        ]
      })(),
      modules,
      telemetry_state: 'LIVE',
      last_update: ts,
    })
    idx++
  }
  return out
}

const ALARM_SEVERITY_ORDER = { CRITICAL: 0, MAJOR: 1, MINOR: 2, WARNING: 3, UNKNOWN: 4 }

/** Deterministic OpenConfig chassis alarms matching netstatex /api/v1/alarms contract. */
export function alarmsAt(inv, nowMs = Date.now()) {
  const ts = new Date(nowMs).toISOString()
  const created = new Date(nowMs - 5 * 60 * 1000).toISOString()
  const devices = [...inv.keys()]
  const out = []

  if (devices[0]) {
    out.push({
      device: devices[0],
      id: 'CHASSIS:PSU_FAULT',
      resource: isCoreDevice(devices[0]) ? 'PSM0' : 'PowerSupply1',
      severity: 'MAJOR',
      text: 'Power supply input feed degraded',
      type_id: 'EQPT',
      time_created: created,
      state: 'ACTIVE',
      telemetry_state: 'LIVE',
      last_update: ts,
    })
  }
  const opticPort = devices[1] ? inv.get(devices[1])?.keys().next().value : undefined
  if (opticPort) {
    out.push({
      device: devices[1],
      id: 'CHASSIS:OPTIC_WARN',
      resource: opticPort,
      severity: 'MINOR',
      text: 'Transceiver RX power approaching low warning threshold',
      type_id: 'ENV',
      time_created: created,
      state: 'ACTIVE',
      telemetry_state: 'LIVE',
      last_update: ts,
    })
  }
  if (devices[2]) {
    out.push({
      device: devices[2],
      id: 'CHASSIS:TEMP_RESOLVED',
      resource: isCoreDevice(devices[2]) ? 'CHASSIS0:CB0:EXHAUST' : 'TempSensor1',
      severity: 'WARNING',
      text: 'Intake temperature returned to normal',
      type_id: 'ENV',
      time_created: new Date(nowMs - 20 * 60 * 1000).toISOString(),
      state: 'CLEARED',
      telemetry_state: 'LIVE',
      last_update: ts,
    })
  }
  if (devices[5]) {
    out.push({
      device: devices[5],
      id: 'CHASSIS:FAN_TRAY_FAIL',
      resource: 'FanTray1',
      severity: 'CRITICAL',
      text: 'Fan tray 1 redundant airflow loss',
      type_id: 'EQPT',
      time_created: created,
      state: 'ACTIVE',
      telemetry_state: 'LIVE',
      last_update: ts,
    })
  }
  if (devices[6]) {
    out.push({
      device: devices[6],
      id: 'CHASSIS:BGP_PREFIX_WARN',
      resource: 'Routing',
      severity: 'MINOR',
      text: 'BGP peer prefix count near soft threshold',
      type_id: 'SW',
      time_created: created,
      state: 'ACTIVE',
      telemetry_state: 'LIVE',
      last_update: ts,
    })
  }

  out.sort(
    (a, b) =>
      (a.state === 'ACTIVE' ? 0 : 1) - (b.state === 'ACTIVE' ? 0 : 1) ||
      (ALARM_SEVERITY_ORDER[a.severity] ?? 9) - (ALARM_SEVERITY_ORDER[b.severity] ?? 9) ||
      a.id.localeCompare(b.id),
  )
  return out
}

/** Deterministic CPU & memory telemetry matching netstatex /api/v1/resources (incl. EOS 4.28 null mem & IOS-XR node_memory). */
export function resourcesAt(inv, nowMs = Date.now()) {
  const ts = new Date(nowMs).toISOString()
  const devices = [...inv.keys()]
  const isCoreName = isCoreDevice
  const firstCoreIdx = devices.findIndex(isCoreName)
  const iosXrIdx = firstCoreIdx >= 0 ? firstCoreIdx : 0
  const nonCoreIdx = devices.findIndex((n, i) => i !== iosXrIdx && !isCoreName(n))
  const eos428Idx = nonCoreIdx >= 0 ? nonCoreIdx : (devices.length > 1 ? (iosXrIdx === 0 ? 1 : 0) : -1)

  return devices.map((name, idx) => {
    const h = hash(name)
    const elevated = idx === 7
    const cpuBase = elevated ? 88.4 : 12 + (h % 35) + Math.round(Math.sin(nowMs / 45_000) * 20) / 10
    const cpuTotalPct = Math.round(Math.max(1, Math.min(99, cpuBase)) * 10) / 10

    if (idx === eos428Idx) {
      return {
        device: name,
        cpu_total_pct: cpuTotalPct,
        cpu_cores: [{ index: 'ALL', total_instant: cpuTotalPct, total_avg: Math.max(1, cpuTotalPct - 1.2), idle_instant: Math.round((100 - cpuTotalPct) * 10) / 10, last_update: ts }],
        component_cpus: [{ name: 'Supervisor1', instant_pct: cpuTotalPct, avg_pct: Math.max(1, cpuTotalPct - 0.8), max_pct: Math.min(100, cpuTotalPct + 6.5), last_update: ts }],
        memory: {
          total_bytes: 8_589_934_592,
          reserved_bytes: 1_073_741_824,
          used_bytes: null,
          free_bytes: null,
          utilization_pct: null,
        },
        telemetry_state: 'LIVE',
        last_update: ts,
      }
    }

    const totalBytes = isCoreName(name) ? 34_359_738_368 : 17_179_869_184
    const reservedBytes = 1_073_741_824
    const utilPct = elevated ? 86.5 : 22 + (h % 38)
    const usedBytes = Math.round((totalBytes * utilPct) / 100)
    const freeBytes = totalBytes - usedBytes

    const base = {
      device: name,
      cpu_total_pct: cpuTotalPct,
      cpu_cores: [{ index: 'ALL', total_instant: cpuTotalPct, total_avg: Math.max(1, cpuTotalPct - 1.4), idle_instant: Math.round((100 - cpuTotalPct) * 10) / 10, last_update: ts }],
      component_cpus: idx === iosXrIdx
        ? [
            { name: '0/RP0/CPU0', instant_pct: cpuTotalPct, avg_pct: Math.max(1, cpuTotalPct - 1.0), max_pct: Math.min(100, cpuTotalPct + 8.0), last_update: ts },
            { name: '0/0/CPU0', instant_pct: Math.max(1, cpuTotalPct - 3.5), avg_pct: Math.max(1, cpuTotalPct - 4.0), max_pct: Math.min(100, cpuTotalPct + 5.0), last_update: ts },
          ]
        : [{ name: 'CPU0', instant_pct: cpuTotalPct, avg_pct: Math.max(1, cpuTotalPct - 1.1), max_pct: Math.min(100, cpuTotalPct + 5.5), last_update: ts }],
      memory: {
        total_bytes: totalBytes,
        reserved_bytes: reservedBytes,
        used_bytes: usedBytes,
        free_bytes: freeBytes,
        utilization_pct: utilPct,
      },
      telemetry_state: 'LIVE',
      last_update: ts,
    }

    if (idx === iosXrIdx) {
      base.node_memory = [
        {
          node: '0/RP0/CPU0',
          total_bytes: totalBytes,
          free_bytes: freeBytes,
          free_app_bytes: Math.max(0, freeBytes - 1_610_612_736),
          reserved_bytes: reservedBytes,
          used_bytes: usedBytes,
          utilization_pct: utilPct,
          last_update: ts,
        },
        {
          node: '0/0/CPU0',
          total_bytes: 17_179_869_184,
          free_bytes: 12_884_901_888,
          free_app_bytes: 11_811_160_064,
          reserved_bytes: 536_870_912,
          used_bytes: 4_294_967_296,
          utilization_pct: 25.0,
          last_update: ts,
        },
      ]
    }
    return base
  })
}

const ntpServerRow = (address, { prefer, reachable, stratum, offsetSeconds, rootDelaySeconds, rootDispersionSeconds, ts }) => ({
  address,
  port: 123,
  version: 4,
  association_type: 'SERVER',
  iburst: true,
  prefer,
  stratum,
  poll_interval: 64,
  root_delay_seconds: rootDelaySeconds,
  root_dispersion_seconds: rootDispersionSeconds,
  offset_seconds: offsetSeconds,
  reachable,
  last_update: ts,
})

/** Deterministic NTP sync telemetry using RFC 5737 documentation IPs (synced, unsynced, and Junos config-only). */
export function ntpAt(inv, nowMs = Date.now()) {
  const ts = new Date(nowMs).toISOString()
  const devices = [...inv.keys()]
  const unsyncedIdx = devices.length >= 4 ? 3 : (devices.length > 1 ? 1 : -1)
  const configOnlyIdx = devices.length > 2 ? 2 : -1

  return devices.map((name, idx) => {
    const h = hash(name)
    const isCore = isCoreDevice(name)

    if (idx === unsyncedIdx) {
      return {
        device: name,
        enabled: true,
        auth_enabled: false,
        auth_mismatch: 0,
        synchronized: false,
        system_peer: null,
        stratum: 16,
        offset_seconds: null,
        root_delay_seconds: null,
        root_dispersion_seconds: null,
        servers: [
          ntpServerRow('192.0.2.123', { prefer: true, reachable: false, stratum: 16, offsetSeconds: null, rootDelaySeconds: null, rootDispersionSeconds: null, ts }),
          ntpServerRow('192.0.2.124', { prefer: false, reachable: false, stratum: 16, offsetSeconds: null, rootDelaySeconds: null, rootDispersionSeconds: null, ts }),
        ],
        telemetry_state: 'LIVE',
        last_update: ts,
      }
    }

    if (idx === configOnlyIdx) {
      return {
        device: name,
        enabled: true,
        auth_enabled: false,
        auth_mismatch: 0,
        synchronized: null,
        system_peer: null,
        stratum: null,
        offset_seconds: null,
        root_delay_seconds: null,
        root_dispersion_seconds: null,
        servers: [
          ntpServerRow('192.0.2.123', { prefer: true, reachable: null, stratum: null, offsetSeconds: null, rootDelaySeconds: null, rootDispersionSeconds: null, ts }),
          ntpServerRow('192.0.2.124', { prefer: false, reachable: null, stratum: null, offsetSeconds: null, rootDelaySeconds: null, rootDispersionSeconds: null, ts }),
        ],
        telemetry_state: 'LIVE',
        last_update: ts,
      }
    }

    const offset = Math.round(((h % 9) - 4) * 0.00012 * 100000) / 100000
    return {
      device: name,
      enabled: true,
      auth_enabled: false,
      auth_mismatch: 0,
      synchronized: true,
      system_peer: '192.0.2.123',
      stratum: 2,
      offset_seconds: offset,
      root_delay_seconds: 0.0031,
      root_dispersion_seconds: 0.0018,
      ...(isCore ? { active_node: '0/RP0/CPU0' } : {}),
      servers: [
        ntpServerRow('192.0.2.123', { prefer: true, reachable: true, stratum: 1, offsetSeconds: offset, rootDelaySeconds: 0.0031, rootDispersionSeconds: 0.0018, ts }),
        ntpServerRow('192.0.2.124', { prefer: false, reachable: true, stratum: 1, offsetSeconds: offset + 0.00015, rootDelaySeconds: 0.0042, rootDispersionSeconds: 0.0021, ts }),
      ],
      telemetry_state: 'LIVE',
      last_update: ts,
    }
  })
}

/** Deterministic QoS output queue and PFC telemetry matching netstatex /api/v1/qos. */
export function qosAt(inv, nowMs = Date.now()) {
  const ts = new Date(nowMs).toISOString()
  const devices = [...inv.keys()]
  return devices.map((name, idx) => {
    const dev = inv.get(name)
    const ifaces = dev instanceof Map && dev.size > 0 ? [...dev.keys()].slice(0, 4) : ['Ethernet1']
    const isCore = isCoreDevice(name)
    // about 2% of devices, so the showcase's real alarms stay visible
    const deviceDrops = idx === 0 || hash(name) % 50 === 0
    const queues = []
    const pfc = []
    let totalDroppedPkts = 0
    let totalDroppedPps = 0
    let queuesWithDrops = 0
    const dropIfaces = new Set()

    for (let i = 0; i < ifaces.length; i++) {
      const iface = ifaces[i]
      const h = hash(`${name}:${iface}`)
      const qNames = isCore ? ['0', '3'] : ['UC0', 'UC3']
      for (let qi = 0; qi < qNames.length; qi++) {
        const hasDrops = deviceDrops && ((i === 0 && qi === 0) || (h + qi) % 7 === 0)
        const droppedPkts = hasDrops ? 120 + (h % 900) : 0
        const droppedPps = hasDrops ? Math.round((0.5 + ((h % 15) * 0.4)) * 10) / 10 : 0
        const droppedOctets = droppedPkts * 1024
        const droppedBps = Math.round(droppedPps * 1024 * 8)
        totalDroppedPkts += droppedPkts
        totalDroppedPps += droppedPps
        if (droppedPkts > 0) {
          queuesWithDrops++
          dropIfaces.add(iface)
        }
        queues.push({
          interface: iface,
          queue: qNames[qi],
          transmit_pkts: 500_000 + (h % 200_000),
          transmit_octets: (500_000 + (h % 200_000)) * 900,
          dropped_pkts: droppedPkts,
          dropped_octets: droppedOctets,
          ...(isCore ? { ecn_marked_pkts: hasDrops ? 14 : 0, max_len_bytes: hasDrops ? 65_536 : 4_096 } : {}),
          dropped_pps: droppedPps,
          dropped_bps: droppedBps,
          last_update: ts,
        })
      }
      if (isCore && i === 0) {
        pfc.push({
          interface: iface,
          priority: '3',
          rx_pause_pkts: 24,
          tx_pause_pkts: 0,
          rx_pause_pps: 0.2,
          tx_pause_pps: 0,
          watchdog_detected: 0,
          watchdog_restored: 0,
          last_update: ts,
        })
      }
    }

    return {
      device: name,
      queues,
      pfc,
      total_dropped_pkts: totalDroppedPkts,
      total_dropped_pps: Math.round(totalDroppedPps * 10) / 10,
      queues_total: queues.length,
      queues_with_drops: queuesWithDrops,
      interfaces_with_drops: dropIfaces.size,
      telemetry_state: 'LIVE',
      last_update: ts,
    }
  })
}

/** Deterministic ASIC/NPU pipeline drop, error, and table utilization telemetry matching netstatex /api/v1/pipeline. */
export function pipelineAt(inv, nowMs = Date.now()) {
  const ts = new Date(nowMs).toISOString()
  return [...inv.keys()].map((name, idx) => {
    const h = hash(name)
    const isCore = isCoreDevice(name)
    const component = isCore ? 'FPC0:NPU0' : 'Linecard0'
    const dropRate = Math.round(((h % 12) * 0.5) * 10) / 10
    const lpmUtil = idx === 0 ? 72.5 : Math.round((25 + (h % 45)) * 10) / 10
    const lpmMax = 100_000
    const lpmUsed = Math.round((lpmMax * lpmUtil) / 100)
    const aclUtil = Math.round((15 + (h % 35)) * 10) / 10
    const aclMax = 16_384
    const aclUsed = Math.round((aclMax * aclUtil) / 100)
    const maxUtil = Math.max(lpmUtil, aclUtil)

    return {
      device: name,
      components: [
        {
          component,
          drops: [
            { reason: 'no_route', count: 400 + (h % 500), rate_per_sec: dropRate, last_update: ts },
            { reason: 'acl_drop', count: 20 + (h % 40), rate_per_sec: 0, last_update: ts },
          ],
          errors: [
            { reason: 'lookup_memory_error', count: 0, rate_per_sec: 0, last_update: ts },
          ],
          control_plane: [
            { reason: 'bgp', count: 12_000 + (h % 4_000), rate_per_sec: 4.5, last_update: ts },
          ],
          fabric: [],
          resources: [
            { resource: 'ipv4_lpm', used: lpmUsed, max: lpmMax, utilization_pct: lpmUtil, last_update: ts },
            { resource: 'tcam_acl', used: aclUsed, max: aclMax, utilization_pct: aclUtil, last_update: ts },
          ],
          last_update: ts,
        },
      ],
      total_drop_rate: dropRate,
      total_error_rate: 0,
      max_resource_utilization_pct: maxUtil,
      telemetry_state: 'LIVE',
      last_update: ts,
    }
  })
}

/** Deterministic VRF & FIB summary telemetry matching netstatex /api/v1/forwarding. */
export function forwardingAt(inv, nowMs = Date.now()) {
  const ts = new Date(nowMs).toISOString()
  return [...inv.keys()].map((name) => {
    const h = hash(name)
    const isCore = isCoreDevice(name)
    if (isCore) {
      const defV4 = 8_200 + (h % 600)
      const defV6 = 64 + (h % 40)
      const defMpls = 620 + (h % 120)
      const defNh = 18 + (h % 10)
      const vrfV4 = 120 + (h % 80)
      const vrfV6 = 12 + (h % 8)
      const vrfNh = 6
      return {
        device: name,
        instances: [
          {
            name: 'DEFAULT',
            type: 'DEFAULT_INSTANCE',
            enabled: true,
            aft_state_synced: true,
            ipv4_unicast_entries: defV4,
            ipv6_unicast_entries: defV6,
            mpls_entries: defMpls,
            next_hop_entries: defNh,
            next_hop_groups: 12,
            fib_anomalies: 0,
            last_update: ts,
          },
          {
            name: 'MGMT',
            type: 'L3VRF',
            enabled: true,
            route_distinguisher: '65001:100',
            aft_state_synced: true,
            ipv4_unicast_entries: vrfV4,
            ipv6_unicast_entries: vrfV6,
            mpls_entries: null,
            next_hop_entries: vrfNh,
            fib_anomalies: 0,
            last_update: ts,
          },
        ],
        vrf_count: 2,
        total_ipv4_entries: defV4 + vrfV4,
        total_ipv6_entries: defV6 + vrfV6,
        total_mpls_entries: defMpls,
        total_next_hops: defNh + vrfNh,
        all_synced: true,
        fib_anomalies: 0,
        telemetry_state: 'LIVE',
        last_update: ts,
      }
    }

    // Mirrors EOS/Junos devices exporting VRF inventory without FIB route counts (null, never fake zero)
    return {
      device: name,
      instances: [
        {
          name: 'default',
          type: 'DEFAULT_INSTANCE',
          enabled: true,
          aft_state_synced: null,
          ipv4_unicast_entries: null,
          ipv6_unicast_entries: null,
          mpls_entries: null,
          next_hop_entries: null,
          last_update: ts,
        },
        {
          name: 'MGMT',
          type: 'L3VRF',
          enabled: true,
          route_distinguisher: '65001:200',
          aft_state_synced: null,
          ipv4_unicast_entries: null,
          ipv6_unicast_entries: null,
          mpls_entries: null,
          next_hop_entries: null,
          last_update: ts,
        },
      ],
      vrf_count: 2,
      total_ipv4_entries: null,
      total_ipv6_entries: null,
      total_mpls_entries: null,
      total_next_hops: null,
      all_synced: null,
      fib_anomalies: null,
      telemetry_state: 'LIVE',
      last_update: ts,
    }
  })
}

const leafPairKey = (name) => {
  const m = /^(.*?)-leaf-\d+$/i.exec(name)
  if (m) return m[1]
  const idx = name.indexOf('-')
  return idx > 0 ? name.slice(0, idx) : 'default'
}

/** Deterministic EVPN control-plane telemetry for Arista fabric switches matching netstatex /api/v1/evpn. */
export function evpnAt(inv, nowMs = Date.now()) {
  const ts = new Date(nowMs).toISOString()
  const fabricDevices = [...inv.keys()].filter(isFabricSwitch).sort()
  if (fabricDevices.length === 0) return []

  const leaves = fabricDevices.filter((n) => !/spine/i.test(n))
  const esiDownLeaf = fabricDevices.length >= 3 && leaves.length > 0 ? (leaves[1] ?? leaves[0]) : null
  const leafGroups = new Map()
  for (const leaf of leaves) {
    const key = leafPairKey(leaf)
    if (!leafGroups.has(key)) leafGroups.set(key, [])
    leafGroups.get(key).push(leaf)
  }
  const esisByLeaf = new Map()
  for (const [key, group] of leafGroups) {
    group.sort()
    const keyHash = hash(key)
    const b7 = ((keyHash >>> 8) & 0xff).toString(16).padStart(2, '0')
    const b8 = (keyHash & 0xff).toString(16).padStart(2, '0')
    for (let i = 0; i < group.length; i++) {
      const leaf = group[i]
      const pairIdx = Math.floor(i / 2)
      const inPair = i % 2
      const pairHex = ((pairIdx + 1) & 0xff).toString(16).padStart(2, '0')
      const esis = [
        {
          esi: `00:11:22:33:44:55:66:${b7}:${b8}:${pairHex}`,
          interface: 'Port-Channel10',
          oper_state: leaf === esiDownLeaf ? 'DOWN' : 'UP',
          designated_forwarder: inPair === 0,
          redundancy_mode: 'ALL_ACTIVE',
          last_update: ts,
        },
      ]
      if (pairIdx === 0 && group.length >= 2) {
        esis.push({
          esi: `00:11:22:33:44:55:77:${b7}:${b8}:01`,
          interface: 'Port-Channel20',
          oper_state: 'UP',
          designated_forwarder: inPair === 1,
          redundancy_mode: 'ALL_ACTIVE',
          last_update: ts,
        })
      }
      esisByLeaf.set(leaf, esis)
    }
  }

  return fabricDevices.map((name) => {
    const instances = [
      {
        name: 'VLAN100',
        vni: 10100,
        vlan: '100',
        vrf: null,
        route_distinguisher: '65100:10100',
        import_rts: ['65100:10100'],
        export_rts: ['65100:10100'],
        oper_state: 'UP',
        last_update: ts,
      },
      {
        name: 'VLAN200',
        vni: 10200,
        vlan: '200',
        vrf: null,
        route_distinguisher: '65100:10200',
        import_rts: ['65100:10200'],
        export_rts: ['65100:10200'],
        oper_state: 'UP',
        last_update: ts,
      },
      {
        name: 'VRF:TENANT-PROD',
        vni: 50001,
        vlan: null,
        vrf: 'TENANT-PROD',
        route_distinguisher: '65100:50001',
        import_rts: ['65100:50001'],
        export_rts: ['65100:50001'],
        oper_state: 'UP',
        last_update: ts,
      },
      {
        name: 'VRF:TENANT-DEV',
        vni: 50002,
        vlan: null,
        vrf: 'TENANT-DEV',
        route_distinguisher: '65100:50002',
        import_rts: ['65100:50002'],
        export_rts: ['65100:50002'],
        oper_state: 'UP',
        last_update: ts,
      },
    ]
    const esis = esisByLeaf.get(name) ?? []
    const l2Count = instances.filter((i) => i.vlan !== null).length
    const l3Count = instances.filter((i) => i.vrf !== null).length
    const esiDownCount = esis.filter((e) => e.oper_state !== 'UP').length

    return {
      device: name,
      telemetry_state: 'LIVE',
      vxlan_enabled: true,
      evi_count: instances.length,
      l2_vni_count: l2Count,
      l3_vni_count: l3Count,
      esi_count: esis.length,
      esi_down_count: esiDownCount,
      mac_count: null,
      ip_count: null,
      type2_routes: null,
      type3_routes: null,
      type5_routes: null,
      instances,
      esis,
      last_update: ts,
    }
  })
}

/** Deterministic VXLAN VTI & VNI telemetry for Arista fabric switches matching netstatex /api/v1/vxlan. */
export function vxlanAt(inv, nowMs = Date.now()) {
  const ts = new Date(nowMs).toISOString()
  const fabricDevices = [...inv.keys()].filter(isFabricSwitch).sort()
  if (fabricDevices.length === 0) return []

  const leaves = fabricDevices.filter((n) => !/spine/i.test(n))
  const vniDownDev = fabricDevices.length >= 3 ? (leaves[1] ?? leaves[0] ?? fabricDevices[2]) : null
  const siteOf = (name) => name.split('-')[0]
  // grouped once: comparing every switch with every other took seconds for a full showcase
  const bySite = new Map()
  for (const name of fabricDevices) {
    if (!bySite.has(siteOf(name))) bySite.set(siteOf(name), [])
    bySite.get(siteOf(name)).push(name)
  }
  const vtepsOf = (names) => [...new Set(names.map((d) => rfc5737Addr(d, 20)))]
  const allVteps = vtepsOf(fabricDevices)
  const siteVteps = new Map([...bySite].map(([site, names]) => [site, names.length > 1 ? vtepsOf(names) : allVteps]))

  return fabricDevices.map((name) => {
    const sourceVtep = rfc5737Addr(name, 20)
    const remoteVteps = siteVteps.get(siteOf(name)).filter((ip) => ip !== sourceVtep).slice(0, 4)
    const vniDown = name === vniDownDev
    const vnis = [
      { vni: 10100, type: 'l2', vlan: '100', vrf: null, oper_state: 'UP', flood_vtep_count: remoteVteps.length, last_update: ts },
      { vni: 10200, type: 'l2', vlan: '200', vrf: null, oper_state: 'UP', flood_vtep_count: remoteVteps.length, last_update: ts },
      { vni: 50001, type: 'l3', vlan: null, vrf: 'TENANT-PROD', oper_state: 'UP', flood_vtep_count: null, last_update: ts },
      { vni: 50002, type: 'l3', vlan: null, vrf: 'TENANT-DEV', oper_state: vniDown ? 'DOWN' : 'UP', flood_vtep_count: null, last_update: ts },
    ]
    const l2Count = vnis.filter((v) => v.type === 'l2').length
    const l3Count = vnis.filter((v) => v.type === 'l3').length
    const vniDownCount = vnis.filter((v) => v.oper_state !== 'UP').length

    return {
      device: name,
      telemetry_state: 'LIVE',
      interface: 'Vxlan1',
      oper_state: 'UP',
      admin_state: 'UP',
      source_interface: 'Loopback1',
      source_vtep: sourceVtep,
      udp_port: 4789,
      l2_vni_count: l2Count,
      l3_vni_count: l3Count,
      vni_down_count: vniDownCount,
      remote_vtep_count: remoteVteps.length,
      remote_vteps: remoteVteps,
      tunnels: [
        {
          interface: 'Vxlan1',
          oper_state: 'UP',
          admin_state: 'UP',
          source_interface: 'Loopback1',
          source_vtep: sourceVtep,
          udp_port: 4789,
          last_update: ts,
        },
      ],
      vnis,
      last_update: ts,
    }
  })
}
