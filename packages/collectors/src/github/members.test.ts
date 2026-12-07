import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { memberFacts, parseMembers } from './members.js';
import { parseSeats } from './seats.js';
import type { OrgMember } from './types.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/github');
const read = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

/** `GET /orgs/{org}/members`, first five members, captured and redacted in one step. */
const members = JSON.parse(read('org-members.json')) as OrgMember[];
const NOW = new Date('2026-11-29T06:00:00Z');
const ORG = 'test-org';

describe('parseMembers', () => {
  const admins = new Set([members[0]!.id]);
  const parsed = parseMembers(members, admins, NOW, ORG);

  it('reads one Enterprise seat holder per member, dated by the run', () => {
    expect(parsed.members).toHaveLength(5);
    expect(parsed.members.every((m) => m.dateKey === 20261129 && m.org === ORG)).toBe(true);
  });

  it('tags organization owners from the admin list', () => {
    expect(parsed.members.filter((m) => m.role === 'admin')).toHaveLength(1);
    expect(parsed.members[0]?.role).toBe('admin');
  });

  // The Copilot seats collector keys a person on the numeric account id. The member list must use
  // the same key, or "has an Enterprise seat but no Copilot" would match nobody to their seat.
  it('keys a member exactly as the Copilot seats collector keys a seat holder', () => {
    const seat = parseSeats(
      [
        {
          assignee: { login: members[1]!.login, id: members[1]!.id },
          created_at: '',
          last_activity_at: null,
        },
      ],
      NOW,
      ORG,
    );
    expect(parsed.principals[1]?.principalId).toBe(seat.principals[0]?.principalId);
  });

  // A bot or an app installation is in the list as a non-User and takes no seat.
  it('skips accounts that are not users', () => {
    const withBot = [...members, { login: 'some-bot', id: 42, type: 'Bot' }];
    expect(parseMembers(withBot, admins, NOW, ORG).members).toHaveLength(5);
  });
});

describe('memberFacts', () => {
  const parsed = parseMembers(members, new Set(), NOW, ORG);
  const keys = new Map(parsed.principals.map((p, i) => [p.principalId, i + 1]));

  it('writes principal-grain rows keyed by day, organization and person', () => {
    const facts = memberFacts(parsed, keys, NOW);
    expect(facts).toHaveLength(5);
    expect(new Set(facts.map((f) => f['RowKey'])).size).toBe(5);
    expect(facts.every((f) => f['Grain'] === 'principal' && f['OrgRole'] === 'member')).toBe(true);
  });

  // A snapshot is a set of days: tomorrow's run must add rows, not overwrite today's, or there is
  // no way to say when someone was removed.
  it('gives the same person a different row key on another day', () => {
    const today = memberFacts(parsed, keys, NOW);
    const tomorrow = memberFacts(
      parseMembers(members, new Set(), new Date('2026-11-30T06:00:00Z'), ORG),
      keys,
      NOW,
    );
    expect(today[0]?.['RowKey']).not.toBe(tomorrow[0]?.['RowKey']);
  });
});
