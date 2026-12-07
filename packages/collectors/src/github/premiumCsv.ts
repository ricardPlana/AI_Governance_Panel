import { createHash } from 'node:crypto';

import {
  cell,
  normalizeHeader,
  parseCsv,
  resolveColumns,
  rowKey,
  type FactValue,
} from '@aigov/core';

import { GITHUB_SURFACE_KEY } from './seats.js';

const COLLECTOR = 'github-premium-csv';

/**
 * Premium-request consumption, ingested from the billing UI's CSV export.
 *
 * This exists because Copilot **Business** has no usable per-user premium-request API: the
 * user-level endpoint excludes org-billed licences, and the enterprise billing endpoint needs a
 * scope that standalone Business orgs cannot hold (PLAN.md §2.1). The manual export is the only
 * complete source, so the collector ingests files rather than calling an endpoint.
 *
 * The export format is flagged `[VOLATILE]`: GitHub has changed premium-request billing semantics
 * mid-year before. Column matching is therefore tolerant of naming and order, but a file whose
 * required columns cannot be found fails loudly rather than importing zeroes.
 */

export interface PremiumRow {
  readonly day: string;
  readonly principalId: string;
  readonly login: string;
  readonly model: string | null;
  readonly requests: number;
  readonly exceedsQuota: boolean;
}

/** Accepted spellings per logical column, lower-cased and stripped of punctuation. */
const COLUMN_ALIASES: Record<string, readonly string[]> = {
  day: ['date', 'timestamp', 'day', 'usageat', 'usagedate'],
  login: ['user', 'username', 'login', 'handle', 'actor'],
  model: ['model', 'modelname'],
  requests: ['requests', 'requestsused', 'quantity', 'premiumrequests', 'totalrequests'],
  exceedsQuota: ['exceedsmonthlyquota', 'exceedsquota', 'overquota'],
};

/** Map logical column names to their index, or throw naming what is missing. */
export function mapColumns(header: readonly string[]): Record<string, number> {
  const table = { headers: header, index: new Map<string, number>(), rows: [] };
  header.forEach((h, i) => {
    const key = normalizeHeader(h);
    if (!table.index.has(key)) table.index.set(key, i);
  });
  return resolveColumns(table, COLUMN_ALIASES, ['day', 'login', 'requests']);
}

export function parsePremiumCsv(text: string): PremiumRow[] {
  const table = parseCsv(text);
  const columns = mapColumns(table.headers);
  const rows: PremiumRow[] = [];

  for (const line of table.rows) {
    const rawDay = cell(line, columns, 'day');
    const login = cell(line, columns, 'login');
    const requests = Number(cell(line, columns, 'requests'));
    if (!rawDay || !login || Number.isNaN(requests)) continue;

    rows.push({
      day: rawDay.slice(0, 10),
      // The export identifies people by login, not account id — so unlike the seats collector this
      // cannot key on the immutable numeric id. A rename between exports forks the principal, which
      // is a known limitation of the manual path rather than something the parser can fix.
      principalId: login,
      login,
      model: cell(line, columns, 'model'),
      requests,
      exceedsQuota: /^(true|yes|1)$/i.test(cell(line, columns, 'exceedsQuota') ?? ''),
    });
  }

  return rows;
}

/** Content hash used as the `fileHash` watermark, so a file is never ingested twice. */
export function fileHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Build principal-grain `panel.FactConsumption` rows.
 *
 * Cost is left null and derived later from `DimUnitRate`: the export reports quantities, and the
 * per-request overage rate is configuration that changes independently of the data.
 */
export function premiumFacts(
  rows: readonly PremiumRow[],
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    const principalKey = principalKeys.get(row.principalId);
    if (principalKey === undefined) continue;

    const [y, m, d] = row.day.split('-').map(Number);
    if (!y || !m || !d) continue;
    const dateKey = y * 10_000 + m * 100 + d;

    facts.push({
      RowKey: rowKey(
        'FactConsumption',
        'GitHubCopilot',
        dateKey,
        'principal',
        row.principalId,
        'premium_request',
        row.model,
      ),
      DateKey: dateKey,
      SurfaceKey: GITHUB_SURFACE_KEY,
      PrincipalKey: principalKey,
      AgentKey: null,
      Grain: 'principal',
      Unit: 'premium_request',
      Quantity: row.requests,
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
