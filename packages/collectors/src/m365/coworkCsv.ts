import { createHash } from 'node:crypto';

import { rowKey, splitCsvLine, type FactValue, type PrincipalInput } from '@aigov/core';

import { M365_SURFACE_KEY, dayToDateKey, isConcealed } from './usage.js';

/**
 * Copilot Cowork usage, from a manually downloaded CSV.
 *
 * Cowork has **no API of any kind**. Microsoft Graph exposes exactly three Copilot report methods
 * and none of them is Cowork; every plausible endpoint shape returns "Resource not found for the
 * segment" on both v1.0 and beta. The report exists only in the Microsoft 365 admin centre, with
 * an Export button. So this is the third surface in the estate fed by a human downloading a file,
 * alongside Copilot Studio credits and GitHub premium requests.
 *
 * The export is identified by content hash, so re-running on an unchanged file is a no-op rather
 * than a duplicate load.
 *
 * **Tasks are not credits.** A Cowork task is a conversation thread; the credits it consumes are
 * reported separately in Cost Management and are not in this file. Nothing here should be
 * presented as a euro figure.
 */
const COLLECTOR = 'm365-cowork-csv';

export interface CoworkRow {
  readonly principalId: string;
  readonly upn: string | null;
  readonly displayName: string | null;
  readonly isPseudonymized: boolean;
  readonly totalTasks: number;
  readonly scheduledTasks: number;
  readonly userInitiatedTasks: number;
  readonly activeDays: number;
  readonly lastActivityDate: string | null;
}

/**
 * Column aliases.
 *
 * The documented headers are listed first and matched case-insensitively. Aliases exist because
 * the header is the one thing a manual export can change without warning, and a rename should
 * degrade to a named error rather than to a column of silent zeros.
 */
const COLUMNS = {
  userId: ['User ID', 'User Id', 'UserPrincipalName', 'User Principal Name'],
  displayName: ['Display name', 'Display Name'],
  totalTasks: ['Total tasks', 'Total Tasks'],
  scheduledTasks: ['Scheduled tasks', 'Scheduled Tasks'],
  userInitiatedTasks: ['User-initiated tasks', 'User Initiated Tasks', 'User-Initiated Tasks'],
  activeDays: ['Active days', 'Active Days'],
  lastActivityDate: ['Last activity date', 'Last Activity Date'],
} as const satisfies Record<string, readonly string[]>;

type ColumnKey = keyof typeof COLUMNS;

function findColumn(header: readonly string[], names: readonly string[]): number {
  for (const name of names) {
    const at = header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
    if (at !== -1) return at;
  }
  return -1;
}

function count(cell: string | undefined): number {
  const n = Number((cell ?? '').replace(/[",\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

/**
 * Parse the export.
 *
 * Throws naming the header it actually received when a required column is missing. That is the
 * whole value of a loud failure here: the alternative is a table of zeros that looks like nobody
 * used Cowork, which is indistinguishable from the truth until someone acts on it.
 */
export function parseCoworkCsv(text: string): CoworkRow[] {
  const lines = text
    .replace(/^\ufeff/, '')
    .split('\n')
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) throw new Error('Cowork export is empty.');

  const header = splitCsvLine(lines[0] ?? '').map((h) => h.trim());
  const at = Object.fromEntries(
    Object.entries(COLUMNS).map(([key, names]) => [key, findColumn(header, names)]),
  ) as Record<ColumnKey, number>;

  for (const required of ['userId', 'totalTasks'] as const) {
    if (at[required] === -1) {
      throw new Error(
        `Cowork export has no "${COLUMNS[required][0]}" column. ` +
          `Header received: ${header.join(', ')}. ` +
          'Export from Microsoft 365 admin centre > Copilot > Cowork > Usage > Export.',
      );
    }
  }

  const rows: CoworkRow[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const userId = (cells[at['userId']] ?? '').trim();
    if (!userId) continue;

    // The tenant's conceal-user-details setting applies to this export too, exactly as it does to
    // the Graph reports: a concealed tenant yields a stable pseudonym instead of an address.
    const concealed = isConcealed(userId);
    rows.push({
      principalId: userId.toLowerCase(),
      upn: concealed ? null : userId.toLowerCase(),
      displayName: concealed ? null : (cells[at['displayName']] ?? '').trim() || null,
      isPseudonymized: concealed,
      totalTasks: count(cells[at['totalTasks']]),
      scheduledTasks: count(cells[at['scheduledTasks']]),
      userInitiatedTasks: count(cells[at['userInitiatedTasks']]),
      activeDays: count(cells[at['activeDays']]),
      lastActivityDate: (cells[at['lastActivityDate']] ?? '').trim() || null,
    });
  }

  return rows;
}

export function fileHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function principalsFromCowork(rows: readonly CoworkRow[]): PrincipalInput[] {
  return rows.map((row) => ({
    principalId: row.principalId,
    upn: row.upn,
    displayName: row.displayName,
    isPseudonymized: row.isPseudonymized,
  }));
}

/**
 * Per-person Cowork activity.
 *
 * Dated on the export's own `Last activity date` per row rather than on the run date, so
 * re-importing the same period converges instead of stacking a new snapshot each time. A row with
 * no activity date carries no date to key on and is skipped — it has no tasks either.
 */
export function coworkAdoptionFacts(
  rows: readonly CoworkRow[],
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    const principalKey = principalKeys.get(row.principalId);
    if (principalKey === undefined || !row.lastActivityDate) continue;

    const dateKey = dayToDateKey(row.lastActivityDate);
    facts.push({
      RowKey: rowKey(
        'FactAdoption',
        'M365Copilot',
        dateKey,
        'principal',
        'cowork',
        row.principalId,
      ),
      DateKey: dateKey,
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: principalKey,
      Grain: 'principal',
      Scope: 'cowork',
      ActiveFlag: row.totalTasks > 0,
      AdoptionPhase: null,
      AdoptionPhaseNumber: null,
      FeatureBreakdownJson: JSON.stringify({
        totalTasks: row.totalTasks,
        scheduledTasks: row.scheduledTasks,
        userInitiatedTasks: row.userInitiatedTasks,
        activeDays: row.activeDays,
        lastActivityDate: row.lastActivityDate,
      }),
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }

  return facts;
}

/**
 * Tasks as metered consumption, so Cowork sits beside the other surfaces in the unified model.
 *
 * `Unit='session'` because a Cowork task is a conversation thread, which is what that unit was
 * introduced for. Cost stays null: the credits a task consumes are billed through Cost Management
 * and are not in this export, so any euro figure here would be invented.
 */
export function coworkTaskFacts(
  rows: readonly CoworkRow[],
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    const principalKey = principalKeys.get(row.principalId);
    if (principalKey === undefined || !row.lastActivityDate || row.totalTasks === 0) continue;

    const dateKey = dayToDateKey(row.lastActivityDate);
    facts.push({
      RowKey: rowKey(
        'FactConsumption',
        'M365Copilot',
        dateKey,
        'principal',
        'cowork',
        row.principalId,
        'session',
      ),
      DateKey: dateKey,
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: principalKey,
      AgentKey: null,
      Grain: 'principal',
      Scope: 'cowork',
      Unit: 'session',
      Sku: null,
      Product: 'cowork',
      Quantity: row.totalTasks,
      Cost: null,
      CostGross: null,
      CostDiscount: null,
      Currency: null,
      CostEur: null,
      CostSource: 'computed',
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }

  return facts;
}
