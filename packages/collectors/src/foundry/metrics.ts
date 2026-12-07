import { rowKey, type AgentInput, type FactValue } from '@aigov/core';

export const FOUNDRY_SURFACE_KEY = 4;
const COLLECTOR = 'foundry-metrics';

/**
 * Azure Monitor token metrics for Azure AI Foundry / Azure OpenAI.
 *
 * This is the only surface in the estate that meters genuine tokens, and the only one that
 * supports a literal "everything since 10:00" query — Azure Monitor accepts an arbitrary
 * `timespan`, and metrics are not restated afterwards.
 *
 * It is also the only surface that **cannot attribute usage to a person**. Foundry meters
 * deployments, and the credential calling a deployment is normally an application rather than a
 * human. Rows therefore land at `Grain='agent'` against the deployment, never at `principal`.
 */

/** Azure Monitor metric name -> the unit we store it as. Unknown metrics are ignored. */
const METRIC_UNITS: Readonly<Record<string, string>> = {
  processedprompttokens: 'token_in',
  generatedtokens: 'token_out',
  processedinferencetokens: 'token_in',
};

export interface MetricDatum {
  readonly timeStamp: string;
  readonly total?: number;
  readonly average?: number;
}

export interface MetricTimeseries {
  readonly metadatavalues?: readonly { name?: { value?: string }; value?: string }[];
  readonly data?: readonly MetricDatum[];
}

export interface MetricValue {
  readonly name?: { value?: string };
  readonly unit?: string;
  readonly timeseries?: readonly MetricTimeseries[];
}

export interface MetricsResponse {
  readonly value?: readonly MetricValue[];
}

export interface TokenReading {
  readonly deploymentId: string;
  readonly dateKey: number;
  readonly unit: string;
  readonly quantity: number;
}

/** `2026-08-13T00:00:00Z` -> `20260813`, in UTC. */
export function timestampToDateKey(iso: string): number {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`Unparseable metric timestamp: ${iso}`);
  return d.getUTCFullYear() * 10_000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

/** Pull the deployment name out of a timeseries' dimension metadata. */
export function deploymentOf(series: MetricTimeseries): string | null {
  for (const meta of series.metadatavalues ?? []) {
    const name = meta.name?.value?.toLowerCase();
    if (name === 'modeldeploymentname' || name === 'deployment') {
      return meta.value ?? null;
    }
  }
  return null;
}

/**
 * Flatten a metrics response into per-deployment, per-day token readings.
 *
 * Datapoints with no `total` are skipped rather than read as zero: Azure Monitor returns an entry
 * for every interval in the timespan whether or not anything happened, so treating an absent
 * total as zero would manufacture a dense series of zeroes and make the §5.6 anomaly detector
 * (day > μ+3σ) fire on the first real day of traffic.
 */
export function parseTokenMetrics(response: MetricsResponse): TokenReading[] {
  const readings: TokenReading[] = [];

  for (const metric of response.value ?? []) {
    const unit = METRIC_UNITS[(metric.name?.value ?? '').toLowerCase()];
    if (!unit) continue;

    for (const series of metric.timeseries ?? []) {
      const deploymentId = deploymentOf(series);
      if (!deploymentId) continue;

      for (const point of series.data ?? []) {
        if (point.total === undefined || point.total === null) continue;
        readings.push({
          deploymentId,
          dateKey: timestampToDateKey(point.timeStamp),
          unit,
          quantity: point.total,
        });
      }
    }
  }

  return readings;
}

/** Deployments referenced by a set of readings, for the DimAgent upsert. */
export function deploymentsFrom(
  readings: readonly TokenReading[],
  environment: string,
): AgentInput[] {
  const seen = new Set(readings.map((r) => r.deploymentId));
  return [...seen].map((agentId) => ({
    agentId,
    name: agentId,
    environment,
    source: 'Azure' as const,
  }));
}

/**
 * Build agent-grain `panel.FactConsumption` rows for token volume.
 *
 * Cost is left null. Tokens are converted to money by Cost Management's billed figures, not by
 * multiplying a list price — the two disagree once reservations, commitments and regional pricing
 * are involved, and the billed number is the one Finance recognises.
 */
export function tokenFacts(
  readings: readonly TokenReading[],
  agentKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const reading of readings) {
    const agentKey = agentKeys.get(reading.deploymentId);
    if (agentKey === undefined) continue;

    facts.push({
      RowKey: rowKey(
        'FactConsumption',
        'Foundry',
        reading.dateKey,
        'agent',
        reading.deploymentId,
        reading.unit,
      ),
      DateKey: reading.dateKey,
      SurfaceKey: FOUNDRY_SURFACE_KEY,
      PrincipalKey: null,
      AgentKey: agentKey,
      Grain: 'agent',
      Unit: reading.unit,
      Quantity: reading.quantity,
      Cost: null,
      Currency: null,
      CostEur: null,
      CostSource: 'computed',
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }

  return facts;
}
