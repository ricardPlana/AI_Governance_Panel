import {
  COLLECTORS,
  FACT_COPILOT_CREDIT_SESSION,
  planFetch,
  query,
  readCollectorState,
  recordFailure,
  recordSuccess,
  upsertPrincipals,
  writeFacts,
  type FactValue,
  type TokenClient,
} from '@aigov/core';

import type { CollectResult } from './collect.js';
import { creditDays, parseUserUsage, principalsForUsers } from './credits.js';
import { COST_API_BASE, getAll, lookUpUsers } from './costApi.js';
import {
  SESSIONS_COLLECTOR,
  hasSessions,
  parseSessions,
  sessionFacts,
  type CreditSession,
} from './sessions.js';
import { M365_SURFACE_KEY } from './usage.js';

const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const dateKey = (d: Date): number => Number(ymd(d).replace(/-/g, ''));

/**
 * Collect Copilot Credits per session from the Copilot Cost Management API.
 *
 * For every completed day since the watermark, less three days that are read again: the day's
 * usage records say who used credits, and one request per person returns that person's sessions.
 * The session window is the whole UTC day — the API takes at most 24 hours and nothing in the
 * future, which a completed day always satisfies.
 *
 * The work goes window by window, two weeks at a time. Each window is fetched completely, its
 * rows are replaced, and the watermark moves — so a first run that is throttled or cut short has
 * kept everything up to its last finished window, and the next run carries on from there.
 */
export async function collectCopilotSessions(
  graph: TokenClient,
  now: Date,
): Promise<CollectResult> {
  const descriptor = COLLECTORS['m365-copilot-sessions'];
  let state = await readCollectorState(descriptor.name);

  try {
    const plan = planFetch(descriptor, state, now);
    const windows = plan.mode === 'incremental' ? plan.windows : [];
    let rowsWritten = 0;

    for (const window of windows) {
      const days = creditDays(window);
      const fetched: { day: Date; userId: string; sessions: CreditSession[] }[] = [];

      for (const day of days) {
        const next = new Date(day.getTime() + 86_400_000);
        const users = parseUserUsage(
          await getAll(
            graph,
            `${COST_API_BASE}/usageReports/userUsageRecords?startDate=${ymd(day)}&endDate=${ymd(next)}&$top=100`,
          ),
        );
        for (const user of users.filter(hasSessions)) {
          const range = `startDateTime=${ymd(day)}T00:00:00Z&endDateTime=${ymd(next)}T00:00:00Z`;
          const sessions = parseSessions(
            await getAll(
              graph,
              `${COST_API_BASE}/usageReports/userUsageDetails/${encodeURIComponent(user.userId)}/sessions?${range}&$top=100`,
            ),
          );
          fetched.push({ day, userId: user.userId, sessions });
        }
      }

      const userIds = [...new Set(fetched.map((f) => f.userId))];
      const directory = await lookUpUsers(graph, userIds);
      const { principals, principalIdByUser } = principalsForUsers(userIds, directory);
      const keys = await upsertPrincipals(M365_SURFACE_KEY, principals);

      const facts: Record<string, FactValue>[] = fetched.flatMap((f) => {
        const principalId = principalIdByUser.get(f.userId);
        const principalKey = principalId === undefined ? undefined : keys.get(principalId);
        if (principalId === undefined || principalKey === undefined) return [];
        return sessionFacts(f.day, principalId, principalKey, f.sessions, now);
      });

      // Replaced, not merged: a session restated away must not keep a stale row.
      if (days.length > 0) {
        await query(
          `DELETE FROM panel.FactCopilotCreditSession
           WHERE Collector = @collector AND DateKey BETWEEN @fromKey AND @toKey`,
          {
            collector: SESSIONS_COLLECTOR,
            fromKey: dateKey(days[0]!),
            toKey: dateKey(days[days.length - 1]!),
          },
        );
      }
      const rows = await writeFacts(FACT_COPILOT_CREDIT_SESSION, facts);
      rowsWritten += rows;
      await recordSuccess(descriptor, state, window.to, rows);
      state = await readCollectorState(descriptor.name);
    }

    if (windows.length === 0) await recordSuccess(descriptor, state, null, 0);
    return { collector: descriptor.name, rowsWritten, skipped: null };
  } catch (error) {
    await recordFailure(descriptor, error);
    throw error;
  }
}
