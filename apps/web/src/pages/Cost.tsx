import { Chart, useOption, useTokens } from '../components/Chart';
import { budgetBars, stackedCostBySurface } from '../components/charts';
import {
  ChartCard,
  DataTable,
  Empty,
  ErrorState,
  Loading,
  PageHead,
  RagBadge,
  StatTile,
} from '../components/ui';
import { SURFACE_LABEL, SURFACE_ORDER, count, day, eur, isoDaysAgo, pct, today } from '../format';
import { useT } from '../i18n';
import { costT } from '../i18n/pages/cost';
import { useKpi } from '../useKpi';

interface CostRow {
  Date: string;
  SurfaceName: string;
  CostEur: number;
}
interface BudgetRow {
  SurfaceName: string;
  BudgetEur: number;
  WarnAtPct: number;
  /** Null when the surface has no cost rows at all — not measured, as distinct from zero spend. */
  MtdEur: number | null;
  PctOfBudget: number | null;
  HasData: number;
  Rag: string;
}
interface ForecastRow {
  SurfaceName: string;
  MtdEur: number;
  ElapsedDays: number;
  DaysInMonth: number;
  ForecastEur: number;
}
interface RatioRow {
  SurfaceName: string;
  SeatedPrincipals: number;
  ActivePrincipals: number;
  ActivePct: number | null;
}

