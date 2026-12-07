/**
 * M7 Definition of Done, against a seeded database.
 *
 *   npm run test:kpi        # seeds, then runs this file
 *
 * A separate tier from `test:int` on purpose. The collector integration tests each wipe the rows
 * they own, so running these alongside them would query an empty database and assert nothing.
 * This tier owns the seeded dataset; that one owns transient fixtures.
 */
import { readFileSync } from 'node:fs';

import { afterAll, describe, expect, it } from 'vitest';

import { closePool, query } from '../db/client.js';
import { getKpi } from './getKpi.js';
import { KPIS, KPI_NAMES } from './registry.js';

afterAll(closePool);

const budgets = JSON.parse(readFileSync('config/budgets.json', 'utf8')) as {
  monthly: { surface: string }[];
};

interface BudgetRow {
  SurfaceName: string;
  MtdEur: number | null;
  PctOfBudget: number | null;
  HasData: number;
  Rag: string;
}

describe('every KPI is queryable', () => {
  it('returns rows for all registered measures', async () => {
    const empty: string[] = [];
    for (const name of KPI_NAMES) {
      const rows = await getKpi(name);
      if (rows.length === 0) empty.push(name);
    }
    expect(empty, `KPIs returning no rows against seeded data: ${empty.join(', ')}`).toEqual([]);
  }, 120_000);

  it('exposes exactly the views the registry declares', async () => {
    const rows = await query<{ name: string }>(
      `SELECT name FROM sys.views WHERE SCHEMA_NAME(schema_id) = 'panel' AND name LIKE 'vw_Kpi_%'`,
    );
    const inDb = new Set<string>(rows.map((r) => r.name));
    const declared = new Set<string>(KPI_NAMES.map((n) => KPIS[n].view));
    expect([...declared].filter((v) => !inDb.has(v))).toEqual([]);
    expect([...inDb].filter((v) => !declared.has(v))).toEqual([]);
  });
});

describe('date narrowing', () => {
  it('narrows a KPI that has a date range', async () => {
    const all = await getKpi('totalCostDaily');
    const narrowed = await getKpi('totalCostDaily', { from: '2026-08-01', to: '2026-08-16' });
    expect(narrowed.length).toBeGreaterThan(0);
    expect(narrowed.length).toBeLessThan(all.length);
  });

  // Silently ignoring a date filter is worse than refusing it: the caller believes it applied.
  it('refuses a date range on a KPI that has none', async () => {
    await expect(getKpi('budgetStatus', { from: '2026-08-01' })).rejects.toThrow(/no date range/);
  });

  it('rejects a malformed date rather than passing it to SQL', async () => {
    await expect(getKpi('totalCostDaily', { from: "2026-08-01'; DROP TABLE x--" })).rejects.toThrow(
      /Invalid 'from' date/,
    );
  });

  it('caps the row count', async () => {
    expect((await getKpi('totalCostDaily', { limit: 3 })).length).toBe(3);
  });
});

describe('measures behave as their definitions claim', () => {
  it('reports cost for every surface, including licence-only ones', async () => {
    const rows = await getKpi<BudgetRow>('budgetStatus');
    // One row per configured budget, read from the config rather than hard-coded: a surface
    // deferred to a later phase should change this number without failing the test.
    expect(rows.map((r) => r.SurfaceName).sort()).toEqual(
      budgets.monthly.map((b: { surface: string }) => b.surface).sort(),
    );
    // M365 Copilot has no metered consumption at all — its spend is entirely per-seat licences,
    // and it read EUR 0 until vw_LicenseCostDaily existed.
    const m365 = rows.find((r) => r.SurfaceName === 'M365Copilot');
    expect(Number(m365?.MtdEur)).toBeGreaterThan(0);
  });

  // The failure this guards is the comfortable one: a surface nobody collected shows EUR 0 against
  // its budget, which renders as 0% and green — indistinguishable from a surface genuinely under
  // budget. It is the shape of wrong number that never prompts anyone to look.
  it('reports an uncollected surface as unknown, never as green', async () => {
    const seeded = await getKpi<BudgetRow>('budgetStatus');
    for (const row of seeded) {
      expect(row.HasData).toBe(1);
      expect(row.Rag).not.toBe('unknown');
    }

    // A surface that exists and is budgeted but has no facts at all. The seed populates all four
    // real surfaces, so proving this needs one that nothing has ever written to.
    await query(
      `INSERT INTO panel.DimSurface (SurfaceKey, SurfaceName) VALUES (99, 'NeverCollected');
       INSERT INTO panel.DimBudget (SurfaceKey, BudgetEur, WarnAtPct) VALUES (99, 2500, 80);`,
    );
    try {
      const row = (await getKpi<BudgetRow>('budgetStatus')).find(
        (r) => r.SurfaceName === 'NeverCollected',
      );
      expect(row?.Rag).toBe('unknown');
      expect(row?.HasData).toBe(0);
      // Null, not zero. Zero is a measurement; this is the absence of one.
      expect(row?.MtdEur).toBeNull();
      expect(row?.PctOfBudget).toBeNull();
    } finally {
      await query(
        `DELETE FROM panel.DimBudget WHERE SurfaceKey = 99;
         DELETE FROM panel.DimSurface WHERE SurfaceKey = 99;`,
      );
    }
  });

  it('keeps the active ratio at or below 100%', async () => {
    const rows = await getKpi<{ ActivePct: number | null }>('activeRatio28d');
    for (const row of rows) {
      if (row.ActivePct !== null) expect(Number(row.ActivePct)).toBeLessThanOrEqual(100);
    }
  });

  it('finds the zombie agent — credits burning with no sessions', async () => {
    const rows = await getKpi<{ AgentName: string; Credits30d: number; WastedEur30d: number }>(
      'zombieAgents',
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(Number(rows[0]?.Credits30d)).toBeGreaterThan(0);
    expect(Number(rows[0]?.WastedEur30d)).toBeGreaterThan(0);
  });

  // Dividing by no sessions is not "zero credits per session", and a zombie agent is exactly the
  // case where a zero would read as healthy.
  it('reports a null credits-per-session for an agent with no sessions', async () => {
    const rows = await getKpi<{ Sessions30d: number; CreditsPerSession: number | null }>(
      'studioAgentUsage30d',
    );
    const zombie = rows.find((r) => Number(r.Sessions30d) === 0);
    expect(zombie).toBeDefined();
    expect(zombie?.CreditsPerSession).toBeNull();
  });

  it('never counts a euro twice — attributed rows are a subset of priced rows', async () => {
    const rows = await query<{ Priced: number; Attributed: number }>(
      `SELECT
         (SELECT COUNT(*) FROM panel.vw_ConsumptionEur WHERE AmountEur IS NOT NULL) AS Priced,
         (SELECT COUNT(*) FROM panel.vw_CostAttributed) AS Attributed`,
    );
    expect(Number(rows[0]?.Attributed)).toBeLessThanOrEqual(Number(rows[0]?.Priced));
  });

  it('surfaces what the totals are not counting', async () => {
    const rows = await query<{ Unit: string }>(`SELECT Unit FROM panel.vw_UnpricedConsumption`);
    // Sessions and tokens are quantities, not money — they are expected to be unpriced.
    expect(rows.map((r) => r.Unit)).toContain('session');
  });
});
