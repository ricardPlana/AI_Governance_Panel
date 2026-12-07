/**
 * Ingest a manually downloaded CSV export.
 *
 *   npm run ingest -- studio-credits  ./ppac-credits-2026-07.csv
 *   npm run ingest -- github-premium  ./premium-requests-2026-07.csv
 *   npm run ingest -- cowork          ./cowork-usage-2026-08.csv
 *   npm run ingest -- copilot-credits ./neptuneconsumptionusers.csv [--month 2026-10]
 *
 * Three surfaces in the estate have no usable consumption API and are fed by a human downloading a
 * file: Copilot Studio credits (no API at all), GitHub premium requests (no per-user API on
 * Business plans), and Cowork (Graph publishes three Copilot report methods and none is Cowork). Both are identified by content hash, so re-running on an unchanged file is a
 * no-op rather than a duplicate load.
 *
 * The monthly Copilot Studio procedure is documented in docs/setup.md.
 */
import { readFile } from 'node:fs/promises';

import { closePool } from '@aigov/core';
import { github, m365, studio } from '@aigov/collectors';

function argValue(flag: string): string | undefined {
  const at = process.argv.indexOf(flag);
  return at === -1 ? undefined : process.argv[at + 1];
}

const SURFACES = {
  'studio-credits': studio.ingestStudioCreditsCsv,
  'github-premium': github.ingestPremiumCsv,
  cowork: m365.ingestCoworkCsv,
  // Cost Management "Users & groups" export. The month is read from the file's activity dates;
  // --month overrides it when they cannot say.
  'copilot-credits': (text: string, now: Date) =>
    m365.ingestCopilotCreditsCsv(text, now, argValue('--month')),
} as const;

type SurfaceName = keyof typeof SURFACES;

function usage(): never {
  console.error(
    `Usage: npm run ingest -- <${Object.keys(SURFACES).join('|')}> <path-to-csv>\n\n` +
      'See docs/setup.md for the monthly Copilot Studio export procedure.',
  );
  process.exit(2);
}

const [surface, path] = process.argv.slice(2);
if (!surface || !path || !(surface in SURFACES)) usage();

/**
 * Refuse to load a test fixture into a real database.
 *
 * These ingesters exist to be pointed at a file by hand, and the obvious file to reach for while
 * developing one is the fixture that proves it parses. Doing exactly that wrote synthetic people
 * into a tenant's collected data — the rows were removed, but nothing had objected, and nothing
 * would have objected the next time either.
 *
 * The origin guard cannot help here: it separates the seeder from the collectors, and a hand-run
 * ingest looks like a legitimate live load whatever the file contains. The path is the only signal
 * available, so the path is what is checked. `--force` exists for the case where a fixture is
 * genuinely the intended input, which is a scratch database.
 */
// Anchored at either a separator or the start of the string: a relative path like
// `tests/fixtures/...` has no leading separator, and requiring one let the guard pass silently.
if (/(^|[\\/])tests[\\/]fixtures[\\/]/.test(path) && !process.argv.includes('--force')) {
  console.error(
    `Refusing to ingest ${path}: it is a test fixture, and fixtures contain invented people.\n` +
      'Ingesting one into a collected dataset mixes fabricated rows with real ones, and afterwards\n' +
      'they cannot be told apart. Pass --force if the database is a scratch one.',
  );
  process.exit(2);
}

try {
  const text = await readFile(path, 'utf8');
  const ingest = SURFACES[surface as SurfaceName];
  const result = await ingest(text, new Date());

  if (result.skipped) {
    console.warn(`${result.collector}: skipped — ${result.skipped}`);
    console.warn('If this is a new period, check you downloaded the right month.');
  } else {
    console.warn(`${result.collector}: ingested ${result.rowsWritten} row(s) from ${path}`);
    if ('period' in result && result.period) console.warn(`  loaded as ${result.period}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closePool();
}
