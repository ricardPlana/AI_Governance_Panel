/**
 * The API's database identity can read the measures and nothing else.
 *
 * The API runs as Static Web Apps managed functions, which cannot hold a managed
 * identity, so it signs in to SQL with a password. These tests are what make that acceptable: the
 * login's role reads the `vw_Kpi_*` views and the dataset-origin marker, and is refused everything
 * else. A leaked password then exposes exactly what a Panel.Admin already sees — no base table, no
 * configuration, and no way to write.
 *
 * Reading through a view without rights on its tables relies on ownership chaining: the views and
 * the tables share the `panel` schema's owner, so SQL Server skips the check on the tables a view
 * references. A view that ever reached an object with a different owner would fail the first test.
 *
 * Excluded from the CI unit tier — run with `npm run db:up && npm run test:int`.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closePool, ensureDatabase, query } from './client.js';
import { migrate } from './migrate.js';
import { applyViews, listKpiViews } from './views.js';

const DB = join(dirname(fileURLToPath(import.meta.url)), '../../../../db');
const ROLE = 'panel_api_reader';
const USER = 'aigov_test_api_reader';

/** SQL Server's "permission denied on object" error. */
const PERMISSION_DENIED = 229;

/**
 * Run a statement as the test user and return the error number it raised, or 0.
 *
 * `EXECUTE AS` and `REVERT` must sit in the same batch, on the same connection — the pool hands
 * each request whichever connection is free, so impersonation must never outlive the batch.
 */
async function errorAsReader(statement: string): Promise<number> {
  const rows = await query<{ err: number }>(
    `EXECUTE AS USER = '${USER}';
     BEGIN TRY
       ${statement}
       REVERT;
       SELECT 0 AS err;
     END TRY
     BEGIN CATCH
       REVERT;
       SELECT ERROR_NUMBER() AS err;
     END CATCH`,
  );
  return rows[0]?.err ?? -1;
}

/** Object names come from the catalog, but are still checked before reaching a SQL string. */
function quoted(name: string): string {
  if (!/^\w+$/.test(name)) throw new Error(`Unexpected object name: ${name}`);
  return `panel.[${name}]`;
}

beforeAll(async () => {
  await ensureDatabase();
  await migrate(join(DB, 'migrations'));
  await applyViews(join(DB, 'views'));

  await query(
    `IF DATABASE_PRINCIPAL_ID('${USER}') IS NULL CREATE USER [${USER}] WITHOUT LOGIN;
     ALTER ROLE ${ROLE} ADD MEMBER [${USER}];`,
  );
}, 120_000);

afterAll(async () => {
  await query(`IF DATABASE_PRINCIPAL_ID('${USER}') IS NOT NULL DROP USER [${USER}];`);
  await closePool();
});

describe('the API reader role', () => {
  it('reads every KPI view', async () => {
    const views = await listKpiViews();
    expect(views.length).toBeGreaterThan(0);

    const refused: string[] = [];
    for (const view of views) {
      const err = await errorAsReader(`DECLARE @n int; SELECT @n = COUNT(*) FROM ${quoted(view)};`);
      if (err !== 0) refused.push(`${view} (error ${err})`);
    }
    expect(refused, `views the API could not read: ${refused.join(', ')}`).toEqual([]);
  });

  // The catalogue response says whether the data is synthetic. Without this grant the API would
  // log a warning and report the origin as unknown — quietly dropping the one marker that tells a
  // rehearsal apart from the real tenant.
  it('reads the dataset-origin marker', async () => {
    expect(
      await errorAsReader(`DECLARE @n int; SELECT @n = COUNT(*) FROM panel.DatasetOrigin;`),
    ).toBe(0);
  });

  it('is refused every base table except the origin marker', async () => {
    const tables = await query<{ name: string }>(
      `SELECT name FROM sys.tables WHERE SCHEMA_NAME(schema_id) = 'panel' ORDER BY name`,
    );
    expect(tables.length).toBeGreaterThan(0);

    const readable: string[] = [];
    for (const { name } of tables) {
      if (name === 'DatasetOrigin') continue;
      const err = await errorAsReader(`DECLARE @n int; SELECT @n = COUNT(*) FROM ${quoted(name)};`);
      if (err !== PERMISSION_DENIED) readable.push(`${name} (error ${err})`);
    }
    expect(readable, `tables the API could read directly: ${readable.join(', ')}`).toEqual([]);
  });

  it('cannot write, even to the table it can read', async () => {
    expect(
      await errorAsReader(`INSERT INTO panel.DatasetOrigin (Origin) VALUES ('synthetic');`),
    ).toBe(PERMISSION_DENIED);
    expect(await errorAsReader(`DELETE FROM panel.DatasetOrigin;`)).toBe(PERMISSION_DENIED);
  });

  it('cannot change a view', async () => {
    const [view] = await listKpiViews();
    // CREATE OR ALTER needs ALTER on the schema; the reader holds none. Error 262/3701/15151 vary
    // by statement, so only "it failed" is asserted.
    expect(
      await errorAsReader(`EXEC('CREATE OR ALTER VIEW ${quoted(view!)} AS SELECT 1 AS x');`),
    ).not.toBe(0);
  });
});
