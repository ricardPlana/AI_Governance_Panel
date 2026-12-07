import type { CollectorDescriptor, CollectorState } from '../collector/incremental.js';
import { advanceWatermark } from '../collector/incremental.js';
import { query } from './client.js';

interface StateRow {
  Collector: string;
  WatermarkValue: string | null;
  LastRunUtc: Date | null;
  LastSuccessUtc: Date | null;
  LastRowsWritten: number;
  LastError: string | null;
  ConsecutiveFailures: number;
}

export async function readCollectorState(collector: string): Promise<CollectorState | null> {
  const rows = await query<StateRow>(
    `SELECT Collector, WatermarkValue, LastRunUtc, LastSuccessUtc,
            LastRowsWritten, LastError, ConsecutiveFailures
     FROM panel.CollectorState WHERE Collector = @collector`,
    { collector },
  );
  const row = rows[0];
  if (!row) return null;
  return {
    collector: row.Collector,
    watermarkValue: row.WatermarkValue,
    lastRunUtc: row.LastRunUtc,
    lastSuccessUtc: row.LastSuccessUtc,
    lastRowsWritten: row.LastRowsWritten,
    lastError: row.LastError,
    consecutiveFailures: row.ConsecutiveFailures,
  };
}

/**
 * Record a successful run.
 *
 * The watermark only ever moves forward (`advanceWatermark`), and it is written *after* the facts
 * are committed. Ordering matters: if the process dies between the two, the next run re-reads a
 * window it has already stored, which the `RowKey` MERGE absorbs harmlessly. The reverse ordering
 * would skip data permanently.
 */
export async function recordSuccess(
  descriptor: CollectorDescriptor,
  previous: CollectorState | null,
  loadedThrough: Date | string | null,
  rowsWritten: number,
): Promise<void> {
  const watermark =
    loadedThrough === null
      ? (previous?.watermarkValue ?? null)
      : advanceWatermark(previous?.watermarkValue ?? null, loadedThrough);

  await query(
    `MERGE panel.CollectorState WITH (HOLDLOCK) AS t
     USING (SELECT @collector AS Collector) AS s ON t.Collector = s.Collector
     WHEN MATCHED THEN UPDATE SET
       WatermarkKind = @kind, WatermarkValue = @watermark,
       LastRunUtc = SYSUTCDATETIME(), LastSuccessUtc = SYSUTCDATETIME(),
       LastRowsWritten = @rows, LastError = NULL, ConsecutiveFailures = 0
     WHEN NOT MATCHED THEN
       INSERT (Collector, WatermarkKind, WatermarkValue, LastRunUtc, LastSuccessUtc,
               LastRowsWritten, LastError, ConsecutiveFailures)
       VALUES (@collector, @kind, @watermark, SYSUTCDATETIME(), SYSUTCDATETIME(), @rows, NULL, 0);`,
    {
      collector: descriptor.name,
      kind: descriptor.watermarkKind,
      watermark,
      rows: rowsWritten,
    },
  );
}

/**
 * Record a failure.
 *
 * Deliberately leaves `WatermarkValue` untouched, so the next run retries the same window. The
 * failure counter drives the ops alert in PLAN.md §5.10.
 */
export async function recordFailure(
  descriptor: CollectorDescriptor,
  error: unknown,
): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
  await query(
    `MERGE panel.CollectorState WITH (HOLDLOCK) AS t
     USING (SELECT @collector AS Collector) AS s ON t.Collector = s.Collector
     WHEN MATCHED THEN UPDATE SET
       LastRunUtc = SYSUTCDATETIME(), LastError = @message,
       ConsecutiveFailures = t.ConsecutiveFailures + 1
     WHEN NOT MATCHED THEN
       INSERT (Collector, WatermarkKind, WatermarkValue, LastRunUtc, LastError, ConsecutiveFailures)
       VALUES (@collector, @kind, NULL, SYSUTCDATETIME(), @message, 1);`,
    { collector: descriptor.name, kind: descriptor.watermarkKind, message },
  );
}
