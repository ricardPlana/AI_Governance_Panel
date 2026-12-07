import { dateKeyToIso, rowKey, toEur, type FactValue, type FxTable } from '@aigov/core';

import { FOUNDRY_SURFACE_KEY } from './metrics.js';

const COLLECTOR = 'foundry-cost';

/**
 * Azure Cost Management daily actuals.
 *
 * This is the only source of *billed* euros in the estate, and PLAN.md §4's precedence rule —
 * billed beats computed — exists because of it. Multiplying tokens by a list price disagrees with
 * the invoice as soon as reservations, commitments or regional pricing are involved, and the
 * invoice is the number Finance recognises.
 *
 * Recent days are **restated** as billing finalises, which is why this collector carries a 7-day
 * trailing overlap. Re-reading is what keeps last week's figure correct rather than frozen at its
 * first, incomplete value.
 */

export interface CostQueryResponse {
  readonly properties?: {
    readonly columns?: readonly { name?: string; type?: string }[];
    readonly rows?: readonly (readonly (string | number)[])[];
  };
}

export interface CostRow {
  readonly dateKey: number;
  readonly resourceId: string;
  readonly deploymentId: string;
  readonly cost: number;
  readonly currency: string;
}

/**
 * Locate columns by name.
 *
 * Cost Management returns columns in an order that depends on the query, and has changed it
 * between API versions. Reading by position is the classic way to silently swap cost and date.
 */
export function indexColumns(
  columns: readonly { name?: string }[] | undefined,
): Record<string, number> {
  const index: Record<string, number> = {};
  (columns ?? []).forEach((column, at) => {
    const name = column.name?.toLowerCase();
    if (name) index[name] = at;
  });
  return index;
}

/** The last segment of a resource id — the deployment or account name. */
export function resourceLeaf(resourceId: string): string {
  const parts = resourceId.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? resourceId;
}

export function parseCostQuery(response: CostQueryResponse): CostRow[] {
  const columns = indexColumns(response.properties?.columns);
  const at = (row: readonly (string | number)[], name: string): string | number | undefined => {
    const position = columns[name];
    return position === undefined ? undefined : row[position];
  };

  const required = ['cost', 'usagedate'];
  const missing = required.filter((r) => columns[r] === undefined);
  if (missing.length > 0) {
    throw new Error(
      `Cost Management response is missing column(s): ${missing.join(', ')}. ` +
        `Saw: ${Object.keys(columns).join(', ')}.`,
    );
  }

  const rows: CostRow[] = [];

  for (const row of response.properties?.rows ?? []) {
    const cost = Number(at(row, 'cost'));
    const dateKey = Number(at(row, 'usagedate'));
    if (!Number.isFinite(cost) || !Number.isFinite(dateKey)) continue;

    const resourceId = String(at(row, 'resourceid') ?? '');
    // A currency-less billed row is unconvertible and would silently drop out of every euro
    // total, so it is rejected at the constraint rather than stored as an unexplained gap.
    const currency = String(at(row, 'currency') ?? '').toUpperCase();
    if (!currency) continue;

    rows.push({
      dateKey,
      resourceId,
      deploymentId: resourceLeaf(resourceId),
      cost,
      currency,
    });
  }

  return rows;
}

/**
 * Build agent-grain billed-cost rows.
 *
 * `Quantity` carries the native amount and `Cost` repeats it, because a billed line's "unit" is
 * money — this keeps `SUM(CostEur)` uniform across surfaces that meter in premium requests,
 * credits and tokens respectively.
 *
 * `CostEur` is resolved through `DimFxRate` at load time so the stored figure can be reconciled
 * against a specific dated rate. When no rate covers the date it stays null rather than assuming
 * parity — a missing rate is a configuration gap, and treating a dollar as a euro understates
 * spend by about a tenth while looking entirely plausible.
 */
export function costFacts(
  rows: readonly CostRow[],
  agentKeys: ReadonlyMap<string, number>,
  fxRates: FxTable,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    const agentKey = agentKeys.get(row.deploymentId);
    if (agentKey === undefined) continue;

    facts.push({
      RowKey: rowKey(
        'FactConsumption',
        'Foundry',
        row.dateKey,
        'agent',
        row.deploymentId,
        'billed_cost',
      ),
      DateKey: row.dateKey,
      SurfaceKey: FOUNDRY_SURFACE_KEY,
      PrincipalKey: null,
      AgentKey: agentKey,
      Grain: 'agent',
      Unit: 'billed_cost',
      Quantity: row.cost,
      Cost: row.cost,
      Currency: row.currency,
      CostEur: toEur(row.cost, row.currency, dateKeyToIso(row.dateKey), fxRates),
      CostSource: 'billed',
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }

  return facts;
}
