/**
 * `panel.FactTenantProduct` holds two kinds of row, and the views over it must not confuse them.
 *
 * This pins the defect migration 0011 fixes. Entitlement is dated by the Office 365 report's
 * refresh date and Teams collaboration volume by its own, so the two drift apart routinely. Both
 * KPI views resolved "the current snapshot" as MAX(DateKey) across the whole table, and the day
 * the Teams report ran ahead they sliced to a date carrying no entitlement at all: the product
 * inventory lost every product including four Copilot SKUs, and coverage reported that nobody
 * in the tenant held a Copilot licence.
 *
 * The scenario below is that exact shape — activity dated *after* entitlement — because a test
 * with both kinds on the same date passes against the broken view too.
 */
import { closePool, query, writeFacts, FACT_TENANT_PRODUCT, rowKey } from '@aigov/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ENTITLEMENT_DAY = 20260816;
const ACTIVITY_DAY = 20260818; // Deliberately later. This is what broke MAX(DateKey).
const LOADED = new Date('2026-08-20T00:00:00.000Z');

/** Recent enough to count as active in the views' 28-day window, whenever this test runs. */
const ACTIVE_DATE = (): string => {
  const d = new Date(Date.now() - 3 * 86_400_000);
  return d.toISOString().slice(0, 10);
};

/**
 * The views aggregate the whole table rather than one collector's slice, so the assertions are
 * only exact against an empty table. Safe because the integration tier refuses to start against a
 * database whose DatasetOrigin is `live` — see tests/setup.int.ts.
 */
async function reset(): Promise<void> {
  await query(`DELETE FROM panel.FactTenantProduct`);
}

beforeAll(async () => {
  await reset();

  const activeDate = ACTIVE_DATE();

  await writeFacts(FACT_TENANT_PRODUCT, [
    {
      RowKey: rowKey(
        'FactTenantProduct',
        ENTITLEMENT_DAY,
        'holder@test.local',
        'MICROSOFT 365 COPILOT',
      ),
      DateKey: ENTITLEMENT_DAY,
      Upn: 'holder@test.local',
      DisplayName: 'Copilot Holder',
      Product: 'MICROSOFT 365 COPILOT',
      IsDeleted: false,
      LastActivityDate: activeDate,
      Kind: 'entitlement',
      Quantity: null,
      Collector: 'm365-tenant-products',
      LoadedUtc: LOADED,
    },
    {
      RowKey: rowKey(
        'FactTenantProduct',
        ENTITLEMENT_DAY,
        'nocopilot@test.local',
        'MICROSOFT 365 E3 EEA (NO TEAMS)',
      ),
      DateKey: ENTITLEMENT_DAY,
      Upn: 'nocopilot@test.local',
      DisplayName: 'No Copilot',
      Product: 'MICROSOFT 365 E3 EEA (NO TEAMS)',
      IsDeleted: false,
      LastActivityDate: activeDate,
      Kind: 'entitlement',
      Quantity: null,
      Collector: 'm365-tenant-products',
      LoadedUtc: LOADED,
    },
    // Teams volume for both people, published two days later than the entitlement snapshot.
    ...['holder@test.local', 'nocopilot@test.local'].map((upn) => ({
      RowKey: rowKey('FactTenantProduct', ACTIVITY_DAY, upn, 'teams:meetings'),
      DateKey: ACTIVITY_DAY,
      Upn: upn,
      DisplayName: null,
      Product: 'teams:meetings',
      IsDeleted: false,
      LastActivityDate: activeDate,
      Kind: 'activity',
      Quantity: 20,
      Collector: 'm365-teams-activity',
      LoadedUtc: LOADED,
    })),
  ]);
}, 120_000);

afterAll(async () => {
  await reset();
  await closePool();
});

describe('vw_Kpi_TenantProducts', () => {
  it('reports entitlement, not whatever the newest row in the table happens to be', async () => {
    const rows = await query<{ Product: string; Holders: number; IsCopilot: number }>(
      `SELECT Product, Holders, IsCopilot FROM panel.vw_Kpi_TenantProducts ORDER BY Product`,
    );

    expect(rows.map((r) => r.Product)).toEqual([
      'MICROSOFT 365 COPILOT',
      'MICROSOFT 365 E3 EEA (NO TEAMS)',
    ]);
    expect(rows.find((r) => r.IsCopilot === 1)?.Holders).toBe(1);
  });

  it('never surfaces an activity measure as a product', async () => {
    const rows = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM panel.vw_Kpi_TenantProducts WHERE Product LIKE 'teams:%'`,
    );
    expect(rows[0]?.n).toBe(0);
  });
});

describe('vw_Kpi_CopilotCoverage', () => {
  it('still sees a Copilot licence when the activity snapshot is newer', async () => {
    const rows = await query<{
      Upn: string;
      DisplayName: string | null;
      HoldsAnyCopilot: number;
      ActiveWithoutCopilot: number;
    }>(
      `SELECT Upn, DisplayName, HoldsAnyCopilot, ActiveWithoutCopilot
       FROM panel.vw_Kpi_CopilotCoverage ORDER BY Upn`,
    );

    expect(rows).toHaveLength(2);

    const holder = rows.find((r) => r.Upn === 'holder@test.local');
    expect(holder?.HoldsAnyCopilot).toBe(1);
    expect(holder?.ActiveWithoutCopilot).toBe(0);
    // The display name only exists on entitlement rows; reading the activity slice loses it, which
    // is what made every name in the coverage list NULL.
    expect(holder?.DisplayName).toBe('Copilot Holder');

    const without = rows.find((r) => r.Upn === 'nocopilot@test.local');
    expect(without?.HoldsAnyCopilot).toBe(0);
    expect(without?.ActiveWithoutCopilot).toBe(1);
  });
});
