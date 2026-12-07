import { createHash } from 'node:crypto';

import {
  cell,
  parseCsv,
  resolveColumns,
  rowKey,
  type FactValue,
  type PrincipalInput,
} from '@aigov/core';

import { M365_SURFACE_KEY, isConcealed } from './usage.js';

/**
 * Copilot Credits per person, from the Cost Management "Users & groups" export.
 *
 * Microsoft 365 admin centre → Copilot → Cost management → Consumption → Users & groups → Export.
 * Cowork and the other usage-billed Copilot services draw Copilot Credits; this export is the
 * per-person total across every service under the tenant's spending policies, for one period.
 *
 * The manual path exists until the Copilot Cost Management Graph API (beta) is consented. It is
 * keyed by person and **month**, so the two ways a month can be loaded converge on one row: the
 * "Month to date" export loads as the current month, and the closed month loaded later replaces
 * it. Year to date is refused — it overlaps every month.
 *
 * The export has **no period column**. The month comes from the rows' last-activity dates, which
 * the admin centre scopes to the period selected, and can be stated explicitly instead.
 */

const COLLECTOR = 'm365-copilot-credits-csv';

const COLUMNS: Readonly<Record<string, readonly string[]>> = {
  displayName: ['Display Name'],
  upn: ['User Principal Name'],
  limit: ['Monthly credit limit'],
  credits: ['Monthly credits used'],
  licence: ['Microsoft 365 Copilot license'],
  lastActivity: ['Last activity date'],
  sessions: ['Session Count'],
};

export interface CreditUserRow {
  readonly principalId: string;
  readonly upn: string | null;
  readonly displayName: string | null;
  readonly isPseudonymized: boolean;
  readonly credits: number;
  readonly sessions: number | null;
  readonly creditLimit: number | null;
  readonly lastActivityDate: string | null;
}

export interface CreditPeriod {
  /** `YYYY-MM`. */
  readonly month: string;
  /** `month` for a closed calendar month, `mtd` for the month still running. */
  readonly kind: 'month' | 'mtd';
  /** The last day the figures cover: month end, or the newest activity for month to date. */
  readonly asOf: string;
}

const num = (value: string | null): number | null => {
  if (value === null || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export function parseCreditUsersCsv(text: string): CreditUserRow[] {
  // A byte-order mark on the first header would hide "Display Name" from the column match.
  const table = parseCsv(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  let columns: Record<string, number>;
  try {
    columns = resolveColumns(table, COLUMNS, ['upn', 'credits']);
  } catch {
    throw new Error(
      `Not a Cost Management "Users & groups" export: it needs "User Principal Name" and ` +
        `"Monthly credits used". Header received: ${table.headers.join(', ')}`,
    );
  }

  const rows: CreditUserRow[] = [];
  for (const row of table.rows) {
    const upn = cell(row, columns, 'upn')?.trim();
    const credits = num(cell(row, columns, 'credits'));
    if (!upn || credits === null) continue;
    const concealed = isConcealed(upn);
    const last = cell(row, columns, 'lastActivity');
    rows.push({
      principalId: upn.toLowerCase(),
      upn: concealed ? null : upn.toLowerCase(),
      displayName: concealed ? null : cell(row, columns, 'displayName'),
      isPseudonymized: concealed,
      credits,
      sessions: num(cell(row, columns, 'sessions')),
      creditLimit: num(cell(row, columns, 'limit')),
      lastActivityDate: last && /^\d{4}-\d{2}-\d{2}/.test(last) ? last.slice(0, 10) : null,
    });
  }
  return rows;
}

function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
}

/**
 * Which month an export covers, and whether that month is closed.
 *
 * @param explicit `YYYY-MM` from the operator, when the dates cannot say (or say wrongly).
 */
export function creditPeriod(
  rows: readonly CreditUserRow[],
  now: Date,
  explicit?: string,
): CreditPeriod {
  const dates = rows.map((r) => r.lastActivityDate).filter((d): d is string => d !== null);
  const months = new Set(dates.map((d) => d.slice(0, 7)));

  let month = explicit;
  if (!month) {
    if (months.size === 0) {
      throw new Error('The export has no activity dates to tell its month; pass --month YYYY-MM.');
    }
    if (months.size > 1) {
      throw new Error(
        `The export's activity spans more than one month (${[...months].sort().join(', ')}), so it ` +
          'is not a single calendar month — "Year to date" would double-count. Export one month, ' +
          'or pass --month YYYY-MM if you are sure.',
      );
    }
    month = [...months][0]!;
  }
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`Month must be YYYY-MM, got "${month}".`);

  const current = now.toISOString().slice(0, 7);
  if (month === current) {
    const newest = dates
      .filter((d) => d.startsWith(month))
      .sort()
      .pop();
    return { month, kind: 'mtd', asOf: newest ?? now.toISOString().slice(0, 10) };
  }
  return { month, kind: 'month', asOf: monthEnd(month) };
}

export function principalsFromCredits(rows: readonly CreditUserRow[]): PrincipalInput[] {
  return rows.map((r) => ({
    principalId: r.principalId,
    upn: r.upn,
    displayName: r.displayName,
    isPseudonymized: r.isPseudonymized,
  }));
}

/** `panel.FactCopilotCredit` rows. `Service` is `all`: the Users export does not split by service. */
export function creditFactsFromUsers(
  rows: readonly CreditUserRow[],
  principalKeys: ReadonlyMap<string, number>,
  period: CreditPeriod,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const dateKey = Number(`${period.month.replace('-', '')}01`);
  const facts: Record<string, FactValue>[] = [];
  for (const r of rows) {
    const principalKey = principalKeys.get(r.principalId);
    if (principalKey === undefined) continue;
    facts.push({
      // No period kind and no as-of date in the key: month to date and the closed month must
      // collide, so the later file replaces the earlier one.
      RowKey: rowKey(
        'FactCopilotCredit',
        'M365Copilot',
        dateKey,
        'principal',
        r.principalId,
        'all',
      ),
      DateKey: dateKey,
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: principalKey,
      Grain: 'principal',
      Service: 'all',
      PeriodKind: period.kind,
      AsOfDate: new Date(`${period.asOf}T00:00:00Z`),
      Credits: r.credits,
      Sessions: r.sessions,
      CreditLimit: r.creditLimit,
      LastActivityDate: r.lastActivityDate ? new Date(`${r.lastActivityDate}T00:00:00Z`) : null,
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }
  return facts;
}

export function creditsFileHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
