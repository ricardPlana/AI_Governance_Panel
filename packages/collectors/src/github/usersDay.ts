import { rowKey, type FactValue } from '@aigov/core';

import { GITHUB_SURFACE_KEY } from './seats.js';
import { dayToDateKey } from './ndjson.js';

/**
 * The `users-1-day` report — one row per user per day.
 *
 * This is the richest source in the project, and the reason the GitHub collector was rebuilt: it
 * carries per-person interaction counts, credit burn, GitHub's own adoption cohort, and five
 * parallel breakdowns of the same day by model, language, feature and IDE.
 *
 * Two things about the endpoint shape the parsing:
 *
 *   * A day with no activity answers **204**, not an empty file. That is "nobody worked", usually
 *     a weekend — distinct from zero usage on a working day, and it must not become a zero row.
 *   * The five `totals_by_*` arrays are **different views of the same interactions**, not
 *     partitions of them. Summing `totals_by_model_feature` and `totals_by_language_model`
 *     together double-counts every acceptance. `Dimensions` on the fact row records which array a
 *     row came from precisely so a view can pick one.
 */
const COLLECTOR = 'github-users-day';

interface Counters {
  readonly user_initiated_interaction_count?: number;
  readonly code_generation_activity_count?: number;
  readonly code_acceptance_activity_count?: number;
  readonly loc_suggested_to_add_sum?: number;
  readonly loc_added_sum?: number;
}

export interface UsersDayRow extends Counters {
  readonly user_id: number | string;
  readonly user_login?: string;
  readonly day: string;
  readonly organization_id?: string;
  readonly ai_credits_used?: number;
  readonly used_agent?: boolean;
  readonly used_chat?: boolean;
  readonly ai_adoption_phase?: { phase?: string; phase_number?: number };
  readonly totals_by_ide?: readonly (Counters & {
    ide?: string;
    // Objects, not strings — they carry the sample time and the plugin name alongside the
    // version. Declaring them as strings type-checked perfectly and failed at the database, which
    // is the argument for fixtures captured from the endpoint rather than written from its docs.
    last_known_plugin_version?: { plugin?: string; plugin_version?: string; sampled_at?: string };
    last_known_ide_version?: { ide_version?: string; sampled_at?: string };
  })[];
  readonly totals_by_feature?: readonly (Counters & { feature?: string })[];
  readonly totals_by_language_feature?: readonly (Counters & {
    language?: string;
    feature?: string;
  })[];
  readonly totals_by_language_model?: readonly (Counters & {
    language?: string;
    model?: string;
  })[];
  readonly totals_by_model_feature?: readonly (Counters & { model?: string; feature?: string })[];
}

const n = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Principals referenced by the report, for the dimension upsert. */
export function principalsFromUsersDay(
  rows: readonly UsersDayRow[],
): { principalId: string; displayName: string | null }[] {
  const seen = new Map<string, string | null>();
  for (const row of rows) {
    const id = String(row.user_id);
    if (!seen.has(id)) seen.set(id, row.user_login ?? null);
  }
  return [...seen].map(([principalId, displayName]) => ({ principalId, displayName }));
}

/**
 * Per-principal adoption rows, carrying the day's totals and GitHub's adoption cohort.
 *
 * `ActiveFlag` is driven by interactions rather than by the row existing: the report includes a
 * user on a day they were assigned a seat but did nothing, and treating presence as activity
 * would make every seat look used.
 */
