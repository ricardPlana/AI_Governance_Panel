import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { dateKeyToIso, findLeaksInFile, toEur, type FxTable } from '@aigov/core';
import { describe, expect, it } from 'vitest';

import { costFacts, indexColumns, parseCostQuery, resourceLeaf } from './cost.js';
import {
  deploymentOf,
  deploymentsFrom,
  parseTokenMetrics,
  timestampToDateKey,
  tokenFacts,
  type MetricsResponse,
} from './metrics.js';
import type { CostQueryResponse } from './cost.js';

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tests/fixtures/foundry',
);
const readJson = <T>(name: string): T =>
  JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as T;

const metrics = readJson<MetricsResponse>('monitor-metrics.json');
const costEur = readJson<CostQueryResponse>('cost-query.json');
const costUsd = readJson<CostQueryResponse>('cost-query-usd.json');
const LOADED = new Date('2026-08-16T00:00:00.000Z');

const RATES: FxTable = new Map([
  [
    'USD',
    [
      { currency: 'USD', validFrom: '2026-06-01', eurPer1: 0.92 },
      { currency: 'USD', validFrom: '2026-01-01', eurPer1: 0.95 },
    ],
  ],
]);

describe('fixtures', () => {
  it('contain no unredacted identifiers', () => {
    for (const file of ['monitor-metrics.json', 'cost-query.json', 'cost-query-usd.json']) {
      expect(findLeaksInFile(readFileSync(join(FIXTURES, file), 'utf8'))).toEqual([]);
    }
  });
});

describe('parseTokenMetrics', () => {
  const readings = parseTokenMetrics(metrics);

  it('maps Azure metric names onto storage units', () => {
    expect(new Set(readings.map((r) => r.unit))).toEqual(new Set(['token_in', 'token_out']));
  });

  it('ignores metrics it does not model rather than guessing a unit', () => {
    expect(readings.some((r) => r.quantity === 99)).toBe(false);
  });

  // Azure Monitor returns an entry for every interval whether or not anything happened. Reading a
  // missing total as zero would manufacture a dense series of zeroes and make the §5.6 anomaly
  // detector (day > μ+3σ) fire on the first real day of traffic.
  it('skips datapoints with no total instead of storing a zero', () => {
    const embeddings = readings.filter((r) => r.deploymentId === 'embeddings-prod');
    expect(embeddings).toHaveLength(1);
    expect(embeddings[0]?.dateKey).toBe(20260813);
  });

  it('splits readings by deployment and day', () => {
    const gpt = readings.filter((r) => r.deploymentId === 'gpt-4o-prod' && r.unit === 'token_in');
    expect(gpt.map((r) => [r.dateKey, r.quantity])).toEqual([
      [20260813, 1250000],
      [20260814, 980000],
    ]);
  });

  it('reads the deployment from dimension metadata', () => {
    expect(
      deploymentOf({ metadatavalues: [{ name: { value: 'ModelDeploymentName' }, value: 'x' }] }),
    ).toBe('x');
    expect(deploymentOf({ metadatavalues: [] })).toBeNull();
  });

  it('converts timestamps to UTC date keys', () => {
    expect(timestampToDateKey('2026-08-13T23:00:00Z')).toBe(20260813);
    expect(() => timestampToDateKey('nonsense')).toThrow(/Unparseable/);
  });
});

describe('tokenFacts', () => {
  const readings = parseTokenMetrics(metrics);
  const keys = new Map([
    ['gpt-4o-prod', 1],
    ['embeddings-prod', 2],
  ]);

  // Foundry meters deployments; the credential calling one is normally an application, not a
  // person. There is no principal to attribute to and inventing one would be a fabrication.
  it('emits agent-grain rows with no principal', () => {
    const facts = tokenFacts(readings, keys, LOADED);
    expect(facts.every((f) => f['Grain'] === 'agent')).toBe(true);
    expect(facts.every((f) => f['PrincipalKey'] === null)).toBe(true);
    expect(facts.every((f) => f['AgentKey'] !== null)).toBe(true);
  });

  // Multiplying tokens by a list price disagrees with the invoice once reservations and regional
  // pricing are involved. The billed figure is the one Finance recognises.
  it('leaves cost null — money comes from Cost Management, not a list price', () => {
    const facts = tokenFacts(readings, keys, LOADED);
    expect(facts.every((f) => f['Cost'] === null && f['CostEur'] === null)).toBe(true);
  });

  it('gives token_in and token_out distinct keys for the same deployment-day', () => {
    const facts = tokenFacts(readings, keys, LOADED);
    expect(new Set(facts.map((f) => f['RowKey'])).size).toBe(facts.length);
  });

  it('registers deployments as Azure-sourced agents', () => {
    const agents = deploymentsFrom(readings, 'prod');
    expect(agents.map((a) => a.agentId).sort()).toEqual(['embeddings-prod', 'gpt-4o-prod']);
    expect(agents.every((a) => a.source === 'Azure')).toBe(true);
  });
});

