import {
  COLLECTORS,
  FACT_CONSUMPTION,
  loadFxRates,
  planFetch,
  readCollectorState,
  recordFailure,
  recordSuccess,
  upsertAgents,
  writeFacts,
  type CollectorDescriptor,
  type TokenClient,
} from '@aigov/core';

import { costFacts, parseCostQuery, type CostQueryResponse } from './cost.js';
import {
  FOUNDRY_SURFACE_KEY,
  deploymentsFrom,
  parseTokenMetrics,
  tokenFacts,
  type MetricsResponse,
} from './metrics.js';

export interface CollectResult {
  readonly collector: string;
  readonly rowsWritten: number;
  readonly skipped: string | null;
}

const METRIC_NAMES = 'ProcessedPromptTokens,GeneratedTokens';
const MONITOR_API = '2024-02-01';
const COST_API = '2023-03-01';

async function withState(
  descriptor: CollectorDescriptor,
  run: (state: Awaited<ReturnType<typeof readCollectorState>>) => Promise<{
    rowsWritten: number;
    loadedThrough: Date | string | null;
    skipped?: string;
  }>,
): Promise<CollectResult> {
  const state = await readCollectorState(descriptor.name);
  try {
    const { rowsWritten, loadedThrough, skipped } = await run(state);
    await recordSuccess(descriptor, state, loadedThrough, rowsWritten);
    return { collector: descriptor.name, rowsWritten, skipped: skipped ?? null };
  } catch (error) {
    await recordFailure(descriptor, error);
    throw error;
  }
}

/**
 * Token metrics — the one genuinely incremental collector in the estate.
 *
 * Azure Monitor accepts an arbitrary `timespan` and does not restate, so the window is exactly
 * `(watermark, now]` with no overlap. "Ran at 10:00, run again now, fetch 10:00 to now" is
 * literally what happens here.
 */
export async function collectFoundryMetrics(
  azure: TokenClient,
  resourceIds: readonly string[],
  environment: string,
  now: Date,
): Promise<CollectResult> {
  const descriptor = COLLECTORS['foundry-metrics'];

  return withState(descriptor, async (state) => {
    const plan = planFetch(descriptor, state, now);
    if (plan.mode === 'skip') return { rowsWritten: 0, loadedThrough: null, skipped: plan.reason };
    if (plan.mode !== 'incremental') {
      throw new Error(`Unexpected fetch mode "${plan.mode}" for ${descriptor.name}`);
    }

    let rowsWritten = 0;

    for (const resourceId of resourceIds) {
      for (const window of plan.windows) {
        const timespan = `${window.from.toISOString()}/${window.to.toISOString()}`;
        const path =
          `${resourceId}/providers/Microsoft.Insights/metrics` +
          `?api-version=${MONITOR_API}&metricnames=${METRIC_NAMES}` +
          `&timespan=${encodeURIComponent(timespan)}&interval=P1D&aggregation=Total` +
          `&$filter=${encodeURIComponent("ModelDeploymentName eq '*'")}`;

        const response = await azure.request(path);
        if (!response.ok) {
          throw new Error(
            `Azure Monitor metrics failed (HTTP ${response.status}) for ${resourceId}.`,
          );
        }

        const readings = parseTokenMetrics((await response.json()) as MetricsResponse);
        if (readings.length === 0) continue;

        const agentKeys = await upsertAgents(
          FOUNDRY_SURFACE_KEY,
          deploymentsFrom(readings, environment),
        );
        rowsWritten += await writeFacts(FACT_CONSUMPTION, tokenFacts(readings, agentKeys, now));
      }
    }

    return { rowsWritten, loadedThrough: now };
  });
}

/**
 * Daily billed cost.
 *
 * Day-granular with a 7-day trailing overlap, because Azure revises recent days as billing
 * finalises. A collector that only moved forward would freeze last week's figure at its first,
 * incomplete value — and that figure is the one §5.1 reports as total AI spend.
 */
export async function collectFoundryCost(
  azure: TokenClient,
  subscriptionId: string,
  now: Date,
): Promise<CollectResult> {
  const descriptor = COLLECTORS['foundry-cost'];

  return withState(descriptor, async (state) => {
    const plan = planFetch(descriptor, state, now);
    if (plan.mode === 'skip') return { rowsWritten: 0, loadedThrough: null, skipped: plan.reason };
    if (plan.mode !== 'incremental') {
      throw new Error(`Unexpected fetch mode "${plan.mode}" for ${descriptor.name}`);
    }

    const fxRates = await loadFxRates();
    let rowsWritten = 0;

    for (const window of plan.windows) {
      const response = await azure.request(
        `/subscriptions/${subscriptionId}/providers/Microsoft.CostManagement/query?api-version=${COST_API}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            type: 'ActualCost',
            timeframe: 'Custom',
            timePeriod: { from: window.from.toISOString(), to: window.to.toISOString() },
            dataset: {
              granularity: 'Daily',
              aggregation: { totalCost: { name: 'Cost', function: 'Sum' } },
              grouping: [{ type: 'Dimension', name: 'ResourceId' }],
            },
          }),
        },
      );
      if (!response.ok) {
        throw new Error(`Cost Management query failed (HTTP ${response.status}).`);
      }

      const rows = parseCostQuery((await response.json()) as CostQueryResponse);
      if (rows.length === 0) continue;

      // Cost rows attach to deployments already discovered by the metrics collector. A resource
      // that has cost but no token metrics is not invented here — it would land at the wrong
      // grain and misattribute spend to a deployment that never ran.
      const agentKeys = await upsertAgents(
        FOUNDRY_SURFACE_KEY,
        rows.map((r) => ({
          agentId: r.deploymentId,
          name: r.deploymentId,
          source: 'Azure' as const,
        })),
      );
      rowsWritten += await writeFacts(FACT_CONSUMPTION, costFacts(rows, agentKeys, fxRates, now));
    }

    return { rowsWritten, loadedThrough: now };
  });
}
