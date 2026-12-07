import { useIsFetching, useQuery, type UseQueryResult } from '@tanstack/react-query';

import { fetchKpi, type KpiParams, type KpiResult } from './api';

/**
 * One KPI. The query key includes the params so a date change re-fetches rather than re-renders.
 *
 * `enabled: false` skips the request entirely — for a personal measure on a page the executive
 * role also opens, where asking would only earn a 403.
 */
export function useKpi<T>(
  name: string,
  params: KpiParams = {},
  options: { enabled?: boolean } = {},
): UseQueryResult<KpiResult<T>> {
  return useQuery({
    queryKey: ['kpi', name, params],
    queryFn: () => fetchKpi<T>(name, params),
    enabled: options.enabled ?? true,
  });
}

/**
 * Whether any request on screen has yet to answer for the first time.
 *
 * Empty states ask this before claiming there is nothing to show. A table that renders "No rows"
 * while its request is still in flight — on a cold Functions host that is several seconds — reads
 * as an empty dataset, and the numbers arriving a moment later look like a glitch. Asking once,
 * here, covers every table, tile and empty state, including ones added later, without each page
 * having to thread its own loading flag through.
 */
export function useFirstLoadPending(): boolean {
  return useIsFetching({ predicate: (q) => q.state.data === undefined }) > 0;
}

/** Whether anything at all is being fetched — first loads and refreshes alike. */
export function useAnyFetching(): boolean {
  return useIsFetching() > 0;
}
