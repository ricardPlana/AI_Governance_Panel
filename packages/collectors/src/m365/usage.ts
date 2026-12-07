import {
  cell,
  parseCsv,
  resolveColumns,
  rowKey,
  type FactValue,
  type PrincipalInput,
} from '@aigov/core';

export const M365_SURFACE_KEY = 2;
const COLLECTOR = 'm365-usage';

/**
 * Microsoft 365 Copilot usage, from
 * `getMicrosoft365CopilotUsageUserDetail(period='D28', version='v2')`.
 *
 * The v1.0 endpoint returns CSV with human-readable headers; only the beta endpoint returns JSON.
 * We use v1.0 because beta can change without notice, and this collector already tolerates header
 * renames.
 *
 * The report is a **rolling 28-day aggregate with no `since` parameter**, so there is no way to
 * ask for "everything since yesterday". Incrementality comes from the report's own refresh date:
 * if it has not advanced, the entire fetch is skipped.
 *
 * `[VERIFY]` The v2 prompt-count and agent-activity column names have not been confirmed against
 * a live response. They are matched tolerantly (any header ending in "prompt count") so a naming
 * difference degrades to a missing breakdown rather than a crash — but the first live capture
 * should confirm them and pin the aliases.
 */

/** Per-app activity columns. Values are last-activity dates, not counts. */
const APP_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  copilotChat: ['Copilot Chat Last Activity Date', 'copilotChatLastActivityDate'],
  teams: ['Microsoft Teams Copilot Last Activity Date', 'microsoftTeamsCopilotLastActivityDate'],
  word: ['Word Copilot Last Activity Date', 'wordCopilotLastActivityDate'],
  excel: ['Excel Copilot Last Activity Date', 'excelCopilotLastActivityDate'],
  powerPoint: ['PowerPoint Copilot Last Activity Date', 'powerPointCopilotLastActivityDate'],
  outlook: ['Outlook Copilot Last Activity Date', 'outlookCopilotLastActivityDate'],
  oneNote: ['OneNote Copilot Last Activity Date', 'oneNoteCopilotLastActivityDate'],
  loop: ['Loop Copilot Last Activity Date', 'loopCopilotLastActivityDate'],
};

const CORE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  reportRefreshDate: ['Report Refresh Date', 'reportRefreshDate'],
  userPrincipalName: ['User Principal Name', 'userPrincipalName'],
  displayName: ['Display Name', 'displayName'],
  lastActivityDate: ['Last Activity Date', 'lastActivityDate'],
  reportPeriod: ['Report Period', 'reportPeriod'],
};

export interface M365UsageRow {
  /** The only stable identifier the report offers — a UPN, or its hash when concealed. */
  readonly principalId: string;
  readonly upn: string | null;
  readonly displayName: string | null;
  readonly isPseudonymized: boolean;
  readonly reportRefreshDate: string;
  readonly lastActivityDate: string | null;
  readonly apps: Readonly<Record<string, string | null>>;
  readonly promptCounts: Readonly<Record<string, number>>;
  /**
   * Null when the report carries no prompt-count columns at all.
   *
   * The v2 report does not include them on every tenant — verified absent on ours — and a tolerant
   * column match turns that into a sum of nothing, which is 0. Zero prompts and "this report does
   * not measure prompts" are different facts, and only one of them means nobody is using Copilot.
   */
  readonly totalPrompts: number | null;
}

/**
 * Decide whether a tenant has concealed user details.
 *
 * When "conceal user details" is on, Graph replaces the UPN with an opaque per-tenant hash. That
 * hash is *stable* for a given user, which is what lets the panel keep working: joins key on this
 * value either way, so the only thing lost is the ability to render a human name.
 *
 * The heuristic is the absence of an `@`. A hash cannot be mistaken for an address, and a real UPN
 * always contains one.
 */
export function isConcealed(userPrincipalName: string): boolean {
  return !userPrincipalName.includes('@');
}

/** `2026-08-14` -> `20260814`. */
export function dayToDateKey(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) throw new Error(`Unparseable report date: ${day}`);
  return y * 10_000 + m * 100 + d;
}

/** Read the report refresh date without parsing the whole file, for the skip decision. */
export function reportRefreshDate(csv: string): string {
  const table = parseCsv(csv);
  const columns = resolveColumns(table, CORE_COLUMNS, ['reportRefreshDate']);
  const first = table.rows[0];
  const value = first ? cell(first, columns, 'reportRefreshDate') : null;
  if (!value) throw new Error('Usage report has no Report Refresh Date.');
  return value;
}

