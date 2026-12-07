import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { safePath } from './costApi.js';
import { parseDirectoryUsers, parseUserUsage, principalsForUsers } from './credits.js';
import { hasSessions, parseSessions, sessionFacts } from './sessions.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/m365');

/**
 * One day of the session collector's reads — who used credits, each person's sessions, and the
 * directory lookup — captured from the live tenant on 2026-12-03 by `npm run capture:sessions`
 * and redacted in one pass, so the three still join on the user id.
 */
const FIXTURE = JSON.parse(readFileSync(join(FIXTURES, 'copilot-sessions.json'), 'utf8')) as {
  capturedDay: string;
  userUsage: { value: { userId: string; consumedQuantity: number; sessionCount: number }[] };
  users: unknown;
  sessions: { user: string; body: { value: Record<string, unknown>[] } }[];
};
const NOW = new Date('2026-12-03T10:00:00Z');
const DAY = new Date(`${FIXTURE.capturedDay}T00:00:00Z`);

const sha256 = (v: string): string => createHash('sha256').update(v, 'utf8').digest('hex');

describe('parseSessions', () => {
  it('reads credits and activity times per session', () => {
    const body = FIXTURE.sessions[0]!.body;
    const sessions = parseSessions(body);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toEqual({
      sessionHash: sha256(String(body.value[0]!['sourceSessionId'])),
      credits: 2569.82,
      firstActivityUtc: new Date('2026-12-02T10:17:57.18Z'),
      lastActivityUtc: new Date('2026-12-02T14:09:57.89Z'),
    });
  });

  it('never keeps the session id itself', () => {
    const body = FIXTURE.sessions[1]!.body;
    const ids = body.value.map((r) => String(r['sourceSessionId']));
    const serialized = JSON.stringify(parseSessions(body));
    for (const id of ids) expect(serialized).not.toContain(id);
  });

  // The point of the grain: sessions should account for the person's day, or a breakdown built on
  // them would not add up to the bill. On the captured day they do, to within a credit. They do
  // not always — see the note in `sessions.ts` — and they are never over.
  it("adds up to each person's total on the captured day, never over it", () => {
    const totals = new Map(parseUserUsage(FIXTURE.userUsage).map((u) => [u.userId, u]));
    expect(FIXTURE.sessions).toHaveLength(3);
    for (const { user, body } of FIXTURE.sessions) {
      const sessions = parseSessions(body);
      const sum = sessions.reduce((t, s) => t + s.credits, 0);
      expect(sessions).toHaveLength(totals.get(user)!.sessions!);
      expect(totals.get(user)!.credits - sum).toBeGreaterThan(-0.01);
      expect(totals.get(user)!.credits - sum).toBeLessThan(1);
    }
  });

  // Continuation is not a snapshot: the API says a row can come back on two pages.
  it('counts a record once when a page repeats it', () => {
    const body = FIXTURE.sessions[1]!.body;
    const doubled = { value: [...body.value, body.value[0]] };
    const once = parseSessions(body);
    expect(parseSessions(doubled)).toEqual(once);
  });

  it('adds up different records of the same session', () => {
    const sessions = parseSessions({
      value: [
        {
          id: 'a',
          sourceSessionId: 'S1',
          consumedQuantity: 10,
          unit: 'copilotCredit',
          firstActivityDateTime: '2026-12-02T09:00:00Z',
          lastActivityDateTime: '2026-12-02T09:30:00Z',
        },
        {
          id: 'b',
          sourceSessionId: 's1',
          consumedQuantity: 5,
          unit: 'copilotCredit',
          firstActivityDateTime: '2026-12-02T08:00:00Z',
          lastActivityDateTime: '2026-12-02T09:10:00Z',
        },
      ],
    });
    expect(sessions).toEqual([
      {
        sessionHash: sha256('s1'),
        credits: 15,
        firstActivityUtc: new Date('2026-12-02T08:00:00Z'),
        lastActivityUtc: new Date('2026-12-02T09:30:00Z'),
      },
    ]);
  });

  it('keeps a session whose times are missing', () => {
    const [session] = parseSessions({
      value: [{ id: 'a', sourceSessionId: 's1', consumedQuantity: 3, unit: 'copilotCredit' }],
    });
    expect(session).toMatchObject({ credits: 3, firstActivityUtc: null, lastActivityUtc: null });
  });

  // A unit that is not credits would be summed with credits and nobody would notice.
  it('refuses a unit other than copilotCredit', () => {
    expect(() =>
      parseSessions({
        value: [{ id: 'a', sourceSessionId: 's', consumedQuantity: 1, unit: 'token' }],
      }),
    ).toThrow(/unit/);
  });

  it('refuses credits that are not a number', () => {
    expect(() =>
      parseSessions({ value: [{ id: 'a', sourceSessionId: 's', unit: 'copilotCredit' }] }),
    ).toThrow(/number/);
  });

  it('reads an empty answer as no sessions', () => {
    expect(parseSessions({ value: [] })).toEqual([]);
    expect(parseSessions(null)).toEqual([]);
  });
});

