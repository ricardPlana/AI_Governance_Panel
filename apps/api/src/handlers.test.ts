import type * as core from '@aigov/core';
import { KPIS, KPI_NAMES } from '@aigov/core';
import { describe, expect, it, vi } from 'vitest';

import { handleHealth, handleListKpis, isReadable, type ApiRequest } from './handlers.js';
import { ROLE_ADMIN, ROLE_EXEC } from './principal.js';

function header(roles: string[]): string {
  return Buffer.from(
    JSON.stringify({ identityProvider: 'aad', userId: 'u1', userDetails: 'x', userRoles: roles }),
    'utf8',
  ).toString('base64');
}

function request(roles: string[] | null, extra: Partial<ApiRequest> = {}): ApiRequest {
  return {
    headers: roles ? { 'x-ms-client-principal': header(roles) } : {},
    ...extra,
  };
}

const ADMIN = [ROLE_ADMIN];
const EXEC = [ROLE_EXEC];

describe('isReadable', () => {
  it('gives an admin every measure', () => {
    for (const name of KPI_NAMES) expect(isReadable(name, 'full')).toBe(true);
  });

  it('gives an exec aggregate measures only', () => {
    expect(isReadable('totalCostDaily', 'aggregate')).toBe(true);
    expect(isReadable('reclaimCandidates', 'aggregate')).toBe(false);
    expect(isReadable('idleSeats', 'aggregate')).toBe(false);
    expect(isReadable('githubPremiumUsage', 'aggregate')).toBe(false);
  });

  it('gives an unroled caller nothing at all', () => {
    for (const name of KPI_NAMES) expect(isReadable(name, 'none')).toBe(false);
  });
});

describe('GET /api/kpi', () => {
  it('refuses a caller with no panel role', async () => {
    expect((await handleListKpis(request(null))).status).toBe(403);
    expect((await handleListKpis(request(['authenticated']))).status).toBe(403);
  });

  it('lists everything for an admin', async () => {
    const response = await handleListKpis(request(ADMIN));
    const body = response.jsonBody as { access: string; count: number };
    expect(response.status).toBe(200);
    expect(body.access).toBe('full');
    expect(body.count).toBe(KPI_NAMES.length);
  });

  it('omits personal measures for an exec', async () => {
    const body = (await handleListKpis(request(EXEC))).jsonBody as {
      kpis: { name: string; scope: string }[];
    };
    expect(body.kpis.every((k) => k.scope === 'aggregate')).toBe(true);
    expect(body.kpis.map((k) => k.name)).not.toContain('reclaimCandidates');
  });

  it('carries the description a client needs to label a tile', async () => {
    const body = (await handleListKpis(request(ADMIN))).jsonBody as {
      kpis: { description: string }[];
    };
    expect(body.kpis.every((k) => k.description.length > 0)).toBe(true);
  });
});

describe('GET /api/health', () => {
  it('reports liveness', () => {
    const body = handleHealth().jsonBody as Record<string, unknown>;
    expect(handleHealth().status).toBe(200);
    expect(body['status']).toBe('ok');
  });

  // The registry is compiled in and read once at start, so a host can be running a build older
  // than the code and answer 404 for a measure that plainly exists. Reporting what is loaded
  // makes that one request to check instead of an inference from a failed call.
  it('reports the measures this host has loaded, so staleness is visible', () => {
    const body = handleHealth().jsonBody as Record<string, unknown>;
    expect(body['kpiCount']).toBe(KPI_NAMES.length);
    expect(typeof body['startedUtc']).toBe('string');
  });

  // A health check that also pinged SQL could not distinguish "the API is down" from "the API is
  // fine and the database is not", which is the question it exists to answer.
  it('still says nothing about the database', () => {
    expect(JSON.stringify(handleHealth())).not.toMatch(/database|sql|connection/i);
  });
});

