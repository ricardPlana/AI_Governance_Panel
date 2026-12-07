import { rowKey, type FactValue } from '@aigov/core';

/**
 * Copilot Studio environments and the tenant's credit capacity, from the Power Platform API
 * (`api.powerplatform.com`, api-version 2024-10-01).
 *
 * Every Copilot Studio agent lives in a Dataverse environment, and each environment is its own
 * Dataverse instance with its own URL. Listing them by hand did not survive contact with a real
 * tenant: it had dozens of environments, nearly all with Dataverse, and agents in a fraction. The
 * environment list is what makes "every Studio agent in the tenant" a statement the panel can make.
 *
 * Both routes are read-only and answer to a Power Platform administrator, delegated or as a
 * registered management application. Neither returns anything about people.
 */

export const POWER_PLATFORM_API = 'https://api.powerplatform.com';
export const POWER_PLATFORM_API_VERSION = '2024-10-01';

/** Fields requested from `/environmentmanagement/environments`. */
export const ENVIRONMENT_SELECT = [
  'id',
  'displayName',
  'type',
  'state',
  'url',
  'dataverseId',
  'azureRegion',
] as const;

export interface EnvironmentRecord {
  readonly id?: string;
  readonly displayName?: string | null;
  readonly type?: string | null;
  readonly state?: string | null;
  readonly url?: string | null;
  readonly dataverseId?: string | null;
  readonly azureRegion?: string | null;
  readonly [key: string]: unknown;
}

export interface StudioEnvironment {
  readonly environmentId: string;
  readonly displayName: string | null;
  readonly type: string | null;
  readonly state: string | null;
  readonly region: string | null;
  /** Null when the environment has no Dataverse database — and therefore no Studio agents. */
  readonly dataverseUrl: string | null;
}

/** Dataverse URLs compare case-insensitively and with or without a trailing slash. */
export function normalizeDataverseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

export function parseEnvironments(records: readonly EnvironmentRecord[]): StudioEnvironment[] {
  const out: StudioEnvironment[] = [];
  for (const r of records) {
    if (typeof r.id !== 'string' || r.id.length === 0) continue;
    const url = typeof r.url === 'string' && r.url.trim().length > 0 ? r.url : null;
    out.push({
      environmentId: r.id,
      displayName: r.displayName ?? null,
      type: r.type ?? null,
      state: r.state ?? null,
      region: r.azureRegion ?? null,
      dataverseUrl: url === null ? null : normalizeDataverseUrl(url),
    });
  }
  return out;
}

/**
 * `DimAgent.EnvClass` from the environment type.
 *
 * Unlike a naming convention, the type is set by the platform, so it is safe to govern on. An
 * unrecognised type stays null rather than being guessed into a class.
 */
export function envClassOf(type: string | null): string | null {
  switch (type?.toLowerCase()) {
    case 'production':
      return 'production';
    case 'sandbox':
      return 'sandbox';
    case 'developer':
      return 'developer';
    case 'default':
      return 'default';
    case 'trial':
    case 'subscriptionbasedtrial':
      return 'trial';
    default:
      return null;
  }
}

export type EnvironmentPlan =
  | { readonly environment: StudioEnvironment; readonly action: 'collect'; readonly url: string }
  | { readonly environment: StudioEnvironment; readonly action: 'no_dataverse' | 'skipped' };

/**
 * Decide what to do with each discovered environment.
 *
 * `only` is the optional `AIGOV_DATAVERSE_ENVIRONMENT_URLS` override. When set, environments
 * outside it are still recorded — as `skipped` — so the panel shows what it is deliberately not
 * looking at instead of letting it vanish.
 */
export function planEnvironments(
  environments: readonly StudioEnvironment[],
  only: readonly string[] | null,
): EnvironmentPlan[] {
  const allowed = only === null ? null : new Set(only.map(normalizeDataverseUrl));
  return environments.map((environment) => {
    if (environment.dataverseUrl === null) return { environment, action: 'no_dataverse' };
    if (allowed !== null && !allowed.has(environment.dataverseUrl)) {
      return { environment, action: 'skipped' };
    }
    return { environment, action: 'collect', url: environment.dataverseUrl };
  });
}

/** `/licensing/entitlements/MCSMessages`, as observed live on 2026-10-10. */
export interface CreditEntitlementResponse {
  readonly entitlement?: {
    readonly capacity?: {
      readonly entitled?: { readonly value?: number | null } | null;
      readonly consumed?: {
        readonly value?: number | null;
        readonly consumptionType?: string | null;
        readonly lastUpdatedOn?: string | null;
      } | null;
      readonly allocated?: { readonly value?: number | null } | null;
      readonly availableQuantity?: number | null;
      readonly status?: string | null;
    } | null;
    readonly payGo?: {
      readonly consumed?: { readonly value?: number | null } | null;
    } | null;
  } | null;
}

export interface CreditCapacity {
  readonly entitled: number | null;
  readonly consumedMonthToDate: number | null;
  /** The day the source last refreshed consumption — not the day it was read. */
  readonly consumedAsOf: string | null;
  readonly allocated: number | null;
  readonly available: number | null;
  readonly status: string | null;
  readonly payGoConsumedMonthToDate: number | null;
}

function num(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Read the tenant's credit capacity.
 *
 * Consumption is accepted only when the API says it is month to date. The table stores it as a
 * running monthly total; a different window stored under that name would be a wrong number that
 * looks right, so an unexpected type fails the run instead.
 */
export function parseCreditEntitlement(body: CreditEntitlementResponse): CreditCapacity {
  const capacity = body.entitlement?.capacity;
  if (!capacity) throw new Error('Credit entitlement response has no capacity block');

  const consumptionType = capacity.consumed?.consumptionType ?? null;
  if (consumptionType !== null && consumptionType !== 'MonthToDate') {
    throw new Error(`Unexpected credit consumption window "${consumptionType}"`);
  }

  const asOf = capacity.consumed?.lastUpdatedOn ?? null;
  return {
    entitled: num(capacity.entitled?.value),
    consumedMonthToDate: num(capacity.consumed?.value),
    consumedAsOf: asOf === null ? null : asOf.slice(0, 10),
    allocated: num(capacity.allocated?.value),
    available: num(capacity.availableQuantity),
    status: capacity.status ?? null,
    payGoConsumedMonthToDate: num(body.entitlement?.payGo?.consumed?.value),
  };
}

const CAPACITY_COLLECTOR = 'studio-capacity';

/** One tenant-grain snapshot row, keyed on the day it was read. */
export function capacityFact(
  capacity: CreditCapacity,
  asOf: Date,
  loadedUtc: Date,
): Record<string, FactValue> {
  const dateKey =
    asOf.getUTCFullYear() * 10_000 + (asOf.getUTCMonth() + 1) * 100 + asOf.getUTCDate();
  return {
    RowKey: rowKey('FactCreditCapacity', 'CopilotStudio', dateKey),
    DateKey: dateKey,
    Grain: 'tenant',
    Entitled: capacity.entitled,
    ConsumedMtd: capacity.consumedMonthToDate,
    ConsumedAsOf: capacity.consumedAsOf,
    Allocated: capacity.allocated,
    Available: capacity.available,
    CapacityStatus: capacity.status,
    PayGoConsumedMtd: capacity.payGoConsumedMonthToDate,
    Collector: CAPACITY_COLLECTOR,
    LoadedUtc: loadedUtc,
  };
}
