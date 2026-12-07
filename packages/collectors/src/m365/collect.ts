import { parseTrend, trendFacts } from './trend.js';
import { parseTeamsActivity, teamsActivityFacts, teamsReportRefreshDate } from './teams.js';
import {
  coworkAdoptionFacts,
  coworkTaskFacts,
  fileHash as coworkFileHash,
  parseCoworkCsv,
  principalsFromCowork,
} from './coworkCsv.js';
import { parseTenantUsers, tenantProductFacts, tenantReportRefreshDate } from './tenantProducts.js';
import { appActivityFacts, appReportRefreshDate, parseAppUserDetail } from './appUserDetail.js';
import {
  creditFactsFromUsers,
  creditPeriod,
  creditsFileHash,
  parseCreditUsersCsv,
  principalsFromCredits,
} from './creditsCsv.js';
import {
  COLLECTORS,
  FACT_ADOPTION,
  FACT_CONSUMPTION,
  FACT_COPILOT_CREDIT,
  FACT_LICENSE,
  FACT_TENANT_PRODUCT,
  query,
  readCollectorState,
  recordFailure,
  recordSuccess,
  shouldIngestFile,
  shouldIngestReport,
  upsertPrincipals,
  writeFacts,
  type TokenClient,
} from '@aigov/core';

import {
  M365_SURFACE_KEY,
  adoptionFacts,
  licenseFacts,
  parseUsageDetail,
  principalsFrom,
  promptFacts,
  reportRefreshDate,
} from './usage.js';

export interface CollectResult {
  readonly collector: string;
  readonly rowsWritten: number;
  readonly skipped: string | null;
  /** For manual files: the period the file was loaded as, so the operator can check it. */
  readonly period?: string;
}

/**
 * D30 rather than D28, and the period is not arbitrary: the endpoint rejects D28 with a 404
 * "Invalid parameters" — see the note on USAGE_PATH.
 */
/** The whole tenant, not just Copilot licence holders — see tenantProducts.ts. */
/** Teams collaboration volume, joined to entitlement to find who a licence would reach. */
const TEAMS_PATH = "/reports/getTeamsUserActivityUserDetail(period='D30')";

/** Which Office apps a person opens, as the counterpart to which Copilot licence they hold. */
const APP_DETAIL_PATH = "/reports/getM365AppUserDetail(period='D30')";

const TENANT_PATH = "/reports/getOffice365ActiveUserDetail(period='D30')";

// D180, the longest window the endpoint serves: one call restates six months of daily adoption,
// so a fresh database starts with history instead of building it a day at a time. Also not D30:
// on 2026-11-27 this endpoint began answering D30 with 400 badRequest while D90 and D180 returned
// 200, and the collector failed every run.
const TREND_PATH = "/copilot/reports/getMicrosoft365CopilotUserCountTrend(period='D180')";

const USAGE_PATH =
  // D30, not D28. The endpoint answers 404 "Invalid parameters" for D28 — including when Graph's
  // own error message for an invalid period lists D28 among the supported values. Verified
  // against the tenant 2026-08-20: D7, D30, D90, D180 and ALL are accepted.
  //
  // The report period does not set the panel's windows. Facts are stored per person per refresh
  // date and the 28-day KPIs are computed from those, so the choice here only affects how much
  // history one call returns.
  //
  // D90, not D30: on 2026-11-27 this endpoint began answering D30 with 502 badGateway while D7,
  // D90 and D180 returned 200 with the same people. D90 is the shortest working window that still
  // covers the 28-day measures' last-activity dates.
  //
  // The live report now also carries "Prompts submitted for …" and "Active Usage Days for All
  // Apps". Those are totals OVER THE PERIOD — 90 days here — and the parser does not read them
  // yet. Whoever adds them must divide by the period or request a 28-day-compatible one, and must
  // not sum "All Apps" with the per-app columns it already contains.
  "/copilot/reports/getMicrosoft365CopilotUsageUserDetail(period='D90',version='v2')";

/**
 * Collect the M365 Copilot usage report.
 *
 * The endpoint takes no `since` parameter — it returns a rolling 28-day aggregate — so the only
 * available form of incrementality is to notice the report has not been republished and skip the
 * fetch entirely. Graph refreshes these reports roughly daily, so on a nightly schedule most runs
 * do real work and a re-run within the same day costs one request.
 *
 * Note this collector never reads the directory: it consumes the report as delivered, including
 * whatever identifiers the tenant's concealment setting leaves in it.
 */
/**
 * The daily adoption trend, which the user-detail snapshot cannot provide.
 *
 * Thirty days arrive in one response, so the refresh date decides whether to fetch at all rather
 * than which window to ask for. Re-reading restates every day in it, which `RowKey` makes safe.
 */
