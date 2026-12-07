import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { findLeaksInFile, splitCsvLine } from '@aigov/core';
import { describe, expect, it } from 'vitest';

import { acceptanceRate, orgDayAdoptionFacts, type OrgDayRow } from './orgDay.js';
import {
  principalsFromUsersDay,
  usageDetailFacts,
  usersDayAdoptionFacts,
  usersDayCreditFacts,
  type UsersDayRow,
} from './usersDay.js';
import { billingFacts, isBillableItem, unitForSku, type UsageItem } from './billingUsage.js';
import { enterpriseSlug } from './collect.js';
import { dayToDateKey, parseNdjson } from './ndjson.js';
import { fileHash, mapColumns, parsePremiumCsv, premiumFacts } from './premiumCsv.js';
import { dateKeyOf, licenseFacts, parseSeats, utcDateOnly } from './seats.js';
import type { SeatsPage } from './types.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/github');
const read = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const seatsPage = JSON.parse(read('seats.json')) as SeatsPage;
const LOADED = new Date('2026-08-16T00:00:00.000Z');
const NOW = LOADED;
const ORG = 'test-org';

describe('fixtures', () => {
  // Fixtures are captured from a production org. This is the committed-artifact half of the
  // redaction guarantee — the capture harness is the other half.
  it('contain no unredacted identifiers', () => {
    for (const file of [
      'seats.json',
      'users-1-day.ndjson',
      'organization-1-day.ndjson',
      'billing-usage.json',
      'org-members.json',
    ]) {
      expect(findLeaksInFile(read(file))).toEqual([]);
    }
  });
});

describe('parseSeats', () => {
  const parsed = parseSeats(seatsPage.seats, new Date('2026-08-16T09:00:00Z'), ORG);

  // Counts come from the fixture rather than a literal: this is a captured payload, and
  // re-capturing it must not turn a green suite red for the wrong reason.
  it('yields one principal and one licence row per seat', () => {
    expect(parsed.principals).toHaveLength(seatsPage.seats.length);
    expect(parsed.licenses).toHaveLength(seatsPage.seats.length);
  });

  // Logins are mutable; account ids are not. Keying on the login would fork one person into two
  // principals on a rename and quietly inflate the seat count.
  it('keys principals on the immutable account id, not the login', () => {
    expect(parsed.principals.map((p) => p.principalId)).toEqual(
      seatsPage.seats.map((seat) => String(seat.assignee.id)),
    );
    expect(parsed.principals[0]?.displayName).toBe(seatsPage.seats[0]?.assignee.login);
  });

  it('stamps every row with the run date, since the endpoint has no history', () => {
    expect(parsed.licenses.every((l) => l.dateKey === 20260816)).toBe(true);
  });

  // Constructed rather than taken from the fixture: an offset that crosses midnight UTC is the
  // case worth pinning, and a captured payload is not guaranteed to contain one.
  it('normalises last activity to a UTC date', () => {
    const [seat] = parseSeats(
      [{ ...seatsPage.seats[0]!, last_activity_at: '2026-08-14T00:53:32-06:00' }],
      new Date('2026-08-16T09:00:00Z'),
      ORG,
    ).licenses;
    expect(seat?.lastActivityDate).toBe('2026-08-14');
  });

  it('carries a never-active seat through with a null activity date', () => {
    const [seat] = parseSeats(
      [{ ...seatsPage.seats[0]!, last_activity_at: null }],
      new Date('2026-08-16T09:00:00Z'),
      ORG,
    ).licenses;
    expect(seat?.lastActivityDate).toBeNull();
  });

  // A seat pending cancellation is still assigned and still billable until the date passes.
  it('counts a seat pending cancellation as assigned', () => {
    const [seat] = parseSeats(
      [{ ...seatsPage.seats[0]!, pending_cancellation_date: '2026-09-01' }],
      new Date('2026-08-16T09:00:00Z'),
      ORG,
    ).licenses;
    expect(seat?.assigned).toBe(true);
  });

  it('builds licence facts once keys are known', () => {
    const keys = new Map(parsed.principals.map((p, i) => [p.principalId, 11 + i]));
    const facts = licenseFacts(parsed, keys, LOADED);
    expect(facts).toHaveLength(parsed.licenses.length);
    expect(facts[0]?.['PrincipalKey']).toBe(11);
    expect(String(facts[0]?.['RowKey'])).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses to emit a fact for a principal with no key rather than dropping it', () => {
    expect(() => licenseFacts(parsed, new Map(), LOADED)).toThrow(/No PrincipalKey/);
  });
});

