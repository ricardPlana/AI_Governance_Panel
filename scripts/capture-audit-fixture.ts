/**
 * Capture a sanitized Purview Copilot audit fixture from a finished audit search.
 *
 *   npm run capture:audit -- <queryId>
 *
 * Purview searches take hours, so this reads a search that has already succeeded instead of
 * starting one: `<queryId>` is the id of a `copilotInteraction` search, from the collector's
 * `panel.AuditQuery` table or from a manual run.
 *
 * Records are trimmed and then redacted between the response and the disk write, as every capture
 * is. Trimming comes first because two fields carry identifiers no redaction pattern can find:
 *
 *   * `AccessedResources` holds file names and SharePoint site paths. The collector never reads
 *     them, so the fixture keeps only `Type` and `Action`, which show the shape without the names.
 *   * Client IP addresses and the `UserKey` PUID are neither emails nor GUIDs. They are dropped.
 *
 * Notebook app identities embed a base64 SharePoint path, so records carrying one are not sampled.
 */
import { captureFixture, connectGraph, createLogger } from '@aigov/core';

import { fixtureLiterals } from './fixture-literals.js';

const log = createLogger({ script: 'capture-audit-fixture' });
const SALT = process.env['AIGOV_FIXTURE_SALT'] ?? 'aigov-fixture-salt';
const QUERIES = 'https://graph.microsoft.com/v1.0/security/auditLog/queries';

const queryId = process.argv[2];
if (!queryId) throw new Error('Usage: npm run capture:audit -- <queryId>');

type Json = Record<string, unknown>;

const graph = await connectGraph();

/** One page is enough: a fixture needs variety, not volume. */
async function firstPage(): Promise<Json[]> {
  const response = await graph.request(`${QUERIES}/${queryId}/records?$top=1000`);
  if (!response.ok) throw new Error(`audit records returned ${response.status}`);
  const body = (await response.json()) as { value?: Json[] };
  return body.value ?? [];
}

const event = (r: Json): Json => ((r['auditData'] as Json)?.['CopilotEventData'] as Json) ?? {};
const host = (r: Json): string => String(event(r)['AppHost'] ?? '');
const identity = (r: Json): string => String((r['auditData'] as Json)?.['AppIdentity'] ?? '');

/** Varied on purpose: Cowork with tools, chat, an Office app and a Copilot Studio agent. */
function sample(records: Json[]): Json[] {
  const usable = records.filter((r) => !identity(r).startsWith('Notebook_'));
  const take = (pred: (r: Json) => boolean, n: number): Json[] => usable.filter(pred).slice(0, n);
  const plugins = (r: Json): number => ((event(r)['AISystemPlugin'] as unknown[]) ?? []).length;
  return [
    ...take((r) => host(r) === 'cowork' && plugins(r) > 1, 4),
    ...take((r) => host(r) === 'cowork' && plugins(r) === 0, 1),
    ...take((r) => host(r) === 'Office', 2),
    ...take((r) => host(r) === 'Word', 1),
    ...take((r) => host(r) === 'Copilot Studio', 1),
  ];
}

function trim(record: Json): Json {
  const { clientIp: _ip, ...rest } = record;
  const auditData = { ...(rest['auditData'] as Json) };
  delete auditData['ClientIP'];
  delete auditData['UserKey'];
  const ev = { ...(auditData['CopilotEventData'] as Json) };
  ev['AccessedResources'] = ((ev['AccessedResources'] as Json[]) ?? []).map((a) => ({
    Type: a['Type'] ?? null,
    Action: a['Action'] ?? null,
  }));
  ev['Contexts'] = ((ev['Contexts'] as Json[]) ?? []).map((c) => ({ Type: c['Type'] ?? null }));
  auditData['CopilotEventData'] = ev;
  return { ...rest, auditData };
}

log.info('capturing', { surface: 'm365', report: 'copilot-audit' });
const captured = await captureFixture(
  'm365',
  'copilot-audit-records',
  async () => ({ value: sample(await firstPage()).map(trim) }),
  { salt: SALT, literals: fixtureLiterals() },
);
log.info('captured', { records: ((captured as { value: unknown[] }).value ?? []).length });
