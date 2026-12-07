import { rowKey, type FactValue, type PrincipalInput } from '@aigov/core';

import type { CopilotSeat } from './types.js';

export const GITHUB_SURFACE_KEY = 1;
const COLLECTOR = 'github-seats';

export interface ParsedSeats {
  readonly principals: PrincipalInput[];
  /** One row per seat, carrying the snapshot date. */
  readonly licenses: {
    principalId: string;
    /** The organization the seat is held in. Two orgs mean two billable seats for one person. */
    org: string;
    dateKey: number;
    assigned: boolean;
    lastActivityDate: string | null;
  }[];
}

/** `2026-08-14T00:53:32-06:00` -> `20260814` in UTC. */
export function dateKeyOf(iso: string | Date): number {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) throw new Error(`Unparseable date: ${String(iso)}`);
  return d.getUTCFullYear() * 10_000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

/** `2026-08-14T00:53:32-06:00` -> `2026-08-14` in UTC, or null. */
export function utcDateOnly(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : (d.toISOString().split('T')[0] ?? null);
}

/**
 * Turn a seats payload into principals and licence rows.
 *
 * The seats endpoint is a **snapshot**: it exposes no time filter, so every run reads the current
 * state in full and stamps it with the run date. That is what makes "seats with no activity in 28
 * days" answerable later — the history is one we accumulate, not one GitHub provides.
 *
 * The principal id is the numeric account id rather than the login, because logins are mutable:
 * a rename would otherwise fork one person into two principals and quietly double the seat count.
 */
export function parseSeats(seats: readonly CopilotSeat[], asOf: Date, org: string): ParsedSeats {
  const dateKey = dateKeyOf(asOf);
  const principals: PrincipalInput[] = [];
  const licenses: ParsedSeats['licenses'] = [];

  for (const seat of seats) {
    const principalId = String(seat.assignee.id);
    principals.push({
      principalId,
      upn: null,
      displayName: seat.assignee.login,
      isPseudonymized: false,
    });
    licenses.push({
      principalId,
      org,
      dateKey,
      // A seat pending cancellation is still assigned and still billable until the date passes.
      assigned: true,
      lastActivityDate: utcDateOnly(seat.last_activity_at),
    });
  }

  return { principals, licenses };
}

/** Build `panel.FactLicense` rows once principal keys are known. */
export function licenseFacts(
  parsed: ParsedSeats,
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  return parsed.licenses.map((l) => {
    const principalKey = principalKeys.get(l.principalId);
    if (principalKey === undefined) {
      throw new Error(`No PrincipalKey for GitHub principal ${l.principalId}`);
    }
    return {
      // The org participates in the key. One person holding a seat in two organizations is two
      // billable seats, and without the org both rows collapse into one — understating spend.
      RowKey: rowKey('FactLicense', 'GitHubCopilot', l.dateKey, l.org, l.principalId),
      DateKey: l.dateKey,
      SurfaceKey: GITHUB_SURFACE_KEY,
      PrincipalKey: principalKey,
      Scope: l.org,
      Assigned: l.assigned,
      LastActivityDate: l.lastActivityDate,
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    };
  });
}