describe('date helpers', () => {
  it('converts to a UTC date key', () => {
    expect(dateKeyOf('2026-08-14T00:53:32-06:00')).toBe(20260814);
    expect(dayToDateKey('2026-08-14')).toBe(20260814);
  });

  it('rejects an unparseable date instead of producing NaN', () => {
    expect(() => dateKeyOf('not a date')).toThrow(/Unparseable/);
    expect(() => dayToDateKey('14/08/2026')).toThrow(/Unparseable/);
  });

  it('returns null for a missing activity timestamp', () => {
    expect(utcDateOnly(null)).toBeNull();
    expect(utcDateOnly(undefined)).toBeNull();
  });
});

const usersRows = parseNdjson<UsersDayRow>(
  readFileSync(join(FIXTURES, 'users-1-day.ndjson'), 'utf8'),
);
const orgRows = parseNdjson<OrgDayRow>(
  readFileSync(join(FIXTURES, 'organization-1-day.ndjson'), 'utf8'),
);

describe('the captured fixtures match the endpoints we actually call', () => {
  // The previous fixture for this surface was written from documentation rather than captured,
  // and described a per-user shape that `organization-1-day` does not return. Every parser test
  // passed against the invention. These assertions pin the real shape.
  it('users-1-day is one row per user, carrying the org', () => {
    expect(usersRows.length).toBeGreaterThan(0);
    for (const row of usersRows) {
      expect(row.user_id).toBeDefined();
      expect(row.organization_id).toBeDefined();
    }
  });

  it('organization-1-day is a single row for the whole org', () => {
    expect(orgRows).toHaveLength(1);
    expect(orgRows[0]?.daily_active_users).toBeDefined();
  });

  it('carries the breakdown arrays the detail table exists for', () => {
    const withBreakdowns = usersRows.filter((r) => (r.totals_by_language_model ?? []).length > 0);
    expect(withBreakdowns.length).toBeGreaterThan(0);
    for (const entry of withBreakdowns[0]?.totals_by_language_model ?? []) {
      expect(entry.model).toBeDefined();
      expect(entry.language).toBeDefined();
    }
  });
});

describe('acceptanceRate', () => {
  it('divides acceptances by generations', () => {
    expect(
      acceptanceRate({
        day: '2026-08-13',
        code_generation_activity_count: 200,
        code_acceptance_activity_count: 50,
      }),
    ).toBeCloseTo(0.25);
  });

  // Zero generations is not a zero acceptance rate — it is an undefined one, and rendering it as
  // 0% puts a team that wrote no code beside a team whose suggestions were all rejected.
  it('returns null rather than zero when nothing was generated', () => {
    expect(acceptanceRate({ day: '2026-08-13', code_generation_activity_count: 0 })).toBeNull();
  });
});

describe('usersDayAdoptionFacts', () => {
  const keys = new Map(usersRows.map((r) => [String(r.user_id), 1]));

  it('emits one principal-grain row per user-day', () => {
    const facts = usersDayAdoptionFacts(usersRows, keys, 'acme', NOW);
    expect(facts).toHaveLength(usersRows.length);
    for (const f of facts) expect(f['Grain']).toBe('principal');
  });

  it('carries the adoption cohort through', () => {
    const facts = usersDayAdoptionFacts(usersRows, keys, 'acme', NOW);
    const withPhase = facts.filter((f) => f['AdoptionPhase'] !== null);
    expect(withPhase.length).toBeGreaterThan(0);
  });

  // Presence in the report is not activity: a user assigned a seat appears on days they did
  // nothing, and counting that as active would make every seat look used.
  it('marks a user with no interactions inactive despite the row existing', () => {
    const idle: UsersDayRow = { user_id: 1, day: '2026-08-13' };
    const facts = usersDayAdoptionFacts([idle], new Map([['1', 7]]), 'acme', NOW);
    expect(facts[0]?.['ActiveFlag']).toBe(false);
  });

  it('refuses to emit a fact for a principal with no key', () => {
    expect(usersDayAdoptionFacts(usersRows, new Map(), 'acme', NOW)).toEqual([]);
  });
});

