/**
 * Run the collectors against real tenants.
 *
 *   npm run collect                      # every surface
 *   npm run collect -- --surface github  # one surface
 *   npm run collect -- --check           # validate credentials, collect nothing
 *
 * The run itself is `runCollection` in `@aigov/collectors`, the same function the nightly timer in
 * Azure calls (`apps/collector-host`), so a laptop run and a scheduled one cannot drift apart.
 * Its behaviour — failures isolated per collector, watermarks left intact on failure, `--check`
 * probing the real endpoints — is documented there.
 *
 * Manual CSV exports (Copilot Studio credits, GitHub premium requests) are not part of a scheduled
 * run — they arrive by hand. Use `npm run ingest`.
 */
import { createLogger, errorMessage } from '@aigov/core';
import { ALL_SURFACES, runCollection, type SurfaceName } from '@aigov/collectors';

function argValue(flag: string): string | null {
  const at = process.argv.indexOf(flag);
  return at === -1 ? null : (process.argv[at + 1] ?? null);
}

const requested = argValue('--surface');
const surfaces: SurfaceName[] = requested
  ? requested.split(',').filter((s): s is SurfaceName => (ALL_SURFACES as string[]).includes(s))
  : [...ALL_SURFACES];

if (surfaces.length === 0) {
  console.error(`Unknown surface. Expected one of: ${ALL_SURFACES.join(', ')}`);
  process.exit(2);
}

try {
  const result = await runCollection({
    surfaces,
    checkOnly: process.argv.includes('--check'),
    force: process.argv.includes('--force'),
  });
  // Non-zero so a scheduler notices, even when other surfaces succeeded.
  if (result.problem) process.exitCode = 1;
} catch (error) {
  createLogger({ script: 'collect' }).error('collection aborted', { error: errorMessage(error) });
  process.exitCode = 1;
}