export function usersDayAdoptionFacts(
  rows: readonly UsersDayRow[],
  principalKeys: ReadonlyMap<string, number>,
  org: string,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    const principalId = String(row.user_id);
    const principalKey = principalKeys.get(principalId);
    if (principalKey === undefined) continue;

    const dateKey = dayToDateKey(row.day);
    const interactions = n(row.user_initiated_interaction_count);
    const generations = n(row.code_generation_activity_count);
    const acceptances = n(row.code_acceptance_activity_count);

    facts.push({
      RowKey: rowKey('FactAdoption', 'GitHubCopilot', dateKey, 'principal', org, principalId),
      DateKey: dateKey,
      SurfaceKey: GITHUB_SURFACE_KEY,
      PrincipalKey: principalKey,
      Grain: 'principal',
      Scope: org,
      ActiveFlag: interactions + generations + acceptances > 0,
      AdoptionPhase: row.ai_adoption_phase?.phase ?? null,
      AdoptionPhaseNumber: row.ai_adoption_phase?.phase_number ?? null,
      FeatureBreakdownJson: JSON.stringify({
        interactions,
        generations,
        acceptances,
        acceptanceRate: generations === 0 ? null : acceptances / generations,
        locSuggested: n(row.loc_suggested_to_add_sum),
        locAccepted: n(row.loc_added_sum),
        credits: n(row.ai_credits_used),
        usedAgent: row.used_agent ?? false,
        usedChat: row.used_chat ?? false,
      }),
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }

  return facts;
}

/**
 * Per-principal credit consumption.
 *
 * Credits are the unit GitHub actually meters and eventually bills, so they belong in
 * `FactConsumption` beside Studio credits and Foundry tokens rather than buried in an adoption
 * blob. Cost is left null here: the billed amount arrives from the billing usage endpoint, and
 * "billed beats computed" means the rate card must not pre-empt it.
 */
export function usersDayCreditFacts(
  rows: readonly UsersDayRow[],
  principalKeys: ReadonlyMap<string, number>,
  org: string,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    const credits = n(row.ai_credits_used);
    if (credits === 0) continue;

    const principalId = String(row.user_id);
    const principalKey = principalKeys.get(principalId);
    if (principalKey === undefined) continue;

    const dateKey = dayToDateKey(row.day);
    facts.push({
      RowKey: rowKey(
        'FactConsumption',
        'GitHubCopilot',
        dateKey,
        'principal',
        org,
        principalId,
        'copilot_credit',
      ),
      DateKey: dateKey,
      SurfaceKey: GITHUB_SURFACE_KEY,
      PrincipalKey: principalKey,
      AgentKey: null,
      Grain: 'principal',
      Scope: org,
      Unit: 'copilot_credit',
      Quantity: credits,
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

/** One breakdown array flattened into `panel.FactUsageDetail` rows. */
interface Breakdown {
  readonly dimensions: string;
  readonly model: string | null;
  readonly language: string | null;
  readonly feature: string | null;
  readonly ide: string | null;
  readonly pluginVersion: string | null;
  readonly ideVersion: string | null;
  readonly counters: Counters;
}

function breakdownsOf(row: UsersDayRow): Breakdown[] {
  const out: Breakdown[] = [];
  const base = {
    model: null,
    language: null,
    feature: null,
    ide: null,
    pluginVersion: null,
    ideVersion: null,
  };

  for (const e of row.totals_by_ide ?? []) {
    out.push({
      ...base,
      dimensions: 'ide',
      ide: e.ide ?? null,
      pluginVersion: e.last_known_plugin_version?.plugin_version ?? null,
      ideVersion: e.last_known_ide_version?.ide_version ?? null,
      counters: e,
    });
  }
  for (const e of row.totals_by_feature ?? []) {
    out.push({ ...base, dimensions: 'feature', feature: e.feature ?? null, counters: e });
  }
  for (const e of row.totals_by_language_feature ?? []) {
    out.push({
      ...base,
      dimensions: 'language_feature',
      language: e.language ?? null,
      feature: e.feature ?? null,
      counters: e,
    });
  }
  for (const e of row.totals_by_language_model ?? []) {
    out.push({
      ...base,
      dimensions: 'language_model',
      language: e.language ?? null,
      model: e.model ?? null,
      counters: e,
    });
  }
  for (const e of row.totals_by_model_feature ?? []) {
    out.push({
      ...base,
      dimensions: 'model_feature',
      model: e.model ?? null,
      feature: e.feature ?? null,
      counters: e,
    });
  }
  return out;
}

/**
 * Flatten every breakdown array into detail rows.
 *
 * The natural key includes the dimension values, not an ordinal: the arrays are unordered and a
 * re-pull can return the same entries in a different sequence, so keying on position would write
 * a fresh row every night instead of converging on the existing one.
 */
export function usageDetailFacts(
  rows: readonly UsersDayRow[],
  principalKeys: ReadonlyMap<string, number>,
  org: string,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  const facts: Record<string, FactValue>[] = [];

  for (const row of rows) {
    const principalId = String(row.user_id);
    const principalKey = principalKeys.get(principalId);
    if (principalKey === undefined) continue;
    const dateKey = dayToDateKey(row.day);

    for (const b of breakdownsOf(row)) {
      const generations = n(b.counters.code_generation_activity_count);
      const acceptances = n(b.counters.code_acceptance_activity_count);

      facts.push({
        RowKey: rowKey(
          'FactUsageDetail',
          'GitHubCopilot',
          dateKey,
          org,
          principalId,
          b.dimensions,
          b.model ?? '',
          b.language ?? '',
          b.feature ?? '',
          b.ide ?? '',
        ),
        DateKey: dateKey,
        SurfaceKey: GITHUB_SURFACE_KEY,
        PrincipalKey: principalKey,
        Grain: 'principal',
        Scope: org,
        Dimensions: b.dimensions,
        Model: b.model,
        Language: b.language,
        Feature: b.feature,
        Ide: b.ide,
        PluginVersion: b.pluginVersion,
        IdeVersion: b.ideVersion,
        Interactions: n(b.counters.user_initiated_interaction_count),
        Generations: generations,
        // The CHECK constraint enforces this too; clamping here keeps a malformed upstream row
        // from failing an entire night's MERGE.
        Acceptances: Math.min(acceptances, generations),
        LocSuggested: n(b.counters.loc_suggested_to_add_sum),
        LocAccepted: n(b.counters.loc_added_sum),
        Collector: COLLECTOR,
        LoadedUtc: loadedUtc,
      });
    }
  }

  return facts;
}
