/**
 * Populate the local database with plausible data, without touching a tenant.
 *
 *   npm run seed                      # 90 days, 25 users
 *   npm run seed -- --days 30 --users 8
 *   npm run seed -- --reset           # wipe seeded rows first
 *
 * Two phases, deliberately:
 *
 *   1. **Fixture pass.** Runs the real collectors against fixture-backed clients, so
 *      `panel.CollectorState` is populated the way a genuine run would leave it — which is what
 *      the §5.7 coverage and §5.8 ops measures read.
 *   2. **Amplification pass.** Replays the same payload shapes across a date range with
 *      deterministic jitter, through the same parsers and fact builders. This exists so KPI views
 *      and charts have distributions and trends to work against; correctness of a view can be
 *      checked on three rows, but "does this chart read sensibly" cannot.
 *
 * Everything written here is synthetic. It is structurally identical to real data — same parsers,
 * same fact builders, same constraints — but no number in it means anything.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  FACT_ADOPTION,
  conflictingOrigin,
  recordDatasetOrigin,
  FACT_CONSUMPTION,
  FACT_GOVERNANCE,
  FACT_LICENSE,
  FACT_USAGE_DETAIL,
  closePool,
  ensureDatabase,
  loadFxRates,
  migrate,
  query,
  upsertAgents,
  upsertPrincipals,
  writeFacts,
  type GitHubContext,
  type TokenClient,
} from '@aigov/core';
import { foundry, github, m365, studio } from '@aigov/collectors';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '..', 'tests', 'fixtures');
const read = (surface: string, name: string): string =>
  readFileSync(join(FIXTURES, surface, name), 'utf8');

const GITHUB = 1;
const M365 = 2;
const STUDIO = 3;
const FOUNDRY = 4;

// ---------------------------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------------------------

function intArg(flag: string, fallback: number): number {
  const at = process.argv.indexOf(flag);
  if (at === -1) return fallback;
  const value = Number(process.argv[at + 1]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

const DAYS = intArg('--days', 90);
const USERS = intArg('--users', 25);
const RESET = process.argv.includes('--reset');
const FORCE = process.argv.includes('--force');
const NOW = new Date();
const SEED_ORG = 'seed-org';

/**
 * Deterministic pseudo-random integer.
 *
 * Seeded from the inputs rather than `Math.random`, so re-seeding produces byte-identical data —
 * which means a KPI view's output can be asserted in a test, and two developers comparing a chart
 * are looking at the same numbers.
 */
function jitter(seed: string, min: number, max: number): number {
  const value = createHash('sha256').update(seed).digest().readUInt32BE(0) / 0xffffffff;
  return Math.round(min + value * (max - min));
}

/** A weekday-aware activity multiplier, so charts show the weekly rhythm real usage has. */
function weekdayFactor(date: Date): number {
  const day = date.getUTCDay();
  return day === 0 || day === 6 ? 0.15 : 1;
}

function utcDay(offset: number): Date {
  const d = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate()));
  return new Date(d.getTime() - offset * 86_400_000);
}

