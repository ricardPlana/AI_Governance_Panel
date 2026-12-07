import {
  COLLECTORS,
  FACT_COPILOT_CREDIT_BALANCE,
  FACT_COPILOT_CREDIT_DAY,
  FACT_COPILOT_FUNDING,
  FACT_COPILOT_SPENDING_POLICY,
  planFetch,
  query,
  readCollectorState,
  recordFailure,
  recordSuccess,
  startOfUtcDay,
  upsertPrincipals,
  writeFacts,
  type FactValue,
  type TokenClient,
} from '@aigov/core';

import type { CollectResult } from './collect.js';
import { COST_API_BASE, getAll, getJson, lookUpUsers } from './costApi.js';
import {
  CREDITS_COLLECTOR,
  balanceFacts,
  creditDayFacts,
  creditDays,
  fundingFacts,
  fundingMonths,
  parseBalance,
  parseFunding,
  parsePolicies,
  parseServiceUsage,
  parseUserUsage,
  policyFacts,
  principalsForUsers,
  type ServiceUsage,
  type UserUsage,
} from './credits.js';
import { M365_SURFACE_KEY } from './usage.js';

const BASE = COST_API_BASE;
const ymd = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * Collect Copilot Credits from the Copilot Cost Management API.
 *
 * Every run:
 *
 *   1. Snapshots the tenant balance and the spending policies — the API keeps no history of
 *      either, so the panel's history is these snapshots.
 *   2. Reads funding for the months in play: the running month, the one before, and any month the
 *      day window touches.
 *   3. Reads credits per person and per service for every completed day since the watermark,
 *      less three days, which are read again because a day keeps settling after it closes.
 *
 * Days are fetched completely before anything is written, and the window's rows are then
 * replaced, not merged: a person whose credits were restated away must not keep a stale row.
 */
export async function collectCopilotCredits(graph: TokenClient, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['m365-copilot-credits'];
  const state = await readCollectorState(descriptor.name);

  try {
    const plan = planFetch(descriptor, state, now);
    const window =
      plan.mode === 'incremental' && plan.windows.length > 0
        ? { from: plan.windows[0]!.from, to: plan.windows[plan.windows.length - 1]!.to }
        : null;
    const days = window ? creditDays(window) : [];
    const today = startOfUtcDay(now);
    let rowsWritten = 0;

    // 1. Snapshots.
    const balance = parseBalance(await getJson(graph, `${BASE}/getTenantCreditBalance`));
    rowsWritten += await writeFacts(FACT_COPILOT_CREDIT_BALANCE, balanceFacts(today, balance, now));
    const policies = parsePolicies(await getAll(graph, `${BASE}/spendingPolicies`));
    rowsWritten += await writeFacts(
      FACT_COPILOT_SPENDING_POLICY,
      policyFacts(today, policies, now),
    );

    // 2. Funding per month. A month with no usage at all answers 404 ("no represented usage"),
    // which on this tenant means the months before credits began; it writes nothing.
    for (const month of fundingMonths(days, now)) {
      const funding = parseFunding(
        await getJson(graph, `${BASE}/usageReports/fundingUsageRecords?month=${month}`, {
          notFoundIsEmpty: true,
        }),
      );
      rowsWritten += await writeFacts(FACT_COPILOT_FUNDING, fundingFacts(month, funding, now));
    }

    // 3. Credits per day: fetch everything first.
    const fetched: { day: Date; users: UserUsage[]; services: ServiceUsage[] }[] = [];
    for (const day of days) {
      const range = `startDate=${ymd(day)}&endDate=${ymd(new Date(day.getTime() + 86_400_000))}`;
      const users = parseUserUsage(
        await getAll(graph, `${BASE}/usageReports/userUsageRecords?${range}&$top=100`),
      );
      const services = parseServiceUsage(
        await getAll(graph, `${BASE}/usageReports/serviceUsageRecords?${range}&$top=100`),
      );
      fetched.push({ day, users, services });
    }

    const userIds = [...new Set(fetched.flatMap((f) => f.users.map((u) => u.userId)))];
    const directory = await lookUpUsers(graph, userIds);
    const { principals, principalIdByUser } = principalsForUsers(userIds, directory);
    const keys = await upsertPrincipals(M365_SURFACE_KEY, principals);

    const facts: Record<string, FactValue>[] = fetched.flatMap((f) =>
      creditDayFacts(f.day, f.users, f.services, principalIdByUser, keys, now),
    );

    if (window && days.length > 0) {
      await query(
        `DELETE FROM panel.FactCopilotCreditDay
         WHERE Collector = @collector AND DateKey BETWEEN @fromKey AND @toKey`,
        {
          collector: CREDITS_COLLECTOR,
          fromKey: Number(ymd(days[0]!).replace(/-/g, '')),
          toKey: Number(ymd(days[days.length - 1]!).replace(/-/g, '')),
        },
      );
    }
    rowsWritten += await writeFacts(FACT_COPILOT_CREDIT_DAY, facts);

    await recordSuccess(descriptor, state, window?.to ?? null, rowsWritten);
    return { collector: descriptor.name, rowsWritten, skipped: null };
  } catch (error) {
    await recordFailure(descriptor, error);
    throw error;
  }
}
