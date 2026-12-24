import { describe, expect, test } from 'vitest'
import { isNetworkRole, lldpTargets, type LldpTargetDevice } from '../src'

const dev = (id: string, name: string, roleName: string, status = 'active'): LldpTargetDevice => ({
  id,
  name,
  roleName,
  status,
})

const racks = [
  {
    id: 'r1',
    devices: [dev('1', 'leaf1', 'leaf'), dev('2', 'srv1', 'server'), dev('3', 'sp-planned', 'spine', 'planned')],
  },
  { id: 'r2', devices: [dev('4', 'fw1', 'firewall')] },
]

describe('lldpTargets', () => {
  test('test_lldpTargets_site_level_returns_active_network_role_devices_only', () => {
    expect(lldpTargets(racks).map((d) => d.name)).toEqual(['leaf1', 'fw1'])
  })

  test('test_lldpTargets_rack_level_adds_active_devices_of_that_rack_once', () => {
    expect(lldpTargets(racks, 'r1').map((d) => d.name)).toEqual(['leaf1', 'fw1', 'srv1'])
  })

  test('test_lldpTargets_unknown_rack_adds_nothing', () => {
    expect(lldpTargets(racks, 'nope').map((d) => d.name)).toEqual(['leaf1', 'fw1'])
  })
})

describe('isNetworkRole', () => {
  test('test_isNetworkRole_monitor_is_not_network', () => {
    expect(isNetworkRole('monitor')).toBe(false)
    expect(isNetworkRole('Leaf')).toBe(true)
  })

  test('test_isNetworkRole_network_roles_match_case_insensitively', () => {
    for (const role of ['switch_leaf', 'switch_spine', 'Router', 'firewall-edge', 'Leaf Switch'])
      expect(isNetworkRole(role)).toBe(true)
  })

  test('test_isNetworkRole_non_network_roles_rejected', () => {
    for (const role of ['server', 'pdu', 'patch panel']) expect(isNetworkRole(role)).toBe(false)
  })
})
