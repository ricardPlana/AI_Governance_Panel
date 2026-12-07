import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  coworkAdoptionFacts,
  coworkTaskFacts,
  fileHash,
  parseCoworkCsv,
  principalsFromCowork,
} from './coworkCsv.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/m365');

/**
 * Synthetic, and labelled so in its filename.
 *
 * Cowork has no API, so this cannot be captured the way the Graph reports are — it is built from
 * the column names Microsoft documents. That is a weaker guarantee than a capture, and it is the
 * reason `parseCoworkCsv` throws naming the header it received rather than tolerating a missing
 * column: the first real export either works or says exactly what differs. An invented fixture
 * mistaken for a captured one has already cost this project weeks once.
 */
const CSV = readFileSync(join(FIXTURES, 'cowork-usage-synthetic.csv'), 'utf8');
const NOW = new Date('2026-08-20T00:00:00Z');

describe('parseCoworkCsv', () => {
  const rows = parseCoworkCsv(CSV);

  it('reads a row per user', () => {
    expect(rows).toHaveLength(3);
    expect(rows[0]?.totalTasks).toBe(42);
    expect(rows[0]?.scheduledTasks).toBe(12);
    expect(rows[0]?.userInitiatedTasks).toBe(30);
    expect(rows[0]?.activeDays).toBe(9);
  });

  // The header is the one thing a manual export can change without warning. A rename must be a
  // named error, not a column of zeros that reads as "nobody used Cowork".
  it('throws naming the header when a required column is missing', () => {
    expect(() => parseCoworkCsv('Something Else,Total tasks\nx,1\n')).toThrow(/User ID/);
    expect(() => parseCoworkCsv('Something Else,Total tasks\nx,1\n')).toThrow(/Header received/);
  });

  it('tolerates the documented casing variants', () => {
    const variant = CSV.replace('User ID', 'User Id').replace('Display name', 'Display Name');
    expect(parseCoworkCsv(variant)).toHaveLength(3);
  });

  it('rejects an empty file rather than reporting no usage', () => {
    expect(() => parseCoworkCsv('')).toThrow(/empty/);
  });

  // The tenant's conceal-user-details setting applies here as it does to the Graph reports.
  it('marks a pseudonymized export and withholds the identifiers', () => {
    const concealed = parseCoworkCsv(
      'User ID,Total tasks,Last activity date\n0314DA12891BEB1E088D1B263C3799E9,5,2026-08-17\n',
    );
    expect(concealed[0]?.isPseudonymized).toBe(true);
    expect(concealed[0]?.upn).toBeNull();
  });
});

describe('cowork facts', () => {
  const rows = parseCoworkCsv(CSV);
  const keys = new Map(rows.map((r, i) => [r.principalId, 10 + i]));

  it('emits principal-grain adoption rows, scoped to cowork', () => {
    const facts = coworkAdoptionFacts(rows, keys, NOW);
    for (const f of facts) {
      expect(f['Grain']).toBe('principal');
      expect(f['Scope']).toBe('cowork');
    }
  });

  // A row with no activity date has no date to key on, and no tasks either.
  it('skips a user with no activity date', () => {
    expect(coworkAdoptionFacts(rows, keys, NOW)).toHaveLength(2);
  });

  it('emits tasks as metered sessions at principal grain', () => {
    const facts = coworkTaskFacts(rows, keys, NOW);
    expect(facts).toHaveLength(2);
    for (const f of facts) expect(f['Unit']).toBe('session');
    expect(Number(facts[0]?.['Quantity'])).toBe(42);
  });

  // Tasks are not credits. The credits a task consumes are billed through Cost Management and are
  // not in this export, so any euro figure here would be invented.
  it('leaves cost null, because this export carries no money', () => {
    for (const f of coworkTaskFacts(rows, keys, NOW)) {
      expect(f['Cost']).toBeNull();
      expect(f['Currency']).toBeNull();
    }
  });

  // Re-importing the same period must converge, not stack a fresh snapshot per run.
  it('keys on the activity date, not the run date, so a re-import converges', () => {
    const later = coworkAdoptionFacts(rows, keys, new Date('2027-01-01T00:00:00Z'));
    expect(later.map((f) => f['RowKey'])).toEqual(
      coworkAdoptionFacts(rows, keys, NOW).map((f) => f['RowKey']),
    );
  });

  it('extracts the principals the export references', () => {
    expect(principalsFromCowork(rows)).toHaveLength(3);
  });

  it('hashes the file, so an unchanged re-import is a no-op', () => {
    expect(fileHash(CSV)).toBe(fileHash(CSV));
    expect(fileHash(CSV)).not.toBe(fileHash(`${CSV}extra\n`));
  });
});
