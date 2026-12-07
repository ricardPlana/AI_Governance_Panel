import { rowKey, splitCsvLine, type FactValue } from '@aigov/core';

import { M365_SURFACE_KEY, dayToDateKey } from './usage.js';

/**
 * `getMicrosoft365CopilotUserCountTrend` — daily enabled and active users, per application.
 *
 * The user-detail report the panel started with is a **snapshot**: one row per person carrying
 * last-activity dates, republished daily. It can say who is active now and it cannot say what
 * adoption did last week, which is why the M365 page had a single bar chart and no history.
 *
 * This endpoint answers that directly, with thirty days of daily counts for each Copilot surface.
 * Nothing else in the Graph reporting API carries per-user consumption — no prompt counts, no
 * token or credit figures, on v1.0 or beta — so adoption breadth is the measure available for
 * this surface, and the panel should report it well rather than imply a depth that is not there.
 *
 * **Enabled** is who holds a licence for that app; **active** is who used it. The gap between
 * them is the licence-efficiency question, per application and per day.
 */
const COLLECTOR = 'm365-trend';

/** The applications the report breaks out, and the column prefix each uses. */
const APPS: Readonly<Record<string, string>> = {
  copilotChat: 'Copilot Chat',
  teams: 'Microsoft Teams',
  word: 'Word',
  excel: 'Excel',
  powerPoint: 'PowerPoint',
  outlook: 'Outlook',
  oneNote: 'OneNote',
  loop: 'Loop',
  anyApp: 'Any App',
};

export interface TrendDay {
  readonly reportDate: string;
  readonly reportRefreshDate: string;
  /** Per app: how many users hold a licence, and how many used it that day. */
  readonly apps: Readonly<Record<string, { enabled: number; active: number }>>;
}

function headerIndex(header: readonly string[], name: string): number {
  return header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
}

/**
 * Parse the trend CSV.
 *
 * A day whose columns are absent yields no entry for that app rather than a zero: the report has
 * gained and lost application columns over time, and a missing column is silence, not disuse.
 */
export function parseTrend(csv: string): TrendDay[] {
  const lines = csv
    .replace(/^\ufeff/, '')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  const header = splitCsvLine(lines[0] ?? '');
  if (header.length === 0) throw new Error('Copilot trend report is empty.');

  const dateAt = headerIndex(header, 'Report Date');
  const refreshAt = headerIndex(header, 'Report Refresh Date');
  if (dateAt === -1) throw new Error('Copilot trend report has no Report Date column.');

  const out: TrendDay[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const reportDate = (cells[dateAt] ?? '').trim();
    if (!reportDate) continue;

    const apps: Record<string, { enabled: number; active: number }> = {};
    for (const [app, prefix] of Object.entries(APPS)) {
      const enabledAt = headerIndex(header, `${prefix} Enabled Users`);
      const activeAt = headerIndex(header, `${prefix} Active Users`);
      if (enabledAt === -1 || activeAt === -1) continue;

      const enabled = Number((cells[enabledAt] ?? '').trim());
      const active = Number((cells[activeAt] ?? '').trim());
      if (!Number.isFinite(enabled) || !Number.isFinite(active)) continue;
      apps[app] = { enabled, active };
    }

    out.push({
      reportDate,
      reportRefreshDate: (cells[refreshAt] ?? '').trim(),
      apps,
    });
  }

  return out;
}

/**
 * Tenant-grain adoption rows, one per day.
 *
 * `Grain='tenant'` and no principal: these are counts of people, not rows about them. The
 * per-person rows for the same surface come from the user-detail report, and the `Grain` column is
 * what stops a distinct-user measure counting both.
 */
export function trendFacts(
  days: readonly TrendDay[],
  loadedUtc: Date,
): Record<string, FactValue>[] {
  return days.map((day) => {
    const dateKey = dayToDateKey(day.reportDate);
    const anyApp = day.apps['anyApp'];

    return {
      RowKey: rowKey('FactAdoption', 'M365Copilot', dateKey, 'tenant', 'trend'),
      DateKey: dateKey,
      SurfaceKey: M365_SURFACE_KEY,
      PrincipalKey: null,
      Grain: 'tenant',
      Scope: null,
      ActiveFlag: (anyApp?.active ?? 0) > 0,
      AdoptionPhase: null,
      AdoptionPhaseNumber: null,
      FeatureBreakdownJson: JSON.stringify({
        reportRefreshDate: day.reportRefreshDate,
        apps: day.apps,
      }),
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    };
  });
}
