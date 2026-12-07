/**
 * M1 Definition of Done, proven against a real SQL Server.
 *
 * Excluded from the CI unit tier — run with `npm run db:up && npm run db:migrate && npm run test:int`.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { rowKey } from '../model/rowKey.js';
import { closePool, ensureDatabase, query } from './client.js';
import { migrate } from './migrate.js';
import { FACT_CONSUMPTION, writeFacts, type FactValue } from './writeFacts.js';
import { readCollectorState, recordFailure, recordSuccess } from './collectorState.js';
import { COLLECTORS } from '../collector/registry.js';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '../../../../db/migrations');
const COLLECTOR = 'test-roundtrip';
const DATE_KEY = 20260814;

let principalKey: number;

function makeRows(count: number, quantity: number): Readonly<Record<string, FactValue>>[] {
  return Array.from({ length: count }, (_, i) => ({
    RowKey: rowKey('FactConsumption', 'GitHubCopilot', DATE_KEY, 'principal', `u-${i}`),
    DateKey: DATE_KEY,
    SurfaceKey: 1,
    PrincipalKey: principalKey,
    AgentKey: null,
    Grain: 'principal',
    Unit: 'premium_request',
    Quantity: quantity,
    Cost: 1.23,
    Currency: 'USD',
    CostEur: 1.13,
    CostSource: 'computed',
    Collector: COLLECTOR,
    LoadedUtc: new Date(),
  }));
}

async function factCount(): Promise<number> {
  const rows = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM panel.FactConsumption WHERE Collector = @c`,
    { c: COLLECTOR },
  );
  return rows[0]?.n ?? 0;
}

beforeAll(async () => {
  await ensureDatabase();
  await migrate(MIGRATIONS);

  await query(
    `MERGE panel.DimPrincipal WITH (HOLDLOCK) AS t
     USING (SELECT 1 AS SurfaceKey, 'test-principal' AS PrincipalId) AS s
       ON t.SurfaceKey = s.SurfaceKey AND t.PrincipalId = s.PrincipalId
     WHEN NOT MATCHED THEN
       INSERT (SurfaceKey, PrincipalId, FirstSeenUtc, LastSeenUtc)
       VALUES (1, 'test-principal', SYSUTCDATETIME(), SYSUTCDATETIME());`,
  );
  const rows = await query<{ PrincipalKey: number }>(
    `SELECT PrincipalKey FROM panel.DimPrincipal WHERE SurfaceKey = 1 AND PrincipalId = 'test-principal'`,
  );
  principalKey = rows[0]!.PrincipalKey;
}, 120_000);

afterAll(async () => {
  await query(`DELETE FROM panel.FactConsumption WHERE Collector = @c`, { c: COLLECTOR });
  await query(`DELETE FROM panel.CollectorState WHERE Collector = @c`, { c: COLLECTOR });
  // Clean up the dimension row too. Leaving it behind polluted the GitHub collector suite, which
  // counts principals on the same surface.
  await query(
    `DELETE FROM panel.DimPrincipal WHERE SurfaceKey = 1 AND PrincipalId = 'test-principal'`,
  );
  await closePool();
});

describe('migrations', () => {
  it('are idempotent — a second run applies nothing', async () => {
    const second = await migrate(MIGRATIONS);
    expect(second.applied).toHaveLength(0);
    expect(second.skipped.length).toBeGreaterThan(0);
  });

  it('seeds the four surfaces and a populated date dimension', async () => {
    const surfaces = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM panel.DimSurface`);
    expect(surfaces[0]?.n).toBe(4);
    const dates = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM panel.DimDate`);
    expect(dates[0]?.n).toBeGreaterThan(2500);
  });
});

describe('writeFacts — idempotency', () => {
  it('writes 100 rows', async () => {
    await query(`DELETE FROM panel.FactConsumption WHERE Collector = @c`, { c: COLLECTOR });
    expect(await writeFacts(FACT_CONSUMPTION, makeRows(100, 5))).toBe(100);
    expect(await factCount()).toBe(100);
  });

  // The whole point of RowKey: re-collecting a restatement window must converge, not accumulate.
  it('still holds 100 rows after re-writing the identical batch', async () => {
    await writeFacts(FACT_CONSUMPTION, makeRows(100, 5));
    expect(await factCount()).toBe(100);
  });

  it('updates in place when the source restates a value', async () => {
    await writeFacts(FACT_CONSUMPTION, makeRows(100, 9));
    expect(await factCount()).toBe(100);
    const rows = await query<{ Quantity: number }>(
      `SELECT TOP 1 Quantity FROM panel.FactConsumption WHERE Collector = @c`,
      { c: COLLECTOR },
    );
    expect(Number(rows[0]?.Quantity)).toBe(9);
  });
});

describe('grain constraint (amendment A1)', () => {
  // These assert the SPECIFIC constraint name rather than merely "throws". A bare .rejects.toThrow()
  // passes for any failure at all — including a driver error that never reached the constraint —
  // which makes it look like the invariant is enforced when nothing has been proven.
  it('rejects a principal-grain row with no principal', async () => {
    const bad = makeRows(1, 1).map((r) => ({ ...r, PrincipalKey: null }));
    await expect(writeFacts(FACT_CONSUMPTION, bad)).rejects.toThrow(
      /CK_FactConsumption_Grain_Keys/,
    );
  });

  it('rejects a tenant-grain row that carries a principal', async () => {
    const bad = makeRows(1, 1).map((r) => ({ ...r, Grain: 'tenant' }));
    await expect(writeFacts(FACT_CONSUMPTION, bad)).rejects.toThrow(
      /CK_FactConsumption_Grain_Keys/,
    );
  });

  it('rejects an unknown grain value', async () => {
    const bad = makeRows(1, 1).map((r) => ({ ...r, Grain: 'team' }));
    await expect(writeFacts(FACT_CONSUMPTION, bad)).rejects.toThrow(
      /CK_FactConsumption_Grain_Values/,
    );
  });

  it('rejects a cost with no currency (amendment A2)', async () => {
    const bad = makeRows(1, 1).map((r) => ({ ...r, Currency: null }));
    await expect(writeFacts(FACT_CONSUMPTION, bad)).rejects.toThrow(/CK_FactConsumption_Currency/);
  });

  it('leaves nothing behind when a batch violates a constraint', async () => {
    const before = await factCount();
    const bad = [...makeRows(3, 1), ...makeRows(1, 1).map((r) => ({ ...r, Grain: 'tenant' }))];
    await expect(writeFacts(FACT_CONSUMPTION, bad)).rejects.toThrow();
    expect(await factCount()).toBe(before);
  });
});

describe('collector state', () => {
  const descriptor = { ...COLLECTORS['foundry-metrics'], name: COLLECTOR };

  it('records a watermark on success', async () => {
    await recordSuccess(descriptor, null, '2026-08-14T10:00:00.000Z', 100);
    const state = await readCollectorState(COLLECTOR);
    expect(state?.watermarkValue).toBe('2026-08-14T10:00:00.000Z');
    expect(state?.consecutiveFailures).toBe(0);
  });

  it('never moves the watermark backwards', async () => {
    const state = await readCollectorState(COLLECTOR);
    await recordSuccess(descriptor, state, '2026-08-01T00:00:00.000Z', 0);
    expect((await readCollectorState(COLLECTOR))?.watermarkValue).toBe('2026-08-14T10:00:00.000Z');
  });

  // A failed run must retry the same window rather than skip it.
  it('leaves the watermark untouched on failure and counts the failure', async () => {
    await recordFailure(descriptor, new Error('rate limited'));
    const state = await readCollectorState(COLLECTOR);
    expect(state?.watermarkValue).toBe('2026-08-14T10:00:00.000Z');
    expect(state?.consecutiveFailures).toBe(1);
    expect(state?.lastError).toContain('rate limited');
  });
});
