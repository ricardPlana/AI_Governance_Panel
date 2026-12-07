import {
  COLLECTORS,
  FACT_CONSUMPTION,
  FACT_CREDIT_CAPACITY,
  FACT_GOVERNANCE,
  HttpStatusError,
  advanceWatermark,
  odataPages,
  planFetch,
  readCollectorState,
  recordFailure,
  recordSuccess,
  shouldIngestFile,
  upsertAgents,
  upsertEnvironment,
  writeFacts,
  type CollectorDescriptor,
  type EnvironmentAccess,
  type TokenClient,
} from '@aigov/core';

import { agentsFromCredits, creditFacts, fileHash, parseCreditsCsv } from './creditsCsv.js';
import {
  ENVIRONMENT_SELECT,
  POWER_PLATFORM_API_VERSION,
  capacityFact,
  envClassOf,
  parseCreditEntitlement,
  parseEnvironments,
  planEnvironments,
  type CreditEntitlementResponse,
  type EnvironmentPlan,
  type EnvironmentRecord,
  type StudioEnvironment,
} from './environments.js';
import {
  BOT_COMPONENT_SELECT,
  BOT_OWNER_ANNOTATION,
  BOT_SELECT,
  agentsFromInventory,
  governanceFacts,
  parseInventory,
  type BotComponentRecord,
  type BotRecord,
  type InventoryEnvironment,
} from './inventory.js';
import {
  STUDIO_SURFACE_KEY,
  TRANSCRIPT_SELECT,
  agentsFromSessions,
  newestCreatedOn,
  parseTranscripts,
  sessionFacts,
  type TranscriptRecord,
} from './transcripts.js';

export interface CollectResult {
  readonly collector: string;
  readonly rowsWritten: number;
  readonly skipped: string | null;
}

/**
 * A collector's state, kept per environment.
 *
 * Each Dataverse environment has its own `createdon` sequence, so one watermark shared between
 * them made every environment after the first start where the previous one had stopped — and skip
 * its own earlier sessions for good. Migration 0013 widened `CollectorState.Collector` for this.
 */
function perEnvironment(
  descriptor: CollectorDescriptor,
  environment: InventoryEnvironment,
): CollectorDescriptor {
  return { ...descriptor, name: `${descriptor.name}:${environment.environmentId}` };
}

/** What the inventory and transcript collectors need to know about where they are reading. */
export function inventoryEnvironment(environment: StudioEnvironment): InventoryEnvironment {
  return {
    environmentId: environment.environmentId,
    displayName: environment.displayName,
    envClass: envClassOf(environment.type),
  };
}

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
 * Session volume — genuinely incremental.
 *
 * Dataverse filters on `createdon`, so the query asks for exactly what has appeared since the
 * watermark. No overlap is needed: a transcript row is written once when the conversation ends
 * and is not revised afterwards.
 *
 * The watermark advances to the newest `createdon` actually seen rather than to the run time. If
 * Dataverse were still writing a row as the query ran, advancing to "now" would step over it
 * permanently; advancing to what was read cannot.
 */
export async function collectStudioTranscripts(
  dataverse: TokenClient,
  environment: InventoryEnvironment,
  now: Date,
): Promise<CollectResult> {
  const descriptor = perEnvironment(COLLECTORS['studio-transcripts'], environment);

  return withState(descriptor, async (state) => {
    const plan = planFetch(descriptor, state, now);
    if (plan.mode === 'skip') return { rowsWritten: 0, loadedThrough: null, skipped: plan.reason };
    if (plan.mode !== 'incremental') {
      throw new Error(`Unexpected fetch mode "${plan.mode}" for ${descriptor.name}`);
    }

    let rowsWritten = 0;
    let watermark: string | null = state?.watermarkValue ?? null;

    for (const window of plan.windows) {
      const filter = `createdon gt ${window.from.toISOString()} and createdon le ${window.to.toISOString()}`;
      const path =
        `/conversationtranscripts?$select=${TRANSCRIPT_SELECT.join(',')}` +
        `&$filter=${encodeURIComponent(filter)}&$orderby=createdon asc`;

      const records: TranscriptRecord[] = [];
      for await (const page of odataPages<TranscriptRecord>(dataverse, path)) {
        records.push(...page);
      }
      if (records.length === 0) continue;

      const sessions = parseTranscripts(records);
      const agentKeys = await upsertAgents(
        STUDIO_SURFACE_KEY,
        agentsFromSessions(sessions, environment),
      );
      rowsWritten += await writeFacts(FACT_CONSUMPTION, sessionFacts(sessions, agentKeys, now));

      const newest = newestCreatedOn(records);
      if (newest) watermark = advanceWatermark(watermark, newest);
    }

    return { rowsWritten, loadedThrough: watermark };
  });
}

/**
 * Agent inventory and governance snapshot — a full read every run.
 *
 * The bot tables hold current state with no history, so there is nothing to be incremental about.
 * Each run stamps the inventory with the run date, which is what turns "this agent has no owner"
 * into "this agent has had no owner for six weeks".
 */
