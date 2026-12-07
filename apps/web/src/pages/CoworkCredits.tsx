import { Chart, useOption, useTokens } from '../components/Chart';
import { burnupLines } from '../components/charts';
import { DataTable, Empty, ErrorState, Loading, StatTile } from '../components/ui';
import { count, dayShort, eur, monthShort, pct } from '../format';
import { useT } from '../i18n';
import { coworkT } from '../i18n/pages/cowork';
import { useKpi } from '../useKpi';

interface BudgetRow {
  Month: string;
  LoadedThrough: string | null;
  CreditsMtd: number;
  BilledOnTopMtd: number;
  PeriodLimit: number | null;
  PerUserLimit: number | null;
  PctOfLimit: number | null;
  DailyPace14d: number | null;
  ProjectedMonthEnd: number | null;
  ProjectedPctOfLimit: number | null;
  LimitReachedOn: string | null;
  PrepaidPurchased: number | null;
  PrepaidRemaining: number | null;
  PrepaidRunsOutOn: string | null;
  CostEurMtd: number | null;
  BilledOnTopEurMtd: number | null;
  AmountSource: 'computed' | 'unpriced';
  Status: 'ok' | 'warning' | 'critical';
  StatusReason: string | null;
}
interface BurnupRow {
  DayOfMonth: number;
  ActualCum: number | null;
  ForecastCum: number | null;
  PrevMonthCum: number | null;
  PeriodLimit: number | null;
}
interface CreditMonthRow {
  Month: string;
  PeriodKind: 'month' | 'mtd';
  AsOfDate: string;
  PeopleWithCredits: number;
  Credits: number;
  Sessions: number | null;
  CreditsPerSession: number | null;
  PctOfLimits: number | null;
  Source: 'api' | 'export';
}
interface FundingRow {
  Month: string;
  FundingClass: string;
  Credits: number;
  IsBilledOnTop: boolean;
  AmountEur: number | null;
  AmountSource: string;
}
interface ServiceRow {
  Month: string;
  Service: string;
  Credits: number;
  IsPartial: number | boolean;
}
interface CreditPersonRow {
  PrincipalId: string;
  PersonName: string;
  Credits: number;
  PrevMonthCredits: number | null;
  Credits30d: number | null;
  Sessions: number | null;
  CreditsPerSession: number | null;
  CreditLimit: number | null;
  PctOfLimit: number | null;
}
interface SpikeRow {
  PrincipalId: string;
  PersonName: string;
  Date: string;
  Credits: number;
  BaselineDailyAvg: number;
  TimesBaseline: number | null;
  IsFirstUse: boolean;
}

const RAG: Record<BudgetRow['Status'], { rag: string; glyph: string }> = {
  ok: { rag: 'green', glyph: '●' },
  warning: { rag: 'amber', glyph: '▲' },
  critical: { rag: 'red', glyph: '■' },
};

/**
 * Copilot Credits: how close the month is to the spending policy's limit, when prepaid credit runs
 * out, how it was paid, and who is spending. Every figure is a `vw_Kpi_CopilotCredit*` view; this
 * component only lays them out and picks the words for the status the view decided.
 */
