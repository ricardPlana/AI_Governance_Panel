import {
  COLLECTORS,
  createLogger,
  FACT_ADOPTION,
  FACT_CONSUMPTION,
  FACT_GITHUB_MEMBER,
  FACT_LICENSE,
  FACT_USAGE_DETAIL,
  daysWithRetries,
  outstandingGaps,
  planFetch,
  recordGap,
  resolveGap,
  readCollectorState,
  recordFailure,
  recordSuccess,
  shouldIngestFile,
  upsertPrincipals,
  writeFacts,
  type CollectorDescriptor,
  type GitHubContext,
  type PrincipalInput,
} from '@aigov/core';

import { orgDayAdoptionFacts, type OrgDayRow } from './orgDay.js';
import {
  principalsFromUsersDay,
  usageDetailFacts,
  usersDayAdoptionFacts,
  usersDayCreditFacts,
  type UsersDayRow,
} from './usersDay.js';
import { billingFacts, type UsageItem } from './billingUsage.js';
import { parseNdjson } from './ndjson.js';
import { fileHash, parsePremiumCsv, premiumFacts } from './premiumCsv.js';
import { memberFacts, parseMembers } from './members.js';
import { GITHUB_SURFACE_KEY, licenseFacts, parseSeats } from './seats.js';
import type { CopilotSeat, OrgMember, SeatsPage } from './types.js';

export interface CollectResult {
  readonly collector: string;
  readonly rowsWritten: number;
  readonly skipped: string | null;
}

/** `Date` -> `YYYY-MM-DD` in UTC, the form the GitHub query parameters take. */
function isoDay(d: Date): string {
  return d.toISOString().split('T')[0] ?? '';
}

/**
 * Run a collector with uniform state handling.
 *
 * Facts commit before the watermark advances. If the process dies between the two, the next run
 * re-reads a window it has already stored, which the RowKey MERGE absorbs harmlessly — whereas the
 * reverse ordering would skip that data permanently.
 */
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
 * Seats — a full read every run.
 *
 * The endpoint exposes no time filter, so there is nothing to be incremental about. It is also
 * paginated, and the page walk matters: stopping at the first page would silently under-report the
 * seat count, which feeds the §5.2 idle-licence cost directly.
 */
export async function collectSeats(github: GitHubContext, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['github-seats'];

  return withState(descriptor, async () => {
    let rowsWritten = 0;

    // Copilot Business has no enterprise-level seats endpoint, so a multi-org estate is walked one
    // organization at a time. Each seat row carries its org, because one person holding a seat in
    // two organizations is two billable seats.
    for (const org of github.orgs) {
      const seats: CopilotSeat[] = [];
      for (let page = 1; ; page++) {
        const response = await github.metrics(
          `/orgs/${org}/copilot/billing/seats?per_page=100&page=${page}`,
        );
        if (!response.ok) {
          throw new Error(`Copilot seats request failed for ${org} (HTTP ${response.status}).`);
        }
        const body = (await response.json()) as SeatsPage;
        seats.push(...body.seats);
        if (body.seats.length < 100) break;
      }

      const parsed = parseSeats(seats, now, org);
      const keys = await upsertPrincipals(
        GITHUB_SURFACE_KEY,
        await withProfileEmails(github, parsed.principals),
      );
      rowsWritten += await writeFacts(FACT_LICENSE, licenseFacts(parsed, keys, now));
    }

    return { rowsWritten, loadedThrough: now };
  });
}

/**
 * GitHub Enterprise Cloud seat holders — the organization member list, a full read every run.
 *
 * Billing says how many Enterprise seats were paid for; this says whose they are, so a seat whose
 * holder no longer has Copilot (or never did) can be found. Read with the metrics token, which
 * carries `read:org`; the billing token is answered with an empty list.
 *
 * Two walks per organization: everyone, then `role=admin` to mark the owners. Paginated like the
 * seats endpoint, and for the same reason — stopping at page one would under-count seats.
 */
export async function collectMembers(github: GitHubContext, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['github-members'];

  return withState(descriptor, async () => {
    let rowsWritten = 0;

    const walk = async (path: string): Promise<OrgMember[]> => {
      const out: OrgMember[] = [];
      for (let page = 1; ; page++) {
        const response = await github.metrics(`${path}&per_page=100&page=${page}`);
        if (!response.ok) {
          throw new Error(`Organization members request failed (HTTP ${response.status}).`);
        }
        const body = (await response.json()) as OrgMember[];
        out.push(...body);
        if (body.length < 100) break;
      }
      return out;
    };

    for (const org of github.orgs) {
      const members = await walk(`/orgs/${org}/members?filter=all`);
      const admins = await walk(`/orgs/${org}/members?role=admin`);
      const parsed = parseMembers(members, new Set(admins.map((a) => a.id)), now, org);
      const keys = await upsertPrincipals(
        GITHUB_SURFACE_KEY,
        await withProfileEmails(github, parsed.principals),
      );
      rowsWritten += await writeFacts(FACT_GITHUB_MEMBER, memberFacts(parsed, keys, now));
    }

    return { rowsWritten, loadedThrough: now };
  });
}