export async function collectM365Trend(graph: TokenClient, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['m365-trend'];
  const state = await readCollectorState(descriptor.name);

  try {
    const response = await graph.request(TREND_PATH);
    if (!response.ok) {
      throw new Error(`M365 Copilot trend report failed (HTTP ${response.status}).`);
    }
    const csv = await response.text();

    const days = parseTrend(csv);
    const refreshDate = days[0]?.reportRefreshDate ?? '';
    if (refreshDate && !shouldIngestReport(state, refreshDate)) {
      await recordSuccess(descriptor, state, null, 0);
      return {
        collector: descriptor.name,
        rowsWritten: 0,
        skipped: `report unchanged since ${refreshDate}`,
      };
    }

    const rowsWritten = await writeFacts(FACT_ADOPTION, trendFacts(days, now));
    await recordSuccess(descriptor, state, refreshDate || null, rowsWritten);
    return { collector: descriptor.name, rowsWritten, skipped: null };
  } catch (error) {
    await recordFailure(descriptor, error);
    throw error;
  }
}

/**
 * Product entitlement for the whole tenant.
 *
 * Answers the half of the licence question the Copilot reports cannot: who is active in Microsoft
 * 365 and holds no Copilot licence at all.
 */
/**
 * Ingest a Cowork export.
 *
 * See coworkCsv.ts for why this is a manual path: Graph publishes three Copilot report methods and
 * none of them is Cowork.
 */
export async function collectM365TeamsActivity(
  graph: TokenClient,
  now: Date,
): Promise<CollectResult> {
  const descriptor = COLLECTORS['m365-teams-activity'];
  const state = await readCollectorState(descriptor.name);

  try {
    const response = await graph.request(TEAMS_PATH);
    if (!response.ok) {
      throw new Error(`Teams user activity report failed (HTTP ${response.status}).`);
    }
    const csv = await response.text();

    const refreshDate = teamsReportRefreshDate(csv);
    if (refreshDate && !shouldIngestReport(state, refreshDate)) {
      await recordSuccess(descriptor, state, null, 0);
      return {
        collector: descriptor.name,
        rowsWritten: 0,
        skipped: `report unchanged since ${refreshDate}`,
      };
    }

    const rows = parseTeamsActivity(csv);
    const rowsWritten = await writeFacts(FACT_TENANT_PRODUCT, teamsActivityFacts(rows, now));

    await recordSuccess(descriptor, state, refreshDate || null, rowsWritten);
    return { collector: descriptor.name, rowsWritten, skipped: null };
  } catch (error) {
    await recordFailure(descriptor, error);
    throw error;
  }
}

export async function ingestCoworkCsv(text: string, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['m365-cowork-csv'];
  const state = await readCollectorState(descriptor.name);

  try {
    const hash = coworkFileHash(text);
    if (!shouldIngestFile(state, hash)) {
      await recordSuccess(descriptor, state, null, 0);
      return { collector: descriptor.name, rowsWritten: 0, skipped: 'file already ingested' };
    }

    const rows = parseCoworkCsv(text);
    const keys = await upsertPrincipals(M365_SURFACE_KEY, principalsFromCowork(rows));

    let rowsWritten = await writeFacts(FACT_ADOPTION, coworkAdoptionFacts(rows, keys, now));
    rowsWritten += await writeFacts(FACT_CONSUMPTION, coworkTaskFacts(rows, keys, now));

    await recordSuccess(descriptor, state, hash, rowsWritten);
    return { collector: descriptor.name, rowsWritten, skipped: null };
  } catch (error) {
    await recordFailure(descriptor, error);
    throw error;
  }
}

/**
 * Office application activity per person.
 *
 * Writes into `FactTenantProduct` at `Kind = 'activity'`, alongside entitlement, so that "holds a
 * Copilot licence and has not opened Word in thirty days" is a join on the UPN rather than a
 * reconciliation across two stores. See appUserDetail.ts for why the per-app columns are booleans
 * and why a zero is written rather than a row omitted.
 */
export async function collectM365AppDetail(graph: TokenClient, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['m365-app-detail'];
  const state = await readCollectorState(descriptor.name);

  try {
    const response = await graph.request(APP_DETAIL_PATH);
    if (!response.ok) {
      throw new Error(`M365 app user detail report failed (HTTP ${response.status}).`);
    }
    const csv = await response.text();

    const refreshDate = appReportRefreshDate(csv);
    if (refreshDate && !shouldIngestReport(state, refreshDate)) {
      await recordSuccess(descriptor, state, null, 0);
      return {
        collector: descriptor.name,
        rowsWritten: 0,
        skipped: `report unchanged since ${refreshDate}`,
      };
    }

    const rows = parseAppUserDetail(csv);
    const rowsWritten = await writeFacts(FACT_TENANT_PRODUCT, appActivityFacts(rows, now));

    await recordSuccess(descriptor, state, refreshDate || null, rowsWritten);
    return { collector: descriptor.name, rowsWritten, skipped: null };
  } catch (error) {
    await recordFailure(descriptor, error);
    throw error;
  }
}

