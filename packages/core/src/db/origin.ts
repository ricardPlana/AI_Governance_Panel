import { query } from './client.js';

/**
 * Synthetic data and live data must not share a database.
 *
 * The seed deliberately runs the real collectors and the real fact builders, which is what makes
 * it a faithful rehearsal — and also what makes a seeded row indistinguishable from a collected
 * one afterwards. Mixing them produces a panel whose totals are the sum of invention and fact,
 * with nothing to indicate it.
 *
 * Each writer stamps its origin here; each refuses to run when the other's stamp is present.
 */

export type DatasetOrigin = 'synthetic' | 'live';

export interface OriginRecord {
  readonly origin: DatasetOrigin;
  readonly firstWrittenUtc: Date;
  readonly lastWrittenUtc: Date;
}

export async function recordDatasetOrigin(origin: DatasetOrigin): Promise<void> {
  await query(
    `MERGE panel.DatasetOrigin WITH (HOLDLOCK) AS t
     USING (SELECT @origin AS Origin) AS s ON t.Origin = s.Origin
     WHEN MATCHED THEN UPDATE SET LastWrittenUtc = SYSUTCDATETIME()
     WHEN NOT MATCHED THEN INSERT (Origin) VALUES (@origin);`,
    { origin },
  );
}

export async function datasetOrigins(): Promise<OriginRecord[]> {
  const rows = await query<{
    Origin: DatasetOrigin;
    FirstWrittenUtc: Date;
    LastWrittenUtc: Date;
  }>(`SELECT Origin, FirstWrittenUtc, LastWrittenUtc FROM panel.DatasetOrigin ORDER BY Origin`);

  return rows.map((r) => ({
    origin: r.Origin,
    firstWrittenUtc: r.FirstWrittenUtc,
    lastWrittenUtc: r.LastWrittenUtc,
  }));
}

/**
 * Refuse to write data of one origin into a database holding the other.
 *
 * Returns a message to show, or null when it is safe to proceed. The caller decides whether to
 * stop — but the default is always to stop, because the damage differs by direction and neither
 * is recoverable by inspection. Seeded rows cannot be told apart from collected ones afterwards.
 */
export async function conflictingOrigin(
  intended: DatasetOrigin,
): Promise<{ message: string; remedy: string } | null> {
  const present = await datasetOrigins();
  const other = present.find((o) => o.origin !== intended);
  if (!other) return null;

  if (intended === 'live') {
    return {
      message:
        'This database contains synthetic data from `npm run seed`. Collecting into it would mix ' +
        'invented rows with real ones, and afterwards they cannot be told apart.',
      remedy: 'Run `npm run db:fresh` first, or pass --force to collect anyway.',
    };
  }

  return {
    message:
      'This database contains data collected from real tenants. Seeding into it would contaminate ' +
      'the only copy with invented rows.',
    remedy: 'Run `npm run db:fresh` first if that is genuinely what you want, or pass --force.',
  };
}

/**
 * Delete all collected and seeded data, leaving the schema, views and configuration in place.
 *
 * Facts before dimensions: `DimPrincipal` and `DimAgent` are referenced by the fact tables, and
 * deleting them first fails on the foreign key rather than cascading. Rates, budgets and capacity
 * survive — they are configuration, restored by `npm run config:sync` rather than collected.
 */
export async function purgeData(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};

  const tables = [
    'panel.FactConsumption',
    'panel.FactUsageDetail',
    'panel.FactAdoption',
    'panel.FactLicense',
    'panel.FactGovernance',
    'panel.FactTenantProduct',
    'panel.FactCreditCapacity',
    'panel.FactCopilotInteraction',
    'panel.FactCopilotTool',
    'panel.FactCopilotCredit',
    'panel.FactCopilotCreditDay',
    'panel.FactCopilotFunding',
    'panel.FactCopilotCreditBalance',
    'panel.FactCopilotSpendingPolicy',
    'panel.FactGitHubMember',
    'panel.AuditQuery',
    'panel.CollectorState',
    'panel.DimAgent',
    'panel.DimEnvironment',
    'panel.DimPrincipal',
    'panel.DatasetOrigin',
  ];

  for (const table of tables) {
    const before = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
    counts[table] = before[0]?.n ?? 0;
    await query(`DELETE FROM ${table}`);
  }

  return counts;
}
