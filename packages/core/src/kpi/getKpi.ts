import { query } from '../db/client.js';
import { KPIS, type KpiName } from './registry.js';

export interface KpiQuery {
  /** Inclusive lower bound, `YYYY-MM-DD`. Ignored by KPIs with no date range. */
  readonly from?: string;
  /** Inclusive upper bound, `YYYY-MM-DD`. */
  readonly to?: string;
  /** Row cap. Defaults to 5000 — enough for a 90-day daily series across four surfaces. */
  readonly limit?: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_LIMIT = 5000;
const MAX_LIMIT = 50_000;

/**
 * Read a KPI.
 *
 * The only dynamic SQL here is the view name and ORDER BY, both taken from the registry rather
 * than from the caller — a KPI name that is not a registry key is rejected before any SQL is
 * built. Everything a caller supplies is a bound parameter.
 *
 * This function deliberately contains no arithmetic. If a number needs computing, it belongs in
 * the view; the moment a calculation appears here it exists in two places and they drift.
 */
export async function getKpi<T = Record<string, unknown>>(
  name: KpiName,
  options: KpiQuery = {},
): Promise<T[]> {
  const definition = KPIS[name];
  if (!definition) throw new Error(`Unknown KPI: ${String(name)}`);

  const params: Record<string, unknown> = {};
  const where: string[] = [];

  if (definition.dateRange) {
    if (options.from) {
      if (!ISO_DATE.test(options.from)) throw new Error(`Invalid 'from' date: ${options.from}`);
      params['from'] = options.from;
      where.push('[Date] >= @from');
    }
    if (options.to) {
      if (!ISO_DATE.test(options.to)) throw new Error(`Invalid 'to' date: ${options.to}`);
      params['to'] = options.to;
      where.push('[Date] <= @to');
    }
  } else if (options.from || options.to) {
    throw new Error(`KPI '${name}' has no date range to narrow.`);
  }

  const limit = Math.min(Math.max(1, options.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
  const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  return query<T>(
    `SELECT TOP (${limit}) * FROM panel.${definition.view} ${clause} ORDER BY ${definition.orderBy}`,
    params,
  );
}
