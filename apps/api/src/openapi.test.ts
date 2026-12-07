import { KPIS, KPI_NAMES, type KpiDefinition } from '@aigov/core';
import { describe, expect, it } from 'vitest';

import { buildOpenApiDocument, operationIdFor, summaryFor } from './openapi.js';

const doc = buildOpenApiDocument();
const paths = doc.paths as Record<
  string,
  Record<
    string,
    { operationId: string; description: string; tags: string[]; parameters?: { name: string }[] }
  >
>;

describe('document shape', () => {
  it('is a valid-looking OpenAPI 3 document', () => {
    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.info['title']).toBeTruthy();
    expect(Object.keys(doc.paths).length).toBeGreaterThan(KPI_NAMES.length);
  });

  it('documents health and the catalogue alongside the measures', () => {
    expect(paths['/health']).toBeDefined();
    expect(paths['/kpi']).toBeDefined();
  });
});

describe('one operation per measure', () => {
  // APIM turns each operation into an MCP tool. A single templated getKpi(name) tool would force a
  // model to already know the valid names; named operations are selectable from their description.
  it('enumerates every KPI as its own path', () => {
    for (const name of KPI_NAMES) {
      expect(paths[`/kpi/${name}`], `missing path for ${name}`).toBeDefined();
    }
  });

  it('gives each a stable, readable operationId', () => {
    expect(operationIdFor('totalCostDaily')).toBe('getTotalCostDaily');
    expect(operationIdFor('zombieAgents')).toBe('getZombieAgents');

    const ids = KPI_NAMES.map(operationIdFor);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('summarises without a trailing full stop', () => {
    for (const name of KPI_NAMES) {
      const summary = summaryFor(name);
      expect(summary.length).toBeGreaterThan(5);
      expect(summary.endsWith('.')).toBe(false);
    }
  });

  it('tags each operation with its page, so tools group sensibly', () => {
    for (const name of KPI_NAMES) {
      expect(paths[`/kpi/${name}`]?.['get']?.tags).toEqual([KPIS[name].page]);
    }
  });
});

describe('descriptions carry the role requirement', () => {
  // A model choosing a tool should be able to tell it will be refused before calling it.
  it('says Panel.Admin is required on personal measures', () => {
    const description = paths['/kpi/reclaimCandidates']?.['get']?.description ?? '';
    expect(description).toMatch(/Panel\.Admin/);
    expect(description).toMatch(/named individuals/);
  });

  it('says aggregate measures are readable by both roles', () => {
    const description = paths['/kpi/totalCostDaily']?.['get']?.description ?? '';
    expect(description).toMatch(/Panel\.Exec/);
  });

  it('documents a 403 on every measure', () => {
    for (const name of KPI_NAMES) {
      const responses = paths[`/kpi/${name}`]?.['get'] as unknown as {
        responses: Record<string, unknown>;
      };
      expect(responses.responses['403'], `${name} does not document a 403`).toBeDefined();
    }
  });
});

describe('parameters follow the registry', () => {
  it('offers from/to only where the measure has a date range', () => {
    const withRange = paths['/kpi/totalCostDaily']?.['get']?.parameters ?? [];
    expect(withRange.map((p) => p.name)).toContain('from');

    const withoutRange = paths['/kpi/budgetStatus']?.['get']?.parameters ?? [];
    expect(withoutRange.map((p) => p.name)).not.toContain('from');
  });

  it('offers limit everywhere', () => {
    for (const name of KPI_NAMES) {
      const names = (paths[`/kpi/${name}`]?.['get']?.parameters ?? []).map((p) => p.name);
      expect(names, `${name} has no limit parameter`).toContain('limit');
    }
  });
});

describe('Copilot Studio tool budget', () => {
  // §2.6: 128 maximum, 25-30 recommended per agent. Exceeding the recommendation should be a
  // deliberate decision at M13, not something discovered when an agent stops choosing well.
  //
  // Counted over the KPIs marked for MCP export, not over every route. The API deliberately has
  // more routes than the agent should carry: the web app needs them all, and the OpenAPI document
  // is the API contract, so dropping routes from it to fit an agent budget would misdocument the
  // API. The curation belongs on the export, not on the interface.
  it('stays within the recommended tool count', () => {
    const tools = KPI_NAMES.filter((name) => (KPIS[name] as KpiDefinition).mcp !== false);
    expect(tools.length).toBeLessThanOrEqual(30);
  });

  // Every KPI keeps a route, alongside the two non-KPI endpoints (/health and the catalogue).
  it('still documents every KPI as a route', () => {
    expect(Object.keys(doc.paths)).toHaveLength(KPI_NAMES.length + 2);
  });
});
