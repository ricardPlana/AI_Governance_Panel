import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  balanceFacts,
  creditDayFacts,
  creditDays,
  fundingFacts,
  fundingMonths,
  parseBalance,
  parseDirectoryUsers,
  parseFunding,
  parsePolicies,
  parseServiceUsage,
  parseUserUsage,
  policyFacts,
  principalsForUsers,
} from './credits.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/m365');

/**
 * Every Cost Management response the collector reads, captured from the live tenant on 2026-12-01
 * by `npm run capture:credits` and redacted in one pass, so user ids still join the directory.
 */
const FIXTURE = JSON.parse(readFileSync(join(FIXTURES, 'copilot-cost.json'), 'utf8')) as Record<
  string,
  unknown
>;
const NOW = new Date('2026-12-01T10:00:00Z');
const DAY = new Date('2026-11-30T00:00:00Z');

describe('parseUserUsage', () => {
  const rows = parseUserUsage(FIXTURE['userUsage']);

  it('reads credits and sessions per user', () => {
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({ userId: '941220023', credits: 1262.242248, sessions: 4 });
  });

  // Continuation is not a snapshot: the API says a row can come back on two pages.
  it('keeps one row per user when a page repeats one', () => {
    const body = FIXTURE['userUsage'] as { value: unknown[] };
    const doubled = { value: [...body.value, body.value[0]] };
    expect(parseUserUsage(doubled)).toHaveLength(5);
  });

  // A unit that is not credits would be summed with credits and nobody would notice.
  it('refuses a unit other than copilotCredit', () => {
    expect(() =>
      parseUserUsage({
        value: [{ userId: 'a', consumedQuantity: 1, unit: 'token', sessionCount: 1 }],
      }),
    ).toThrow(/unit/);
  });
});

describe('parseServiceUsage', () => {
  it('reads credits per service', () => {
    expect(parseServiceUsage(FIXTURE['serviceUsage'])).toEqual([
      { serviceId: 'cowork', credits: 6103.067260000002 },
    ]);
  });
});

describe('parseFunding', () => {
  const rows = parseFunding(FIXTURE['funding']);

  it('reads every funding class, zeros included', () => {
    expect(rows.map((r) => r.fundingClass).sort()).toEqual([
      'nonBillable',
      'overage',
      'payAsYouGo',
      'prepaid',
    ]);
    expect(rows.find((r) => r.fundingClass === 'prepaid')).toMatchObject({
      credits: 178316.4067171,
      latestSourceUtc: new Date('2026-11-30T22:54:27.87Z'),
    });
  });
});

describe('parseBalance', () => {
  const rows = parseBalance(FIXTURE['tenantBalance']);

  it('reads prepaid with its ceiling and pay-as-you-go without one', () => {
    expect(rows).toEqual([
      {
        billingMethod: 'prepaidCredits',
        purchased: 350000,
        consumed: 774.2846079999997,
        remaining: 290000,
        modifiedUtc: new Date('2026-12-01T08:54:30.29Z'),
      },
      {
        billingMethod: 'payAsYouGo',
        purchased: null,
        consumed: 0,
        remaining: null,
        modifiedUtc: new Date('2026-12-01T08:54:30.29Z'),
      },
    ]);
  });
});

describe('parsePolicies', () => {
  const [policy] = parsePolicies(FIXTURE['spendingPolicies']);

  it('reads the scope, status and billing methods', () => {
    expect(policy).toMatchObject({
      scope: 'selectedGroups',
      status: 'enabled',
      billingMethods: 'prepaidCredits,payAsYouGo',
    });
  });

  // An unlimited per-user limit is a setting, not missing data — the view says "no limit".
  it('reads a limited quantity as its value and an unlimited one as null', () => {
    expect(policy?.periodLimit).toBe(180000);
    expect(policy?.perUserLimit).toBeNull();
  });

  // Without it a limit set last week would be read as the limit of every month before.
  it('reads when the policy last changed', () => {
    expect(policy?.modifiedUtc).toEqual(new Date('2026-10-30T20:50:49Z'));
  });
});

