/**
 * M5 Definition of Done, proven against a real SQL Server.
 *
 * The live half of the DoD — "€ matches the Azure portal ±1% on a sample month" — needs a
 * subscription and is not covered here. What is covered is that billed and computed rows coexist
 * without double-counting, that re-collection converges, and that the FX path is exercised
 * end to end.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { closePool, query, type TokenClient } from '@aigov/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { collectFoundryCost, collectFoundryMetrics } from './collect.js';

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/foundry',
);
const read = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const NOW = new Date('2026-08-16T09:00:00.000Z');
const RESOURCE =
  '/subscriptions/test-sub/resourceGroups/rg-ai/providers/Microsoft.CognitiveServices/accounts/ai';
const COLLECTORS_UNDER_TEST = ['foundry-metrics', 'foundry-cost'];

function fixtureAzure(metricsBody: string, costBody: string): TokenClient {
  return {
    baseUrl: 'https://management.azure.com',
    request: async (path) =>
      path.includes('CostManagement')
        ? new Response(costBody, { status: 200 })
        : new Response(metricsBody, { status: 200 }),
  };
}

async function consumption(): Promise<{ Unit: string; n: number; eur: number | null }[]> {
  return query<{ Unit: string; n: number; eur: number | null }>(
    `SELECT Unit, COUNT(*) AS n, SUM(CostEur) AS eur FROM panel.FactConsumption
     WHERE Collector LIKE 'foundry-%' GROUP BY Unit ORDER BY Unit`,
  );
}

async function reset(): Promise<void> {
  await query(`DELETE FROM panel.FactConsumption WHERE Collector LIKE 'foundry-%'`);
  for (const c of COLLECTORS_UNDER_TEST) {
    await query(`DELETE FROM panel.CollectorState WHERE Collector = @c`, { c });
  }
  await query(`DELETE FROM panel.DimAgent WHERE SurfaceKey = 4`);
  await query(`DELETE FROM panel.DimFxRate WHERE Currency = 'USD'`);
}

beforeAll(async () => {
  await reset();
  await query(
    `INSERT INTO panel.DimFxRate (Currency, ValidFrom, EurPer1) VALUES ('USD', '2026-06-01', 0.92)`,
  );
}, 120_000);

afterAll(async () => {
  await reset();
  await closePool();
});

describe('token metrics', () => {
  it('loads token readings and registers deployments as agents', async () => {
    const azure = fixtureAzure(read('monitor-metrics.json'), read('cost-query.json'));
    const result = await collectFoundryMetrics(azure, [RESOURCE], 'prod', NOW);
    expect(result.rowsWritten).toBeGreaterThan(0);

    const agents = await query<{ AgentId: string; Source: string }>(
      `SELECT AgentId, Source FROM panel.DimAgent WHERE SurfaceKey = 4 ORDER BY AgentId`,
    );
    expect(agents.map((a) => a.AgentId)).toEqual(['embeddings-prod', 'gpt-4o-prod']);
    expect(agents.every((a) => a.Source === 'Azure')).toBe(true);
  });

  it('stores tokens with no cost attached', async () => {
    const rows = await consumption();
    const tokens = rows.filter((r) => r.Unit.startsWith('token_'));
    expect(tokens.length).toBe(2);
    expect(tokens.every((r) => r.eur === null)).toBe(true);
  });
});

describe('billed cost', () => {
  it('loads billed rows alongside the token rows', async () => {
    const azure = fixtureAzure(read('monitor-metrics.json'), read('cost-query.json'));
    const result = await collectFoundryCost(azure, 'test-sub', NOW);

    // rowsWritten counts rows *sent*, not rows that ended up distinct. A first run backfills 90
    // days in 30-day chunks, and this fixture answers every window with the same three rows — so
    // nine are sent and three survive. That convergence is the RowKey MERGE doing its job; the
    // stored state is what matters.
    expect(result.rowsWritten).toBe(9);

    const billed = (await consumption()).find((r) => r.Unit === 'billed_cost');
    expect(billed?.n).toBe(3);
    expect(Number(billed?.eur)).toBeCloseTo(352.91, 2);
  });

  // Tokens and money are separate observations at the same grain. Only billed_cost carries
  // CostEur, so a naive SUM(CostEur) over the whole surface cannot double-count.
  it('keeps money on billed rows only, so total spend is unambiguous', async () => {
    const rows = await consumption();
    const withMoney = rows.filter((r) => r.eur !== null);
    expect(withMoney.map((r) => r.Unit)).toEqual(['billed_cost']);
  });
});

describe('re-collection', () => {
  it('converges — no new rows and no changed totals', async () => {
    const before = await consumption();
    const azure = fixtureAzure(read('monitor-metrics.json'), read('cost-query.json'));
    await collectFoundryMetrics(azure, [RESOURCE], 'prod', NOW);
    await collectFoundryCost(azure, 'test-sub', NOW);
    expect(await consumption()).toEqual(before);
  });

  it('updates in place when Azure restates a day', async () => {
    const restated = read('cost-query.json').replace('184.52', '190.00');
    const azure = fixtureAzure(read('monitor-metrics.json'), restated);
    // Clear the watermark so the restated window is re-read rather than skipped.
    await query(`DELETE FROM panel.CollectorState WHERE Collector = 'foundry-cost'`);
    await collectFoundryCost(azure, 'test-sub', NOW);

    const billed = (await consumption()).find((r) => r.Unit === 'billed_cost');
    expect(billed?.n).toBe(3);
    expect(Number(billed?.eur)).toBeCloseTo(358.39, 2);
  });
});

describe('currency conversion (amendment A2)', () => {
  it('converts a USD invoice through DimFxRate', async () => {
    await query(`DELETE FROM panel.FactConsumption WHERE Collector = 'foundry-cost'`);
    await query(`DELETE FROM panel.CollectorState WHERE Collector = 'foundry-cost'`);

    const azure = fixtureAzure(read('monitor-metrics.json'), read('cost-query-usd.json'));
    await collectFoundryCost(azure, 'test-sub', NOW);

    const rows = await query<{ Cost: number; Currency: string; CostEur: number }>(
      `SELECT Cost, Currency, CostEur FROM panel.FactConsumption WHERE Collector = 'foundry-cost'`,
    );
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]?.Cost)).toBe(200);
    expect(rows[0]?.Currency.trim()).toBe('USD');
    expect(Number(rows[0]?.CostEur)).toBeCloseTo(184, 2);
  });

  // The constraint added in migration 0003 makes an unconvertible billed row unstorable.
  // Cost is left NULL here deliberately: with a Cost present, CK_FactConsumption_Currency from
  // migration 0001 already rejects the row, so this is the only shape that isolates the new rule
  // — a row claiming to be billed while carrying no amount and no currency at all.
  it('rejects a billed row with no currency at the database level', async () => {
    await expect(
      query(
        `INSERT INTO panel.FactConsumption
           (RowKey, DateKey, SurfaceKey, PrincipalKey, AgentKey, Grain, Unit, Quantity,
            Cost, Currency, CostEur, CostSource, Collector, LoadedUtc)
         VALUES (REPLICATE('a', 64), 20260813, 4, NULL, NULL, 'tenant', 'billed_cost', 1,
                 NULL, NULL, NULL, 'billed', 'foundry-test', SYSUTCDATETIME())`,
      ),
    ).rejects.toThrow(/CK_FactConsumption_Billed_Currency/);
  });
});
