/**
 * Capture sanitized GitHub fixtures from the live tenant.
 *
 *   npm run capture:fixtures
 *
 * Every payload is redacted between the response and the disk write, so the raw file never
 * exists — see `captureFixture`. The capture refuses to write when an identifier survives.
 *
 * Why this is a committed script rather than a one-off: the first fixture set for this surface was
 * hand-written from documentation, because there was no tenant to capture from. It encoded a
 * per-user schema that the endpoint of that name does not return, and the parser tests passed
 * against the invention for weeks. Re-capturing has to be a single command, or it will not happen
 * the next time the payload changes.
 */
import {
  captureCsvFixture,
  captureFixture,
  captureNdjsonFixture,
  connectGitHub,
  connectGraph,
  createLogger,
  tryGetSecret,
} from '@aigov/core';

import { enterpriseSlugFromEnv, fixtureLiterals } from './fixture-literals.js';

const log = createLogger({ script: 'capture-fixtures' });
const SALT = process.env['AIGOV_FIXTURE_SALT'] ?? 'aigov-fixture-salt';

const client = await connectGitHub();
const org = client.orgs[0];
if (!org) throw new Error('AIGOV_GITHUB_ORG is empty.');
const opts = { salt: SALT, literals: fixtureLiterals() };

/** Follow a report's signed download links and concatenate the NDJSON they point at. */
async function reportText(path: string): Promise<string> {
  const response = await client.metrics(path);
  if (response.status === 204) throw new Error(`${path} returned 204 — no activity that day.`);
  if (!response.ok) throw new Error(`${path} returned ${response.status}`);
  const body = (await response.json()) as { download_links?: string[] };
  const parts: string[] = [];
  for (const link of body.download_links ?? []) {
    const file = await fetch(link);
    if (!file.ok) throw new Error(`download link returned ${file.status}`);
    parts.push(await file.text());
  }
  return parts.join('\n');
}

/**
 * Walk back from the latency edge to a day worth capturing.
 *
 * Three states have to be told apart, and only the third is useful:
 *
 *   * **204** — valid report, nobody worked that day. Weekends. Not an error.
 *   * **200 with thin rows** — a real but quiet day. The breakdown arrays are empty, so a fixture
 *     taken from it parses fine and exercises none of the flattening the detail table exists for.
 *     A first capture landed on one of these and three tests went red, correctly.
 *   * **200 with breakdowns** — what a fixture needs.
 *
 * `isUseful` decides the third case, so the caller states what the fixture has to demonstrate
 * rather than trusting a status code to imply it.
 */
async function firstDayWithData(
  report: string,
  isUseful: (rows: Record<string, unknown>[]) => boolean = () => true,
): Promise<string> {
  for (let age = 3; age <= 30; age++) {
    const day = new Date(Date.now() - age * 86_400_000).toISOString().slice(0, 10);
    const path = `/orgs/${org}/copilot/metrics/reports/${report}?day=${day}`;
    const response = await client.metrics(path);
    // Not `response.ok` — that is true for 204, the "valid report, no data" case.
    if (response.status !== 200) continue;

    const rows = (await reportText(path))
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    if (rows.length > 0 && isUseful(rows)) return day;
  }
  throw new Error(`No day with usable data for ${report} in the last 30 days.`);
}

/** A row is worth capturing when it carries the breakdowns the detail table is built from. */
function hasBreakdowns(rows: Record<string, unknown>[]): boolean {
  const arrays = ['totals_by_ide', 'totals_by_language_model', 'totals_by_model_feature'];
  return rows.some((row) => arrays.every((key) => (row[key] as unknown[] | undefined)?.length));
}

const usersDay = await firstDayWithData('users-1-day', hasBreakdowns);
log.info('capturing', { report: 'users-1-day', day: usersDay });
const users = await captureNdjsonFixture(
  'github',
  'users-1-day',
  () => reportText(`/orgs/${org}/copilot/metrics/reports/users-1-day?day=${usersDay}`),
  opts,
);

const orgDay = await firstDayWithData('organization-1-day');
log.info('capturing', { report: 'organization-1-day', day: orgDay });
const orgRows = await captureNdjsonFixture(
  'github',
  'organization-1-day',
  () => reportText(`/orgs/${org}/copilot/metrics/reports/organization-1-day?day=${orgDay}`),
  opts,
);

log.info('capturing', { endpoint: 'seats' });
await captureFixture(
  'github',
  'seats',
  async () => {
    const r = await client.billing(`/orgs/${org}/copilot/billing/seats?per_page=100`);
    if (!r.ok) throw new Error(`seats returned ${r.status}`);
    return r.json();
  },
  opts,
);

const now = new Date();
log.info('capturing', { endpoint: 'billing-usage' });
await captureFixture(
  'github',
  'billing-usage',
  async () => {
    const enterprise = enterpriseSlugFromEnv();
    if (!enterprise) throw new Error('billing usage needs a ghe.com AIGOV_GITHUB_API_URL');
    const r = await client.billing(
      `/enterprises/${enterprise}/settings/billing/usage?year=${now.getUTCFullYear()}&month=${now.getUTCMonth() + 1}`,
    );
    if (!r.ok) throw new Error(`billing usage returned ${r.status}`);
    return r.json();
  },
  opts,
);

// --- Microsoft 365 -------------------------------------------------------------------------
//
// Skipped when Graph is not configured, so the GitHub capture still works on its own.
if ((await tryGetSecret('graphClientId')) !== null) {
  const graph = await connectGraph();
  log.info('capturing', { surface: 'm365', report: 'usage-detail' });
  await captureCsvFixture(
    'm365',
    'usage-detail',
    async () => {
      const response = await graph.request(
        "/copilot/reports/getMicrosoft365CopilotUsageUserDetail(period='D30',version='v2')",
      );
      if (!response.ok) throw new Error(`M365 usage report returned ${response.status}`);
      return response.text();
    },
    ['User Principal Name', 'Display Name'],
    opts,
  );

  log.info('capturing', { surface: 'm365', report: 'app-user-detail' });
  await captureCsvFixture(
    'm365',
    'app-user-detail',
    async () => {
      const response = await graph.request("/reports/getM365AppUserDetail(period='D30')");
      if (!response.ok) throw new Error(`M365 app user detail returned ${response.status}`);
      return response.text();
    },
    // The only identifier the report carries; it has no Display Name column.
    ['User Principal Name'],
    opts,
  );
}

log.info('captured', { users: users.length, orgRows: orgRows.length });