/**
 * Download one day of a report.
 *
 * Returns `null` for **204**, which the endpoint uses for "this report is valid, nobody worked
 * that day" — weekends, mostly. It is not an error and it is not a zero row: writing zeros for it
 * would invent troughs in every trend line, and treating it as a failure would fail every Monday.
 *
 * `404` means the day has not been published yet, which is expected because the window
 * deliberately reaches into the 2-3 day publication lag.
 *
 * The response carries `download_links` — an array of pre-signed, short-lived URLs — so the
 * download happens immediately rather than being queued. They are already authenticated; sending
 * the PAT along with them would leak it to the storage host.
 */
async function fetchReport(github: GitHubContext, path: string): Promise<string | null> {
  const links = await reportLinks(github, path);
  if (links === null) return null;

  const parts: string[] = [];
  for (const [index, link] of links.entries()) {
    let download = await fetch(link);

    // The links are pre-signed with a short expiry, and a backfill walks hundreds of days in one
    // run — so a link handed out at the start of a batch can be stale by the time it is used. The
    // signature is the only thing that went bad, so ask for a fresh one rather than failing the
    // day and leaving a hole in the history.
    if (download.status === 403) {
      const refreshed = await reportLinks(github, path);
      const replacement = refreshed?.[index];
      if (replacement) download = await fetch(replacement);
    }

    if (!download.ok) {
      const detail = (await download.text()).replace(/\s+/g, ' ').slice(0, 160);
      throw new Error(`Report download failed for ${path} (HTTP ${download.status}). ${detail}`);
    }
    parts.push(await download.text());
  }
  return parts.join('\n');
}

/** Report metadata: the signed links, or null when the day holds nothing to download. */
async function reportLinks(github: GitHubContext, path: string): Promise<string[] | null> {
  const meta = await github.metrics(path);
  if (meta.status === 204 || meta.status === 404) return null;
  if (!meta.ok) throw new Error(`Report metadata failed for ${path} (HTTP ${meta.status}).`);

  const { download_links: links } = (await meta.json()) as { download_links?: string[] };
  return links && links.length > 0 ? links : null;
}

/**
 * Pause between days.
 *
 * A year-long backfill is hundreds of requests to the report host in a few minutes, which is what
 * trips its firewall. Spacing them costs a minute over a backfill and nothing at all on the
 * nightly four-day window.
 */
const logger = createLogger({ surface: 'github' });

const DAY_PAUSE_MS = 120;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Every day in the planned windows, as `YYYY-MM-DD`. */
function daysOf(windows: readonly { from: Date; to: Date }[]): string[] {
  const days: string[] = [];
  for (const window of windows) {
    for (let d = new Date(window.from); d < window.to; d = new Date(d.getTime() + 86_400_000)) {
      days.push(isoDay(d));
    }
  }
  return days;
}

/**
 * `organization-1-day` — tenant-grain daily rollup.
 *
 * Replaces the old `collectMetrics`, whose endpoint returns 404 on this host. These rows carry no
 * principal; the per-person rows for the same days come from `collectUsersDay`, and `Grain` is
 * what stops a distinct-user measure counting both.
 */
export async function collectOrgDay(github: GitHubContext, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['github-org-day'];

  return withState(descriptor, async (state) => {
    const plan = planFetch(descriptor, state, now);
    if (plan.mode === 'skip') return { rowsWritten: 0, loadedThrough: null, skipped: plan.reason };
    if (plan.mode !== 'incremental') {
      throw new Error(`Unexpected fetch mode "${plan.mode}" for ${descriptor.name}`);
    }

    let rowsWritten = 0;
    for (const org of github.orgs) {
      for (const day of daysOf(plan.windows)) {
        const text = await fetchReport(
          github,
          `/orgs/${org}/copilot/metrics/reports/organization-1-day?day=${day}`,
        );
        if (text === null) continue;

        const rows = parseNdjson<OrgDayRow>(text);
        rowsWritten += await writeFacts(FACT_ADOPTION, orgDayAdoptionFacts(rows, org, now));
      }
    }

    return { rowsWritten, loadedThrough: now };
  });
}

