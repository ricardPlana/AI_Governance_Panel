import { Chart, useOption, useTokens } from '../components/Chart';
import { trendLines } from '../components/charts';
import {
  ChartCard,
  DataTable,
  Empty,
  ErrorState,
  Loading,
  PageHead,
  StatTile,
} from '../components/ui';
import { SURFACE_LABEL, count, day, dayShort, isoDaysAgo, today } from '../format';
import { useT } from '../i18n';
import { healthT } from '../i18n/pages/health';
import { useKpi } from '../useKpi';

interface FreshnessRow {
  SurfaceName: string;
  DataThrough: string | null;
  DaysBehind: number | null;
  ManualImportUtc: string | null;
  DaysSinceManualImport: number | null;
  Collectors: number;
  HealthyCollectors: number;
  CoveredUnits: number | null;
  TotalUnits: number | null;
  Status: 'ok' | 'stale' | 'failing' | 'not-collected';
}
interface HealthRow {
  Collector: string;
  WatermarkKind: string;
  WatermarkValue: string | null;
  LastSuccessUtc: string | null;
  LastRowsWritten: number;
  LastError: string | null;
  ConsecutiveFailures: number;
  HoursSinceSuccess: number | null;
  SlaHours: number;
  Status: 'ok' | 'stale' | 'failing' | 'never-run';
}
interface UnpricedRow {
  SurfaceName: string;
  Unit: string;
  RowCountUnpriced: number;
  QuantityUnpriced: number;
  FirstDate: string | null;
  LastDate: string | null;
  LikelyCause: string;
}
interface VolumeRow {
  Date: string;
  FactTable: string;
  Rows: number;
}

