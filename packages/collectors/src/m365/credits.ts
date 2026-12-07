import { rowKey, type DateRange, type FactValue, type PrincipalInput } from '@aigov/core';

import { M365_SURFACE_KEY } from './usage.js';

/**
 * Copilot Credits from the Copilot Cost Management Graph API (beta) — the parsing half.
 *
 * Verified on this tenant on 2026-12-01 with application permissions only
 * (`CopilotCostManagement.Read.All`, `CopilotCostManagement-Reports.Read.All`): per-person credits
 * for October and November matched the admin centre export to the credit. Everything here is pure;
 * `creditsCollect.ts` does the fetching.
 *
 * The API speaks in Entra object ids. The rest of the M365 surface keys people by lower-cased UPN,
 * so ids are resolved against the directory (`User.Read.All`) and the UPN becomes the principal
 * id — otherwise a person's credits and their Cowork activity would be two strangers.
 */

export const CREDITS_COLLECTOR = 'm365-copilot-credits';
const UNIT = 'copilotCredit';

type Json = Record<string, unknown>;

const values = (body: unknown): Json[] => {
  const v = (body as { value?: unknown } | null)?.value;
  return Array.isArray(v) ? (v as Json[]) : [];
};

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) throw new Error(`Expected a number, got ${String(v)}.`);
  return n;
};

const optNum = (v: unknown): number | null => (v === undefined || v === null ? null : num(v));

