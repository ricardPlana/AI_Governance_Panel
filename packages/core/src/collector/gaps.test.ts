/**
 * The pure half of gap retry. The persistence half is covered by the integration tier.
 */
import { describe, expect, it } from 'vitest';

import { RETRY_LIMIT, daysWithRetries } from './gaps.js';

describe('daysWithRetries', () => {
  it('adds owed days to the planned window', () => {
    expect(daysWithRetries(['2026-08-18', '2026-08-19'], ['2026-07-13'])).toEqual([
      '2026-07-13',
      '2026-08-18',
      '2026-08-19',
    ]);
  });

  it('fetches an old gap in chronological order rather than appending it', () => {
    // Appending would request July after August. The collector walks days in order because a
    // partial run must leave a prefix of the history loaded, not a hole in the middle of it.
    const days = daysWithRetries(['2026-08-19'], ['2026-07-13', '2026-08-01']);
    expect(days).toEqual([...days].sort());
  });

  it('requests a day once when it is both planned and owed', () => {
    // Harmless to the data — RowKey merges — but a double request would burn two attempts from the
    // retry budget in a single run.
    expect(daysWithRetries(['2026-08-18'], ['2026-08-18'])).toEqual(['2026-08-18']);
  });

  it('is a no-op when nothing is owed', () => {
    expect(daysWithRetries(['2026-08-18'], [])).toEqual(['2026-08-18']);
  });

  it('still retries when the plan itself is empty', () => {
    // A collector whose watermark is current has no planned days. An outstanding gap must still be
    // attempted, or a hole behind a current watermark would never be revisited — which is exactly
    // how 2026-07-13 survived until someone reset the watermark by hand.
    expect(daysWithRetries([], ['2026-07-13'])).toEqual(['2026-07-13']);
  });
});

describe('RETRY_LIMIT', () => {
  it('allows several nightly runs before giving up', () => {
    // The failure this exists for cleared within a day; a limit of 1 would not have caught it.
    expect(RETRY_LIMIT).toBeGreaterThanOrEqual(3);
  });
});
