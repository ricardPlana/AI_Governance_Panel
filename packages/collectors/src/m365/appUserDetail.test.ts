/**
 * `getM365AppUserDetail` — which Office apps a person actually opens.
 *
 * The report's shape differs from the Copilot usage report in a way that matters: its per-app
 * columns are **Yes/No over the whole period**, not last-activity dates. Everything below exists
 * to keep that distinction, and the three-way distinction between "opened it", "did not open it in
 * these 30 days" and "we have no measurement for this person at all", from collapsing.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  M365_APP_COLLECTOR,
  appActivityFacts,
  appReportRefreshDate,
  parseAppUserDetail,
} from './appUserDetail.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/m365');
const read = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const CSV = read('app-user-detail.csv');
const CONCEALED = read('app-user-detail-concealed.csv');
const LOADED = new Date('2026-08-20T00:00:00.000Z');

describe('parseAppUserDetail', () => {
  it('reads every row of the report', () => {
    expect(parseAppUserDetail(CSV)).toHaveLength(199);
  });

  it('reads the refresh date without parsing the whole file', () => {
    expect(appReportRefreshDate(CSV)).toBe('2026-08-15');
  });

  it('maps each app column to a boolean, not to a date', () => {
    const first = parseAppUserDetail(CSV)[0];
    expect(first?.apps).toEqual({
      outlook: true,
      word: true,
      excel: true,
      powerPoint: false,
      oneNote: false,
      teams: true,
    });
  });

  it('keeps activation and activity apart', () => {
    // Last Activation Date is when Office was activated on a device. Reading it as usage would
    // make someone who activated Word in March and has not opened it since look current.
    const first = parseAppUserDetail(CSV)[0];
    expect(first?.lastActivationDate).toBe('2026-03-27');
    expect(first?.lastActivityDate).toBe('2026-08-09');
  });

  it('records a person who opens nothing, rather than dropping them', () => {
    const rows = parseAppUserDetail(CSV);
    const silent = rows.filter((r) => Object.values(r.apps).every((used) => !used));
    // Whatever the count, these rows must survive parsing: they are the finding, not noise.
    for (const row of silent) {
      expect(row.principalId).not.toBe('');
      expect(row.reportRefreshDate).toBe('2026-08-15');
    }
  });

  it('tolerates a tenant that conceals user details', () => {
    const rows = parseAppUserDetail(CONCEALED);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.isPseudonymized).toBe(true);
      expect(row.upn).toBeNull();
      // The opaque hash is still the join key — losing it would lose the person.
      expect(row.principalId).not.toBe('');
    }
    // Stable per user, so two rows for different people stay different people.
    expect(new Set(rows.map((r) => r.principalId)).size).toBe(3);
  });

  it('does not treat the hash as a UPN', () => {
    const [first] = parseAppUserDetail(CONCEALED);
    expect(first?.principalId.includes('@')).toBe(false);
  });
});

describe('appActivityFacts', () => {
  const rows = parseAppUserDetail(CSV);
  const facts = appActivityFacts(rows, LOADED);

  it('writes one row per person per app', () => {
    expect(facts).toHaveLength(rows.length * 6);
  });

  it('writes a zero for an app the person did not open', () => {
    // Zero is a measurement here: we asked whether they opened PowerPoint in 30 days and the
    // answer was no. Omitting the row would make "did not open it" indistinguishable from "this
    // person is not in the report", and only one of those is a reclaim candidate.
    const first = rows[0];
    const powerPoint = facts.find(
      (f) => f['Upn'] === first?.principalId && f['Product'] === 'app:powerpoint',
    );
    expect(powerPoint?.['Quantity']).toBe(0);
  });

  it('marks every row as activity, never entitlement', () => {
    // Sharing FactTenantProduct with the entitlement collector is only safe while Kind is right;
    // see migration 0011 for what happened when the two could not be told apart.
    expect(facts.every((f) => f['Kind'] === 'activity')).toBe(true);
  });

  it('stamps the collector so its rows can be found and re-read', () => {
    expect(facts.every((f) => f['Collector'] === M365_APP_COLLECTOR)).toBe(true);
  });

  it('gives every row a distinct RowKey, so re-collection merges instead of duplicating', () => {
    expect(new Set(facts.map((f) => f['RowKey'] as string)).size).toBe(facts.length);
  });

  it('dates rows by the report refresh date, not by when the collector ran', () => {
    expect(facts.every((f) => f['DateKey'] === 20260815)).toBe(true);
  });

  it('carries no display name, because the report has no such column', () => {
    // Inventing one from the UPN would put personal data in a field the source never supplied.
    expect(facts.every((f) => f['DisplayName'] === null)).toBe(true);
  });
});