const optDate = (v: unknown): Date | null => {
  if (typeof v !== 'string' || v === '') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Credits are the only unit these figures may be summed in; anything else is a schema change. */
function assertUnit(row: Json): void {
  const unit = row['unit'];
  if (unit !== undefined && unit !== UNIT) {
    throw new Error(`Copilot Cost Management returned unit "${String(unit)}", expected ${UNIT}.`);
  }
}

const dateKey = (d: Date): number => Number(d.toISOString().slice(0, 10).replace(/-/g, ''));

// --- Parsers ---------------------------------------------------------------------------------

export interface UserUsage {
  readonly userId: string;
  readonly credits: number;
  readonly sessions: number | null;
}

/**
 * One day's credits per user. Deduplicated on the user id: the API warns that continuation is
 * not a snapshot, so a row can come back on two pages.
 */
export function parseUserUsage(body: unknown): UserUsage[] {
  const byUser = new Map<string, UserUsage>();
  for (const row of values(body)) {
    assertUnit(row);
    const userId = String(row['userId'] ?? '').trim();
    if (!userId) continue;
    byUser.set(userId, {
      userId,
      credits: num(row['consumedQuantity']),
      sessions: optNum(row['sessionCount']),
    });
  }
  return [...byUser.values()];
}

export interface ServiceUsage {
  readonly serviceId: string;
  readonly credits: number;
}

export function parseServiceUsage(body: unknown): ServiceUsage[] {
  const byService = new Map<string, ServiceUsage>();
  for (const row of values(body)) {
    assertUnit(row);
    const serviceId = String(row['serviceId'] ?? '').trim();
    if (!serviceId || serviceId === 'all') continue;
    byService.set(serviceId, { serviceId, credits: num(row['consumedQuantity']) });
  }
  return [...byService.values()];
}

export interface Funding {
  readonly fundingClass: string;
  readonly credits: number;
  readonly latestSourceUtc: Date | null;
}

export function parseFunding(body: unknown): Funding[] {
  return values(body).map((row) => {
    assertUnit(row);
    return {
      fundingClass: String(row['fundingClass'] ?? row['id']),
      credits: num(row['consumedQuantity']),
      latestSourceUtc: optDate((row['dataStatus'] as Json | undefined)?.['latestSourceDateTime']),
    };
  });
}

export interface Balance {
  readonly billingMethod: string;
  readonly purchased: number | null;
  readonly consumed: number;
  readonly remaining: number | null;
  readonly modifiedUtc: Date | null;
}

export function parseBalance(body: unknown): Balance[] {
  const rows = (body as { billingMethodBalances?: unknown } | null)?.billingMethodBalances;
  return (Array.isArray(rows) ? (rows as Json[]) : []).map((row) => {
    assertUnit(row);
    return {
      billingMethod: String(row['billingMethod']),
      purchased: optNum(row['purchasedQuantity']),
      consumed: num(row['consumedQuantity'] ?? 0),
      remaining: optNum(row['remainingQuantity']),
      modifiedUtc: optDate((row['dataStatus'] as Json | undefined)?.['lastModifiedDateTime']),
    };
  });
}

export interface Policy {
  readonly policyId: string;
  readonly name: string | null;
  readonly scope: string;
  readonly status: string;
  readonly billingMethods: string | null;
  /** Null when the policy sets no limit — a setting, not missing data. */
  readonly periodLimit: number | null;
  readonly perUserLimit: number | null;
  readonly modifiedUtc: Date | null;
}

/** `#microsoft.graph.limitedCostManagementQuantity` carries a value; the unlimited type does not. */
function limit(q: unknown): number | null {
  if (!q || typeof q !== 'object') return null;
  const type = String((q as Json)['@odata.type'] ?? '');
  if (/unlimited/i.test(type)) return null;
  return optNum((q as Json)['value']);
}

export function parsePolicies(body: unknown): Policy[] {
  return values(body).map((row) => {
    const type = String(row['@odata.type'] ?? '');
    // `#microsoft.graph.selectedGroupsSpendingPolicy` -> `selectedGroups`.
    const scope = /\.(\w+?)SpendingPolicy$/.exec(type)?.[1] ?? 'unknown';
    return {
      policyId: String(row['id']),
      name: typeof row['displayName'] === 'string' ? row['displayName'] : null,
      scope,
      status: String(row['status'] ?? 'unknown'),
      billingMethods: typeof row['billingMethods'] === 'string' ? row['billingMethods'] : null,
      periodLimit: limit(row['periodLimit']),
      perUserLimit: limit(row['perUserLimit']),
      modifiedUtc: optDate(row['lastModifiedDateTime']),
    };
  });
}

export interface DirectoryUser {
  readonly id: string;
  readonly upn: string | null;
  readonly displayName: string | null;
}

export function parseDirectoryUsers(body: unknown): DirectoryUser[] {
  return values(body).map((u) => ({
    id: String(u['id']),
    upn: typeof u['userPrincipalName'] === 'string' ? u['userPrincipalName'] : null,
    displayName: typeof u['displayName'] === 'string' ? u['displayName'] : null,
  }));
}

/**
 * The principals for a set of user ids, keyed as the rest of the M365 surface keys them.
 *
 * A user the directory no longer returns — a deleted account — still spent the credits. It is kept
 * under its object id, unnamed, rather than dropped: the totals must match the bill.
 */
export function principalsForUsers(
  userIds: readonly string[],
  directory: readonly DirectoryUser[],
): { principals: PrincipalInput[]; principalIdByUser: Map<string, string> } {
  const byId = new Map(directory.map((u) => [u.id.toLowerCase(), u]));
  const principalIdByUser = new Map<string, string>();
  const principals = new Map<string, PrincipalInput>();
  for (const userId of userIds) {
    const known = byId.get(userId.toLowerCase());
    const upn = known?.upn?.toLowerCase() ?? null;
    const principalId = upn ?? userId.toLowerCase();
    principalIdByUser.set(userId, principalId);
    principals.set(principalId, {
      principalId,
      upn,
      displayName: known?.displayName ?? null,
      isPseudonymized: false,
    });
  }
  return { principals: [...principals.values()], principalIdByUser };
}

// --- Facts -----------------------------------------------------------------------------------

/** One day's rows: each person at principal grain, each service at tenant grain. */
export function creditDayFacts(
  day: Date,
  users: readonly UserUsage[],
  services: readonly ServiceUsage[],
  principalIdByUser: ReadonlyMap<string, string>,
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const key = dateKey(day);
  const facts: Record<string, FactValue>[] = [];
  for (const u of users) {
    const principalId = principalIdByUser.get(u.userId);
    const principalKey = principalId === undefined ? undefined : principalKeys.get(principalId);
    if (principalId === undefined || principalKey === undefined) continue;
    facts.push({
      RowKey: rowKey('FactCopilotCreditDay', 'M365Copilot', key, 'principal', principalId, 'all'),
      DateKey: key,
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: principalKey,
      Grain: 'principal',
      Service: 'all',
      Credits: u.credits,
      Sessions: u.sessions,
      Collector: CREDITS_COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }
  for (const s of services) {
    facts.push({
      RowKey: rowKey('FactCopilotCreditDay', 'M365Copilot', key, 'tenant', s.serviceId),
      DateKey: key,
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: null,
      Grain: 'tenant',
      Service: s.serviceId,
      Credits: s.credits,
      Sessions: null,
      Collector: CREDITS_COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }
  return facts;
}

/** @param month `YYYY-MM`. */
export function fundingFacts(
  month: string,
  rows: readonly Funding[],
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const key = Number(`${month.replace('-', '')}01`);
  return rows.map((r) => ({
    RowKey: rowKey('FactCopilotFunding', key, r.fundingClass),
    DateKey: key,
    Grain: 'tenant',
    FundingClass: r.fundingClass,
    Credits: r.credits,
    LatestSourceUtc: r.latestSourceUtc,
    Collector: CREDITS_COLLECTOR,
    LoadedUtc: loadedUtc,
  }));
}

export function balanceFacts(
  day: Date,
  rows: readonly Balance[],
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const key = dateKey(day);
  return rows.map((r) => ({
    RowKey: rowKey('FactCopilotCreditBalance', key, r.billingMethod),
    DateKey: key,
    Grain: 'tenant',
    BillingMethod: r.billingMethod,
    Purchased: r.purchased,
    Consumed: r.consumed,
    Remaining: r.remaining,
    SourceModifiedUtc: r.modifiedUtc,
    Collector: CREDITS_COLLECTOR,
    LoadedUtc: loadedUtc,
  }));
}

export function policyFacts(
  day: Date,
  rows: readonly Policy[],
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const key = dateKey(day);
  return rows.map((r) => ({
    RowKey: rowKey('FactCopilotSpendingPolicy', key, r.policyId),
    DateKey: key,
    Grain: 'tenant',
    PolicyId: r.policyId,
    PolicyName: r.name,
    PolicyScope: r.scope,
    PolicyStatus: r.status,
    BillingMethods: r.billingMethods,
    PeriodLimit: r.periodLimit,
    PerUserLimit: r.perUserLimit,
    PolicyModifiedUtc: r.modifiedUtc,
    Collector: CREDITS_COLLECTOR,
    LoadedUtc: loadedUtc,
  }));
}

// --- Windows ---------------------------------------------------------------------------------

/**
 * The days a window covers, as UTC midnights, `to` excluded. The API answers one completed UTC
 * day per request and refuses today with a 400, and `planFetch` ends a day-granular window at
 * today's midnight — so excluding `to` is exactly "every completed day".
 */
export function creditDays(window: DateRange): Date[] {
  const days: Date[] = [];
  for (let d = window.from.getTime(); d < window.to.getTime(); d += 86_400_000) {
    days.push(new Date(d));
  }
  return days;
}

/**
 * The months to read funding for, `YYYY-MM`, ascending: every month the days touch, plus the
 * current month (it changes daily) and the one before (still settling in its first days).
 */
export function fundingMonths(days: readonly Date[], now: Date): string[] {
  const months = new Set(days.map((d) => d.toISOString().slice(0, 7)));
  const current = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const previous = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  months.add(current.toISOString().slice(0, 7));
  months.add(previous.toISOString().slice(0, 7));
  return [...months].sort();
}
