import {
  closePool,
  conflictingOrigin,
  connectAzure,
  connectDataverse,
  connectGitHub,
  connectGraph,
  connectPowerPlatform,
  createLogger,
  dataverseEnvironmentUrls,
  errorMessage,
  getSecret,
  isAccessRefused,
  recordDatasetOrigin,
  tryAppLock,
  tryGetSecret,
  type AppLock,
} from '@aigov/core';

import * as foundry from './foundry/index.js';
import * as github from './github/index.js';
import * as m365 from './m365/index.js';
import * as studio from './studio/index.js';

/**
 * One collection run across surfaces — the single code path behind `npm run collect` on a laptop
 * and the nightly timer in Azure (`apps/collector-host`).
 *
 * Four behaviours worth knowing:
 *
 *   * **One run at a time.** A run takes `RUN_LOCK` before writing anything. If another run holds
 *     it, this one stops at once and reports itself skipped, not failed.
 *   * **One surface failing does not stop the others.** A GitHub outage must not cost the night's
 *     Foundry costs. Each collector records its own failure and the run continues; the caller
 *     decides what a failure means (the CLI exits non-zero, the timer throws so the host logs a
 *     failed execution).
 *   * **Failures leave watermarks intact**, so the next run resumes the same window rather than
 *     skipping it. That is `recordFailure`'s doing, not this module's.
 *   * **`checkOnly` reaches a real resource without collecting.** Discovering a mis-scoped token
 *     costs a few API calls; discovering it halfway through a run leaves a partial night to reason
 *     about. It probes the actual endpoints the collectors use, not just `/user` — a token can
 *     authenticate perfectly and still be refused every resource that matters.
 */

export type SurfaceName = 'github' | 'm365' | 'foundry' | 'studio';
export const ALL_SURFACES: readonly SurfaceName[] = ['github', 'm365', 'foundry', 'studio'];

export interface Outcome {
  readonly surface: SurfaceName;
  readonly collector: string;
  readonly rowsWritten: number;
  readonly skipped: string | null;
  readonly error?: string;
  /**
   * The collector was refused access it is known not to have yet. The run is not failed over it,
   * but the collector's own state still records the failure, so the Health page keeps showing it.
   */
  readonly warning?: string;
}

/**
 * The lock that keeps two collection runs off the database at once.
 *
 * Two overlapping runs, for example a manual trigger while the nightly is still going, MERGE into
 * the same rows. On a 5 DTU database they block each other until both time out, and they also race
 * on the same Purview search. The second run therefore steps aside: the first is already doing the
 * work.
 */
export const RUN_LOCK = 'aigov-collection';

export interface RunOptions {
  readonly surfaces?: readonly SurfaceName[];
  /** Probe credentials and endpoints; write nothing. */
  readonly checkOnly?: boolean;
  /** Collect into a database that holds seed data. Mixing is refused without it. */
  readonly force?: boolean;
}

export interface RunResult {
  readonly startedAt: Date;
  readonly outcomes: readonly Outcome[];
  /** Surfaces whose credentials connected. */
  readonly connected: number;
  readonly failed: readonly Outcome[];
  /** Collectors refused access the deployment is known not to have granted yet. */
  readonly warnings: readonly Outcome[];
  readonly rows: number;
  /** Why the run did nothing at all, e.g. another run held the lock. Not a failure. */
  readonly skipped: string | null;
  /**
   * Why the run counts as unsuccessful, or null when it succeeded. Both callers act on this alone,
   * so a laptop run and the nightly timer cannot disagree about what failure is.
   */
  readonly problem: string | null;
}

/**
 * A day old enough to be published. The GitHub reports lag 2-3 full UTC days, so probing today
 * would answer 404 on a perfectly healthy credential.
 */
function probeDay(): string {
  return new Date(Date.now() - 4 * 86_400_000).toISOString().slice(0, 10);
}

