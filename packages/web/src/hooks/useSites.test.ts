import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { useCircuits } from './useCircuits'
import { useSites } from './useSites'

test('test_sitesAndCircuits_failedLoad_isTriedAgainUntilItWorks', () => {
  const client = new QueryClient()
  const Probe = () => {
    useSites()
    useCircuits()
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)))
  const intervals = (status: string) =>
    client.getQueryCache().getAll().map((q) => {
      const { refetchInterval } = q.options as { refetchInterval?: (q: unknown) => unknown }
      return refetchInterval?.({ state: { status } })
    })
  expect(intervals('error')).toEqual([15_000, 15_000])
  expect(intervals('success')).toEqual([false, false])
  client.clear()
})