describe('usersDayCreditFacts', () => {
  const keys = new Map(usersRows.map((r) => [String(r.user_id), 1]));

  it('emits credits as a metered unit at principal grain', () => {
    const facts = usersDayCreditFacts(usersRows, keys, 'acme', NOW);
    for (const f of facts) {
      expect(f['Unit']).toBe('copilot_credit');
      expect(f['Grain']).toBe('principal');
    }
  });

  // Billed euros arrive from the billing endpoint. Pricing them here would let a rate-card guess
  // outrank the real charge, which is exactly what CostSource exists to prevent.
  it('leaves cost null, so the billed amount always wins', () => {
    for (const f of usersDayCreditFacts(usersRows, keys, 'acme', NOW)) {
      expect(f['Cost']).toBeNull();
      expect(f['CostSource']).toBe('computed');
    }
  });

  it('skips a user who burned nothing rather than writing a zero row', () => {
    const none: UsersDayRow = { user_id: 1, day: '2026-08-13', ai_credits_used: 0 };
    expect(usersDayCreditFacts([none], new Map([['1', 7]]), 'acme', NOW)).toEqual([]);
  });
});

describe('usageDetailFacts', () => {
  const keys = new Map(usersRows.map((r) => [String(r.user_id), 1]));
  const facts = usageDetailFacts(usersRows, keys, 'acme', NOW);

  it('flattens every breakdown array', () => {
    expect(facts.length).toBeGreaterThan(0);
    expect(new Set(facts.map((f) => f['Dimensions']))).toEqual(
      new Set(['ide', 'feature', 'language_feature', 'language_model', 'model_feature']),
    );
  });

  // The arrays are unordered, and a re-pull can return the same entries in a different sequence.
  // Keying on position would write fresh rows every night instead of converging on existing ones.
  it('keys on the dimension values, so a reordered re-pull converges', () => {
    const shuffled = usersRows.map((r) => ({
      ...r,
      totals_by_language_model: [...(r.totals_by_language_model ?? [])].reverse(),
    }));
    const again = usageDetailFacts(shuffled, keys, 'acme', NOW);
    expect(new Set(again.map((f) => f['RowKey']))).toEqual(new Set(facts.map((f) => f['RowKey'])));
  });

  it('never reports more acceptances than generations', () => {
    for (const f of facts) {
      expect(Number(f['Acceptances'])).toBeLessThanOrEqual(Number(f['Generations']));
    }
  });

  it('carries the IDE plugin version, which the compliance measure needs', () => {
    const ide = facts.filter((f) => f['Dimensions'] === 'ide');
    expect(ide.length).toBeGreaterThan(0);
  });
});

describe('orgDayAdoptionFacts', () => {
  it('emits tenant-grain rows with no principal', () => {
    const facts = orgDayAdoptionFacts(orgRows, 'acme', NOW);
    expect(facts).toHaveLength(1);
    expect(facts[0]?.['Grain']).toBe('tenant');
    expect(facts[0]?.['PrincipalKey']).toBeNull();
  });

  // Tenant and principal rows describe the same days from two endpoints. If their keys collided,
  // one would overwrite the other and the panel would lose a whole grain without any error.
  it('does not collide with the principal-grain key for the same day', () => {
    const tenant = orgDayAdoptionFacts([{ day: '2026-08-13' }], 'acme', NOW)[0];
    const principal = usersDayAdoptionFacts(
      [{ user_id: 1, day: '2026-08-13' }],
      new Map([['1', 7]]),
      'acme',
      NOW,
    )[0];
    expect(tenant?.['RowKey']).not.toBe(principal?.['RowKey']);
  });
});