export function parseUsageDetail(csv: string): M365UsageRow[] {
  const table = parseCsv(csv);
  const columns = resolveColumns(table, { ...CORE_COLUMNS, ...APP_COLUMNS }, [
    'reportRefreshDate',
    'userPrincipalName',
  ]);

  // v2 adds per-app prompt counts whose exact spellings are unconfirmed; match them by shape so a
  // rename degrades to a missing breakdown rather than a crash.
  const promptColumns: [string, number][] = [];
  table.headers.forEach((header, at) => {
    if (/prompt\s*count|prompts?$/i.test(header)) promptColumns.push([header, at]);
  });

  const rows: M365UsageRow[] = [];

  for (const row of table.rows) {
    const upnCell = cell(row, columns, 'userPrincipalName');
    if (!upnCell) continue;

    const concealed = isConcealed(upnCell);
    const apps: Record<string, string | null> = {};
    for (const app of Object.keys(APP_COLUMNS)) {
      apps[app] = cell(row, columns, app);
    }

    const promptCounts: Record<string, number> = {};
    let promptTotal = 0;
    for (const [header, at] of promptColumns) {
      const value = Number(row[at]);
      if (!Number.isFinite(value)) continue;
      promptCounts[header] = value;
      promptTotal += value;
    }
    const totalPrompts = promptColumns.length === 0 ? null : promptTotal;

    const refreshDate = cell(row, columns, 'reportRefreshDate');
    if (!refreshDate) continue;

    rows.push({
      principalId: upnCell,
      upn: concealed ? null : upnCell,
      // A display name is still personal data; when the tenant conceals, it is absent anyway.
      displayName: concealed ? null : cell(row, columns, 'displayName'),
      isPseudonymized: concealed,
      reportRefreshDate: refreshDate,
      lastActivityDate: cell(row, columns, 'lastActivityDate'),
      apps,
      promptCounts,
      totalPrompts,
    });
  }

  return rows;
}

export function principalsFrom(rows: readonly M365UsageRow[]): PrincipalInput[] {
  return rows.map((r) => ({
    principalId: r.principalId,
    upn: r.upn,
    displayName: r.displayName,
    isPseudonymized: r.isPseudonymized,
  }));
}

/**
 * Build principal-grain `panel.FactAdoption` rows.
 *
 * A user counts as active if any surface shows activity, not merely if `lastActivityDate` is set:
 * the top-level field has been observed to lag the per-app fields, and treating a licensed user as
 * inactive is what drives the §5.2 reclaim list.
 */
export function adoptionFacts(
  rows: readonly M365UsageRow[],
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    const principalKey = principalKeys.get(row.principalId);
    if (principalKey === undefined) continue;

    const dateKey = dayToDateKey(row.reportRefreshDate);
    const anyAppActive = Object.values(row.apps).some((v) => v !== null);

    facts.push({
      RowKey: rowKey('FactAdoption', 'M365Copilot', dateKey, 'principal', row.principalId),
      DateKey: dateKey,
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: principalKey,
      Grain: 'principal',
      ActiveFlag: anyAppActive || row.lastActivityDate !== null || (row.totalPrompts ?? 0) > 0,
      FeatureBreakdownJson: JSON.stringify({
        lastActivityDate: row.lastActivityDate,
        apps: row.apps,
        promptCounts: row.promptCounts,
        totalPrompts: row.totalPrompts,
        isPseudonymized: row.isPseudonymized,
      }),
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }

  return facts;
}

/**
 * Build principal-grain `panel.FactConsumption` rows for prompt volume.
 *
 * Only emitted where the report actually carries a count. A user with no prompt data is not a user
 * with zero prompts — the column may simply be absent on this tenant's report version, and storing
 * a zero would be indistinguishable from a measurement.
 */
export function promptFacts(
  rows: readonly M365UsageRow[],
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    if (Object.keys(row.promptCounts).length === 0) continue;
    const principalKey = principalKeys.get(row.principalId);
    if (principalKey === undefined) continue;

    const dateKey = dayToDateKey(row.reportRefreshDate);
    facts.push({
      RowKey: rowKey(
        'FactConsumption',
        'M365Copilot',
        dateKey,
        'principal',
        row.principalId,
        'prompt',
      ),
      DateKey: dateKey,
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: principalKey,
      AgentKey: null,
      Grain: 'principal',
      Unit: 'prompt',
      Quantity: row.totalPrompts ?? 0,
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

/**
 * Build `panel.FactLicense` rows.
 *
 * Every row in this report is an assigned M365 Copilot licence — the report covers licensed users
 * and nobody else. Without these rows the surface has no licence dimension at all, which means
 * §5.2 cannot find idle licences and, more damagingly, §5.1 reports €0 spend for the most
 * expensive surface in the estate: there is nothing for the per-seat rate to multiply.
 *
 * `LastActivityDate` is the report's top-level field rather than the per-app maximum, because
 * that is what "last used Copilot at all" means; the per-app fields drive `ActiveFlag` instead.
 */
export function licenseFacts(
  rows: readonly M365UsageRow[],
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    const principalKey = principalKeys.get(row.principalId);
    if (principalKey === undefined) continue;

    const dateKey = dayToDateKey(row.reportRefreshDate);
    facts.push({
      RowKey: rowKey('FactLicense', 'M365Copilot', dateKey, row.principalId),
      DateKey: dateKey,
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: principalKey,
      Assigned: true,
      LastActivityDate: row.lastActivityDate,
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }

  return facts;
}
