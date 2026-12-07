import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { KPIS, KPI_NAMES, kpisForScope } from './registry.js';

const VIEWS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../../db/views');

/** Every `vw_Kpi_*` actually defined in SQL. */
function viewsOnDisk(): string[] {
  const names: string[] = [];
  for (const file of readdirSync(VIEWS_DIR).filter((f) => f.endsWith('.sql'))) {
    const sql = readFileSync(join(VIEWS_DIR, file), 'utf8');
    for (const match of sql.matchAll(/CREATE OR ALTER VIEW\s+panel\.(vw_Kpi_\w+)/gi)) {
      if (match[1]) names.push(match[1]);
    }
  }
  return names.sort();
}

describe('KPI registry ↔ SQL views parity', () => {
  // This is the mechanical enforcement of the single-definition rule. Without it, "every KPI is a
  // view" is a convention that decays the first time someone is in a hurry.
  it('every view on disk has a registry entry', () => {
    const registered = new Set<string>(KPI_NAMES.map((n) => KPIS[n].view));
    const orphans = viewsOnDisk().filter((v) => !registered.has(v));
    expect(orphans, `views with no registry entry: ${orphans.join(', ')}`).toEqual([]);
  });

  it('every registry entry points at a view that exists', () => {
    const onDisk = new Set<string>(viewsOnDisk());
    const dangling = KPI_NAMES.filter((n) => !onDisk.has(KPIS[n].view));
    expect(dangling, `registry entries with no view: ${dangling.join(', ')}`).toEqual([]);
  });

  it('defines a non-trivial set of measures', () => {
    expect(KPI_NAMES.length).toBeGreaterThanOrEqual(20);
  });
});

describe('KPI definitions', () => {
  it('names every view with the vw_Kpi_ prefix', () => {
    for (const name of KPI_NAMES) expect(KPIS[name].view).toMatch(/^vw_Kpi_/);
  });

  it('gives every measure a description a reader could act on', () => {
    for (const name of KPI_NAMES) expect(KPIS[name].description.length).toBeGreaterThan(30);
  });

  it('gives every measure a deterministic ordering', () => {
    for (const name of KPI_NAMES) expect(KPIS[name].orderBy.trim().length).toBeGreaterThan(0);
  });

  it('assigns every measure to exactly one page', () => {
    const pages = new Set(KPI_NAMES.map((n) => KPIS[n].page));
    expect(pages.size).toBeGreaterThanOrEqual(7);
  });
});

describe('scope', () => {
  // The role boundary is only as good as this flag. A measure that names individuals but is
  // marked aggregate would be served to Panel.Exec, silently.
  it('marks the measures that name individuals as personal', () => {
    expect(KPIS.reclaimCandidates.scope).toBe('personal');
    expect(KPIS.idleSeats.scope).toBe('personal');
    expect(KPIS.githubPremiumUsage.scope).toBe('personal');
  });

  // Client totals are aggregates; who worked for a client, and their conversations, are not
  // (docs/privacy.md, "Cowork projects and conversations").
  it('keeps the people behind a Cowork client total to Panel.Admin', () => {
    expect(KPIS.coworkClientPeople.scope).toBe('personal');
    expect(KPIS.coworkConversations.scope).toBe('personal');
    expect(KPIS.coworkAttributionPeople.scope).toBe('personal');
    const execVisible = kpisForScope(false);
    expect(execVisible).toContain('coworkClients');
    expect(execVisible).toContain('coworkClientGaps');
    expect(execVisible).not.toContain('coworkClientPeople');
    expect(execVisible).not.toContain('coworkConversations');
  });

  // The scope flag only holds if the view behind an aggregate measure never selects a person. This
  // reads the view bodies themselves, so a column added later is caught here and not by an Exec.
  it('selects no person column in an aggregate Cowork client view', () => {
    const sql = readFileSync(join(VIEWS_DIR, '087_cowork_clients.sql'), 'utf8');
    const bodies = sql.split(/^GO\s*$/m);
    const aggregate = KPI_NAMES.filter(
      (n) => KPIS[n].page === 'clients' && KPIS[n].scope === 'aggregate',
    );
    expect(aggregate.length).toBeGreaterThan(0);
    for (const name of aggregate) {
      const body = bodies.find((b) => b.includes(`VIEW panel.${KPIS[name].view} AS`));
      expect(body, `${KPIS[name].view} not found`).toBeDefined();
      expect(body, KPIS[name].view).not.toMatch(/PrincipalId|PersonName|DisplayName|\bUpn\b/);
    }
  });

  it('marks aggregate measures as aggregate', () => {
    expect(KPIS.totalCostDaily.scope).toBe('aggregate');
    expect(KPIS.budgetStatus.scope).toBe('aggregate');
  });

  it('withholds every personal measure from an aggregate-only role', () => {
    const execVisible = kpisForScope(false);
    expect(execVisible).not.toContain('reclaimCandidates');
    expect(execVisible).not.toContain('idleSeats');
    expect(execVisible).not.toContain('githubPremiumUsage');
    expect(execVisible).toContain('totalCostDaily');
  });

  it('grants everything to an admin role', () => {
    expect(kpisForScope(true).length).toBe(KPI_NAMES.length);
  });
});