describe('billing usage', () => {
  const items: UsageItem[] = [
    {
      date: '2026-08-01T01:00:00Z',
      product: 'copilot',
      sku: 'Copilot Business',
      quantity: 0.25,
      unitType: 'UserMonths',
      pricePerUnit: 19,
      grossAmount: 4.75,
      discountAmount: 0,
      netAmount: 4.75,
    },
    {
      date: '2026-08-01T01:00:00Z',
      product: 'copilot',
      sku: 'Copilot AI Credits',
      quantity: 300,
      unitType: 'AICredits',
      pricePerUnit: 0.01,
      grossAmount: 3,
      discountAmount: 3,
      netAmount: 0,
    },
    {
      date: '2026-08-01T01:00:00Z',
      product: 'ghec',
      sku: 'Enterprise Cloud',
      quantity: 0.25,
      unitType: 'UserMonths',
      pricePerUnit: 21,
      grossAmount: 5.25,
      discountAmount: 0,
      netAmount: 5.25,
    },
    {
      date: '2026-08-01T01:00:00Z',
      product: 'actions',
      sku: 'Actions Linux',
      quantity: 90,
      unitType: 'Minutes',
      pricePerUnit: 0,
      grossAmount: 0,
      discountAmount: 0,
      netAmount: 0,
    },
  ];

  // Every billable line is kept, tagged with its product. Filtering to Copilot here used to drop
  // the Enterprise Cloud seat, which a Copilot Business seat requires — so the panel counted USD
  // 19 of a USD 40 developer seat. Which products a measure includes is a view's decision.
  it('keeps every billable line, whatever the product', () => {
    expect(items.filter(isBillableItem)).toHaveLength(4);
  });

  it('tags each row with its product and SKU, so views can separate them', () => {
    const facts = billingFacts(items, 'acme', NOW);
    const ghec = facts.find((f) => f['Sku'] === 'Enterprise Cloud');
    expect(ghec?.['Product']).toBe('ghec');
    expect(facts.find((f) => f['Sku'] === 'Copilot Business')?.['Product']).toBe('copilot');
  });

  // A month inside the allowance nets to zero. Without the gross figure that is indistinguishable
  // from a month of no usage, which is the difference between "free so far" and "nobody used it".
  it('keeps gross and discount, so allowance headroom is measurable', () => {
    const credits = billingFacts(items, 'acme', NOW).find((f) => f['Unit'] === 'copilot_credit');
    expect(Number(credits?.['CostGross'])).toBe(3);
    expect(Number(credits?.['CostDiscount'])).toBe(3);
    expect(Number(credits?.['Cost'])).toBe(0);
  });

  it('maps SKUs onto units the model already knows', () => {
    expect(unitForSku('Copilot AI Credits', 'AICredits')).toBe('copilot_credit');
    expect(unitForSku('Copilot Business', 'UserMonths')).toBe('license');
  });

  // An unrecognised SKU priced as a seat would quietly inflate licence cost. Skipping it lets
  // vw_Kpi_UnpricedConsumption surface the gap instead.
  it('returns null for a SKU it does not recognise rather than guessing', () => {
    expect(unitForSku('Copilot Something New', 'Widgets')).toBeNull();
  });

  it('marks the rows billed and records the native currency', () => {
    const facts = billingFacts(items, 'acme', NOW);
    expect(facts).toHaveLength(4);
    for (const f of facts) {
      expect(f['CostSource']).toBe('billed');
      expect(f['Currency']).toBe('USD');
      expect(f['CostEur']).toBeNull();
    }
  });

  // Two charges on one day must not collapse onto a single row.
  it('separates SKUs that share a day and a unit', () => {
    const sameUnit: UsageItem[] = [
      { ...items[0]!, sku: 'Copilot Business' },
      { ...items[0]!, sku: 'Copilot Enterprise' },
    ];
    const facts = billingFacts(sameUnit, 'acme', NOW);
    expect(new Set(facts.map((f) => f['RowKey'])).size).toBe(2);
  });

  // The enterprise endpoint splits a SKU's day by organization and by repository (Actions minutes
  // per repo, a seat SKU per org). Keyed on day + SKU alone those lines collided on RowKey and the
  // MERGE failed the whole month — live, 2026-11-27.
  it('sums the lines of one organization, day and SKU into a single row', () => {
    const perRepo: UsageItem[] = [
      { ...items[0]!, repositoryName: 'repo-a', quantity: 2, grossAmount: 1, netAmount: 1 },
      { ...items[0]!, repositoryName: 'repo-b', quantity: 3, grossAmount: 2, netAmount: 0.5 },
    ];
    const facts = billingFacts(perRepo, 'acme', NOW);
    expect(facts).toHaveLength(1);
    expect(Number(facts[0]?.['Quantity'])).toBe(5);
    expect(Number(facts[0]?.['CostGross'])).toBe(3);
    expect(Number(facts[0]?.['Cost'])).toBe(1.5);
  });

  // Enterprise billing covers every organization in the enterprise. Labelling them all with the
  // first configured org attributed other organizations' spend to it.
  it('keeps organizations apart and labels each row with its own organization', () => {
    const twoOrgs: UsageItem[] = [
      { ...items[0]!, organizationName: 'org-one' },
      { ...items[0]!, organizationName: 'org-two' },
    ];
    const facts = billingFacts(twoOrgs, 'acme', NOW);
    expect(new Set(facts.map((f) => f['RowKey'])).size).toBe(2);
    expect(facts.map((f) => f['Scope']).sort()).toEqual(['org-one', 'org-two']);
  });

  it('falls back to the configured organization when a line names none', () => {
    const facts = billingFacts([{ ...items[0]!, organizationName: '' }], 'acme', NOW);
    expect(facts[0]?.['Scope']).toBe('acme');
  });

  it('records credits burned even when they bill at zero', () => {
    const credits = billingFacts(items, 'acme', NOW).find((f) => f['Unit'] === 'copilot_credit');
    expect(Number(credits?.['Quantity'])).toBe(300);
    expect(Number(credits?.['Cost'])).toBe(0);
  });
});

