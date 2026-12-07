/**
 * The KPI catalogue.
 *
 * Every §5 measure is defined once, as a SQL view. This registry is the *index* of those views —
 * it adds no arithmetic. Its job is to say, for each measure, which view holds it, which page it
 * belongs to, whether it exposes named individuals, and how to order it deterministically.
 *
 * A CI test asserts this registry and `db/views/` agree in both directions, so a view added
 * without an entry (or an entry pointing at a view nobody wrote) fails the build rather than
 * appearing as a mysteriously absent tile.
 *
 * `scope` is load-bearing rather than descriptive: `personal` measures name individuals, and the
 * API refuses them to the `Panel.Exec` role. Marking a measure `aggregate` when it names people
 * is how a role boundary silently stops meaning anything, so the flag is declared here — next to
 * the view — rather than inferred at the route layer.
 */

export type KpiPage =
  | 'overview'
  | 'license'
  | 'github'
  | 'm365'
  | 'cowork'
  | 'clients'
  | 'studio'
  | 'foundry'
  | 'governance'
  | 'ops';

export type KpiScope = 'aggregate' | 'personal';

export interface KpiDefinition {
  readonly view: string;
  readonly page: KpiPage;
  /**
   * Whether this measure is exported as an MCP tool at M13. Defaults to true.
   *
   * The API keeps every route — the web app needs them and the OpenAPI document is the contract,
   * so hiding routes there would misdocument it. What is curated is the *agent* surface: Copilot
   * Studio recommends 25-30 tools, and past that an agent chooses badly. Per-person measures are
   * the first to drop, which is also the right privacy default for a conversational surface.
   */
  readonly mcp?: boolean;
  readonly scope: KpiScope;
  /** Plain-language meaning, surfaced in docs and in the generated OpenAPI description. */
  readonly description: string;
  /** True when the view exposes a `Date` column a caller may narrow. */
  readonly dateRange: boolean;
  /** Deterministic ordering, so two calls with the same data return the same sequence. */
  readonly orderBy: string;
}