export function Cost(): React.ReactElement {
  const t = useT(costT);
  const tokens = useTokens();
  const from = isoDaysAgo(90);
  const daily = useKpi<CostRow>('totalCostDaily', { from, to: today() });
  const budget = useKpi<BudgetRow>('budgetStatus');
  const forecast = useKpi<ForecastRow>('monthEndForecast');
  const ratio = useKpi<RatioRow>('activeRatio28d');

  const rows = daily.data?.rows ?? [];
  const dates = [...new Set(rows.map((r) => day(r.Date)))].sort();
  const valuesBySurface: Record<string, number[]> = {};
  for (const surface of SURFACE_ORDER) {
    valuesBySurface[surface] = dates.map((d) =>
      Number(rows.find((r) => day(r.Date) === d && r.SurfaceName === surface)?.CostEur ?? 0),
    );
  }

  const costOption = useOption(
    () => stackedCostBySurface(tokens, dates, valuesBySurface, (n) => eur(n)),
    [tokens, dates.join(), JSON.stringify(valuesBySurface)],
  );

  const budgetRows = budget.data?.rows ?? [];

  // A surface with no collected data must not be drawn as a 0% bar. Number(null) is 0, and a bar
  // at zero reads as "nothing spent" — the one reading that is certainly wrong, because nobody
  // measured. Unmeasured surfaces leave the chart entirely and are named beneath it instead.
  const measured = budgetRows.filter((r) => r.HasData === 1);
  const unmeasured = budgetRows.filter((r) => r.HasData !== 1);

  const budgetOption = useOption(
    () =>
      budgetBars(
        tokens,
        measured.map((r) => ({
          surface: r.SurfaceName,
          pct: Number(r.PctOfBudget),
          warnAt: Number(r.WarnAtPct),
        })),
        (n) => `${n.toFixed(0)}%`,
        t.col.budget,
      ),
    [tokens, t, JSON.stringify(measured)],
  );

  const mtdTotal = measured.reduce((sum, r) => sum + Number(r.MtdEur ?? 0), 0);
  const forecastTotal = (forecast.data?.rows ?? []).reduce((s, r) => s + Number(r.ForecastEur), 0);
  const overBudget = measured.filter((r) => r.Rag === 'amber' || r.Rag === 'red').length;

  return (
    <>
      <PageHead title={t.title}>{t.intro}</PageHead>

      <div className="tiles">
        <StatTile
          label={t.tiles.mtd}
          value={eur(mtdTotal)}
          foot={
            unmeasured.length === 0
              ? t.tiles.allSurfaces
              : t.tiles.measuredOf(
                  measured.length,
                  budgetRows.length,
                  unmeasured.map((r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName).join(', '),
                )
          }
        />
        <StatTile label={t.tiles.forecast} value={eur(forecastTotal)} foot={t.tiles.forecastFoot} />
        <StatTile
          label={t.tiles.offBudget}
          value={count(overBudget)}
          foot={t.tiles.offBudgetFoot(measured.length, unmeasured.length)}
        />
      </div>

      <div className="grid">
        <ChartCard
          wide
          title={t.costChart.title}
          subtitle={t.costChart.subtitle}
          chart={
            daily.isLoading ? (
              <Loading />
            ) : daily.isError ? (
              <ErrorState error={daily.error} />
            ) : dates.length === 0 ? (
              <Empty />
            ) : (
              <Chart option={costOption} height={300} ariaLabel={t.costChart.aria} />
            )
          }
          table={
            <DataTable
              rows={[...rows].reverse()}
              limit={60}
              columns={[
                { key: 'Date', label: t.col.date, render: (r) => day(r.Date) },
                {
                  key: 'SurfaceName',
                  label: t.col.surface,
                  render: (r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName,
                },
                {
                  key: 'CostEur',
                  label: t.col.cost,
                  numeric: true,
                  render: (r) => eur(r.CostEur, true),
                },
              ]}
            />
          }
        />

        <ChartCard
          title={t.budgetChart.title}
          subtitle={t.budgetChart.subtitle}
          chart={
            budget.isLoading ? (
              <Loading />
            ) : budget.isError ? (
              <ErrorState error={budget.error} />
            ) : budgetRows.length === 0 ? (
              <Empty>{t.budgetChart.noBudgets}</Empty>
            ) : measured.length === 0 ? (
              <Empty>{t.budgetChart.noData}</Empty>
            ) : (
              <>
                <Chart option={budgetOption} height={200} ariaLabel={t.budgetChart.aria} />
                {unmeasured.length > 0 && (
                  <p className="note">
                    {t.budgetChart.notShown}{' '}
                    {unmeasured
                      .map((r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName)
                      .join(', ')}
                    .
                  </p>
                )}
              </>
            )
          }
          table={
            <DataTable
              rows={budgetRows}
              columns={[
                {
                  key: 'SurfaceName',
                  label: t.col.surface,
                  render: (r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName,
                },
                {
                  key: 'MtdEur',
                  label: t.col.mtd,
                  numeric: true,
                  render: (r) => (r.HasData === 1 ? eur(r.MtdEur ?? 0) : '—'),
                },
                {
                  key: 'BudgetEur',
                  label: t.col.budget,
                  numeric: true,
                  render: (r) => eur(r.BudgetEur),
                },
                { key: 'Rag', label: t.col.status, render: (r) => <RagBadge rag={r.Rag} /> },
              ]}
            />
          }
        />

        <section className="card">
          <h3>{t.ratio.title}</h3>
          <p className="sub">{t.ratio.subtitle}</p>
          {ratio.isLoading ? (
            <Loading />
          ) : ratio.isError ? (
            <ErrorState error={ratio.error} />
          ) : (
            <DataTable
              rows={(ratio.data?.rows ?? []).filter((r) => Number(r.SeatedPrincipals) > 0)}
              columns={[
                {
                  key: 'SurfaceName',
                  label: t.col.surface,
                  render: (r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName,
                },
                {
                  key: 'SeatedPrincipals',
                  label: t.col.seated,
                  numeric: true,
                  render: (r) => count(r.SeatedPrincipals),
                },
                {
                  key: 'ActivePrincipals',
                  label: t.col.active,
                  numeric: true,
                  render: (r) => count(r.ActivePrincipals),
                },
                {
                  key: 'ActivePct',
                  label: t.col.activePct,
                  numeric: true,
                  render: (r) => pct(r.ActivePct),
                },
              ]}
              empty={t.ratio.empty}
            />
          )}
        </section>
      </div>
    </>
  );
}
