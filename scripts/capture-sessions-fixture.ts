/**
 * Capture a sanitized Copilot Cost Management **sessions** fixture from the live tenant.
 *
 *   npm run capture:sessions
 *
 * One file holds what the `m365-copilot-sessions` collector reads for one day: the usage records
 * that say who used credits, each of those people's sessions, and the directory lookup that turns
 * a user id into a UPN. They are redacted together, in one pass, for the reason given in
 * `capture-credits-fixture.ts`: pseudonyms are stable only within a pass, and the collector joins
 * the three on the user id.
 *
 * Kept apart from `copilot-cost.json` on purpose. Re-capturing that file would move it to another
 * day and change every figure its tests assert.
 *
 * `@odata.nextLink` is dropped — it carries an opaque skip token. Paging is tested with a
 * synthetic page.
 */
import { captureFixture, connectGraph, createLogger } from '@aigov/core';

import { fixtureLiterals } from './fixture-literals.js';

const log = createLogger({ script: 'capture-sessions-fixture' });
const SALT = process.env['AIGOV_FIXTURE_SALT'] ?? 'aigov-fixture-salt';
const BASE = 'https://graph.microsoft.com/beta/copilot/costManagement/usageReports';
/** How many people's sessions to keep: enough to test the join, few enough to read. */
const PEOPLE = 3;

type Json = Record<string, unknown>;

const graph = await connectGraph();

async function get(url: string): Promise<Json> {
  const response = await graph.request(url);
  if (!response.ok) throw new Error(`Request returned ${response.status}`);
  const body = (await response.json()) as Json;
  delete body['@odata.nextLink'];
  return body;
}

const day = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number): Date => new Date(d.getTime() + n * 86_400_000);
const today = new Date(`${day(new Date())}T00:00:00Z`);

await captureFixture(
  'm365',
  'copilot-sessions',
  async () => {
    // The most recent completed day on which enough people used credits, one of them in more
    // than one session — a day of single sessions would not exercise the breakdown.
    for (let back = 1; back <= 21; back++) {
      const d = addDays(today, -back);
      const userUsage = await get(
        `${BASE}/userUsageRecords?startDate=${day(d)}&endDate=${day(addDays(d, 1))}` +
          `&$top=${PEOPLE}&$orderby=consumedQuantity desc`,
      );
      const rows = (userUsage['value'] as Json[]) ?? [];
      if (rows.length < PEOPLE || !rows.some((r) => Number(r['sessionCount']) > 1)) continue;

      const ids = rows.map((r) => String(r['userId']));
      const users = await get(
        `https://graph.microsoft.com/v1.0/users?$filter=id in (${ids.map((i) => `'${i}'`).join(',')})` +
          '&$select=id,userPrincipalName,displayName',
      );
      const range = `startDateTime=${day(d)}T00:00:00Z&endDateTime=${day(addDays(d, 1))}T00:00:00Z`;
      const sessions: { user: string; body: Json }[] = [];
      for (const id of ids) {
        sessions.push({
          user: id,
          body: await get(`${BASE}/userUsageDetails/${id}/sessions?${range}&$top=100`),
        });
      }
      return { capturedDay: day(d), userUsage, users, sessions };
    }
    throw new Error('No day in the last three weeks with enough people and a multi-session user.');
  },
  { salt: SALT, literals: fixtureLiterals() },
);

log.info('captured', { fixture: 'm365/copilot-sessions.json' });
