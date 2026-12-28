import { describe, expect, test } from 'vitest'
import { bareHost, buildDeviceOwners } from '../src/device-owner'

const dev = (name: string, primaryIp: string | null = null, oobIp: string | null = null) => ({ name, primaryIp, oobIp })
const hostOf = (m: Record<string, string>) => (n: string) => m[n]

describe('bareHost', () => {
  test.each([
    ['192.0.2.5/24', '192.0.2.5'],
    ['192.0.2.5:6030', '192.0.2.5'],
    ['192.0.2.5', '192.0.2.5'],
    ['[2001:db8::1]:6030', '2001:db8::1'],
    ['[2001:db8::1]', '2001:db8::1'],
    ['2001:DB8::1/64', '2001:db8::1'],
    // the same address written out in full must compare equal to its short form
    ['2001:0DB8:0:0:0:0:0:1', '2001:db8::1'],
    ['Sw1.Example.net:6030', 'sw1.example.net'],
    [' sw1 ', 'sw1'],
    ['', null],
    ['  ', null],
    [null, null],
    [undefined, null],
  ])('test_bareHost_%s_returns_%s', (input, expected) => {
    expect(bareHost(input)).toBe(expected)
  })
})

describe('buildDeviceOwners', () => {
  test('test_buildDeviceOwners_uniqueName_ownedByItsSite', () => {
    expect(buildDeviceOwners([{ site: 'DC1', secondary: false, devices: [dev('sw1')] }])).toEqual({ sw1: 'DC1' })
  })
  test('test_buildDeviceOwners_sharedNameNoCollector_firstSiteOwns', () => {
    const sites = [
      { site: 'DC1', secondary: false, devices: [dev('sw1', '192.0.2.10/24')] },
      { site: 'LAB1', secondary: true, devices: [dev('sw1', '198.51.100.10/24')] },
    ]
    expect(buildDeviceOwners(sites)).toEqual({ sw1: 'DC1' })
  })
  test('test_buildDeviceOwners_sharedNameAddressMatchesLaterSite_laterSiteOwns', () => {
    const sites = [
      { site: 'DC1', secondary: false, devices: [dev('sw1', '192.0.2.10/24')] },
      { site: 'LAB1', secondary: true, devices: [dev('sw1', null, '198.51.100.10/24')] },
    ]
    expect(buildDeviceOwners(sites, hostOf({ sw1: '198.51.100.10:6030' }))).toEqual({ sw1: 'LAB1' })
  })
  test('test_buildDeviceOwners_sharedNameNoAddressMatches_firstSiteOwns', () => {
    const sites = [
      { site: 'DC1', secondary: false, devices: [dev('sw1', '192.0.2.10/24')] },
      { site: 'LAB1', secondary: true, devices: [dev('sw1', '198.51.100.10/24')] },
    ]
    expect(buildDeviceOwners(sites, hostOf({ sw1: '203.0.113.9' }))).toEqual({ sw1: 'DC1' })
  })
  test('test_buildDeviceOwners_onlySecondaryLoadedAndAddressContradicts_noOwner', () => {
    const sites = [{ site: 'LAB1', secondary: true, devices: [dev('sw1', '198.51.100.10/24')] }]
    expect(buildDeviceOwners(sites, hostOf({ sw1: '192.0.2.10' }))).toEqual({})
  })
  test('test_buildDeviceOwners_secondaryWithoutAnyAddress_isNotContradicted', () => {
    const sites = [{ site: 'LAB1', secondary: true, devices: [dev('sw1')] }]
    expect(buildDeviceOwners(sites, hostOf({ sw1: '192.0.2.10' }))).toEqual({ sw1: 'LAB1' })
  })
  test('test_buildDeviceOwners_collectorReportsDnsName_secondaryStillOwns', () => {
    const sites = [{ site: 'LAB1', secondary: true, devices: [dev('sw1', '198.51.100.10/24')] }]
    expect(buildDeviceOwners(sites, hostOf({ sw1: 'sw1.example.net:6030' }))).toEqual({ sw1: 'LAB1' })
  })
  test('test_buildDeviceOwners_firstSourceAddressDiffers_stillOwns', () => {
    const sites = [{ site: 'DC1', secondary: false, devices: [dev('sw1', '192.0.2.10/24')] }]
    expect(buildDeviceOwners(sites, hostOf({ sw1: '203.0.113.9' }))).toEqual({ sw1: 'DC1' })
  })
  test('test_buildDeviceOwners_twoSecondariesOneContradicted_theOtherOwns', () => {
    const sites = [
      { site: 'LAB1', secondary: true, devices: [dev('sw1', '198.51.100.10/24')] },
      { site: 'LAB2', secondary: true, devices: [dev('sw1')] },
    ]
    expect(buildDeviceOwners(sites, hostOf({ sw1: '192.0.2.10' }))).toEqual({ sw1: 'LAB2' })
  })
  test('test_buildDeviceOwners_addressMatchesTheOobAddressOfTheFirstSite_firstSiteOwns', () => {
    const sites = [
      { site: 'DC1', secondary: false, devices: [dev('sw1', '192.0.2.10/24', '2001:db8::10/64')] },
      { site: 'LAB1', secondary: true, devices: [dev('sw1', '198.51.100.10/24')] },
    ]
    expect(buildDeviceOwners(sites, hostOf({ sw1: '[2001:DB8::10]:6030' }))).toEqual({ sw1: 'DC1' })
  })
  test('test_buildDeviceOwners_namesAreIndependent_eachGetsItsOwnOwner', () => {
    const sites = [
      { site: 'DC1', secondary: false, devices: [dev('sw1', '192.0.2.10/24'), dev('sw2')] },
      { site: 'LAB1', secondary: true, devices: [dev('sw1', '198.51.100.10/24'), dev('sw3', '198.51.100.13/24')] },
    ]
    expect(buildDeviceOwners(sites, hostOf({ sw1: '198.51.100.10', sw3: '198.51.100.13' }))).toEqual({
      sw1: 'LAB1',
      sw2: 'DC1',
      sw3: 'LAB1',
    })
  })
})
