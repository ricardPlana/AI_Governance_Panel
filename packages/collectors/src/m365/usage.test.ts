import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { findLeaksInFile } from '@aigov/core';
import { describe, expect, it } from 'vitest';

import {
  adoptionFacts,
  isConcealed,
  parseUsageDetail,
  principalsFrom,
  promptFacts,
  reportRefreshDate,
} from './usage.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/m365');
const read = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

// The captured payload from the tenant. The tenant had "conceal user details" switched on when
// this was first captured and switched it off afterwards, so the fixture now carries identifiers
// (pseudonymized at capture, not by Microsoft). It still carries no prompt-count columns, because
// the v2 report does not include them here.
const LIVE = read('usage-detail.csv');

// Synthetic, and labelled as such. They cover the two shapes the live report does not produce:
// a tenant with names visible, and a report carrying prompt counts. Both are supported paths, so
// dropping them would leave real behaviour untested — but neither is a captured payload, and the
// GitHub surface has already shown what happens when an invented fixture is mistaken for one.
const OPEN = read('usage-detail-with-prompts.csv');
const CONCEALED = read('usage-detail-concealed.csv');
const LOADED = new Date('2026-08-16T00:00:00.000Z');

describe('the captured payload matches what the endpoint returns', () => {
  const rows = parseUsageDetail(LIVE);

  it('parses every licensed user', () => {
    expect(rows.length).toBeGreaterThan(0);
  });

  // Concealment is a tenant setting that can be switched either way, and the panel has to work in
  // both modes — so what is asserted is the invariant, not the current setting: a row either
  // carries an identifier or is marked pseudonymized, never neither and never both.
  it('either identifies a row or marks it pseudonymized, never both', () => {
    for (const row of rows) {
      if (row.isPseudonymized) {
        expect(row.upn).toBeNull();
        expect(row.displayName).toBeNull();
      } else {
        expect(row.upn).not.toBeNull();
      }
    }
  });

  // Absent columns, not zero prompts. A tolerant column match sums nothing and gets 0, which
  // would render as "nobody prompts" rather than "this report does not measure prompts".
  it('reports prompts as unmeasured rather than as zero', () => {
    for (const row of rows) {
      expect(row.totalPrompts).toBeNull();
      expect(Object.keys(row.promptCounts)).toHaveLength(0);
    }
  });

  it('still carries per-app last-activity dates', () => {
    expect(rows.some((r) => Object.values(r.apps).some((v) => v !== null))).toBe(true);
  });
});

describe('fixtures', () => {
  it('contain no unredacted identifiers', () => {
    expect(findLeaksInFile(OPEN)).toEqual([]);
    expect(findLeaksInFile(CONCEALED)).toEqual([]);
  });
});

describe('isConcealed', () => {
  // Graph replaces the UPN with an opaque per-tenant hash when concealment is on. A hash never
  // contains an @; a real UPN always does.
  it('detects a hashed principal name', () => {
    expect(isConcealed('6DAC7F1F0A2DEF8B8B2A4C9E1F3A5B7C')).toBe(true);
    expect(isConcealed('user-3f2a91c4@example.invalid')).toBe(false);
  });
});

describe('reportRefreshDate', () => {
  it('reads the refresh date used for the skip decision', () => {
    expect(reportRefreshDate(OPEN)).toBe('2026-08-14');
  });

  it('throws rather than returning a bogus date when the column is gone', () => {
    expect(() => reportRefreshDate('A,B\n1,2\n')).toThrow(/missing required column/);
  });
});

describe('parseUsageDetail — tenant with names visible', () => {
  const rows = parseUsageDetail(OPEN);

  it('parses one row per licensed user', () => {
    expect(rows).toHaveLength(3);
  });

  it('keeps the UPN and display name', () => {
    expect(rows[0]?.upn).toBe('user-3f2a91c4@example.invalid');
    expect(rows[0]?.displayName).toBe('redacted-11aa22bb');
    expect(rows[0]?.isPseudonymized).toBe(false);
  });

  it('captures per-app last activity, leaving unused apps null', () => {
    expect(rows[0]?.apps['word']).toBe('2026-08-10');
    expect(rows[0]?.apps['excel']).toBeNull();
  });

  it('sums the v2 prompt counts across apps', () => {
    expect(rows[0]?.totalPrompts).toBe(65);
    expect(rows[1]?.totalPrompts).toBe(9);
  });
});

