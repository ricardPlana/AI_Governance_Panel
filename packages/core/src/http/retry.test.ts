import { describe, expect, it, vi } from 'vitest';

import {
  backoffMs,
  fetchWithRetry,
  isRateLimited,
  isRetryableStatus,
  retryAfterMs,
  withRetry,
} from './retry.js';

const NOW = Date.parse('2026-08-16T12:00:00Z');

function res(status: number, headers: Record<string, string> = {}): Response {
  return new Response('', { status, headers });
}

describe('isRateLimited', () => {
  it('recognises a plain 429', () => {
    expect(isRateLimited(res(429))).toBe(true);
  });

  // GitHub returns 403 for both primary and secondary rate limits. A handler that only knows 429
  // treats a throttle as a permissions error and gives up — which looks exactly like a mis-scoped
  // token and sends you debugging the wrong thing.
  it('recognises GitHub primary rate limiting, which arrives as 403', () => {
    expect(isRateLimited(res(403, { 'x-ratelimit-remaining': '0' }))).toBe(true);
  });

  it('recognises a GitHub secondary rate limit', () => {
    expect(isRateLimited(res(403, { 'retry-after': '60' }))).toBe(true);
  });

  // Retrying a genuine permissions failure just delays the real error by a minute.
  it('does not treat a bare 403 as a rate limit', () => {
    expect(isRateLimited(res(403))).toBe(false);
    expect(isRateLimited(res(403, { 'x-ratelimit-remaining': '4999' }))).toBe(false);
  });

  it('does not treat 404 or 401 as retryable', () => {
    expect(isRetryableStatus(res(404))).toBe(false);
    expect(isRetryableStatus(res(401))).toBe(false);
  });

  it('treats transient server errors as retryable', () => {
    for (const status of [408, 500, 502, 503, 504]) {
      expect(isRetryableStatus(res(status)), `status ${status}`).toBe(true);
    }
  });
});

describe('retryAfterMs', () => {
  it('reads Retry-After in seconds', () => {
    expect(retryAfterMs(res(429, { 'retry-after': '30' }), NOW)).toBe(30_000);
  });

  it('reads Retry-After as an HTTP date', () => {
    expect(retryAfterMs(res(429, { 'retry-after': 'Sun, 16 Aug 2026 12:02:00 GMT' }), NOW)).toBe(
      120_000,
    );
  });

  // The only signal GitHub gives on a primary limit.
  it('falls back to x-ratelimit-reset as epoch seconds', () => {
    const reset = String(Math.floor(NOW / 1000) + 900);
    expect(retryAfterMs(res(403, { 'x-ratelimit-reset': reset }), NOW)).toBe(900_000);
  });

  it('never returns a negative wait for a reset already in the past', () => {
    const past = String(Math.floor(NOW / 1000) - 60);
    expect(retryAfterMs(res(429, { 'x-ratelimit-reset': past }), NOW)).toBe(0);
  });

  it('returns null when the server gave no advice', () => {
    expect(retryAfterMs(res(500), NOW)).toBeNull();
  });
});

describe('backoffMs', () => {
  it('grows with the attempt number and stays within the ceiling', () => {
    for (let attempt = 1; attempt <= 6; attempt++) {
      const delay = backoffMs(attempt, 1000, 30_000);
      expect(delay).toBeGreaterThanOrEqual(0);
      expect(delay).toBeLessThanOrEqual(30_000);
    }
  });

  // Collectors fan out across several resources at once; a deterministic backoff makes all of them
  // retry in the same instant, turning a throttle into a self-inflicted thundering herd.
  it('is jittered rather than fixed', () => {
    const samples = new Set(Array.from({ length: 30 }, () => backoffMs(4, 1000, 30_000)));
    expect(samples.size).toBeGreaterThan(1);
  });
});

describe('fetchWithRetry', () => {
  const noSleep = { sleep: async () => {}, now: () => NOW };

  it('returns a success without retrying', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res(200));
    const response = await fetchWithRetry(fetchImpl, '/x', undefined, noSleep);
    expect(response.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries a rate limit and succeeds', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(res(429, { 'retry-after': '1' }))
      .mockResolvedValueOnce(res(200));
    const response = await fetchWithRetry(fetchImpl, '/x', undefined, noSleep);
    expect(response.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('waits exactly as long as the server asked', async () => {
    const slept: number[] = [];
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(res(429, { 'retry-after': '7' }))
      .mockResolvedValueOnce(res(200));
    await fetchWithRetry(fetchImpl, '/x', undefined, {
      now: () => NOW,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    expect(slept).toEqual([7000]);
  });

  it('does not retry a non-retryable status', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res(404));
    const response = await fetchWithRetry(fetchImpl, '/x', undefined, noSleep);
    expect(response.status).toBe(404);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('gives up after maxAttempts and returns the last response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res(429, { 'retry-after': '1' }));
    const response = await fetchWithRetry(fetchImpl, '/x', undefined, {
      ...noSleep,
      maxAttempts: 3,
    });
    expect(response.status).toBe(429);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  // GitHub's primary limit resets on the hour, so Retry-After can legitimately ask for 45 minutes.
  // Sleeping that long inside a timer-triggered Function gets the invocation killed mid-write.
  it('refuses to honour a wait longer than the invocation can survive', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res(403, { 'retry-after': '2700' }));
    const response = await fetchWithRetry(fetchImpl, '/x', undefined, {
      ...noSleep,
      maxRetryAfterMs: 60_000,
    });
    expect(response.status).toBe(403);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries a network error and reports the reason', async () => {
    const attempts: string[] = [];
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce(res(200));
    const response = await fetchWithRetry(fetchImpl, '/x', undefined, {
      ...noSleep,
      onRetry: (info) => attempts.push(info.reason),
    });
    expect(response.status).toBe(200);
    expect(attempts).toEqual(['network-error']);
  });

  it('rethrows the underlying error when every attempt fails at the network level', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ENOTFOUND'));
    await expect(
      fetchWithRetry(fetchImpl, '/x', undefined, { ...noSleep, maxAttempts: 2 }),
    ).rejects.toThrow(/ENOTFOUND/);
  });

  it('reports rate-limited and server-error reasons distinctly', async () => {
    const reasons: string[] = [];
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(res(503))
      .mockResolvedValueOnce(res(429, { 'retry-after': '1' }))
      .mockResolvedValueOnce(res(200));
    await fetchWithRetry(fetchImpl, '/x', undefined, {
      ...noSleep,
      onRetry: (info) => reasons.push(info.reason),
    });
    expect(reasons).toEqual(['server-error', 'rate-limited']);
  });
});

describe('withRetry', () => {
  it('wraps a fetch implementation', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(res(500)).mockResolvedValueOnce(res(200));
    const wrapped = withRetry(fetchImpl, { sleep: async () => {}, now: () => NOW });
    expect((await wrapped('/x')).status).toBe(200);
  });
});
