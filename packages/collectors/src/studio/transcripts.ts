import { rowKey, type AgentInput, type FactValue } from '@aigov/core';

import type { InventoryEnvironment } from './inventory.js';

export const STUDIO_SURFACE_KEY = 3;
const COLLECTOR = 'studio-transcripts';

/**
 * Copilot Studio session volume, from the Dataverse `conversationtranscript` table.
 *
 * **The `content` column is never requested.** It holds the literal conversation — every prompt a
 * user typed and every response the agent gave. The `$select` below is not an optimisation; it is
 * the enforcement point for `docs/privacy.md` rule 1, and the reason the Dataverse credential is
 * the most sensitive one in the permissions matrix. A collector that fetched `content` and then
 * discarded it would still have transported it through logs, memory dumps and HTTP traces.
 *
 * Because content is off limits, two measures in PLAN.md §5.5 cannot be computed here:
 *
 *   - the **abandonment proxy** (sessions with fewer than two user turns), and
 *   - the **resolution proxy** (sessions with no escalation or fallback topic hit),
 *
 * both of which require reading the turns. They are deliberately not implemented rather than
 * approximated from something else, because a plausible-looking wrong number is worse than an
 * absent one in a governance tool. Promoting them is a decision about the privacy rule, not a
 * missing piece of parsing — see `docs/privacy.md`.
 *
 * What session counts *do* support without any content: volume per agent per day, credits per
 * session (§5.5), and zombie-agent detection — agents burning credits with zero sessions (§5.7).
 */

/** Fields requested from `conversationtranscript`. Deliberately excludes `content`. */
export const TRANSCRIPT_SELECT = [
  'conversationtranscriptid',
  'createdon',
  'conversationstarttime',
  'schematype',
  '_bot_conversationtranscriptid_value',
] as const;

export interface TranscriptRecord {
  readonly conversationtranscriptid?: string;
  readonly createdon?: string;
  readonly conversationstarttime?: string | null;
  readonly schematype?: string | null;
  readonly [key: string]: unknown;
}

export interface SessionRecord {
  readonly transcriptId: string;
  readonly botId: string;
  readonly startedAt: string;
  readonly dateKey: number;
}

/**
 * Candidate spellings for the bot lookup.
 *
 * Dataverse exposes lookups as `_<schemaname>_value`, and the transcript-to-bot relationship has
 * been published under more than one schema name across Copilot Studio versions.
 */
const BOT_LOOKUP_KEYS = [
  '_bot_conversationtranscriptid_value',
  '_botid_value',
  '_parentbotid_value',
  '_bot_id_value',
] as const;

export function botIdOf(record: TranscriptRecord): string | null {
  for (const key of BOT_LOOKUP_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

/** `2026-08-14T10:22:31Z` -> `20260814`, in UTC. */
export function timestampToDateKey(iso: string): number {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`Unparseable transcript timestamp: ${iso}`);
  return d.getUTCFullYear() * 10_000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

/**
 * Normalize raw transcript records into sessions.
 *
 * Records with no resolvable bot are skipped: attributing a session to an unknown agent would put
 * it at the wrong grain, and the §5.5 "credits per session" ratio would then divide real credits
 * by an inflated session count.
 *
 * `conversationstarttime` is preferred over `createdon` because a transcript row is written when
 * the conversation *ends*; a session spanning midnight would otherwise be counted on the wrong day.
 */
export function parseTranscripts(records: readonly TranscriptRecord[]): SessionRecord[] {
  const sessions: SessionRecord[] = [];

  for (const record of records) {
    const botId = botIdOf(record);
    const transcriptId = record.conversationtranscriptid;
    if (!botId || !transcriptId) continue;

    const startedAt = record.conversationstarttime ?? record.createdon;
    if (!startedAt) continue;

    sessions.push({
      transcriptId,
      botId,
      startedAt,
      dateKey: timestampToDateKey(startedAt),
    });
  }

  return sessions;
}

/** The high-water mark to persist: the newest `createdon` actually seen, not the run time. */
export function newestCreatedOn(records: readonly TranscriptRecord[]): string | null {
  let newest: string | null = null;
  for (const record of records) {
    const created = record.createdon;
    if (typeof created === 'string' && (newest === null || created > newest)) newest = created;
  }
  return newest;
}

/** Agents referenced by a batch of sessions, for the DimAgent upsert. */
export function agentsFromSessions(
  sessions: readonly SessionRecord[],
  environment: InventoryEnvironment,
): AgentInput[] {
  return [...new Set(sessions.map((s) => s.botId))].map((agentId) => ({
    agentId,
    environment: environment.displayName,
    environmentId: environment.environmentId,
    envClass: environment.envClass,
    source: 'Dataverse' as const,
  }));
}

/**
 * Build agent-grain session counts.
 *
 * One row per agent per day carrying the session count, rather than one row per session. The
 * panel never asks "which session" — it asks how many, per agent, per day — and a row per session
 * would grow the fact table by three orders of magnitude for a number that is always aggregated
 * before it is displayed.
 */
export function sessionFacts(
  sessions: readonly SessionRecord[],
  agentKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const counts = new Map<string, { botId: string; dateKey: number; count: number }>();

  for (const session of sessions) {
    const key = `${session.botId}|${session.dateKey}`;
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, { botId: session.botId, dateKey: session.dateKey, count: 1 });
    }
  }

  const facts: Record<string, FactValue>[] = [];

  for (const { botId, dateKey, count } of counts.values()) {
    const agentKey = agentKeys.get(botId);
    if (agentKey === undefined) continue;

    facts.push({
      RowKey: rowKey('FactConsumption', 'CopilotStudio', dateKey, 'agent', botId, 'session'),
      DateKey: dateKey,
      SurfaceKey: STUDIO_SURFACE_KEY,
      PrincipalKey: null,
      AgentKey: agentKey,
      Grain: 'agent',
      Unit: 'session',
      Quantity: count,
      Cost: null,
      Currency: null,
      CostEur: null,
      CostSource: 'computed',
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }

  return facts;
}
