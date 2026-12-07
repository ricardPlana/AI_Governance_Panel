/**
 * Cross-surface identity links only on an address that checks out.
 *
 * A GitHub profile email is typed by its owner, so anyone holding a seat could name a colleague and
 * have their seat and spend attributed to that colleague. `vw_PersonIdentity` links on a claimed
 * address only when the directory knows it and no other account on the surface claims it too.
 *
 * Every case runs inside one transaction that is rolled back, in a single batch: the pool hands
 * each request whichever connection is free, so a transaction must never outlive its batch. The
 * local database may hold collected tenant data, and these rows must never land beside it.
 *
 * Excluded from the CI unit tier — run with `npm run db:up && npm run test:int`.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closePool, ensureDatabase, query } from './client.js';
import { migrate } from './migrate.js';
import { applyViews } from './views.js';

const DB = join(dirname(fileURLToPath(import.meta.url)), '../../../../db');

interface Resolved {
  PrincipalId: string;
  PersonId: string;
  LinkStatus: string;
}

/** Principal ids are prefixed so nothing here can collide with a collected row. */
const PREFIX = 'aigov-test-identity:';

let resolved: Map<string, Resolved>;

beforeAll(async () => {
  await ensureDatabase();
  await migrate(join(DB, 'migrations'));
  await applyViews(join(DB, 'views'));

  const rows = await query<Resolved>(
    `SET NOCOUNT ON;
     SET XACT_ABORT ON;
     BEGIN TRANSACTION;

     INSERT INTO panel.DimPrincipal
         (SurfaceKey, PrincipalId, Upn, ClaimedEmail, DisplayName, IsPseudonymized,
          FirstSeenUtc, LastSeenUtc)
     VALUES
         -- Microsoft 365: addresses Entra issued.
         (2, @p + 'm365-alice', 'alice@contoso.test', NULL, 'Alice', 0, SYSUTCDATETIME(), SYSUTCDATETIME()),
         (2, @p + 'm365-bob',   'bob@contoso.test',   NULL, 'Bob',   0, SYSUTCDATETIME(), SYSUTCDATETIME()),
         (2, @p + 'm365-hash',  'carol@contoso.test', NULL, NULL,    1, SYSUTCDATETIME(), SYSUTCDATETIME()),
         -- GitHub: addresses the account holders typed.
         (1, @p + 'gh-alice',   NULL, ' Alice@Contoso.TEST ', 'alice-gh',   0, SYSUTCDATETIME(), SYSUTCDATETIME()),
         (1, @p + 'gh-bob',     NULL, 'bob@contoso.test',     'bob-gh',     0, SYSUTCDATETIME(), SYSUTCDATETIME()),
         (1, @p + 'gh-mallory', NULL, 'bob@contoso.test',     'mallory-gh', 0, SYSUTCDATETIME(), SYSUTCDATETIME()),
         (1, @p + 'gh-eve',     NULL, 'eve@personal.test',    'eve-gh',     0, SYSUTCDATETIME(), SYSUTCDATETIME()),
         (1, @p + 'gh-carol',   NULL, 'carol@contoso.test',   'carol-gh',   0, SYSUTCDATETIME(), SYSUTCDATETIME()),
         (1, @p + 'gh-nobody',  NULL, NULL,                   'nobody-gh',  0, SYSUTCDATETIME(), SYSUTCDATETIME());

     SELECT p.PrincipalId, i.PersonId, i.LinkStatus
     FROM panel.vw_PersonIdentity i
     JOIN panel.DimPrincipal p ON p.PrincipalKey = i.PrincipalKey
     WHERE p.PrincipalId LIKE @p + '%';

     ROLLBACK TRANSACTION;`,
    { p: PREFIX },
  );
  resolved = new Map(rows.map((r) => [r.PrincipalId.slice(PREFIX.length), r]));
}, 120_000);

afterAll(async () => {
  await closePool();
});

describe('vw_PersonIdentity', () => {
  it('links a directory UPN to itself', () => {
    expect(resolved.get('m365-alice')).toMatchObject({
      PersonId: 'alice@contoso.test',
      LinkStatus: 'directory',
    });
  });

  it('links a claim that names a directory address and is the only claim on it', () => {
    // Case and surrounding whitespace in a typed address are not a different person.
    expect(resolved.get('gh-alice')).toMatchObject({
      PersonId: 'alice@contoso.test',
      LinkStatus: 'claimed',
    });
  });

  it('links neither account when two claim the same address', () => {
    // The panel cannot tell the real Bob from the copy; guessing would hand one's spend to the other.
    for (const id of ['gh-bob', 'gh-mallory']) {
      const r = resolved.get(id);
      expect(r?.LinkStatus).toBe('conflict');
      expect(r?.PersonId).toBe(`surface:1:${PREFIX}${id}`);
    }
  });

  it('does not link an address the directory does not know', () => {
    expect(resolved.get('gh-eve')).toMatchObject({
      PersonId: `surface:1:${PREFIX}gh-eve`,
      LinkStatus: 'unmatched',
    });
  });

  it('does not treat a pseudonymized principal as a directory entry', () => {
    // A concealed tenant's address is not something to match a claim against.
    expect(resolved.get('gh-carol')?.LinkStatus).toBe('unmatched');
  });

  it('keeps a principal with no address as its own person', () => {
    expect(resolved.get('gh-nobody')).toMatchObject({
      PersonId: `surface:1:${PREFIX}gh-nobody`,
      LinkStatus: 'none',
    });
  });
});
