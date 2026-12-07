import { app, type HttpRequest, type HttpResponseInit } from '@azure/functions';

import { handleGetKpi, handleHealth, handleListKpis, type ApiRequest } from './handlers.js';
import { buildOpenApiDocument } from './openapi.js';
import { handleRolesSource } from './rolesSource.js';

/**
 * Azure Functions bindings.
 *
 * A thin adapter on purpose: all behaviour lives in `handlers.ts`, which knows nothing about
 * Functions. That keeps the authorization surface testable without a host, and lets the same
 * handlers sit behind API Management in Phase 3 unchanged.
 */

function toApiRequest(request: HttpRequest): ApiRequest {
  const headers: Record<string, string | undefined> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });

  const query: Record<string, string | undefined> = {};
  request.query.forEach((value, key) => {
    query[key] = value;
  });

  return { headers, params: request.params, query };
}

app.http('health', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'health',
  handler: (): HttpResponseInit => handleHealth(),
});

app.http('listKpis', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'kpi',
  handler: async (request): Promise<HttpResponseInit> => handleListKpis(toApiRequest(request)),
});

app.http('getKpi', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'kpi/{name}',
  handler: async (request): Promise<HttpResponseInit> => handleGetKpi(toApiRequest(request)),
});

// The Static Web Apps rolesSource (staticwebapp.config.json → auth.rolesSource). Static Web Apps
// calls it once per sign-in; see rolesSource.ts.
app.http('rolesSource', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'auth/roles',
  handler: async (request): Promise<HttpResponseInit> => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      body = undefined;
    }
    return handleRolesSource(body, process.env['AIGOV_TENANT_ID']);
  },
});

app.http('openapi', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'openapi.json',
  handler: (): HttpResponseInit => ({ status: 200, jsonBody: buildOpenApiDocument() }),
});