describe('parseCostQuery', () => {
  // Cost Management orders columns by query and has changed that order between API versions.
  // Reading by position is the classic way to silently swap cost and date.
  it('locates columns by name, not position', () => {
    const eur = parseCostQuery(costEur);
    const usd = parseCostQuery(costUsd);
    expect(eur[0]?.cost).toBe(184.52);
    // Same data, completely different column order.
    expect(usd[0]?.cost).toBe(200);
    expect(usd[0]?.dateKey).toBe(20260813);
  });

  it('derives the deployment from the resource id', () => {
    expect(resourceLeaf('/subscriptions/x/resourcegroups/rg/accounts/gpt-4o-prod')).toBe(
      'gpt-4o-prod',
    );
    expect(parseCostQuery(costEur)[0]?.deploymentId).toBe('gpt-4o-prod');
  });

  it('throws when a required column disappears', () => {
    expect(() =>
      parseCostQuery({ properties: { columns: [{ name: 'Foo' }], rows: [[1]] } }),
    ).toThrow(/missing column\(s\): cost, usagedate/);
  });

  // A billed row with no currency cannot be converted and would drop silently out of every euro
  // total, so it never enters the pipeline.
  it('drops rows with no currency rather than storing an unconvertible amount', () => {
    const noCurrency: CostQueryResponse = {
      properties: {
        columns: [{ name: 'Cost' }, { name: 'UsageDate' }, { name: 'ResourceId' }],
        rows: [[10, 20260813, '/a/b/c']],
      },
    };
    expect(parseCostQuery(noCurrency)).toEqual([]);
  });

  it('indexes columns case-insensitively', () => {
    expect(indexColumns([{ name: 'UsageDate' }, { name: 'Cost' }])).toEqual({
      usagedate: 0,
      cost: 1,
    });
  });
});

describe('costFacts and currency conversion (amendment A2)', () => {
  const keys = new Map([
    ['gpt-4o-prod', 1],
    ['embeddings-prod', 2],
  ]);

  it('marks rows as billed, not computed', () => {
    const facts = costFacts(parseCostQuery(costEur), keys, RATES, LOADED);
    expect(facts.every((f) => f['CostSource'] === 'billed')).toBe(true);
    expect(facts.every((f) => f['Unit'] === 'billed_cost')).toBe(true);
  });

  it('passes euros through unchanged', () => {
    const facts = costFacts(parseCostQuery(costEur), keys, RATES, LOADED);
    expect(facts[0]?.['CostEur']).toBe(184.52);
    expect(facts[0]?.['Currency']).toBe('EUR');
  });

  it('converts a foreign currency at the rate in force on that date', () => {
    const facts = costFacts(parseCostQuery(costUsd), keys, RATES, LOADED);
    // 2026-08-13 falls under the 2026-06-01 rate of 0.92, not the older 0.95.
    expect(facts[0]?.['CostEur']).toBeCloseTo(184.0);
    expect(facts[0]?.['Cost']).toBe(200);
  });

  // Falling back to parity would understate spend by roughly a tenth while looking entirely
  // plausible. A null shows up as absent data, which someone notices.
  it('leaves CostEur null when no rate covers the date', () => {
    const facts = costFacts(parseCostQuery(costUsd), keys, new Map(), LOADED);
    expect(facts[0]?.['CostEur']).toBeNull();
    expect(facts[0]?.['Cost']).toBe(200);
  });

  it('keeps the native amount so the conversion stays auditable', () => {
    const facts = costFacts(parseCostQuery(costUsd), keys, RATES, LOADED);
    expect(facts[0]?.['Quantity']).toBe(200);
    expect(facts[0]?.['Currency']).toBe('USD');
  });
});

describe('toEur', () => {
  it('picks the most recent rate not after the cost date', () => {
    expect(toEur(100, 'USD', '2026-08-13', RATES)).toBeCloseTo(92);
    expect(toEur(100, 'USD', '2026-03-01', RATES)).toBeCloseTo(95);
  });

  // Restating history must not silently move last quarter's totals.
  it('returns null for a date before any rate exists', () => {
    expect(toEur(100, 'USD', '2025-01-01', RATES)).toBeNull();
  });

  it('treats EUR as identity without needing a row', () => {
    expect(toEur(100, 'EUR', '2026-08-13', new Map())).toBe(100);
  });

  it('returns null for a missing amount or currency', () => {
    expect(toEur(null, 'USD', '2026-08-13', RATES)).toBeNull();
    expect(toEur(100, null, '2026-08-13', RATES)).toBeNull();
  });

  it('converts date keys to the ISO form effective-dating compares on', () => {
    expect(dateKeyToIso(20260813)).toBe('2026-08-13');
    expect(() => dateKeyToIso(202608)).toThrow(/Not a date key/);
  });
});
