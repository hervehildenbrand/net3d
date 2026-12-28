import { naturalCompare } from './layout'
import { liveIface, type LiveIface, type SiteTelemetry } from './livestatus'
import { isNetworkPortEnd } from './ports'

/** Structural subset of a cable termination (server and web SiteCable both satisfy it). */
export interface DeviceCableEnd {
  kind: string
  /** Termination (interface/port) name. */
  name: string
  deviceName: string | null
  rackName: string | null
  termType?: string
}

export interface DeviceLink {
  /** Interface on the device being asked about. */
  interfaceName: string
  remoteDeviceName: string | null
  remoteInterfaceName: string | null
  /** Rack of the remote end (null for circuits / dangling cables). */
  remoteRackName: string | null
  kind: 'data' | 'mgmt'
  cableId: string
  /** Set when the device's end is a console or power port: no traffic, no LLDP. */
  nonNetwork?: true
}

/** Management links (mgmt0, Mgmt-*) vs data links, by local interface name. */
export function classifyCableKind(interfaceName: string): 'data' | 'mgmt' {
  return /^mgmt/i.test(interfaceName) ? 'mgmt' : 'data'
}

/**
 * All documented cables touching a device, normalized so the device's own
 * interface comes first regardless of which cable side it terminates on.
 * Sorted by interface name for a stable port-allocation listing.
 */
export function getCablesForDevice(
  cables: { id: string; a: DeviceCableEnd | null; b: DeviceCableEnd | null }[],
  deviceName: string,
): DeviceLink[] {
  const links: DeviceLink[] = []
  for (const c of cables) {
    const local = c.a?.deviceName === deviceName ? c.a : c.b?.deviceName === deviceName ? c.b : null
    if (!local) continue
    const remote = local === c.a ? c.b : c.a
    links.push({
      interfaceName: local.name,
      remoteDeviceName: remote?.deviceName ?? null,
      remoteInterfaceName: remote?.name ?? null,
      remoteRackName: remote?.rackName ?? null,
      kind: classifyCableKind(local.name),
      cableId: c.id,
      ...(isNetworkPortEnd(local) ? {} : { nonNetwork: true as const }),
    })
  }
  return links.sort((x, y) => naturalCompare(x.interfaceName, y.interfaceName))
}

/** Live rates of one of a device's links, seen from the device (rx = into this port): the port's own reading as is, else the cabled peer's reading mirrored (this port's rx is the peer's tx). */
export function portLive(
  telemetry: SiteTelemetry | undefined,
  deviceName: string,
  link: Pick<DeviceLink, 'interfaceName' | 'remoteDeviceName' | 'remoteInterfaceName'>,
): LiveIface | undefined {
  if (!telemetry) return undefined
  const own = liveIface(telemetry.devices[deviceName], link.interfaceName)
  if (own || !link.remoteDeviceName || !link.remoteInterfaceName) return own
  const peer = liveIface(telemetry.devices[link.remoteDeviceName], link.remoteInterfaceName)
  return (
    peer && {
      rxBps: peer.txBps,
      txBps: peer.rxBps,
      capacityBps: peer.capacityBps,
      stale: peer.stale,
    }
  )
}
