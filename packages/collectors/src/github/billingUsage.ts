import { rowKey, type FactValue } from '@aigov/core';

import { GITHUB_SURFACE_KEY } from './seats.js';
import { dateKeyOf } from './seats.js';

/**
 * The enterprise billing usage endpoint — what GitHub actually charged, per SKU per day.
 *
 * This is the `CostSource='billed'` source for GitHub, and it outranks anything the rate card
 * computes. It is only served at enterprise scope (`/organizations/{org}/settings/billing/usage`
 * is 404) and only to the `manage_billing:copilot` token.
 *
 * Two properties of the payload matter:
 *
 *   * **There is no currency field.** Amounts are USD. `DimFxRate` converts, which is exactly why
 *     amendment A2 keeps native `Cost` + `Currency` beside the derived `CostEur`.
 *   * **AI Credits currently bill at zero** while consumption sits inside the included allowance.
 *     The quantity is still reported, so credit burn is measurable before it is chargeable — a
 *     panel watching only euros would show nothing until the month it suddenly showed a lot.
 */
const COLLECTOR = 'github-billing';

export interface UsageItem {
  readonly date: string;
  readonly product: string;
  readonly sku: string;
  readonly quantity: number;
  readonly unitType: string;
  readonly pricePerUnit: number;
  readonly grossAmount: number;
  readonly discountAmount: number;
  readonly netAmount: number;
  readonly organizationName?: string;
  readonly repositoryName?: string;
}

/**
 * Map a billing SKU onto a unit the data model already knows.
 *
 * Anything unrecognised returns null and is skipped rather than guessed into `license`: an unknown
 * SKU priced as a seat would quietly inflate licence cost, and `vw_Kpi_UnpricedConsumption` exists
 * to surface gaps like this rather than have the collector paper over them.
 */
export function unitForSku(sku: string, unitType: string): string | null {
  if (/credit/i.test(sku) || /AICredits/i.test(unitType)) return 'copilot_credit';
  if (/UserMonths/i.test(unitType)) return 'license';
  if (/Minutes/i.test(unitType)) return 'session';
  return null;
}

/**
 * Every product is collected, tagged with the product the API reported.
 *
 * Filtering to `product === 'copilot'` here used to drop the Enterprise Cloud seat, which is not
 * optional: a Copilot Business seat requires a GHEC seat, so the cash cost of a Copilot-enabled
 * developer is USD 21 + USD 19, and the panel was counting USD 19. Discarding the rest at
 * collection time also meant any later question about Actions spend needed a fresh backfill.
 *
 * The distinction the CFO needs is a *view* concern — Copilot-only cost and fully-loaded developer
 * cost are both real, and both are reported — so it belongs downstream of the fact table, not in
 * the collector.
 */
export function isBillableItem(item: UsageItem): boolean {
  return unitForSku(item.sku, item.unitType) !== null;
}

/**
 * One fact per organization, day and SKU.
 *
 * The endpoint is enterprise-scoped and splits a SKU's day into one line per organization and per
 * repository — Actions minutes per repo, a seat SKU per org. Two consequences:
 *
 *   * **Lines are summed onto one row per organization, day and SKU.** Keyed on the day and SKU
 *     alone they collided on RowKey and the MERGE refused the whole month. Repository detail is
 *     not modelled anywhere downstream, so summing loses nothing a view reads.
 *   * **Each row carries its own organization.** Every organization in the enterprise is billed
 *     here, not only the configured ones; labelling them all with `org` attributed other
 *     organizations' spend to it. `org` is only the fallback for a line that names none.
 */
export function billingFacts(
  items: readonly UsageItem[],
  org: string,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const byKey = new Map<string, Record<string, FactValue>>();

  for (const item of items) {
    const unit = unitForSku(item.sku, item.unitType);
    if (unit === null) continue;

    const dateKey = dateKeyOf(item.date);
    const scope = item.organizationName?.trim() || org;
    // The SKU is part of the key: "Copilot Business" and "Copilot AI Credits" are separate
    // charges on the same day and must not collapse onto one row.
    const key = rowKey(
      'FactConsumption',
      'GitHubCopilot',
      dateKey,
      'tenant',
      scope,
      unit,
      item.sku,
    );

    const existing = byKey.get(key);
    if (existing) {
      existing['Quantity'] = Number(existing['Quantity']) + item.quantity;
      existing['Cost'] = Number(existing['Cost']) + item.netAmount;
      existing['CostGross'] = Number(existing['CostGross']) + item.grossAmount;
      existing['CostDiscount'] = Number(existing['CostDiscount']) + item.discountAmount;
      continue;
    }

    byKey.set(key, {
      RowKey: key,
      DateKey: dateKey,
      SurfaceKey: GITHUB_SURFACE_KEY,
      PrincipalKey: null,
      AgentKey: null,
      Grain: 'tenant',
      Scope: scope,
      Unit: unit,
      Sku: item.sku,
      Product: item.product,
      Quantity: item.quantity,
      // Net is what was charged; gross and the discount are what make the included allowance
      // visible. A month inside the allowance nets to zero, which without the gross figure is
      // indistinguishable from a month of no usage at all.
      Cost: item.netAmount,
      CostGross: item.grossAmount,
      CostDiscount: item.discountAmount,
      Currency: 'USD',
      CostEur: null,
      CostSource: 'billed',
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }

  return [...byKey.values()];
}
