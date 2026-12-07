/**
 * Days a source would not serve, and the retries that close them.
 *
 * A collector that walks a day at a time has three outcomes per day, not two: it loaded, there was
 * nothing to load, or the host refused. Only the third is a gap, and it is the one the panel used
 * to forget. See migration 0013 for the incident.
 *
 * The rule these functions exist to enforce: **a gap is closed by loading it, never by giving up
 * on it.** `RETRY_LIMIT` stops a permanently dead day being re-requested every night; it does not
 * remove the gap, and `exhaustedGaps` is what makes the remaining hole visible. A collector that
 * quietly dropped its unretryable days would report a clean run over an incomplete history, which
 * is the shape of defect this project keeps finding.
 */
import { query } from '../db/client.js';

/**
 * How many times a day is re-requested before it stops being retried automatically.
 *
 * Five, because the failure this was built for was transient — a firewall block that cleared
 * within a day — and five nightly runs covers that comfortably without hammering a host that has
 * made its position clear. An exhausted gap stays in the table and stays visible.
 */
export const RETRY_LIMIT = 5;

export interface CollectorGap {
  readonly collector: string;
  /** How the collector names the unit it would retry — `org/day` for the GitHub reports. */
  readonly gapKey: string;
  readonly gapDate: string | null;
  readonly attempts: number;
  readonly firstSeenUtc: Date;
  readonly lastAttemptUtc: Date;
  readonly lastError: string | null;
}

interface GapRow {
  readonly Collector: string;
  readonly GapKey: string;
  readonly GapDate: Date | null;
  readonly Attempts: number;
  readonly FirstSeenUtc: Date;
  readonly LastAttemptUtc: Date;
  readonly LastError: string | null;
}

const toGap = (row: GapRow): CollectorGap => ({
  collector: row.Collector,
  gapKey: row.GapKey,
  gapDate: row.GapDate ? row.GapDate.toISOString().slice(0, 10) : null,
  attempts: row.Attempts,
  firstSeenUtc: row.FirstSeenUtc,
  lastAttemptUtc: row.LastAttemptUtc,
  lastError: row.LastError,
});

/**
 * Note that a unit could not be loaded, or that a retry of it failed again.
 *
 * Re-opens a gap that had been resolved. A day that loaded last week and refuses today is a new
 * failure of the same unit, not a separate one, and treating it as new would lose the count that
 * tells a flaky partition from a one-off.
 */
export async function recordGap(
  collector: string,
  gapKey: string,
  gapDate: string | null,
  error: unknown,
): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
  await query(
    `MERGE panel.CollectorGap WITH (HOLDLOCK) AS t
     USING (SELECT @collector AS Collector, @gapKey AS GapKey) AS s
       ON t.Collector = s.Collector AND t.GapKey = s.GapKey
     WHEN MATCHED THEN UPDATE SET
       Attempts = t.Attempts + 1, LastAttemptUtc = SYSUTCDATETIME(),
       LastError = @message, ResolvedUtc = NULL
     WHEN NOT MATCHED THEN
       INSERT (Collector, GapKey, GapDate, LastError)
       VALUES (@collector, @gapKey, @gapDate, @message);`,
    { collector, gapKey, gapDate, message },
  );
}

/**
 * Mark a unit loaded.
 *
 * Called unconditionally after a successful day rather than only for days known to be gaps: the
 * caller would otherwise have to remember which of its days came from the retry list, and getting
 * that wrong leaves a closed gap looking open forever.
 */
export async function resolveGap(collector: string, gapKey: string): Promise<void> {
  await query(
    `UPDATE panel.CollectorGap
     SET ResolvedUtc = SYSUTCDATETIME(), LastAttemptUtc = SYSUTCDATETIME(), LastError = NULL
     WHERE Collector = @collector AND GapKey = @gapKey AND ResolvedUtc IS NULL;`,
    { collector, gapKey },
  );
}

/** Gaps this collector should re-request on its next run, oldest first. */
export async function outstandingGaps(collector: string): Promise<CollectorGap[]> {
  const rows = await query<GapRow>(
    `SELECT Collector, GapKey, GapDate, Attempts, FirstSeenUtc, LastAttemptUtc, LastError
     FROM panel.CollectorGap
     WHERE Collector = @collector AND ResolvedUtc IS NULL AND Attempts < @limit
     ORDER BY GapDate, GapKey;`,
    { collector, limit: RETRY_LIMIT },
  );
  return rows.map(toGap);
}

/**
 * Gaps that will not be retried again, and are therefore holes in the history.
 *
 * Separate from `outstandingGaps` because they need a different response: not another request, but
 * someone deciding whether the day is recoverable at all. Surfaced on the ops page.
 */
export async function exhaustedGaps(collector?: string): Promise<CollectorGap[]> {
  const rows = await query<GapRow>(
    `SELECT Collector, GapKey, GapDate, Attempts, FirstSeenUtc, LastAttemptUtc, LastError
     FROM panel.CollectorGap
     WHERE ResolvedUtc IS NULL AND Attempts >= @limit
       AND (@collector IS NULL OR Collector = @collector)
     ORDER BY Collector, GapDate, GapKey;`,
    { collector: collector ?? null, limit: RETRY_LIMIT },
  );
  return rows.map(toGap);
}

/**
 * The days a run should request: everything the plan asks for, plus everything still owed.
 *
 * Merged and sorted rather than appended, so a retried day is fetched in chronological order with
 * the rest. Deduplicated because an outstanding gap inside the current window would otherwise be
 * requested twice in one run — harmless to the data, thanks to `RowKey`, but it would double-count
 * the attempt and burn the retry budget twice as fast.
 */
export function daysWithRetries(planned: readonly string[], owed: readonly string[]): string[] {
  return [...new Set([...planned, ...owed])].sort();
}
