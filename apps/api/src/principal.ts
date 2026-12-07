/**
 * Caller identity and what it is allowed to see.
 *
 * Static Web Apps authenticates the user and forwards the result as a base64 `x-ms-client-principal`
 * header. This module turns that into an access decision.
 *
 * The whole module fails **closed**: a missing header, malformed base64, invalid JSON or an
 * unrecognised role all resolve to no access. That direction matters more than it looks — the
 * alternative failure mode is a parse bug quietly granting `Panel.Admin` to an anonymous caller,
 * and per `docs/privacy.md` that means handing employee-level usage data to whoever asked.
 *
 * Enforcement lives here rather than only in `staticwebapp.config.json` because the route config
 * is a front door that anyone with portal access can edit, and from Phase 3 the API is also reached
 * through API Management as an MCP tool. As SWA managed functions it is not reachable around SWA,
 * which is what makes trusting this header sound — a separately hosted copy would need its own
 * authentication before this module could be trusted at all.
 */

export const ROLE_EXEC = 'Panel.Exec';
export const ROLE_ADMIN = 'Panel.Admin';

export interface ClientPrincipal {
  readonly identityProvider: string;
  readonly userId: string;
  readonly userDetails: string;
  readonly userRoles: readonly string[];
}

/**
 * What a caller may read.
 *
 *   none      — not authenticated, or holds neither panel role
 *   aggregate — Panel.Exec: totals, ratios and trends, but never a named individual
 *   full      — Panel.Admin: everything
 */
export type AccessLevel = 'none' | 'aggregate' | 'full';

/** Decode the SWA header. Returns null for anything it cannot fully trust. */
export function parseClientPrincipal(header: string | null | undefined): ClientPrincipal | null {
  if (!header) return null;

  try {
    const decoded = Buffer.from(header, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded) as Partial<ClientPrincipal>;

    if (typeof parsed.userId !== 'string' || !Array.isArray(parsed.userRoles)) return null;

    return {
      identityProvider: typeof parsed.identityProvider === 'string' ? parsed.identityProvider : '',
      userId: parsed.userId,
      userDetails: typeof parsed.userDetails === 'string' ? parsed.userDetails : '',
      userRoles: parsed.userRoles.filter((r): r is string => typeof r === 'string'),
    };
  } catch {
    return null;
  }
}

/**
 * Resolve the access level.
 *
 * `Panel.Admin` wins when a caller holds both, rather than the roles being additive in some other
 * order — a person granted both is being given the wider grant, and reading it as the narrower one
 * would silently hide data from someone entitled to it.
 */
export function accessLevelOf(principal: ClientPrincipal | null): AccessLevel {
  if (!principal) return 'none';
  if (principal.userRoles.includes(ROLE_ADMIN)) return 'full';
  if (principal.userRoles.includes(ROLE_EXEC)) return 'aggregate';
  return 'none';
}

/** Access level from a raw header, for handlers that never need the principal itself. */
export function accessFromHeader(header: string | null | undefined): AccessLevel {
  return accessLevelOf(parseClientPrincipal(header));
}

/**
 * A stable, non-identifying handle for the caller, safe to put in a log line.
 *
 * The SWA `userId` is an opaque per-tenant identifier rather than a UPN, so it correlates a
 * session without naming anyone. `userDetails` — which *is* the address — is never returned.
 */
export function auditHandle(principal: ClientPrincipal | null): string {
  return principal ? principal.userId : 'anonymous';
}
