import { createHash } from 'node:crypto';

import { rowKey, type FactValue, type PrincipalInput } from '@aigov/core';

import { M365_SURFACE_KEY, dayToDateKey, isConcealed } from './usage.js';

/**
 * Copilot interactions from the Purview audit log.
 *
 * The audit log is the only per-person, per-day source for Copilot that Microsoft exposes through
 * an API, and the only source at all for Cowork. Each record is one interaction — a prompt and its
 * replies — carrying the app it happened in, the conversation thread, how many messages were
 * prompts, and for Cowork the tools it used.
 *
 * **What is never kept.** A record also lists the files and sites Copilot read
 * (`AccessedResources`), the client IP and message ids. The panel answers "how much", never "about
 * what", so none of that leaves this parser. There is no prompt or response text in an audit
 * record to begin with — that lives in `aiInteractionHistory`, which this project does not call.
 *
 * Rows are one per person, day, app and thread. That grain answers every question the pages ask:
 * interactions and prompts sum; tasks are distinct threads; active days are distinct dates. A
 * thread that runs past midnight is two rows, so days stay additive, and the thread hash ties
 * them back together when counting tasks.
 */

const COLLECTOR = 'm365-copilot-audit';

/** The audit record shape, as Graph's `security/auditLog/queries/{id}/records` returns it. */
export interface AuditRecord {
  readonly id?: string | null;
  readonly createdDateTime?: string | null | undefined;
  readonly userPrincipalName?: string | null | undefined;
  readonly auditData?: {
    readonly AppIdentity?: string | null;
    readonly AgentName?: string | null;
    readonly CopilotEventData?: {
      readonly AppHost?: string | null;
      readonly ThreadId?: string | null;
      readonly LicenseType?: string | null;
      readonly Messages?: readonly { readonly Id?: unknown; readonly isPrompt?: unknown }[];
      readonly AISystemPlugin?: readonly { readonly Name?: string | null }[];
      readonly [key: string]: unknown;
    };
    readonly [key: string]: unknown;
  };
  readonly [key: string]: unknown;
}

export interface CopilotThreadDay {
  readonly day: string;
  readonly principalId: string;
  readonly upn: string | null;
  readonly isPseudonymized: boolean;
  readonly appHost: string;
  readonly appIdentity: string | null;
  readonly agentName: string | null;
  /** SHA-256 of the thread id: groups rows into tasks without storing a reference to the chat. */
  readonly threadHash: string;
  readonly interactions: number;
  readonly prompts: number;
  readonly licenseType: string | null;
}

export interface CopilotToolDay {
  readonly day: string;
  readonly principalId: string;
  readonly appHost: string;
  readonly tool: string;
  readonly calls: number;
}

export interface ParsedAudit {
  readonly threads: CopilotThreadDay[];
  readonly tools: CopilotToolDay[];
  /** Records without a user or a date. Counted so a schema change shows up as a number. */
  readonly skipped: number;
}

/** Hosts whose tool use is worth keeping per tool. Elsewhere a "plugin" is the app itself. */
const TOOL_HOSTS = new Set(['cowork']);

const clip = (value: string, max: number): string => value.slice(0, max);

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * The app identity, made safe to store.
 *
 * Notebook identities are `Notebook_` followed by a base64 SharePoint path — a document location
 * dressed as an app name. They collapse to `Notebook`.
 */
function appIdentityOf(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.startsWith('Notebook_')) return 'Notebook';
  return clip(raw, 200);
}

/** Premium wins over Starter: a person with a full licence used it, whatever else they opened. */
function strongerLicence(a: string | null, b: string | null): string | null {
  if (a === 'Premium' || b === 'Premium') return 'Premium';
  return a ?? b;
}

