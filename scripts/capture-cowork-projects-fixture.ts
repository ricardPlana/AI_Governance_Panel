/**
 * Capture a sanitized fixture of Cowork file events from a finished audit search.
 *
 *   npm run capture:cowork-projects -- <queryId>
 *
 * `<queryId>` is the id of a finished search for Cowork's file operations — from the collector's
 * `panel.AuditQuery` table, or from a manual run.
 *
 * A file-operation record is identifying nearly everywhere, and in ways no pattern can find: the
 * path in `ObjectId` holds the tenant's host, a site named after the person, a project's name as
 * its owner typed it, a task folder named from what the person asked Cowork, and file names. So
 * this capture does more than redact:
 *
 *   * Each record is **cut down** to the fields the parser reads. Client address, device, site,
 *     list and token ids never reach the redactor.
 *   * Each path is **rebuilt** from invented parts — an example host, `user_<n>`, a project name
 *     and a task title from the lists below, `archivo<n>` — keeping only its structure, the names
 *     Cowork itself gives its own files, a task folder's date and the file extension. **The
 *     project names and task titles in the fixture are therefore invented**, chosen so that some
 *     carry a GAP and some do not. The people, times and operations are the real ones, with the
 *     people pseudonymized and every session id replaced by the redactor, as in every fixture.
 *
 * Both happen between the response and the disk write. Nothing real about a path is ever stored.
 *
 * The sample keeps whole stretches of a few people's work, and for every project or task event
 * the session writes on either side of it, so an event is nearest to the same session in the
 * fixture as it was in the tenant.
 */
import { captureFixture, connectGraph, createLogger } from '@aigov/core';

import { fixtureLiterals } from './fixture-literals.js';

const log = createLogger({ script: 'capture-cowork-projects-fixture' });
const SALT = process.env['AIGOV_FIXTURE_SALT'] ?? 'aigov-fixture-salt';
const QUERIES = 'https://graph.microsoft.com/v1.0/security/auditLog/queries';

const queryId = process.argv[2];
if (!queryId) throw new Error('Usage: npm run capture:cowork-projects -- <queryId>');

type Json = Record<string, unknown>;
type Kind = 'session' | 'project' | 'task' | 'other';

/** Invented names, handed out in the order folders are first seen. */
const PROJECT_NAMES = [
  'Cliente1',
  'Cliente2',
  'Cliente1 - Gap01',
  'Notas sueltas',
  'cliente 2 - GAP 3',
  'Borrador propuesta',
];
const TASK_TITLES = [
  'conversación-sobre-gap01',
  'resumen-de-la-reunión-semanal',
  'gap02-discussion-in-spanish',
  'informe-trimestral-de-ventas',
  'gap-analysis-del-proceso',
  'plan-de-migración-de-datos',
];
/** Names Cowork gives its own files. Anything else is somebody's file name. */
const PRODUCT_FILES = new Set([
  'memory.md',
  'project.json',
  'references.json',
  '_cowork_parity.json',
  '_cowork_bundle.zip',
  'events.jsonl',
]);
const PRODUCT_FOLDERS = new Set(['workspace', 'input', 'output']);
const SAFE_EXTENSIONS = new Set([
  'md',
  'json',
  'jsonl',
  'zip',
  'docx',
  'xlsx',
  'pptx',
  'pdf',
  'txt',
  'csv',
  'png',
]);
const GUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SESSION_PATH = new RegExp(`/cowork/sessions/(${GUID})(?:/(.*))?$`, 'i');
const PROJECT_PATH = /\/Cowork\/Projects\/([^/]+)(?:\/(.*))?$/i;
const TASK_PATH = /\/Cowork\/Tasks\/([^/]+)(?:\/(.*))?$/i;
const TASK_SUFFIX = /-\d{4}-\d{2}-\d{2}(?:-\d+)?$/;
const NEAR_MS = 5 * 60_000;

const graph = await connectGraph();

async function allRecords(): Promise<Json[]> {
  const records: Json[] = [];
  let next: string | undefined = `${QUERIES}/${queryId}/records?$top=1000`;
  while (next) {
    const response = await graph.request(next);
    if (!response.ok) throw new Error(`audit records returned ${response.status}`);
    const body = (await response.json()) as { value?: Json[]; '@odata.nextLink'?: string };
    records.push(...(body.value ?? []));
    next = body['@odata.nextLink'];
  }
  return records;
}

