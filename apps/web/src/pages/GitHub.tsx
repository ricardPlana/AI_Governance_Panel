import { useState } from 'react';

import { Chart, useOption, useTokens } from '../components/Chart';
import { categoryBars, trendLines } from '../components/charts';
import {
  ChartCard,
  PivotGrid,
  RangePicker,
  rangePreset,
  type DateRange,
  DataTable,
  Empty,
  ErrorState,
  Loading,
  PageHead,
  StatTile,
} from '../components/ui';
import { compact, count, day, dayShort, eur, isoDaysAgo, pct, today } from '../format';
import { useT } from '../i18n';
import { githubT } from '../i18n/pages/github';
import { useKpi } from '../useKpi';

interface DailyRow {
  Date: string;
  ActiveUsersDaily: number;
  ActiveUsersWeekly: number;
  Generations: number;
  Acceptances: number;
  Interactions: number;
  AcceptanceRate: number | null;
}
interface RateRow {
  Generations: number;
  Acceptances: number;
  AcceptanceRate: number | null;
  InteractionsPerActiveUser: number | null;
}
interface BreakdownRow {
  Dimension: string;
  Name: string;
  Users: number;
  Generations: number;
}
interface PremiumRow {
  PrincipalId: string;
  DisplayName: string | null;
  RequestsMtd: number;
  CostEurMtd: number | null;
  MonthlyAllowance: number;
  PctOfAllowance: number | null;
  NearAllowance: number;
  OverageRequests: number;
}

interface CostPerDevRow {
  MonthStart: string;
  CopilotEur: number | null;
  FullyLoadedEur: number | null;
  CopilotEurPerDeveloper: number | null;
  FullyLoadedEurPerDeveloper: number | null;
  IsPartialMonth: number;
}
interface AllowanceRow {
  MonthStart: string;
  CreditsUsed: number;
  GrossUsd: number;
  AbsorbedUsd: number;
  OverageEur: number;
  CoveragePct: number | null;
  InOverage: number;
}
interface WasteRow {
  SeatsAssigned: number;
  SeatsIdle28d: number;
  CopilotEurPerDeveloper: number | null;
  FullyLoadedEurPerDeveloper: number | null;
  CopilotWasteEurPerMonth: number | null;
  FullyLoadedWasteEurPerMonth: number | null;
}
interface UsageRow {
  Date: string;
  PrincipalId: string;
  DisplayName: string | null;
  Model: string;
  Interactions: number;
  Generations: number;
  Acceptances: number;
  LocAccepted: number;
  /** Null when the person-day has no weighted activity to attribute by — see `sum`. */
  CreditsModelled: number | null;
  /** List value of those credits, priced from the tenant's own bill. Null before any billed day. */
  CreditsEur: number | null;
  /** The part the included allowance absorbed, and the part actually invoiced. */
  IncludedEur: number | null;
  PaidEur: number | null;
  UsesDefaultMultiplier: number;
  IsUnattributed: number;
}

/** Matches the API's own ceiling, so a truncated result can be recognised rather than guessed. */
const USAGE_LIMIT = 50_000;

/**
 * Sum an additive column.
 *
 * Null-safe on purpose: `CreditsModelled` is null for a person-day whose model activity carries no
 * weight to distribute by — those credits are real and are carried by the `(unattributed)` row
 * instead, so the null means "not attributable here", not "missing". One `undefined` reaching
 * `Number()` would turn the whole column into NaN.
 */
const sum = (rows: readonly UsageRow[], pick: (r: UsageRow) => number | null): number =>
  rows.reduce((total, r) => total + (Number(pick(r)) || 0), 0);

interface SeatSummaryRow {
  MembersAsOf: string;
  EnterpriseSeatsListed: number;
  Owners: number;
  CopilotActive: number;
  CopilotIdle: number;
  CopilotRemoved: number;
  EnterpriseOnly: number;
  BilledSeats: number | null;
  BilledAsOf: string | null;
  SeatsNotListed: number;
  EnterpriseEurPerSeat: number | null;
  CopilotEurPerSeat: number | null;
  UnderReviewEurPerMonth: number | null;
}

interface SeatHolderRow {
  Login: string;
  PersonName: string;
  OrgRole: 'admin' | 'member';
  HasCopilot: boolean;
  CopilotLastUsed: string | null;
  DaysSinceCopilot: number | null;
  SeatStatus: 'copilot-active' | 'copilot-idle' | 'copilot-removed' | 'enterprise-only';
  ReviewOrder: number;
  MonthlyEur: number | null;
}

