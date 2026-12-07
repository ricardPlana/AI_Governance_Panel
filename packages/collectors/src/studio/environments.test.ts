import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { findLeaksInFile } from '@aigov/core';
import { describe, expect, it } from 'vitest';

import {
  capacityFact,
  envClassOf,
  normalizeDataverseUrl,
  parseCreditEntitlement,
  parseEnvironments,
  planEnvironments,
  type CreditEntitlementResponse,
  type EnvironmentRecord,
} from './environments.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/studio');
const readJson = <T>(name: string): T =>
  JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as T;

const records = readJson<{ value: EnvironmentRecord[] }>('environments.json').value;
const entitlement = readJson<CreditEntitlementResponse>('credit-entitlement.json');
const LOADED = new Date('2026-08-16T05:00:00.000Z');

describe('fixtures', () => {
  it('carry no identifiers', () => {
    for (const name of ['environments.json', 'credit-entitlement.json']) {
      expect(findLeaksInFile(join(FIXTURES, name))).toEqual([]);
    }
  });
});

describe('parseEnvironments', () => {
  const environments = parseEnvironments(records);

  it('returns every environment, with or without Dataverse', () => {
    expect(environments).toHaveLength(4);
  });

  it('normalizes Dataverse URLs so an override matches whatever spelling it was typed in', () => {
    expect(environments.map((e) => e.dataverseUrl)).toEqual([
      'https://redacted-env-prod.crm4.dynamics.com',
      'https://redacted-env-sandbox.crm4.dynamics.com',
      'https://redacted-env-default.crm4.dynamics.com',
      null,
    ]);
  });

  it('drops a record with no id rather than inventing one', () => {
    expect(parseEnvironments([{ displayName: 'x' }])).toEqual([]);
  });
});

describe('planEnvironments', () => {
  const environments = parseEnvironments(records);

  it('collects every Dataverse environment when there is no override', () => {
    const plan = planEnvironments(environments, null);
    expect(plan.map((p) => p.action)).toEqual(['collect', 'collect', 'collect', 'no_dataverse']);
  });

  // An environment left out on purpose must still be visible as such — otherwise "we did not look"
  // renders exactly like "there is nothing there".
  it('records environments outside the override as skipped rather than dropping them', () => {
    const plan = planEnvironments(environments, ['HTTPS://redacted-env-prod.crm4.dynamics.com/']);
    expect(plan.map((p) => p.action)).toEqual(['collect', 'skipped', 'skipped', 'no_dataverse']);
  });
});

describe('envClassOf', () => {
  it('maps the platform environment types', () => {
    expect(envClassOf('Production')).toBe('production');
    expect(envClassOf('Sandbox')).toBe('sandbox');
    expect(envClassOf('Default')).toBe('default');
    expect(envClassOf('SubscriptionBasedTrial')).toBe('trial');
  });

  it('leaves an unknown type unclassified', () => {
    expect(envClassOf('Teams')).toBeNull();
    expect(envClassOf(null)).toBeNull();
  });
});

describe('normalizeDataverseUrl', () => {
  it('ignores case and trailing slashes', () => {
    expect(normalizeDataverseUrl(' https://X.crm4.dynamics.com// ')).toBe(
      'https://x.crm4.dynamics.com',
    );
  });
});

describe('parseCreditEntitlement', () => {
  it('reads the tenant capacity', () => {
    expect(parseCreditEntitlement(entitlement)).toEqual({
      entitled: 50000,
      consumedMonthToDate: 1234.56,
      consumedAsOf: '2026-08-15',
      allocated: 8000,
      available: 48765.44,
      status: 'WithinCapacity',
      payGoConsumedMonthToDate: 0,
    });
  });

  // Stored as a running monthly total. Any other window under that name would be a wrong number
  // that looks right.
  it('refuses a consumption window other than month to date', () => {
    const daily = structuredClone(entitlement) as {
      entitlement: { capacity: { consumed: { consumptionType: string } } };
    };
    daily.entitlement.capacity.consumed.consumptionType = 'Daily';
    expect(() => parseCreditEntitlement(daily)).toThrow(/Daily/);
  });

  it('fails on a response with no capacity block', () => {
    expect(() => parseCreditEntitlement({})).toThrow(/capacity/);
  });
});

describe('capacityFact', () => {
  const capacity = parseCreditEntitlement(entitlement);

  it('is a tenant-grain snapshot keyed on the day it was read', () => {
    const fact = capacityFact(capacity, LOADED, LOADED);
    expect(fact['Grain']).toBe('tenant');
    expect(fact['DateKey']).toBe(20260816);
    expect(fact['ConsumedMtd']).toBe(1234.56);
  });

  it('converges when the same day is read twice', () => {
    const later = new Date('2026-08-16T23:00:00.000Z');
    expect(capacityFact(capacity, LOADED, LOADED)['RowKey']).toBe(
      capacityFact(capacity, later, later)['RowKey'],
    );
  });
});
