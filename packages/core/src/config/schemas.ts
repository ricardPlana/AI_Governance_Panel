import { z } from 'zod';

/**
 * Domain literals.
 *
 * These mirror the CHECK constraints in db/migrations/0001_initial.sql. Keeping them in one place
 * means a new surface or unit is a two-line change (here and a migration) rather than a hunt
 * through string literals.
 */
export const SURFACES = ['GitHubCopilot', 'M365Copilot', 'CopilotStudio', 'Foundry'] as const;
export const UNITS = [
  'premium_request',
  'copilot_credit',
  'token_in',
  'token_out',
  'prompt',
  'license',
  'session',
] as const;
export const GRAINS = ['tenant', 'environment', 'agent', 'principal'] as const;

export type Surface = (typeof SURFACES)[number];
export type Unit = (typeof UNITS)[number];
export type Grain = (typeof GRAINS)[number];

/** Surface name -> SurfaceKey, matching the seeded rows in panel.DimSurface. */
export const SURFACE_KEYS: Readonly<Record<Surface, number>> = {
  GitHubCopilot: 1,
  M365Copilot: 2,
  CopilotStudio: 3,
  Foundry: 4,
};

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
const currency = z.string().length(3).toUpperCase();

/**
 * account-classes.json — which accounts are not people.
 *
 * A tenant's active-user list contains meeting rooms, printers and shared mailboxes alongside
 * staff, and no Microsoft report labels them as such. These rules classify them so the coverage
 * measure can report licensable people without quietly discarding the rest.
 *
 * `pattern` is a SQL `LIKE` pattern, matched case-insensitively under the database collation. It
 * is compared against the UPN or the display name, because neither alone is sufficient: a room
 * may be `room-*` with a display name like `Delta (8)`, while `Department Administration` has a
 * UPN indistinguishable from a person's.
 *
 * There is no `person` class. An account is a person when nothing claims otherwise, which keeps
 * the burden of proof on the assertion that something is *not* a person.
 */
export const AccountClassesConfig = z.object({
  rules: z
    .array(
      z.object({
        matchOn: z.enum(['upn', 'displayName']),
        pattern: z.string().min(1).max(200),
        class: z.enum(['room', 'device', 'service', 'shared']),
        /** Why this rule exists. Shown next to the excluded account, so the count is auditable. */
        reason: z.string().min(10).max(300),
      }),
    )
    .min(1),
});

export type AccountClassesConfig = z.infer<typeof AccountClassesConfig>;

/**
 * rates.json — what a unit of consumption costs, and how to reach euros from there.
 *
 * Rates are dated rather than scalar because they change and historical numbers must not move
 * when they do. PLAN.md flags this file as `[VOLATILE]` by design.
 */
export const RatesConfig = z.object({
  unitRates: z
    .array(
      z.object({
        surface: z.enum(SURFACES),
        unit: z.enum(UNITS),
        currency,
        ratePerUnit: z.number().nonnegative(),
        validFrom: isoDate,
        validTo: isoDate.nullable().optional(),
      }),
    )
    .min(1),
  /**
   * Amendment A2. Every non-EUR currency appearing in unitRates or in billed data needs a rate
   * here, or CostEur cannot be derived.
   */
  fxRates: z
    .array(
      z.object({
        currency,
        validFrom: isoDate,
        eurPer1: z.number().positive(),
      }),
    )
    .min(1),
  /**
   * Premium-request multipliers, used to attribute credits across models.
   *
   * GitHub meters credits per user per day and never per model, so a per-model euro figure has to
   * be modelled. The multiplier is what GitHub itself uses to turn a request into credits, which
   * makes it the defensible weight.
   *
   * Optional, and a model missing from this list falls back to 1.0 — but that fallback is recorded
   * rather than hidden, because with every multiplier at 1.0 the attribution degenerates into a
   * plain activity share, which assumes an expensive model costs the same as a cheap one.
   */
  modelMultipliers: z
    .array(
      z.object({
        model: z.string().min(1),
        multiplier: z.number().positive(),
        validFrom: isoDate,
      }),
    )
    .optional(),
});

export const CAPACITY_KINDS = ['prepaid_credits', 'premium_request_allowance_per_user'] as const;
export type CapacityKind = (typeof CAPACITY_KINDS)[number];

/**
 * budgets.json — monthly euro budget per surface plus purchased or allowed quantities.
 *
 * Both are synced into tables (`panel.DimBudget`, `panel.DimCapacity`) rather than read at request
 * time, because the KPI views that use them are SQL and a view cannot read a file. Computing
 * budget status in the API instead would put half of one measure in SQL and half in TypeScript.
 */
export const BudgetsConfig = z.object({
  monthly: z.array(
    z.object({
      surface: z.enum(SURFACES),
      budgetEur: z.number().positive(),
      warnAtPct: z.number().min(1).max(100).default(80),
    }),
  ),
  capacity: z
    .array(
      z.object({
        surface: z.enum(SURFACES),
        kind: z.enum(CAPACITY_KINDS),
        quantity: z.number().positive(),
        validFrom: isoDate,
      }),
    )
    .default([]),
});

/** alerts.json — which PLAN.md §5.10 rules are live, and where they go. */
export const AlertsConfig = z.object({
  channel: z.enum(['teams', 'email', 'none']).default('teams'),
  /**
   * Name of the env var holding the webhook URL — never the URL itself. A webhook URL is a
   * bearer credential: anyone holding it can post into the channel.
   */
  webhookEnvVar: z.string().default('AIGOV_TEAMS_WEBHOOK'),
  rules: z
    .object({
      collectorStale: z.boolean().default(true),
      budgetThreshold: z.boolean().default(true),
      premiumAllowance: z.boolean().default(true),
      studioPrepaidRunway: z.boolean().default(true),
      agentWithoutOwner: z.boolean().default(true),
      foundryAnomaly: z.boolean().default(true),
    })
    /* prefault, not default: an omitted `rules` block is fed through the schema as `{}` so each
       rule picks up its own default, rather than requiring a fully-specified fallback object. */
    .prefault({}),
});

export type RatesConfig = z.infer<typeof RatesConfig>;
export type BudgetsConfig = z.infer<typeof BudgetsConfig>;
export type AlertsConfig = z.infer<typeof AlertsConfig>;

/**
 * Parse a config file, failing loudly with the offending path.
 *
 * Config errors surface at startup rather than as a wrong number three pages into the panel,
 * which is the whole reason these are validated rather than cast.
 */
export function parseConfig<T extends z.ZodType>(
  schema: T,
  raw: unknown,
  source: string,
): z.infer<T> {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid config in ${source}:\n${issues}`);
  }
  return result.data;
}
