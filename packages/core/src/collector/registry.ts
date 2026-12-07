import type { CollectorDescriptor } from './incremental.js';

/**
 * How each collector fetches incrementally.
 *
 * These values are dictated by what the source APIs actually support, documented in PLAN.md §2.
 * Two of the nine can do literal "since 10:00 today"; the rest are constrained by their source.
 * Where a collector cannot be incremental, the reason is recorded rather than left implicit — the
 * ops page (PLAN.md §5.8) surfaces it so nobody has to rediscover it from the code.
 */
export const COLLECTORS = {
  /** Truly incremental: Azure Monitor accepts an arbitrary `timespan`. */
  'foundry-metrics': {
    name: 'foundry-metrics',
    watermarkKind: 'timestamp',
    restatementLagDays: 0,
    initialBackfillDays: 30,
    maxWindowDays: 7,
    rationale: 'Azure Monitor accepts an arbitrary timespan; metrics are not restated.',
  },

  /** Truly incremental: Dataverse supports `$filter=createdon gt <watermark>`. */
  'studio-transcripts': {
    name: 'studio-transcripts',
    watermarkKind: 'timestamp',
    restatementLagDays: 0,
    initialBackfillDays: 30,
    maxWindowDays: 7,
    rationale: 'Dataverse filters on createdon; transcripts are immutable once written.',
  },

  /** Day-granular with a mandatory overlap: GitHub backfills recent days after first publishing. */
  /**
   * `organization-1-day`. Replaced `github-metrics`, whose endpoint now 404s.
   *
   * The backfill reaches a year rather than 28 days: the report family retains roughly 365 days,
   * verified by the endpoint answering 400 beyond that. The old 28-day figure came from the
   * retired aggregate API.
   */
  'github-org-day': {
    name: 'github-org-day',
    watermarkKind: 'date',
    restatementLagDays: 3,
    initialBackfillDays: 365,
    maxWindowDays: 31,
    rationale:
      'Reports lag 2-3 full UTC days and are completed retroactively, so the trailing 3 days are re-read every run. Retention is roughly 365 days.',
  },

  /** `users-1-day` — one NDJSON file per day, fetched per day because the endpoint is per day. */
  'github-users-day': {
    name: 'github-users-day',
    watermarkKind: 'date',
    restatementLagDays: 3,
    initialBackfillDays: 365,
    maxWindowDays: 31,
    rationale:
      'Per-user daily report, same 2-3 day publication lag. A day with no activity answers 204, which is not an error and not a zero row.',
  },

  /** Billed cost by SKU. Monthly granularity in the query, daily rows in the response. */
  'github-billing': {
    name: 'github-billing',
    watermarkKind: 'date',
    restatementLagDays: 5,
    initialBackfillDays: 90,
    maxWindowDays: 31,
    rationale:
      'Enterprise billing usage is revised as the month finalizes, so the trailing 5 days are re-read. Queried by year and month.',
  },

  /** Day-granular with a longer overlap: Azure revises costs as billing finalizes. */
  'foundry-cost': {
    name: 'foundry-cost',
    watermarkKind: 'date',
    restatementLagDays: 7,
    initialBackfillDays: 90,
    maxWindowDays: 30,
    rationale:
      'Cost Management restates recent days as billing finalizes; 7 days is a safe overlap for actual costs.',
  },

  /** Not incremental: the seats endpoint returns current state with no time filter. */
  'github-seats': {
    name: 'github-seats',
    watermarkKind: 'snapshot',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'The seats endpoint exposes no time filter. Full read each run (hundreds of rows), stored as a dated snapshot.',
  },

  'github-members': {
    name: 'github-members',
    watermarkKind: 'snapshot',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'Who holds an Enterprise Cloud seat. The member list has no history, so each run stores the day as a snapshot; billing only gives the seat count.',
  },

  /** Not incremental, but skippable: a rolling aggregate we only re-ingest when republished. */
  /**
   * The daily trend report. Keyed on the refresh date like the user detail, but it republishes the
   * whole 30-day window each time, so a single fetch restates every day in it.
   */
  'm365-trend': {
    name: 'm365-trend',
    watermarkKind: 'reportDate',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'getMicrosoft365CopilotUserCountTrend returns the whole period in one response, so the refresh date decides whether to fetch at all. Re-reading restates every day in the window, which RowKey makes safe.',
  },

  /** The whole tenant's product entitlement. Keyed on the report refresh date like the others. */
  /**
   * Cowork, from a manual export. Identified by content hash like the other CSV paths, because a
   * re-download of the same period is the common case and must be a no-op, not a duplicate load.
   */
  /** Teams collaboration volume — context for who a Copilot licence would reach furthest. */
  'm365-teams-activity': {
    name: 'm365-teams-activity',
    watermarkKind: 'reportDate',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'getTeamsUserActivityUserDetail is a snapshot with no since parameter, so the refresh date decides whether to fetch at all.',
  },

  'm365-cowork-csv': {
    name: 'm365-cowork-csv',
    watermarkKind: 'fileHash',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'Cowork has no API on Graph v1.0 or beta; the report exists only in the admin centre with an Export button. Fed by hand, keyed on the file hash.',
  },

  /**
   * Copilot interactions from the Purview audit log — per person, per day, per app, and the only
   * source for Cowork. Day-granular, and asynchronous: a search takes hours, so a run starts one
   * and a later run harvests it (see `panel.AuditQuery`).
   */
  'm365-copilot-audit': {
    name: 'm365-copilot-audit',
    watermarkKind: 'date',
    // Purview can take up to a day to make a record searchable, so the last day loaded is
    // searched again; the RowKey MERGE turns the overlap into a correction, not a duplicate.
    restatementLagDays: 1,
    // Audit (Standard) keeps 180 days, verified on this tenant: a 180-day search returned records
    // from its first day.
    initialBackfillDays: 180,
    maxWindowDays: 180,
    rationale:
      'Purview audit searches are asynchronous and take hours, so one run starts a search and a later run harvests it. Windows are whole UTC days; the last loaded day is searched again because records can take up to a day to appear.',
  },

  /**
   * Cowork projects and conversations from the same audit log: the file operations Cowork makes in
   * its project, task and session folders, which say who worked in which project and which
   * conversation, and tie both to the session the credits are reported for. A second search beside
   * the interactions one, with its own watermark.
   */
  'm365-cowork-projects': {
    name: 'm365-cowork-projects',
    watermarkKind: 'date',
    // As for the interactions: a record can take up to a day to become searchable.
    restatementLagDays: 1,
    initialBackfillDays: 180,
    maxWindowDays: 180,
    rationale:
      'A Purview audit search for the file operations Cowork makes, filtered by the name of the app. Asynchronous like the interactions search: one run starts it and a later run harvests it; the last loaded day is searched again. There are too many records to ask for six months at once, so a search covers a month at most and the first load takes a run per month.',
  },

  /**
   * Copilot Credits from the Copilot Cost Management Graph API (beta): per person and per service
   * per day, funding per month, and snapshots of the balance and the spending policies. Replaces the
   * manual export below, which stays for months the API cannot reach.
   */
  'm365-copilot-credits': {
    name: 'm365-copilot-credits',
    watermarkKind: 'date',
    // A day's figures settle over the following days, so the last three are read again; the
    // re-read replaces them rather than adding to them.
    restatementLagDays: 3,
    // The API documents no oldest date. Credits on this tenant start on 2026-06-30, and an empty
    // day costs two small requests, so the first run reaches comfortably past that.
    initialBackfillDays: 200,
    maxWindowDays: 31,
    rationale:
      'One completed UTC day per request, never today; the trailing three days are re-read because a day keeps settling after it closes. Balance and spending policies have no history in the API, so each run stores a snapshot.',
  },

  /**
   * Copilot Credits per session, from the same API: each person's day broken into the sessions
   * that spent it, with their times. The grain a breakdown by Cowork project starts from.
   */
  'm365-copilot-sessions': {
    name: 'm365-copilot-sessions',
    watermarkKind: 'date',
    // The same settling as the credits it breaks down.
    restatementLagDays: 3,
    // Sessions answered 120 days back when probed, and credits start on 2026-06-30. A day costs
    // one request plus one per person who used credits on it — about ten here.
    initialBackfillDays: 180,
    // The watermark is saved after each window, so a first run cut short resumes where it stopped.
    maxWindowDays: 14,
    rationale:
      'One request per person per completed UTC day, for the people the usage records of that day name. The trailing three days are re-read and replaced, as the credits are. Windows are two weeks so a long first run keeps what it has loaded.',
  },

  /**
   * Copilot Credits per person per month — the Cost Management "Users & groups" export, until the
   * Cost Management Graph API (beta) is consented. Keyed by month, so a closed month replaces the
   * month-to-date file loaded before it.
   */
  'm365-copilot-credits-csv': {
    name: 'm365-copilot-credits-csv',
    watermarkKind: 'fileHash',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'The admin centre export of per-person Copilot Credits, kept for a month the Cost Management API (m365-copilot-credits) has nothing for. One file per month; re-loading a month replaces it.',
  },

  'm365-app-detail': {
    name: 'm365-app-detail',
    watermarkKind: 'reportDate',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'getM365AppUserDetail is a rolling period with no since parameter, so the refresh date decides whether to fetch at all. Its per-app columns answer Yes/No over the period rather than carrying dates, so re-reading restates the whole window — which RowKey makes safe.',
  },

  'm365-tenant-products': {
    name: 'm365-tenant-products',
    watermarkKind: 'reportDate',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'getOffice365ActiveUserDetail is a snapshot of the whole tenant with no since parameter, so the refresh date decides whether to fetch at all.',
  },

  'm365-usage': {
    name: 'm365-usage',
    watermarkKind: 'reportDate',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      "getMicrosoft365CopilotUsageUserDetail takes period='D28' and no since parameter. We compare the report's refresh date and skip the entire fetch when it has not advanced.",
  },

  /** Manual files: skip anything already ingested, identified by content hash. */
  'github-premium-csv': {
    name: 'github-premium-csv',
    watermarkKind: 'fileHash',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'Premium-request consumption has no usable API on Business plans; the export is a manual CSV.',
  },

  /** Not incremental: the bot tables describe current state, and an agent deleted yesterday
      simply stops appearing. Every run reads the full inventory and stamps it with the run date,
      which is what makes "agents without an owner, over time" answerable at all. */
  'studio-inventory': {
    name: 'studio-inventory',
    watermarkKind: 'snapshot',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'The bot and botcomponent tables carry current state with no history. Full read each run, stored as a dated governance snapshot.',
  },

  /** Every Power Platform environment, and whether the collector could read its Dataverse. */
  'studio-environments': {
    name: 'studio-environments',
    watermarkKind: 'snapshot',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'The environment list is current state. Full read each run; it decides which Dataverse instances the inventory and transcript collectors visit.',
  },

  /** Tenant Copilot Credit capacity — a month-to-date running total, so a daily snapshot. */
  'studio-capacity': {
    name: 'studio-capacity',
    watermarkKind: 'snapshot',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'The licensing API reports entitlement and month-to-date consumption as of its last refresh, with no history. One snapshot per day builds the history.',
  },

  'studio-credits-csv': {
    name: 'studio-credits-csv',
    watermarkKind: 'fileHash',
    restatementLagDays: 0,
    initialBackfillDays: 0,
    maxWindowDays: 0,
    rationale:
      'Copilot Studio ships no consumption API at all; agent-level credits come from a manual PPAC download (monthly SOP in docs/setup.md).',
  },
} as const satisfies Record<string, CollectorDescriptor>;

export type CollectorName = keyof typeof COLLECTORS;