export async function collectStudioInventory(
  dataverse: TokenClient,
  environment: InventoryEnvironment,
  now: Date,
): Promise<CollectResult> {
  const descriptor = perEnvironment(COLLECTORS['studio-inventory'], environment);

  return withState(descriptor, async () => {
    const bots: BotRecord[] = [];
    for await (const page of odataPages<BotRecord>(
      dataverse,
      `/bots?$select=${BOT_SELECT.join(',')}`,
      // Without this Dataverse returns only the owner's id: every agent read as owned, and the
      // panel could never say by whom.
      { headers: { prefer: BOT_OWNER_ANNOTATION } },
    )) {
      bots.push(...page);
    }

    const components: BotComponentRecord[] = [];
    for await (const page of odataPages<BotComponentRecord>(
      dataverse,
      `/botcomponents?$select=${BOT_COMPONENT_SELECT.join(',')}`,
    )) {
      components.push(...page);
    }

    const entries = parseInventory(bots, components);
    if (entries.length === 0) return { rowsWritten: 0, loadedThrough: now };

    const agentKeys = await upsertAgents(
      STUDIO_SURFACE_KEY,
      agentsFromInventory(entries, environment),
    );
    const rowsWritten = await writeFacts(
      FACT_GOVERNANCE,
      governanceFacts(entries, agentKeys, now, now, environment.envClass),
    );

    return { rowsWritten, loadedThrough: now };
  });
}

/**
 * Credit consumption from a manually downloaded PPAC export.
 *
 * Identified by content hash rather than filename, so re-downloading the same period under a
 * different name is a no-op. The monthly cadence means a missed month is a real gap — PLAN.md §13
 * promotes automation of this download if the SOP slips more than once.
 */
export async function ingestStudioCreditsCsv(text: string, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['studio-credits-csv'];

  return withState(descriptor, async (state) => {
    const hash = fileHash(text);
    if (!shouldIngestFile(state, hash)) {
      return { rowsWritten: 0, loadedThrough: null, skipped: 'file already ingested' };
    }

    const rows = parseCreditsCsv(text);
    const agentKeys = await upsertAgents(STUDIO_SURFACE_KEY, agentsFromCredits(rows));
    const rowsWritten = await writeFacts(FACT_CONSUMPTION, creditFacts(rows, agentKeys, now));

    return { rowsWritten, loadedThrough: hash };
  });
}

/**
 * Every Power Platform environment, and what to do with each.
 *
 * Environments that will not be read — no Dataverse, or outside the optional URL override — are
 * recorded here, so the panel lists them with the reason instead of omitting them. The ones to
 * collect are recorded by `recordEnvironmentAccess` once their access is known.
 */
export async function collectStudioEnvironments(
  powerPlatform: TokenClient,
  only: readonly string[] | null,
): Promise<{ result: CollectResult; plans: EnvironmentPlan[] }> {
  const descriptor = COLLECTORS['studio-environments'];
  let plans: EnvironmentPlan[] = [];

  const result = await withState(descriptor, async () => {
    const records: EnvironmentRecord[] = [];
    for await (const page of odataPages<EnvironmentRecord>(
      powerPlatform,
      `/environmentmanagement/environments?api-version=${POWER_PLATFORM_API_VERSION}` +
        `&$select=${ENVIRONMENT_SELECT.join(',')}`,
    )) {
      records.push(...page);
    }

    plans = planEnvironments(parseEnvironments(records), only);
    for (const plan of plans) {
      if (plan.action !== 'collect') await recordEnvironmentAccess(plan.environment, plan.action);
    }
    return { rowsWritten: plans.length, loadedThrough: new Date() };
  });

  return { result, plans };
}

export async function recordEnvironmentAccess(
  environment: StudioEnvironment,
  access: EnvironmentAccess,
): Promise<void> {
  await upsertEnvironment({ ...environment, access });
}

/**
 * Can the collector read Studio data in this environment at all?
 *
 * One cheap request before the real ones, because a refusal here is an expected, standing state
 * — the identity has no application user in that environment — and not a collector failure.
 * Treating it as a failure would turn every nightly run red over environments nobody intends to
 * grant; treating it as success would let the environment read as having no agents.
 */
export async function dataverseAccess(
  dataverse: TokenClient,
): Promise<{ access: 'readable' | 'forbidden' | 'failed'; status: number }> {
  const response = await dataverse.request('/bots?$select=botid&$top=1');
  // The body is irrelevant either way; drain it so the connection is released.
  await response.arrayBuffer().catch(() => undefined);
  if (response.ok) return { access: 'readable', status: response.status };
  if (response.status === 401 || response.status === 403) {
    return { access: 'forbidden', status: response.status };
  }
  return { access: 'failed', status: response.status };
}

/**
 * The tenant's Copilot Credit capacity: entitlement, month-to-date consumption, allocation.
 *
 * Tenant-wide only. The same API's per-agent route answers 403 (PLAN.md §2.3), so agent-level
 * credits still arrive through the PPAC export.
 */
export async function collectStudioCapacity(
  powerPlatform: TokenClient,
  now: Date,
): Promise<CollectResult> {
  const descriptor = COLLECTORS['studio-capacity'];

  return withState(descriptor, async () => {
    const response = await powerPlatform.request(
      `/licensing/entitlements/MCSMessages?api-version=${POWER_PLATFORM_API_VERSION}`,
    );
    if (!response.ok) {
      throw new HttpStatusError(
        `Credit entitlement request failed (HTTP ${response.status})`,
        response.status,
      );
    }
    const capacity = parseCreditEntitlement((await response.json()) as CreditEntitlementResponse);
    const rowsWritten = await writeFacts(FACT_CREDIT_CAPACITY, [capacityFact(capacity, now, now)]);
    return { rowsWritten, loadedThrough: now };
  });
}
