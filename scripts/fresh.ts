/**
 * Empty the database, keeping the schema, views and configuration.
 *
 *   npm run db:fresh
 *
 * The step between rehearsing on synthetic data and collecting real data. Both writers refuse to
 * run on a database holding the other's rows, and this is how you clear that — without dropping
 * the container, re-running migrations, or re-syncing config.
 *
 * Rates, budgets and capacity survive: they are configuration restored by `npm run config:sync`,
 * not something collected.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { applyViews, closePool, ensureDatabase, migrate, purgeData } from '@aigov/core';

const here = dirname(fileURLToPath(import.meta.url));

try {
  await ensureDatabase();
  await migrate(join(here, '..', 'db', 'migrations'));
  await applyViews(join(here, '..', 'db', 'views'));

  const counts = await purgeData();
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);

  for (const [table, n] of Object.entries(counts)) {
    if (n > 0) console.warn(`  cleared ${String(n).padStart(7)}  ${table}`);
  }
  console.warn(
    total === 0
      ? '\nDatabase was already empty. Ready for `npm run collect` or `npm run seed`.'
      : `\nCleared ${total} rows. Configuration kept — ready for either writer.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closePool();
}
