import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { getPool, query } from './client.js';

export interface MigrationResult {
  readonly applied: readonly string[];
  readonly skipped: readonly string[];
}

/**
 * Split a script on `GO` batch separators.
 *
 * SQL Server requires certain statements — `CREATE SCHEMA` among them — to be the first statement
 * in their batch, and `GO` is a client-side convention rather than T-SQL, so the driver never
 * splits for us.
 */
export function splitBatches(script: string): string[] {
  return script
    .split(/^\s*GO\s*$/gim)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);
}

/** Parse the leading number from a filename like `0001_initial.sql`. */
export function migrationVersion(filename: string): number {
  const match = /^(\d+)_/.exec(basename(filename));
  if (!match?.[1]) throw new Error(`Migration filename must start with a number: ${filename}`);
  return Number.parseInt(match[1], 10);
}

async function appliedVersions(): Promise<Set<number>> {
  const exists = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM sys.objects WHERE object_id = OBJECT_ID('panel.SchemaVersion')`,
  );
  if (!exists[0]?.n) return new Set();
  const rows = await query<{ Version: number }>(`SELECT Version FROM panel.SchemaVersion`);
  return new Set(rows.map((r) => r.Version));
}

/**
 * Apply every migration in `dir` that has not been recorded yet, in version order.
 *
 * Batches are applied sequentially rather than inside one transaction, because a transaction
 * cannot span `GO` separators. Migrations are therefore written to be idempotent, so a run that
 * fails halfway can simply be re-run.
 */
export async function migrate(dir: string): Promise<MigrationResult> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const done = await appliedVersions();
  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    const version = migrationVersion(file);
    if (done.has(version)) {
      skipped.push(file);
      continue;
    }

    const script = await readFile(join(dir, file), 'utf8');
    const pool = await getPool();
    for (const batch of splitBatches(script)) {
      await pool.request().batch(batch);
    }

    await query(
      `INSERT INTO panel.SchemaVersion (Version, Description) VALUES (@version, @description)`,
      { version, description: file },
    );
    applied.push(file);
  }

  return { applied, skipped };
}