export function CoworkCredits({ isAdmin }: { isAdmin: boolean }): React.ReactElement | null {
  const tokens = useTokens();
  const t = useT(coworkT).credits;

  const budget = useKpi<BudgetRow>('copilotCreditBudget');
  const burnup = useKpi<BurnupRow>('copilotCreditBurnup');
  const months = useKpi<CreditMonthRow>('copilotCreditsMonthly');
  const funding = useKpi<FundingRow>('copilotCreditFunding');
  const services = useKpi<ServiceRow>('copilotCreditsByService');
  const people = useKpi<CreditPersonRow>(
    'copilotCreditsPeople',
    { limit: 500 },
    { enabled: isAdmin },
  );
  const spikes = useKpi<SpikeRow>('copilotCreditSpikes', { limit: 100 }, { enabled: isAdmin });

  const b = budget.data?.rows[0];
  const burnRows = burnup.data?.rows ?? [];
  const monthRows = months.data?.rows ?? [];
  const latest = monthRows[monthRows.length - 1];

  const burnOption = useOption(
    () =>
      burnupLines(
        tokens,
        burnRows.map((r) => String(r.DayOfMonth)),
        {
          actual: burnRows.map((r) => (r.ActualCum == null ? null : Number(r.ActualCum))),
          forecast: burnRows.map((r) => (r.ForecastCum == null ? null : Number(r.ForecastCum))),
          previous: burnRows.map((r) => (r.PrevMonthCum == null ? null : Number(r.PrevMonthCum))),
          budget: burnRows[0]?.PeriodLimit == null ? null : Number(burnRows[0].PeriodLimit),
        },
        t.burnup,
        (n) => count(n),
        tokens.series['Cowork'],
      ),
    [tokens, t, JSON.stringify(burnRows)],
  );

  if (budget.isLoading || months.isLoading) return <Loading />;
  if (budget.isError) return <ErrorState error={budget.error} />;
  if (!latest && !b?.LoadedThrough) {
    return (
      <section className="card wide credits">
        <h3>{t.title}</h3>
        <Empty>{t.none}</Empty>
      </section>
    );
  }

  const reason = (): string => {
    if (!b) return '';
    switch (b.StatusReason) {
      case 'limitReached':
        return t.reason.limitReached(count(b.PeriodLimit));
      case 'limitProjected':
        return t.reason.limitProjected(
          b.LimitReachedOn ? dayShort(b.LimitReachedOn) : null,
          pct(b.ProjectedPctOfLimit, 0),
        );
      case 'limitNear':
        return t.reason.limitNear(pct(b.PctOfLimit, 0));
      case 'limitProjectedNear':
        return t.reason.limitProjectedNear(pct(b.ProjectedPctOfLimit, 0));
      case 'prepaidLow':
        return t.reason.prepaidLow(dayShort(b.PrepaidRunsOutOn));
      default:
        return t.reason.ok;
    }
  };
  const rag = b ? RAG[b.Status] : null;
  const asOf = b?.LoadedThrough ?? latest?.AsOfDate ?? null;
  const fundingRows = (funding.data?.rows ?? []).slice().reverse();
  const serviceRows = (services.data?.rows ?? []).slice().reverse();

  return (
    <section className="card wide credits">
      <h3>{t.title}</h3>
      <p className="sub">
        {latest?.Source === 'export' ? t.subExport(dayShort(asOf)) : t.sub(dayShort(asOf))}
      </p>

      {b && rag ? (
        <p className="note">
          <span className="rag" data-rag={rag.rag}>
            <span className="glyph" aria-hidden="true">
              {rag.glyph}
            </span>
            {t.status[b.Status]}
          </span>{' '}
          {reason()}
        </p>
      ) : null}

      {b ? (
        <div className="tiles">
          <StatTile
            label={t.tiles.mtd}
            value={count(b.CreditsMtd)}
            foot={
              b.PeriodLimit == null
                ? t.tiles.noLimit
                : t.tiles.mtdFoot(pct(b.PctOfLimit), count(b.PeriodLimit))
            }
          />
          <StatTile
            label={t.tiles.projected}
            value={count(b.ProjectedMonthEnd)}
            foot={
              b.PeriodLimit == null
                ? t.tiles.paceFoot
                : t.tiles.projectedFoot(pct(b.ProjectedPctOfLimit, 0))
            }
          />
          <StatTile label={t.tiles.pace} value={count(b.DailyPace14d)} foot={t.tiles.paceFoot} />
          <StatTile
            label={t.tiles.prepaid}
            value={count(b.PrepaidRemaining)}
            foot={t.tiles.prepaidFoot(
              count(b.PrepaidPurchased),
              b.PrepaidRunsOutOn ? dayShort(b.PrepaidRunsOutOn) : null,
            )}
          />
          <StatTile
            label={t.tiles.cost}
            value={b.AmountSource === 'unpriced' ? t.tiles.noPrice : eur(b.CostEurMtd)}
            foot={
              b.AmountSource === 'unpriced'
                ? t.tiles.noPriceFoot
                : t.tiles.costFoot(eur(b.BilledOnTopEurMtd))
            }
          />
        </div>
      ) : null}

      <h3 className="subhead">{t.burnup.title}</h3>
      <p className="sub">{t.burnup.sub}</p>
      {burnup.isLoading ? (
        <Loading />
      ) : burnRows.length === 0 ? (
        <Empty />
      ) : (
        <Chart option={burnOption} height={260} ariaLabel={t.burnup.aria} />
      )}

      <h3 className="subhead">{t.tableMonths.title}</h3>
      <DataTable
        rows={monthRows}
        columns={[
          {
            key: 'Month',
            label: t.tableMonths.month,
            render: (r) => `${monthShort(r.Month)}${r.PeriodKind === 'mtd' ? ` (${t.mtd})` : ''}`,
          },
          {
            key: 'Credits',
            label: t.tableMonths.credits,
            numeric: true,
            render: (r) => count(r.Credits),
          },
          { key: 'PeopleWithCredits', label: t.tableMonths.people, numeric: true },
          {
            key: 'Sessions',
            label: t.tableMonths.sessions,
            numeric: true,
            render: (r) => count(r.Sessions),
          },
          {
            key: 'CreditsPerSession',
            label: t.tableMonths.perSession,
            numeric: true,
            render: (r) => count(r.CreditsPerSession),
          },
          {
            key: 'PctOfLimits',
            label: t.tableMonths.limit,
            numeric: true,
            render: (r) => pct(r.PctOfLimits),
          },
          {
            key: 'Source',
            label: t.tableMonths.source,
            render: (r) => (r.Source === 'export' ? t.tableMonths.export : t.tableMonths.api),
          },
        ]}
      />

      <div className="grid">
        <div>
          <h3 className="subhead">{t.funding.title}</h3>
          <p className="sub">{t.funding.sub}</p>
          <DataTable
            rows={fundingRows}
            columns={[
              { key: 'Month', label: t.funding.cols.month, render: (r) => monthShort(r.Month) },
              {
                key: 'FundingClass',
                label: t.funding.cols.fundingClass,
                render: (r) =>
                  r.IsBilledOnTop ? (
                    <strong>{t.funding.classes[r.FundingClass] ?? r.FundingClass}</strong>
                  ) : (
                    (t.funding.classes[r.FundingClass] ?? r.FundingClass)
                  ),
              },
              {
                key: 'Credits',
                label: t.funding.cols.credits,
                numeric: true,
                render: (r) => count(r.Credits),
              },
              {
                key: 'AmountEur',
                label: t.funding.cols.eur,
                numeric: true,
                render: (r) =>
                  r.AmountSource === 'unpriced' ? t.funding.unpriced : eur(r.AmountEur),
              },
            ]}
          />
        </div>
        <div>
          <h3 className="subhead">{t.services.title}</h3>
          <p className="sub">{t.services.sub}</p>
          <DataTable
            rows={serviceRows}
            columns={[
              {
                key: 'Month',
                label: t.services.cols.month,
                render: (r) => `${monthShort(r.Month)}${r.IsPartial ? ` (${t.mtd})` : ''}`,
              },
              {
                key: 'Service',
                label: t.services.cols.service,
                render: (r) => t.services.names[r.Service] ?? r.Service,
              },
              {
                key: 'Credits',
                label: t.services.cols.credits,
                numeric: true,
                render: (r) => count(r.Credits),
              },
            ]}
          />
        </div>
      </div>

      <h3 className="subhead">{t.people}</h3>
      {!isAdmin ? (
        <p className="note">{t.exec}</p>
      ) : people.isLoading ? (
        <Loading />
      ) : people.isError ? (
        <ErrorState error={people.error} />
      ) : (
        <>
          {b && b.PerUserLimit == null ? <p className="sub">{t.noPerUserLimit}</p> : null}
          <DataTable
            rows={people.data?.rows ?? []}
            columns={[
              { key: 'PersonName', label: t.cols.person },
              {
                key: 'Credits30d',
                label: t.cols.last30,
                numeric: true,
                render: (r) => count(r.Credits30d),
                sortValue: (r) => (r.Credits30d == null ? null : Number(r.Credits30d)),
              },
              {
                key: 'Credits',
                label: t.cols.credits,
                numeric: true,
                render: (r) => count(r.Credits),
                sortValue: (r) => Number(r.Credits),
              },
              {
                key: 'PrevMonthCredits',
                label: t.cols.prev,
                numeric: true,
                render: (r) => count(r.PrevMonthCredits),
                sortValue: (r) => (r.PrevMonthCredits == null ? null : Number(r.PrevMonthCredits)),
              },
              {
                key: 'Sessions',
                label: t.cols.sessions,
                numeric: true,
                render: (r) => count(r.Sessions),
                sortValue: (r) => (r.Sessions == null ? null : Number(r.Sessions)),
              },
              {
                key: 'CreditsPerSession',
                label: t.cols.perSession,
                numeric: true,
                render: (r) => count(r.CreditsPerSession),
                sortValue: (r) =>
                  r.CreditsPerSession == null ? null : Number(r.CreditsPerSession),
              },
              ...(b?.PerUserLimit == null
                ? []
                : [
                    {
                      key: 'PctOfLimit' as const,
                      label: t.cols.limit,
                      numeric: true,
                      render: (r: CreditPersonRow) => pct(r.PctOfLimit),
                      sortValue: (r: CreditPersonRow) =>
                        r.PctOfLimit == null ? null : Number(r.PctOfLimit),
                    },
                  ]),
            ]}
          />

          <h3 className="subhead">{t.spikes.title}</h3>
          <p className="sub">{t.spikes.sub}</p>
          {spikes.isLoading ? (
            <Loading />
          ) : (spikes.data?.rows ?? []).length === 0 ? (
            <p className="note">{t.spikes.none}</p>
          ) : (
            <DataTable
              rows={spikes.data?.rows ?? []}
              columns={[
                { key: 'PersonName', label: t.spikes.cols.person },
                { key: 'Date', label: t.spikes.cols.date, render: (r) => dayShort(r.Date) },
                {
                  key: 'Credits',
                  label: t.spikes.cols.credits,
                  numeric: true,
                  render: (r) => count(r.Credits),
                  sortValue: (r) => Number(r.Credits),
                },
                {
                  key: 'BaselineDailyAvg',
                  label: t.spikes.cols.baseline,
                  numeric: true,
                  render: (r) => count(r.BaselineDailyAvg),
                },
                {
                  key: 'TimesBaseline',
                  label: t.spikes.cols.times,
                  numeric: true,
                  render: (r) => (r.IsFirstUse ? t.spikes.firstUse : `×${count(r.TimesBaseline)}`),
                  sortValue: (r) => (r.TimesBaseline == null ? null : Number(r.TimesBaseline)),
                },
              ]}
            />
          )}
        </>
      )}
    </section>
  );
}
