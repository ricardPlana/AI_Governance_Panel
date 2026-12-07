/**
 * Load `.env` for the integration tier.
 *
 * Uses Node's own parser rather than shell sourcing, which mangles values containing spaces —
 * and a SQL Server connection string contains several (`User Id=sa`).
 */
import { fileURLToPath } from 'node:url';

try {
  process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
} catch {
  console.warn('No .env found — integration tests will use the ambient environment.');
}

/**
 * Refuse to run against collected data.
 *
 * These tiers delete the rows they own — `DELETE ... WHERE Collector LIKE 'github-%'` is exactly
 * the live GitHub history — and they reset watermarks, so a run against a live database destroys
 * collected data and then refills it from fixtures under the same collector names. That is not
 * hypothetical: it happened once, wiping a completed backfill.
 *
 * The seed already refuses to write synthetic rows into a live database. This is the same rule in
 * the more damaging direction: contaminated data can at least be recognised afterwards, whereas
 * deleted history is only recoverable by re-collecting, and the report host does not serve every
 * past day forever.
 */
const { datasetOrigins, closePool } = await import('@aigov/core');

try {
  const origins = await datasetOrigins();
  if (origins.some((o) => o.origin === 'live')) {
    throw new Error(
      'This database holds collected data, and the integration and KPI tiers delete the rows ' +
        'they own. Point AIGOV_SQL_CONNECTION at a scratch database, or run `npm run db:fresh` ' +
        'if you genuinely mean to discard what has been collected.',
    );
  }
} finally {
  await closePool();
}
