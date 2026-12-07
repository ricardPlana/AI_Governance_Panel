import { KPIS, KPI_NAMES, type KpiName } from '@aigov/core';

/**
 * OpenAPI generated from the KPI registry.
 *
 * This spec is not documentation that happens to exist — it is the artefact API Management exports
 * as **MCP tools** in Phase 3 (PLAN.md §2.6). Two consequences shape it:
 *
 * **One operation per KPI, not one templated route.** The API itself serves `/kpi/{name}` from a
 * single handler, but the spec enumerates every measure as its own operation. APIM turns each
 * operation into a tool, and one generic `getKpi(name)` tool forces a model to already know the
 * valid names; twenty-six named tools each carry their own description and are selectable from it.
 *
 * **Operation names read as intent.** `getStudioAgentUsage30d` with the registry's description is
 * what a model matches against when someone asks which agents burned the most credits. That is why
 * PLAN.md §3 required LLM-legible naming from Phase 1 rather than as a later rename.
 *
 * Copilot Studio recommends 25-30 tools per agent and caps at 128. At 26 operations this sits at
 * the top of the recommended band — if it grows, M13 should expose a subset by page rather than
 * every measure.
 *
 * Row shapes are deliberately generic. Hand-writing a schema per view would restate the view's
 * columns in TypeScript, and the two would drift; the response instead carries a `columns` array
 * derived from the actual result set.
 */

export interface OpenApiDocument {
  readonly openapi: string;
  readonly info: Record<string, unknown>;
  readonly servers: readonly Record<string, unknown>[];
  readonly paths: Record<string, unknown>;
  readonly components: Record<string, unknown>;
}

/** `totalCostDaily` -> `getTotalCostDaily`. */
export function operationIdFor(name: KpiName): string {
  return `get${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

/** A short imperative summary, which is what a tool picker sees first. */
export function summaryFor(name: KpiName): string {
  const first = KPIS[name].description.split('. ')[0] ?? KPIS[name].description;
  return first.replace(/\.$/, '');
}

const DATE_PARAMS = [
  {
    name: 'from',
    in: 'query',
    required: false,
    description: 'Inclusive lower bound, YYYY-MM-DD.',
    schema: { type: 'string', format: 'date' },
  },
  {
    name: 'to',
    in: 'query',
    required: false,
    description: 'Inclusive upper bound, YYYY-MM-DD.',
    schema: { type: 'string', format: 'date' },
  },
];

const LIMIT_PARAM = {
  name: 'limit',
  in: 'query',
  required: false,
  description: 'Maximum rows to return. Defaults to 5000.',
  schema: { type: 'integer', minimum: 1, maximum: 50000 },
};

function kpiPath(name: KpiName): Record<string, unknown> {
  const definition = KPIS[name];

  return {
    get: {
      operationId: operationIdFor(name),
      summary: summaryFor(name),
      description:
        `${definition.description}\n\n` +
        `Page: ${definition.page}. Scope: ${definition.scope}` +
        (definition.scope === 'personal'
          ? ' — reports named individuals and requires the Panel.Admin role.'
          : ' — aggregate figures only, readable by Panel.Exec and Panel.Admin.'),
      tags: [definition.page],
      parameters: [...(definition.dateRange ? DATE_PARAMS : []), LIMIT_PARAM],
      responses: {
        '200': {
          description: 'The measure.',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/KpiResult' } } },
        },
        '400': {
          description: 'Invalid date or limit.',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Problem' } } },
        },
        '403': {
          description:
            definition.scope === 'personal'
              ? 'The caller lacks Panel.Admin, which this measure requires.'
              : 'The caller holds neither panel role.',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Problem' } } },
        },
      },
    },
  };
}

export function buildOpenApiDocument(baseUrl = '/api'): OpenApiDocument {
  const paths: Record<string, unknown> = {
    '/health': {
      get: {
        operationId: 'getHealth',
        summary: 'Liveness check',
        description: 'Returns ok when the API is running. Says nothing about the database.',
        tags: ['ops'],
        responses: { '200': { description: 'The API is running.' } },
      },
    },
    '/kpi': {
      get: {
        operationId: 'listKpis',
        summary: 'List the measures this caller may read',
        description:
          'The KPI catalogue, filtered to what the calling role is allowed to read. Personal ' +
          'measures are omitted for Panel.Exec.',
        tags: ['catalogue'],
        responses: {
          '200': {
            description: 'The catalogue.',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/KpiCatalogue' } },
            },
          },
        },
      },
    },
  };

  for (const name of KPI_NAMES) {
    paths[`/kpi/${name}`] = kpiPath(name);
  }

  return {
    openapi: '3.0.3',
    info: {
      title: 'AI Governance Panel API',
      version: '0.1.0',
      description:
        'Cross-stack AI usage, cost and governance measures for GitHub Copilot, Microsoft 365 ' +
        'Copilot, Copilot Studio and Azure AI Foundry.\n\n' +
        'Every measure is defined once as a SQL view; this API selects from those views and adds ' +
        'no arithmetic of its own.\n\n' +
        'Authorization is by Entra App Role, forwarded by Static Web Apps in the ' +
        '`x-ms-client-principal` header. `Panel.Exec` reads aggregate measures; `Panel.Admin` ' +
        'additionally reads measures that name individuals.',
    },
    servers: [{ url: baseUrl }],
    paths,
    components: {
      schemas: {
        Problem: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
              },
            },
          },
        },
        KpiResult: {
          type: 'object',
          required: ['kpi', 'page', 'scope', 'columns', 'rowCount', 'rows'],
          properties: {
            kpi: { type: 'string' },
            page: { type: 'string' },
            scope: { type: 'string', enum: ['aggregate', 'personal'] },
            description: { type: 'string' },
            columns: {
              type: 'array',
              items: { type: 'string' },
              description: 'Column names of the returned rows, taken from the result set itself.',
            },
            rowCount: { type: 'integer' },
            rows: {
              type: 'array',
              items: { type: 'object', additionalProperties: true },
              description:
                'The measure. Shape varies per KPI and is described by `columns` rather than by a ' +
                'fixed schema, so it cannot drift from the underlying view.',
            },
          },
        },
        KpiCatalogue: {
          type: 'object',
          required: ['access', 'count', 'kpis'],
          properties: {
            access: { type: 'string', enum: ['aggregate', 'full'] },
            count: { type: 'integer' },
            kpis: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  page: { type: 'string' },
                  scope: { type: 'string', enum: ['aggregate', 'personal'] },
                  description: { type: 'string' },
                  dateRange: { type: 'boolean' },
                },
              },
            },
          },
        },
      },
    },
  };
}
