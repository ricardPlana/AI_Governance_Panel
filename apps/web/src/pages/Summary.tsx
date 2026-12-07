import { Link } from 'react-router-dom';

import { Chart, useOption, useTokens } from '../components/Chart';
import { burnupLines, sparkline } from '../components/charts';
import { Empty, ErrorState, Loading, PageHead } from '../components/ui';
import {
  SURFACE_LABEL,
  SURFACE_ORDER,
  compact,
  count,
  dayShort,
  eur,
  monthLong,
  pct,
  signedPct,
  today,
} from '../format';
import { useT } from '../i18n';
import { attentionT, type AttentionItem } from '../i18n/pages/attention';
import { summaryT } from '../i18n/pages/summary';
import { useKpi } from '../useKpi';

interface HeadlineRow {
  MtdEur: number | null;
  PrevMtdEur: number | null;
  MtdDeltaPct: number | null;
  ForecastEur: number | null;
  BudgetEur: number | null;
  MtdPctOfBudget: number | null;
  ForecastPctOfBudget: number | null;
  MeasuredSurfaces: number;
  BudgetedSurfaces: number;
  Seats: number | null;
  ActiveSeats: number | null;
  ActiveSeatPct: number | null;
  ElapsedDays: number;
  DaysInMonth: number;
}
interface BurnupRow {
  Date: string;
  DayOfMonth: number;
  ActualCumEur: number | null;
  ForecastCumEur: number | null;
  PrevMonthCumEur: number | null;
  BudgetEur: number | null;
}
interface MonthlyRow {
  Month: string;
  CostEur: number;
}
interface CostPerUserRow {
  SurfaceName: string;
  ActiveUsers28d: number | null;
  CostPerActiveUserEur: number | null;
  PrevCostPerActiveUserEur: number | null;
  DeltaPct: number | null;
}
interface FunnelRow {
  SurfaceName: string;
  Seated: number;
  Active28d: number;
  Habitual: number | null;
  ActivePct: number | null;
  HabitualPct: number | null;
}
export interface AttentionRow {
  Item: AttentionItem;
  SortOrder: number;
  Severity: 'critical' | 'warning' | 'unknown' | 'clear';
  ItemCount: number | null;
  ImpactEur: number | null;
  ImpactBasis: string | null;
}
interface CoworkRow {
  DataThrough: string | null;
  People30d: number;
  Tasks30d: number;
  M365Seated: number | null;
}
interface ProductRow {
  SurfaceName: string;
  MtdEur: number | null;
  PrevMtdEur: number | null;
  DeltaPct: number | null;
  UsageUnit: string | null;
  UsageMtd: number | null;
  UsageEntitled: number | null;
  Seated: number | null;
  Active28d: number | null;
  DataThrough: string | null;
  DataStatus: FreshnessRow['Status'] | null;
}
interface GovernanceRow {
  CustomAgents: number;
  MicrosoftAgents: number;
  OwnedPct: number | null;
  ActivePct: number | null;
  Environments: number;
  ReadableEnvironments: number;
  ReadablePct: number | null;
}
export interface FreshnessRow {
  SurfaceName: string;
  DataThrough: string | null;
  DaysBehind: number | null;
  Status: 'ok' | 'stale' | 'failing' | 'not-collected';
}

/** Where each attention item is worked. */
export const ATTENTION_TARGET: Record<AttentionItem, string> = {
  idle_seats: '/attention#reclaim',
  zombie_agents: '/attention#zombies',
  unowned_agents: '/attention#unowned',
  cost_anomalies: '/foundry',
  unreadable_environments: '/attention#environments',
  unhealthy_collectors: '/health',
  unpriced_consumption: '/health#unpriced',
};

/** The page each product row opens. */
const PRODUCT_PATH: Readonly<Record<string, string>> = {
  GitHubCopilot: '/github',
  M365Copilot: '/m365',
  CopilotStudio: '/studio',
  Foundry: '/foundry',
};

/**
 * The attention items a manager acts on. The rest — unreadable environments, failing collectors,
 * unpriced rows — are about the panel's own data, so they live on the attention and health pages
 * instead of opening the summary with alarms nobody here can resolve.
 */
const SUMMARY_ITEMS: ReadonlySet<AttentionItem> = new Set<AttentionItem>([
  'idle_seats',
  'zombie_agents',
  'unowned_agents',
]);

