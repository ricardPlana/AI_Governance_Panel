import { describe, expect, it } from 'vitest';

import { odataPages, selectGraphCredential, type TokenClient } from './entra.js';

/** A TokenClient backed by canned responses, so pagination is testable without a tenant. */
function fakeApi(pages: Record<string, unknown>): TokenClient {
  return {
    baseUrl: 'https://graph.test',
    request: async (path: string) => {
      const body = pages[path];
      if (body === undefined) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  };
}

describe('odataPages', () => {
  it('follows @odata.nextLink to the end', async () => {
    const api = fakeApi({
      '/first': { value: [1, 2], '@odata.nextLink': '/second' },
      '/second': { value: [3], '@odata.nextLink': '/third' },
      '/third': { value: [4] },
    });

    const seen: number[] = [];
    for await (const page of odataPages<number>(api, '/first')) seen.push(...page);
    expect(seen).toEqual([1, 2, 3, 4]);
  });

  // Forgetting to follow the link truncates silently rather than failing, which surfaces months
  // later as an unexplained dip in a chart.
  it('yields every page, not just the first', async () => {
    const api = fakeApi({
      '/p1': { value: ['a'], '@odata.nextLink': '/p2' },
      '/p2': { value: ['b'] },
    });
    const pages: string[][] = [];
    for await (const page of odataPages<string>(api, '/p1')) pages.push(page);
    expect(pages).toHaveLength(2);
  });

  it('handles a single page with no link', async () => {
    const api = fakeApi({ '/only': { value: ['x'] } });
    const pages: string[][] = [];
    for await (const page of odataPages<string>(api, '/only')) pages.push(page);
    expect(pages).toEqual([['x']]);
  });

  it('treats a missing value array as an empty page', async () => {
    const api = fakeApi({ '/empty': {} });
    const pages: unknown[][] = [];
    for await (const page of odataPages(api, '/empty')) pages.push(page);
    expect(pages).toEqual([[]]);
  });

  // Dataverse honours `Prefer` per request, so a header sent only with the first page would drop
  // the owner's display name from every page after it.
  it('sends the same request options with every page', async () => {
    const seen: (string | null)[] = [];
    const api: TokenClient = {
      baseUrl: 'https://dv.test',
      request: async (path: string, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get('prefer'));
        const body = path === '/p1' ? { value: [1], '@odata.nextLink': '/p2' } : { value: [2] };
        return new Response(JSON.stringify(body), { status: 200 });
      },
    };
    const init = { headers: { prefer: 'odata.include-annotations="*"' } };
    for await (const _page of odataPages(api, '/p1', init)) {
      /* drain */
    }
    expect(seen).toEqual(['odata.include-annotations="*"', 'odata.include-annotations="*"']);
  });

  it('throws on an HTTP error rather than ending the walk quietly', async () => {
    const api = fakeApi({ '/first': { value: [1], '@odata.nextLink': '/missing' } });
    const walk = async () => {
      for await (const _page of odataPages(api, '/first')) {
        /* drain */
      }
    };
    await expect(walk()).rejects.toThrow(/HTTP 404/);
  });
});

describe('selectGraphCredential', () => {
  const app = 'app-client-id';
  const identity = 'identity-client-id';

  it('prefers a certificate, then a secret, over everything else', () => {
    const all = { clientId: app, clientSecret: 's', federatedIdentityClientId: identity };
    expect(selectGraphCredential({ ...all, certPath: 'c.pem' })).toBe('certificate');
    expect(selectGraphCredential(all)).toBe('secret');
  });

  it('uses the app through the managed identity when both are named', () => {
    expect(selectGraphCredential({ clientId: app, federatedIdentityClientId: identity })).toBe(
      'federated',
    );
  });

  it('treats a lone client id as a managed identity, as before', () => {
    expect(selectGraphCredential({ clientId: identity })).toBe('managed-identity');
  });

  it('falls back to the default chain with no client id', () => {
    expect(selectGraphCredential({})).toBe('default');
    expect(selectGraphCredential({ federatedIdentityClientId: identity })).toBe('default');
  });
});
