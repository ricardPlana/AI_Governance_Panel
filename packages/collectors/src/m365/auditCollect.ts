import {
  addUtcDays,
  COLLECTORS,
  FACT_COPILOT_INTERACTION,
  FACT_COPILOT_TOOL,
  insertAuditQuery,
  openAuditQueries,
  planFetch,
  readCollectorState,
  recordFailure,
  recordSuccess,
  startOfUtcDay,
  updateAuditQuery,
  upsertPrincipals,
  writeFacts,
  type AuditQueryRow,
  type CollectorDescriptor,
  type CollectorState,
  type DateRange,
  type TokenClient,
} from '@aigov/core';

import {
  auditThreadFacts,
  auditToolFacts,
  parseAuditRecords,
  principalsFromAudit,
  type AuditRecord,
} from './audit.js';
import type { CollectResult } from './collect.js';
import { M365_SURFACE_KEY } from './usage.js';

const QUERIES = 'https://graph.microsoft.com/v1.0/security/auditLog/queries';

/**
 * A search still running after this long is not coming back. Purview's own searches have taken
 * three hours here; a day means something upstream is stuck, and waiting on it would stall the
 * collector indefinitely.
 */
export const AUDIT_QUERY_TIMEOUT_HOURS = 24;

/** How long Audit (Standard) keeps records. */
export const AUDIT_RETENTION_DAYS = 180;

/**
 * The earliest whole UTC day a search may start on.
 *
 * A search reaching past the retention can only return nothing for the days beyond it, so the
 * start is held two days inside the line. The two days given up are about to expire anyway.
 *
 * This was first added on the theory that Purview *fails* a search starting beyond the retention.
 * That theory was wrong. In Azure, searches failed intermittently with no reason given, and later
 * succeeded over the same window, the 180-day backfill included. A failed search is simply dropped
 * and asked for again on the next run (`auditQueryAction`), which is the whole remedy. The clamp
 * stays because it is harmless, not because it fixes anything.
 */
export function earliestAuditDay(now: Date): Date {
  return startOfUtcDay(addUtcDays(now, -(AUDIT_RETENTION_DAYS - 2)));
}

/**
 * The window the next search should cover, or null when there is nothing new to ask for.
 *
 * Built on `planFetch`, so it obeys the same watermark rules as every day-granular collector: the
 * first run reaches back the full retention, later runs restart one day before the watermark.
 * Chunking is undone — one search covers the whole span, since its cost is the wait, not the size.
 * The start is held inside the retention (`earliestAuditDay`), which also covers a collector that
 * has been down long enough for its watermark to age out.
 *
 * `maxSearchDays` puts a ceiling on one search for a kind of record that is too numerous to ask
 * for all at once. The rest is asked for by the runs that follow, one stretch each.
 */
export function nextAuditWindow(
  state: CollectorState | null,
  now: Date,
  descriptor: CollectorDescriptor = COLLECTORS['m365-copilot-audit'],
  maxSearchDays?: number,
): DateRange | null {
  const plan = planFetch(descriptor, state, now);
  if (plan.mode !== 'incremental' || plan.windows.length === 0) return null;
  const first = plan.windows[0]!;
  const last = plan.windows[plan.windows.length - 1]!;
  const earliest = earliestAuditDay(now);
  const from = first.from < earliest ? earliest : first.from;
  const ceiling = maxSearchDays === undefined ? last.to : addUtcDays(from, maxSearchDays);
  const to = ceiling < last.to ? ceiling : last.to;
  return from < to ? { from, to } : null;
}

/** What to do with a search Purview has reported on. */
export function auditQueryAction(
  status: string,
  createdUtc: Date,
  now: Date,
): 'harvest' | 'wait' | 'abandon' | 'drop' {
  if (status === 'succeeded') return 'harvest';
  if (status === 'failed' || status === 'cancelled') return 'drop';
  const ageHours = (now.getTime() - createdUtc.getTime()) / 3_600_000;
  return ageHours > AUDIT_QUERY_TIMEOUT_HOURS ? 'abandon' : 'wait';
}

