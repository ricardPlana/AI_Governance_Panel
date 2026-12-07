import { describe, expect, it } from 'vitest';

import { findLeaks, pseudonymize, redactDeep, redactString } from './redact.js';

const opts = { salt: 'test-salt' };

describe('redactString', () => {
  it('replaces GUIDs with synthetic ones in a recognisable namespace', () => {
    const out = redactString('tenant 1b2e3c4d-5f60-4a7b-8c9d-0e1f2a3b4c5d', opts);
    expect(out).not.toContain('1b2e3c4d');
    expect(out).toMatch(/feedface-[0-9a-f]{4}-/);
  });

  it('replaces addresses with the reserved example.invalid domain', () => {
    expect(redactString('contact jdoe@fabrikam.com', opts)).toMatch(
      /user-[0-9a-f]{8}@example\.invalid/,
    );
  });

  it('leaves surrounding text intact', () => {
    expect(redactString('seats: 42 assigned', opts)).toBe('seats: 42 assigned');
  });

  // Without stability, a user_id in the seats payload and the same id in the usage report would
  // redact differently and no join in any test could ever exercise real behaviour.
  it('is stable — the same input always yields the same fake', () => {
    const a = redactString('1b2e3c4d-5f60-4a7b-8c9d-0e1f2a3b4c5d', opts);
    const b = redactString('1b2e3c4d-5f60-4a7b-8c9d-0e1f2a3b4c5d', opts);
    expect(a).toBe(b);
  });

  it('is injective — different inputs yield different fakes', () => {
    const a = redactString('1b2e3c4d-5f60-4a7b-8c9d-0e1f2a3b4c5d', opts);
    const b = redactString('2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f', opts);
    expect(a).not.toBe(b);
  });

  it('varies by salt, so fakes are not reversible from precomputed hashes', () => {
    const a = redactString('jdoe@fabrikam.com', { salt: 'one' });
    const b = redactString('jdoe@fabrikam.com', { salt: 'two' });
    expect(a).not.toBe(b);
  });

  // Audit records carry the chat thread of every interaction. It is neither an address nor a GUID,
  // so it reached a committed fixture untouched.
  it('replaces a Teams thread id with a stable synthetic one', () => {
    const real = '19:fakeThreadAbcdefghijklmnopqrstuvwxyz0123456@thread.v2';
    const out = redactString(`thread ${real}`, opts);
    expect(out).not.toContain('fakeThread');
    expect(out).toMatch(/19:redacted-[0-9a-f]{16}@thread\.v2/);
    expect(redactString(real, opts)).toBe(redactString(real, opts));
  });

  it('scrubs caller-supplied literals such as the org name', () => {
    const out = redactString('org Fabrikam had 30 seats', {
      salt: 'x',
      literals: ['Fabrikam'],
    });
    expect(out).not.toContain('Fabrikam');
    expect(out).toContain('30 seats');
  });
});

describe('redactDeep', () => {
  it('redacts by property name even when the value looks innocuous', () => {
    const out = redactDeep({ login: 'jdoe', seats: 30 }, opts) as Record<string, unknown>;
    expect(out['login']).toMatch(/^redacted-[0-9a-f]{8}$/);
    expect(out['seats']).toBe(30);
  });

  // GitHub's billing usage names the repository a charge came from; a private repository's name
  // reached a committed fixture before this key was listed.
  it('redacts the repository a billing line names', () => {
    const out = redactDeep({ repositoryName: 'internal-app', quantity: 2 }, opts) as Record<
      string,
      unknown
    >;
    expect(out['repositoryName']).toMatch(/^redacted-[0-9a-f]{8}$/);
    expect(out['quantity']).toBe(2);
  });

  it('keeps numbers untouched — they are the point of the fixture', () => {
    const out = redactDeep({ total_active_users: 412, cost: 1.23 }, opts) as Record<string, number>;
    expect(out).toEqual({ total_active_users: 412, cost: 1.23 });
  });

  it('recurses through arrays and nested objects', () => {
    const out = redactDeep({ seats: [{ assignee: 'jdoe' }] }, opts) as {
      seats: { assignee: string }[];
    };
    expect(out.seats[0]?.assignee).toMatch(/^redacted-/);
  });

  // GitHub's report endpoints hand back pre-signed URLs; the query string is a live credential
  // that would otherwise sit in a committed fixture until it expired.
  it('strips the signature from pre-signed download URLs', () => {
    const out = redactDeep(
      { download_url: 'https://objects.githubusercontent.com/report.ndjson?token=SECRET&sig=abc' },
      opts,
    ) as Record<string, string>;
    expect(out['download_url']).not.toContain('SECRET');
    expect(out['download_url']).toContain('<redacted-signature>');
  });

  it('handles null and undefined without throwing', () => {
    expect(redactDeep({ a: null, b: undefined }, opts)).toEqual({ a: null, b: undefined });
  });
});

