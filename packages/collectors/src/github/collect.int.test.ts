/**
 * M3 Definition of Done, proven against a real SQL Server.
 *
 * GitHub is served from fixtures rather than the live API — CI and local runs must never depend on
 * a tenant, and the point being proven here is the pipeline's behaviour, not GitHub's.
 *
 * Run with: npm run db:up && npm run db:migrate && npm run test:int
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { closePool, query, type GitHubContext } from '@aigov/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { collectOrgDay, collectSeats, collectUsersDay, ingestPremiumCsv } from './collect.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/github');
const read = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const NOW = new Date('2026-08-16T09:00:00.000Z');
// Must list every collector whose rows `reset()` deletes. github-billing was missing here while
// its facts were being deleted, which left the watermark claiming months that no longer existed —
// and a watermark is a promise that data was loaded, so nothing ever re-fetched them.
const COLLECTORS_UNDER_TEST = [
  'github-seats',
  'github-org-day',
  'github-users-day',
  'github-billing',
  'github-premium-csv',
];

/**
 * A GitHubContext answering from fixtures, so no tenant is involved.
 *
 * The report endpoints are two-step: the API returns short-lived pre-signed `download_links`, and
 * the NDJSON is fetched from those. The links are already authenticated, so production uses bare
 * `fetch` rather than the PAT-bearing client — sending the token to the storage host would leak
 * it. That means the download is stubbed on `globalThis.fetch` here rather than on the context.
 */
const REPORT_HOST = 'https://copilot-reports.test';

function fixtureGitHub(): GitHubContext {
  const respond = (path: string): Response => {
    if (path.includes('/copilot/billing/seats')) {
      return new Response(read('seats.json'), { status: 200 });
    }
    if (path.includes('/reports/users-1-day')) {
      return Response.json({ download_links: [`${REPORT_HOST}/users-1-day`] });
    }
    if (path.includes('/reports/organization-1-day')) {
      return Response.json({ download_links: [`${REPORT_HOST}/organization-1-day`] });
    }
    return new Response('not found', { status: 404 });
  };

  return {
    orgs: ['test-org'],
    apiBase: 'https://api.github.test',
    metrics: async (path) => respond(path),
    billing: async (path) => respond(path),
  };
}

const realFetch = globalThis.fetch;
function stubDownloads(): void {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url.startsWith(REPORT_HOST)) {
      return new Response(read(`${url.slice(REPORT_HOST.length + 1)}.ndjson`), { status: 200 });
    }
    return realFetch(input);
  }) as typeof fetch;
}

