/**
 * Capture a sanitized Copilot Cost Management fixture from the live tenant.
 *
 *   npm run capture:credits
 *
 * One file holds every response the `m365-copilot-credits` collector reads — the tenant balance,
 * a month of funding, a day of service and user usage, the spending policies and the directory
 * lookup that turns a user id into a UPN. They are redacted **together**, in one pass, because the
 * redactor's pseudonyms are stable only within a pass: captured separately, a user id in the usage
 * records and the same id in the directory answer would map to different fakes and the join the
 * collector depends on could not be tested.
 *
 * Trimmed before redaction, as every capture is:
 *
 *   * `createdBy` / `lastModifiedBy` on a policy name the admins who edited it. Never read.
 *   * A funding record's `id` repeats its `fundingClass`. The redactor treats every `id` as an
 *     identifier and would replace the word "prepaid" everywhere it occurs, `prepaidCredits`
 *     included, so the duplicate goes before it can.
 *   * `@odata.nextLink` carries an opaque skip token. Paging is tested with a synthetic page.
 */
import { captureFixture, connectGraph, createLogger } from '@aigov/core';

import { fixtureLiterals } from './fixture-literals.js';

const log = createLogger({ script: 'capture-credits-fixture' });
const SALT = process.env['AIGOV_FIXTURE_SALT'] ?? 'aigov-fixture-salt';
const BASE = 'https://graph.microsoft.com/beta/copilot/costManagement';

type Json = Record<string, unknown>;

const graph = await connectGraph();

async function get(url: string): Promise<Json> {
  const response = await graph.request(url);
  if (!response.ok) throw new Error(`${url.replace(BASE, '')} returned ${response.status}`);
  const body = (await response.json()) as Json;
  delete body['@odata.nextLink'];
  return body;
}

const day = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number): Date => new Date(d.getTime() + n * 86_400_000);
const today = new Date(`${day(new Date())}T00:00:00Z`);

/** The most recent completed day on which at least three people used credits. */
async function busyDay(): Promise<Date> {
  for (let back = 1; back <= 21; back++) {
    const d = addDays(today, -back);
    const body = await get(
      `${BASE}/usageReports/userUsageRecords?startDate=${day(d)}&endDate=${day(addDays(d, 1))}&$top=5`,
    );
    if (((body['value'] as unknown[]) ?? []).length >= 3) return d;
  }
  throw new Error('No day with three or more credit users in the last three weeks.');
}

await captureFixture(
  'm365',
  'copilot-cost',
  async () => {
    const d = await busyDay();
    const range = `startDate=${day(d)}&endDate=${day(addDays(d, 1))}`;
    const lastMonth = day(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1)));

    const userUsage = await get(
      `${BASE}/usageReports/userUsageRecords?${range}&$top=5&$count=true&$orderby=consumedQuantity desc`,
    );
    const ids = ((userUsage['value'] as Json[]) ?? []).map((r) => String(r['userId']));
    const users = await get(
      `https://graph.microsoft.com/v1.0/users?$filter=id in (${ids.map((i) => `'${i}'`).join(',')})` +
        '&$select=id,userPrincipalName,displayName',
    );

    const funding = await get(
      `${BASE}/usageReports/fundingUsageRecords?month=${lastMonth.slice(0, 7)}`,
    );
    for (const r of (funding['value'] as Json[]) ?? []) delete r['id'];

    const policies = await get(`${BASE}/spendingPolicies`);
    for (const p of (policies['value'] as Json[]) ?? []) {
      delete p['createdBy'];
      delete p['lastModifiedBy'];
    }

    return {
      capturedDay: day(d),
      capturedMonth: lastMonth.slice(0, 7),
      tenantBalance: await get(`${BASE}/getTenantCreditBalance`),
      funding,
      serviceUsage: await get(`${BASE}/usageReports/serviceUsageRecords?${range}`),
      userUsage,
      users,
      spendingPolicies: policies,
    };
  },
  { salt: SALT, literals: fixtureLiterals() },
);

log.info('captured', { fixture: 'm365/copilot-cost.json' });
