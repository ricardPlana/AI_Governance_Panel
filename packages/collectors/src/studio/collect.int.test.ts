/**
 * M6 Definition of Done, proven against a real SQL Server.
 *
 * Dataverse and PPAC are served from fixtures. The live half of the DoD — credits reconcile with
 * the PPAC screen — needs a tenant and a downloaded export.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { closePool, query, type TokenClient } from '@aigov/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  collectStudioCapacity,
  collectStudioEnvironments,
  collectStudioInventory,
  collectStudioTranscripts,
  ingestStudioCreditsCsv,
  recordEnvironmentAccess,
} from './collect.js';

/** A Power Platform API client answering from fixtures. */
function fixturePowerPlatform(): TokenClient {
  return {
    baseUrl: 'https://api.powerplatform.test',
    request: async (path: string) => {
      if (path.startsWith('/environmentmanagement/environments')) {
        return new Response(read('environments.json'), { status: 200 });
      }
      if (path.startsWith('/licensing/entitlements/MCSMessages')) {
        return new Response(read('credit-entitlement.json'), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    },
  };
}

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/studio');
const read = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const NOW = new Date('2026-08-16T09:00:00.000Z');
const ENV = {
  environmentId: 'feedface-e0v1-4000-8000-000000000001',
  displayName: 'redacted-env-prod',
  envClass: 'production',
} as const;
/** Transcript and inventory state is kept per environment (migration 0013). */
const TRANSCRIPTS = `studio-transcripts:${ENV.environmentId}`;
const BOT2 = 'feedface-b0t2-4000-8000-00000000bbbb';

/** A Dataverse client answering each entity set from a fixture, recording what it was asked. */
function fixtureDataverse(): TokenClient & { requestedPaths: string[] } {
  const requestedPaths: string[] = [];
  return {
    baseUrl: 'https://org.crm.dynamics.test/api/data/v9.2',
    requestedPaths,
    request: async (path: string) => {
      requestedPaths.push(path);
      if (path.startsWith('/conversationtranscripts')) {
        return new Response(read('transcripts.json'), { status: 200 });
      }
      if (path.startsWith('/botcomponents')) {
        return new Response(read('botcomponents.json'), { status: 200 });
      }
      if (path.startsWith('/bots')) {
        return new Response(read('bots.json'), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    },
  };
}

async function consumption(): Promise<{ Unit: string; n: number; qty: number }[]> {
  return query<{ Unit: string; n: number; qty: number }>(
    `SELECT Unit, COUNT(*) AS n, SUM(Quantity) AS qty FROM panel.FactConsumption
     WHERE Collector LIKE 'studio-%' GROUP BY Unit ORDER BY Unit`,
  );
}

async function reset(): Promise<void> {
  await query(`DELETE FROM panel.FactConsumption WHERE Collector LIKE 'studio-%'`);
  await query(`DELETE FROM panel.FactGovernance WHERE Collector LIKE 'studio-%'`);
  await query(`DELETE FROM panel.FactCreditCapacity WHERE Collector LIKE 'studio-%'`);
  await query(`DELETE FROM panel.CollectorState WHERE Collector LIKE 'studio-%'`);
  await query(`DELETE FROM panel.DimEnvironment WHERE EnvironmentId LIKE 'feedface-%'`);
  await query(`DELETE FROM panel.DimAgent WHERE SurfaceKey = 3`);
}

beforeAll(reset, 120_000);

afterAll(async () => {
  await reset();
  await closePool();
});

describe('transcripts', () => {
  it('loads session counts and registers the agents involved', async () => {
    const dataverse = fixtureDataverse();
    const result = await collectStudioTranscripts(dataverse, ENV, NOW);
    expect(result.rowsWritten).toBeGreaterThan(0);

    const sessions = (await consumption()).find((r) => r.Unit === 'session');
    expect(sessions?.n).toBe(2);
    expect(Number(sessions?.qty)).toBe(3);
  });

  // The enforcement point for docs/privacy.md rule 1, asserted against the URL actually issued
  // rather than against a constant — a refactor that reintroduced `content` would pass a test on
  // TRANSCRIPT_SELECT alone.
  it('never asks Dataverse for the content column', async () => {
    const dataverse = fixtureDataverse();
    await query(`DELETE FROM panel.CollectorState WHERE Collector = @c`, { c: TRANSCRIPTS });
    await collectStudioTranscripts(dataverse, ENV, NOW);

    const transcriptRequests = dataverse.requestedPaths.filter((p) =>
      p.startsWith('/conversationtranscripts'),
    );
    expect(transcriptRequests.length).toBeGreaterThan(0);
    for (const path of transcriptRequests) {
      expect(path).not.toMatch(/content/i);
      expect(path).toMatch(/\$select=/);
    }
  });

  it('advances the watermark to the newest record seen, not the run time', async () => {
    const rows = await query<{ WatermarkValue: string }>(
      `SELECT WatermarkValue FROM panel.CollectorState WHERE Collector = @c`,
      { c: TRANSCRIPTS },
    );
    expect(rows[0]?.WatermarkValue).toBe('2026-08-14T11:05:00Z');
  });
});

describe('inventory and governance', () => {
  it('writes a dated governance snapshot per agent', async () => {
    const result = await collectStudioInventory(fixtureDataverse(), ENV, NOW);
    expect(result.rowsWritten).toBe(3);

    const rows = await query<{ n: number; unowned: number }>(
      `SELECT COUNT(*) AS n, SUM(CASE WHEN OwnerPresent = 0 THEN 1 ELSE 0 END) AS unowned
       FROM panel.FactGovernance WHERE Collector = 'studio-inventory'`,
    );
    expect(rows[0]?.n).toBe(3);
    expect(rows[0]?.unowned).toBe(2);
  });

  it('records the owner on the agent dimension where one exists', async () => {
    const rows = await query<{ AgentId: string; Owner: string | null }>(
      `SELECT AgentId, Owner FROM panel.DimAgent WHERE SurfaceKey = 3 ORDER BY AgentId`,
    );
    expect(rows.length).toBe(3);
    expect(rows.find((r) => r.AgentId === BOT2)?.Owner).toBeNull();
  });
});

describe('PPAC credits', () => {
  it('ingests the export', async () => {
    const result = await ingestStudioCreditsCsv(read('ppac-credits.csv'), NOW);
    expect(result.rowsWritten).toBe(4);

    const credits = (await consumption()).find((r) => r.Unit === 'copilot_credit');
    expect(credits?.n).toBe(4);
    expect(Number(credits?.qty)).toBe(2613);
  });

  it('skips a re-uploaded identical file', async () => {
    const result = await ingestStudioCreditsCsv(read('ppac-credits.csv'), NOW);
    expect(result.rowsWritten).toBe(0);
    expect(result.skipped).toBe('file already ingested');
  });
});

describe('re-collection', () => {
  it('converges across all three Studio collectors', async () => {
    const before = await consumption();
    const dataverse = fixtureDataverse();

    await query(`DELETE FROM panel.CollectorState WHERE Collector = @c`, { c: TRANSCRIPTS });
    await collectStudioTranscripts(dataverse, ENV, NOW);
    await collectStudioInventory(dataverse, ENV, NOW);

    expect(await consumption()).toEqual(before);

    const governance = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM panel.FactGovernance WHERE Collector = 'studio-inventory'`,
    );
    expect(governance[0]?.n).toBe(3);
  });
});

describe('failure handling', () => {
  it('leaves the watermark intact and counts the failure', async () => {
    const before = await query<{ WatermarkValue: string }>(
      `SELECT WatermarkValue FROM panel.CollectorState WHERE Collector = @c`,
      { c: TRANSCRIPTS },
    );

    const broken: TokenClient = {
      baseUrl: 'https://org.crm.dynamics.test/api/data/v9.2',
      request: async () => new Response('throttled', { status: 429 }),
    };
    await expect(collectStudioTranscripts(broken, ENV, NOW)).rejects.toThrow(/HTTP 429/);

    const after = await query<{ WatermarkValue: string; ConsecutiveFailures: number }>(
      `SELECT WatermarkValue, ConsecutiveFailures FROM panel.CollectorState
       WHERE Collector = @c`,
      { c: TRANSCRIPTS },
    );
    expect(after[0]?.WatermarkValue).toBe(before[0]?.WatermarkValue);
    expect(after[0]?.ConsecutiveFailures).toBe(1);
  });
});

describe('environment discovery', () => {
  it('records environments it will not read, with the reason', async () => {
    const { plans } = await collectStudioEnvironments(fixturePowerPlatform(), [
      'https://redacted-env-prod.crm4.dynamics.com',
    ]);
    expect(plans.map((p) => p.action)).toEqual(['collect', 'skipped', 'skipped', 'no_dataverse']);

    const rows = await query<{ EnvironmentId: string; AccessStatus: string }>(
      `SELECT EnvironmentId, AccessStatus FROM panel.DimEnvironment
       WHERE EnvironmentId LIKE 'feedface-%' ORDER BY EnvironmentId`,
    );
    // The one to collect is recorded once its access is known, not before.
    expect(rows.map((r) => r.AccessStatus)).toEqual(['skipped', 'skipped', 'no_dataverse']);
  });

  it('records a refused environment as forbidden, never as empty', async () => {
    const { plans } = await collectStudioEnvironments(fixturePowerPlatform(), null);
    const prod = plans.find((p) => p.action === 'collect');
    if (!prod) throw new Error('fixture has no collectable environment');
    await recordEnvironmentAccess(prod.environment, 'forbidden');

    const rows = await query<{ AccessStatus: string }>(
      `SELECT AccessStatus FROM panel.DimEnvironment WHERE EnvironmentId = @id`,
      { id: prod.environment.environmentId },
    );
    expect(rows[0]?.AccessStatus).toBe('forbidden');
  });

  it('ties inventory agents to their environment and keeps the owner when sessions arrive', async () => {
    await collectStudioInventory(fixtureDataverse(), ENV, NOW);
    await query(`DELETE FROM panel.CollectorState WHERE Collector = @c`, { c: TRANSCRIPTS });
    await collectStudioTranscripts(fixtureDataverse(), ENV, NOW);

    const rows = await query<{ EnvironmentId: string; IsManaged: boolean; Owner: string | null }>(
      `SELECT EnvironmentId, IsManaged, Owner FROM panel.DimAgent
       WHERE SurfaceKey = 3 AND AgentId = 'feedface-b0t1-4000-8000-00000000aaaa'`,
    );
    expect(rows[0]?.EnvironmentId).toBe(ENV.environmentId);
    expect(rows[0]?.IsManaged).toBe(false);
    // Sessions know nothing about owners; collecting them must not erase the inventory's.
    expect(rows[0]?.Owner).toBe('redacted-owner-one');
  });
});

describe('credit capacity', () => {
  it('writes one tenant snapshot per day, converging on a re-run', async () => {
    await collectStudioCapacity(fixturePowerPlatform(), NOW);
    await collectStudioCapacity(fixturePowerPlatform(), new Date(NOW.getTime() + 3_600_000));

    const rows = await query<{ n: number; ConsumedMtd: number; Grain: string }>(
      `SELECT COUNT(*) OVER () AS n, ConsumedMtd, Grain FROM panel.FactCreditCapacity
       WHERE Collector = 'studio-capacity'`,
    );
    expect(rows[0]?.n).toBe(1);
    expect(Number(rows[0]?.ConsumedMtd)).toBe(1234.56);
    expect(rows[0]?.Grain).toBe('tenant');
  });
});
