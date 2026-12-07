import { query } from './client.js';

/**
 * Purview audit searches the collector has started and not yet finished with (migration 0017).
 *
 * A search takes hours, so the run that starts one is never the run that reads it. This table is
 * the hand-over between the two.
 */
export interface AuditQueryRow {
  readonly queryId: string;
  readonly windowStartUtc: Date;
  readonly windowEndUtc: Date;
  readonly status: string;
  readonly createdUtc: Date;
}

/** Searches still owed a harvest, oldest first. */
export async function openAuditQueries(collector: string): Promise<AuditQueryRow[]> {
  const rows = await query<{
    QueryId: string;
    WindowStartUtc: Date;
    WindowEndUtc: Date;
    Status: string;
    CreatedUtc: Date;
  }>(
    `SELECT QueryId, WindowStartUtc, WindowEndUtc, Status, CreatedUtc
     FROM panel.AuditQuery
     WHERE Collector = @collector AND Status IN ('notStarted', 'running', 'succeeded')
     ORDER BY WindowStartUtc`,
    { collector },
  );
  return rows.map((r) => ({
    queryId: r.QueryId,
    windowStartUtc: r.WindowStartUtc,
    windowEndUtc: r.WindowEndUtc,
    status: r.Status,
    createdUtc: r.CreatedUtc,
  }));
}

export async function insertAuditQuery(
  collector: string,
  queryId: string,
  windowStartUtc: Date,
  windowEndUtc: Date,
  status: string,
): Promise<void> {
  await query(
    `INSERT INTO panel.AuditQuery (QueryId, Collector, WindowStartUtc, WindowEndUtc, Status)
     VALUES (@queryId, @collector, @start, @end, @status)`,
    { queryId, collector, start: windowStartUtc, end: windowEndUtc, status },
  );
}

/** Record what Purview said about a search, and — once loaded — how many records it held. */
export async function updateAuditQuery(
  queryId: string,
  status: string,
  details: { readonly records?: number | undefined; readonly error?: string | undefined } = {},
): Promise<void> {
  await query(
    `UPDATE panel.AuditQuery SET
       Status = @status,
       LastPolledUtc = SYSUTCDATETIME(),
       HarvestedUtc = CASE WHEN @status = 'harvested' THEN SYSUTCDATETIME() ELSE HarvestedUtc END,
       Records = COALESCE(@records, Records),
       LastError = COALESCE(@error, LastError)
     WHERE QueryId = @queryId`,
    { queryId, status, records: details.records ?? null, error: details.error ?? null },
  );
}