/** Badge colour per seat status. Never colour alone — the word is the label. */
const SEAT_RAG: Readonly<Record<string, { rag: string; glyph: string }>> = {
  'copilot-active': { rag: 'green', glyph: '●' },
  'copilot-idle': { rag: 'amber', glyph: '▲' },
  'copilot-removed': { rag: 'red', glyph: '■' },
  // Not red: plenty of people use GitHub without Copilot. It is a question, not a finding.
  'enterprise-only': { rag: 'unknown', glyph: '○' },
};

/**
 * Who holds a GitHub Enterprise Cloud seat, and whether Copilot sits beside it.
 *
 * Enterprise Cloud is billed per organization member and costs more than Copilot on this estate,
 * yet billing only ever said how many. The counts are aggregate and shown to everyone; the
 * per-person table names people, so it is requested only for Admin — the API refuses it to Exec
 * regardless, and not asking avoids a 403 in the console.
 */
function SeatsCard({ isAdmin }: { isAdmin: boolean }): React.ReactElement | null {
  const t = useT(githubT).seats;
  const summary = useKpi<SeatSummaryRow>('githubSeatSummary');
  const holders = useKpi<SeatHolderRow>('githubSeatHolders', { limit: 1000 }, { enabled: isAdmin });

  const s = summary.data?.rows[0];
  // No member snapshot yet: the collector has not run. Say nothing rather than four dashes.
  if (!s || Number(s.EnterpriseSeatsListed) === 0) return null;

  const listed = Number(s.EnterpriseSeatsListed);
  const toReview = Number(s.CopilotIdle) + Number(s.CopilotRemoved) + Number(s.EnterpriseOnly);

  return (
    <section className="card wide credits">
      <h3>{t.title}</h3>
      <p className="sub">{t.sub(dayShort(s.MembersAsOf))}</p>
      <div className="tiles">
        <StatTile
          label={t.billed}
          value={count(s.BilledSeats ?? listed)}
          foot={t.billedFoot(count(listed), eur(s.EnterpriseEurPerSeat))}
        />
        <StatTile
          label={t.active}
          value={count(s.CopilotActive)}
          foot={t.activeFoot(count(listed))}
        />
        <StatTile
          label={t.review}
          value={count(toReview)}
          foot={t.reviewFoot(
            count(s.CopilotRemoved),
            count(s.EnterpriseOnly),
            count(s.CopilotIdle),
          )}
        />
        <StatTile
          label={t.reviewEur}
          value={s.UnderReviewEurPerMonth == null ? '—' : t.perMonth(eur(s.UnderReviewEurPerMonth))}
          foot={t.reviewEurFoot}
        />
      </div>
      {Number(s.SeatsNotListed) > 0 ? (
        <p className="note">{t.notListed(Number(s.SeatsNotListed))}</p>
      ) : null}
      {!isAdmin ? (
        <p className="note">{t.exec}</p>
      ) : holders.isLoading ? (
        <Loading />
      ) : holders.error ? (
        <ErrorState error={holders.error} />
      ) : (
        <DataTable
          rows={holders.data?.rows ?? []}
          columns={[
            {
              key: 'PersonName',
              label: t.cols.person,
              sortValue: (r) => r.PersonName,
            },
            { key: 'Login', label: t.cols.login, sortValue: (r) => r.Login },
            {
              key: 'OrgRole',
              label: t.cols.role,
              render: (r) => (r.OrgRole === 'admin' ? t.owner : t.member),
              sortValue: (r) => r.OrgRole,
            },
            {
              key: 'SeatStatus',
              label: t.cols.copilot,
              render: (r) => {
                const spec = SEAT_RAG[r.SeatStatus] ?? { rag: 'unknown', glyph: '○' };
                return (
                  <span className="rag" data-rag={spec.rag}>
                    <span className="glyph" aria-hidden="true">
                      {spec.glyph}
                    </span>
                    {t.status[r.SeatStatus] ?? r.SeatStatus}
                  </span>
                );
              },
              sortValue: (r) => r.ReviewOrder,
            },
            {
              key: 'CopilotLastUsed',
              label: t.cols.lastUsed,
              render: (r) =>
                r.CopilotLastUsed == null
                  ? t.never
                  : t.daysAgo(dayShort(r.CopilotLastUsed), Number(r.DaysSinceCopilot)),
              sortValue: (r) => (r.DaysSinceCopilot == null ? null : Number(r.DaysSinceCopilot)),
            },
            {
              key: 'MonthlyEur',
              label: t.cols.cost,
              numeric: true,
              render: (r) => eur(r.MonthlyEur),
              sortValue: (r) => (r.MonthlyEur == null ? null : Number(r.MonthlyEur)),
            },
            {
              key: 'action',
              label: t.cols.action,
              render: (r) => t.action[r.SeatStatus] ?? '',
              sortValue: (r) => r.ReviewOrder,
            },
          ]}
        />
      )}
      <p className="note">{t.caveat}</p>
    </section>
  );
}

