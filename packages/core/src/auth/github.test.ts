import { describe, expect, it } from 'vitest';

import { assertTokenSeparation, parseScopes } from './github.js';

describe('parseScopes', () => {
  it('splits a classic PAT scope header', () => {
    expect(parseScopes('read:org, manage_billing:copilot')).toEqual([
      'read:org',
      'manage_billing:copilot',
    ]);
  });

  // Fine-grained PATs do not send the header at all — that absence is the healthy case.
  it('treats a missing header as no scopes', () => {
    expect(parseScopes(null)).toEqual([]);
    expect(parseScopes('')).toEqual([]);
  });
});

describe('assertTokenSeparation', () => {
  it('accepts a fine-grained metrics token beside a classic billing token', () => {
    expect(() => assertTokenSeparation([], ['manage_billing:copilot'], false)).not.toThrow();
  });

  it('refuses when both variables hold the same value', () => {
    expect(() =>
      assertTokenSeparation(['manage_billing:copilot'], ['manage_billing:copilot'], true),
    ).toThrow(/two different tokens/);
  });

  // The god-token this whole split exists to prevent: one credential that reads org membership,
  // reads Copilot usage, and modifies billing.
  it('refuses a metrics token that can also touch billing', () => {
    expect(() =>
      assertTokenSeparation(
        ['read:org', 'manage_billing:copilot'],
        ['manage_billing:copilot'],
        false,
      ),
    ).toThrow(/must not be able to touch billing/);
  });

  it('refuses a billing token that lacks the billing scope', () => {
    expect(() => assertTokenSeparation([], ['read:org'], false)).toThrow(/missing/);
  });

  it('names the offending environment variable so the fix is obvious', () => {
    expect(() =>
      assertTokenSeparation(['manage_billing:copilot'], ['manage_billing:copilot'], false),
    ).toThrow(/AIGOV_GITHUB_METRICS_PAT/);
  });
});
