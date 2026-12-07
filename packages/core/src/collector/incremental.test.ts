import { describe, expect, it } from 'vitest';

import {
  addUtcDays,
  advanceWatermark,
  planFetch,
  shouldIngestFile,
  shouldIngestReport,
  startOfUtcDay,
  type CollectorDescriptor,
  type CollectorState,
} from './incremental.js';
import { COLLECTORS } from './registry.js';

const NOW = new Date('2026-08-15T14:00:00.000Z');

function stateAt(watermark: string | null): CollectorState {
  return {
    collector: 'test',
    watermarkValue: watermark,
    lastRunUtc: null,
    lastSuccessUtc: null,
    lastRowsWritten: 0,
    lastError: null,
    consecutiveFailures: 0,
  };
}

describe('planFetch — truly incremental sources', () => {
  const d = COLLECTORS['foundry-metrics'];

  // This is the behaviour the panel is expected to have: ran yesterday at 10:00, run again now,
  // fetch only 10:00 yesterday -> now.
  it('fetches only from the watermark to now', () => {
    const plan = planFetch(d, stateAt('2026-08-14T10:00:00.000Z'), NOW);
    expect(plan.mode).toBe('incremental');
    if (plan.mode !== 'incremental') return;
    expect(plan.isBackfill).toBe(false);
    expect(plan.windows).toHaveLength(1);
    expect(plan.windows[0]?.from.toISOString()).toBe('2026-08-14T10:00:00.000Z');
    expect(plan.windows[0]?.to.toISOString()).toBe(NOW.toISOString());
  });

  it('applies no overlap when the source does not restate', () => {
    const plan = planFetch(d, stateAt('2026-08-15T13:00:00.000Z'), NOW);
    if (plan.mode !== 'incremental') throw new Error('expected incremental');
    // Exactly the last hour — not the last hour plus a safety margin.
    expect(plan.windows[0]?.from.toISOString()).toBe('2026-08-15T13:00:00.000Z');
  });

  it('backfills on a first ever run and flags it as such', () => {
    const plan = planFetch(d, null, NOW);
    if (plan.mode !== 'incremental') throw new Error('expected incremental');
    expect(plan.isBackfill).toBe(true);
    expect(plan.windows[0]?.from.toISOString()).toBe('2026-07-16T14:00:00.000Z');
  });

  it('splits a long backfill into maxWindowDays chunks rather than one huge request', () => {
    const plan = planFetch(d, null, NOW);
    if (plan.mode !== 'incremental') throw new Error('expected incremental');
    // 30 days of backfill at 7 days per window.
    expect(plan.windows).toHaveLength(5);
    // Chunks must tile the span with no gap between them.
    for (let i = 1; i < plan.windows.length; i++) {
      expect(plan.windows[i]?.from.toISOString()).toBe(plan.windows[i - 1]?.to.toISOString());
    }
    expect(plan.windows.at(-1)?.to.toISOString()).toBe(NOW.toISOString());
  });

  it('skips when the watermark is already current', () => {
    const plan = planFetch(d, stateAt(NOW.toISOString()), NOW);
    expect(plan.mode).toBe('skip');
  });
});

describe('planFetch — sources that restate recent data', () => {
  const d = COLLECTORS['github-org-day'];

  // GitHub publishes the last 2-3 days incomplete. A collector that only moved forward would
  // leave those days permanently wrong, so the overlap is correctness rather than waste.
  it('re-reads the trailing restatement window', () => {
    const plan = planFetch(d, stateAt('2026-08-14T00:00:00.000Z'), NOW);
    if (plan.mode !== 'incremental') throw new Error('expected incremental');
    expect(plan.windows[0]?.from.toISOString()).toBe('2026-08-11T00:00:00.000Z');
  });

  it('snaps windows to UTC day boundaries for day-granular sources', () => {
    const plan = planFetch(d, stateAt('2026-08-14T17:23:41.000Z'), NOW);
    if (plan.mode !== 'incremental') throw new Error('expected incremental');
    expect(plan.windows[0]?.from.toISOString()).toBe('2026-08-11T00:00:00.000Z');
    expect(plan.windows.at(-1)?.to.toISOString()).toBe('2026-08-15T00:00:00.000Z');
  });

  it('gives Cost Management a longer overlap than GitHub', () => {
    const cost = planFetch(COLLECTORS['foundry-cost'], stateAt('2026-08-14T00:00:00.000Z'), NOW);
    if (cost.mode !== 'incremental') throw new Error('expected incremental');
    expect(cost.windows[0]?.from.toISOString()).toBe('2026-08-07T00:00:00.000Z');
  });
});

