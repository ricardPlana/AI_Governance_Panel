/**
 * Incremental collection.
 *
 * Nothing is ever re-fetched without a reason. Each collector records a **watermark** — the
 * high-water mark of the data it has successfully loaded — and the next run asks the source only
 * for what lies beyond it.
 *
 * Two rules make this safe:
 *
 * 1. **The watermark tracks data, never run time.** If it tracked "when did I last run", a run
 *    that fetched successfully but crashed before writing would advance the pointer past data it
 *    never stored, and that gap would be invisible forever. Tracking data means a failed run
 *    simply retries the same window — there is no recovery path to get wrong.
 *
 * 2. **Some sources restate recent data, so a deliberate overlap is correctness, not waste.**
 *    GitHub publishes the last 2-3 days incomplete and fills them in later; Azure Cost Management
 *    revises recent days as billing finalizes. A collector that only ever moved forward would
 *    leave those days permanently wrong. `restatementLagDays` re-reads them, and because every
 *    fact row is keyed on a deterministic `rowKey`, re-reading MERGEs in place instead of
 *    duplicating.
 */

/**
 * How a collector expresses "what have I already got?".
 *
 * The variation is forced by the source APIs, not by preference — see `registry.ts`.
 */
export type WatermarkKind =
  /** Source accepts an arbitrary instant. Genuinely "since 10:00 today". */
  | 'timestamp'
  /** Source is day-granular only. Windows snap to UTC day boundaries. */
  | 'date'
  /** Source returns a rolling aggregate with no time filter; we compare its publication date. */
  | 'reportDate'
  /** Source is a manually downloaded file; we compare a content hash. */
  | 'fileHash'
  /** Source returns current state with no history at all. Every run is a full read. */
  | 'snapshot';

export interface CollectorDescriptor {
  readonly name: string;
  readonly watermarkKind: WatermarkKind;
  /** How far back to re-read on every run, to absorb restatement by the source. */
  readonly restatementLagDays: number;
  /** How far back to reach on the very first run, when no watermark exists. */
  readonly initialBackfillDays: number;
  /** Largest single request window; longer spans are split into chunks. */
  readonly maxWindowDays: number;
  /** Why this collector behaves the way it does. Surfaced in the ops page. */
  readonly rationale: string;
}

export interface CollectorState {
  readonly collector: string;
  readonly watermarkValue: string | null;
  readonly lastRunUtc: Date | null;
  readonly lastSuccessUtc: Date | null;
  readonly lastRowsWritten: number;
  readonly lastError: string | null;
  readonly consecutiveFailures: number;
}

export interface DateRange {
  readonly from: Date;
  readonly to: Date;
}

export type FetchPlan =
  /** Request these ranges in order. Low bound is exclusive, high bound inclusive. */
  | {
      readonly mode: 'incremental';
      readonly windows: readonly DateRange[];
      readonly isBackfill: boolean;
    }
  /** No time filter exists; read current state in full. */
  | { readonly mode: 'snapshot' }
  /** Cannot be decided before calling the source — probe it, then use the helpers below. */
  | { readonly mode: 'probe'; readonly lastSeen: string | null }
  /** Nothing to do. */
  | { readonly mode: 'skip'; readonly reason: string };

// --- UTC date helpers. All windows are UTC; the sources publish in UTC and mixing in local
// --- time would shift day boundaries and silently drop or double a day.

export function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function addUtcDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 86_400_000);
}

/** Split a span into chunks of at most `maxDays`, preserving order. */
function chunk(from: Date, to: Date, maxDays: number): DateRange[] {
  const windows: DateRange[] = [];
  let cursor = from;
  while (cursor < to) {
    const next = addUtcDays(cursor, maxDays);
    windows.push({ from: cursor, to: next < to ? next : to });
    cursor = next;
  }
  return windows;
}

/**
 * Decide what this collector should request now.
 *
 * @param descriptor static behaviour of the collector (see `registry.ts`)
 * @param state      what it managed last time, or null on a first ever run
 * @param now        current instant, injected so this stays a pure function
 */
export function planFetch(
  descriptor: CollectorDescriptor,
  state: CollectorState | null,
  now: Date,
): FetchPlan {
  switch (descriptor.watermarkKind) {
    case 'snapshot':
      return { mode: 'snapshot' };

    case 'reportDate':
    case 'fileHash':
      return { mode: 'probe', lastSeen: state?.watermarkValue ?? null };

    case 'timestamp':
    case 'date': {
      const isDaily = descriptor.watermarkKind === 'date';
      const watermark = state?.watermarkValue ? new Date(state.watermarkValue) : null;
      const isBackfill = watermark === null;

      // First run reaches back `initialBackfillDays`. Later runs start at the watermark, pulled
      // back by the restatement lag so recently-revised data is re-read.
      let from = isBackfill
        ? addUtcDays(now, -descriptor.initialBackfillDays)
        : addUtcDays(watermark, -descriptor.restatementLagDays);

      let to = now;
      if (isDaily) {
        from = startOfUtcDay(from);
        to = startOfUtcDay(now);
      }

      if (from >= to) {
        return { mode: 'skip', reason: `watermark ${state?.watermarkValue} is already current` };
      }

      return {
        mode: 'incremental',
        windows: chunk(from, to, descriptor.maxWindowDays),
        isBackfill,
      };
    }
  }
}

/**
 * Compute the watermark to persist after a successful run.
 *
 * Monotonic by construction: a run that happens to see older data than a previous run — a
 * restated day, an out-of-order page — must not drag the watermark backwards, or the next run
 * would re-read a span it has already fully absorbed.
 */
export function advanceWatermark(current: string | null, loadedThrough: Date | string): string {
  const next = typeof loadedThrough === 'string' ? loadedThrough : loadedThrough.toISOString();
  if (current === null) return next;
  return next > current ? next : current;
}

/**
 * For `reportDate` collectors: has the source republished since we last ingested?
 *
 * M365 Copilot usage is the case this exists for. It returns a rolling 28-day aggregate with no
 * `since` parameter, so the only way to be incremental is to notice that the report itself has
 * not been refreshed and skip the whole fetch.
 */
export function shouldIngestReport(state: CollectorState | null, reportDate: string): boolean {
  const seen = state?.watermarkValue ?? null;
  return seen === null || reportDate > seen;
}

/** For `fileHash` collectors: is this a file we have not already ingested? */
export function shouldIngestFile(state: CollectorState | null, fileHash: string): boolean {
  return (state?.watermarkValue ?? null) !== fileHash;
}
