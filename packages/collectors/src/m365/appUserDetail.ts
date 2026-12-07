import { cell, parseCsv, resolveColumns, rowKey, type FactValue } from '@aigov/core';

import { dayToDateKey, isConcealed } from './usage.js';

export const M365_APP_COLLECTOR = 'm365-app-detail';

/**
 * Office app activity per person, from `getM365AppUserDetail(period='D30')`.
 *
 * Answers a question no Copilot report can: whether the person holding a Copilot licence opens the
 * applications it is sold to improve. A licence for someone who never opens Word is a different
 * conversation from one for a daily Excel user, and until now the panel could see only the second
 * half of that sentence.
 *
 * **Its per-app columns are Yes/No over the whole period, not dates.** Every other M365 report in
 * this project carries last-activity dates, and reading these the same way would silently turn
 * "Yes" into an unparseable date and every person into a non-user. The window is whatever `period`
 * was requested, so a `No` means "did not open Word in these 30 days" — not "never opens Word".
 *
 * The report covers people with Office activity, not the whole tenant: about three in five
 * accounts. Absence from it is therefore *no measurement*, which is why the view that consumes
 * these rows must keep "opened nothing" and "not in the report" apart. See vw_Kpi_M365AppFootprint.
 *
 * The per-app-per-platform columns (`Word (Mac)` and its 23 siblings) are deliberately not
 * collected. No governance question in §5 turns on which device someone opened Word on, and they
 * would quadruple the row count to say so.
 */

/** Yes/No per application, over the whole report period. */
const APP_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  outlook: ['Outlook', 'outlook'],
  word: ['Word', 'word'],
  excel: ['Excel', 'excel'],
  powerPoint: ['PowerPoint', 'powerPoint'],
  oneNote: ['OneNote', 'oneNote'],
  teams: ['Teams', 'teams'],
};

/** `apps` key -> the `Product` value its fact row carries. */
const PRODUCT_OF: Readonly<Record<string, string>> = {
  outlook: 'app:outlook',
  word: 'app:word',
  excel: 'app:excel',
  powerPoint: 'app:powerpoint',
  oneNote: 'app:onenote',
  teams: 'app:teams',
};

const CORE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  reportRefreshDate: ['Report Refresh Date', 'reportRefreshDate'],
  userPrincipalName: ['User Principal Name', 'userPrincipalName'],
  lastActivationDate: ['Last Activation Date', 'lastActivationDate'],
  lastActivityDate: ['Last Activity Date', 'lastActivityDate'],
};

export interface M365AppUserRow {
  /** A UPN, or the tenant's stable opaque hash when user details are concealed. */
  readonly principalId: string;
  readonly upn: string | null;
  readonly isPseudonymized: boolean;
  readonly reportRefreshDate: string;
  /**
   * When Office was last *activated* on a device — not used. Kept because a recent activation with
   * no activity is its own finding, and because storing it stops the next reader reaching for it
   * as if it were usage.
   */
  readonly lastActivationDate: string | null;
  readonly lastActivityDate: string | null;
  /** True when the person opened that app at least once in the report period. */
  readonly apps: Readonly<Record<string, boolean>>;
}

/** The report answers `Yes`/`No`; anything else is treated as not used rather than guessed. */
function isYes(value: string | null): boolean {
  return value?.trim().toLowerCase() === 'yes';
}

/** Read the refresh date without parsing the whole file, for the skip decision. */
export function appReportRefreshDate(csv: string): string {
  const table = parseCsv(csv);
  const columns = resolveColumns(table, CORE_COLUMNS, ['reportRefreshDate']);
  const first = table.rows[0];
  const value = first ? cell(first, columns, 'reportRefreshDate') : null;
  if (!value) throw new Error('App user detail report has no Report Refresh Date.');
  return value;
}

export function parseAppUserDetail(csv: string): M365AppUserRow[] {
  const table = parseCsv(csv);
  const columns = resolveColumns(table, { ...CORE_COLUMNS, ...APP_COLUMNS }, [
    'reportRefreshDate',
    'userPrincipalName',
  ]);

  const rows: M365AppUserRow[] = [];

  for (const row of table.rows) {
    const upnCell = cell(row, columns, 'userPrincipalName');
    if (!upnCell) continue;

    const refreshDate = cell(row, columns, 'reportRefreshDate');
    if (!refreshDate) continue;

    const concealed = isConcealed(upnCell);
    const apps: Record<string, boolean> = {};
    for (const app of Object.keys(APP_COLUMNS)) {
      apps[app] = isYes(cell(row, columns, app));
    }

    rows.push({
      principalId: upnCell,
      upn: concealed ? null : upnCell,
      isPseudonymized: concealed,
      reportRefreshDate: refreshDate,
      lastActivationDate: cell(row, columns, 'lastActivationDate'),
      lastActivityDate: cell(row, columns, 'lastActivityDate'),
      apps,
    });
  }

  return rows;
}

/**
 * Build `panel.FactTenantProduct` rows at `Kind = 'activity'`.
 *
 * The same table the entitlement snapshot lives in, joined on the UPN, which is the whole point:
 * "holds a Copilot licence and has not opened Word in thirty days" is then one query rather than a
 * cross-source reconciliation. `Kind` is what keeps the two apart — see migration 0011.
 *
 * A `Quantity` of 0 is written for an app the person did not open, deliberately. The report was
 * asked and answered; a missing row would mean something else entirely, and the difference between
 * "did not open PowerPoint" and "is not in this report" is the difference between a reclaim
 * candidate and a person nobody has measured.
 */
export function appActivityFacts(
  rows: readonly M365AppUserRow[],
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    if (!row.reportRefreshDate) continue;
    const dateKey = dayToDateKey(row.reportRefreshDate);

    for (const [app, used] of Object.entries(row.apps)) {
      const product = PRODUCT_OF[app];
      if (!product) continue;

      facts.push({
        RowKey: rowKey('FactTenantProduct', dateKey, row.principalId, product),
        DateKey: dateKey,
        Upn: row.principalId,
        // The report has no Display Name column, and deriving one from the UPN would put personal
        // data in a field the source never supplied.
        DisplayName: null,
        Product: product,
        IsDeleted: false,
        LastActivityDate: row.lastActivityDate,
        Kind: 'activity',
        Quantity: used ? 1 : 0,
        Collector: M365_APP_COLLECTOR,
        LoadedUtc: loadedUtc,
      });
    }
  }

  return facts;
}
