import { createHash } from 'node:crypto';

import { rowKey, type FactValue, type PrincipalInput } from '@aigov/core';

import type { AuditRecord } from './audit.js';
import { M365_SURFACE_KEY, dayToDateKey, isConcealed } from './usage.js';

/**
 * Cowork projects and conversations, from the Purview audit log — the parsing half.
 *
 * The credit sessions say what each Cowork conversation cost and not what it was. Cowork says the
 * rest in where it writes, and every write is a file-operation audit record made by the app
 * "Copilot Cowork", carrying the person, the moment and the path (probed live 2026-12-03 to
 * 2026-12-07; none of this layout is documented by Microsoft):
 *
 *   * `…/cowork/sessions/<id>/…` — a conversation's own state. `<id>` is the session id the Cost
 *     Management API reports credits for, so this is where an audit record meets a cost.
 *   * `…/Cowork/Projects/<name>-<8 hex>/` — a project, in its owner's OneDrive. Cowork reads and
 *     writes a `memory.md` there while a conversation of the project works. The folder is flat:
 *     nothing in it says which conversation.
 *   * `…/Cowork/Tasks/<title>-<yyyy-mm-dd>/` — made when a conversation takes or produces a
 *     file, named from the conversation's title and the day it was started.
 *
 * No id ties a project or a task to a session. Time does: a project or task event and a session
 * write by the same person are seconds apart when they are the same conversation at work (median
 * 7 s for tasks, 29 s for projects, over two weeks of this tenant). So each project or task event
 * is given the session whose write was nearest, and the distance, and the views decide how near
 * is near enough. Matching whole session spans instead was measured and is much worse — people
 * run conversations side by side.
 *
 * **What is kept, and what is not.**
 *
 *   * A **project's name** is kept as typed. Projects are how the organisation groups its Cowork
 *     work, one per client, and showing credits by client is the reason this exists.
 *   * A **task's title** is a summary of what the person asked for — the nearest thing to prompt
 *     content in any audit record. Only a `GAP<n>` in it is kept; the rest is dropped here, in the
 *     parser, and a task is otherwise a hash of its folder.
 *   * **File names** never leave this module: an event says whether it touched the folder, a
 *     project's `memory.md` or some other file. No file is ever opened by anything in this project.
 *   * **Session writes** are not kept at all. They are the clock the other events are read against.
 */

export const COWORK_PROJECTS_COLLECTOR = 'm365-cowork-projects';

/** The app whose file operations are Cowork at work, as the audit log names it. */
const COWORK_APP = 'Copilot Cowork';
const COWORK_AGENT = /CopilotCowork/i;

const GUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** A conversation's own storage. Anything not named by a GUID there is not a session. */
const SESSION_PATH = new RegExp(`/cowork/sessions/(${GUID})(?:/|$)`, 'i');
/** `…/Cowork/Projects/<folder>` and whatever lies inside it. */
const PROJECT_PATH = /\/Cowork\/Projects\/([^/]+)(?:\/(.*))?$/i;
/** `…/Cowork/Tasks/<folder>` and whatever lies inside it. */
const TASK_PATH = /\/Cowork\/Tasks\/([^/]+)(?:\/(.*))?$/i;

/** Cowork ends a project's folder with a hyphen and eight hex digits. */
const PROJECT_SUFFIX = /-[0-9a-f]{8}$/i;
/** Cowork ends a task's folder with the day the conversation started, and a counter on a clash. */
const TASK_SUFFIX = /-\d{4}-\d{2}-\d{2}(?:-\d+)?$/;

/**
 * `<client> - GAP<n>` as a project's name, read generously: any run of spaces, hyphens, dashes or
 * underscores between the two parts, `gap` in any case, the number with or without leading zeros.
 */
const CLIENT_GAP = /^(.+?)[\s_\-–—]+gap[\s_-]*(\d{1,4})(?!\d)/i;

/**
 * `gap` and a number in a task's title, wherever it is: `conversación-sobre-gap01`,
 * `gap-02-discussion`. At most three digits, so that a year after the word is not a GAP.
 */
const TITLE_GAP = /(?:^|[^a-z0-9])gap[\s_-]*(\d{1,3})(?!\d)/i;

const MAX_PROJECT = 200;
const MAX_CLIENT = 100;

/** A project or task event further than this from every session write is tied to none. */
export const SESSION_LINK_LIMIT_S = 300;

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

export interface Gap {
  /** `GAP01`. */
  readonly gap: string;
  readonly gapNumber: number;
}

const gapOf = (digits: string): Gap => {
  const gapNumber = Number(digits);
  return { gap: `GAP${String(gapNumber).padStart(2, '0')}`, gapNumber };
};

export interface ProjectName {
  /** The project as typed, tidied: `Cliente 1 - Gap01`. */
  readonly project: string;
  /** The project without a trailing GAP: `Cliente 1`. The whole name when it has none. */
  readonly client: string;
  /** What two spellings of one client share: `cliente1`. */
  readonly clientKey: string;
  /** Present when the project is named `<client> - GAP<n>`. */
  readonly gap: Gap | null;
}