const audit = (r: Json): Json => (r['auditData'] as Json) ?? {};
const byCowork = (r: Json): boolean => audit(r)['ApplicationDisplayName'] === 'Copilot Cowork';
const userOf = (r: Json): string => String(r['userPrincipalName']).toLowerCase();
const timeOf = (r: Json): number => Date.parse(String(r['createdDateTime']));
const pathOf = (r: Json): string => {
  const raw = String(audit(r)['ObjectId'] ?? '');
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};
const kindOf = (r: Json): Kind => {
  const path = pathOf(r);
  if (SESSION_PATH.test(path)) return 'session';
  if (PROJECT_PATH.test(path)) return 'project';
  if (TASK_PATH.test(path)) return 'task';
  return 'other';
};
const folderOf = (r: Json): string =>
  (PROJECT_PATH.exec(pathOf(r)) ?? TASK_PATH.exec(pathOf(r)))?.[1]?.toLowerCase() ?? '';

/**
 * A few people's project and task events, the session writes on either side of each, and a
 * little of what the parser has to leave alone.
 */
function sample(records: Json[]): Json[] {
  const cowork = records.filter(byCowork).sort((a, b) => timeOf(a) - timeOf(b));
  const writes = new Map<string, Json[]>();
  for (const r of cowork.filter((x) => kindOf(x) === 'session'))
    writes.set(userOf(r), [...(writes.get(userOf(r)) ?? []), r]);
  const picked = new Map<string, Json>();
  const pick = (r: Json | undefined): void => {
    if (r) picked.set(String(r['id']), r);
  };
  const neighbours = (r: Json): void => {
    const mine = writes.get(userOf(r)) ?? [];
    const after = mine.findIndex((w) => timeOf(w) >= timeOf(r));
    pick(after < 0 ? mine[mine.length - 1] : mine[after]);
    pick(after < 0 ? undefined : mine[after - 1]);
  };

  // People who have both kinds of event: up to three of them, a few events of each folder.
  const events = cowork.filter((r) => kindOf(r) === 'project' || kindOf(r) === 'task');
  const kindsBy = new Map<string, Set<Kind>>();
  for (const r of events)
    kindsBy.set(userOf(r), (kindsBy.get(userOf(r)) ?? new Set<Kind>()).add(kindOf(r)));
  const people = [...kindsBy.entries()].filter(([, k]) => k.size === 2).map(([u]) => u);
  for (const person of people.slice(0, 3)) {
    const perFolder = new Map<string, number>();
    const folders = new Set<string>();
    for (const r of events.filter((x) => userOf(x) === person)) {
      const key = `${kindOf(r)}|${folderOf(r)}`;
      if (!folders.has(key) && folders.size >= 5) continue;
      folders.add(key);
      const n = perFolder.get(key) ?? 0;
      if (n >= 4) continue;
      perFolder.set(key, n + 1);
      pick(r);
      neighbours(r);
    }
  }
  // An event with no session write anywhere near: tied to nothing.
  const lonely = events.find((r) => {
    const mine = writes.get(userOf(r)) ?? [];
    return !mine.some((w) => Math.abs(timeOf(w) - timeOf(r)) <= NEAR_MS);
  });
  if (lonely) pick(lonely);
  // Cowork somewhere that is neither a session, a project nor a task.
  for (const r of cowork.filter((x) => kindOf(x) === 'other').slice(0, 2)) pick(r);
  return [...picked.values()].sort((a, b) => timeOf(a) - timeOf(b));
}

const tags = new Map<string, number>();
const tag = (kind: string, key: string): number => {
  const k = `${kind}|${key}`;
  if (!tags.has(k))
    tags.set(k, [...tags.keys()].filter((x) => x.startsWith(`${kind}|`)).length + 1);
  return tags.get(k) as number;
};