/** Freshness per surface, then the collectors and ingest behind it. Replaces the Ops page. */
export function Health(): React.ReactElement {
  const tokens = useTokens();
  const t = useT(healthT);

  const freshness = useKpi<FreshnessRow>('dataFreshness');
  const health = useKpi<HealthRow>('collectorHealth');
  const unpriced = useKpi<UnpricedRow>('unpricedConsumption');
  const volume = useKpi<VolumeRow>('ingestVolume', { from: isoDaysAgo(30), to: today() });

  const rows = health.data?.rows ?? [];
  const failing = rows.filter((r) => r.Status !== 'ok').length;

  const volumeRows = volume.data?.rows ?? [];
  const dates = [...new Set(volumeRows.map((r) => day(r.Date)))].sort();
  // The three busiest tables get the line slots and the rest are summed into "Other tables".
  // Cycling four product colours over a dozen tables gave several lines the same colour, and
  // colours that read as GitHub or Studio on lines that are neither. Rows are additive, so the
  // sum is a real figure. The table view lists every table.
  const totalsByTable = new Map<string, number>();
  for (const r of volumeRows) {
    totalsByTable.set(r.FactTable, (totalsByTable.get(r.FactTable) ?? 0) + Number(r.Rows));
  }
  const ranked = [...totalsByTable].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const named = ranked.slice(0, tokens.lines.length);
  const tables = ranked.length > named.length ? [...named, t.volume.other] : named;
  const colors = [...tokens.lines.slice(0, named.length), tokens.seriesOther];

  const volumeOption = useOption(
    () =>
      trendLines(
        tokens,
        dates,
        tables.map((table, i) => ({
          name: table,
          color: colors[i] ?? tokens.seriesOther,
          values: dates.map((d) => {
            // Absent means no rows were written for that table that day, which is a real zero —
            // unlike a missing rate or an unobserved metric.
            return volumeRows
              .filter(
                (r) =>
                  day(r.Date) === d &&
                  (table === t.volume.other ? !named.includes(r.FactTable) : r.FactTable === table),
              )
              .reduce((sum, r) => sum + Number(r.Rows), 0);
          }),
        })),
        (n) => count(n),
      ),
    [tokens, JSON.stringify(volumeRows)],
  );

  return (
    <>
      <PageHead title={t.title}>{t.intro}</PageHead>

      <div className="tiles">
        <StatTile label={t.tiles.collectors} value={count(rows.length)} foot={t.tiles.registered} />
        <StatTile label={t.tiles.unhealthy} value={count(failing)} foot={t.tiles.unhealthyFoot} />
      </div>

      <div className="grid">
        <section className="card wide">
          <h3>{t.freshness.title}</h3>
          <p className="sub">{t.freshness.sub}</p>
          {freshness.isLoading ? (
            <Loading />
          ) : freshness.isError ? (
            <ErrorState error={freshness.error} />
          ) : (
            <DataTable
              rows={freshness.data?.rows ?? []}
              columns={[
                {
                  key: 'SurfaceName',
                  label: t.freshness.surface,
                  render: (r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName,
                },
                { key: 'Status', label: t.freshness.status, render: (r) => t.status[r.Status] },
                {
                  key: 'DataThrough',
                  label: t.freshness.through,
                  render: (r) => dayShort(r.DataThrough),
                },
                {
                  key: 'DaysBehind',
                  label: t.freshness.behind,
                  numeric: true,
                  render: (r) =>
                    r.DaysBehind == null ? '—' : t.freshness.behindDays(count(r.DaysBehind)),
                },
                {
                  key: 'HealthyCollectors',
                  label: t.freshness.collectors,
                  numeric: true,
                  render: (r) => `${count(r.HealthyCollectors)} / ${count(r.Collectors)}`,
                },
                {
                  key: 'ManualImportUtc',
                  label: t.freshness.manual,
                  render: (r) =>
                    r.DaysSinceManualImport == null
                      ? '—'
                      : t.freshness.manualAgo(count(r.DaysSinceManualImport)),
                },
                {
                  key: 'CoveredUnits',
                  label: t.freshness.coverage,
                  render: (r) =>
                    r.TotalUnits == null
                      ? '—'
                      : t.freshness.coverageOf(count(r.CoveredUnits), count(r.TotalUnits)),
                },
              ]}
            />
          )}
        </section>

        <section className="card wide">
          <h3>{t.collectors.title}</h3>
          <p className="sub">{t.collectors.sub}</p>
          {health.isLoading ? (
            <Loading />
          ) : health.isError ? (
            <ErrorState error={health.error} />
          ) : (
            <DataTable
              rows={rows}
              columns={[
                { key: 'Collector', label: t.collectors.collector },
                {
                  key: 'Status',
                  label: t.collectors.status,
                  render: (r) => t.status[r.Status] ?? r.Status,
                },
                { key: 'WatermarkKind', label: t.collectors.mode },
                {
                  key: 'WatermarkValue',
                  label: t.collectors.watermark,
                  render: (r) => (r.WatermarkValue ? r.WatermarkValue.slice(0, 19) : '—'),
                },
                {
                  key: 'HoursSinceSuccess',
                  label: t.collectors.sinceSuccess,
                  numeric: true,
                  render: (r) =>
                    r.HoursSinceSuccess == null
                      ? t.collectors.never
                      : t.collectors.hours(count(r.HoursSinceSuccess)),
                },
                {
                  key: 'SlaHours',
                  label: t.collectors.sla,
                  numeric: true,
                  render: (r) => t.collectors.hours(count(r.SlaHours)),
                },
                {
                  key: 'LastRowsWritten',
                  label: t.collectors.rows,
                  numeric: true,
                  render: (r) => count(r.LastRowsWritten),
                },
                {
                  key: 'ConsecutiveFailures',
                  label: t.collectors.failures,
                  numeric: true,
                  render: (r) => count(r.ConsecutiveFailures),
                },
              ]}
            />
          )}
        </section>

        <section className="card wide" id="unpriced">
          <h3>{t.unpriced.title}</h3>
          <p className="sub">{t.unpriced.sub}</p>
          {unpriced.isLoading ? (
            <Loading />
          ) : (
            <DataTable
              rows={unpriced.data?.rows ?? []}
              empty={t.unpriced.empty}
              columns={[
                {
                  key: 'SurfaceName',
                  label: t.unpriced.surface,
                  render: (r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName,
                },
                { key: 'Unit', label: t.unpriced.unit },
                {
                  key: 'RowCountUnpriced',
                  label: t.unpriced.rows,
                  numeric: true,
                  render: (r) => count(r.RowCountUnpriced),
                },
                {
                  key: 'QuantityUnpriced',
                  label: t.unpriced.quantity,
                  numeric: true,
                  render: (r) => count(r.QuantityUnpriced),
                },
                { key: 'FirstDate', label: t.unpriced.from, render: (r) => dayShort(r.FirstDate) },
                { key: 'LastDate', label: t.unpriced.to, render: (r) => dayShort(r.LastDate) },
                { key: 'LikelyCause', label: t.unpriced.cause },
              ]}
            />
          )}
        </section>

        <ChartCard
          wide
          title={t.volume.title}
          subtitle={t.volume.sub}
          chart={
            volume.isLoading ? (
              <Loading />
            ) : dates.length === 0 ? (
              <Empty />
            ) : (
              <Chart option={volumeOption} height={260} ariaLabel={t.volume.aria} />
            )
          }
          table={
            <DataTable
              rows={[...volumeRows].reverse()}
              limit={80}
              columns={[
                { key: 'Date', label: t.volume.date, render: (r) => day(r.Date) },
                { key: 'FactTable', label: t.volume.table },
                {
                  key: 'Rows',
                  label: t.volume.rows,
                  numeric: true,
                  render: (r) => count(r.Rows),
                },
              ]}
            />
          }
        />
      </div>
    </>
  );
}
