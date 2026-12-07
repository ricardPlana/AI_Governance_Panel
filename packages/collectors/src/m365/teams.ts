import { rowKey, splitCsvLine, type FactValue } from '@aigov/core';

import { dayToDateKey } from './usage.js';

/**
 * `getTeamsUserActivityUserDetail` — collaboration volume per person.
 *
 * Not a Copilot report, and collected for what it says about Copilot: the people who collaborate
 * most in Teams are the ones a Teams Copilot licence would reach furthest, and the panel already
 * knows who holds no Copilot licence. Volume plus entitlement is a targeting signal; either alone
 * is not.
 *
 * Stored beside the tenant product entitlement rather than as Copilot facts, because it is the
 * same kind of thing: reference data about the whole tenant, joined on the UPN, and deliberately
 * outside the surfaces whose seat and adoption measures must keep counting only Copilot users.
 */
const COLLECTOR = 'm365-teams-activity';

export interface TeamsActivityRow {
  readonly upn: string;
  readonly lastActivityDate: string | null;
  readonly teamChatMessages: number;
  readonly privateChatMessages: number;
  readonly calls: number;
  readonly meetings: number;
  readonly isLicensed: boolean;
  readonly reportRefreshDate: string;
}

function index(header: readonly string[], name: string): number {
  return header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
}

function count(cell: string | undefined): number {
  const n = Number((cell ?? '').trim());
  return Number.isFinite(n) ? n : 0;
}

export function parseTeamsActivity(csv: string): TeamsActivityRow[] {
  const lines = csv
    .replace(/^\ufeff/, '')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  const header = splitCsvLine(lines[0] ?? '').map((h) => h.trim());
  if (header.length === 0) throw new Error('Teams activity report is empty.');

  const upnAt = index(header, 'User Principal Name');
  if (upnAt === -1) throw new Error('Teams activity report has no User Principal Name column.');
  const refreshAt = index(header, 'Report Refresh Date');
  const lastAt = index(header, 'Last Activity Date');
  const teamChatAt = index(header, 'Team Chat Message Count');
  const privateChatAt = index(header, 'Private Chat Message Count');
  const callAt = index(header, 'Call Count');
  const meetingAt = index(header, 'Meeting Count');
  const licensedAt = index(header, 'Is Licensed');

  const rows: TeamsActivityRow[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const upn = (cells[upnAt] ?? '').trim();
    if (!upn) continue;

    rows.push({
      upn: upn.toLowerCase(),
      lastActivityDate: (cells[lastAt] ?? '').trim() || null,
      teamChatMessages: count(cells[teamChatAt]),
      privateChatMessages: count(cells[privateChatAt]),
      calls: count(cells[callAt]),
      meetings: count(cells[meetingAt]),
      isLicensed: (cells[licensedAt] ?? '').trim().toLowerCase() === 'true',
      reportRefreshDate: (cells[refreshAt] ?? '').trim(),
    });
  }

  return rows;
}

export function teamsReportRefreshDate(csv: string): string {
  return parseTeamsActivity(csv)[0]?.reportRefreshDate ?? '';
}

/**
 * Collaboration volume as a product-shaped row, reusing `FactTenantProduct`.
 *
 * `Product` carries the measure name rather than a licence, which is a deliberate stretch of that
 * table: both are per-person tenant reference data keyed on the UPN and dated by a report refresh,
 * and a second near-identical table would earn nothing.
 *
 * `Kind` is what separates them, and it exists because the earlier claim — that the collector name
 * separated them — was true of the table and false of the views over it. Both KPI views resolved
 * the current snapshot as MAX(DateKey) across every row, so the day this report ran ahead of the
 * entitlement report, they sliced to a date holding nothing but these rows and reported that
 * nobody in the tenant held a Copilot licence. See migration 0011.
 */
export function teamsActivityFacts(
  rows: readonly TeamsActivityRow[],
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    if (!row.reportRefreshDate) continue;
    const dateKey = dayToDateKey(row.reportRefreshDate);

    const measures: [string, number][] = [
      ['teams:chat_messages', row.teamChatMessages + row.privateChatMessages],
      ['teams:calls', row.calls],
      ['teams:meetings', row.meetings],
    ];

    for (const [measure, value] of measures) {
      // Zero is a real answer here — someone licensed for Teams who attended no meetings is the
      // finding, not an absence — so zero rows are written rather than skipped.
      facts.push({
        RowKey: rowKey('FactTenantProduct', dateKey, row.upn, measure),
        DateKey: dateKey,
        Upn: row.upn,
        DisplayName: null,
        Product: measure,
        IsDeleted: false,
        LastActivityDate: row.lastActivityDate,
        Kind: 'activity',
        Collector: COLLECTOR,
        LoadedUtc: loadedUtc,
        Quantity: value,
      });
    }
  }

  return facts;
}
