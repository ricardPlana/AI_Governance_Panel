/**
 * Gap persistence and the retry lifecycle, against a real SQL Server.
 *
 * The behaviour being pinned is the one that was missing: a day the host refused must survive the
 * run that hit it, be offered to the next run, and stop being offered once it loads — while never
 * disappearing from view when the retries run out. See migration 0013.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { closePool, query } from '../db/client.js';
import { RETRY_LIMIT, exhaustedGaps, outstandingGaps, recordGap, resolveGap } from './gaps.js';

const COLLECTOR = 'test-gaps';

async function reset(): Promise<void> {
  await query(`DELETE FROM panel.CollectorGap WHERE Collector = @c`, { c: COLLECTOR });
}

beforeEach(reset);

afterAll(async () => {
  await reset();
  await closePool();
});

describe('recording a gap', () => {
  it('survives the run that hit it', async () => {
    await recordGap(COLLECTOR, 'org/2026-07-13', '2026-07-13', new Error('403 from the WAF'));

    const owed = await outstandingGaps(COLLECTOR);
    expect(owed).toHaveLength(1);
    expect(owed[0]?.gapKey).toBe('org/2026-07-13');
    expect(owed[0]?.gapDate).toBe('2026-07-13');
    expect(owed[0]?.attempts).toBe(1);
    expect(owed[0]?.lastError).toContain('WAF');
  });

  it('counts repeated failures of the same day as one gap', async () => {
    // Two rows for one day would double the retry budget and misreport how flaky the day is.
    for (let i = 0; i < 3; i++) {
      await recordGap(COLLECTOR, 'org/2026-07-13', '2026-07-13', new Error('still refused'));
    }

    const owed = await outstandingGaps(COLLECTOR);
    expect(owed).toHaveLength(1);
    expect(owed[0]?.attempts).toBe(3);
  });

  it('orders the oldest gap first', async () => {
    await recordGap(COLLECTOR, 'org/2026-08-01', '2026-08-01', new Error('x'));
    await recordGap(COLLECTOR, 'org/2026-07-13', '2026-07-13', new Error('x'));

    expect((await outstandingGaps(COLLECTOR)).map((g) => g.gapDate)).toEqual([
      '2026-07-13',
      '2026-08-01',
    ]);
  });

  it("keeps one collector's gaps out of another's retry list", async () => {
    await recordGap(COLLECTOR, 'org/2026-07-13', '2026-07-13', new Error('x'));
    expect(await outstandingGaps('some-other-collector')).toHaveLength(0);
  });
});

describe('resolving a gap', () => {
  it('stops it being offered for retry', async () => {
    await recordGap(COLLECTOR, 'org/2026-07-13', '2026-07-13', new Error('x'));
    await resolveGap(COLLECTOR, 'org/2026-07-13');

    expect(await outstandingGaps(COLLECTOR)).toHaveLength(0);
  });

  it('keeps the row, so a flaky day still has a history', async () => {
    await recordGap(COLLECTOR, 'org/2026-07-13', '2026-07-13', new Error('x'));
    await resolveGap(COLLECTOR, 'org/2026-07-13');

    const rows = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM panel.CollectorGap
       WHERE Collector = @c AND ResolvedUtc IS NOT NULL`,
      { c: COLLECTOR },
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('is harmless for a day that was never a gap', async () => {
    // The collector resolves every day it loads rather than tracking which came from the retry
    // list, because getting that bookkeeping wrong leaves a closed gap open forever.
    await expect(resolveGap(COLLECTOR, 'org/2026-08-19')).resolves.toBeUndefined();
  });

  it('reopens when a previously resolved day fails again', async () => {
    await recordGap(COLLECTOR, 'org/2026-07-13', '2026-07-13', new Error('x'));
    await resolveGap(COLLECTOR, 'org/2026-07-13');
    await recordGap(COLLECTOR, 'org/2026-07-13', '2026-07-13', new Error('refused again'));

    const owed = await outstandingGaps(COLLECTOR);
    expect(owed).toHaveLength(1);
    // The count carries across, so a repeatedly flaky day is distinguishable from a fresh one.
    expect(owed[0]?.attempts).toBe(2);
  });
});

describe('running out of retries', () => {
  const exhaust = async (): Promise<void> => {
    for (let i = 0; i < RETRY_LIMIT; i++) {
      await recordGap(COLLECTOR, 'org/2026-07-13', '2026-07-13', new Error('refused'));
    }
  };

  it('stops re-requesting a day that will not load', async () => {
    await exhaust();
    expect(await outstandingGaps(COLLECTOR)).toHaveLength(0);
  });

  it('but keeps it visible as a hole in the history', async () => {
    // Deleting it here would restore the silence the table exists to break: the collector would
    // then run green over a history that is permanently one day short.
    await exhaust();

    const dead = await exhaustedGaps(COLLECTOR);
    expect(dead).toHaveLength(1);
    expect(dead[0]?.gapDate).toBe('2026-07-13');
    expect(dead[0]?.attempts).toBe(RETRY_LIMIT);
  });

  it('is reported by the collector health view as incomplete, not ok', async () => {
    await query(
      `MERGE panel.CollectorState WITH (HOLDLOCK) AS t
       USING (SELECT @c AS Collector) AS s ON t.Collector = s.Collector
       WHEN MATCHED THEN UPDATE SET LastSuccessUtc = SYSUTCDATETIME(), LastRunUtc = SYSUTCDATETIME(),
                                    LastError = NULL, ConsecutiveFailures = 0
       WHEN NOT MATCHED THEN INSERT (Collector, WatermarkKind, LastRunUtc, LastSuccessUtc,
                                     LastRowsWritten, ConsecutiveFailures)
         VALUES (@c, 'date', SYSUTCDATETIME(), SYSUTCDATETIME(), 100, 0);`,
      { c: COLLECTOR },
    );
    await exhaust();

    const rows = await query<{ Status: string; ExhaustedGaps: number }>(
      `SELECT Status, ExhaustedGaps FROM panel.vw_Kpi_CollectorHealth WHERE Collector = @c`,
      { c: COLLECTOR },
    );
    // Nothing failed, nothing is stale, and the history still has a hole in it.
    expect(rows[0]?.Status).toBe('incomplete');
    expect(rows[0]?.ExhaustedGaps).toBe(1);

    await query(`DELETE FROM panel.CollectorState WHERE Collector = @c`, { c: COLLECTOR });
  });
});
