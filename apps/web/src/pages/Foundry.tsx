import { useState } from 'react';

import { Chart, useOption, useTokens } from '../components/Chart';
import { anomalyLine, rankedBars } from '../components/charts';
import {
  ChartCard,
  DataTable,
  Empty,
  ErrorState,
  Loading,
  PageHead,
  StatTile,
} from '../components/ui';
import { compact, day, eur, isoDaysAgo, today } from '../format';
import { useT } from '../i18n';
import { foundryT } from '../i18n/pages/foundry';
import { useKpi } from '../useKpi';

interface DailyRow {
  Date: string;
  Deployment: string;
  TokensIn: number;
  TokensOut: number;
  CostEur: number;
}
interface EfficiencyRow {
  Deployment: string;
  Tokens30d: number;
  CostEur30d: number;
  EurPerMillionTokens: number | null;
}
interface AnomalyRow {
  Date: string;
  Deployment: string;
  Tokens: number;
  MeanTokens: number;
  StdevTokens: number;
  IsAnomaly: number;
}

export function Foundry(): React.ReactElement {
  const t = useT(foundryT);
  const tokens = useTokens();
  const daily = useKpi<DailyRow>('foundryDeploymentDaily', { from: isoDaysAgo(60), to: today() });
  const efficiency = useKpi<EfficiencyRow>('foundryCostPerMillionTokens');
  const anomalies = useKpi<AnomalyRow>('foundryAnomaly');

  const deployments = [...new Set((daily.data?.rows ?? []).map((r) => r.Deployment))].sort();
  const [selected, setSelected] = useState<string>('');
  const deployment = selected || deployments[0] || '';

  const series = (daily.data?.rows ?? [])
    .filter((r) => r.Deployment === deployment)
    .sort((a, b) => a.Date.localeCompare(b.Date));
  const dates = series.map((r) => day(r.Date));
  const totals = series.map((r) => Number(r.TokensIn) + Number(r.TokensOut));

  const anomalyByDate = new Map(
    (anomalies.data?.rows ?? [])
      .filter((r) => r.Deployment === deployment && Number(r.IsAnomaly) === 1)
      .map((r) => [day(r.Date), Number(r.Tokens)]),
  );
  const marks = dates.map((d) => anomalyByDate.get(d) ?? null);

  const tokenOption = useOption(
    () =>
      anomalyLine(
        tokens,
        dates,
        totals,
        marks,
        tokens.series['Foundry'] ?? '',
        (n) => compact(n),
        t.volume.series,
      ),
    [tokens, t, deployment, JSON.stringify(series), JSON.stringify(marks)],
  );

  const effRows = efficiency.data?.rows ?? [];
  const effOption = useOption(
    () =>
      rankedBars(
        tokens,
        effRows.map((r) => r.Deployment),
        effRows.map((r) => Number(r.EurPerMillionTokens ?? 0)),
        tokens.series['Foundry'] ?? '',
        (n) => eur(n, true),
      ),
    [tokens, JSON.stringify(effRows)],
  );

  const totalCost = effRows.reduce((s, r) => s + Number(r.CostEur30d), 0);
  const totalTokens = effRows.reduce((s, r) => s + Number(r.Tokens30d), 0);
  const anomalyCount = (anomalies.data?.rows ?? []).filter((r) => Number(r.IsAnomaly) === 1).length;

  return (
    <>
      <PageHead title={t.head.title}>{t.head.body}</PageHead>

      <div className="tiles">
        <StatTile label={t.tiles.cost} value={eur(totalCost)} foot={t.tiles.costFoot} />
        <StatTile label={t.tiles.tokens} value={compact(totalTokens)} foot={t.tiles.tokensFoot} />
        <StatTile
          label={t.tiles.anomalies}
          value={compact(anomalyCount)}
          foot={t.tiles.anomaliesFoot}
        />
      </div>

      <div className="filters">
        <label htmlFor="deployment">{t.deployment}</label>
        <select id="deployment" value={deployment} onChange={(e) => setSelected(e.target.value)}>
          {deployments.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </div>

      <div className="grid">
        <ChartCard
          wide
          title={t.volume.title(deployment || t.volume.none)}
          subtitle={t.volume.subtitle}
          chart={
            daily.isLoading ? (
              <Loading />
            ) : daily.isError ? (
              <ErrorState error={daily.error} />
            ) : dates.length === 0 ? (
              <Empty />
            ) : (
              <Chart option={tokenOption} height={280} ariaLabel={t.volume.aria(deployment)} />
            )
          }
          table={
            <DataTable
              rows={[...series].reverse()}
              columns={[
                { key: 'Date', label: t.cols.date, render: (r) => day(r.Date) },
                {
                  key: 'TokensIn',
                  label: t.cols.tokensIn,
                  numeric: true,
                  render: (r) => compact(r.TokensIn),
                },
                {
                  key: 'TokensOut',
                  label: t.cols.tokensOut,
                  numeric: true,
                  render: (r) => compact(r.TokensOut),
                },
                {
                  key: 'CostEur',
                  label: t.cols.cost,
                  numeric: true,
                  render: (r) => eur(r.CostEur, true),
                },
              ]}
            />
          }
        />

        <ChartCard
          wide
          title={t.efficiency.title}
          subtitle={t.efficiency.subtitle}
          chart={
            efficiency.isLoading ? (
              <Loading />
            ) : effRows.length === 0 ? (
              <Empty />
            ) : (
              <Chart
                option={effOption}
                height={Math.max(160, effRows.length * 30)}
                ariaLabel={t.efficiency.aria}
              />
            )
          }
          table={
            <DataTable
              rows={effRows}
              columns={[
                { key: 'Deployment', label: t.cols.deployment },
                {
                  key: 'Tokens30d',
                  label: t.cols.tokens,
                  numeric: true,
                  render: (r) => compact(r.Tokens30d),
                },
                {
                  key: 'CostEur30d',
                  label: t.cols.cost,
                  numeric: true,
                  render: (r) => eur(r.CostEur30d),
                },
                {
                  key: 'EurPerMillionTokens',
                  label: t.cols.perMillion,
                  numeric: true,
                  render: (r) => eur(r.EurPerMillionTokens, true),
                },
              ]}
            />
          }
        />
      </div>
    </>
  );
}