/** What lies inside a Cowork folder, with every name that is not Cowork's own replaced. */
function rebuiltInside(inside: string, isFile: boolean): { rest: string; leaf: string | null } {
  const segments = inside.split('/').filter(Boolean);
  if (segments.length === 0) return { rest: '', leaf: null };
  const last = segments[segments.length - 1] as string;
  // Only the first folder is kept, and only when it is one Cowork makes; depth below it is not.
  const first = segments.length > 1 || !isFile ? (segments[0] as string).toLowerCase() : '';
  const head = PRODUCT_FOLDERS.has(first) ? `/${first}` : '';
  if (!isFile) {
    const deeper = segments.length > (head ? 1 : 0);
    return { rest: `${head}${deeper ? `/carpeta${tag('folder', inside)}` : ''}`, leaf: null };
  }
  const ext = (/\.([a-z0-9]+)$/i.exec(last)?.[1] ?? '').toLowerCase();
  const leaf = PRODUCT_FILES.has(last.toLowerCase())
    ? last.toLowerCase()
    : `archivo${tag('file', last)}.${SAFE_EXTENSIONS.has(ext) ? ext : 'bin'}`;
  return { rest: `${head}/${leaf}`, leaf };
}

/** The path with every real part replaced. */
function rebuiltPath(record: Json): { path: string; leaf: string | null } {
  const user = `user_${tag('user', userOf(record))}`;
  const drive = `https://example-my.sharepoint.invalid/personal/${user}/Documents/Documents`;
  const path = pathOf(record);
  const isFile = String(audit(record)['ItemType']) === 'File';

  const session = SESSION_PATH.exec(path);
  if (session) {
    // The session id is left for the redactor, which replaces every GUID with a stable fake.
    const { rest, leaf } = rebuiltInside(session[2] ?? '', isFile);
    const container = `https://example.sharepoint.invalid/contentstorage/CSP_${user}/Document Library`;
    return { path: `${container}/cowork/sessions/${session[1]}${rest}`, leaf };
  }
  const project = PROJECT_PATH.exec(path);
  if (project) {
    const real = project[1] as string;
    const n = tag('project', `${user}|${real.toLowerCase()}`);
    const name = PROJECT_NAMES[(n - 1) % PROJECT_NAMES.length] as string;
    const { rest, leaf } = rebuiltInside(project[2] ?? '', isFile);
    return { path: `${drive}/Cowork/Projects/${name}-${String(n).padStart(8, '0')}${rest}`, leaf };
  }
  const task = TASK_PATH.exec(path);
  if (task) {
    const real = task[1] as string;
    const n = tag('task', `${user}|${real.toLowerCase()}`);
    const title = TASK_TITLES[(n - 1) % TASK_TITLES.length] as string;
    const { rest, leaf } = rebuiltInside(task[2] ?? '', isFile);
    return {
      path: `${drive}/Cowork/Tasks/${title}${TASK_SUFFIX.exec(real)?.[0] ?? ''}${rest}`,
      leaf,
    };
  }
  return { path: `${drive}/Cowork/otra carpeta/archivo${tag('file', path)}.bin`, leaf: null };
}

function cutDown(record: Json): Json {
  const a = audit(record);
  const { path, leaf } = rebuiltPath(record);
  return {
    id: record['id'],
    createdDateTime: record['createdDateTime'],
    auditLogRecordType: record['auditLogRecordType'],
    operation: record['operation'],
    service: record['service'],
    userPrincipalName: record['userPrincipalName'],
    objectId: path,
    auditData: {
      Operation: a['Operation'],
      Workload: a['Workload'],
      ItemType: a['ItemType'],
      ApplicationDisplayName: a['ApplicationDisplayName'] ?? null,
      // Cowork's agent string carries a product version and nothing else.
      UserAgent: /CopilotCowork/i.test(String(a['UserAgent'] ?? '')) ? a['UserAgent'] : 'other',
      SourceFileName: leaf,
      ObjectId: path,
    },
  };
}

log.info('capturing', { surface: 'm365', report: 'cowork-folder-events' });
const captured = await captureFixture(
  'm365',
  'cowork-folder-events',
  async () => ({ value: sample(await allRecords()).map(cutDown) }),
  { salt: SALT, literals: fixtureLiterals() },
);
log.info('captured', { records: ((captured as { value: unknown[] }).value ?? []).length });