/**
 * The name a project folder carries, or null when the folder has none.
 *
 * `Cliente1-c90397e8` is the project and the client `Cliente1`. `Cliente1 - Gap01-c90397e8`,
 * `cliente 1 – GAP 1-…` and `Cliente1_gap001-…` are the same client and the same GAP.
 */
export function parseProjectName(folder: string): ProjectName | null {
  const tidy = (value: string): string => value.replace(/[\s_]+/g, ' ').trim();
  const keyOf = (value: string): string =>
    value
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
  const project = tidy(folder.replace(PROJECT_SUFFIX, '')).slice(0, MAX_PROJECT);
  if (!project) return null;
  const match = CLIENT_GAP.exec(project);
  const named = tidy(match?.[1] ?? '');
  // `- Gap01` has a GAP and no client: that is a project called `- Gap01`, not the convention.
  const convention = match !== null && keyOf(named) !== '';
  const client = (convention ? named : project).slice(0, MAX_CLIENT);
  return {
    project,
    client,
    // A name with no letter or digit in it still has to be told from every other.
    clientKey: keyOf(client) || client.toLowerCase(),
    gap: convention ? gapOf(match[2] ?? '') : null,
  };
}

/**
 * The GAP a task folder's title names, or null. This is the only thing ever read from a title.
 *
 * `conversación-sobre-gap01-2026-12-03` is GAP01; `gap-analysis-2026-12-03` is none.
 */
export function parseTaskGap(folder: string): Gap | null {
  const match = TITLE_GAP.exec(folder.replace(TASK_SUFFIX, ''));
  return match ? gapOf(match[1] ?? '') : null;
}

export type FolderKind = 'project' | 'task';
export type FolderTarget = 'folder' | 'memory' | 'file';

export interface CoworkFolderEvent {
  /** The audit record's id, or a stand-in built from its content. Only ever used inside a RowKey. */
  readonly recordId: string;
  readonly day: string;
  readonly eventUtc: Date;
  readonly principalId: string;
  readonly upn: string | null;
  readonly isPseudonymized: boolean;
  readonly kind: FolderKind;
  /** SHA-256 of the owner and the folder: one project or one task, whatever it is called. */
  readonly folderHash: string;
  /** A project's name. Always null for a task. */
  readonly name: ProjectName | null;
  /** The GAP in the project's name or in the task's title. */
  readonly gap: Gap | null;
  readonly operation: string;
  readonly target: FolderTarget;
  /** The session whose own write by this person was nearest, hashed as the credit sessions are. */
  readonly sessionHash: string | null;
  readonly sessionDistanceS: number | null;
}

export interface ParsedCoworkEvents {
  readonly events: CoworkFolderEvent[];
  /** Records of a conversation writing its own state. Used to tie the events; not kept. */
  readonly sessionWrites: number;
  /** Records without a user or a date. Counted so a schema change shows up as a number. */
  readonly skipped: number;
  /** Records that are not Cowork in a session, project or task folder. */
  readonly ignored: number;
}

const decode = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const pathOf = (record: AuditRecord): string =>
  decode(String(record.auditData?.['ObjectId'] ?? record['objectId'] ?? ''));

// The search matches on text, so it can also return a person in their own Cowork folder, or
// OneDrive's sync client fetching a file Cowork wrote. Only Cowork's own operations are work.
const byCowork = (record: AuditRecord): boolean =>
  record.auditData?.['ApplicationDisplayName'] === COWORK_APP ||
  COWORK_AGENT.test(String(record.auditData?.['UserAgent'] ?? ''));

const inCoworkFolder = (path: string): boolean =>
  SESSION_PATH.test(path) || PROJECT_PATH.test(path) || TASK_PATH.test(path);

/**
 * What the parser needs of a record, or null when it needs none of it.
 *
 * A month of Cowork file operations is tens of thousands of records of some 3 KB each. The
 * collector applies this to each page as it arrives, so only these few fields of the records that
 * matter are ever held: no client address, no device, no site or list id, no token.
 */
export function keepCoworkRecord(record: AuditRecord): AuditRecord | null {
  const path = pathOf(record);
  if (!byCowork(record) || !inCoworkFolder(path)) return null;
  return {
    id: record.id ?? null,
    createdDateTime: record.createdDateTime,
    userPrincipalName: record.userPrincipalName,
    operation: record['operation'] ?? record.auditData?.['Operation'],
    auditData: {
      ApplicationDisplayName: COWORK_APP,
      ItemType: record.auditData?.['ItemType'],
      ObjectId: path,
    },
  };
}

interface Write {
  readonly at: number;
  readonly sessionHash: string;
}

/** The write nearest to a moment. `writes` is sorted by time; a tie goes to the earlier one. */
function nearestWrite(writes: readonly Write[], at: number): Write | null {
  if (writes.length === 0) return null;
  let low = 0;
  let high = writes.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((writes[mid] as Write).at < at) low = mid + 1;
    else high = mid;
  }
  // `low` is the first write at or after the moment; the one before it may be nearer.
  const after = writes[low] as Write;
  const before = low > 0 ? (writes[low - 1] as Write) : null;
  if (!before) return after;
  return Math.abs(at - before.at) <= Math.abs(after.at - at) ? before : after;
}

