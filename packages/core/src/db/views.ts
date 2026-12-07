import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { getPool } from './client.js';
import { splitBatches } from './migrate.js';

/**
 * Apply every view definition.
 *
 * Views are re-created on every deploy rather than version-tracked like migrations. A view is code
 * over a stable schema — versioning it would mean a migration per wording change, and would make
 * the current definition something you reconstruct from history rather than read.
 *
 * Files are applied in filename order so a view may depend on one defined earlier (everything
 * depends on `000_base.sql`). `CREATE OR ALTER` makes each application idempotent.
 */
export async function applyViews(dir: string): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const pool = await getPool();

  for (const file of files) {
    const script = await readFile(join(dir, file), 'utf8');
    for (const batch of splitBatches(script)) {
      try {
        await pool.request().batch(batch);
      } catch (error) {
        const name = /CREATE OR ALTER VIEW\s+(\S+)/i.exec(batch)?.[1] ?? file;
        throw new Error(
          `Failed to create ${name} (in ${file}): ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  return files;
}

/** Names of the KPI views currently present in the database. */
export async function listKpiViews(): Promise<string[]> {
  const pool = await getPool();
  const result = await pool.request().query<{ name: string }>(
    `SELECT name FROM sys.views WHERE SCHEMA_NAME(schema_id) = 'panel' AND name LIKE 'vw_Kpi_%'
     ORDER BY name`,
  );
  return (result.recordset ?? []).map((r) => r.name);
}
