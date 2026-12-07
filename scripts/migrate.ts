/**
 * Apply pending database migrations.
 *
 *   npm run db:migrate
 *
 * Targets whatever AIGOV_SQL_CONNECTION points at — the local container by default. This never
 * creates cloud infrastructure; the Azure SQL database is provisioned by the Bicep under infra/,
 * run by a human.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { applyViews, closePool, ensureDatabase, migrate } from '@aigov/core';

const here = dirname(fileURLToPath(import.meta.url));

try {
  const db = await ensureDatabase();
  console.warn(`Target database: ${db}`);

  const { applied, skipped } = await migrate(join(here, '..', 'db', 'migrations'));

  if (skipped.length > 0) console.warn(`Already applied: ${skipped.join(', ')}`);
  if (applied.length === 0) {
    console.warn('Schema is up to date.');
  } else {
    console.warn(`Applied: ${applied.join(', ')}`);
  }

  // Views are re-applied every time: they are code over the schema, not schema evolution.
  const views = await applyViews(join(here, '..', 'db', 'views'));
  console.warn(`Views applied: ${views.length} file(s)`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closePool();
}
