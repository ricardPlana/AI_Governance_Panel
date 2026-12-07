import { withRetry } from '../http/retry.js';
import { logger } from '../log.js';
import { getSecret, tryGetSecret } from './secrets.js';

/**
 * GitHub access, deliberately split across two tokens.
 *
 * Metrics and billing are separate credentials because GitHub will happily issue one classic PAT
 * that does both, and that token then reads org membership, Copilot usage *and* modifies billing.
 * The split is enforced here rather than documented in `.env.example`, because a comment does not
 * survive a hurried setup — this refuses to start.
 */

const BILLING_SCOPE = 'manage_billing:copilot';

/**
 * The API host.
 *
 * Defaults to github.com so the open-source path works unchanged, but GitHub Enterprise Cloud with
 * data residency serves its own: a tenant at `acme.ghe.com` answers on `api.acme.ghe.com`, and
 * pointing at github.com there fails in a confusing way — the token is simply unknown, which reads
 * as a bad PAT rather than a wrong host.
 */
const DEFAULT_API = 'https://api.github.com';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface GitHubContext {
  /**
   * Every organization holding Copilot seats.
   *
   * Copilot **Business** has no enterprise-level endpoints, so a multi-org estate is collected one
   * organization at a time — there is simply more than one. Token validation still happens once.
   */
  readonly orgs: readonly string[];
  readonly apiBase: string;
  /** Authenticated request using the fine-grained metrics token. */
  readonly metrics: (path: string, init?: RequestInit) => Promise<Response>;
  /** Authenticated request using the classic billing token. */
  readonly billing: (path: string, init?: RequestInit) => Promise<Response>;
}

/** Parse the `x-oauth-scopes` header. Fine-grained PATs omit it entirely. */
export function parseScopes(header: string | null): string[] {
  if (!header) return [];
  return header
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Reject credential configurations that defeat the split.
 *
 * A fine-grained PAT reports no scopes at all, so an empty metrics scope list is the expected,
 * healthy case — it means the token is fine-grained and cannot carry billing rights.
 */
export function assertTokenSeparation(
  metricsScopes: readonly string[],
  billingScopes: readonly string[],
  sameToken: boolean,
): void {
  if (sameToken) {
    throw new Error(
      'GitHub metrics and billing must use two different tokens. The same value is configured ' +
        'for AIGOV_GITHUB_METRICS_PAT and AIGOV_GITHUB_BILLING_PAT.',
    );
  }
  if (metricsScopes.includes(BILLING_SCOPE)) {
    throw new Error(
      `AIGOV_GITHUB_METRICS_PAT carries "${BILLING_SCOPE}". The metrics token must not be able ` +
        'to touch billing — use a fine-grained PAT with Copilot Business (read) and ' +
        'Administration (read) instead.',
    );
  }
  if (!billingScopes.includes(BILLING_SCOPE)) {
    throw new Error(
      `AIGOV_GITHUB_BILLING_PAT is missing "${BILLING_SCOPE}". Premium-request billing data ` +
        'requires a classic PAT with that scope.',
    );
  }
}

async function scopesOf(
  token: string,
  label: string,
  fetchImpl: FetchLike,
  apiBase: string,
): Promise<string[]> {
  const response = await fetchImpl(`${apiBase}/user`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    },
  });
  if (!response.ok) {
    throw new Error(`${label} rejected by GitHub (HTTP ${response.status}). Check the token.`);
  }
  return parseScopes(response.headers.get('x-oauth-scopes'));
}

/**
 * Validate both tokens and return authenticated request helpers.
 *
 * Costs two API calls at startup. That is a deliberate trade: discovering a mis-scoped token here
 * is cheap, whereas discovering it mid-collection leaves a half-written run to reason about.
 */
export async function connectGitHub(fetchImpl: FetchLike = fetch): Promise<GitHubContext> {
  // GitHub signals rate limits with 403, not 429 — see isRateLimited(). Wrapping here means every
  // call made through this context retries, including the scope checks below.
  const request0 = withRetry(fetchImpl, {
    onRetry: ({ attempt, delayMs, reason, status }) =>
      logger.warn('retrying GitHub request', { attempt, delayMs, reason, status }),
  });

  const [orgSetting, metricsPat, billingPat, apiSetting] = await Promise.all([
    getSecret('githubOrg'),
    getSecret('githubMetricsPat'),
    getSecret('githubBillingPat'),
    tryGetSecret('githubApiUrl'),
  ]);

  const apiBase = (apiSetting ?? DEFAULT_API).replace(/\/+$/, '');
  const orgs = orgSetting
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
  if (orgs.length === 0) {
    throw new Error('AIGOV_GITHUB_ORG is empty. Set one organization, or several comma-separated.');
  }

  const [metricsScopes, billingScopes] = await Promise.all([
    scopesOf(metricsPat, 'AIGOV_GITHUB_METRICS_PAT', request0, apiBase),
    scopesOf(billingPat, 'AIGOV_GITHUB_BILLING_PAT', request0, apiBase),
  ]);
  assertTokenSeparation(metricsScopes, billingScopes, metricsPat === billingPat);

  const request =
    (token: string) =>
    (path: string, init: RequestInit = {}) =>
      request0(path.startsWith('http') ? path : `${apiBase}${path}`, {
        ...init,
        headers: {
          ...init.headers,
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
        },
      });

  return { orgs, apiBase, metrics: request(metricsPat), billing: request(billingPat) };
}