describe('enterpriseSlug', () => {
  it('derives the enterprise from a data-residency API host', () => {
    expect(enterpriseSlug('https://api.contoso.ghe.com')).toBe('contoso');
  });

  it('returns null for github.com, which has no enterprise scope to address', () => {
    expect(enterpriseSlug('https://api.github.com')).toBeNull();
  });
});

describe('parseNdjson', () => {
  it('parses one object per non-blank line', () => {
    expect(usersRows.length).toBeGreaterThan(0);
    expect(usersRows[0]?.user_id).toBeDefined();
  });

  // A partial report would look like a genuine dip in usage rather than a parse failure, so a bad
  // line must be loud rather than skipped.
  it('throws with the line number on a malformed line', () => {
    expect(() => parseNdjson('{"ok":1}\nnot json\n')).toThrow(/line 2/);
  });

  it('extracts the distinct principals a report references', () => {
    expect(principalsFromUsersDay(usersRows)).toHaveLength(
      new Set(usersRows.map((r) => String(r.user_id))).size,
    );
  });

  it('skips users absent from the dimension rather than inventing a key', () => {
    const one = String(usersRows[0]?.user_id);
    expect(usersDayAdoptionFacts(usersRows, new Map([[one, 11]]), ORG, LOADED)).toHaveLength(1);
  });
});

describe('premium-request CSV', () => {
  const csv = read('premium-requests.csv');

  it('splits quoted fields containing commas', () => {
    expect(splitCsvLine('a,"b,c",d')).toEqual(['a', 'b,c', 'd']);
    expect(splitCsvLine('a,"say ""hi""",c')).toEqual(['a', 'say "hi"', 'c']);
  });

  it('matches columns regardless of spelling and order', () => {
    expect(mapColumns(['Requests Used', 'Date', 'User'])).toEqual({
      requests: 0,
      day: 1,
      login: 2,
    });
  });

  // The export format is [VOLATILE]; GitHub has changed premium-request billing before. A missing
  // column must fail loudly rather than import zeroes that look like a drop in usage.
  it('names the missing columns when the format changes', () => {
    expect(() => mapColumns(['Something', 'Else'])).toThrow(/missing required column\(s\): day/);
  });

  it('parses rows and the over-quota flag', () => {
    const rows = parsePremiumCsv(csv);
    expect(rows).toHaveLength(3);
    expect(rows[0]?.requests).toBe(42);
    expect(rows[1]?.exceedsQuota).toBe(true);
    expect(rows[0]?.exceedsQuota).toBe(false);
  });

  it('emits principal-grain rows with a model-specific key', () => {
    const keys = new Map([
      ['redacted-a1b2c3d4', 11],
      ['redacted-e5f6a7b8', 12],
    ]);
    const facts = premiumFacts(parsePremiumCsv(csv), keys, LOADED);
    expect(facts).toHaveLength(3);
    expect(facts.every((f) => f['Grain'] === 'principal')).toBe(true);
    expect(facts.every((f) => f['Unit'] === 'premium_request')).toBe(true);
    // Same user, same day, different model must not collide.
    expect(new Set(facts.map((f) => f['RowKey'])).size).toBe(3);
  });

  it('leaves cost null, since the overage rate is configuration', () => {
    const facts = premiumFacts(parsePremiumCsv(csv), new Map([['redacted-a1b2c3d4', 11]]), LOADED);
    expect(facts[0]?.['Cost']).toBeNull();
    expect(facts[0]?.['Currency']).toBeNull();
  });

  it('hashes file content for the ingestion watermark', () => {
    expect(fileHash(csv)).toBe(fileHash(csv));
    expect(fileHash(csv)).not.toBe(fileHash(`${csv}\n`));
  });

  it('rejects an empty file', () => {
    expect(() => parsePremiumCsv('')).toThrow(/empty/);
  });
});

