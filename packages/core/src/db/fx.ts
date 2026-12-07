import { query } from './client.js';

/**
 * Currency conversion (amendment A2).
 *
 * GitHub bills in USD, Azure and M365 in EUR, and "billed € beats computed €" guarantees that
 * mixed-currency billed data arrives. Converting at config-authoring time would bake an
 * unattributable number into the data; a dated rate table makes "why does this say €4,200 when
 * the invoice said $4,500" answerable from a row.
 *
 * Rates are effective-dated. The rate applied to a cost is the most recent one *not after* the
 * date of that cost, so restating history does not silently move last quarter's totals.
 */

export interface FxRate {
  readonly currency: string;
  readonly validFrom: string;
  readonly eurPer1: number;
}

export type FxTable = ReadonlyMap<string, readonly FxRate[]>;

/** Load all rates, newest first per currency. */
export async function loadFxRates(): Promise<FxTable> {
  const rows = await query<{ Currency: string; ValidFrom: Date; EurPer1: number }>(
    `SELECT Currency, ValidFrom, EurPer1 FROM panel.DimFxRate ORDER BY Currency, ValidFrom DESC`,
  );

  const table = new Map<string, FxRate[]>();
  for (const row of rows) {
    const currency = row.Currency.trim().toUpperCase();
    const validFrom =
      row.ValidFrom instanceof Date
        ? (row.ValidFrom.toISOString().split('T')[0] ?? '')
        : String(row.ValidFrom).slice(0, 10);
    const list = table.get(currency) ?? [];
    list.push({ currency, validFrom, eurPer1: Number(row.EurPer1) });
    table.set(currency, list);
  }
  return table;
}

/**
 * Convert an amount to euros, or null when no rate covers that date.
 *
 * Returning null rather than falling back to 1.0 is deliberate: a missing rate is a configuration
 * gap, and pretending a dollar is a euro would understate spend by roughly a tenth while looking
 * entirely plausible. A null propagates to the dashboard as absent data, which is noticed.
 */
export function toEur(
  amount: number | null,
  currency: string | null,
  onDate: string,
  rates: FxTable,
): number | null {
  if (amount === null || currency === null) return null;

  const code = currency.trim().toUpperCase();
  if (code === 'EUR') return amount;

  const applicable = rates.get(code)?.find((r) => r.validFrom <= onDate);
  return applicable ? amount * applicable.eurPer1 : null;
}

/** `20260813` -> `2026-08-13`, the form effective-dating compares on. */
export function dateKeyToIso(dateKey: number): string {
  const s = String(dateKey);
  if (s.length !== 8) throw new Error(`Not a date key: ${dateKey}`);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}
