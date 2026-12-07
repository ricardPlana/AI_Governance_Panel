import { logger } from '@aigov/core';

import type { ApiResponse } from './handlers.js';
import { ROLE_ADMIN, ROLE_EXEC } from './principal.js';

/**
 * `POST /api/auth/roles` — the Static Web Apps `rolesSource` function.
 *
 * After each sign-in through the custom Entra registration, Static Web Apps posts the signed-in
 * user's claims here and puts whatever roles come back into `x-ms-client-principal` for the rest of
 * the session. Roles are assigned in Entra — enterprise application → Users and groups — and arrive
 * in the token's `roles` claim; this function only passes the panel's two roles through.
 *
 * Static Web Apps documents that once a function is the `rolesSource`, it is no longer reachable by
 * external HTTP requests. The function does not rely on that: a forged body can at most make it
 * echo roles back, and its answer only means something when Static Web Apps itself asked.
 *
 * It fails **closed**, like `principal.ts`. Another tenant, another provider, a missing tenant
 * setting or a malformed body all yield no roles — which lands the person on `forbidden.html`
 * rather than an error page.
 */

const PANEL_ROLES: ReadonlySet<string> = new Set([ROLE_EXEC, ROLE_ADMIN]);

// v2.0 tokens use the short names; v1.0 tokens and some App Service mappings use the long ones.
const TENANT_CLAIMS: ReadonlySet<string> = new Set([
  'tid',
  'http://schemas.microsoft.com/identity/claims/tenantid',
]);
const ROLE_CLAIMS: ReadonlySet<string> = new Set([
  'roles',
  'role',
  'http://schemas.microsoft.com/ws/2008/06/identity/claims/role',
]);

interface Claim {
  readonly typ: string;
  readonly val: string;
}

function claimsOf(body: unknown): Claim[] | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const { identityProvider, claims } = body as { identityProvider?: unknown; claims?: unknown };
  if (identityProvider !== 'aad' || !Array.isArray(claims)) return null;
  return claims.filter(
    (c): c is Claim =>
      typeof c === 'object' &&
      c !== null &&
      typeof (c as Claim).typ === 'string' &&
      typeof (c as Claim).val === 'string',
  );
}

/** A role claim is one value per entry, but tolerate several packed into a JSON array. */
function roleValues(val: string): string[] {
  if (!val.startsWith('[')) return [val];
  try {
    const parsed: unknown = JSON.parse(val);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** The panel roles this sign-in is entitled to; empty unless everything checks out. */
export function rolesFromSignIn(body: unknown, expectedTenantId: string | undefined): string[] {
  if (!expectedTenantId) return [];
  const claims = claimsOf(body);
  if (!claims) return [];

  const tenant = claims.find((c) => TENANT_CLAIMS.has(c.typ))?.val;
  if (!tenant || tenant.toLowerCase() !== expectedTenantId.toLowerCase()) return [];

  const roles = new Set<string>();
  for (const claim of claims) {
    if (!ROLE_CLAIMS.has(claim.typ)) continue;
    for (const value of roleValues(claim.val)) {
      if (PANEL_ROLES.has(value)) roles.add(value);
    }
  }
  return [...roles];
}

export function handleRolesSource(
  body: unknown,
  expectedTenantId: string | undefined,
): ApiResponse {
  if (!expectedTenantId) {
    logger.warn('rolesSource: AIGOV_TENANT_ID is not set, so every sign-in gets no role');
  }
  const roles = rolesFromSignIn(body, expectedTenantId);
  // Which roles, never who: the caller's identifiers stay out of the log (CLAUDE.md).
  logger.info('rolesSource: sign-in resolved', { roles: roles.length ? roles.join(',') : 'none' });
  return { status: 200, jsonBody: { roles } };
}