export function parseCoworkEvents(records: readonly AuditRecord[]): ParsedCoworkEvents {
  const pending: Omit<CoworkFolderEvent, 'sessionHash' | 'sessionDistanceS'>[] = [];
  const writes = new Map<string, Write[]>();
  let sessionWrites = 0;
  let skipped = 0;
  let ignored = 0;

  for (const record of records) {
    const audit = record.auditData ?? {};
    const path = pathOf(record);
    const session = SESSION_PATH.exec(path)?.[1];
    const project = session ? null : PROJECT_PATH.exec(path);
    const task = session || project ? null : TASK_PATH.exec(path);
    const folder = (project ?? task)?.[1]?.trim();
    if (!byCowork(record) || (!session && !folder)) {
      ignored += 1;
      continue;
    }

    const user = record.userPrincipalName?.trim();
    const created = record.createdDateTime;
    if (!user || !created || Number.isNaN(Date.parse(created))) {
      skipped += 1;
      continue;
    }
    const eventUtc = new Date(created);
    const principalId = user.toLowerCase();

    if (session) {
      sessionWrites += 1;
      // Hashed exactly as the credit sessions hash the id the Cost Management API reports.
      const write = { at: eventUtc.getTime(), sessionHash: sha256(session.toLowerCase()) };
      writes.set(principalId, [...(writes.get(principalId) ?? []), write]);
      continue;
    }

    const name = project ? parseProjectName(folder as string) : null;
    if (project && !name) {
      ignored += 1;
      continue;
    }
    const concealed = isConcealed(user);
    const inside = ((project ?? task)?.[2] ?? '').split('/').filter(Boolean);
    const leaf = inside[inside.length - 1];
    const target: FolderTarget =
      leaf === undefined || audit['ItemType'] === 'Folder'
        ? 'folder'
        : project && /^memory\.md$/i.test(leaf)
          ? 'memory'
          : 'file';
    const kind: FolderKind = project ? 'project' : 'task';
    const operation = String(record['operation'] ?? audit['Operation'] ?? 'unknown').slice(0, 40);
    const folderHash = sha256(`${principalId}|${kind}|${(folder as string).toLowerCase()}`);

    pending.push({
      recordId: record.id ?? [created, principalId, folderHash, operation, target].join('|'),
      day: eventUtc.toISOString().slice(0, 10),
      eventUtc,
      principalId,
      upn: concealed ? null : principalId,
      isPseudonymized: concealed,
      kind,
      folderHash,
      name,
      gap: name ? name.gap : parseTaskGap(folder as string),
      operation,
      target,
    });
  }

  for (const list of writes.values()) {
    list.sort((a, b) => a.at - b.at || a.sessionHash.localeCompare(b.sessionHash));
  }
  const events = pending.map((event): CoworkFolderEvent => {
    const at = event.eventUtc.getTime();
    const nearest = nearestWrite(writes.get(event.principalId) ?? [], at);
    const distance = nearest ? Math.round(Math.abs(nearest.at - at) / 1000) : null;
    const tied = nearest !== null && distance !== null && distance <= SESSION_LINK_LIMIT_S;
    return {
      ...event,
      sessionHash: tied ? nearest.sessionHash : null,
      sessionDistanceS: tied ? distance : null,
    };
  });

  return { events, sessionWrites, skipped, ignored };
}

export function principalsFromCoworkEvents(events: readonly CoworkFolderEvent[]): PrincipalInput[] {
  const unique = new Map<string, PrincipalInput>();
  for (const e of events) {
    unique.set(e.principalId, {
      principalId: e.principalId,
      upn: e.upn,
      isPseudonymized: e.isPseudonymized,
    });
  }
  return [...unique.values()];
}

/** `panel.FactCoworkFolderEvent` rows. A person without a key is dropped, never orphaned. */
export function folderEventFacts(
  events: readonly CoworkFolderEvent[],
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];
  for (const e of events) {
    const principalKey = principalKeys.get(e.principalId);
    if (principalKey === undefined) continue;
    facts.push({
      RowKey: rowKey('FactCoworkFolderEvent', 'M365Copilot', e.recordId),
      DateKey: dayToDateKey(e.day),
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: principalKey,
      Grain: 'principal',
      EventUtc: e.eventUtc,
      Kind: e.kind,
      FolderHash: e.folderHash,
      Project: e.name?.project ?? null,
      Client: e.name?.client ?? null,
      ClientKey: e.name?.clientKey ?? null,
      Gap: e.gap?.gap ?? null,
      GapNumber: e.gap?.gapNumber ?? null,
      Operation: e.operation,
      Target: e.target,
      SessionHash: e.sessionHash,
      SessionDistanceS: e.sessionDistanceS,
      Collector: COWORK_PROJECTS_COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }
  return facts;
}