export async function runCollection(options: RunOptions = {}): Promise<RunResult> {
  const surfaces = options.surfaces ?? ALL_SURFACES;
  const checkOnly = options.checkOnly ?? false;
  const startedAt = new Date();
  const log = createLogger({ run: startedAt.toISOString() });
  const outcomes: Outcome[] = [];
  let connected = 0;

  /** Run one collector, recording the outcome rather than aborting the whole run. */
  async function step(
    surface: SurfaceName,
    name: string,
    fn: () => Promise<{ collector: string; rowsWritten: number; skipped: string | null }>,
    options: { refusalIsWarning?: boolean } = {},
  ): Promise<void> {
    const collectorLog = log.child({ surface, collector: name });
    try {
      const result = await fn();
      outcomes.push({ surface, ...result });
      if (result.skipped) {
        collectorLog.info('skipped', { reason: result.skipped });
      } else {
        collectorLog.info('collected', { rows: result.rowsWritten });
      }
    } catch (error) {
      const message = errorMessage(error);
      if (options.refusalIsWarning && isAccessRefused(error)) {
        outcomes.push({
          surface,
          collector: name,
          rowsWritten: 0,
          skipped: null,
          warning: message,
        });
        collectorLog.warn('refused', { error: message });
        return;
      }
      outcomes.push({ surface, collector: name, rowsWritten: 0, skipped: null, error: message });
      collectorLog.error('failed', { error: message });
    }
  }

  /** Connect a surface, returning null when it is not configured rather than failing the run. */
  async function ifConfigured<T>(
    surface: SurfaceName,
    requiredSecret: Parameters<typeof tryGetSecret>[0],
    connect: () => Promise<T>,
  ): Promise<T | null> {
    if ((await tryGetSecret(requiredSecret)) === null) {
      log.warn('surface not configured, skipping', { surface, missing: requiredSecret });
      return null;
    }
    try {
      return await connect();
    } catch (error) {
      const message = errorMessage(error);
      outcomes.push({
        surface,
        collector: `${surface}-connect`,
        rowsWritten: 0,
        skipped: null,
        error: message,
      });
      log.error('could not connect', { surface, error: message });
      return null;
    }
  }

  /**
   * Prove a credential can actually read the resource a collector needs.
   *
   * Authenticating is not access. A GitHub PAT with the right scopes still returns 403 until it is
   * SAML-authorized for the organization, and Graph returns 403 until the application permission is
   * admin-consented. Both look identical to `/user` succeeding, so a check that stops there reports
   * "connected" for a credential that cannot read a single row.
   *
   * A failed probe is recorded as an outcome, which is what makes the run count as failed.
   */
  async function probe(
    surface: SurfaceName,
    name: string,
    request: () => Promise<Response>,
  ): Promise<void> {
    try {
      const response = await request();
      if (response.ok) {
        log.info('reachable', { surface, endpoint: name, status: response.status });
        return;
      }

      // Carry GitHub's and Graph's own wording through: they name the missing grant precisely,
      // and paraphrasing turns a fixable instruction into a bare status code.
      const body = (await response.text()).replace(/\s+/g, ' ').slice(0, 200);
      const hint =
        /SAML enforcement|single sign-on|SSO/i.test(body) && response.status === 403
          ? 'Authorize this PAT for the organization: token settings -> Configure SSO -> Authorize.'
          : response.status === 403
            ? 'Authenticated but refused. The credential is missing a grant, not a scope.'
            : response.status === 404
              ? 'Not found. GitHub answers 404 rather than 403 for Copilot endpoints it will not serve, so this is usually a policy or availability answer rather than a missing resource. Check that the caller is an organization owner, that the org-level Copilot metrics policy is enabled (the enterprise-level one does not imply it), and that this endpoint exists on this host at all -- data-residency hosts do not carry every API.'
              : '';

      outcomes.push({
        surface,
        collector: `${surface}-probe-${name}`,
        rowsWritten: 0,
        skipped: null,
        error: `${response.status} ${response.statusText}: ${body}${hint ? ` -- ${hint}` : ''}`,
      });
      log.error('not reachable', { surface, endpoint: name, status: response.status, hint });
    } catch (error) {
      const message = errorMessage(error);
      outcomes.push({
        surface,
        collector: `${surface}-probe-${name}`,
        rowsWritten: 0,
        skipped: null,
        error: message,
      });
      log.error('not reachable', { surface, endpoint: name, error: message });
    }
  }

  async function runGitHub(): Promise<void> {
    const client = await ifConfigured('github', 'githubMetricsPat', () => connectGitHub());
    if (!client) return;
    connected += 1;
    log.info('connected', {
      surface: 'github',
      orgs: client.orgs.join(','),
      apiBase: client.apiBase,
    });
    if (checkOnly) {
      // Per org, and with both tokens: the estate is collected one organization at a time, and
      // the two PATs carry different grants, so one org or one token being authorized proves
      // nothing about the rest.
      for (const org of client.orgs) {
        await probe('github', `seats:${org}`, () =>
          client.billing(`/orgs/${org}/copilot/billing/seats?per_page=1`),
        );
        await probe('github', `members:${org}`, () =>
          client.metrics(`/orgs/${org}/members?per_page=1`),
        );
        await probe('github', `users-day:${org}`, () =>
          client.metrics(`/orgs/${org}/copilot/metrics/reports/users-1-day?day=${probeDay()}`),
        );
        await probe('github', `org-day:${org}`, () =>
          client.metrics(
            `/orgs/${org}/copilot/metrics/reports/organization-1-day?day=${probeDay()}`,
          ),
        );
      }
      return;
    }

    await step('github', 'github-seats', () => github.collectSeats(client, new Date()));
    await step('github', 'github-members', () => github.collectMembers(client, new Date()));
    await step('github', 'github-org-day', () => github.collectOrgDay(client, new Date()));
    await step('github', 'github-users-day', () => github.collectUsersDay(client, new Date()));
    await step('github', 'github-billing', () => github.collectBilling(client, new Date()));
  }

  async function runM365(): Promise<void> {
    const client = await ifConfigured('m365', 'graphClientId', () => connectGraph());
    if (!client) return;
    connected += 1;
    log.info('connected', { surface: 'm365' });
    if (checkOnly) {
      await probe('m365', 'usage', () =>
        // D7 rather than the collector's D28: the smallest supported window is the cheapest
        // probe. Graph accepts only D7, D28, D30, D90, D180 and ALL — D1 is rejected.
        client.request(
          "/copilot/reports/getMicrosoft365CopilotUsageUserDetail(period='D7',version='v2')?$top=1",
        ),
      );
      return;
    }

    await step('m365', 'm365-usage', () => m365.collectM365Usage(client, new Date()));
    await step('m365', 'm365-trend', () => m365.collectM365Trend(client, new Date()));
    await step('m365', 'm365-tenant-products', () =>
      m365.collectM365TenantProducts(client, new Date()),
    );
    await step('m365', 'm365-teams-activity', () =>
      m365.collectM365TeamsActivity(client, new Date()),
    );
    await step('m365', 'm365-app-detail', () => m365.collectM365AppDetail(client, new Date()));
    // Asynchronous: harvests the search a previous run started, then starts the next one.
    await step('m365', 'm365-copilot-audit', () => m365.collectCopilotAudit(client, new Date()));
    // Beta API. `AIGOV_COPILOT_COST_API=off` stops it without a deploy if Microsoft breaks it.
    if ((await tryGetSecret('copilotCostApi'))?.toLowerCase() === 'off') {
      log.info('skipped', {
        surface: 'm365',
        collector: 'm365-copilot-credits',
        reason: 'turned off',
      });
    } else {
      await step('m365', 'm365-copilot-credits', () =>
        m365.collectCopilotCredits(client, new Date()),
      );
      // The same API, one level down: each person's day broken into sessions.
      await step('m365', 'm365-copilot-sessions', () =>
        m365.collectCopilotSessions(client, new Date()),
      );
    }
    // Which Cowork project and conversation the sessions belong to. `AIGOV_COWORK_PROJECTS=off`
    // stops it without a deploy.
    if ((await tryGetSecret('coworkProjects'))?.toLowerCase() === 'off') {
      log.info('skipped', {
        surface: 'm365',
        collector: 'm365-cowork-projects',
        reason: 'turned off',
      });
    } else {
      await step('m365', 'm365-cowork-projects', () =>
        m365.collectCoworkProjects(client, new Date()),
      );
    }
  }

  async function runFoundry(): Promise<void> {
    const client = await ifConfigured('foundry', 'azureSubscriptionId', () => connectAzure());
    if (!client) return;

    const subscriptionId = await getSecret('azureSubscriptionId');
    const resourceIds = ((await tryGetSecret('azureFoundryResourceIds')) ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    connected += 1;
    log.info('connected', { surface: 'foundry', resources: resourceIds.length });
    if (checkOnly) return;

    if (resourceIds.length === 0) {
      // Cost still works without them — it queries the subscription — but token metrics are
      // per-resource, and silently collecting only half the surface would look like low usage.
      log.warn('no AIGOV_AZURE_FOUNDRY_RESOURCE_IDS set; skipping token metrics', {
        surface: 'foundry',
      });
    } else {
      await step('foundry', 'foundry-metrics', () =>
        foundry.collectFoundryMetrics(client, resourceIds, 'prod', new Date()),
      );
    }

    await step('foundry', 'foundry-cost', () =>
      foundry.collectFoundryCost(client, subscriptionId, new Date()),
    );
  }

  /**
   * Copilot Studio: discover every environment, then read each one the identity can see.
   *
   * Environments come from the Power Platform API rather than from a hand-kept list. An
   * environment whose Dataverse refuses the identity is recorded as `forbidden` and logged, but
   * does not fail the run: it is a standing access decision, not an outage, and a run that is red
   * every night over environments nobody intends to grant is a run nobody reads.
   */
  async function runStudio(): Promise<void> {
    const client = await ifConfigured('studio', 'tenantId', () => connectPowerPlatform());
    if (!client) return;
    connected += 1;
    const only = await dataverseEnvironmentUrls();
    log.info('connected', { surface: 'studio', override: only === null ? 0 : only.length });

    if (checkOnly) {
      await probe('studio', 'environments', () =>
        client.request('/environmentmanagement/environments?api-version=2024-10-01&$select=id'),
      );
      await probe('studio', 'credit-capacity', () =>
        client.request('/licensing/entitlements/MCSMessages?api-version=2024-10-01'),
      );
      return;
    }

    // A refusal from the Power Platform API itself is the same kind of standing access decision:
    // the identity is not registered as a Power Platform management application (docs/setup.md,
    // "Copilot Studio"). Until it is, every night would otherwise be red over that alone.
    await step(
      'studio',
      'studio-capacity',
      () => studio.collectStudioCapacity(client, new Date()),
      { refusalIsWarning: true },
    );

    let plans: studio.EnvironmentPlan[] = [];
    await step(
      'studio',
      'studio-environments',
      async () => {
        const discovered = await studio.collectStudioEnvironments(client, only);
        plans = discovered.plans;
        return discovered.result;
      },
      { refusalIsWarning: true },
    );

    const tally: Record<string, number> = {};
    for (const plan of plans) {
      if (plan.action !== 'collect') {
        tally[plan.action] = (tally[plan.action] ?? 0) + 1;
        continue;
      }

      const environment = studio.inventoryEnvironment(plan.environment);
      const dataverse = await connectDataverse(plan.url);
      let access: 'readable' | 'forbidden' | 'failed';
      try {
        const probed = await studio.dataverseAccess(dataverse);
        access = probed.access;
        if (access === 'failed') {
          outcomes.push({
            surface: 'studio',
            collector: `studio-access:${environment.environmentId}`,
            rowsWritten: 0,
            skipped: null,
            error: `Dataverse answered HTTP ${probed.status}`,
          });
        }
      } catch (error) {
        access = 'failed';
        outcomes.push({
          surface: 'studio',
          collector: `studio-access:${environment.environmentId}`,
          rowsWritten: 0,
          skipped: null,
          error: errorMessage(error),
        });
      }

      if (access === 'readable') {
        const failuresBefore = outcomes.filter((o) => o.error).length;
        await step('studio', `studio-transcripts:${environment.environmentId}`, () =>
          studio.collectStudioTranscripts(dataverse, environment, new Date()),
        );
        await step('studio', `studio-inventory:${environment.environmentId}`, () =>
          studio.collectStudioInventory(dataverse, environment, new Date()),
        );
        if (outcomes.filter((o) => o.error).length > failuresBefore) access = 'failed';
      }

      await studio.recordEnvironmentAccess(plan.environment, access);
      tally[access] = (tally[access] ?? 0) + 1;
    }

    log.info('environments', { surface: 'studio', ...tally });
    if ((tally['forbidden'] ?? 0) > 0) {
      log.warn('some environments refused the identity; their agents and sessions are unknown', {
        surface: 'studio',
        forbidden: tally['forbidden'],
      });
    }
  }

  const RUNNERS: Readonly<Record<SurfaceName, () => Promise<void>>> = {
    github: runGitHub,
    m365: runM365,
    foundry: runFoundry,
    studio: runStudio,
  };

  const summarise = (refused?: string, skipped: string | null = null): RunResult => {
    const failed = outcomes.filter((o) => o.error);
    const warnings = outcomes.filter((o) => o.warning);
    if (skipped) {
      return { startedAt, outcomes, connected, failed, warnings, rows: 0, skipped, problem: null };
    }
    // "Nothing configured" and "everything failed" are opposite problems and must not share a
    // message. Both count as failure, because a green run that collected nothing is the worst
    // outcome: it looks like success and leaves the panel silently empty.
    const problem =
      refused ??
      (connected === 0 && outcomes.length === 0
        ? 'No surface is configured. Populate .env or the app settings — see docs/setup.md.'
        : connected === 0
          ? 'Every configured surface failed to connect.'
          : !checkOnly && outcomes.length === 0
            ? 'Connected, but no collector ran.'
            : failed.length > 0
              ? `${failed.length} collector(s) failed.`
              : null);
    return {
      startedAt,
      outcomes,
      connected,
      failed,
      warnings,
      rows: outcomes.reduce((total, o) => total + o.rowsWritten, 0),
      skipped: null,
      problem,
    };
  };

  let lock: AppLock | null = null;
  try {
    if (!checkOnly) {
      lock = await tryAppLock(RUN_LOCK);
      if (!lock) {
        const reason = 'another collection run is in progress';
        log.warn('collection skipped', { reason });
        return summarise(undefined, reason);
      }
    }

    // Refuse to write real data into a seeded database. Once mixed, a synthetic row cannot be told
    // apart from a collected one — so this has to be caught before the first write, not after.
    if (!checkOnly) {
      const conflict = await conflictingOrigin('live');
      if (conflict && !options.force) {
        log.error('refusing to collect', { reason: conflict.message, remedy: conflict.remedy });
        return summarise(`${conflict.message} ${conflict.remedy}`);
      }
      if (conflict) log.warn('collecting into a seeded database because force was set');
      await recordDatasetOrigin('live');
    }

    log.info(checkOnly ? 'credential check starting' : 'collection starting', {
      surfaces: surfaces.join(','),
    });

    for (const surface of surfaces) {
      await RUNNERS[surface]();
    }

    const result = summarise();
    log.info(checkOnly ? 'credential check finished' : 'collection finished', {
      collectors: result.outcomes.length,
      failed: result.failed.length,
      refused: result.warnings.length,
      rows: result.rows,
      seconds: Math.round((Date.now() - startedAt.getTime()) / 1000),
    });
    for (const failure of result.failed) {
      log.error('collector failed', { collector: failure.collector, error: failure.error });
    }
    for (const refused of result.warnings) {
      log.warn('collector refused', { collector: refused.collector, error: refused.warning });
    }
    if (result.problem && result.failed.length === 0) log.warn(result.problem);
    return result;
  } finally {
    try {
      await lock?.release();
    } finally {
      await closePool();
    }
  }
}
