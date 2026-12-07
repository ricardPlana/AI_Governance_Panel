import { getPool, sql } from './client.js';

/** A value a fact column can hold, as the driver accepts it. */
export type FactValue = string | number | boolean | Date | Buffer | null;

export interface ColumnSpec {
  readonly name: string;
  /** Driver type, used to declare the statement parameters. */
  readonly type: sql.ISqlType | (() => sql.ISqlType);
}

export interface FactTableSpec {
  /** Schema-qualified target, e.g. `panel.FactConsumption`. */
  readonly table: string;
  /** Columns in the order rows supply them. Must include `RowKey`. */
  readonly columns: readonly ColumnSpec[];
}

/** SQL Server caps a statement at 2100 parameters; leave headroom. */
const MAX_PARAMS_PER_STATEMENT = 2000;

/**
 * Upsert fact rows, keyed on `RowKey`.
 *
 * This is the only way facts enter the database, and it is what makes re-collection safe. A
 * collector that re-reads its restatement window (GitHub's trailing 3 days, Cost Management's
 * trailing 7) produces the *same* `RowKey` for the same natural key, so the MERGE updates in
 * place instead of inserting a duplicate. Re-running a collector is therefore a no-op on
 * unchanged data rather than a data-corruption event.
 *
 * Rows are sent as parameterized `VALUES` chunks rather than via bulk-load into a staging table.
 * Bulk-load is faster in principle, but tedious's bcp path rejects several column types and the
 * volumes here are small — a full day across all four surfaces is on the order of 2,000 rows, so
 * this costs a handful of round trips. Revisit only if a backfill becomes slow.
 *
 * All chunks share one transaction: a batch either lands completely or not at all.
 *
 * @returns the number of rows sent.
 */
export async function writeFacts(
  spec: FactTableSpec,
  rows: readonly Readonly<Record<string, FactValue | undefined>>[],
): Promise<number> {
  if (rows.length === 0) return 0;
  if (!spec.columns.some((c) => c.name === 'RowKey')) {
    throw new Error(`${spec.table}: fact tables must be keyed on RowKey`);
  }

  const rowsPerChunk = Math.max(1, Math.floor(MAX_PARAMS_PER_STATEMENT / spec.columns.length));
  const assignable = spec.columns.filter((c) => c.name !== 'RowKey');
  const columnList = spec.columns.map((c) => `[${c.name}]`).join(', ');

  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin();

  try {
    for (let offset = 0; offset < rows.length; offset += rowsPerChunk) {
      const chunk = rows.slice(offset, offset + rowsPerChunk);
      const request = new sql.Request(tx);

      const tuples = chunk.map((row, r) => {
        const placeholders = spec.columns.map((c, i) => {
          const param = `p${r}_${i}`;
          request.input(param, c.type, row[c.name] ?? null);
          return `@${param}`;
        });
        return `(${placeholders.join(', ')})`;
      });

      await request.query(`
        MERGE ${spec.table} WITH (HOLDLOCK) AS t
        USING (VALUES ${tuples.join(', ')}) AS s (${columnList})
          ON t.RowKey = s.RowKey
        WHEN MATCHED THEN UPDATE SET
          ${assignable.map((c) => `t.[${c.name}] = s.[${c.name}]`).join(', ')}
        WHEN NOT MATCHED THEN
          INSERT (${columnList})
          VALUES (${spec.columns.map((c) => `s.[${c.name}]`).join(', ')});`);
    }

    await tx.commit();
    return rows.length;
  } catch (error) {
    /* SQL Server aborts the transaction itself on most errors, so rollback() then throws
       "Transaction has been aborted" — which would replace the real cause with a useless one.
       Swallow the rollback failure and rethrow what actually went wrong. */
    try {
      await tx.rollback();
    } catch {
      /* already rolled back server-side */
    }
    throw error;
  }
}