describe('planFetch — sources that cannot be time-filtered', () => {
  it('reads seats in full every run', () => {
    expect(planFetch(COLLECTORS['github-seats'], stateAt('anything'), NOW).mode).toBe('snapshot');
  });

  it('probes the M365 rolling report rather than assuming a range', () => {
    const plan = planFetch(COLLECTORS['m365-usage'], stateAt('2026-08-14'), NOW);
    expect(plan.mode).toBe('probe');
    if (plan.mode !== 'probe') return;
    expect(plan.lastSeen).toBe('2026-08-14');
  });

  it('probes manual CSV collectors', () => {
    expect(planFetch(COLLECTORS['studio-credits-csv'], null, NOW).mode).toBe('probe');
  });
});

describe('advanceWatermark', () => {
  it('takes the first value when there is none', () => {
    expect(advanceWatermark(null, new Date('2026-08-15T00:00:00.000Z'))).toBe(
      '2026-08-15T00:00:00.000Z',
    );
  });

  it('moves forward', () => {
    expect(advanceWatermark('2026-08-14T00:00:00.000Z', '2026-08-15T00:00:00.000Z')).toBe(
      '2026-08-15T00:00:00.000Z',
    );
  });

  // A restated day or an out-of-order page must not drag the pointer backwards, or the next run
  // would re-read a span it has already fully absorbed.
  it('never moves backwards', () => {
    expect(advanceWatermark('2026-08-15T00:00:00.000Z', '2026-08-10T00:00:00.000Z')).toBe(
      '2026-08-15T00:00:00.000Z',
    );
  });
});

describe('probe helpers', () => {
  it('ingests an M365 report only when it has been republished', () => {
    expect(shouldIngestReport(stateAt('2026-08-14'), '2026-08-15')).toBe(true);
    expect(shouldIngestReport(stateAt('2026-08-15'), '2026-08-15')).toBe(false);
    expect(shouldIngestReport(null, '2026-08-15')).toBe(true);
  });

  it('ingests a manual file only once', () => {
    expect(shouldIngestFile(stateAt('abc123'), 'abc123')).toBe(false);
    expect(shouldIngestFile(stateAt('abc123'), 'def456')).toBe(true);
    expect(shouldIngestFile(null, 'abc123')).toBe(true);
  });
});

describe('UTC helpers', () => {
  it('truncates to the UTC day, not the local one', () => {
    expect(startOfUtcDay(new Date('2026-08-15T23:59:59.999Z')).toISOString()).toBe(
      '2026-08-15T00:00:00.000Z',
    );
  });

  it('adds days across a DST boundary without drift', () => {
    // 2026-03-29 is the European DST switch. UTC arithmetic must be unaffected by it.
    expect(addUtcDays(new Date('2026-03-28T12:00:00.000Z'), 2).toISOString()).toBe(
      '2026-03-30T12:00:00.000Z',
    );
  });
});

describe('registry', () => {
  it('gives every collector a rationale, so the ops page can explain its behaviour', () => {
    for (const d of Object.values(COLLECTORS) as CollectorDescriptor[]) {
      expect(d.rationale.length).toBeGreaterThan(20);
    }
  });

  it('only assigns a restatement lag to sources that actually restate', () => {
    expect(COLLECTORS['foundry-metrics'].restatementLagDays).toBe(0);
    expect(COLLECTORS['studio-transcripts'].restatementLagDays).toBe(0);
    expect(COLLECTORS['github-org-day'].restatementLagDays).toBeGreaterThan(0);
    expect(COLLECTORS['foundry-cost'].restatementLagDays).toBeGreaterThan(0);
  });
});