function dateKeyOf(d: Date): number {
  return d.getUTCFullYear() * 10_000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

function isoDay(d: Date): string {
  return d.toISOString().split('T')[0] ?? '';
}

// ---------------------------------------------------------------------------------------------
// Fixture-backed clients — the same shapes the integration tests use
// ---------------------------------------------------------------------------------------------

const SEED_REPORT_HOST = 'https://copilot-reports.seed';

function fixtureGitHub(): GitHubContext {
  const respond = (path: string): Response => {
    if (path.includes('/copilot/billing/seats')) {
      return new Response(read('github', 'seats.json'), { status: 200 });
    }
    // The report endpoints answer with pre-signed download links rather than the data; the
    // downloads themselves are stubbed on globalThis.fetch below, matching production, which uses
    // bare fetch there so the PAT is never sent to the storage host.
    if (path.includes('/reports/users-1-day')) {
      return Response.json({ download_links: [`${SEED_REPORT_HOST}/users-1-day`] });
    }
    if (path.includes('/reports/organization-1-day')) {
      return Response.json({ download_links: [`${SEED_REPORT_HOST}/organization-1-day`] });
    }
    return new Response('not found', { status: 404 });
  };
  return {
    orgs: ['seed-org'],
    apiBase: 'https://api.github.seed',
    metrics: async (p) => respond(p),
    billing: async (p) => respond(p),
  };
}

function fixtureGraph(): TokenClient {
  return {
    baseUrl: 'https://graph.seed',
    request: async () => new Response(read('m365', 'usage-detail.csv'), { status: 200 }),
  };
}

function fixtureAzure(): TokenClient {
  return {
    baseUrl: 'https://management.seed',
    request: async (path) =>
      new Response(
        read(
          'foundry',
          path.includes('CostManagement') ? 'cost-query.json' : 'monitor-metrics.json',
        ),
        { status: 200 },
      ),
  };
}

/**
 * The seeded Studio environment — the first entry of tests/fixtures/studio/environments.json, so
 * the environment discovery below and the amplified agents agree on where the agents live.
 */
const SEED_ENV = {
  environmentId: 'feedface-e0v1-4000-8000-000000000001',
  displayName: 'redacted-env-prod',
  envClass: 'production',
} as const;

function fixturePowerPlatform(): TokenClient {
  return {
    baseUrl: 'https://powerplatform.seed',
    request: async (path) => {
      if (path.startsWith('/environmentmanagement/environments')) {
        return new Response(read('studio', 'environments.json'), { status: 200 });
      }
      if (path.startsWith('/licensing/entitlements/MCSMessages')) {
        return new Response(read('studio', 'credit-entitlement.json'), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    },
  };
}

function fixtureDataverse(): TokenClient {
  return {
    baseUrl: 'https://dataverse.seed/api/data/v9.2',
    request: async (path) => {
      if (path.startsWith('/conversationtranscripts')) {
        return new Response(read('studio', 'transcripts.json'), { status: 200 });
      }
      if (path.startsWith('/botcomponents')) {
        return new Response(read('studio', 'botcomponents.json'), { status: 200 });
      }
      if (path.startsWith('/bots'))
        return new Response(read('studio', 'bots.json'), { status: 200 });
      return new Response('not found', { status: 404 });
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------------------------

async function seedRates(): Promise<void> {
  await query(
    `MERGE panel.DimFxRate WITH (HOLDLOCK) AS t
     USING (VALUES ('USD', CAST('2026-01-01' AS date), 0.95), ('USD', CAST('2026-06-01' AS date), 0.92))
       AS s (Currency, ValidFrom, EurPer1)
       ON t.Currency = s.Currency AND t.ValidFrom = s.ValidFrom
     WHEN NOT MATCHED THEN INSERT (Currency, ValidFrom, EurPer1)
       VALUES (s.Currency, s.ValidFrom, s.EurPer1);`,
  );

  // Illustrative list prices. Real values belong in rates.json (M7) and differ per agreement.
  await query(
    `MERGE panel.DimUnitRate WITH (HOLDLOCK) AS t
     USING (VALUES
       (1, 'premium_request', 'USD', 0.04, CAST('2026-01-01' AS date)),
       (1, 'license',         'USD', 19.00, CAST('2026-01-01' AS date)),
       (2, 'license',         'EUR', 28.10, CAST('2026-01-01' AS date)),
       (3, 'copilot_credit',  'EUR', 0.01,  CAST('2026-01-01' AS date))
     ) AS s (SurfaceKey, Unit, Currency, RatePerUnit, ValidFrom)
       ON t.SurfaceKey = s.SurfaceKey AND t.Unit = s.Unit AND t.ValidFrom = s.ValidFrom
     WHEN NOT MATCHED THEN INSERT (SurfaceKey, Unit, Currency, RatePerUnit, ValidFrom)
       VALUES (s.SurfaceKey, s.Unit, s.Currency, s.RatePerUnit, s.ValidFrom);`,
  );
}

// ---------------------------------------------------------------------------------------------
// Amplification — the same parsers, more days and more entities
// ---------------------------------------------------------------------------------------------

/** Synthetic GitHub seats, shaped exactly like the real endpoint's payload. */
function syntheticSeats(day: Date): github.CopilotSeat[] {
  return Array.from({ length: USERS }, (_, i) => {
    const id = 1001 + i;
    // A tenth of users go quiet, which is what makes the §5.2 idle-seat measures non-trivial.
    const idle = i % 10 === 0;
    const lastActive = idle
      ? utcDay(45 + (i % 20))
      : utcDay(jitter(`act${id}${isoDay(day)}`, 0, 3));
    return {
      assignee: { login: `redacted-user-${String(i).padStart(3, '0')}`, id },
      created_at: '2026-01-15T09:00:00Z',
      last_activity_at: lastActive > day ? day.toISOString() : lastActive.toISOString(),
      last_activity_editor: 'vscode/1.92.0/copilot/1.230.0',
      plan_type: 'business',
    };
  });
}

async function amplifyGitHub(): Promise<number> {
  let rows = 0;

  for (let offset = DAYS - 1; offset >= 0; offset--) {
    const day = utcDay(offset);
    const factor = weekdayFactor(day);
    const seed = isoDay(day);
    const iso = isoDay(day);

    // Seats: a dated snapshot per day, which is the history the endpoint itself does not provide.
    const parsed = github.parseSeats(syntheticSeats(day), day, SEED_ORG);
    const principalKeys = await upsertPrincipals(GITHUB, parsed.principals);
    rows += await writeFacts(FACT_LICENSE, github.licenseFacts(parsed, principalKeys, NOW));

    // Weekends answer 204 upstream — no rows at all, rather than rows of zero. The seed models
    // that faithfully, because a panel that never sees a gap is never tested against one.
    if (factor === 0) continue;

    const userRows: github.UsersDayRow[] = [];
    for (let i = 0; i < USERS; i++) {
      const active = i % 10 !== 0 && jitter(`u${i}${seed}`, 0, 100) > 25;
      if (!active) continue;

      const generations = Math.round(jitter(`s${i}${seed}`, 40, 320) * factor);
      const acceptances = Math.min(
        generations,
        Math.round(jitter(`a${i}${seed}`, 10, 120) * factor),
      );
      const interactions = Math.round(jitter(`c${i}${seed}`, 5, 60) * factor);

      /** Split a total across n slices deterministically, so breakdowns sum to the day total. */
      const split = (total: number, n: number, salt: string): number[] => {
        const out = Array.from({ length: n }, (_, k) => jitter(`${salt}${k}`, 1, 10));
        const sum = out.reduce((a, b) => a + b, 0);
        return out.map((w) => Math.round((w / sum) * total));
      };

      const models = ['gpt-5.3-codex', 'gpt-5.6-luna', 'others'];
      const features = ['code_completion', 'chat_panel_agent_mode', 'agent_edit'];
      const languages = ['typescript', 'tsx', 'python', 'sql', 'markdown'];
      const gModel = split(generations, models.length, `gm${i}${seed}`);
      const aModel = split(acceptances, models.length, `am${i}${seed}`);
      const gLang = split(generations, languages.length, `gl${i}${seed}`);
      const aLang = split(acceptances, languages.length, `al${i}${seed}`);

      userRows.push({
        user_id: 1001 + i,
        user_login: `redacted-user-${String(i).padStart(3, '0')}`,
        day: iso,
        organization_id: '900000001',
        user_initiated_interaction_count: interactions,
        code_generation_activity_count: generations,
        code_acceptance_activity_count: acceptances,
        loc_suggested_to_add_sum: Math.round(generations * 3.2),
        loc_added_sum: Math.round(acceptances * 3.1),
        ai_credits_used: Number((jitter(`cr${i}${seed}`, 0, 30) * factor).toFixed(4)),
        used_agent: i % 3 === 0,
        used_chat: i % 2 === 0,
        ai_adoption_phase:
          i % 4 === 0
            ? { phase: 'No Cohort', phase_number: 0 }
            : { phase: 'Phase 1', phase_number: 1 },
        totals_by_ide: [
          {
            ide: i % 5 === 0 ? 'jetbrains' : 'vscode',
            user_initiated_interaction_count: interactions,
            code_generation_activity_count: generations,
            code_acceptance_activity_count: acceptances,
            loc_suggested_to_add_sum: Math.round(generations * 3.2),
            loc_added_sum: Math.round(acceptances * 3.1),
            // A stale plugin on some users is what makes the version-compliance measure non-trivial.
            last_known_plugin_version: {
              plugin: 'copilot-chat',
              plugin_version: i % 7 === 0 ? '0.55.0' : '0.61.0',
            },
            last_known_ide_version: { ide_version: '1.133.0' },
          },
        ],
        totals_by_feature: features.map((feature, k) => ({
          feature,
          user_initiated_interaction_count:
            split(interactions, features.length, `fi${i}${seed}`)[k] ?? 0,
          code_generation_activity_count:
            split(generations, features.length, `fg${i}${seed}`)[k] ?? 0,
          code_acceptance_activity_count:
            split(acceptances, features.length, `fa${i}${seed}`)[k] ?? 0,
        })),
        totals_by_language_feature: languages.map((language, k) => ({
          language,
          feature: 'code_completion',
          code_generation_activity_count: gLang[k] ?? 0,
          code_acceptance_activity_count: Math.min(gLang[k] ?? 0, aLang[k] ?? 0),
        })),
        totals_by_language_model: languages.map((language, k) => ({
          language,
          model: models[k % models.length] ?? 'others',
          code_generation_activity_count: gLang[k] ?? 0,
          code_acceptance_activity_count: Math.min(gLang[k] ?? 0, aLang[k] ?? 0),
        })),
        totals_by_model_feature: models.map((model, k) => ({
          model,
          feature: 'code_completion',
          user_initiated_interaction_count:
            split(interactions, models.length, `mi${i}${seed}`)[k] ?? 0,
          code_generation_activity_count: gModel[k] ?? 0,
          code_acceptance_activity_count: Math.min(gModel[k] ?? 0, aModel[k] ?? 0),
        })),
      });
    }

    const usersKeys = await upsertPrincipals(GITHUB, github.principalsFromUsersDay(userRows));
    rows += await writeFacts(
      FACT_ADOPTION,
      github.usersDayAdoptionFacts(userRows, usersKeys, SEED_ORG, NOW),
    );
    rows += await writeFacts(
      FACT_CONSUMPTION,
      github.usersDayCreditFacts(userRows, usersKeys, SEED_ORG, NOW),
    );
    rows += await writeFacts(
      FACT_USAGE_DETAIL,
      github.usageDetailFacts(userRows, usersKeys, SEED_ORG, NOW),
    );

    // The organization rollup for the same day, at tenant grain.
    const orgRow: github.OrgDayRow = {
      day: iso,
      organization_id: '900000001',
      daily_active_users: userRows.length,
      weekly_active_users: Math.min(USERS, Math.round(userRows.length * 1.4)),
      monthly_active_users: Math.min(USERS, Math.round(userRows.length * 1.8)),
      monthly_active_chat_users: Math.round(userRows.length * 0.6),
      monthly_active_agent_users: Math.round(userRows.length * 0.3),
      user_initiated_interaction_count: userRows.reduce(
        (t, r) => t + (r.user_initiated_interaction_count ?? 0),
        0,
      ),
      code_generation_activity_count: userRows.reduce(
        (t, r) => t + (r.code_generation_activity_count ?? 0),
        0,
      ),
      code_acceptance_activity_count: userRows.reduce(
        (t, r) => t + (r.code_acceptance_activity_count ?? 0),
        0,
      ),
      loc_suggested_to_add_sum: userRows.reduce((t, r) => t + (r.loc_suggested_to_add_sum ?? 0), 0),
      loc_added_sum: userRows.reduce((t, r) => t + (r.loc_added_sum ?? 0), 0),
      pull_requests: Math.round(jitter(`pr${seed}`, 0, 12) * factor),
    };
    rows += await writeFacts(FACT_ADOPTION, github.orgDayAdoptionFacts([orgRow], SEED_ORG, NOW));

    // Billed cost by SKU, in USD — the surface that exercises the FX path and "billed beats
    // computed". Credits bill at zero while inside the included allowance, exactly as upstream.
    const billed: github.UsageItem[] = [
      {
        date: `${iso}T01:00:00Z`,
        product: 'copilot',
        sku: 'Copilot Business',
        quantity: USERS / 30,
        unitType: 'UserMonths',
        pricePerUnit: 19,
        grossAmount: (USERS / 30) * 19,
        discountAmount: 0,
        netAmount: (USERS / 30) * 19,
      },
      {
        date: `${iso}T01:00:00Z`,
        product: 'copilot',
        sku: 'Copilot AI Credits',
        quantity: userRows.reduce((t, r) => t + (r.ai_credits_used ?? 0), 0),
        unitType: 'AICredits',
        pricePerUnit: 0,
        grossAmount: 0,
        discountAmount: 0,
        netAmount: 0,
      },
    ];
    rows += await writeFacts(FACT_CONSUMPTION, github.billingFacts(billed, SEED_ORG, NOW));
  }
  return rows;
}

async function amplifyM365(): Promise<number> {
  let rows = 0;
  const header = read('m365', 'usage-detail.csv').split('\n')[0];
  if (!header) return 0;

  // Weekly snapshots, but the series must END at offset 0. Stepping by 7 from DAYS-1 leaves the
  // most recent snapshot days in the past, and every M365 measure reads MAX(DateKey) — so the
  // newest data would silently be whatever the fixture pass wrote instead.
  const offsets: number[] = [];
  for (let offset = 0; offset < DAYS; offset += 7) offsets.push(offset);

  for (const offset of offsets.reverse()) {
    // The report is a rolling 28-day aggregate republished daily; weekly snapshots are enough to
    // give the habit-cohort measure something to move against without inflating the table.
    const day = utcDay(offset);
    const seed = isoDay(day);

    const lines = Array.from({ length: USERS }, (_, i) => {
      const idle = i % 8 === 0;
      const recent = (n: number): string => (idle ? '' : isoDay(utcDay(offset + (n % 5))));
      return [
        isoDay(day),
        `user-${String(i).padStart(3, '0')}@example.invalid`,
        `redacted-m365-${String(i).padStart(3, '0')}`,
        recent(i),
        recent(i + 1),
        recent(i + 2),
        recent(i + 3),
        '',
        '',
        recent(i + 4),
        '',
        '',
        idle ? '0' : String(jitter(`cp${i}${seed}`, 0, 60)),
        idle ? '0' : String(jitter(`tp${i}${seed}`, 0, 30)),
        idle ? '0' : String(jitter(`wp${i}${seed}`, 0, 15)),
        '28',
      ].join(',');
    });

    const parsed = m365.parseUsageDetail([header, ...lines].join('\n'));
    const keys = await upsertPrincipals(M365, m365.principalsFrom(parsed));
    rows += await writeFacts(FACT_ADOPTION, m365.adoptionFacts(parsed, keys, NOW));
    rows += await writeFacts(FACT_CONSUMPTION, m365.promptFacts(parsed, keys, NOW));
    rows += await writeFacts(FACT_LICENSE, m365.licenseFacts(parsed, keys, NOW));
  }
  return rows;
}

async function amplifyFoundry(): Promise<number> {
  let rows = 0;
  const fxRates = await loadFxRates();
  const deployments = ['gpt-4o-prod', 'embeddings-prod', 'gpt-4o-dev'];

  const agentKeys = await upsertAgents(
    FOUNDRY,
    deployments.map((agentId) => ({
      agentId,
      name: agentId,
      environment: 'prod',
      source: 'Azure' as const,
    })),
  );

  for (let offset = DAYS - 1; offset >= 0; offset--) {
    const day = utcDay(offset);
    const dateKey = dateKeyOf(day);
    const factor = weekdayFactor(day);
    const seed = isoDay(day);

    const readings: foundry.TokenReading[] = [];
    const costRows: foundry.CostRow[] = [];

    for (const deploymentId of deployments) {
      const inTokens = Math.round(jitter(`ti${deploymentId}${seed}`, 200_000, 1_600_000) * factor);
      const outTokens = Math.round(inTokens * 0.24);
      readings.push({ deploymentId, dateKey, unit: 'token_in', quantity: inTokens });
      readings.push({ deploymentId, dateKey, unit: 'token_out', quantity: outTokens });

      // gpt-4o-dev is billed in USD, so the FX path is exercised by real seeded rows.
      const usd = deploymentId.endsWith('-dev');
      costRows.push({
        dateKey,
        resourceId: `/subscriptions/seed/resourceGroups/rg-ai/providers/microsoft.cognitiveservices/accounts/${deploymentId}`,
        deploymentId,
        cost: Number(
          ((inTokens / 1_000_000) * jitter(`c${deploymentId}${seed}`, 8, 22)).toFixed(2),
        ),
        currency: usd ? 'USD' : 'EUR',
      });
    }

    rows += await writeFacts(FACT_CONSUMPTION, foundry.tokenFacts(readings, agentKeys, NOW));
    rows += await writeFacts(
      FACT_CONSUMPTION,
      foundry.costFacts(costRows, agentKeys, fxRates, NOW),
    );
  }
  return rows;
}

async function amplifyStudio(): Promise<number> {
  let rows = 0;
  const bots = (JSON.parse(read('studio', 'bots.json')) as { value: studio.BotRecord[] }).value;
  const components = (
    JSON.parse(read('studio', 'botcomponents.json')) as { value: studio.BotComponentRecord[] }
  ).value;

  const entries = studio.parseInventory(bots, components);
  const agentKeys = await upsertAgents(STUDIO, studio.agentsFromInventory(entries, SEED_ENV));

  for (let offset = DAYS - 1; offset >= 0; offset--) {
    const day = utcDay(offset);
    const dateKey = dateKeyOf(day);
    const factor = weekdayFactor(day);
    const seed = isoDay(day);

    // Sessions. The third agent deliberately gets none — with credits still flowing it becomes a
    // zombie agent, which is what §5.7 exists to surface.
    const sessions: studio.SessionRecord[] = [];
    entries.slice(0, 2).forEach((entry, index) => {
      const count = Math.round(jitter(`s${entry.agentId}${seed}`, 2, 40) * factor);
      for (let i = 0; i < count; i++) {
        sessions.push({
          transcriptId: `${entry.agentId}-${dateKey}-${i}`,
          botId: entry.agentId,
          startedAt: day.toISOString(),
          dateKey,
        });
      }
      void index;
    });
    rows += await writeFacts(FACT_CONSUMPTION, studio.sessionFacts(sessions, agentKeys, NOW));

    // Credits, including for the agent with no sessions.
    const creditRows: studio.CreditRow[] = entries.flatMap((entry) =>
      ['Copilot Chat', 'Standard'].map((harness) => ({
        dateKey,
        environment: 'redacted-env-prod',
        agentId: entry.agentId,
        agentName: entry.name,
        credits: Math.round(jitter(`cr${entry.agentId}${harness}${seed}`, 20, 900) * factor),
        harness,
      })),
    );
    rows += await writeFacts(FACT_CONSUMPTION, studio.creditFacts(creditRows, agentKeys, NOW));

    // A governance snapshot per day is what turns "unowned" into "unowned for six weeks".
    rows += await writeFacts(FACT_GOVERNANCE, studio.governanceFacts(entries, agentKeys, day, NOW));
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------

async function wipe(): Promise<void> {
  for (const table of [
    'panel.FactConsumption',
    'panel.FactAdoption',
    'panel.FactLicense',
    'panel.FactGovernance',
    'panel.FactCreditCapacity',
    'panel.CollectorState',
  ]) {
    await query(`DELETE FROM ${table}`);
  }
  await query(`DELETE FROM panel.DimAgent`);
  await query(`DELETE FROM panel.DimEnvironment`);
  await query(`DELETE FROM panel.DimPrincipal`);
}

async function summarise(): Promise<void> {
  const counts = await query<{ Table: string; Rows: number }>(
    `SELECT 'FactConsumption' AS [Table], COUNT(*) AS Rows FROM panel.FactConsumption
     UNION ALL SELECT 'FactAdoption', COUNT(*) FROM panel.FactAdoption
     UNION ALL SELECT 'FactLicense', COUNT(*) FROM panel.FactLicense
     UNION ALL SELECT 'FactGovernance', COUNT(*) FROM panel.FactGovernance
     UNION ALL SELECT 'DimPrincipal', COUNT(*) FROM panel.DimPrincipal
     UNION ALL SELECT 'DimAgent', COUNT(*) FROM panel.DimAgent`,
  );
  for (const row of counts) console.warn(`  ${row.Table.padEnd(16)} ${row.Rows}`);

  const grains = await query<{ Grain: string; Unit: string; Rows: number }>(
    `SELECT Grain, Unit, COUNT(*) AS Rows FROM panel.FactConsumption
     GROUP BY Grain, Unit ORDER BY Grain, Unit`,
  );
  console.warn('\n  FactConsumption by grain and unit:');
  for (const row of grains) {
    console.warn(`    ${row.Grain.padEnd(12)} ${row.Unit.padEnd(16)} ${row.Rows}`);
  }
}

try {
  await ensureDatabase();
  await migrate(join(HERE, '..', 'db', 'migrations'));

  // Seeding onto collected data contaminates the only copy of it, and afterwards the invented rows
  // are indistinguishable from the real ones.
  const conflict = await conflictingOrigin('synthetic');
  if (conflict && !FORCE) {
    console.error(`Refusing to seed.\n\n  ${conflict.message}\n  ${conflict.remedy}\n`);
    process.exitCode = 1;
    await closePool();
    process.exit(1);
  }
  if (conflict) console.warn('Seeding onto collected data because --force was passed.');
  if (RESET) {
    console.warn('Wiping existing rows...');
    await wipe();
  }

  await recordDatasetOrigin('synthetic');
  await seedRates();

  console.warn('Phase 1 — real collectors against fixtures (populates CollectorState)...');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url.startsWith(SEED_REPORT_HOST)) {
      return new Response(read('github', `${url.slice(SEED_REPORT_HOST.length + 1)}.ndjson`), {
        status: 200,
      });
    }
    return realFetch(input);
  }) as typeof fetch;

  const gh = fixtureGitHub();
  const dv = fixtureDataverse();
  await github.collectSeats(gh, NOW);
  await github.collectOrgDay(gh, NOW);
  await github.collectUsersDay(gh, NOW);
  await github.ingestPremiumCsv(read('github', 'premium-requests.csv'), NOW);
  await m365.collectM365Usage(fixtureGraph(), NOW);
  await foundry.collectFoundryMetrics(
    fixtureAzure(),
    ['/subscriptions/seed/resourceGroups/rg/providers/x/y'],
    'prod',
    NOW,
  );
  await foundry.collectFoundryCost(fixtureAzure(), 'seed-sub', NOW);
  const pp = fixturePowerPlatform();
  await studio.collectStudioCapacity(pp, NOW);
  const { plans } = await studio.collectStudioEnvironments(pp, null);
  for (const plan of plans) {
    if (plan.action !== 'collect') continue;
    // One readable environment and one the identity is refused — the case the Studio page must
    // show as unknown rather than as empty.
    const readable = plan.environment.environmentId === SEED_ENV.environmentId;
    await studio.recordEnvironmentAccess(plan.environment, readable ? 'readable' : 'forbidden');
  }
  await studio.collectStudioTranscripts(dv, SEED_ENV, NOW);
  await studio.collectStudioInventory(dv, SEED_ENV, NOW);
  await studio.ingestStudioCreditsCsv(read('studio', 'ppac-credits.csv'), NOW);

  console.warn(`Phase 2 — amplifying to ${DAYS} days, ${USERS} users...`);
  const written =
    (await amplifyGitHub()) +
    (await amplifyM365()) +
    (await amplifyFoundry()) +
    (await amplifyStudio());
  console.warn(`  ${written} fact rows sent\n`);

  await summarise();
  console.warn('\nSeeded. All data is synthetic — no number in it means anything.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closePool();
}