describe('sessionFacts', () => {
  const userIds = FIXTURE.sessions.map((s) => s.user);
  const { principalIdByUser } = principalsForUsers(userIds, parseDirectoryUsers(FIXTURE.users));

  it('writes one principal-grain row per session, under the UPN the rest of M365 uses', () => {
    const { user, body } = FIXTURE.sessions[2]!;
    const principalId = principalIdByUser.get(user)!;
    expect(principalId).toMatch(/@example\.invalid$/);

    const facts = sessionFacts(DAY, principalId, 7, parseSessions(body), NOW);
    expect(facts).toHaveLength(4);
    expect(facts[0]).toMatchObject({
      DateKey: 20261202,
      PrincipalKey: 7,
      Grain: 'principal',
      Collector: 'm365-copilot-sessions',
      LoadedUtc: NOW,
    });
    expect(new Set(facts.map((f) => f['RowKey'])).size).toBe(4);
    for (const f of facts) expect(f['SessionHash']).toMatch(/^[0-9a-f]{64}$/);
  });

  // A session that runs past midnight is asked for on both days and must be two rows.
  it('keys the same session differently on another day', () => {
    const sessions = parseSessions(FIXTURE.sessions[0]!.body);
    const today = sessionFacts(DAY, 'a@example.invalid', 1, sessions, NOW)[0]!;
    const next = sessionFacts(
      new Date(DAY.getTime() + 86_400_000),
      'a@example.invalid',
      1,
      sessions,
      NOW,
    )[0]!;
    expect(next['RowKey']).not.toBe(today['RowKey']);
    expect(next['SessionHash']).toBe(today['SessionHash']);
  });
});

describe('hasSessions', () => {
  it('asks for anyone with credits or sessions, and nobody else', () => {
    expect(hasSessions({ credits: 12.5, sessions: 1 })).toBe(true);
    expect(hasSessions({ credits: 0, sessions: 2 })).toBe(true);
    expect(hasSessions({ credits: 3, sessions: null })).toBe(true);
    expect(hasSessions({ credits: 0, sessions: 0 })).toBe(false);
    expect(hasSessions({ credits: 0, sessions: null })).toBe(false);
  });
});

describe('safePath', () => {
  // A session request names a person in its path, and a failed request's path reaches the log.
  it('masks the user id of a session request and drops the query', () => {
    expect(
      safePath(
        'https://graph.microsoft.com/beta/copilot/costManagement/usageReports/userUsageDetails/' +
          '0a1b2c3d-1111-2222-3333-444455556666/sessions?startDateTime=2026-12-02T00:00:00Z',
      ),
    ).toBe('/usageReports/userUsageDetails/{id}/sessions');
  });

  it('leaves a path without an id as it is', () => {
    expect(
      safePath('https://graph.microsoft.com/beta/copilot/costManagement/getTenantCreditBalance'),
    ).toBe('/getTenantCreditBalance');
  });
});