async function readStatus(graph: TokenClient, queryId: string): Promise<string> {
  const response = await graph.request(`${QUERIES}/${queryId}`);
  if (!response.ok) throw new Error(`Audit search status failed (HTTP ${response.status}).`);
  return String(((await response.json()) as { status?: string }).status ?? 'unknown');
}

/**
 * Every record of a finished search, a page at a time.
 *
 * `keep` is applied as each page arrives, so a search too large to hold whole — a file-operation
 * record is some 3 KB and a month of them is tens of thousands — is never held whole: what is not
 * kept is gone before the next page is asked for. `read` counts what Purview returned either way.
 */
async function readRecords(
  graph: TokenClient,
  queryId: string,
  keep?: (record: AuditRecord) => AuditRecord | null,
): Promise<{ records: AuditRecord[]; read: number }> {
  const records: AuditRecord[] = [];
  let read = 0;
  let next: string | null = `${QUERIES}/${queryId}/records?$top=1000`;
  while (next) {
    const response = await graph.request(next);
    if (!response.ok) throw new Error(`Audit records failed (HTTP ${response.status}).`);
    const body = (await response.json()) as {
      value?: AuditRecord[];
      '@odata.nextLink'?: string;
    };
    for (const record of body.value ?? []) {
      read += 1;
      const kept = keep ? keep(record) : record;
      if (kept) records.push(kept);
    }
    next = body['@odata.nextLink'] ?? null;
  }
  return { records, read };
}

/**
 * One kind of audit search: which records it asks Purview for, and what is done with them.
 *
 * Every search runs the same way — started by one run, harvested by a later one, tracked in
 * `panel.AuditQuery` under its collector's name — so a second kind of record is a second spec,
 * not a second copy of the machinery.
 */
export interface AuditSearchSpec {
  readonly descriptor: CollectorDescriptor;
  /** Shown in Purview's list of searches, followed by the window's first day. */
  readonly label: string;
  /** The search's filters, as the Graph `auditLogQuery` resource names them. */
  readonly filters: Readonly<Record<string, unknown>>;
  /**
   * Parse and store a finished search's records. Returns the rows written. `window` is the days
   * the search was for, which is not quite what it asked Purview for when `leadMinutes` is set.
   */
  readonly load: (records: AuditRecord[], now: Date, window: DateRange) => Promise<number>;
  /** The most days one search may cover. Unset: the whole span still owed, in one search. */
  readonly maxSearchDays?: number;
  /**
   * Start the search this many minutes before its window. For a loader that reads a record in the
   * light of its neighbours in time, so the first minutes of a window have theirs.
   */
  readonly leadMinutes?: number;
  /** What to hold on to of each record as it is read; null drops it. Unset: everything. */
  readonly keep?: (record: AuditRecord) => AuditRecord | null;
}

/** The body of the request that starts a search. Pure, so the filters sent can be tested. */
export function auditSearchBody(spec: AuditSearchSpec, window: DateRange): Record<string, unknown> {
  const start = new Date(window.from.getTime() - (spec.leadMinutes ?? 0) * 60_000);
  return {
    '@odata.type': '#microsoft.graph.security.auditLogQuery',
    displayName: `${spec.label} ${window.from.toISOString().slice(0, 10)}`,
    filterStartDateTime: start.toISOString(),
    filterEndDateTime: window.to.toISOString(),
    ...spec.filters,
  };
}

async function startSearch(
  graph: TokenClient,
  spec: AuditSearchSpec,
  window: DateRange,
): Promise<string> {
  const response = await graph.request(QUERIES, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(auditSearchBody(spec, window)),
  });
  if (!response.ok) {
    // 403 here means the app lacks AuditLogsQuery.Read.All — the message says so in the log.
    throw new Error(`Audit search could not be started (HTTP ${response.status}).`);
  }
  return String(((await response.json()) as { id?: string }).id);
}

/** Load one finished search. Returns the rows written. */
async function harvest(
  graph: TokenClient,
  spec: AuditSearchSpec,
  open: AuditQueryRow,
  now: Date,
): Promise<number> {
  const { records, read } = await readRecords(graph, open.queryId, spec.keep);
  const rows = await spec.load(records, now, { from: open.windowStartUtc, to: open.windowEndUtc });
  await updateAuditQuery(open.queryId, 'harvested', { records: read });
  return rows;
}

