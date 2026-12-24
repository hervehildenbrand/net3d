import { expect, it } from 'vitest'
import { siteDetailQueryOptions } from './useSiteDetail'

it('siteDetailQueryOptions is the one definition of the site query', () => {
  const o = siteDetailQueryOptions('netbox', 'AMS1')
  expect(o.queryKey).toEqual(['site', 'netbox', 'AMS1'])
  expect(o.staleTime).toBe(300_000)
})