// getKpi is mocked here so the authorization surface is testable without a database. The queries
// themselves are covered by the KPI tier against seeded data.
vi.mock('@aigov/core', async () => {
  const actual = await vi.importActual<typeof core>('@aigov/core');
  return {
    ...actual,
    getKpi: vi.fn(async () => [{ SurfaceName: 'GitHubCopilot', CostEur: 12.34 }]),
    datasetOrigins: vi.fn(async () => [
      { origin: 'synthetic', firstWrittenUtc: new Date(), lastWrittenUtc: new Date() },
    ]),
    logger: { ...actual.logger, info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  };
});

const { handleGetKpi } = await import('./handlers.js');
const { getKpi } = await import('@aigov/core');

describe('GET /api/kpi/{name}', () => {
  it('returns the measure for an authorised caller', async () => {
    const response = await handleGetKpi(request(ADMIN, { params: { name: 'totalCostDaily' } }));
    const body = response.jsonBody as { kpi: string; rowCount: number; columns: string[] };
    expect(response.status).toBe(200);
    expect(body.kpi).toBe('totalCostDaily');
    expect(body.rowCount).toBe(1);
    // Columns come from the result set, so they cannot drift from the view.
    expect(body.columns).toEqual(['SurfaceName', 'CostEur']);
  });

  it('refuses a caller with no panel role', async () => {
    expect((await handleGetKpi(request(null, { params: { name: 'totalCostDaily' } }))).status).toBe(
      403,
    );
  });

  // The M9 end-to-end check: a personal measure must be refused by the API, not merely hidden.
  it('refuses a personal measure to an exec with 403', async () => {
    const response = await handleGetKpi(request(EXEC, { params: { name: 'reclaimCandidates' } }));
    const body = response.jsonBody as { error: { code: string; message: string } };
    expect(response.status).toBe(403);
    expect(body.error.code).toBe('forbidden_scope');
    expect(body.error.message).toMatch(/Panel\.Admin/);
  });

  // Returning an empty or filtered result would leave the caller believing they had seen
  // everything, which is a worse failure than being told no.
  it('does not answer a refused measure with empty rows', async () => {
    const response = await handleGetKpi(request(EXEC, { params: { name: 'idleSeats' } }));
    expect(response.status).toBe(403);
    expect((response.jsonBody as { rows?: unknown }).rows).toBeUndefined();
  });

  it('allows an admin the same personal measure', async () => {
    expect(
      (await handleGetKpi(request(ADMIN, { params: { name: 'reclaimCandidates' } }))).status,
    ).toBe(200);
  });

  it('404s an unknown KPI without touching the query builder', async () => {
    vi.mocked(getKpi).mockClear();
    const response = await handleGetKpi(request(ADMIN, { params: { name: 'nonsense' } }));
    expect(response.status).toBe(404);
    expect(getKpi).not.toHaveBeenCalled();
  });

  // The message has to distinguish a typo from a host running an older build, because the two
  // look identical from the browser and only one of them is fixed by editing code.
  it('names the loaded measure count, so a stale host is diagnosable', async () => {
    const response = await handleGetKpi(request(ADMIN, { params: { name: 'nonsense' } }));
    const body = response.jsonBody as { error: { message: string } };
    const detail = body.error.message;
    expect(detail).toContain(String(KPI_NAMES.length));
    expect(detail).toMatch(/restart/i);
  });

  // The name is unvalidated request input and it is echoed back, so it must not be a channel for
  // arbitrary-length content.
  it('truncates the echoed name', async () => {
    const response = await handleGetKpi(request(ADMIN, { params: { name: 'x'.repeat(500) } }));
    expect(JSON.stringify(response.jsonBody).length).toBeLessThan(400);
  });

  it('refuses an injection attempt as an unknown KPI', async () => {
    vi.mocked(getKpi).mockClear();
    const response = await handleGetKpi(
      request(ADMIN, { params: { name: 'totalCostDaily; DROP TABLE panel.FactConsumption--' } }),
    );
    expect(response.status).toBe(404);
    expect(getKpi).not.toHaveBeenCalled();
  });

  it('400s a missing name', async () => {
    expect((await handleGetKpi(request(ADMIN, { params: {} }))).status).toBe(400);
  });

  it('400s a non-numeric limit', async () => {
    const response = await handleGetKpi(
      request(ADMIN, { params: { name: 'totalCostDaily' }, query: { limit: 'lots' } }),
    );
    expect(response.status).toBe(400);
    expect((response.jsonBody as { error: { code: string } }).error.code).toBe('invalid_limit');
  });

  it('passes date narrowing through to the query', async () => {
    vi.mocked(getKpi).mockClear();
    await handleGetKpi(
      request(ADMIN, {
        params: { name: 'totalCostDaily' },
        query: { from: '2026-08-01', to: '2026-08-16', limit: '10' },
      }),
    );
    expect(getKpi).toHaveBeenCalledWith('totalCostDaily', {
      from: '2026-08-01',
      to: '2026-08-16',
      limit: 10,
    });
  });

  it('turns a rejected date into a 400 rather than a 500', async () => {
    vi.mocked(getKpi).mockRejectedValueOnce(new Error("Invalid 'from' date: nope"));
    const response = await handleGetKpi(
      request(ADMIN, { params: { name: 'totalCostDaily' }, query: { from: 'nope' } }),
    );
    expect(response.status).toBe(400);
  });

  // A database error can carry a connection string or a table name, so it is logged, not echoed.
  it('does not leak an internal error message to the caller', async () => {
    vi.mocked(getKpi).mockRejectedValueOnce(
      new Error('Login failed for user sa; Server=localhost,1434'),
    );
    const response = await handleGetKpi(request(ADMIN, { params: { name: 'totalCostDaily' } }));
    const body = JSON.stringify(response.jsonBody);
    expect(response.status).toBe(500);
    // Assert on the distinctive fragments of the real error, not on short substrings — 'sa' also
    // appears inside the word "message", which would make this pass for the wrong reason.
    expect(body).not.toContain('Login failed');
    expect(body).not.toContain('Server=');
    expect(body).not.toContain('localhost,1434');
  });

  it('declares the scope of what it returned', async () => {
    const response = await handleGetKpi(request(ADMIN, { params: { name: 'idleSeats' } }));
    expect((response.jsonBody as { scope: string }).scope).toBe(KPIS.idleSeats.scope);
  });
});

describe('dataset provenance', () => {
  // A dashboard that cannot be told apart from a rehearsal is the failure this prevents, so the
  // provenance travels with the catalogue rather than being something a client must ask for.
  it('reports that the database holds synthetic data', async () => {
    const body = (await handleListKpis(request(ADMIN))).jsonBody as {
      dataset: { origins: string[]; isSynthetic: boolean; isMixed: boolean };
    };
    expect(body.dataset.origins).toContain('synthetic');
    expect(body.dataset.isSynthetic).toBe(true);
    expect(body.dataset.isMixed).toBe(false);
  });
});
