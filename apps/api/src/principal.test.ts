import { describe, expect, it } from 'vitest';

import {
  ROLE_ADMIN,
  ROLE_EXEC,
  accessFromHeader,
  accessLevelOf,
  auditHandle,
  parseClientPrincipal,
} from './principal.js';

function header(principal: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(principal), 'utf8').toString('base64');
}

const ADMIN = header({
  identityProvider: 'aad',
  userId: 'abc123',
  userDetails: 'someone@example.invalid',
  userRoles: ['authenticated', ROLE_ADMIN],
});

const EXEC = header({
  identityProvider: 'aad',
  userId: 'def456',
  userDetails: 'exec@example.invalid',
  userRoles: ['authenticated', ROLE_EXEC],
});

describe('parseClientPrincipal', () => {
  it('decodes the Static Web Apps header', () => {
    const principal = parseClientPrincipal(ADMIN);
    expect(principal?.userId).toBe('abc123');
    expect(principal?.userRoles).toContain(ROLE_ADMIN);
  });

  // Every malformed input resolves to no access. The alternative failure mode is a parse bug
  // granting Panel.Admin to an anonymous caller, which per docs/privacy.md means handing
  // employee-level usage data to whoever asked.
  it('fails closed on anything it cannot fully trust', () => {
    expect(parseClientPrincipal(null)).toBeNull();
    expect(parseClientPrincipal(undefined)).toBeNull();
    expect(parseClientPrincipal('')).toBeNull();
    expect(parseClientPrincipal('not base64 at all !!!')).toBeNull();
    expect(parseClientPrincipal(Buffer.from('not json', 'utf8').toString('base64'))).toBeNull();
  });

  it('rejects a principal with no userId or no roles array', () => {
    expect(parseClientPrincipal(header({ userRoles: ['Panel.Admin'] }))).toBeNull();
    expect(parseClientPrincipal(header({ userId: 'x', userRoles: 'Panel.Admin' }))).toBeNull();
  });

  it('discards non-string entries in the roles array', () => {
    const principal = parseClientPrincipal(
      header({ userId: 'x', userRoles: ['Panel.Exec', 42, null] }),
    );
    expect(principal?.userRoles).toEqual(['Panel.Exec']);
  });
});

describe('accessLevelOf', () => {
  it('maps the two panel roles', () => {
    expect(accessFromHeader(ADMIN)).toBe('full');
    expect(accessFromHeader(EXEC)).toBe('aggregate');
  });

  it('grants nothing to an authenticated user with no panel role', () => {
    expect(accessFromHeader(header({ userId: 'x', userRoles: ['authenticated'] }))).toBe('none');
  });

  it('grants nothing to an anonymous caller', () => {
    expect(accessFromHeader(null)).toBe('none');
    expect(accessLevelOf(null)).toBe('none');
  });

  // Someone granted both roles is being given the wider grant; reading it as the narrower one
  // would silently hide data from a person entitled to it.
  it('takes the wider grant when a caller holds both roles', () => {
    expect(accessFromHeader(header({ userId: 'x', userRoles: [ROLE_EXEC, ROLE_ADMIN] }))).toBe(
      'full',
    );
  });

  it('is not fooled by a role that merely looks similar', () => {
    expect(accessFromHeader(header({ userId: 'x', userRoles: ['Panel.Administrator'] }))).toBe(
      'none',
    );
    expect(accessFromHeader(header({ userId: 'x', userRoles: ['panel.admin'] }))).toBe('none');
  });
});

describe('auditHandle', () => {
  // The SWA userId is an opaque per-tenant identifier, so it correlates a session without naming
  // anyone. userDetails — which IS the address — is never returned.
  it('returns the opaque user id, never the address', () => {
    const principal = parseClientPrincipal(ADMIN);
    expect(auditHandle(principal)).toBe('abc123');
    expect(auditHandle(principal)).not.toContain('@');
  });

  it('names an anonymous caller without inventing an identity', () => {
    expect(auditHandle(null)).toBe('anonymous');
  });
});
