/**
 * Retry and backoff for the four APIs this project reads.
 *
 * All of them throttle, and they disagree about how to say so:
 *
 *   * **Graph** and **Dataverse** return `429` with `Retry-After` in seconds.
 *   * **Azure ARM** returns `429`, sometimes with `Retry-After`, sometimes only with
 *     `x-ms-ratelimit-remaining-*` counters.
 *   * **GitHub** returns **403**, not 429, for both primary and secondary rate limits. A handler
 *     that only retries 429 treats a rate limit as a permissions error and gives up — which looks
 *     exactly like a mis-scoped token and sends you hunting the wrong problem.
 *
 * The server's own advice is always preferred over a computed backoff: it knows when the window
 * resets and guessing shorter simply burns the next attempt.
 */

export interface RetryOptions {
  /** Total attempts including the first. */
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  /**
   * Longest wait to honour before giving up.
   *
   * GitHub's primary rate limit resets on the hour, so `Retry-After` can legitimately ask for 45
   * minutes. Sleeping that long inside a timer-triggered Function means the host kills the
   * invocation mid-write; failing fast lets the next scheduled run retry from an intact watermark.
   */
  readonly maxRetryAfterMs?: number;
  /** Injectable so tests do not actually wait. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly onRetry?: (info: RetryAttempt) => void;
  /** Injectable clock, for deterministic `Retry-After` date parsing in tests. */
  readonly now?: () => number;
}

export interface RetryAttempt {
  readonly attempt: number;
  readonly delayMs: number;
  readonly reason: string;
  readonly status?: number;
}

const DEFAULTS = {
  maxAttempts: 5,
  baseDelayMs: 1_000,
  maxDelayMs: 60_000,
  maxRetryAfterMs: 5 * 60_000,
};

const RETRYABLE_SERVER_ERRORS = new Set([408, 500, 502, 503, 504]);

/**
 * Is this response a rate limit?
 *
 * The 403 branch is GitHub-specific and the reason this function exists. `x-ratelimit-remaining: 0`
 * means the primary limit; a bare `retry-after` on a 403 means a secondary limit. A 403 with
 * neither is a genuine authorization failure and must not be retried — retrying a permissions
 * error just delays the real error by a minute.
 */
export function isRateLimited(response: Response): boolean {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  return (
    response.headers.get('x-ratelimit-remaining') === '0' ||
    response.headers.get('retry-after') !== null
  );
}

export function isRetryableStatus(response: Response): boolean {
  return isRateLimited(response) || RETRYABLE_SERVER_ERRORS.has(response.status);
}

/**
 * How long the server asked us to wait, in milliseconds, or null if it did not say.
 *
 * `Retry-After` is either a number of seconds or an HTTP date. GitHub additionally exposes
 * `x-ratelimit-reset` as epoch seconds, which is the only signal on a primary limit.
 */
export function retryAfterMs(response: Response, now = Date.now()): number | null {
  const header = response.headers.get('retry-after');
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);

    const at = Date.parse(header);
    if (!Number.isNaN(at)) return Math.max(0, at - now);
  }

  const reset = response.headers.get('x-ratelimit-reset');
  if (reset) {
    const epochSeconds = Number(reset);
    if (Number.isFinite(epochSeconds)) return Math.max(0, epochSeconds * 1000 - now);
  }

  return null;
}

/**
 * Exponential backoff with full jitter.
 *
 * Jittered rather than fixed because the collectors fan out across several resources at once; a
 * deterministic backoff makes every one of them retry in the same instant, which is how a
 * throttle becomes a self-inflicted thundering herd.
 */
export function backoffMs(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
  return Math.round(Math.random() * ceiling);
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Perform a request, retrying rate limits and transient server errors.
 *
 * Non-retryable responses are returned as-is rather than thrown: the caller decides what a 404
 * means, and several collectors treat one as "not published yet" rather than as a failure.
 */
export async function fetchWithRetry(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  url: string,
  init: RequestInit | undefined,
  options: RetryOptions = {},
): Promise<Response> {
  const maxAttempts = options.maxAttempts ?? DEFAULTS.maxAttempts;
  const baseDelayMs = options.baseDelayMs ?? DEFAULTS.baseDelayMs;
  const maxDelayMs = options.maxDelayMs ?? DEFAULTS.maxDelayMs;
  const maxRetryAfterMs = options.maxRetryAfterMs ?? DEFAULTS.maxRetryAfterMs;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let response: Response;
    try {
      response = await fetchImpl(url, init);
    } catch (error) {
      // Network-level failures (DNS, reset connections) are transient often enough to be worth
      // one more try, but there is no response to read advice from.
      lastError = error;
      if (attempt === maxAttempts) break;
      const delayMs = backoffMs(attempt, baseDelayMs, maxDelayMs);
      options.onRetry?.({ attempt, delayMs, reason: 'network-error' });
      await sleep(delayMs);
      continue;
    }

    if (!isRetryableStatus(response) || attempt === maxAttempts) return response;

    const advised = retryAfterMs(response, now());
    if (advised !== null && advised > maxRetryAfterMs) {
      // Honouring this would outlive the invocation. Returning the throttled response lets the
      // collector fail cleanly with its watermark intact, so the next run resumes the same window.
      return response;
    }

    const delayMs = advised ?? backoffMs(attempt, baseDelayMs, maxDelayMs);
    options.onRetry?.({
      attempt,
      delayMs,
      status: response.status,
      reason: isRateLimited(response) ? 'rate-limited' : 'server-error',
    });
    await sleep(delayMs);
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Request to ${url} failed after ${maxAttempts} attempts.`);
}

/** Wrap a fetch implementation so every call through it retries. */
export function withRetry(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  options: RetryOptions = {},
): (url: string, init?: RequestInit) => Promise<Response> {
  return (url, init) => fetchWithRetry(fetchImpl, url, init, options);
}