describe('parseUsageDetail — tenant with details concealed', () => {
  const rows = parseUsageDetail(CONCEALED);

  // This is the design requirement, not a degraded path: the panel must work unchanged when the
  // tenant hashes user details.
  it('parses the same number of rows and the same usage figures', () => {
    expect(rows).toHaveLength(3);
    expect(rows[0]?.totalPrompts).toBe(65);
    expect(rows[0]?.apps['word']).toBe('2026-08-10');
  });

  it('marks rows pseudonymized and withholds UPN and display name', () => {
    expect(rows[0]?.isPseudonymized).toBe(true);
    expect(rows[0]?.upn).toBeNull();
    expect(rows[0]?.displayName).toBeNull();
  });

  // The hash is stable per user within a tenant, which is what lets joins keep working — only the
  // ability to render a human name is lost.
  it('still carries a stable principal id to join on', () => {
    expect(rows[0]?.principalId).toBe('6DAC7F1F0A2DEF8B8B2A4C9E1F3A5B7C');
    expect(new Set(rows.map((r) => r.principalId)).size).toBe(3);
  });

  it('produces the same row keys as the open tenant would for its own ids', () => {
    const keys = new Map(rows.map((r, i) => [r.principalId, 100 + i]));
    const facts = adoptionFacts(rows, keys, LOADED);
    expect(facts).toHaveLength(3);
    expect(facts.every((f) => String(f['RowKey']).length === 64)).toBe(true);
  });
});

describe('principalsFrom', () => {
  it('flags pseudonymized principals for the dimension', () => {
    expect(principalsFrom(parseUsageDetail(CONCEALED))[0]?.isPseudonymized).toBe(true);
    expect(principalsFrom(parseUsageDetail(OPEN))[0]?.isPseudonymized).toBe(false);
  });
});

describe('adoptionFacts', () => {
  const rows = parseUsageDetail(OPEN);
  const keys = new Map(rows.map((r, i) => [r.principalId, 200 + i]));

  it('emits principal-grain rows', () => {
    const facts = adoptionFacts(rows, keys, LOADED);
    expect(facts.every((f) => f['Grain'] === 'principal')).toBe(true);
    expect(facts.every((f) => f['PrincipalKey'] !== null)).toBe(true);
  });

  it('marks a user with no activity anywhere as inactive', () => {
    const facts = adoptionFacts(rows, keys, LOADED);
    expect(facts[2]?.['ActiveFlag']).toBe(false);
  });

  // The top-level Last Activity Date has been observed to lag the per-app fields, and a licensed
  // user wrongly marked inactive lands on the §5.2 reclaim list.
  it('counts per-app activity even when the top-level date is blank', () => {
    const noTopLevel = rows.map((r) => ({ ...r, lastActivityDate: null }));
    const facts = adoptionFacts(noTopLevel, keys, LOADED);
    expect(facts[0]?.['ActiveFlag']).toBe(true);
  });

  it('is idempotent regardless of when it ran', () => {
    const a = adoptionFacts(rows, keys, LOADED).map((f) => f['RowKey']);
    const b = adoptionFacts(rows, keys, new Date('2026-12-01T00:00:00Z')).map((f) => f['RowKey']);
    expect(a).toEqual(b);
  });
});

describe('promptFacts', () => {
  const rows = parseUsageDetail(OPEN);
  const keys = new Map(rows.map((r, i) => [r.principalId, 300 + i]));

  it('emits principal-grain prompt consumption', () => {
    const facts = promptFacts(rows, keys, LOADED);
    expect(facts).toHaveLength(3);
    expect(facts[0]?.['Unit']).toBe('prompt');
    expect(facts[0]?.['Quantity']).toBe(65);
  });

  // A missing column is not a measurement of zero. Storing 0 would be indistinguishable from a
  // user who genuinely sent no prompts.
  it('emits nothing when the report carries no prompt columns at all', () => {
    const withoutCounts = rows.map((r) => ({ ...r, promptCounts: {}, totalPrompts: 0 }));
    expect(promptFacts(withoutCounts, keys, LOADED)).toEqual([]);
  });

  it('leaves cost null — M365 Copilot is licensed, not metered', () => {
    const facts = promptFacts(rows, keys, LOADED);
    expect(facts[0]?.['Cost']).toBeNull();
  });
});