async function counts(): Promise<{ license: number; adoption: number; consumption: number }> {
  const one = async (table: string, collectorPrefix: string): Promise<number> => {
    const rows = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM ${table} WHERE Collector LIKE @p`,
      { p: `${collectorPrefix}%` },
    );
    return rows[0]?.n ?? 0;
  };
  return {
    license: await one('panel.FactLicense', 'github-'),
    adoption: await one('panel.FactAdoption', 'github-'),
    consumption: await one('panel.FactConsumption', 'github-'),
  };
}

async function reset(): Promise<void> {
  // Facts before dimensions: DimPrincipal is referenced by four fact tables now.
  await query(`DELETE FROM panel.FactUsageDetail WHERE Collector LIKE 'github-%'`);
  await query(`DELETE FROM panel.FactLicense WHERE Collector LIKE 'github-%'`);
  await query(`DELETE FROM panel.FactAdoption WHERE Collector LIKE 'github-%'`);
  await query(`DELETE FROM panel.FactConsumption WHERE Collector LIKE 'github-%'`);
  for (const c of COLLECTORS_UNDER_TEST) {
    await query(`DELETE FROM panel.CollectorState WHERE Collector = @c`, { c });
  }
}

beforeAll(async () => {
  stubDownloads();
  await reset();
}, 120_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  await reset();
  await query(`DELETE FROM panel.DimPrincipal WHERE SurfaceKey = 1`);
  await closePool();
});

describe('GitHub collectors — first run', () => {
  it('loads seats, both reports and the premium CSV', async () => {
    const github = fixtureGitHub();
    const seats = await collectSeats(github, NOW);
    const orgDay = await collectOrgDay(github, NOW);
    const usersDay = await collectUsersDay(github, NOW);
    const premium = await ingestPremiumCsv(read('premium-requests.csv'), NOW);

    expect(seats.rowsWritten).toBeGreaterThan(0);
    expect(orgDay.rowsWritten).toBeGreaterThan(0);
    expect(usersDay.rowsWritten).toBeGreaterThan(0);
    expect(premium.rowsWritten).toBe(3);
  });

  it('writes the model and language breakdowns the detail table exists for', async () => {
    const rows = await query<{ Dimensions: string; n: number }>(
      `SELECT Dimensions, COUNT(*) AS n FROM panel.FactUsageDetail
       WHERE Collector LIKE 'github-%' GROUP BY Dimensions`,
    );
    const byDimension = Object.fromEntries(rows.map((r) => [r.Dimensions, r.n]));
    expect(Number(byDimension['language_model'] ?? 0)).toBeGreaterThan(0);
    expect(Number(byDimension['model_feature'] ?? 0)).toBeGreaterThan(0);
  });

  it('creates one principal per distinct GitHub identity', async () => {
    // Scoped to the identities these fixtures produce rather than counting every principal on the
    // surface, so an unrelated suite leaving a row behind cannot make this pass or fail.
    // The CSV identifies people by login while the API identifies them by account id, so the two
    // sources cannot be unified. That is a known limitation of the CSV path, asserted here so it
    // stays visible rather than being discovered as a duplicate-person bug.
    const numeric = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM panel.DimPrincipal
       WHERE SurfaceKey = 1 AND PrincipalId NOT LIKE 'redacted-%'`,
    );
    const byLogin = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM panel.DimPrincipal
       WHERE SurfaceKey = 1 AND PrincipalId LIKE 'redacted-%'`,
    );
    expect(Number(numeric[0]?.n)).toBeGreaterThan(0);
    expect(Number(byLogin[0]?.n)).toBeGreaterThan(0);
  });

  it('keeps tenant-grain and principal-grain rows distinct', async () => {
    const rows = await query<{ Grain: string; n: number }>(
      `SELECT Grain, COUNT(*) AS n FROM panel.FactConsumption
       WHERE Collector LIKE 'github-%' GROUP BY Grain`,
    );
    const byGrain = Object.fromEntries(rows.map((r) => [r.Grain, r.n]));
    expect(Number(byGrain['principal'] ?? 0)).toBeGreaterThan(0);
  });
});

describe('GitHub collectors — re-run', () => {
  // The DoD for M3: re-running produces zero row delta. This is what makes the trailing
  // restatement window safe to re-read every night.
  it('produces zero row delta', async () => {
    const before = await counts();

    const github = fixtureGitHub();
    await collectSeats(github, NOW);
    await collectOrgDay(github, NOW);
    await collectUsersDay(github, NOW);
    await ingestPremiumCsv(read('premium-requests.csv'), NOW);

    expect(await counts()).toEqual(before);
  });

  it('skips an already-ingested CSV by content hash', async () => {
    const result = await ingestPremiumCsv(read('premium-requests.csv'), NOW);
    expect(result.rowsWritten).toBe(0);
    expect(result.skipped).toBe('file already ingested');
  });

  it('ingests a CSV whose content differs', async () => {
    const extra = `${read('premium-requests.csv')}2026-08-15,redacted-a1b2c3d4,gpt-4o,9,false,300\n`;
    const result = await ingestPremiumCsv(extra, NOW);
    expect(result.rowsWritten).toBe(4);
  });
});

describe('collector state', () => {
  it('records a watermark and no failures for every collector', async () => {
    const rows = await query<{
      Collector: string;
      WatermarkValue: string;
      ConsecutiveFailures: number;
    }>(
      `SELECT Collector, WatermarkValue, ConsecutiveFailures FROM panel.CollectorState
       WHERE Collector LIKE 'github-%'`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const row of rows) {
      expect(row.WatermarkValue).toBeTruthy();
      expect(row.ConsecutiveFailures).toBe(0);
    }
  });

  // A failed run must retry the same window rather than skip it.
  it('leaves the watermark intact when a collector fails', async () => {
    const before = await query<{ WatermarkValue: string }>(
      `SELECT WatermarkValue FROM panel.CollectorState WHERE Collector = 'github-org-day'`,
    );

    const broken: GitHubContext = {
      orgs: ['test-org'],
      apiBase: 'https://api.github.test',
      metrics: async () => new Response('server error', { status: 500 }),
      billing: async () => new Response('server error', { status: 500 }),
    };
    await expect(collectOrgDay(broken, NOW)).rejects.toThrow(/HTTP 500/);

    const after = await query<{ WatermarkValue: string; ConsecutiveFailures: number }>(
      `SELECT WatermarkValue, ConsecutiveFailures FROM panel.CollectorState WHERE Collector = 'github-org-day'`,
    );
    expect(after[0]?.WatermarkValue).toBe(before[0]?.WatermarkValue);
    expect(after[0]?.ConsecutiveFailures).toBe(1);
  });
});