export function parseAuditRecords(records: readonly AuditRecord[]): ParsedAudit {
  const threads = new Map<string, CopilotThreadDay>();
  const tools = new Map<string, CopilotToolDay>();
  let skipped = 0;

  for (const record of records) {
    const user = record.userPrincipalName?.trim();
    const created = record.createdDateTime;
    if (!user || !created || Number.isNaN(Date.parse(created))) {
      skipped += 1;
      continue;
    }

    const day = new Date(created).toISOString().slice(0, 10);
    const concealed = isConcealed(user);
    const principalId = user.toLowerCase();
    const audit = record.auditData ?? {};
    const event = audit.CopilotEventData ?? {};
    const appHost = clip(event.AppHost?.trim() || '(none)', 64);
    const appIdentity = appIdentityOf(audit.AppIdentity);
    const agentName = audit.AgentName ? clip(audit.AgentName, 200) : null;
    // Every record observed carries a ThreadId. If one ever does not, the record stands as its own
    // thread rather than merging with every other thread-less record of the day.
    const threadHash = sha256(event.ThreadId || `record:${record.id ?? created}`);
    const prompts = (event.Messages ?? []).filter((m) => m.isPrompt === true).length;
    const licenseType = event.LicenseType ? clip(event.LicenseType, 16) : null;

    const key = [day, principalId, appHost, appIdentity ?? '', threadHash].join('|');
    const existing = threads.get(key);
    threads.set(key, {
      day,
      principalId,
      upn: concealed ? null : principalId,
      isPseudonymized: concealed,
      appHost,
      appIdentity,
      agentName: existing?.agentName ?? agentName,
      threadHash,
      interactions: (existing?.interactions ?? 0) + 1,
      prompts: (existing?.prompts ?? 0) + prompts,
      licenseType: strongerLicence(existing?.licenseType ?? null, licenseType),
    });

    if (TOOL_HOSTS.has(appHost)) {
      for (const plugin of event.AISystemPlugin ?? []) {
        const tool = plugin.Name?.trim();
        if (!tool) continue;
        const toolKey = [day, principalId, appHost, tool].join('|');
        const seen = tools.get(toolKey);
        tools.set(toolKey, {
          day,
          principalId,
          appHost,
          tool: clip(tool, 200),
          calls: (seen?.calls ?? 0) + 1,
        });
      }
    }
  }

  return { threads: [...threads.values()], tools: [...tools.values()], skipped };
}

export function principalsFromAudit(threads: readonly CopilotThreadDay[]): PrincipalInput[] {
  const unique = new Map<string, PrincipalInput>();
  for (const t of threads) {
    unique.set(t.principalId, {
      principalId: t.principalId,
      upn: t.upn,
      isPseudonymized: t.isPseudonymized,
    });
  }
  return [...unique.values()];
}

/** `panel.FactCopilotInteraction` rows. A person without a key is dropped, never orphaned. */
export function auditThreadFacts(
  threads: readonly CopilotThreadDay[],
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];
  for (const t of threads) {
    const principalKey = principalKeys.get(t.principalId);
    if (principalKey === undefined) continue;
    const dateKey = dayToDateKey(t.day);
    facts.push({
      RowKey: rowKey(
        'FactCopilotInteraction',
        'M365Copilot',
        dateKey,
        'principal',
        t.principalId,
        t.appHost,
        t.appIdentity ?? '',
        t.threadHash,
      ),
      DateKey: dateKey,
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: principalKey,
      Grain: 'principal',
      AppHost: t.appHost,
      AppIdentity: t.appIdentity,
      AgentName: t.agentName,
      ThreadHash: t.threadHash,
      Interactions: t.interactions,
      Prompts: t.prompts,
      LicenseType: t.licenseType,
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }
  return facts;
}

/** `panel.FactCopilotTool` rows: Cowork tool calls per person per day. */
export function auditToolFacts(
  tools: readonly CopilotToolDay[],
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];
  for (const t of tools) {
    const principalKey = principalKeys.get(t.principalId);
    if (principalKey === undefined) continue;
    const dateKey = dayToDateKey(t.day);
    facts.push({
      RowKey: rowKey(
        'FactCopilotTool',
        'M365Copilot',
        dateKey,
        'principal',
        t.principalId,
        t.appHost,
        t.tool,
      ),
      DateKey: dateKey,
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: principalKey,
      Grain: 'principal',
      AppHost: t.appHost,
      Tool: t.tool,
      Calls: t.calls,
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }
  return facts;
}