export function GitHub({ isAdmin }: { isAdmin: boolean }): React.ReactElement {
  const tokens = useTokens();
  const t = useT(githubT);
  const daily = useKpi<DailyRow>('githubEngagementDaily', { from: isoDaysAgo(90), to: today() });
  const rate = useKpi<RateRow>('githubAcceptanceRate28d');
  const breakdown = useKpi<BreakdownRow>('githubBreakdown28d');
  const premium = useKpi<PremiumRow>('githubPremiumUsage', { limit: 50 });
  const costPerDev = useKpi<CostPerDevRow>('githubCostPerDeveloper');
  const allowance = useKpi<AllowanceRow>('githubCreditAllowance');
  const waste = useKpi<WasteRow>('githubIdleSeatWaste');
  // The grid's own window. Kept local to the grid rather than lifted to the page, because the
  // tiles above are fixed-window measures defined in SQL — a monthly cost per developer and a
  // 28-day unit economic — and no picker can move them.
  // Opens on the current month, which is the window a cost question is usually asked in. Early in
  // a month that window can sit entirely inside GitHub's two-to-three day publication lag, so the
  // grid will be empty and say why rather than implying nobody worked.
  const [range, setRange] = useState<DateRange>(() => rangePreset('thisMonth'));
  const usage = useKpi<UsageRow>('githubUsageByUserModel', {
    from: range.from,
    to: range.to,
    limit: USAGE_LIMIT,
  });

  // Person or model. The same rows serve both: the view is one grain and its measures are
  // additive, so flipping the grouping is a presentation choice rather than a different query.
  const [groupBy, setGroupBy] = useState<'person' | 'model'>('person');
  const [modelFilter, setModelFilter] = useState('all');
  const [view, setView] = useState<'table' | 'chart'>('table');
  // One control rather than two: the toolbar is already dense, and the four combinations are the
  // whole space. "Paid" is the money that left the account; "value" includes what the allowance
  // absorbed.
  const [chartMode, setChartMode] = useState<'cum-value' | 'cum-paid' | 'day-value' | 'day-paid'>(
    'cum-value',
  );
  const cumulative = chartMode.startsWith('cum');
  const paidOnly = chartMode.endsWith('paid');

  const usageRows = usage.data?.rows ?? [];
  const models = [...new Set(usageRows.map((r) => r.Model))].sort();
  const visibleUsage =
    modelFilter === 'all' ? usageRows : usageRows.filter((r) => r.Model === modelFilter);

  // Not the last full month: the current one is still accruing, and putting a partial figure
  // beside complete ones reads as a collapse in spend.
  const months = costPerDev.data?.rows ?? [];
  const lastComplete = [...months].reverse().find((m) => m.IsPartialMonth !== 1);
  const lastAllowance = [...(allowance.data?.rows ?? [])].pop();
  const wasteRow = waste.data?.rows?.[0];
  const anyDefaultMultiplier = usageRows.some((r) => r.UsesDefaultMultiplier === 1);
  // The reports lag two to three days, so a recent window ends in days that are empty because
  // nothing has been published — not because nobody worked. The same zero meaning two different
  // things, which this panel keeps having to separate.
  //
  // Worth distinguishing how much of the window is affected: Today and Yesterday are *entirely*
  // unpublished and will always come back empty, which is a different sentence from "the last few
  // days are still settling".
  const settledThrough = isoDaysAgo(3);
  const rangeTouchesLag = range.to > settledThrough;
  const rangeEntirelyUnpublished = range.from > settledThrough;
  // getKpi clamps at MAX_LIMIT and says nothing, so a result sitting exactly on the ceiling is
  // indistinguishable from a complete one. Rare at this scale and cheap to rule out.
  const possiblyTruncated = usageRows.length >= USAGE_LIMIT;

  // The chart reads the same rows and the same grouping as the grid, so the two can never
  // disagree — a chart fed by its own query is a second definition waiting to drift.
  //
  // A line over time rather than bars: the question is how spend accumulates day by day, and a
  // bar per person answers a different one. Lines cross, so every pair of colours has to stay
  // apart, and only three of the palette do in both themes (`tokens.lines`). The top three keep
  // their own hue and the rest fold into one recessive "Other"; the table view has everyone.
  const TOP_SERIES = 3;

  const usageSeries = (() => {
    const keyOf = (r: UsageRow): string =>
      groupBy === 'person' ? (r.DisplayName ?? r.PrincipalId) : r.Model;
    const measureOf = (r: UsageRow): number => Number(paidOnly ? r.PaidEur : r.CreditsEur) || 0;

    // The axis carries only days the report actually covers, not every calendar day in the range.
    // That keeps a zero honest: a person sitting at EUR 0 on a plotted day genuinely spent nothing
    // that day, because a report exists for it. Filling in unpublished days — weekends, and the
    // one the report host would not serve — would draw troughs nobody worked through.
    const dates = [...new Set(visibleUsage.map((r) => day(r.Date)))].sort();

    const totals = new Map<string, number>();
    for (const r of visibleUsage) {
      totals.set(keyOf(r), (totals.get(keyOf(r)) ?? 0) + measureOf(r));
    }
    const ranked = [...totals].sort((a, b) => b[1] - a[1]).map(([k]) => k);
    const named = new Set(ranked.slice(0, TOP_SERIES));
    const hasOther = ranked.length > TOP_SERIES;

    const buckets = new Map<string, Map<string, number>>();
    for (const r of visibleUsage) {
      const label = named.has(keyOf(r)) ? keyOf(r) : t.usage.other;
      const byDate = buckets.get(label) ?? new Map<string, number>();
      const d = day(r.Date);
      byDate.set(d, (byDate.get(d) ?? 0) + measureOf(r));
      buckets.set(label, byDate);
    }

    const order = [...ranked.slice(0, TOP_SERIES), ...(hasOther ? [t.usage.other] : [])];
    const series = order.map((label, i) => {
      const byDate = buckets.get(label) ?? new Map<string, number>();
      let running = 0;
      return {
        name: label,
        color:
          label === t.usage.other ? tokens.seriesOther : (tokens.lines[i] ?? tokens.seriesOther),
        values: dates.map((d) => {
          const value = byDate.get(d) ?? 0;
          running += value;
          // Cumulative carries the running total through days with no spend, which is what makes
          // the line flat rather than dropping to zero. Daily reports the day itself.
          return cumulative ? running : value;
        }),
      };
    });

    return { dates, series };
  })();

  const usageChartOption = useOption(
    () => trendLines(tokens, usageSeries.dates, usageSeries.series, (n) => eur(n)),
    [tokens, JSON.stringify(usageSeries)],
  );

  const rows = daily.data?.rows ?? [];
  const dates = rows.map((r) => day(r.Date));

  const engagementOption = useOption(
    () =>
      trendLines(
        tokens,
        dates,
        [
          {
            name: t.engagement.daily,
            color: tokens.series['GitHubCopilot'] ?? '',
            values: rows.map((r) => Number(r.ActiveUsersDaily)),
          },
          {
            // The same people over a longer window: GitHub's colour, dashed. Studio's green here
            // read as a second product.
            name: t.engagement.weekly,
            color: tokens.series['GitHubCopilot'] ?? '',
            dashed: true,
            values: rows.map((r) => Number(r.ActiveUsersWeekly)),
          },
        ],
        (n) => count(n),
      ),
    [tokens, t, JSON.stringify(rows)],
  );

  const acceptanceOption = useOption(
    () =>
      trendLines(
        tokens,
        dates,
        [
          {
            name: t.acceptance.series,
            color: tokens.series['GitHubCopilot'] ?? '',
            // Null where nothing was suggested. The line breaks rather than joining across it —
            // no suggestions is not a 0% acceptance rate.
            values: rows.map((r) =>
              r.AcceptanceRate === null ? null : Number(r.AcceptanceRate) * 100,
            ),
          },
        ],
        (n) => `${n.toFixed(1)}%`,
      ),
    [tokens, t, JSON.stringify(rows)],
  );

  const languages = (breakdown.data?.rows ?? [])
    .filter((r) => r.Dimension === 'language')
    .slice(0, 8);
  const languageOption = useOption(
    () =>
      categoryBars(
        tokens,
        languages.map((r) => r.Name),
        languages.map((r) => Number(r.Generations)),
        tokens.series['GitHubCopilot'] ?? '',
        (n) => count(n),
      ),
    [tokens, JSON.stringify(languages)],
  );

  const summary = rate.data?.rows[0];
  const nearAllowance = (premium.data?.rows ?? []).filter(
    (r) => Number(r.NearAllowance) === 1,
  ).length;

  return (
    <>
      <PageHead title={t.title}>{t.intro}</PageHead>

      <div className="tiles">
        <StatTile
          label={t.tiles.fullyLoaded}
          value={
            lastComplete?.FullyLoadedEurPerDeveloper == null
              ? '—'
              : eur(Number(lastComplete.FullyLoadedEurPerDeveloper))
          }
          foot={
            lastComplete
              ? t.tiles.fullyLoadedFoot(day(lastComplete.MonthStart))
              : t.tiles.noCompleteMonth
          }
        />
        <StatTile
          label={t.tiles.copilotOnly}
          value={
            lastComplete?.CopilotEurPerDeveloper == null
              ? '—'
              : eur(Number(lastComplete.CopilotEurPerDeveloper))
          }
          foot={t.tiles.copilotOnlyFoot}
        />
        <StatTile
          label={t.tiles.idleWaste}
          value={
            wasteRow?.FullyLoadedWasteEurPerMonth == null
              ? '—'
              : t.tiles.perMonth(eur(Number(wasteRow.FullyLoadedWasteEurPerMonth)))
          }
          foot={
            wasteRow
              ? t.tiles.idleWasteFoot(
                  count(wasteRow.SeatsIdle28d),
                  count(wasteRow.SeatsAssigned),
                  wasteRow.CopilotWasteEurPerMonth == null
                    ? '—'
                    : eur(Number(wasteRow.CopilotWasteEurPerMonth)),
                )
              : ''
          }
        />
        <StatTile
          label={t.tiles.allowance}
          value={
            lastAllowance?.CoveragePct == null
              ? t.tiles.notMeasured
              : t.tiles.absorbed(Number(lastAllowance.CoveragePct).toFixed(0))
          }
          foot={
            lastAllowance == null
              ? t.tiles.noCreditBilling
              : Number(lastAllowance.OverageEur) > 0
                ? t.tiles.overageCharged(eur(Number(lastAllowance.OverageEur)))
                : t.tiles.insideAllowance
          }
        />
        <StatTile
          label={t.tiles.acceptanceRate}
          value={
            summary?.AcceptanceRate === null || summary === undefined
              ? '—'
              : pct(Number(summary.AcceptanceRate) * 100)
          }
          foot={
            summary
              ? t.tiles.acceptanceFoot(compact(summary.Acceptances), compact(summary.Generations))
              : undefined
          }
        />
        <StatTile
          label={t.tiles.interactions}
          value={
            summary?.InteractionsPerActiveUser == null
              ? '—'
              : Number(summary.InteractionsPerActiveUser).toFixed(1)
          }
          foot={t.tiles.interactionsFoot}
        />
        <StatTile
          label={t.tiles.nearAllowance}
          value={count(nearAllowance)}
          foot={t.tiles.nearAllowanceFoot}
        />
      </div>

      <SeatsCard isAdmin={isAdmin} />

      <div className="grid">
        <section className="card wide">
          <div className="card-head">
            <div>
              <h3>{t.usage.title(groupBy === 'person')}</h3>
              <p className="sub">
                {t.usage.subRange(day(range.from), day(range.to), groupBy === 'person')}
                <strong>{t.usage.included}</strong>
                {t.usage.includedBody}
                <strong>{t.usage.paid}</strong>
                {t.usage.paidBody}
              </p>
            </div>
            <button
              type="button"
              className="table-toggle"
              onClick={() => setView((v) => (v === 'table' ? 'chart' : 'table'))}
              aria-pressed={view === 'chart'}
            >
              {view === 'table' ? t.usage.chart : t.usage.table}
            </button>
          </div>

          <div className="toolbar">
            <RangePicker value={range} onChange={setRange} id="usage" />

            <span className="sep" aria-hidden="true" />

            <span className="control">
              <label htmlFor="group-by">{t.usage.groupBy}</label>
              <select
                id="group-by"
                value={groupBy}
                onChange={(e) => setGroupBy(e.target.value === 'model' ? 'model' : 'person')}
              >
                <option value="person">{t.usage.person}</option>
                <option value="model">{t.usage.model}</option>
              </select>
            </span>

            {/* Only meaningful on the chart — the grid always shows the range's totals. */}
            {view === 'chart' && (
              <>
                <span className="sep" aria-hidden="true" />
                <span className="control">
                  <label htmlFor="chart-mode">{t.usage.show}</label>
                  <select
                    id="chart-mode"
                    value={chartMode}
                    onChange={(e) => setChartMode(e.target.value as typeof chartMode)}
                  >
                    <option value="cum-value">{t.usage.cumValue}</option>
                    <option value="cum-paid">{t.usage.cumPaid}</option>
                    <option value="day-value">{t.usage.dayValue}</option>
                    <option value="day-paid">{t.usage.dayPaid}</option>
                  </select>
                </span>
              </>
            )}

            <span className="sep" aria-hidden="true" />

            <span className="control">
              <label htmlFor="model-filter">{t.usage.model}</label>
              <select
                id="model-filter"
                value={modelFilter}
                onChange={(e) => setModelFilter(e.target.value)}
              >
                <option value="all">{t.usage.allModels}</option>
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </span>
          </div>

          {possiblyTruncated && <p className="note">{t.usage.truncated(compact(USAGE_LIMIT))}</p>}

          {rangeEntirelyUnpublished ? (
            <p className="note">
              <strong>{t.usage.unpublishedLead}</strong>
              {t.usage.unpublishedBody(day(settledThrough))}
            </p>
          ) : (
            rangeTouchesLag && <p className="note">{t.usage.lag(day(settledThrough))}</p>
          )}

          {anyDefaultMultiplier && (
            <details className="note-details">
              <summary>
                {t.usage.modelledSummaryPre}
                <strong>{t.usage.modelled}</strong>
                {t.usage.modelledSummaryPost}
              </summary>
              <p>
                {t.usage.modelledBody}
                <code>docs/model-multipliers.md</code>.
              </p>
            </details>
          )}

          {usage.isLoading ? (
            <Loading />
          ) : usage.isError ? (
            <ErrorState error={usage.error} />
          ) : view === 'chart' ? (
            usageSeries.dates.length === 0 ? (
              <Empty>{t.usage.emptyChart}</Empty>
            ) : (
              <Chart
                option={usageChartOption}
                height={320}
                ariaLabel={t.usage.ariaLabel(cumulative, paidOnly, groupBy === 'person')}
              />
            )
          ) : (
            <PivotGrid
              rows={visibleUsage}
              primaryLabel={groupBy === 'person' ? t.usage.person : t.usage.model}
              primary={(r) => (groupBy === 'person' ? (r.DisplayName ?? r.PrincipalId) : r.Model)}
              secondary={(r) => (groupBy === 'person' ? r.Model : (r.DisplayName ?? r.PrincipalId))}
              measures={[
                {
                  key: 'generations',
                  label: t.usage.generations,
                  derive: (g) => compact(sum(g, (r) => r.Generations)),
                },
                {
                  key: 'acceptances',
                  label: t.usage.accepted,
                  derive: (g) => compact(sum(g, (r) => r.Acceptances)),
                },
                {
                  key: 'rate',
                  label: t.usage.acceptRate,
                  derive: (g) => {
                    const generated = sum(g, (r) => r.Generations);
                    // Not zero: no generations means the rate is undefined, and a 0% beside a
                    // genuine 0% would say something the data does not.
                    return generated === 0
                      ? '—'
                      : pct((sum(g, (r) => r.Acceptances) / generated) * 100);
                  },
                },
                {
                  key: 'loc',
                  label: t.usage.linesKept,
                  derive: (g) => compact(sum(g, (r) => r.LocAccepted)),
                },
                {
                  key: 'credits',
                  label: t.usage.credits,
                  derive: (g) => {
                    const credits = sum(g, (r) => r.CreditsModelled);
                    const modelled = g.some((r) => r.IsUnattributed !== 1);
                    return (
                      <>
                        {compact(Math.round(credits))}
                        {modelled && groupBy === 'model' && <span className="modelled">~</span>}
                      </>
                    );
                  },
                },
                {
                  key: 'creditsEur',
                  label: t.usage.creditValue,
                  derive: (g) => eur(sum(g, (r) => r.CreditsEur)),
                },
                {
                  key: 'includedEur',
                  label: t.usage.included,
                  derive: (g) => eur(sum(g, (r) => r.IncludedEur)),
                },
                {
                  key: 'paidEur',
                  label: t.usage.paid,
                  derive: (g) => eur(sum(g, (r) => r.PaidEur)),
                },
              ]}
              empty={t.usage.emptyGrid}
            />
          )}
        </section>

        <ChartCard
          wide
          title={t.engagement.title}
          subtitle={t.engagement.subtitle}
          chart={
            daily.isLoading ? (
              <Loading />
            ) : daily.isError ? (
              <ErrorState error={daily.error} />
            ) : rows.length === 0 ? (
              <Empty />
            ) : (
              <Chart option={engagementOption} height={260} ariaLabel={t.engagement.ariaLabel} />
            )
          }
          table={
            <DataTable
              rows={[...rows].reverse()}
              limit={60}
              columns={[
                { key: 'Date', label: t.engagement.date, render: (r) => day(r.Date) },
                {
                  key: 'ActiveUsersDaily',
                  label: t.engagement.active,
                  numeric: true,
                  render: (r) => count(r.ActiveUsersDaily),
                },
                {
                  key: 'ActiveUsersWeekly',
                  label: t.engagement.active7d,
                  numeric: true,
                  render: (r) => count(r.ActiveUsersWeekly),
                },
                {
                  key: 'Generations',
                  label: t.engagement.generations,
                  numeric: true,
                  render: (r) => compact(r.Generations),
                },
                {
                  key: 'AcceptanceRate',
                  label: t.engagement.accepted,
                  numeric: true,
                  render: (r) =>
                    r.AcceptanceRate === null ? '—' : pct(Number(r.AcceptanceRate) * 100),
                },
              ]}
            />
          }
        />

        <ChartCard
          title={t.acceptance.title}
          subtitle={t.acceptance.subtitle}
          chart={
            daily.isLoading ? (
              <Loading />
            ) : rows.length === 0 ? (
              <Empty />
            ) : (
              <Chart option={acceptanceOption} height={220} ariaLabel={t.acceptance.ariaLabel} />
            )
          }
        />

        <ChartCard
          title={t.languages.title}
          subtitle={t.languages.subtitle}
          chart={
            breakdown.isLoading ? (
              <Loading />
            ) : languages.length === 0 ? (
              <Empty />
            ) : (
              <Chart option={languageOption} height={220} ariaLabel={t.languages.ariaLabel} />
            )
          }
          table={
            <DataTable
              rows={languages}
              columns={[
                { key: 'Name', label: t.languages.language },
                {
                  key: 'Users',
                  label: t.languages.users,
                  numeric: true,
                  render: (r) => count(r.Users),
                },
                {
                  key: 'Generations',
                  label: t.languages.generations,
                  numeric: true,
                  render: (r) => compact(r.Generations),
                },
              ]}
            />
          }
        />

        <section className="card wide">
          <h3>{t.premium.title}</h3>
          <p className="sub">{t.premium.sub}</p>
          {premium.isLoading ? (
            <Loading />
          ) : premium.isError ? (
            <ErrorState error={premium.error} />
          ) : (
            <DataTable
              rows={premium.data?.rows ?? []}
              columns={[
                {
                  key: 'DisplayName',
                  label: t.premium.person,
                  render: (r) => r.DisplayName ?? r.PrincipalId,
                },
                {
                  key: 'RequestsMtd',
                  label: t.premium.requests,
                  numeric: true,
                  render: (r) => count(r.RequestsMtd),
                },
                {
                  key: 'MonthlyAllowance',
                  label: t.premium.allowance,
                  numeric: true,
                  render: (r) => count(r.MonthlyAllowance),
                },
                {
                  key: 'PctOfAllowance',
                  label: t.premium.used,
                  numeric: true,
                  render: (r) => pct(r.PctOfAllowance, 0),
                },
                {
                  key: 'OverageRequests',
                  label: t.premium.overage,
                  numeric: true,
                  render: (r) => count(r.OverageRequests),
                },
                {
                  key: 'CostEurMtd',
                  label: t.premium.cost,
                  numeric: true,
                  render: (r) => eur(r.CostEurMtd, true),
                },
              ]}
            />
          )}
        </section>
      </div>
    </>
  );
}
