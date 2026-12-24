import { describe, expect, test } from 'vitest'
import { Status } from './DevicePanel'
import { BusyError } from '../hooks/useNapalm'

describe('DevicePanel Status', () => {
  test('test_Status_busy_error_names_shared_napalm_cause', () => {
    const el = Status({ query: { isLoading: false, error: new BusyError('busy') }, label: 'LLDP' })
    expect(JSON.stringify(el)).toContain('NAPALM busy (shared by all users) — try again in a moment')
  })
})