/** One counted problem. A null count is a check that could not run, and looks it. */
export function AttentionCard({ row }: { row: AttentionRow }): React.ReactElement {
  const t = useT(attentionT);
  const item = t.items[row.Item];
  const impact =
    row.ImpactEur != null && Number(row.ItemCount) > 0 ? item.impact(eur(row.ImpactEur)) : '';

  return (
    <Link className="act" data-severity={row.Severity} to={ATTENTION_TARGET[row.Item]}>
      <span className="act-count">{row.ItemCount == null ? '?' : count(row.ItemCount)}</span>
      <span className="act-label">{item.label}</span>
      <span className="act-impact">
        {row.Severity === 'clear' ? t.clear : row.ItemCount == null ? t.unknown : impact}
      </span>
      {row.Item === 'cost_anomalies' && row.ItemCount == null ? (
        <span className="act-note">{t.anomalyScope}</span>
      ) : null}
    </Link>
  );
}

/** A delta coloured by whether the move is good for this measure, not by its sign. */
function Delta({
  value,
  upIsGood,
  children,
}: {
  value: number | null;
  upIsGood: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const n = value == null ? null : Number(value);
  const tone = n == null || n === 0 ? 'flat' : n > 0 === upIsGood ? 'good' : 'bad';
  return (
    <span className="delta" data-tone={tone}>
      {n != null && n !== 0 ? (n > 0 ? '▲ ' : '▼ ') : ''}
      {children}
    </span>
  );
}

/** A bar for spend so far, the forecast behind it, and the budget as a rule. */
function BudgetBullet({
  mtdPct,
  forecastPct,
  label,
}: {
  mtdPct: number | null;
  forecastPct: number | null;
  label: string;
}): React.ReactElement | null {
  if (mtdPct == null || forecastPct == null) return null;
  // Scale so the larger of forecast and budget fills the track, with headroom.
  const scale = Math.max(100, Number(forecastPct)) * 1.08;
  const at = (p: number): string => `${Math.min(100, (p / scale) * 100)}%`;
  return (
    <div className="bullet" role="img" aria-label={label}>
      <span className="bullet-forecast" style={{ width: at(Number(forecastPct)) }} />
      <span className="bullet-actual" style={{ width: at(Number(mtdPct)) }} />
      <span className="bullet-budget" style={{ left: at(100) }} />
    </div>
  );
}

export function Summary({ isAdmin }: { isAdmin: boolean }): React.ReactElement {
  const tokens = useTokens();
  const t = useT(summaryT);
  const ta = useT(attentionT);

  const headline = useKpi<HeadlineRow>('headlineMtd');
  const burnup = useKpi<BurnupRow>('spendBurnup');
  const monthly = useKpi<MonthlyRow>('spendMonthly');
  const perUser = useKpi<CostPerUserRow>('costPerActiveUser');
  const funnel = useKpi<FunnelRow>('adoptionFunnel');
  const attention = useKpi<AttentionRow>('attentionQueue');
  const products = useKpi<ProductRow>('productSummary');
  const cowork = useKpi<CoworkRow>('coworkHeadline');
  const governance = useKpi<GovernanceRow>('governanceIndex');
  const freshness = useKpi<FreshnessRow>('dataFreshness');

  const h = headline.data?.rows[0];
  const burnRows = burnup.data?.rows ?? [];
  const attentionRows = attention.data?.rows ?? [];
  const idle = attentionRows.find((r) => r.Item === 'idle_seats');
  const g = governance.data?.rows[0];

  const burnOption = useOption(
    () =>
      burnupLines(
        tokens,
        burnRows.map((r) => String(r.DayOfMonth)),
        {
          actual: burnRows.map((r) => (r.ActualCumEur == null ? null : Number(r.ActualCumEur))),
          forecast: burnRows.map((r) =>
            r.ForecastCumEur == null ? null : Number(r.ForecastCumEur),
          ),
          previous: burnRows.map((r) =>
            r.PrevMonthCumEur == null ? null : Number(r.PrevMonthCumEur),
          ),
          budget: burnRows[0]?.BudgetEur == null ? null : Number(burnRows[0].BudgetEur),
        },
        t.burnup,
        (n) => eur(n),
      ),
    [tokens, t, JSON.stringify(burnRows)],
  );

  const monthRows = monthly.data?.rows ?? [];
  const sparkOption = useOption(
    () =>
      sparkline(
        tokens,
        monthRows.map((r) => Number(r.CostEur)),
      ),
    [tokens, JSON.stringify(monthRows)],
  );

  const funnelRows = funnel.data?.rows ?? [];
  const perUserRows = (perUser.data?.rows ?? []).filter((r) => r.CostPerActiveUserEur != null);
  const freshRows = [...(freshness.data?.rows ?? [])].sort(
    (a, b) =>
      SURFACE_ORDER.indexOf(a.SurfaceName as (typeof SURFACE_ORDER)[number]) -
      SURFACE_ORDER.indexOf(b.SurfaceName as (typeof SURFACE_ORDER)[number]),
  );

  return (
    <>
      <PageHead title={t.title(monthLong(today()))}>
        {h ? t.intro(h.ElapsedDays, h.DaysInMonth) : null}
      </PageHead>

      <section className="card wide products">
        <h3>{t.products.title}</h3>
        <p className="sub">{t.products.sub}</p>
        {products.isLoading ? (
          <Loading />
        ) : products.isError ? (
          <ErrorState error={products.error} />
        ) : (
          <ProductTable rows={products.data?.rows ?? []} cowork={cowork.data?.rows[0]} />
        )}
      </section>

      {isAdmin ? (
        <div className="actions" aria-label={ta.title}>
          {attention.isLoading ? (
            <Loading />
          ) : attention.isError ? (
            <ErrorState error={attention.error} />
          ) : (
            attentionRows
              .filter((r) => SUMMARY_ITEMS.has(r.Item))
              .map((r) => <AttentionCard key={r.Item} row={r} />)
          )}
        </div>
      ) : null}

      <div className="tiles">
        <div className="tile">
          <div className="label">{t.spend.label}</div>
          <div className="tile-row">
            <div className="value">{eur(h?.MtdEur)}</div>
            {monthRows.length > 1 ? (
              <div className="spark">
                <Chart option={sparkOption} height={30} ariaLabel={t.spend.label} />
              </div>
            ) : null}
          </div>
          <BudgetBullet
            mtdPct={h?.MtdPctOfBudget ?? null}
            forecastPct={h?.ForecastPctOfBudget ?? null}
            label={t.spend.bulletLabel}
          />
          <div className="foot">
            {h?.MtdDeltaPct == null ? (
              t.spend.noPrev
            ) : (
              <>
                <Delta value={h.MtdDeltaPct} upIsGood={false}>
                  {signedPct(h.MtdDeltaPct)}
                </Delta>{' '}
                {t.spend.vsPrev}
              </>
            )}
            {' · '}
            {h?.BudgetEur == null
              ? t.spend.forecastNoBudget(eur(h?.ForecastEur))
              : t.spend.forecast(eur(h.ForecastEur), eur(h.BudgetEur))}
            {h && h.MeasuredSurfaces < h.BudgetedSurfaces
              ? ` · ${t.spend.partial(h.MeasuredSurfaces, h.BudgetedSurfaces)}`
              : ''}
          </div>
        </div>

        <div className="tile">
          <div className="label">{t.costPerUser.label}</div>
          {perUserRows.length === 0 ? (
            <div className="foot">{t.costPerUser.none}</div>
          ) : (
            <ul className="tile-list">
              {perUserRows.map((r) => (
                <li key={r.SurfaceName}>
                  <span className="swatch" data-surface={r.SurfaceName} />
                  <span>{SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName}</span>
                  <b>{eur(r.CostPerActiveUserEur)}</b>
                  {r.PrevCostPerActiveUserEur != null ? (
                    <Delta value={r.DeltaPct} upIsGood={false}>
                      {t.costPerUser.before(eur(r.PrevCostPerActiveUserEur))}
                    </Delta>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <div className="foot">{t.costPerUser.foot}</div>
        </div>

        <div className="tile">
          <div className="label">{t.seats.label}</div>
          <div className="value">{pct(h?.ActiveSeatPct, 0)}</div>
          <div className="foot">{t.seats.foot(count(h?.ActiveSeats), count(h?.Seats))}</div>
        </div>

        <div className="tile">
          <div className="label">{t.reclaim.label}</div>
          <div className="value">{idle ? eur(idle.ImpactEur ?? 0) : '—'}</div>
          <div className="foot">{idle ? t.reclaim.foot(count(idle.ItemCount)) : null}</div>
        </div>
      </div>

      <div className="grid">
        <section className="card wide">
          <div className="card-head">
            <div>
              <h3>{t.burnup.title}</h3>
              <p className="sub">{t.burnup.sub}</p>
            </div>
          </div>
          {burnup.isLoading ? (
            <Loading />
          ) : burnup.isError ? (
            <ErrorState error={burnup.error} />
          ) : burnRows.every((r) => r.ActualCumEur == null || Number(r.ActualCumEur) === 0) ? (
            <Empty />
          ) : (
            <Chart option={burnOption} height={280} ariaLabel={t.burnup.aria} />
          )}
          <FreshnessStrip rows={freshRows} />
        </section>

        <section className="card">
          <h3>{t.funnel.title}</h3>
          <p className="sub">{t.funnel.sub}</p>
          {funnel.isLoading ? (
            <Loading />
          ) : funnel.isError ? (
            <ErrorState error={funnel.error} />
          ) : funnelRows.length === 0 ? (
            <Empty />
          ) : (
            funnelRows.map((r) => (
              <div key={r.SurfaceName} className="funnel">
                <div className="funnel-name">{SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName}</div>
                <FunnelBar
                  label={t.funnel.seated}
                  surface={r.SurfaceName}
                  value={count(r.Seated)}
                  pctOfSeated={100}
                  step={0}
                />
                <FunnelBar
                  label={t.funnel.active}
                  surface={r.SurfaceName}
                  value={`${count(r.Active28d)} · ${pct(r.ActivePct, 0)}`}
                  pctOfSeated={Number(r.ActivePct ?? 0)}
                  step={1}
                />
                {r.Habitual != null ? (
                  <FunnelBar
                    label={t.funnel.habitual}
                    surface={r.SurfaceName}
                    value={`${count(r.Habitual)} · ${pct(r.HabitualPct, 0)}`}
                    pctOfSeated={Number(r.HabitualPct ?? 0)}
                    step={2}
                  />
                ) : null}
              </div>
            ))
          )}
        </section>

        <section className="card">
          <h3>{t.governance.title}</h3>
          {governance.isLoading ? (
            <Loading />
          ) : !g ? (
            <Empty />
          ) : (
            <>
              <p className="sub">
                {t.governance.sub(count(g.CustomAgents), count(g.MicrosoftAgents))}
              </p>
              <Meter label={t.governance.owned} value={pct(g.OwnedPct, 0)} pct={g.OwnedPct} />
              <Meter label={t.governance.active} value={pct(g.ActivePct, 0)} pct={g.ActivePct} />
              <Meter
                label={t.governance.readable}
                value={`${count(g.ReadableEnvironments)} / ${count(g.Environments)}`}
                pct={g.ReadablePct}
                unknownRest
              />
            </>
          )}
        </section>
      </div>
    </>
  );
}

/** One row per product, each opening that product's page. */
function ProductTable({
  rows,
  cowork,
}: {
  rows: readonly ProductRow[];
  cowork: CoworkRow | undefined;
}): React.ReactElement {
  const t = useT(summaryT);
  const sorted = [...rows].sort(
    (a, b) =>
      SURFACE_ORDER.indexOf(a.SurfaceName as (typeof SURFACE_ORDER)[number]) -
      SURFACE_ORDER.indexOf(b.SurfaceName as (typeof SURFACE_ORDER)[number]),
  );

  const usage = (r: ProductRow): string => {
    if (r.UsageMtd == null || r.UsageUnit == null) return '—';
    const unit = t.products.unit[r.UsageUnit];
    const text = unit ? unit(compact(r.UsageMtd)) : compact(r.UsageMtd);
    return r.UsageEntitled == null
      ? text
      : `${text} ${t.products.ofEntitled(compact(r.UsageEntitled))}`;
  };

  const row = (r: ProductRow): React.ReactElement => (
    <tr key={r.SurfaceName}>
      <td>
        <Link to={PRODUCT_PATH[r.SurfaceName] ?? '/summary'} className="product-link">
          <span className="swatch" data-surface={r.SurfaceName} />
          {SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName}
        </Link>
      </td>
      <td className="num">
        {r.MtdEur != null ? (
          <b>{eur(r.MtdEur)}</b>
        ) : r.UsageMtd != null && Number(r.UsageMtd) > 0 ? (
          <span className="muted">{t.products.notPriced}</span>
        ) : (
          '—'
        )}
      </td>
      <td className="num">
        {r.DeltaPct != null ? (
          <Delta value={r.DeltaPct} upIsGood={false}>
            {signedPct(r.DeltaPct)}
          </Delta>
        ) : r.MtdEur != null && Number(r.MtdEur) > 0 ? (
          <span className="muted">{t.products.newSurface}</span>
        ) : (
          '—'
        )}
      </td>
      <td className="num">{usage(r)}</td>
      <td className="num">
        {r.Active28d == null
          ? '—'
          : r.Seated == null
            ? count(r.Active28d)
            : t.products.activeOf(count(r.Active28d), count(r.Seated))}
      </td>
      <td className="num">
        {r.DataStatus === 'not-collected' || r.DataStatus == null ? (
          <span className="muted">{t.notCollected}</span>
        ) : (
          dayShort(r.DataThrough)
        )}
      </td>
    </tr>
  );

  return (
    <table>
      <thead>
        <tr>
          <th>{t.products.cols.product}</th>
          <th className="num">{t.products.cols.spend}</th>
          <th className="num">{t.products.cols.vsPrev}</th>
          <th className="num">{t.products.cols.usage}</th>
          <th className="num">{t.products.cols.active}</th>
          <th className="num">{t.products.cols.data}</th>
        </tr>
      </thead>
      <tbody>
        {sorted.flatMap((r) =>
          r.SurfaceName === 'M365Copilot'
            ? [
                row(r),
                // Cowork runs under the M365 licence, so it has no spend of its own, but it is
                // its own product with its own unit: tasks.
                <tr key="cowork">
                  <td>
                    <Link to="/cowork" className="product-link">
                      <span className="swatch" data-surface="Cowork" />
                      {t.products.cowork}
                    </Link>
                  </td>
                  {cowork?.DataThrough ? (
                    <>
                      <td className="num">
                        <span className="muted">{t.products.coworkIncluded}</span>
                      </td>
                      <td className="num">—</td>
                      <td className="num">{t.products.coworkTasks(count(cowork.Tasks30d))}</td>
                      <td className="num">
                        {cowork.M365Seated == null
                          ? count(cowork.People30d)
                          : t.products.activeOf(count(cowork.People30d), count(cowork.M365Seated))}
                      </td>
                      <td className="num">{dayShort(cowork.DataThrough)}</td>
                    </>
                  ) : (
                    <td className="muted" colSpan={5}>
                      {t.products.coworkPending}
                    </td>
                  )}
                </tr>,
              ]
            : [row(r)],
        )}
      </tbody>
    </table>
  );
}

function FunnelBar({
  label,
  surface,
  value,
  pctOfSeated,
  step,
}: {
  label: string;
  surface: string;
  value: string;
  pctOfSeated: number;
  step: number;
}): React.ReactElement {
  return (
    <div className="funnel-row">
      <span className="funnel-label">{label}</span>
      <span className="funnel-track">
        <span
          className="funnel-bar"
          data-surface={surface}
          data-step={step}
          style={{ width: `${Math.max(0, Math.min(100, pctOfSeated))}%` }}
        />
      </span>
      <span className="funnel-value">{value}</span>
    </div>
  );
}

/** A share as a bar. `unknownRest` hatches the remainder: not "no", but "could not look". */
function Meter({
  label,
  value,
  pct: share,
  unknownRest,
}: {
  label: string;
  value: string;
  pct: number | null;
  unknownRest?: boolean;
}): React.ReactElement {
  return (
    <div className="meter-row">
      <span>{label}</span>
      <b>{value}</b>
      <span className="meter" data-unknown-rest={unknownRest ? 'true' : undefined}>
        <span style={{ width: `${share == null ? 0 : Math.min(100, Number(share))}%` }} />
      </span>
    </div>
  );
}

/** How recent each surface's data is, under the chart that depends on it. */
export function FreshnessStrip({ rows }: { rows: readonly FreshnessRow[] }): React.ReactElement {
  const t = useT(summaryT);
  return (
    <div className="freshness">
      <span>{t.health}</span>
      {rows.map((r) => (
        <Link key={r.SurfaceName} to="/health" className="fresh-chip" data-status={r.Status}>
          <span className="dot" aria-hidden="true" />
          <b>{SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName}</b>{' '}
          {r.Status === 'not-collected' ? t.notCollected : t.through(dayShort(r.DataThrough))}
        </Link>
      ))}
    </div>
  );
}