export async function collectM365TenantProducts(
  graph: TokenClient,
  now: Date,
): Promise<CollectResult> {
  const descriptor = COLLECTORS['m365-tenant-products'];
  const state = await readCollectorState(descriptor.name);

  try {
    const response = await graph.request(TENANT_PATH);
    if (!response.ok) {
      throw new Error(`Office 365 active user report failed (HTTP ${response.status}).`);
    }
    const csv = await response.text();

    const refreshDate = tenantReportRefreshDate(csv);
    if (refreshDate && !shouldIngestReport(state, refreshDate)) {
      await recordSuccess(descriptor, state, null, 0);
      return {
        collector: descriptor.name,
        rowsWritten: 0,
        skipped: `report unchanged since ${refreshDate}`,
      };
    }

    const users = parseTenantUsers(csv);
    const rowsWritten = await writeFacts(FACT_TENANT_PRODUCT, tenantProductFacts(users, now));

    await recordSuccess(descriptor, state, refreshDate || null, rowsWritten);
    return { collector: descriptor.name, rowsWritten, skipped: null };
  } catch (error) {
    await recordFailure(descriptor, error);
    throw error;
  }
}

export async function collectM365Usage(graph: TokenClient, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['m365-usage'];
  const state = await readCollectorState(descriptor.name);

  try {
    // Graph answers this endpoint with a 302 to a short-lived download URL; fetch follows it.
    const response = await graph.request(USAGE_PATH);
    if (!response.ok) {
      throw new Error(`M365 Copilot usage report failed (HTTP ${response.status}).`);
    }
    const csv = await response.text();

    const refreshDate = reportRefreshDate(csv);
    if (!shouldIngestReport(state, refreshDate)) {
      await recordSuccess(descriptor, state, null, 0);
      return {
        collector: descriptor.name,
        rowsWritten: 0,
        skipped: `report unchanged since ${refreshDate}`,
      };
    }

    const rows = parseUsageDetail(csv);
    const keys = await upsertPrincipals(M365_SURFACE_KEY, principalsFrom(rows));

    let rowsWritten = await writeFacts(FACT_ADOPTION, adoptionFacts(rows, keys, now));
    rowsWritten += await writeFacts(FACT_CONSUMPTION, promptFacts(rows, keys, now));
    rowsWritten += await writeFacts(FACT_LICENSE, licenseFacts(rows, keys, now));

    await recordSuccess(descriptor, state, refreshDate, rowsWritten);
    return { collector: descriptor.name, rowsWritten, skipped: null };
  } catch (error) {
    await recordFailure(descriptor, error);
    throw error;
  }
}

/**
 * Ingest a Cost Management "Users & groups" export: Copilot Credits per person for one month.
 *
 * Loading a month **replaces** it. The month's previous rows are deleted first, so a person who
 * appeared in a month-to-date file but not in the closed month does not linger; the RowKey MERGE
 * then writes the new figures. Both steps target only this month and this collector.
 */
export async function ingestCopilotCreditsCsv(
  text: string,
  now: Date,
  month?: string,
): Promise<CollectResult> {
  const descriptor = COLLECTORS['m365-copilot-credits-csv'];
  const state = await readCollectorState(descriptor.name);

  try {
    const hash = creditsFileHash(text);
    if (!shouldIngestFile(state, hash)) {
      await recordSuccess(descriptor, state, null, 0);
      return { collector: descriptor.name, rowsWritten: 0, skipped: 'file already ingested' };
    }

    const rows = parseCreditUsersCsv(text);
    const period = creditPeriod(rows, now, month);
    const keys = await upsertPrincipals(M365_SURFACE_KEY, principalsFromCredits(rows));
    const facts = creditFactsFromUsers(rows, keys, period, now);

    await query(
      `DELETE FROM panel.FactCopilotCredit
       WHERE DateKey = @dateKey AND Service = 'all' AND Collector = @collector`,
      { dateKey: Number(`${period.month.replace('-', '')}01`), collector: descriptor.name },
    );
    const rowsWritten = await writeFacts(FACT_COPILOT_CREDIT, facts);

    await recordSuccess(descriptor, state, hash, rowsWritten);
    return {
      collector: descriptor.name,
      rowsWritten,
      skipped: null,
      period: `${period.month} (${period.kind === 'mtd' ? `month to date, through ${period.asOf}` : 'closed month'})`,
    };
  } catch (error) {
    await recordFailure(descriptor, error);
    throw error;
  }
}
