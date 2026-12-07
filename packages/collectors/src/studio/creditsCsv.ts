import { createHash } from 'node:crypto';

import { cell, parseCsv, resolveColumns, rowKey, type FactValue } from '@aigov/core';

import { STUDIO_SURFACE_KEY } from './transcripts.js';

const COLLECTOR = 'studio-credits-csv';

/**
 * Copilot Studio credit consumption, ingested from a manually downloaded PPAC report.
 *
 * This is the gap that justifies the whole project (PLAN.md §2.3): Copilot Studio ships **no
 * consumption API at all**, and the token-to-credit conversion is not published. Agent-level
 * credit figures exist only in Power Platform Admin Center, as a download. The monthly SOP lives
 * in `docs/setup.md`.
 *
 * The export is therefore the most fragile input in the estate — a human clicks a button in a UI
 * that Microsoft reshapes without notice. Column matching is tolerant of spelling and order, but
 * a file whose required columns cannot be found fails loudly. Importing zeroes would render as a
 * collapse in agent activity, which is exactly the sort of plausible wrong number a governance
 * tool must not produce.
 *
 * PLAN.md §10 flags this as a kill condition: if PPAC ships a consumption API at Ignite, this
 * ingester is replaced by an API client and the SOP disappears.
 */

const COLUMN_ALIASES: Readonly<Record<string, readonly string[]>> = {
  period: ['date', 'usagedate', 'day', 'month', 'billingperiod', 'period'],
  environment: ['environment', 'environmentname', 'environmentdisplayname'],
  agentId: ['agentid', 'copilotid', 'botid', 'schemaname'],
  agentName: ['agent', 'agentname', 'copilot', 'copilotname', 'name'],
  credits: [
    'credits',
    'creditsconsumed',
    'messages',
    'messagesconsumed',
    'consumption',
    'quantity',
  ],
  harness: ['harness', 'capacitytype', 'consumptiontype', 'meter'],
};

export interface CreditRow {
  readonly dateKey: number;
  readonly environment: string | null;
  /** The agent's Dataverse id when the export carries one, otherwise its name. */
  readonly agentId: string;
  readonly agentName: string | null;
  readonly credits: number;
  readonly harness: string | null;
}

/**
 * Normalize a period cell to a date key.
 *
 * PPAC exports have appeared both daily (`2026-08-13`) and monthly (`2026-08`, `August 2026`).
 * A month collapses to its first day so it lands on a real `DimDate` row — and so that a monthly
 * figure never masquerades as a daily one in a 90-day trend.
 */
export function periodToDateKey(period: string): number | null {
  const trimmed = period.trim();

  const iso = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(trimmed);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = iso[3] ? Number(iso[3]) : 1;
    return year * 10_000 + month * 100 + day;
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return (
      parsed.getUTCFullYear() * 10_000 + (parsed.getUTCMonth() + 1) * 100 + parsed.getUTCDate()
    );
  }

  return null;
}

/** Strip thousands separators before parsing — PPAC exports localised numbers. */
export function parseCredits(raw: string | null): number | null {
  if (raw === null) return null;
  const cleaned = raw.replace(/[\s\u00A0\u202F]/g, '').replace(/,(?=\d{3}\b)/g, '');
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

export function parseCreditsCsv(text: string): CreditRow[] {
  const table = parseCsv(text);
  const columns = resolveColumns(table, COLUMN_ALIASES, ['period', 'credits']);

  const rows: CreditRow[] = [];

  for (const line of table.rows) {
    const dateKey = periodToDateKey(cell(line, columns, 'period') ?? '');
    const credits = parseCredits(cell(line, columns, 'credits'));
    if (dateKey === null || credits === null) continue;

    const agentId = cell(line, columns, 'agentId');
    const agentName = cell(line, columns, 'agentName');
    // Without an id column the agent name is the only handle the export offers. That makes the
    // join to Dataverse inventory name-based and therefore rename-fragile — recorded in
    // docs/setup.md rather than silently papered over.
    const handle = agentId ?? agentName;
    if (!handle) continue;

    rows.push({
      dateKey,
      environment: cell(line, columns, 'environment'),
      agentId: handle,
      agentName,
      credits,
      harness: cell(line, columns, 'harness'),
    });
  }

  return rows;
}

/** Content hash used as the `fileHash` watermark, so the same export is never ingested twice. */
export function fileHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function agentsFromCredits(
  rows: readonly CreditRow[],
): { agentId: string; name: string | null; environment: string | null; source: 'Dataverse' }[] {
  const seen = new Map<string, CreditRow>();
  for (const row of rows) if (!seen.has(row.agentId)) seen.set(row.agentId, row);

  return [...seen.values()].map((row) => ({
    agentId: row.agentId,
    name: row.agentName,
    environment: row.environment,
    source: 'Dataverse' as const,
  }));
}

/**
 * Build agent-grain credit rows.
 *
 * `Cost` is left null. Credits are prepaid capacity, and turning them into euros requires the
 * tenant's own purchase price from `DimUnitRate` — Microsoft publishes no per-credit rate that
 * survives contact with an enterprise agreement.
 *
 * The harness participates in the row key: the same agent on the same day legitimately consumes
 * credits through more than one harness (Copilot Chat, Standard, the GitHub Copilot harness), and
 * collapsing them would silently keep only the last one parsed.
 */
export function creditFacts(
  rows: readonly CreditRow[],
  agentKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    const agentKey = agentKeys.get(row.agentId);
    if (agentKey === undefined) continue;

    facts.push({
      RowKey: rowKey(
        'FactConsumption',
        'CopilotStudio',
        row.dateKey,
        'agent',
        row.agentId,
        'copilot_credit',
        row.harness,
      ),
      DateKey: row.dateKey,
      SurfaceKey: STUDIO_SURFACE_KEY,
      PrincipalKey: null,
      AgentKey: agentKey,
      Grain: 'agent',
      Unit: 'copilot_credit',
      Quantity: row.credits,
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
