import { rowKey, splitCsvLine, type FactValue } from '@aigov/core';

import { dayToDateKey } from './usage.js';

/**
 * `getOffice365ActiveUserDetail` — every licensed user and the products assigned to them.
 *
 * The Copilot reports answer "who uses Copilot" and can never answer "who does not have it",
 * because they only return rows for licensed users. This report returns the whole tenant, which is
 * the other half of a licence decision: three hundred active people, fifty-one Copilot licences,
 * and no way to see the gap without it.
 *
 * `Assigned Products` arrives as a `+`-delimited list in one cell. It is split into a row per
 * product, because a delimited string cannot be grouped, counted, or filtered — and "how many
 * people hold the Studio viral trial" is exactly the sort of question this exists to answer.
 */
const COLLECTOR = 'm365-tenant-products';

export interface TenantUser {
  readonly upn: string;
  readonly displayName: string | null;
  readonly isDeleted: boolean;
  readonly lastActivityDate: string | null;
  readonly products: readonly string[];
  readonly reportRefreshDate: string;
}

/** The activity columns worth reducing to a single "last seen anywhere" date. */
const ACTIVITY_COLUMNS = [
  'Exchange Last Activity Date',
  'OneDrive Last Activity Date',
  'SharePoint Last Activity Date',
  'Teams Last Activity Date',
  'Yammer Last Activity Date',
];

function index(header: readonly string[], name: string): number {
  return header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
}

export function parseTenantUsers(csv: string): TenantUser[] {
  const lines = csv
    .replace(/^\ufeff/, '')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  const header = splitCsvLine(lines[0] ?? '').map((h) => h.trim());
  if (header.length === 0) throw new Error('Office 365 active user report is empty.');

  const upnAt = index(header, 'User Principal Name');
  if (upnAt === -1) throw new Error('Office 365 report has no User Principal Name column.');
  const nameAt = index(header, 'Display Name');
  const deletedAt = index(header, 'Is Deleted');
  const productsAt = index(header, 'Assigned Products');
  const refreshAt = index(header, 'Report Refresh Date');
  const activityAt = ACTIVITY_COLUMNS.map((c) => index(header, c)).filter((i) => i !== -1);

  const out: TenantUser[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const upn = (cells[upnAt] ?? '').trim();
    if (!upn) continue;

    // The most recent activity across any service. A person quiet in Teams but working in Exchange
    // is not inactive, and taking one service's date would say they were.
    const dates = activityAt
      .map((i) => (cells[i] ?? '').trim())
      .filter((d) => d.length > 0)
      .sort();
    const lastActivityDate = dates.length > 0 ? (dates[dates.length - 1] ?? null) : null;

    out.push({
      upn: upn.toLowerCase(),
      displayName: (cells[nameAt] ?? '').trim() || null,
      isDeleted: (cells[deletedAt] ?? '').trim().toLowerCase() === 'true',
      lastActivityDate,
      products: (cells[productsAt] ?? '')
        .replace(/^"|"$/g, '')
        .split('+')
        .map((p) => p.trim())
        .filter((p) => p.length > 0),
      reportRefreshDate: (cells[refreshAt] ?? '').trim(),
    });
  }

  return out;
}

/** The refresh date, for the skip decision, without parsing the whole file. */
export function tenantReportRefreshDate(csv: string): string {
  const rows = parseTenantUsers(csv);
  return rows[0]?.reportRefreshDate ?? '';
}

export function tenantProductFacts(
  users: readonly TenantUser[],
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const user of users) {
    if (!user.reportRefreshDate) continue;
    const dateKey = dayToDateKey(user.reportRefreshDate);

    // A user with no products still gets a row, under a sentinel, so "licensed for nothing" is
    // visible rather than being an absence indistinguishable from the person not existing.
    const products = user.products.length > 0 ? user.products : ['(none)'];
    for (const product of products) {
      facts.push({
        RowKey: rowKey('FactTenantProduct', dateKey, user.upn, product),
        DateKey: dateKey,
        Upn: user.upn,
        DisplayName: user.displayName,
        Product: product,
        IsDeleted: user.isDeleted,
        LastActivityDate: user.lastActivityDate,
        Kind: 'entitlement',
        Collector: COLLECTOR,
        LoadedUtc: loadedUtc,
      });
    }
  }

  return facts;
}
