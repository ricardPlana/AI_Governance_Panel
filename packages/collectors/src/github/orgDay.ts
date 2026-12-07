import { rowKey, type FactValue } from '@aigov/core';

import { GITHUB_SURFACE_KEY } from './seats.js';
import { dayToDateKey } from './ndjson.js';

/**
 * The `organization-1-day` report — one row per organization per day.
 *
 * It replaces `/orgs/{org}/copilot/metrics`, which returns 404 on this host. The shapes are not
 * comparable: the old endpoint nested counters four levels deep under feature/editor/model, while
 * this one is flat with the same five `totals_by_*` arrays that `users-1-day` carries.
 *
 * These rows are `Grain='tenant'` and carry no principal. The per-person rows for the same days
 * come from `users-1-day`, and the `Grain` column is the only thing stopping a distinct-user
 * measure from counting both.
 */
const COLLECTOR = 'github-org-day';

export interface OrgDayRow {
  readonly day: string;
  readonly organization_id?: string;
  readonly daily_active_users?: number;
  readonly weekly_active_users?: number;
  readonly monthly_active_users?: number;
  readonly monthly_active_chat_users?: number;
  readonly monthly_active_agent_users?: number;
  readonly daily_active_cli_users?: number;
  readonly user_initiated_interaction_count?: number;
  readonly code_generation_activity_count?: number;
  readonly code_acceptance_activity_count?: number;
  readonly loc_suggested_to_add_sum?: number;
  readonly loc_added_sum?: number;
  readonly pull_requests?: number;
}

const n = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Acceptance rate for the day. Null rather than 0 when nothing was generated. */
export function acceptanceRate(row: OrgDayRow): number | null {
  const generations = n(row.code_generation_activity_count);
  return generations === 0 ? null : n(row.code_acceptance_activity_count) / generations;
}

export function orgDayAdoptionFacts(
  rows: readonly OrgDayRow[],
  org: string,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  return rows.map((row) => {
    const dateKey = dayToDateKey(row.day);
    return {
      RowKey: rowKey('FactAdoption', 'GitHubCopilot', dateKey, 'tenant', org),
      DateKey: dateKey,
      SurfaceKey: GITHUB_SURFACE_KEY,
      PrincipalKey: null,
      Grain: 'tenant',
      Scope: org,
      ActiveFlag: n(row.daily_active_users) > 0,
      AdoptionPhase: null,
      AdoptionPhaseNumber: null,
      FeatureBreakdownJson: JSON.stringify({
        dailyActiveUsers: n(row.daily_active_users),
        weeklyActiveUsers: n(row.weekly_active_users),
        monthlyActiveUsers: n(row.monthly_active_users),
        monthlyActiveChatUsers: n(row.monthly_active_chat_users),
        monthlyActiveAgentUsers: n(row.monthly_active_agent_users),
        dailyActiveCliUsers: n(row.daily_active_cli_users),
        interactions: n(row.user_initiated_interaction_count),
        generations: n(row.code_generation_activity_count),
        acceptances: n(row.code_acceptance_activity_count),
        acceptanceRate: acceptanceRate(row),
        locSuggested: n(row.loc_suggested_to_add_sum),
        locAccepted: n(row.loc_added_sum),
        pullRequests: n(row.pull_requests),
      }),
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    };
  });
}