describe('principalsForUsers', () => {
  const directory = parseDirectoryUsers(FIXTURE['users']);
  const ids = parseUserUsage(FIXTURE['userUsage']).map((r) => r.userId);

  // The rest of the M365 surface keys people by UPN, so credits must too or nothing joins.
  it('keys a person by their lower-cased UPN', () => {
    const { principals, principalIdByUser } = principalsForUsers(ids, directory);
    expect(principals).toHaveLength(5);
    expect(principalIdByUser.get('941220023')).toBe('user-2f152c2c@example.invalid');
    expect(principals[0]).toMatchObject({ isPseudonymized: false });
  });

  // A deleted account still spent the credits; it is kept under its object id, unnamed.
  it('keeps a user the directory no longer knows, under the object id', () => {
    const { principals, principalIdByUser } = principalsForUsers(['GONE-1'], directory);
    expect(principalIdByUser.get('GONE-1')).toBe('gone-1');
    expect(principals[0]).toMatchObject({ principalId: 'gone-1', upn: null, displayName: null });
  });
});

describe('creditDayFacts', () => {
  const users = parseUserUsage(FIXTURE['userUsage']);
  const services = parseServiceUsage(FIXTURE['serviceUsage']);
  const { principalIdByUser } = principalsForUsers(
    users.map((u) => u.userId),
    parseDirectoryUsers(FIXTURE['users']),
  );
  const keys = new Map([...principalIdByUser.values()].map((id, i) => [id, i + 1]));
  const facts = creditDayFacts(DAY, users, services, principalIdByUser, keys, NOW);

  it('writes people at principal grain and services at tenant grain', () => {
    const people = facts.filter((f) => f['Grain'] === 'principal');
    const tenant = facts.filter((f) => f['Grain'] === 'tenant');
    expect(people).toHaveLength(5);
    expect(
      people.every((f) => f['Service'] === 'all' && typeof f['PrincipalKey'] === 'number'),
    ).toBe(true);
    expect(tenant).toEqual([expect.objectContaining({ Service: 'cowork', PrincipalKey: null })]);
    expect(facts[0]).toMatchObject({ DateKey: 20261130, SurfaceKey: 2 });
  });

  // Re-reading a day must land on the same rows, or the restatement window would duplicate.
  it('gives a re-read day the same row keys', () => {
    const again = creditDayFacts(DAY, users, services, principalIdByUser, keys, new Date());
    expect(again.map((f) => f['RowKey'])).toEqual(facts.map((f) => f['RowKey']));
    expect(new Set(facts.map((f) => f['RowKey'])).size).toBe(facts.length);
  });
});

describe('fundingFacts, balanceFacts and policyFacts', () => {
  it('keys funding by month and class', () => {
    const facts = fundingFacts('2026-11', parseFunding(FIXTURE['funding']), NOW);
    expect(facts).toHaveLength(4);
    expect(facts[0]).toMatchObject({ DateKey: 20261101, Grain: 'tenant' });
  });

  it('keys the balance and the policy by snapshot day', () => {
    const balance = balanceFacts(DAY, parseBalance(FIXTURE['tenantBalance']), NOW);
    expect(balance.map((f) => f['BillingMethod'])).toEqual(['prepaidCredits', 'payAsYouGo']);
    const policy = policyFacts(DAY, parsePolicies(FIXTURE['spendingPolicies']), NOW);
    expect(policy[0]).toMatchObject({ DateKey: 20261130, PeriodLimit: 180000, PerUserLimit: null });
  });
});

describe('creditDays and fundingMonths', () => {
  // The API refuses today: only completed UTC days can be asked for.
  it('lists every completed day of the window, never today', () => {
    const days = creditDays({
      from: new Date('2026-11-28T00:00:00Z'),
      to: new Date('2026-12-01T00:00:00Z'),
    });
    expect(days.map((d) => d.toISOString().slice(0, 10))).toEqual([
      '2026-11-28',
      '2026-11-29',
      '2026-11-30',
    ]);
  });

  // The running month changes every day; the month before can still be restated early on.
  it('always includes the current and previous month, plus any month the days touch', () => {
    const days = creditDays({
      from: new Date('2026-09-29T00:00:00Z'),
      to: new Date('2026-10-02T00:00:00Z'),
    });
    expect(fundingMonths(days, NOW)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
    expect(fundingMonths([], NOW)).toEqual(['2026-11', '2026-12']);
  });
});