async function loadCopilotInteractions(records: AuditRecord[], now: Date): Promise<number> {
  const parsed = parseAuditRecords(records);
  const keys = await upsertPrincipals(M365_SURFACE_KEY, principalsFromAudit(parsed.threads));
  let rows = await writeFacts(
    FACT_COPILOT_INTERACTION,
    auditThreadFacts(parsed.threads, keys, now),
  );
  rows += await writeFacts(FACT_COPILOT_TOOL, auditToolFacts(parsed.tools, keys, now));
  return rows;
}

/** Copilot interactions: every `copilotInteraction` record in the window. */
export const COPILOT_AUDIT_SEARCH: AuditSearchSpec = {
  descriptor: COLLECTORS['m365-copilot-audit'],
  label: 'aigov copilot audit',
  filters: { recordTypeFilters: ['copilotInteraction'] },
  load: loadCopilotInteractions,
};

/**
 * Collect Copilot interactions from the Purview audit log.
 *
 * See `collectAuditSearch` for how a run proceeds.
 */
export function collectCopilotAudit(graph: TokenClient, now: Date): Promise<CollectResult> {
  return collectAuditSearch(COPILOT_AUDIT_SEARCH, graph, now);
}

/**
 * Run one kind of audit search.
 *
 * Each run does two things, in this order:
 *
 *   1. **Harvest** every search a previous run started that Purview has finished, and advance the
 *      watermark to the end of its window. A search still running is left for the next run.
 *   2. **Start** the next search, unless one is still outstanding — searches are slow, and two
 *      over the same days would only race each other.
 *
 * The watermark moves only when records are written, so a search that fails or is abandoned
 * leaves its days to be searched again rather than skipped.
 */
export async function collectAuditSearch(
  spec: AuditSearchSpec,
  graph: TokenClient,
  now: Date,
): Promise<CollectResult> {
  const descriptor = spec.descriptor;
  let state = await readCollectorState(descriptor.name);

  try {
    let rowsWritten = 0;
    let outstanding = 0;
    const notes: string[] = [];

    for (const open of await openAuditQueries(descriptor.name)) {
      const status =
        open.status === 'succeeded' ? open.status : await readStatus(graph, open.queryId);
      const action = auditQueryAction(status, open.createdUtc, now);

      if (action === 'harvest') {
        const rows = await harvest(graph, spec, open, now);
        rowsWritten += rows;
        await recordSuccess(descriptor, state, open.windowEndUtc, rows);
        state = await readCollectorState(descriptor.name);
      } else if (action === 'wait') {
        await updateAuditQuery(open.queryId, status);
        outstanding += 1;
        notes.push(`search ${status} since ${open.createdUtc.toISOString()}`);
      } else {
        await updateAuditQuery(open.queryId, action === 'abandon' ? 'abandoned' : status, {
          error:
            action === 'abandon'
              ? `still ${status} after ${AUDIT_QUERY_TIMEOUT_HOURS}h`
              : undefined,
        });
        notes.push(
          `search ${action === 'abandon' ? 'abandoned' : status}; its days will be searched again`,
        );
      }
    }

    if (outstanding === 0) {
      const window = nextAuditWindow(state, now, descriptor, spec.maxSearchDays);
      if (window) {
        const queryId = await startSearch(graph, spec, window);
        await insertAuditQuery(descriptor.name, queryId, window.from, window.to, 'notStarted');
        notes.push(
          `search started for ${window.from.toISOString().slice(0, 10)} to ${window.to.toISOString().slice(0, 10)}`,
        );
      }
    }

    if (rowsWritten === 0) await recordSuccess(descriptor, state, null, 0);
    return {
      collector: descriptor.name,
      rowsWritten,
      skipped: notes.length > 0 ? notes.join('; ') : null,
    };
  } catch (error) {
    await recordFailure(descriptor, error);
    throw error;
  }
}