describe('multi-organization keying', () => {
  const seats = parseSeats(seatsPage.seats, new Date('2026-08-16T09:00:00Z'), 'org-a');
  const seatsB = parseSeats(seatsPage.seats, new Date('2026-08-16T09:00:00Z'), 'org-b');
  const keys = new Map(seats.principals.map((p, i) => [p.principalId, 11 + i]));
  const userKeys = new Map(usersRows.map((r) => [String(r.user_id), 11]));

  // The failure this guards against is a silent LOSS, not a double count: without the org in the
  // key every organization produces identical row keys and the last MERGE wins, so the panel
  // reports one org's numbers as the whole estate with no error anywhere.
  it('gives two organizations distinct tenant-grain keys for the same day', () => {
    const a = orgDayAdoptionFacts(orgRows, 'org-a', LOADED).map((f) => f['RowKey']);
    const b = orgDayAdoptionFacts(orgRows, 'org-b', LOADED).map((f) => f['RowKey']);
    expect(new Set([...a, ...b]).size).toBe(a.length + b.length);
  });

  it('gives two organizations distinct principal-grain keys', () => {
    const a = usersDayAdoptionFacts(usersRows, userKeys, 'org-a', LOADED).map((f) => f['RowKey']);
    const b = usersDayAdoptionFacts(usersRows, userKeys, 'org-b', LOADED).map((f) => f['RowKey']);
    expect(new Set([...a, ...b]).size).toBe(a.length + b.length);
  });

  it('gives two organizations distinct usage-detail keys', () => {
    const a = usageDetailFacts(usersRows, userKeys, 'org-a', LOADED).map((f) => f['RowKey']);
    const b = usageDetailFacts(usersRows, userKeys, 'org-b', LOADED).map((f) => f['RowKey']);
    expect(new Set([...a, ...b]).size).toBe(a.length + b.length);
  });

  // One person holding a seat in two organizations is two billable seats. Collapsing them into
  // one licence row understates spend rather than merely losing a breakdown.
  it('keeps one person as two licence rows when seated in two organizations', () => {
    const a = licenseFacts(seats, keys, LOADED);
    const b = licenseFacts(seatsB, keys, LOADED);
    expect(new Set([...a, ...b].map((f) => f['RowKey'])).size).toBe(a.length + b.length);
  });

  it('records which organization each row belongs to', () => {
    expect(orgDayAdoptionFacts(orgRows, 'org-a', LOADED).every((f) => f['Scope'] === 'org-a')).toBe(
      true,
    );
    expect(licenseFacts(seats, keys, LOADED).every((f) => f['Scope'] === 'org-a')).toBe(true);
  });

  // The key must depend on the data, never on when it was collected — otherwise every re-pull
  // writes new rows instead of converging, and the 4-day sliding window becomes a duplicator.
  it('is still stable for a single organization — same org, same keys', () => {
    const first = orgDayAdoptionFacts(orgRows, 'org-a', LOADED).map((f) => f['RowKey']);
    const second = orgDayAdoptionFacts(orgRows, 'org-a', new Date('2027-01-01T00:00:00Z')).map(
      (f) => f['RowKey'],
    );
    expect(first).toEqual(second);
  });
});
