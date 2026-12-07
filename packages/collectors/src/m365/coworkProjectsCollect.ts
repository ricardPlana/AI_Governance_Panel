import {
  COLLECTORS,
  FACT_COWORK_FOLDER_EVENT,
  upsertPrincipals,
  writeFacts,
  type DateRange,
  type TokenClient,
} from '@aigov/core';

import type { AuditRecord } from './audit.js';
import { collectAuditSearch, type AuditSearchSpec } from './auditCollect.js';
import type { CollectResult } from './collect.js';
import {
  folderEventFacts,
  keepCoworkRecord,
  parseCoworkEvents,
  principalsFromCoworkEvents,
  type CoworkFolderEvent,
} from './coworkProjects.js';
import { M365_SURFACE_KEY } from './usage.js';

/**
 * How long before its window a search starts. An event is tied to the session write nearest to
 * it, up to five minutes away, so the first minutes of a window need the writes just before it.
 */
const LEAD_MINUTES = 10;

/**
 * The events of a search that belong to its window.
 *
 * The lead-in is there to be read against, not to be stored: an event in it was stored by the
 * search before this one, which saw both sides of it, and this search sees only what follows.
 */
export function eventsInWindow(
  events: readonly CoworkFolderEvent[],
  window: DateRange,
): CoworkFolderEvent[] {
  return events.filter((e) => e.eventUtc >= window.from);
}

async function loadCoworkEvents(
  records: AuditRecord[],
  now: Date,
  window: DateRange,
): Promise<number> {
  const events = eventsInWindow(parseCoworkEvents(records).events, window);
  const keys = await upsertPrincipals(M365_SURFACE_KEY, principalsFromCoworkEvents(events));
  return writeFacts(FACT_COWORK_FOLDER_EVENT, folderEventFacts(events, keys, now));
}

/**
 * Every file operation Cowork made.
 *
 * File operations are the bulk of an audit log — thousands of records in a couple of hours on a
 * real tenant — so the search has to be narrowed, and the app's name as keyword does it: every record
 * it returned over two weeks was Cowork's (measured 2026-12-04). The narrower
 * `Cowork/Projects` returns a twentieth of that and the same project events, but not the session
 * and task folders, which are what tell one conversation from another. An `objectIdFilters`
 * wildcard on a path was tried and lost four events of forty-six.
 *
 * That many records is why a search covers a month at most and why only a few fields of each are
 * held while it is read (`keepCoworkRecord`).
 */
export const COWORK_PROJECT_SEARCH: AuditSearchSpec = {
  descriptor: COLLECTORS['m365-cowork-projects'],
  label: 'aigov cowork projects',
  filters: { recordTypeFilters: ['sharePointFileOperation'], keywordFilter: 'CopilotCowork' },
  load: loadCoworkEvents,
  maxSearchDays: 30,
  leadMinutes: LEAD_MINUTES,
  keep: keepCoworkRecord,
};

/**
 * Collect Cowork project and conversation activity from the Purview audit log: who worked in
 * which project and which task folder, when, and in which session. Runs like every audit search —
 * one run starts it, a later run harvests it — a month at a time until it has caught up.
 */
export function collectCoworkProjects(graph: TokenClient, now: Date): Promise<CollectResult> {
  return collectAuditSearch(COWORK_PROJECT_SEARCH, graph, now);
}
