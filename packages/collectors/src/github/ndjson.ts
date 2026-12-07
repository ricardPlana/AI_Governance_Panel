import { rowKey, type FactValue } from '@aigov/core';

import { GITHUB_SURFACE_KEY } from './seats.js';

const COLLECTOR = 'github-reports';

/**
 * A row of the organization-1-day report. Only the fields the panel consumes are declared;
 * the report carries considerably more.
 */
export interface UserDayRow {
  readonly user_id: number | string;
  readonly user_login?: string;
  readonly day: string;
  readonly code_suggestions?: number;
  readonly code_acceptances?: number;
  readonly chat_interactions?: number;
  readonly pr_summaries_created?: number;
}

/**
 * Parse newline-delimited JSON.
 *
 * Blank lines are skipped; a malformed line throws with its line number rather than being
 * dropped. Silently skipping bad lines is tempting for a streaming format and wrong here — a
 * partial report would look like a genuine dip in usage rather than a parse failure.
 */
export function parseNdjson<T>(text: string): T[] {
  const rows: T[] = [];
  const lines = text.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim();
    if (!line) continue;
    try {
      rows.push(JSON.parse(line) as T);
    } catch (error) {
      throw new Error(
        `Malformed NDJSON at line ${i + 1}: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
  return rows;
}

/** `2026-08-14` -> `20260814`. */
export function dayToDateKey(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) throw new Error(`Unparseable report day: ${day}`);
  return y * 10_000 + m * 100 + d;
}

/**
 * Build per-user `panel.FactAdoption` rows from a daily report.
 *
 * These are the rows that make the panel's primary purpose possible — usage attributed to a named
 * individual. They coexist with the tenant-grain rows from the metrics endpoint for the same days;
 * the `Grain` column is what keeps the two from being summed together.
 */
export function userDayAdoptionFacts(
  rows: readonly UserDayRow[],
  principalKeys: ReadonlyMap<string, number>,
  org: string,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    const principalId = String(row.user_id);
    const principalKey = principalKeys.get(principalId);
    if (principalKey === undefined) continue;

    const dateKey = dayToDateKey(row.day);
    const suggestions = row.code_suggestions ?? 0;
    const acceptances = row.code_acceptances ?? 0;
    const chats = row.chat_interactions ?? 0;

    facts.push({
      RowKey: rowKey('FactAdoption', 'GitHubCopilot', dateKey, 'principal', org, principalId),
      DateKey: dateKey,
      SurfaceKey: GITHUB_SURFACE_KEY,
      PrincipalKey: principalKey,
      Grain: 'principal',
      Scope: org,
      ActiveFlag: suggestions + acceptances + chats > 0,
      FeatureBreakdownJson: JSON.stringify({
        suggestions,
        acceptances,
        chats,
        prSummaries: row.pr_summaries_created ?? 0,
      }),
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }

  return facts;
}

/** Principals referenced by a report, for the dimension upsert. */
export function principalsFromReport(
  rows: readonly UserDayRow[],
): { principalId: string; displayName: string | null }[] {
  const seen = new Map<string, string | null>();
  for (const row of rows) {
    const id = String(row.user_id);
    if (!seen.has(id)) seen.set(id, row.user_login ?? null);
  }
  return [...seen].map(([principalId, displayName]) => ({ principalId, displayName }));
}
