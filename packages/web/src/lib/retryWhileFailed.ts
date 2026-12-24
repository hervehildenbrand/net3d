/** `refetchInterval` for data the map cannot do without and that has no retry button: ask again while it failed. */
export const retryWhileFailed = (query: { state: { status: string } }): number | false =>
  query.state.status === 'error' ? 15_000 : false