/**
 * `users-1-day` — the per-person report, and the richest source in the project.
 *
 * Writes three things from one download: the adoption row per person-day, the credit consumption
 * that eventually becomes billable, and the flattened model/language/feature/IDE breakdowns.
 */
export async function collectUsersDay(github: GitHubContext, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['github-users-day'];

  return withState(descriptor, async (state) => {
    const plan = planFetch(descriptor, state, now);
    if (plan.mode === 'skip') return { rowsWritten: 0, loadedThrough: null, skipped: plan.reason };
    if (plan.mode !== 'incremental') {
      throw new Error(`Unexpected fetch mode "${plan.mode}" for ${descriptor.name}`);
    }

    let rowsWritten = 0;
    // Days whose file the report host refuses to serve. Observed on at least one partition whose
    // neighbours download fine, so it is a property of that file rather than of the request.
    //
    // Throwing here stalled the collector permanently: the watermark is deliberately left intact
    // on failure so the window is retried, which meant every subsequent run re-walked the history
    // and died on the same day, and no later day was ever loaded. Recording the gap and moving on
    // is the only option that makes progress — but it must be loud, because a silently skipped
    // day is indistinguishable from a quiet one.
    //
    // Loud is no longer enough on its own. The gap is now persisted, so the next run re-requests
    // it: 2026-07-13 failed to a firewall block that had cleared by the following night, and was
    // recovered only because someone noticed a credit discrepancy and reset a watermark by
    // hand. See packages/core/src/collector/gaps.ts and migration 0013.
    const unavailable: string[] = [];

    // What this collector still owes, from previous runs. Requested alongside the planned window
    // and in date order, so an old hole is filled before the current days rather than after them.
    const owed = await outstandingGaps(descriptor.name);
    const owedByOrg = new Map<string, string[]>();
    for (const gap of owed) {
      const [org, day] = gap.gapKey.split('/');
      if (!org || !day) continue;
      owedByOrg.set(org, [...(owedByOrg.get(org) ?? []), day]);
    }
    if (owed.length > 0) {
      logger.info('retrying days a previous run could not load', {
        collector: descriptor.name,
        days: owed.length,
      });
    }

    for (const org of github.orgs) {
      for (const day of daysWithRetries(daysOf(plan.windows), owedByOrg.get(org) ?? [])) {
        const gapKey = `${org}/${day}`;
        await sleep(DAY_PAUSE_MS);
        let text: string | null;
        try {
          text = await fetchReport(
            github,
            `/orgs/${org}/copilot/metrics/reports/users-1-day?day=${day}`,
          );
        } catch (error) {
          unavailable.push(gapKey);
          await recordGap(descriptor.name, gapKey, day, error);
          logger.error('report unavailable, leaving a gap in the history', {
            collector: descriptor.name,
            org,
            day,
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
        // Resolved on any answer the host was willing to give, including the 204 that means nobody
        // worked that day. The gap was "we could not ask"; a definitive "nothing there" closes it
        // just as well as rows do, and leaving it open would retry a weekend forever.
        await resolveGap(descriptor.name, gapKey);
        if (text === null) continue;

        const rows = parseNdjson<UsersDayRow>(text);
        const keys = await upsertPrincipals(GITHUB_SURFACE_KEY, principalsFromUsersDay(rows));
        rowsWritten += await writeFacts(FACT_ADOPTION, usersDayAdoptionFacts(rows, keys, org, now));
        rowsWritten += await writeFacts(
          FACT_CONSUMPTION,
          usersDayCreditFacts(rows, keys, org, now),
        );
        rowsWritten += await writeFacts(FACT_USAGE_DETAIL, usageDetailFacts(rows, keys, org, now));
      }
    }

    return {
      rowsWritten,
      loadedThrough: now,
      ...(unavailable.length > 0
        ? {
            skipped:
              `${unavailable.length} day(s) the report host would not serve, recorded for retry: ` +
              `${unavailable.slice(0, 10).join(', ')}${unavailable.length > 10 ? ', ...' : ''}`,
          }
        : {}),
    };
  });
}

/**
 * Billed cost by SKU, from the **enterprise** billing usage endpoint.
 *
 * Enterprise-scoped and billing-token-only: `/organizations/{org}/settings/billing/usage` is 404,
 * and the `read:org` token is refused here. The enterprise slug is derived from the API host,
 * which is `api.<slug>.ghe.com` on a data-residency tenant.
 */
export async function collectBilling(github: GitHubContext, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['github-billing'];

  return withState(descriptor, async (state) => {
    const plan = planFetch(descriptor, state, now);
    if (plan.mode === 'skip') return { rowsWritten: 0, loadedThrough: null, skipped: plan.reason };
    if (plan.mode !== 'incremental') {
      throw new Error(`Unexpected fetch mode "${plan.mode}" for ${descriptor.name}`);
    }

    const enterprise = enterpriseSlug(github.apiBase);
    if (enterprise === null) {
      return {
        rowsWritten: 0,
        loadedThrough: null,
        skipped: `Cannot derive an enterprise slug from ${github.apiBase}; billing is enterprise-scoped only.`,
      };
    }

    // Distinct year/month pairs touched by the window: the endpoint is queried by month even
    // though it answers with daily rows.
    const months = new Set<string>();
    for (const day of daysOf(plan.windows)) months.add(day.slice(0, 7));

    let rowsWritten = 0;
    for (const month of months) {
      const [year, m] = month.split('-');
      const response = await github.billing(
        `/enterprises/${enterprise}/settings/billing/usage?year=${year}&month=${Number(m)}`,
      );
      if (!response.ok) {
        throw new Error(`Billing usage failed for ${month} (HTTP ${response.status}).`);
      }

      const { usageItems } = (await response.json()) as { usageItems?: UsageItem[] };
      rowsWritten += await writeFacts(
        FACT_CONSUMPTION,
        billingFacts(usageItems ?? [], github.orgs[0] ?? '', now),
      );
    }

    return { rowsWritten, loadedThrough: now };
  });
}

/**
 * Attach each seat holder's profile email, which is the only thing linking a GitHub account to a
 * person on another surface.
 *
 * Nothing in the Copilot payloads bridges the identity namespaces: the seats endpoint returns a
 * login and a numeric id, and Microsoft 365 returns a UPN. The SAML mapping that would be
 * authoritative needs a `read:enterprise` token, and the SCIM route is refused outright. The
 * profile email is what remains, and on this tenant every seat has one on the corporate domain.
 *
 * It is **user-editable** — anyone holding a seat can type a colleague's address — so it is stored
 * as `ClaimedEmail`, never as `Upn`. `vw_PersonIdentity` links on a claim only when it names a
 * directory address and no other account claims the same one; anything else stays its own person.
 * A wrong merge attributes one person's spend to another, which is worse than showing two rows.
 *
 * One request per seat holder, which is tens of calls on a tenant this size.
 */
async function withProfileEmails(
  github: GitHubContext,
  principals: readonly PrincipalInput[],
): Promise<PrincipalInput[]> {
  const out: PrincipalInput[] = [];

  for (const principal of principals) {
    const login = principal.displayName;
    if (!login) {
      out.push(principal);
      continue;
    }

    const response = await github.metrics(`/users/${encodeURIComponent(login)}`);
    if (!response.ok) {
      // A profile that cannot be read is a missing link, not a failed collection — the seat and
      // its licence row are still correct without it.
      logger.warn('could not read a profile for identity linking', {
        collector: 'github-seats',
        status: response.status,
      });
      out.push(principal);
      continue;
    }

    const { email } = (await response.json()) as { email?: string | null };
    out.push(
      typeof email === 'string' && email.includes('@')
        ? { ...principal, claimedEmail: email.trim().toLowerCase() }
        : principal,
    );
  }

  return out;
}

/**
 * `api.<slug>.ghe.com` -> `<slug>`.
 *
 * Returns null for `api.github.com`, which has no enterprise scope to address.
 */
export function enterpriseSlug(apiBase: string): string | null {
  const match = /^https:\/\/api\.([^.]+)\.ghe\.com$/.exec(apiBase.replace(/\/+$/, ''));
  return match?.[1] ?? null;
}

/**
 * Premium-request CSV, ingested from a manual export.
 *
 * Identified by content hash rather than filename, so re-exporting the same period under a
 * different name is a no-op and an unchanged file is never ingested twice.
 */
export async function ingestPremiumCsv(text: string, now: Date): Promise<CollectResult> {
  const descriptor = COLLECTORS['github-premium-csv'];

  return withState(descriptor, async (state) => {
    const hash = fileHash(text);
    if (!shouldIngestFile(state, hash)) {
      return { rowsWritten: 0, loadedThrough: null, skipped: 'file already ingested' };
    }

    const rows = parsePremiumCsv(text);
    const keys = await upsertPrincipals(
      GITHUB_SURFACE_KEY,
      rows.map((r) => ({ principalId: r.principalId, displayName: r.login })),
    );
    const rowsWritten = await writeFacts(FACT_CONSUMPTION, premiumFacts(rows, keys, now));

    return { rowsWritten, loadedThrough: hash };
  });
}
