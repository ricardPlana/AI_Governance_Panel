import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  creditFactsFromUsers,
  creditPeriod,
  parseCreditUsersCsv,
  principalsFromCredits,
} from './creditsCsv.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/m365');

/**
 * Exported from Microsoft 365 admin centre → Copilot → Cost management → Consumption → Users &
 * groups, period "October 2026", and redacted in the same step. Five heaviest users plus one
 * listed with zero credits.
 */
const CSV = readFileSync(join(FIXTURES, 'copilot-credits-users.csv'), 'utf8');
const NOW = new Date('2026-11-29T17:00:00Z');

describe('parseCreditUsersCsv', () => {
  const rows = parseCreditUsersCsv(CSV);

  it('reads one row per user with credits, sessions and limit', () => {
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({ credits: 51869, sessions: 52, creditLimit: 180000 });
    expect(rows[0]?.lastActivityDate).toBe('2026-10-30');
  });

  // Listed with zero is a fact — the policy reaches them and they did not spend. Dropping the row
  // would make them indistinguishable from someone the export does not cover.
  it('keeps a user listed with zero credits', () => {
    expect(rows.some((r) => r.credits === 0)).toBe(true);
  });

  it('keys the person on the lower-cased UPN, as every M365 source does', () => {
    expect(rows.every((r) => r.principalId === r.principalId.toLowerCase())).toBe(true);
    expect(principalsFromCredits(rows).every((p) => p.upn === p.principalId)).toBe(true);
  });

  // The export's column names are the one thing that can change without warning; a rename must
  // fail with the header in the message, not load a month of zeros.
  it('names the header it received when a required column is missing', () => {
    expect(() => parseCreditUsersCsv('Display Name,Something else\na,b')).toThrow(
      /Monthly credits used|User Principal Name/,
    );
  });
});

describe('creditPeriod', () => {
  const rows = parseCreditUsersCsv(CSV);

  // The export carries no period column. Its last-activity dates are what say which month it is.
  it('infers a closed month from the activity dates', () => {
    expect(creditPeriod(rows, NOW)).toEqual({
      month: '2026-10',
      kind: 'month',
      asOf: '2026-10-31',
    });
  });

  // Month to date is replaced by the closed month later, so it must be recognisable as partial.
  it('marks the current month as month to date, as of its newest activity', () => {
    const current = rows.map((r) => ({ ...r, lastActivityDate: '2026-11-27' }));
    expect(creditPeriod(current, NOW)).toEqual({
      month: '2026-11',
      kind: 'mtd',
      asOf: '2026-11-27',
    });
  });

  it('accepts an explicit month over the inferred one', () => {
    expect(creditPeriod(rows, NOW, '2026-10').month).toBe('2026-10');
  });

  // Activity across two months means the export was not one calendar month (year to date, say).
  // Loading it as either month would double-count against the files for the other.
  it('refuses an export whose activity spans months, unless told the month', () => {
    const mixed = rows.map((r, i) => ({
      ...r,
      lastActivityDate: i === 0 ? '2026-09-30' : '2026-10-30',
    }));
    expect(() => creditPeriod(mixed, NOW)).toThrow(/more than one month/);
  });
});

describe('creditFactsFromUsers', () => {
  const rows = parseCreditUsersCsv(CSV);
  const keys = new Map(principalsFromCredits(rows).map((p, i) => [p.principalId, i + 1]));
  const period = creditPeriod(rows, NOW);

  it('writes one principal-grain row per person for the month', () => {
    const facts = creditFactsFromUsers(rows, keys, period, NOW);
    expect(facts).toHaveLength(6);
    expect(facts.every((f) => f['DateKey'] === 20261001 && f['Grain'] === 'principal')).toBe(true);
    expect(facts.every((f) => f['Service'] === 'all' && f['PeriodKind'] === 'month')).toBe(true);
  });

  // The month-to-date file and the closed month that replaces it must land on the same key, or
  // November would be counted twice once both are loaded.
  it('gives month to date and the closed month the same row key', () => {
    const mtd = creditFactsFromUsers(
      rows,
      keys,
      { ...period, kind: 'mtd', asOf: '2026-10-20' },
      NOW,
    );
    const closed = creditFactsFromUsers(rows, keys, period, NOW);
    expect(mtd.map((f) => f['RowKey'])).toEqual(closed.map((f) => f['RowKey']));
  });
});
