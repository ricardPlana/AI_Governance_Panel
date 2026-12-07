import { describe, expect, it } from 'vitest';

import { ROLE_ADMIN, ROLE_EXEC } from './principal.js';
import { handleRolesSource, rolesFromSignIn } from './rolesSource.js';

const TENANT = '00000000-0000-0000-0000-00000000aaaa';
const OTHER_TENANT = '00000000-0000-0000-0000-00000000bbbb';

function signIn(claims: { typ: string; val: string }[], identityProvider = 'aad'): unknown {
  return {
    identityProvider,
    userId: 'opaque-id',
    userDetails: 'someone@example.invalid',
    claims,
  };
}

const tid = (val: string) => ({ typ: 'tid', val });
const role = (val: string) => ({ typ: 'roles', val });

describe('rolesFromSignIn', () => {
  it('returns the panel roles assigned in Entra', () => {
    expect(rolesFromSignIn(signIn([tid(TENANT), role(ROLE_EXEC)]), TENANT)).toEqual([ROLE_EXEC]);
    expect(rolesFromSignIn(signIn([tid(TENANT), role(ROLE_ADMIN)]), TENANT)).toEqual([ROLE_ADMIN]);
  });

  it('returns both when both are assigned, and lets the API pick the wider one', () => {
    const roles = rolesFromSignIn(signIn([tid(TENANT), role(ROLE_EXEC), role(ROLE_ADMIN)]), TENANT);
    expect([...roles].sort()).toEqual([ROLE_ADMIN, ROLE_EXEC].sort());
  });

  it('accepts the long claim names a v1 token uses', () => {
    const claims = [
      { typ: 'http://schemas.microsoft.com/identity/claims/tenantid', val: TENANT },
      { typ: 'http://schemas.microsoft.com/ws/2008/06/identity/claims/role', val: ROLE_ADMIN },
    ];
    expect(rolesFromSignIn(signIn(claims), TENANT)).toEqual([ROLE_ADMIN]);
  });

  it('accepts roles packed into one claim as a JSON array', () => {
    const claims = [tid(TENANT), role(JSON.stringify([ROLE_EXEC, ROLE_ADMIN]))];
    expect(rolesFromSignIn(signIn(claims), TENANT)).toHaveLength(2);
  });

  it('drops roles that are not the panel roles', () => {
    const claims = [tid(TENANT), role('Global.Admin'), role('panel.admin'), role(ROLE_EXEC)];
    expect(rolesFromSignIn(signIn(claims), TENANT)).toEqual([ROLE_EXEC]);
  });

  it('grants nothing to an account of another tenant', () => {
    expect(rolesFromSignIn(signIn([tid(OTHER_TENANT), role(ROLE_ADMIN)]), TENANT)).toEqual([]);
  });

  it('grants nothing when the token carries no tenant', () => {
    expect(rolesFromSignIn(signIn([role(ROLE_ADMIN)]), TENANT)).toEqual([]);
  });

  it('grants nothing when the expected tenant is not configured', () => {
    expect(rolesFromSignIn(signIn([tid(TENANT), role(ROLE_ADMIN)]), undefined)).toEqual([]);
    expect(rolesFromSignIn(signIn([tid(TENANT), role(ROLE_ADMIN)]), '')).toEqual([]);
  });

  it('grants nothing to another identity provider', () => {
    expect(rolesFromSignIn(signIn([tid(TENANT), role(ROLE_ADMIN)], 'github'), TENANT)).toEqual([]);
  });

  it('compares the tenant case-insensitively', () => {
    expect(rolesFromSignIn(signIn([tid(TENANT.toUpperCase()), role(ROLE_EXEC)]), TENANT)).toEqual([
      ROLE_EXEC,
    ]);
  });

  it.each([null, undefined, 'text', 42, [], {}, { identityProvider: 'aad', claims: 'x' }])(
    'grants nothing for a malformed body (%j)',
    (body) => {
      expect(rolesFromSignIn(body, TENANT)).toEqual([]);
    },
  );

  it('ignores malformed claim entries rather than failing the sign-in', () => {
    const claims = [null, { typ: 'roles' }, { val: ROLE_ADMIN }, tid(TENANT), role(ROLE_EXEC)];
    const body = { identityProvider: 'aad', claims };
    expect(rolesFromSignIn(body, TENANT)).toEqual([ROLE_EXEC]);
  });
});

describe('handleRolesSource', () => {
  it('answers 200 with the roles, in the shape Static Web Apps expects', () => {
    const response = handleRolesSource(signIn([tid(TENANT), role(ROLE_ADMIN)]), TENANT);
    expect(response).toEqual({ status: 200, jsonBody: { roles: [ROLE_ADMIN] } });
  });

  it('answers 200 with no roles, never an error, for an unentitled sign-in', () => {
    // An error status would surface as a failed sign-in page; an empty list lands the person on
    // forbidden.html, which tells them what is going on.
    expect(handleRolesSource(undefined, TENANT)).toEqual({ status: 200, jsonBody: { roles: [] } });
  });
});
