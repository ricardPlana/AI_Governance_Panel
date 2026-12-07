/**
 * M4 Definition of Done, proven against a real SQL Server.
 *
 * Graph is served from fixtures — no tenant is involved. The DoD is that the collector parses
 * correctly with and without concealed UPNs, and that an unchanged report costs nothing.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { closePool, query, type TokenClient } from '@aigov/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { collectM365Usage } from './collect.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/m365');
const read = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const NOW = new Date('2026-08-16T09:00:00.000Z');
const COLLECTOR = 'm365-usage';

/** A Graph client answering with a fixed CSV body. */
function fixtureGraph(csv: string): TokenClient {
  return {
    baseUrl: 'https://graph.test',
    request: async () => new Response(csv, { status: 200 }),
  };
}

async function factCounts(): Promise<{
  adoption: number;
  consumption: number;
  license: number;
}> {
  const one = async (table: string): Promise<number> => {
    const rows = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM ${table} WHERE Collector = @c`,
      { c: COLLECTOR },
    );
    return rows[0]?.n ?? 0;
  };
  return {
    adoption: await one('panel.FactAdoption'),
    consumption: await one('panel.FactConsumption'),
    license: await one('panel.FactLicense'),
  };
}

async function reset(): Promise<void> {
  // Facts before dimensions: DimPrincipal is referenced by three fact tables, and deleting it
  // first fails on the foreign key rather than cascading.
  await query(`DELETE FROM panel.FactAdoption WHERE Collector = @c`, { c: COLLECTOR });
  await query(`DELETE FROM panel.FactConsumption WHERE Collector = @c`, { c: COLLECTOR });
  await query(`DELETE FROM panel.FactLicense WHERE Collector = @c`, { c: COLLECTOR });
  await query(`DELETE FROM panel.CollectorState WHERE Collector = @c`, { c: COLLECTOR });
  await query(`DELETE FROM panel.DimPrincipal WHERE SurfaceKey = 2`);
}

beforeAll(reset, 120_000);

afterAll(async () => {
  await reset();
  await closePool();
});

describe('first run — names visible', () => {
  it('loads adoption and prompt facts', async () => {
    const result = await collectM365Usage(fixtureGraph(read('usage-detail.csv')), NOW);
    expect(result.skipped).toBeNull();
    expect(result.rowsWritten).toBe(9); // 3 adoption + 3 prompt + 3 licence
    expect(await factCounts()).toEqual({ adoption: 3, consumption: 3, license: 3 });
  });

  it('records the report refresh date as the watermark, not the run time', async () => {
    const rows = await query<{ WatermarkValue: string }>(
      `SELECT WatermarkValue FROM panel.CollectorState WHERE Collector = @c`,
      { c: COLLECTOR },
    );
    expect(rows[0]?.WatermarkValue).toBe('2026-08-14');
  });

  it('stores the UPN when the tenant does not conceal', async () => {
    const rows = await query<{ Upn: string | null; IsPseudonymized: boolean }>(
      `SELECT Upn, IsPseudonymized FROM panel.DimPrincipal WHERE SurfaceKey = 2`,
    );
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.Upn !== null)).toBe(true);
    expect(rows.every((r) => r.IsPseudonymized === false)).toBe(true);
  });
});

describe('re-run with an unchanged report', () => {
  // The endpoint has no `since` parameter, so this skip IS the incrementality. Without it every
  // run would rewrite the whole tenant's rows.
  it('skips the entire ingestion', async () => {
    const result = await collectM365Usage(fixtureGraph(read('usage-detail.csv')), NOW);
    expect(result.rowsWritten).toBe(0);
    expect(result.skipped).toBe('report unchanged since 2026-08-14');
  });

  it('leaves the stored rows untouched', async () => {
    expect(await factCounts()).toEqual({ adoption: 3, consumption: 3, license: 3 });
  });
});

describe('republished report', () => {
  it('ingests when the refresh date advances', async () => {
    const republished = read('usage-detail.csv').replace(/2026-08-14,/g, '2026-08-15,');
    const result = await collectM365Usage(fixtureGraph(republished), NOW);
    expect(result.skipped).toBeNull();
    expect(result.rowsWritten).toBe(9);
    // A new report date is a new day of facts, not a replacement.
    expect(await factCounts()).toEqual({ adoption: 6, consumption: 6, license: 6 });
  });
});

describe('concealed tenant', () => {
  it('ingests hashed principals without losing usage figures', async () => {
    await reset();
    const result = await collectM365Usage(fixtureGraph(read('usage-detail-concealed.csv')), NOW);
    expect(result.rowsWritten).toBe(9);

    const rows = await query<{ Upn: string | null; IsPseudonymized: boolean }>(
      `SELECT Upn, IsPseudonymized FROM panel.DimPrincipal WHERE SurfaceKey = 2`,
    );
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.Upn === null)).toBe(true);
    expect(rows.every((r) => r.IsPseudonymized === true)).toBe(true);
  });

  it('records the same prompt totals as the unconcealed tenant', async () => {
    const rows = await query<{ Quantity: number }>(
      `SELECT Quantity FROM panel.FactConsumption WHERE Collector = @c ORDER BY Quantity DESC`,
      { c: COLLECTOR },
    );
    expect(rows.map((r) => Number(r.Quantity))).toEqual([65, 9, 0]);
  });
});

describe('failure handling', () => {
  it('records the failure and leaves the watermark intact', async () => {
    const before = await query<{ WatermarkValue: string }>(
      `SELECT WatermarkValue FROM panel.CollectorState WHERE Collector = @c`,
      { c: COLLECTOR },
    );

    const broken: TokenClient = {
      baseUrl: 'https://graph.test',
      request: async () => new Response('forbidden', { status: 403 }),
    };
    await expect(collectM365Usage(broken, NOW)).rejects.toThrow(/HTTP 403/);

    const after = await query<{ WatermarkValue: string; ConsecutiveFailures: number }>(
      `SELECT WatermarkValue, ConsecutiveFailures FROM panel.CollectorState WHERE Collector = @c`,
      { c: COLLECTOR },
    );
    expect(after[0]?.WatermarkValue).toBe(before[0]?.WatermarkValue);
    expect(after[0]?.ConsecutiveFailures).toBe(1);
  });
});
