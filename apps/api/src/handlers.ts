import {
  KPIS,
  KPI_NAMES,
  datasetOrigins,
  errorMessage,
  getKpi,
  logger,
  type KpiName,
} from '@aigov/core';

import {
  accessFromHeader,
  auditHandle,
  parseClientPrincipal,
  type AccessLevel,
} from './principal.js';

/**
 * Route handlers, deliberately independent of Azure Functions.
 *
 * They take a plain request shape and return a plain response, so the whole authorization surface
 * is testable without a Functions host — and so the same handlers can sit behind API Management in
 * Phase 3 without being rewritten.
 */

export interface ApiRequest {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly params?: Readonly<Record<string, string | undefined>>;
  readonly query?: Readonly<Record<string, string | undefined>>;
}

export interface ApiResponse {
  readonly status: number;
  readonly jsonBody: unknown;
}

function problem(status: number, code: string, message: string): ApiResponse {
  return { status, jsonBody: { error: { code, message } } };
}

/** Is this KPI readable at this access level? */
export function isReadable(name: KpiName, access: AccessLevel): boolean {
  if (access === 'full') return true;
  if (access === 'aggregate') return KPIS[name].scope === 'aggregate';
  return false;
}

/**
 * `GET /api/kpi` — the catalogue the caller may read.
 *
 * Filtered by role rather than returned whole and hidden in the UI. The front end builds its
 * navigation from this, so an Exec user is never shown a tile that would 403 — but the filtering
 * here is a usability measure; `handleGetKpi` is the control.
 */
export async function handleListKpis(request: ApiRequest): Promise<ApiResponse> {
  const access = accessFromHeader(request.headers['x-ms-client-principal']);
  if (access === 'none') {
    return problem(403, 'forbidden', 'This account has neither Panel.Exec nor Panel.Admin.');
  }

  const kpis = KPI_NAMES.filter((name) => isReadable(name, access)).map((name) => ({
    name,
    page: KPIS[name].page,
    scope: KPIS[name].scope,
    description: KPIS[name].description,
    dateRange: KPIS[name].dateRange,
  }));

  // Whether this database holds invented data travels with the catalogue, so no page can render a
  // number without the client knowing where it came from. A dashboard that cannot be told apart
  // from a rehearsal is the failure this prevents.
  let origins: string[] = [];
  try {
    origins = (await datasetOrigins()).map((o) => o.origin);
  } catch (error) {
    // A missing marker table must not take the catalogue down — it only means "unknown".
    logger.warn('could not read dataset origin', { error: errorMessage(error) });
  }

  return {
    status: 200,
    jsonBody: {
      access,
      count: kpis.length,
      dataset: {
        origins,
        isSynthetic: origins.includes('synthetic'),
        isMixed: origins.includes('synthetic') && origins.includes('live'),
      },
      kpis,
    },
  };
}

/**
 * `GET /api/kpi/{name}` — the data.
 *
 * A personal measure requested by an aggregate-only caller returns **403**, not an empty result
 * set and not a filtered one. Silently returning fewer rows would leave the caller believing they
 * had seen everything, which is a worse failure than being told no.
 */
export async function handleGetKpi(request: ApiRequest): Promise<ApiResponse> {
  const principal = parseClientPrincipal(request.headers['x-ms-client-principal']);
  const access = accessFromHeader(request.headers['x-ms-client-principal']);

  if (access === 'none') {
    return problem(403, 'forbidden', 'This account has neither Panel.Exec nor Panel.Admin.');
  }

  const name = request.params?.['name'];
  if (!name) return problem(400, 'missing_kpi', 'No KPI name supplied.');

  // Membership check before anything else touches the value: this is what stops an arbitrary
  // string reaching the query builder.
  if (!(KPI_NAMES as string[]).includes(name)) {
    // Naming the loaded count is the useful half of this message. The registry is compiled into
    // the host and read once at start, so a measure added since this process booted is simply
    // absent from it — and "No KPI named 'x'" sends the reader to the registry, which is exactly
    // where the name already is. The count is what distinguishes a typo from a stale host.
    //
    // The name is unvalidated request input, so it is truncated before being echoed.
    const asked = name.length > 60 ? `${name.slice(0, 60)}…` : name;
    return problem(
      404,
      'unknown_kpi',
      `No KPI named '${asked}'. This host has ${KPI_NAMES.length} measures loaded — if the ` +
        `measure exists in the registry, the Functions host predates it and needs restarting. ` +
        `GET /api/kpi lists what this host actually serves.`,
    );
  }
  const kpiName = name as KpiName;

  if (!isReadable(kpiName, access)) {
    logger.info('refused personal KPI', {
      kpi: kpiName,
      access,
      caller: auditHandle(principal),
    });
    return problem(
      403,
      'forbidden_scope',
      `'${kpiName}' reports named individuals and requires Panel.Admin.`,
    );
  }

  const query = request.query ?? {};
  const limitRaw = query['limit'];
  const limit = limitRaw === undefined ? undefined : Number(limitRaw);
  if (limit !== undefined && (!Number.isFinite(limit) || limit < 1)) {
    return problem(400, 'invalid_limit', `'limit' must be a positive number.`);
  }

  try {
    const rows = await getKpi(kpiName, {
      ...(query['from'] !== undefined ? { from: query['from'] } : {}),
      ...(query['to'] !== undefined ? { to: query['to'] } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });

    return {
      status: 200,
      jsonBody: {
        kpi: kpiName,
        page: KPIS[kpiName].page,
        scope: KPIS[kpiName].scope,
        description: KPIS[kpiName].description,
        // Column names come from the result set rather than a hand-written schema, so they cannot
        // drift from the view. See openapi.ts for why the response shape is generic.
        columns: rows.length > 0 ? Object.keys(rows[0] as object) : [],
        rowCount: rows.length,
        rows,
      },
    };
  } catch (error) {
    const message = errorMessage(error);
    // A rejected date or range is the caller's mistake and its message is safe to return; anything
    // else could carry a connection string or a table name, so it is logged and not echoed.
    if (/^Invalid '|has no date range/.test(message)) {
      return problem(400, 'invalid_query', message);
    }
    logger.error('KPI query failed', { kpi: kpiName, error: message });
    return problem(500, 'query_failed', 'The KPI query failed. See the server logs.');
  }
}

/**
 * Process start time, captured once at module load.
 *
 * This is the moment the KPI registry was read, which is the thing worth knowing: the registry is
 * compiled in and never re-read, so anything added to it afterwards is invisible until a restart.
 */
const STARTED_UTC = new Date().toISOString();

/**
 * `GET /api/health` — liveness, plus what this host has loaded.
 *
 * Still says nothing about the database, deliberately: a health check that fails because SQL is
 * unreachable cannot distinguish "the API is down" from "the API is fine and the database is not".
 *
 * `kpiCount` and `startedUtc` describe the *build in memory*, not the data. They exist so that
 * "is this host stale?" is one request rather than an inference from a 404 — the failure mode that
 * cost an hour once already. Neither leaks anything about tenants, spend or people.
 */
export function handleHealth(): ApiResponse {
  return {
    status: 200,
    jsonBody: { status: 'ok', kpiCount: KPI_NAMES.length, startedUtc: STARTED_UTC },
  };
}
