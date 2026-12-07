/**
 * Load config/*.json into the tables the KPI views read.
 *
 *   npm run config:sync
 *
 * The JSON files are the human-editable source of truth; these tables are their queryable form.
 * Rates and capacity are effective-dated, so syncing adds rows rather than replacing them —
 * restating a rate must not silently move last quarter's totals. Budgets are current-value only
 * and are replaced.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  AccountClassesConfig,
  BudgetsConfig,
  RatesConfig,
  SURFACE_KEYS,
  closePool,
  parseConfig,
  query,
  type Surface,
} from '@aigov/core';

const CONFIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'config');

async function readConfig<T>(name: string, schema: Parameters<typeof parseConfig>[0]): Promise<T> {
  const raw = JSON.parse(await readFile(join(CONFIG, name), 'utf8')) as unknown;
  return parseConfig(schema, raw, `config/${name}`) as T;
}

try {
  const rates = await readConfig<RatesConfig>('rates.json', RatesConfig);
  const budgets = await readConfig<BudgetsConfig>('budgets.json', BudgetsConfig);
  const accountClasses = await readConfig<AccountClassesConfig>(
    'account-classes.json',
    AccountClassesConfig,
  );

  /* Account classification rules are replaced wholesale, unlike rates and capacity. Those are
     effective-dated because restating one would rewrite what a past month was based on; a rule
     saying "room-* is a meeting room" carries no such history, and leaving a deleted rule behind
     would keep excluding an account the file no longer mentions. */
  await query(
    `DELETE FROM panel.DimAccountClass
     WHERE NOT EXISTS (
       SELECT 1 FROM (VALUES ${accountClasses.rules
         .map((_, i) => `(@m${i}, @p${i})`)
         .join(', ')}) AS s (MatchOn, Pattern)
       WHERE s.MatchOn = panel.DimAccountClass.MatchOn AND s.Pattern = panel.DimAccountClass.Pattern
     );`,
    Object.fromEntries(
      accountClasses.rules.flatMap((r, i) => [
        [`m${i}`, r.matchOn],
        [`p${i}`, r.pattern],
      ]),
    ),
  );

  for (const rule of accountClasses.rules) {
    await query(
      `MERGE panel.DimAccountClass WITH (HOLDLOCK) AS t
       USING (SELECT @matchOn AS MatchOn, @pattern AS Pattern) AS s
         ON t.MatchOn = s.MatchOn AND t.Pattern = s.Pattern
       WHEN MATCHED THEN UPDATE SET AccountClass = @accountClass, Reason = @reason,
                                    UpdatedUtc = SYSUTCDATETIME()
       WHEN NOT MATCHED THEN INSERT (MatchOn, Pattern, AccountClass, Reason)
         VALUES (@matchOn, @pattern, @accountClass, @reason);`,
      {
        matchOn: rule.matchOn,
        pattern: rule.pattern,
        accountClass: rule.class,
        reason: rule.reason,
      },
    );
  }

  for (const rate of rates.fxRates) {
    await query(
      `MERGE panel.DimFxRate WITH (HOLDLOCK) AS t
       USING (SELECT @currency AS Currency, @validFrom AS ValidFrom) AS s
         ON t.Currency = s.Currency AND t.ValidFrom = s.ValidFrom
       WHEN MATCHED THEN UPDATE SET EurPer1 = @eurPer1
       WHEN NOT MATCHED THEN INSERT (Currency, ValidFrom, EurPer1)
         VALUES (@currency, @validFrom, @eurPer1);`,
      { currency: rate.currency, validFrom: rate.validFrom, eurPer1: rate.eurPer1 },
    );
  }

  for (const rate of rates.unitRates) {
    await query(
      `MERGE panel.DimUnitRate WITH (HOLDLOCK) AS t
       USING (SELECT @surfaceKey AS SurfaceKey, @unit AS Unit, @validFrom AS ValidFrom) AS s
         ON t.SurfaceKey = s.SurfaceKey AND t.Unit = s.Unit AND t.ValidFrom = s.ValidFrom
       WHEN MATCHED THEN UPDATE SET RatePerUnit = @ratePerUnit, Currency = @currency
       WHEN NOT MATCHED THEN INSERT (SurfaceKey, Unit, Currency, RatePerUnit, ValidFrom)
         VALUES (@surfaceKey, @unit, @currency, @ratePerUnit, @validFrom);`,
      {
        surfaceKey: SURFACE_KEYS[rate.surface as Surface],
        unit: rate.unit,
        currency: rate.currency,
        ratePerUnit: rate.ratePerUnit,
        validFrom: rate.validFrom,
      },
    );
  }

  // Model multipliers are dated like the rate cards, so they are additive: deleting one would
  // rewrite what a past month's attribution was based on.
  let multipliers = 0;
  for (const m of rates.modelMultipliers ?? []) {
    await query(
      `MERGE panel.DimModelMultiplier WITH (HOLDLOCK) AS t
       USING (SELECT @model AS Model, @validFrom AS ValidFrom) AS s
         ON t.Model = s.Model AND t.ValidFrom = s.ValidFrom
       WHEN MATCHED THEN UPDATE SET Multiplier = @multiplier, IsDefault = 0
       WHEN NOT MATCHED THEN INSERT (Model, ValidFrom, Multiplier, IsDefault)
         VALUES (@model, @validFrom, @multiplier, 0);`,
      { model: m.model, validFrom: m.validFrom, multiplier: m.multiplier },
    );
    multipliers += 1;
  }

  // Budgets are current-value rather than effective-dated, so the file is the whole truth: an
  // entry removed from it must disappear from the table. Rates and capacity are dated and
  // therefore additive — deleting one would rewrite history.
  const budgetSurfaces = budgets.monthly.map((b) => SURFACE_KEYS[b.surface as Surface]);
  await query(
    budgetSurfaces.length > 0
      ? `DELETE FROM panel.DimBudget WHERE SurfaceKey NOT IN (${budgetSurfaces.join(',')})`
      : `DELETE FROM panel.DimBudget`,
  );

  for (const budget of budgets.monthly) {
    await query(
      `MERGE panel.DimBudget WITH (HOLDLOCK) AS t
       USING (SELECT @surfaceKey AS SurfaceKey) AS s ON t.SurfaceKey = s.SurfaceKey
       WHEN MATCHED THEN UPDATE SET BudgetEur = @budgetEur, WarnAtPct = @warnAtPct,
                                    UpdatedUtc = SYSUTCDATETIME()
       WHEN NOT MATCHED THEN INSERT (SurfaceKey, BudgetEur, WarnAtPct)
         VALUES (@surfaceKey, @budgetEur, @warnAtPct);`,
      {
        surfaceKey: SURFACE_KEYS[budget.surface as Surface],
        budgetEur: budget.budgetEur,
        warnAtPct: budget.warnAtPct,
      },
    );
  }

  for (const capacity of budgets.capacity) {
    await query(
      `MERGE panel.DimCapacity WITH (HOLDLOCK) AS t
       USING (SELECT @surfaceKey AS SurfaceKey, @kind AS CapacityKind, @validFrom AS ValidFrom) AS s
         ON t.SurfaceKey = s.SurfaceKey AND t.CapacityKind = s.CapacityKind
        AND t.ValidFrom = s.ValidFrom
       WHEN MATCHED THEN UPDATE SET Quantity = @quantity
       WHEN NOT MATCHED THEN INSERT (SurfaceKey, CapacityKind, Quantity, ValidFrom)
         VALUES (@surfaceKey, @kind, @quantity, @validFrom);`,
      {
        surfaceKey: SURFACE_KEYS[capacity.surface as Surface],
        kind: capacity.kind,
        quantity: capacity.quantity,
        validFrom: capacity.validFrom,
      },
    );
  }

  console.warn(
    `Synced ${rates.fxRates.length} FX rate(s), ${rates.unitRates.length} unit rate(s), ` +
      `${multipliers} model multiplier(s), ` +
      `${budgets.monthly.length} budget(s), ${budgets.capacity.length} capacity row(s), ` +
      `${accountClasses.rules.length} account class rule(s).`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closePool();
}