describe('findLeaks', () => {
  it('reports a real GUID', () => {
    const leaks = findLeaks({ id: '1b2e3c4d-5f60-4a7b-8c9d-0e1f2a3b4c5d' });
    expect(leaks).toHaveLength(1);
    expect(leaks[0]?.kind).toBe('guid');
  });

  it('reports a real address', () => {
    expect(findLeaks({ mail: 'jdoe@fabrikam.com' })[0]?.kind).toBe('email');
  });

  it('reports a real Teams thread id, and only once on unq.gbl.spaces', () => {
    expect(findLeaks({ t: '19:fakeThread123@thread.v2' })[0]?.kind).toBe('thread');
    expect(findLeaks({ t: '19:fake_thread@unq.gbl.spaces' })).toEqual([
      { kind: 'thread', value: '19:fake_thread@unq.gbl.spaces' },
    ]);
  });

  it('accepts a synthetic thread id', () => {
    expect(findLeaks({ t: '19:redacted-0123456789abcdef@thread.v2' })).toEqual([]);
  });

  it('accepts a fully redacted payload', () => {
    const payload = {
      id: '1b2e3c4d-5f60-4a7b-8c9d-0e1f2a3b4c5d',
      mail: 'jdoe@fabrikam.com',
      seats: 30,
    };
    expect(findLeaks(redactDeep(payload, opts))).toEqual([]);
  });

  it('accepts synthetic identifiers as clean', () => {
    expect(
      findLeaks({
        id: 'feedface-1234-5678-9abc-def012345678',
        mail: 'user-deadbeef@example.invalid',
      }),
    ).toEqual([]);
  });
});

describe('an identifying value does not survive elsewhere in the payload', () => {
  // The real leak this guards: GitHub embeds the login in eight URL paths per user, so redacting
  // the `login` field alone left the identifier eleven times over in a fixture that passed every
  // check. findLeaks() scans for GUIDs and emails; a login in a URL path is neither, so nothing
  // caught it.
  const seat = {
    assignee: {
      login: 'octodev',
      id: 5551234,
      url: 'https://api.example.ghe.com/users/octodev',
      html_url: 'https://example.ghe.com/octodev',
      followers_url: 'https://api.example.ghe.com/users/octodev/followers',
      avatar_url: 'https://example.ghe.com/avatars/u/5551234?v=4',
    },
    last_activity_at: '2026-08-14T09:29:58+02:00',
  };

  it('scrubs the login from every URL that embeds it', () => {
    const out = JSON.stringify(redactDeep(seat, { salt: 's' }));
    expect(out).not.toContain('octodev');
  });

  it('maps the field and the URLs to the same pseudonym, so joins survive', () => {
    const out = redactDeep(seat, { salt: 's' }) as { assignee: Record<string, string> };
    expect(out.assignee['url']).toContain(out.assignee['login']);
  });

  it('scrubs numeric identifiers, which no pattern check can recognise', () => {
    const out = JSON.stringify(redactDeep(seat, { salt: 's' }));
    expect(out).not.toContain('5551234');
  });

  it('leaves non-identifying values alone', () => {
    const out = redactDeep(seat, { salt: 's' }) as Record<string, string>;
    expect(out['last_activity_at']).toBe('2026-08-14T09:29:58+02:00');
  });
});

describe('values that only their column identifies', () => {
  // The leak this guards: CSV has no property names to key on, so `captureCsvFixture` takes the
  // sensitive columns by name — and then routed them through `redactString`, which only rewrites
  // what a pattern can find. A person's name is neither an email nor a GUID, so fifty-one real
  // ones reached a fixture. The tenant was concealing user details at the time, which masked it
  // until concealment was switched off and the names arrived in the clear.
  it('pseudonymizes a plain name, which no pattern can recognise', () => {
    const out = pseudonymize('Ada Lovelace', { salt: 's' });
    expect(out).not.toContain('Ada');
    expect(out).not.toContain('Lovelace');
  });

  it('keeps an address recognisable as an address', () => {
    expect(pseudonymize('ada@contoso.com', { salt: 's' })).toMatch(/@example\.invalid$/);
  });

  // Stable, or a fixture stops joining across files.
  it('maps the same input to the same fake', () => {
    expect(pseudonymize('Ada Lovelace', { salt: 's' })).toBe(
      pseudonymize('Ada Lovelace', { salt: 's' }),
    );
  });

  it('separates inputs that differ', () => {
    expect(pseudonymize('Ada Lovelace', { salt: 's' })).not.toBe(
      pseudonymize('Alan Turing', { salt: 's' }),
    );
  });
});