export const KPIS = {
  // §5.0 Summary — the landing page (db/views/070_summary.sql)
  headlineMtd: {
    view: 'vw_Kpi_HeadlineMtd',
    page: 'overview',
    scope: 'aggregate',
    description:
      'Tenant month-to-date spend against the same days of last month (comparable surfaces only), the month-end forecast against the budget of measured surfaces, and seats in use.',
    dateRange: false,
    orderBy: 'MtdEur',
  },
  spendBurnup: {
    view: 'vw_Kpi_SpendBurnup',
    page: 'overview',
    scope: 'aggregate',
    description:
      'Cumulative spend per day of the current month, its linear forecast, last month aligned by day, and the budget of measured surfaces.',
    dateRange: false,
    orderBy: 'DayOfMonth',
    // A chart series, not a question an agent answers.
    mcp: false,
  },
  spendMonthly: {
    view: 'vw_Kpi_SpendMonthly',
    page: 'overview',
    scope: 'aggregate',
    description:
      'Total spend per month over the last twelve, with how many surfaces had cost, so a newly collected surface is not read as growth.',
    dateRange: false,
    orderBy: '[Month]',
    mcp: false,
  },
  costPerActiveUser: {
    view: 'vw_Kpi_CostPerActiveUser',
    page: 'overview',
    scope: 'aggregate',
    description:
      'Cost per active user per surface over the last 28 days and the 28 before. Never blended across surfaces, which cannot always link one person.',
    dateRange: false,
    orderBy: 'SurfaceName',
  },
  adoptionFunnel: {
    view: 'vw_Kpi_AdoptionFunnel',
    page: 'overview',
    scope: 'aggregate',
    description:
      'Per surface: seated users, active in 28 days, and habitual (active in at least three of the last four weeks).',
    dateRange: false,
    orderBy: 'SurfaceName',
  },
  attentionQueue: {
    view: 'vw_Kpi_AttentionQueue',
    page: 'overview',
    scope: 'aggregate',
    description:
      'What needs doing, counted: idle seats with their yearly cost, zombie and unowned agents, cost anomalies, unreadable environments, unhealthy collectors and unpriced consumption. NULL count means the check could not run.',
    dateRange: false,
    orderBy: 'SortOrder',
  },

  productSummary: {
    view: 'vw_Kpi_ProductSummary',
    page: 'overview',
    scope: 'aggregate',
    description:
      "One row per product: month-to-date spend against last month and budget, consumption in the product's own unit, seats, active users in 28 days, and how fresh its data is.",
    dateRange: false,
    orderBy: 'SurfaceName',
    // A composition of totalCostMtd, budgetStatus and adoptionFunnel for the landing table; the
    // agent already has those, and the tool budget is full.
    mcp: false,
  },

  // §5.1 Overview
  totalCostDaily: {
    view: 'vw_Kpi_TotalCostDaily',
    page: 'overview',
    scope: 'aggregate',
    description: 'Total AI cost in euros per surface per day, metered consumption plus licences.',
    dateRange: true,
    orderBy: '[Date], SurfaceName',
  },
  totalCostMtd: {
    view: 'vw_Kpi_TotalCostMtd',
    page: 'overview',
    scope: 'aggregate',
    description:
      'Month-to-date spend per surface with the same elapsed days of the prior month, for a fair MoM comparison.',
    dateRange: false,
    orderBy: 'SurfaceName',
  },
  monthEndForecast: {
    view: 'vw_Kpi_MonthEndForecast',
    page: 'overview',
    scope: 'aggregate',
    description:
      'Linear month-end projection: MTD spend divided by elapsed days, times days in month.',
    dateRange: false,
    orderBy: 'SurfaceName',
    // Superseded for the agent by headlineMtd, which carries the tenant forecast against budget.
    mcp: false,
  },
  budgetStatus: {
    view: 'vw_Kpi_BudgetStatus',
    page: 'overview',
    scope: 'aggregate',
    description: 'Month-to-date spend against the configured budget, with a RAG status.',
    dateRange: false,
    orderBy: 'SurfaceName',
  },
  activeRatio28d: {
    view: 'vw_Kpi_ActiveRatio28d',
    page: 'overview',
    scope: 'aggregate',
    description:
      'Active principals over seated principals in 28 days, per surface. Never blended across surfaces.',
    dateRange: false,
    orderBy: 'SurfaceName',
    // Superseded for the agent by adoptionFunnel, which carries the same ratio plus habitual use.
    mcp: false,
  },

  // §5.2 Licence efficiency
  idleSeats: {
    view: 'vw_Kpi_IdleSeats',
    page: 'license',
    scope: 'personal',
    description: 'Every assigned seat with its last activity date and idle flag.',
    dateRange: false,
    orderBy: 'SurfaceName, DaysSinceActivity DESC',
  },
  idleSeatCost: {
    view: 'vw_Kpi_IdleSeatCost',
    page: 'license',
    scope: 'aggregate',
    description: 'Idle seat count and the monthly euro cost of leaving them assigned.',
    dateRange: false,
    orderBy: 'SurfaceName',
  },
  copilotCoverage: {
    view: 'vw_Kpi_CopilotCoverage',
    page: 'license',
    scope: 'personal',
    description:
      'Every account in the tenant with the Copilot products it holds and its Microsoft 365 activity. ActiveWithoutCopilot counts every such account; LicenceCandidate counts only the ones that are people this tenant could licence, with AccountClass and ClassReason accounting for the difference.',
    dateRange: false,
    orderBy: 'LicenceCandidate DESC, ActiveWithoutCopilot DESC, DaysSinceActivity',
    mcp: false,
  },
  m365AppFootprint: {
    view: 'vw_Kpi_M365AppFootprint',
    page: 'license',
    scope: 'personal',
    description:
      "Which Office applications each person opened in the last 30 days, against the Copilot products they hold. Footprint is 'unmeasured' when the person is absent from the app report altogether, which is not the same as opening nothing.",
    dateRange: false,
    orderBy: 'Footprint, Upn',
    mcp: false,
  },
  tenantProducts: {
    view: 'vw_Kpi_TenantProducts',
    page: 'license',
    scope: 'aggregate',
    description:
      'Every product assigned in the tenant and how many people hold it, flagging Copilot products and trials.',
    dateRange: false,
    orderBy: 'Holders DESC',
  },
  personLicences: {
    view: 'vw_Kpi_PersonLicences',
    page: 'license',
    scope: 'personal',
    description:
      'Every AI licence each person holds, across surfaces, with last activity and its traffic-light band. People are linked by email where one is known and never merged on a resemblance.',
    dateRange: false,
    orderBy: 'PersonMonthlyEur DESC, PersonId, SurfaceName',
    mcp: false,
  },
  reclaimCandidates: {
    view: 'vw_Kpi_ReclaimCandidates',
    page: 'license',
    scope: 'personal',
    description: 'Named individuals holding a seat with no activity in 28 days.',
    dateRange: false,
    orderBy: 'DaysSinceActivity DESC',
  },

  // §5.3 GitHub Copilot
  githubEngagementDaily: {
    view: 'vw_Kpi_GitHubEngagementDaily',
    page: 'github',
    scope: 'aggregate',
    description: 'Daily active and engaged users, suggestions, acceptances and chats.',
    dateRange: true,
    orderBy: '[Date]',
  },
  githubAcceptanceRate28d: {
    view: 'vw_Kpi_GitHubAcceptanceRate28d',
    page: 'github',
    scope: 'aggregate',
    description:
      'Acceptance rate over 28 days, computed as total acceptances over total suggestions rather than a mean of daily rates.',
    dateRange: false,
    orderBy: 'AcceptanceRate DESC',
  },
  githubBreakdown28d: {
    view: 'vw_Kpi_GitHubBreakdown28d',
    page: 'github',
    scope: 'aggregate',
    description:
      'Activity by language, model, IDE and feature over 28 days. Never sum across dimensions — they describe the same interactions.',
    dateRange: false,
    orderBy: 'Dimension, Generations DESC',
    mcp: false,
  },
  unpricedConsumption: {
    view: 'vw_Kpi_UnpricedConsumption',
    page: 'ops',
    scope: 'aggregate',
    description:
      'Consumption that could not be converted to euros, and why. Spend missing from the totals reads as no spend at all.',
    dateRange: false,
    orderBy: 'SurfaceName, Unit',
    mcp: false,
  },
  githubCostPerDeveloper: {
    view: 'vw_Kpi_GitHubCostPerDeveloper',
    page: 'github',
    scope: 'aggregate',
    description:
      'Monthly GitHub cost per developer, reported twice: Copilot only (the marginal cost of the Copilot decision) and fully loaded (Copilot plus the Enterprise Cloud seat it requires).',
    dateRange: false,
    orderBy: 'MonthStart',
  },
  githubCreditAllowance: {
    view: 'vw_Kpi_GitHubCreditAllowance',
    page: 'github',
    scope: 'aggregate',
    description:
      'Monthly credit burn against the included allowance, showing how much the plan absorbed and what was charged as overage.',
    dateRange: false,
    orderBy: 'MonthStart',
  },
  githubSeatHolders: {
    view: 'vw_Kpi_GitHubSeatHolders',
    page: 'github',
    // Names each seat holder.
    scope: 'personal',
    description:
      'Per GitHub Enterprise Cloud seat holder: whether they also hold Copilot, when they last used it, a review status, and what their seats cost a month.',
    dateRange: false,
    orderBy: 'ReviewOrder, PersonName',
    mcp: false,
  },
  githubSeatSummary: {
    view: 'vw_Kpi_GitHubSeatSummary',
    page: 'github',
    scope: 'aggregate',
    description:
      'Enterprise Cloud seats listed against seats billed, split by Copilot status, with the monthly cost of the seats under review.',
    dateRange: false,
    orderBy: 'MembersAsOf',
    mcp: false,
  },
  githubIdleSeatWaste: {
    view: 'vw_Kpi_GitHubIdleSeatWaste',
    page: 'license',
    scope: 'aggregate',
    description:
      'Assigned seats with no activity in 28 days, priced at both the Copilot-only and fully loaded monthly rate.',
    dateRange: false,
    orderBy: 'SeatsIdle28d DESC',
  },
  githubUnitEconomics: {
    view: 'vw_Kpi_GitHubUnitEconomics',
    page: 'github',
    scope: 'aggregate',
    description:
      'Cost per 1,000 accepted lines over 28 days, at both the Copilot-only and fully loaded rate.',
    dateRange: false,
    orderBy: 'CopilotEur28d DESC',
  },
  githubCostBySku: {
    view: 'vw_Kpi_GitHubCostBySku',
    page: 'github',
    scope: 'aggregate',
    description:
      'Billed GitHub spend per day by SKU, with the gross and discounted amounts that reveal allowance coverage.',
    dateRange: true,
    orderBy: '[Date], Sku',
    mcp: false,
  },
  githubUsageByUserModel: {
    view: 'vw_Kpi_GitHubUsageByUserModel',
    page: 'github',
    scope: 'personal',
    description:
      'Per-person, per-model activity with modelled credit attribution. Additive across date, person and model; derive acceptance rate from summed components, never by averaging rows.',
    dateRange: true,
    orderBy: '[Date], PrincipalId, Model',
    mcp: false,
  },
  githubModelMix28d: {
    view: 'vw_Kpi_GitHubModelMix28d',
    page: 'github',
    scope: 'aggregate',
    description: 'Model mix over 28 days with an acceptance rate per model.',
    dateRange: false,
    orderBy: 'Generations DESC',
  },
  githubAdoptionPhase: {
    view: 'vw_Kpi_GitHubAdoptionPhase',
    page: 'github',
    scope: 'aggregate',
    description: "GitHub's own adoption cohort per principal, most recent classification.",
    dateRange: false,
    orderBy: 'AdoptionPhaseNumber',
    mcp: false,
  },
  githubIdeCompliance: {
    view: 'vw_Kpi_GitHubIdeCompliance',
    page: 'governance',
    scope: 'personal',
    description: 'Copilot plugin and IDE version per person, flagged against the newest seen.',
    dateRange: false,
    orderBy: 'IsOutdated DESC, PrincipalId',
    mcp: false,
  },
  githubCreditBurn: {
    view: 'vw_Kpi_GitHubCreditBurn',
    page: 'github',
    scope: 'personal',
    description: 'Copilot credits consumed per person over 28 days, and the cost that implies.',
    dateRange: false,
    orderBy: 'Credits28d DESC',
    mcp: false,
  },
  githubPremiumUsage: {
    view: 'vw_Kpi_GitHubPremiumUsage',
    page: 'github',
    scope: 'personal',
    description:
      'Premium-request consumption per user against the monthly allowance, with overage.',
    dateRange: false,
    orderBy: 'RequestsMtd DESC',
  },

  // §5.4 M365 Copilot
  m365AppAdoption: {
    view: 'vw_Kpi_M365AppAdoption',
    page: 'm365',
    scope: 'aggregate',
    description:
      'Reach per Copilot application: how many licensed users touched it at least once in the window, versus the busiest single day. The two differ greatly and neither is called simply active.',
    dateRange: false,
    orderBy: 'UsersInWindow DESC',
  },
  m365AdoptionDaily: {
    view: 'vw_Kpi_M365AdoptionDaily',
    page: 'm365',
    scope: 'aggregate',
    description: 'Daily licensed and active users per Copilot application over the report window.',
    dateRange: true,
    orderBy: '[Date], App',
    mcp: false,
  },
  m365UserApps: {
    view: 'vw_Kpi_M365UserApps',
    page: 'm365',
    scope: 'personal',
    description:
      'Which Copilot applications each person has used and how recently. Graph publishes no per-user volume for this surface, so recency is the measure available.',
    dateRange: false,
    orderBy: 'AppsUsed DESC, PrincipalId, App',
    mcp: false,
  },
  /** Superseded for agent use by m365AppAdoption, which reports the same reach with its basis. */
  m365ActiveByApp: {
    mcp: false,
    view: 'vw_Kpi_M365ActiveByApp',
    page: 'm365',
    scope: 'aggregate',
    description: 'Active users per Office application in the most recent report.',
    dateRange: false,
    orderBy: 'ActiveUsers DESC',
  },
  /**
   * Prompt volume is not published for this tenant — the v2 report carries no prompt-count
   * columns at all — so the measure returns nothing and is kept off the agent surface rather than
   * offered as a tool that always answers empty.
   */
  m365PromptVolume: {
    mcp: false,
    view: 'vw_Kpi_M365PromptVolume',
    page: 'm365',
    scope: 'aggregate',
    description: 'Prompt volume and prompts per active user, with the pseudonymized user count.',
    dateRange: false,
    orderBy: 'ReportDate DESC',
  },
  m365HabitCohort: {
    view: 'vw_Kpi_M365HabitCohort',
    page: 'm365',
    scope: 'aggregate',
    description: 'How many of the last four weekly snapshots each user was active in.',
    dateRange: false,
    orderBy: 'WeeksActive DESC',
  },

  // §5.5 Copilot Studio
  studioAgentUsage30d: {
    view: 'vw_Kpi_StudioAgentUsage30d',
    page: 'studio',
    scope: 'aggregate',
    description:
      'Credits, sessions and credits-per-session per agent over 30 days. Null ratio when an agent had no sessions; null sessions when its environment could not be read.',
    dateRange: false,
    orderBy: 'Credits30d DESC',
  },
  studioPrepaidRunway: {
    view: 'vw_Kpi_StudioPrepaidRunway',
    page: 'studio',
    scope: 'aggregate',
    description:
      'Remaining prepaid credits over 28-day average burn, with a projected exhaustion date.',
    dateRange: false,
    orderBy: 'RunwayDays',
    // Superseded for the agent by studioCreditCapacity, which reads the licensing API rather
    // than configured capacity and a manually imported burn.
    mcp: false,
  },
  studioEnvironments: {
    view: 'vw_Kpi_StudioEnvironments',
    page: 'studio',
    scope: 'aggregate',
    description:
      'Every Power Platform environment, whether the collector could read it, and its custom and Microsoft-installed agents, sessions and credits over 30 days. Unknown, not zero, where access was refused.',
    dateRange: false,
    orderBy: 'SortGroup, Credits30d DESC, CustomAgents DESC, DisplayName, EnvironmentId',
    // Fifty rows of reference data for a person to scan, not a question an agent answers.
    mcp: false,
  },
  studioCreditCapacity: {
    view: 'vw_Kpi_StudioCreditCapacity',
    page: 'studio',
    scope: 'aggregate',
    description:
      "The tenant's monthly Copilot Credit entitlement against month-to-date consumption, with a month-end projection, from the Power Platform licensing API.",
    dateRange: false,
    orderBy: 'SnapshotDate DESC',
  },

  // §5.6 Azure AI Foundry
  foundryDeploymentDaily: {
    view: 'vw_Kpi_FoundryDeploymentDaily',
    page: 'foundry',
    scope: 'aggregate',
    description: 'Tokens in and out and billed euros per deployment per day.',
    dateRange: true,
    orderBy: '[Date], Deployment',
  },
  foundryCostPerMillionTokens: {
    view: 'vw_Kpi_FoundryCostPerMillionTokens',
    page: 'foundry',
    scope: 'aggregate',
    description: 'Euros per million tokens per deployment over 30 days.',
    dateRange: false,
    orderBy: 'EurPerMillionTokens DESC',
  },
  foundryAnomaly: {
    view: 'vw_Kpi_FoundryAnomaly',
    page: 'foundry',
    scope: 'aggregate',
    description:
      'Days more than three standard deviations above the 28-day mean, excluding the day under test from its own baseline.',
    dateRange: false,
    orderBy: '[Date] DESC, Deployment',
  },

  // §5.7 Governance & inventory
  agentInventory: {
    view: 'vw_Kpi_AgentInventory',
    page: 'governance',
    scope: 'aggregate',
    description:
      'Agent counts per source and surface, with owner and environment-class gaps. Read per source, never blended.',
    dateRange: false,
    orderBy: 'Source, SurfaceName',
    // Superseded for the agent by governanceIndex.
    mcp: false,
  },
  agentsWithoutOwner: {
    view: 'vw_Kpi_AgentsWithoutOwner',
    page: 'governance',
    scope: 'aggregate',
    description: 'Agents with no owner, and how long they have been unowned.',
    dateRange: false,
    orderBy: 'DaysUnowned DESC',
  },
  zombieAgents: {
    view: 'vw_Kpi_ZombieAgents',
    page: 'governance',
    scope: 'aggregate',
    description: 'Agents consuming credits with zero sessions in 30 days, and the euros wasted.',
    dateRange: false,
    orderBy: 'WastedEur30d DESC',
  },
  dataCoverage: {
    view: 'vw_Kpi_DataCoverage',
    page: 'governance',
    scope: 'aggregate',
    description:
      'Per-surface collector health and freshness. GitHub is allowed 72 hours because its metrics genuinely lag.',
    dateRange: false,
    orderBy: 'SurfaceName',
    // Superseded for the agent by dataFreshness, which adds how far behind each surface is.
    mcp: false,
  },

  agentLifecycle: {
    view: 'vw_Kpi_AgentLifecycle',
    page: 'governance',
    // Names each agent's owner.
    scope: 'personal',
    description:
      'Every agent built in the tenant with its lifecycle stage (active, zombie, idle, or unknown where its environment is unreadable), owner, credits and sessions over 30 days, ranked by risk.',
    dateRange: false,
    orderBy: 'RiskRank, Credits30d DESC, AgentName, AgentId',
    mcp: false,
  },
  governanceIndex: {
    view: 'vw_Kpi_GovernanceIndex',
    page: 'governance',
    scope: 'aggregate',
    description:
      'Agents by lifecycle stage, the share owned and active among agents whose state is known, and how many environments the collector can read.',
    dateRange: false,
    orderBy: 'CustomAgents',
  },

  // §5.8 Ops & data quality
  dataFreshness: {
    view: 'vw_Kpi_DataFreshness',
    page: 'ops',
    scope: 'aggregate',
    description:
      'Per surface: the newest day with data, days behind, collector health, the age of the last manual import, and environment coverage for Copilot Studio.',
    dateRange: false,
    orderBy: 'SurfaceName',
  },
  collectorHealth: {
    view: 'vw_Kpi_CollectorHealth',
    page: 'ops',
    scope: 'aggregate',
    description:
      "Per-collector watermark, last success, failure count, gap counts and status. Status is 'incomplete' when the collector runs cleanly over a history it has stopped trying to fill.",
    dateRange: false,
    orderBy: 'Status, Collector',
    // Per-collector operations detail; dataFreshness answers the question an agent gets asked.
    mcp: false,
  },
  collectionGaps: {
    view: 'vw_Kpi_CollectionGaps',
    page: 'ops',
    scope: 'aggregate',
    description:
      'Every day a collector could not load, how many times it has been re-requested, and whether it is still being retried, exhausted or resolved.',
    dateRange: false,
    orderBy: 'GapStatus, Collector, GapDate',
    // Not a tool: the agent surface is capped at 30 and this is the drill-down. collectorHealth is
    // already exposed and now carries OutstandingGaps, ExhaustedGaps and an 'incomplete' status, so
    // an agent can still tell that the history has holes — it just cannot enumerate them.
    mcp: false,
  },
  ingestVolume: {
    view: 'vw_Kpi_IngestVolume',
    page: 'ops',
    scope: 'aggregate',
    description: 'Rows per fact table per day, so an ingest that silently halves becomes visible.',
    dateRange: true,
    orderBy: '[Date] DESC, FactTable',
    // A chart series for operators, not a question an agent answers.
    mcp: false,
  },

  // Copilot Cowork, from the Purview audit log (db/views/080_cowork.sql). Not exported to the
  // agent yet: its tool budget is full, and Cowork questions would displace established ones.
  coworkHeadline: {
    view: 'vw_Kpi_CoworkHeadline',
    page: 'cowork',
    scope: 'aggregate',
    description:
      'Cowork in the last 30 days of loaded audit data against the 30 before: people, tasks (distinct threads), prompts, person-days, tasks per person, and the share of M365 Copilot seats using it.',
    dateRange: false,
    orderBy: 'DataThrough',
    mcp: false,
  },
  coworkMonthly: {
    view: 'vw_Kpi_CoworkMonthly',
    page: 'cowork',
    scope: 'aggregate',
    description:
      'Cowork per month: people, tasks, prompts, interactions and person-days. The current month is flagged partial.',
    dateRange: false,
    orderBy: '[Month]',
    mcp: false,
  },
  coworkPeople: {
    view: 'vw_Kpi_CoworkPeople',
    page: 'cowork',
    // Names each person.
    scope: 'personal',
    description:
      'Per person: Cowork tasks, prompts and active days in the last 30 days, totals over the history held, first and last activity, and whether they hold an M365 Copilot licence.',
    dateRange: false,
    orderBy: 'Tasks30d DESC, TasksTotal DESC, PrincipalId',
    mcp: false,
  },
  coworkTools30d: {
    view: 'vw_Kpi_CoworkTools30d',
    page: 'cowork',
    scope: 'aggregate',
    description:
      'The tools Cowork used in the last 30 days of loaded data: calls and how many people used each.',
    dateRange: false,
    orderBy: 'Calls DESC, Tool',
    mcp: false,
  },
  copilotCreditsMonthly: {
    view: 'vw_Kpi_CopilotCreditsMonthly',
    page: 'cowork',
    scope: 'aggregate',
    description:
      'Copilot Credits per month across usage-billed Copilot services (Cowork and others): people with credits, credits, sessions, credits per session and per active person, and the share of the spending policy monthly limit used. From the Cost Management API, or the manual export for a month the API lacks; the running month is flagged mtd.',
    dateRange: false,
    orderBy: '[Month]',
    mcp: false,
  },
  copilotCreditsPeople: {
    view: 'vw_Kpi_CopilotCreditsPeople',
    page: 'cowork',
    // Names each person.
    scope: 'personal',
    description:
      'Per person: Copilot Credits in the newest month against the month before, the last 30 days, sessions, credits per session, and the share of their per-person limit used when the policy sets one.',
    dateRange: false,
    orderBy: 'Credits DESC, PrincipalId',
    mcp: false,
  },
  copilotCreditBudget: {
    view: 'vw_Kpi_CopilotCreditBudget',
    page: 'cowork',
    scope: 'aggregate',
    description:
      'The running month of Copilot Credits against the spending policy limit and the prepaid balance: credits used, the 14-day daily pace, the month-end projection, the day the limit would be reached, prepaid credit left and when it runs out, euros where a rate is set, and an ok / warning / critical status with its reason.',
    dateRange: false,
    orderBy: '[Month]',
    // Off for now: the agent surface is capped at 30 tools (openapi.test.ts), and choosing what
    // to drop for it is a product decision.
    mcp: false,
  },
  copilotCreditBurnup: {
    view: 'vw_Kpi_CopilotCreditBurnup',
    page: 'cowork',
    scope: 'aggregate',
    description:
      'The running month of Copilot Credits day by day: cumulative credits so far, the projection to month end at the 14-day pace, last month aligned by day, and the spending policy limit.',
    dateRange: false,
    orderBy: '[Date]',
    mcp: false,
  },
  copilotCreditsDaily: {
    view: 'vw_Kpi_CopilotCreditsDaily',
    page: 'cowork',
    scope: 'aggregate',
    description:
      'Copilot Credits per day across everyone, with the number of people and sessions behind them — the pace the budget projection is built on.',
    dateRange: false,
    orderBy: '[Date]',
    mcp: false,
  },
  copilotCreditsByService: {
    view: 'vw_Kpi_CopilotCreditsByService',
    page: 'cowork',
    scope: 'aggregate',
    description:
      'Copilot Credits per month by the service that consumed them (Cowork and any other credit-billed Copilot service); the running month is flagged partial. Overage is not attributed to a service, so this is the mix, not the total.',
    dateRange: false,
    orderBy: '[Month], Service',
    mcp: false,
  },
  copilotCreditFunding: {
    view: 'vw_Kpi_CopilotCreditFunding',
    page: 'cowork',
    scope: 'aggregate',
    description:
      'Copilot Credits per month by funding class — prepaid, overage, pay-as-you-go, non-billable — with euros where a rate is configured. Overage and pay-as-you-go are billed on top of what was prepaid.',
    dateRange: false,
    orderBy: '[Month], FundingClass',
    mcp: false,
  },
  copilotCreditSpikes: {
    view: 'vw_Kpi_CopilotCreditSpikes',
    page: 'cowork',
    // Names each person.
    scope: 'personal',
    description:
      'People whose Copilot Credits jumped in the last seven days loaded: a day of 2,000 credits or more at five times their average day over the previous 28, or a first day of use that large.',
    dateRange: false,
    orderBy: '[Date] DESC, Credits DESC, PrincipalId',
    mcp: false,
  },

  // Cowork credits by client (project) and GAP (conversation), db/views/087_cowork_clients.sql.
  // Not exported to the agent: its tool budget is full (openapi.test.ts).
  coworkAttribution: {
    view: 'vw_Kpi_CoworkAttribution',
    page: 'clients',
    scope: 'aggregate',
    description:
      'Per calendar month, quarter and year: Copilot Credits from the total down to the part that reached a Cowork client and a GAP, with what fell out at each step and why (no session, before Cowork kept folders, outside any project, several clients at once, no GAP), people who worked in a project of those whose work could be read, and euros where a rate is set.',
    dateRange: false,
    orderBy: 'PeriodKind, PeriodStart',
    mcp: false,
  },
  coworkClients: {
    view: 'vw_Kpi_CoworkClients',
    page: 'clients',
    scope: 'aggregate',
    description:
      'Per period and Cowork client (a project, named for the client): credits and their share of all session credits, credits with no GAP, people, people in more than one GAP, conversations, credits per conversation, GAPs, the largest GAP and its share, and euros where a rate is set.',
    dateRange: false,
    orderBy: 'PeriodKind, PeriodStart, Credits DESC, ClientKey',
    mcp: false,
  },
  coworkClientGaps: {
    view: 'vw_Kpi_CoworkClientGaps',
    page: 'clients',
    scope: 'aggregate',
    description:
      "Per period, Cowork client and GAP (a conversation whose title names GAP<n>): credits, share of the client, people, conversations, credits per conversation and last activity. A NULL GAP is the client's conversations with none.",
    dateRange: false,
    orderBy: 'PeriodKind, PeriodStart, ClientKey, Credits DESC, GapNumber',
    mcp: false,
  },
  coworkClientGapWeekly: {
    view: 'vw_Kpi_CoworkClientGapWeekly',
    page: 'clients',
    scope: 'aggregate',
    description:
      'Copilot Credits per week (Monday to Sunday) by Cowork client and GAP, with the conversations behind them, from the week Cowork began writing folders.',
    dateRange: false,
    orderBy: 'WeekStart, ClientKey, GapNumber',
    mcp: false,
  },
  coworkProjectWeekly: {
    view: 'vw_Kpi_CoworkProjectWeekly',
    page: 'clients',
    scope: 'aggregate',
    description:
      'Per week: Cowork conversations and credits, and the share of each that happened inside a project — how far the one-project-per-client convention has been adopted.',
    dateRange: false,
    orderBy: 'WeekStart',
    mcp: false,
  },
  coworkClientPeople: {
    view: 'vw_Kpi_CoworkClientPeople',
    page: 'clients',
    // Names each person.
    scope: 'personal',
    description:
      'Per period, Cowork client and person: the GAPs they worked on, credits, credits with no GAP, conversations and last activity.',
    dateRange: false,
    orderBy: 'PeriodKind, PeriodStart, ClientKey, Credits DESC, PrincipalId',
    mcp: false,
  },
  coworkConversations: {
    view: 'vw_Kpi_CoworkConversations',
    page: 'clients',
    // Names each person.
    scope: 'personal',
    description:
      'Per period and Cowork conversation: the person, its client and GAP or why it has none, when it ran, its credits in the period and in all. Nothing of a title is kept but its GAP.',
    dateRange: false,
    orderBy: 'PeriodKind, PeriodStart, Credits DESC, SessionHash',
    mcp: false,
  },
  coworkAttributionPeople: {
    view: 'vw_Kpi_CoworkAttributionPeople',
    page: 'clients',
    // Names each person.
    scope: 'personal',
    description:
      'Per period and person: Cowork credits that reached a client and a GAP, credits outside any client, credits in a client with no GAP, and the main reason — where to start helping people follow the one-project-per-client, GAP-in-the-title convention.',
    dateRange: false,
    orderBy: 'PeriodKind, PeriodStart, ToImproveCredits DESC, PrincipalId',
    mcp: false,
  },

  // Copilot Studio use from the Purview audit log (db/views/065_studio_audit.sql).
  studioAgentActivity: {
    view: 'vw_Kpi_StudioAgentActivity',
    page: 'studio',
    scope: 'aggregate',
    description:
      'Per Copilot Studio agent seen in the audit log, in any environment: interactions, people and conversations in 30 days and over the history held, and an estimate of the credits this month, apportioned from the tenant total by interactions.',
    dateRange: false,
    orderBy: 'Interactions30d DESC, InteractionsTotal DESC, AppIdentity',
    mcp: false,
  },
  studioEnvironmentActivity: {
    view: 'vw_Kpi_StudioEnvironmentActivity',
    page: 'studio',
    scope: 'aggregate',
    description:
      'Per Power Platform environment, from the audit log: agents used, interactions, people and conversations in 30 days, including environments whose Dataverse the collector cannot read, with estimated credits this month.',
    dateRange: false,
    orderBy: 'Interactions30d DESC, InteractionsTotal DESC, EnvironmentId',
    mcp: false,
  },
} as const satisfies Record<string, KpiDefinition>;

export type KpiName = keyof typeof KPIS;

export const KPI_NAMES = Object.keys(KPIS) as KpiName[];

/** KPIs a given role may read. `Panel.Exec` never sees a measure that names individuals. */
export function kpisForScope(includePersonal: boolean): KpiName[] {
  return KPI_NAMES.filter((name) => includePersonal || KPIS[name].scope === 'aggregate');
}