/** Column definitions for `panel.FactConsumption`, matching db/migrations/0001_initial.sql. */
export const FACT_CONSUMPTION: FactTableSpec = {
  table: 'panel.FactConsumption',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'SurfaceKey', type: sql.TinyInt },
    { name: 'PrincipalKey', type: sql.Int },
    { name: 'AgentKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'Scope', type: sql.NVarChar(200) },
    { name: 'Unit', type: sql.VarChar(20) },
    { name: 'Sku', type: sql.NVarChar(60) },
    { name: 'Product', type: sql.NVarChar(40) },
    { name: 'Quantity', type: sql.Decimal(18, 4) },
    { name: 'Cost', type: sql.Decimal(18, 6) },
    { name: 'CostGross', type: sql.Decimal(18, 6) },
    { name: 'CostDiscount', type: sql.Decimal(18, 6) },
    { name: 'Currency', type: sql.Char(3) },
    { name: 'CostEur', type: sql.Decimal(18, 6) },
    { name: 'CostSource', type: sql.VarChar(10) },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/** Column definitions for `panel.FactAdoption`. */
export const FACT_ADOPTION: FactTableSpec = {
  table: 'panel.FactAdoption',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'SurfaceKey', type: sql.TinyInt },
    { name: 'PrincipalKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'Scope', type: sql.NVarChar(200) },
    { name: 'ActiveFlag', type: sql.Bit },
    { name: 'AdoptionPhase', type: sql.NVarChar(40) },
    { name: 'AdoptionPhaseNumber', type: sql.Int },
    { name: 'FeatureBreakdownJson', type: sql.NVarChar(sql.MAX) },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/**
 * Column definitions for `panel.FactUsageDetail` — per-principal usage sliced by model, language,
 * feature and IDE. See migration 0007 for why the dimension columns are denormalized and why
 * `Dimensions` must never be summed across.
 */
export const FACT_USAGE_DETAIL: FactTableSpec = {
  table: 'panel.FactUsageDetail',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'SurfaceKey', type: sql.TinyInt },
    { name: 'PrincipalKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'Scope', type: sql.NVarChar(100) },
    { name: 'Dimensions', type: sql.VarChar(20) },
    { name: 'Model', type: sql.NVarChar(80) },
    { name: 'Language', type: sql.NVarChar(80) },
    { name: 'Feature', type: sql.NVarChar(80) },
    { name: 'Ide', type: sql.NVarChar(80) },
    { name: 'PluginVersion', type: sql.NVarChar(40) },
    { name: 'IdeVersion', type: sql.NVarChar(40) },
    { name: 'Interactions', type: sql.Int },
    { name: 'Generations', type: sql.Int },
    { name: 'Acceptances', type: sql.Int },
    { name: 'LocSuggested', type: sql.Int },
    { name: 'LocAccepted', type: sql.Int },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/** Column definitions for `panel.FactLicense`. */
export const FACT_LICENSE: FactTableSpec = {
  table: 'panel.FactLicense',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'SurfaceKey', type: sql.TinyInt },
    { name: 'PrincipalKey', type: sql.Int },
    { name: 'Scope', type: sql.NVarChar(200) },
    { name: 'Assigned', type: sql.Bit },
    { name: 'LastActivityDate', type: sql.Date },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/** Column definitions for `panel.FactGovernance`. */
export const FACT_GOVERNANCE: FactTableSpec = {
  table: 'panel.FactGovernance',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'AgentKey', type: sql.Int },
    { name: 'OwnerPresent', type: sql.Bit },
    { name: 'EnvClass', type: sql.NVarChar(40) },
    { name: 'RiskScore', type: sql.Decimal(5, 2) },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/**
 * Column definitions for `panel.FactTenantProduct` — product entitlement per user per snapshot.
 *
 * Reference data about who holds what, kept apart from the Copilot facts so that adding the whole
 * tenant does not change what the seat and adoption measures are counting. See migration 0009.
 */
export const FACT_TENANT_PRODUCT: FactTableSpec = {
  table: 'panel.FactTenantProduct',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'Upn', type: sql.NVarChar(320) },
    { name: 'DisplayName', type: sql.NVarChar(320) },
    { name: 'Product', type: sql.NVarChar(200) },
    { name: 'IsDeleted', type: sql.Bit },
    { name: 'LastActivityDate', type: sql.Date },
    { name: 'Kind', type: sql.VarChar(12) },
    { name: 'Quantity', type: sql.Decimal(18, 2) },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/**
 * Column definitions for `panel.FactCreditCapacity` — the tenant's Copilot Credit capacity, one
 * snapshot per day. Consumption in it is month to date, never summed across days. Migration 0013.
 */
export const FACT_CREDIT_CAPACITY: FactTableSpec = {
  table: 'panel.FactCreditCapacity',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'Entitled', type: sql.Decimal(18, 2) },
    { name: 'ConsumedMtd', type: sql.Decimal(18, 2) },
    { name: 'ConsumedAsOf', type: sql.Date },
    { name: 'Allocated', type: sql.Decimal(18, 2) },
    { name: 'Available', type: sql.Decimal(18, 2) },
    { name: 'CapacityStatus', type: sql.NVarChar(40) },
    { name: 'PayGoConsumedMtd', type: sql.Decimal(18, 2) },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/**
 * Column definitions for `panel.FactCopilotInteraction` — Copilot interactions from the Purview
 * audit log, one row per person, day, app and thread. Migration 0017.
 */
export const FACT_COPILOT_INTERACTION: FactTableSpec = {
  table: 'panel.FactCopilotInteraction',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'SurfaceKey', type: sql.TinyInt },
    { name: 'PrincipalKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'AppHost', type: sql.NVarChar(64) },
    { name: 'AppIdentity', type: sql.NVarChar(200) },
    { name: 'AgentName', type: sql.NVarChar(200) },
    { name: 'ThreadHash', type: sql.Char(64) },
    { name: 'Interactions', type: sql.Int },
    { name: 'Prompts', type: sql.Int },
    { name: 'LicenseType', type: sql.VarChar(16) },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/** Column definitions for `panel.FactCopilotTool` — Cowork tool calls per person per day. */
export const FACT_COPILOT_TOOL: FactTableSpec = {
  table: 'panel.FactCopilotTool',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'SurfaceKey', type: sql.TinyInt },
    { name: 'PrincipalKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'AppHost', type: sql.NVarChar(64) },
    { name: 'Tool', type: sql.NVarChar(200) },
    { name: 'Calls', type: sql.Int },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/**
 * Column definitions for `panel.FactCopilotCredit` — Copilot Credits per person per month, from
 * the Cost Management export. Migration 0018.
 */
export const FACT_COPILOT_CREDIT: FactTableSpec = {
  table: 'panel.FactCopilotCredit',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'SurfaceKey', type: sql.TinyInt },
    { name: 'PrincipalKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'Service', type: sql.VarChar(40) },
    { name: 'PeriodKind', type: sql.VarChar(8) },
    { name: 'AsOfDate', type: sql.Date },
    { name: 'Credits', type: sql.Decimal(18, 2) },
    { name: 'Sessions', type: sql.Int },
    { name: 'CreditLimit', type: sql.Decimal(18, 2) },
    { name: 'LastActivityDate', type: sql.Date },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/**
 * Copilot Credits per day from the Cost Management API — a person's total (`principal`) or one
 * service's (`tenant`). The two grains describe the same credits and are never summed together.
 * Migration 0021.
 */
export const FACT_COPILOT_CREDIT_DAY: FactTableSpec = {
  table: 'panel.FactCopilotCreditDay',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'SurfaceKey', type: sql.TinyInt },
    { name: 'PrincipalKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'Service', type: sql.VarChar(40) },
    { name: 'Credits', type: sql.Decimal(18, 4) },
    { name: 'Sessions', type: sql.Int },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/**
 * Copilot Credits per session from the Cost Management API — one row per person, day and session.
 * Describes the same credits as `FACT_COPILOT_CREDIT_DAY` at a finer grain; never summed with it.
 * Migration 0022.
 */
export const FACT_COPILOT_CREDIT_SESSION: FactTableSpec = {
  table: 'panel.FactCopilotCreditSession',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'SurfaceKey', type: sql.TinyInt },
    { name: 'PrincipalKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'SessionHash', type: sql.Char(64) },
    { name: 'Credits', type: sql.Decimal(18, 4) },
    { name: 'FirstActivityUtc', type: sql.DateTime2(0) },
    { name: 'LastActivityUtc', type: sql.DateTime2(0) },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/**
 * What Cowork did in a project or task folder, each event tied to the session at work. Migration
 * 0023.
 */
export const FACT_COWORK_FOLDER_EVENT: FactTableSpec = {
  table: 'panel.FactCoworkFolderEvent',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'SurfaceKey', type: sql.TinyInt },
    { name: 'PrincipalKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'EventUtc', type: sql.DateTime2(0) },
    { name: 'Kind', type: sql.VarChar(8) },
    { name: 'FolderHash', type: sql.Char(64) },
    { name: 'Project', type: sql.NVarChar(200) },
    { name: 'Client', type: sql.NVarChar(100) },
    { name: 'ClientKey', type: sql.NVarChar(100) },
    { name: 'Gap', type: sql.VarChar(12) },
    { name: 'GapNumber', type: sql.Int },
    { name: 'Operation', type: sql.VarChar(40) },
    { name: 'Target', type: sql.VarChar(8) },
    { name: 'SessionHash', type: sql.Char(64) },
    { name: 'SessionDistanceS', type: sql.Int },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/** Copilot Credits per month by funding class (prepaid, overage…). Migration 0021. */
export const FACT_COPILOT_FUNDING: FactTableSpec = {
  table: 'panel.FactCopilotFunding',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'FundingClass', type: sql.VarChar(20) },
    { name: 'Credits', type: sql.Decimal(18, 4) },
    { name: 'LatestSourceUtc', type: sql.DateTime2(0) },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/** The tenant's Copilot Credit balance per billing method, one snapshot per day. Migration 0021. */
export const FACT_COPILOT_CREDIT_BALANCE: FactTableSpec = {
  table: 'panel.FactCopilotCreditBalance',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'BillingMethod', type: sql.VarChar(20) },
    { name: 'Purchased', type: sql.Decimal(18, 4) },
    { name: 'Consumed', type: sql.Decimal(18, 4) },
    { name: 'Remaining', type: sql.Decimal(18, 4) },
    { name: 'SourceModifiedUtc', type: sql.DateTime2(0) },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/** Copilot spending policies and their limits, one snapshot per day. Migration 0021. */
export const FACT_COPILOT_SPENDING_POLICY: FactTableSpec = {
  table: 'panel.FactCopilotSpendingPolicy',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'PolicyId', type: sql.VarChar(64) },
    { name: 'PolicyName', type: sql.NVarChar(200) },
    { name: 'PolicyScope', type: sql.VarChar(40) },
    { name: 'PolicyStatus', type: sql.VarChar(20) },
    { name: 'BillingMethods', type: sql.VarChar(100) },
    { name: 'PeriodLimit', type: sql.Decimal(18, 4) },
    { name: 'PerUserLimit', type: sql.Decimal(18, 4) },
    { name: 'PolicyModifiedUtc', type: sql.DateTime2(0) },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};

/** GitHub Enterprise Cloud seat holders — the organization member list, one snapshot per day. */
export const FACT_GITHUB_MEMBER: FactTableSpec = {
  table: 'panel.FactGitHubMember',
  columns: [
    { name: 'RowKey', type: sql.Char(64) },
    { name: 'DateKey', type: sql.Int },
    { name: 'SurfaceKey', type: sql.TinyInt },
    { name: 'PrincipalKey', type: sql.Int },
    { name: 'Grain', type: sql.VarChar(12) },
    { name: 'Scope', type: sql.NVarChar(200) },
    { name: 'OrgRole', type: sql.VarChar(12) },
    { name: 'Collector', type: sql.VarChar(40) },
    { name: 'LoadedUtc', type: sql.DateTime2(0) },
  ],
};
