import { createHash } from 'node:crypto';

import { rowKey, type FactValue } from '@aigov/core';

import { M365_SURFACE_KEY } from './usage.js';

/**
 * Copilot Credits per session, from the Copilot Cost Management Graph API (beta) — the parsing
 * half. `sessionsCollect.ts` does the fetching.
 *
 * `usageReports/userUsageDetails/{userId}/sessions` breaks one person's day into the sessions that
 * spent its credits: an id, the credits, and the first and last moment of activity. Probed live on
 * 2026-12-03: it answers back to the tenant's first credit, and a whole UTC day is a valid window
 * on the last day of a month too.
 *
 * **Sessions do not account for every credit.** Loaded for the whole history and compared with the
 * per-day totals: from August to November the sessions hold 99.6 to 99.9 % of each month's
 * credits, always short and never over; in July, the first month, they hold 38 %. Whatever reads
 * this table has to show the remainder as credits with no session, not leave it out.
 *
 * There is nothing here about what a session was for — no title, no project, no text. The times
 * are what later lets a session be matched to a Cowork project.
 */

export const SESSIONS_COLLECTOR = 'm365-copilot-sessions';
const UNIT = 'copilotCredit';

type Json = Record<string, unknown>;

export interface CreditSession {
  /** SHA-256 of the API's session id: groups a session's days without keeping the id itself. */
  readonly sessionHash: string;
  readonly credits: number;
  readonly firstActivityUtc: Date | null;
  readonly lastActivityUtc: Date | null;
}

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

const optDate = (v: unknown): Date | null => {
  if (typeof v !== 'string' || v === '') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

const earliest = (a: Date | null, b: Date | null): Date | null =>
  a === null ? b : b === null ? a : a <= b ? a : b;
const latest = (a: Date | null, b: Date | null): Date | null =>
  a === null ? b : b === null ? a : a >= b ? a : b;

/**
 * One person's sessions for one day.
 *
 * Two things are folded here. A record that comes back twice — the API warns that paging is not a
 * snapshot — counts once, keyed on the record's own `id`. Records that are different but belong to
 * the same session are added together, so a session is one row whatever the API splits it by.
 */
export function parseSessions(body: unknown): CreditSession[] {
  const value = (body as { value?: unknown } | null)?.value;
  const records = new Map<string, Json>();
  for (const row of Array.isArray(value) ? (value as Json[]) : []) {
    const unit = row['unit'];
    if (unit !== undefined && unit !== UNIT) {
      throw new Error(`Copilot Cost Management returned unit "${String(unit)}", expected ${UNIT}.`);
    }
    const session = String(row['sourceSessionId'] ?? row['id'] ?? '').trim();
    if (!session) continue;
    records.set(String(row['id'] ?? session), row);
  }

  const sessions = new Map<string, CreditSession>();
  for (const row of records.values()) {
    const credits = Number(row['consumedQuantity']);
    if (!Number.isFinite(credits)) {
      throw new Error(`Expected a number, got ${String(row['consumedQuantity'])}.`);
    }
    const sessionHash = sha256(
      String(row['sourceSessionId'] ?? row['id'])
        .trim()
        .toLowerCase(),
    );
    const seen = sessions.get(sessionHash);
    sessions.set(sessionHash, {
      sessionHash,
      credits: (seen?.credits ?? 0) + credits,
      firstActivityUtc: earliest(
        seen?.firstActivityUtc ?? null,
        optDate(row['firstActivityDateTime']),
      ),
      lastActivityUtc: latest(seen?.lastActivityUtc ?? null, optDate(row['lastActivityDateTime'])),
    });
  }
  return [...sessions.values()];
}

/** `panel.FactCopilotCreditSession` rows for one person's day. */
export function sessionFacts(
  day: Date,
  principalId: string,
  principalKey: number,
  sessions: readonly CreditSession[],
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const dateKey = Number(day.toISOString().slice(0, 10).replace(/-/g, ''));
  return sessions.map((s) => ({
    RowKey: rowKey(
      'FactCopilotCreditSession',
      'M365Copilot',
      dateKey,
      'principal',
      principalId,
      s.sessionHash,
    ),
    DateKey: dateKey,
    SurfaceKey: M365_SURFACE_KEY,
    PrincipalKey: principalKey,
    Grain: 'principal',
    SessionHash: s.sessionHash,
    Credits: s.credits,
    FirstActivityUtc: s.firstActivityUtc,
    LastActivityUtc: s.lastActivityUtc,
    Collector: SESSIONS_COLLECTOR,
    LoadedUtc: loadedUtc,
  }));
}

/**
 * Whether a person's day is worth asking sessions for. The usage records name everyone the day
 * touched; a row with no credits and no sessions has nothing to break down.
 */
export function hasSessions(user: { credits: number; sessions: number | null }): boolean {
  return user.credits > 0 || (user.sessions ?? 0) > 0;
}
