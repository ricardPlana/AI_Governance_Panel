import { describe, expect, it } from 'vitest';

import {
  AccountClassesConfig,
  AlertsConfig,
  BudgetsConfig,
  RatesConfig,
  SURFACE_KEYS,
  parseConfig,
} from './schemas.js';

const validRates = {
  unitRates: [
    {
      surface: 'GitHubCopilot',
      unit: 'premium_request',
      currency: 'USD',
      ratePerUnit: 0.04,
      validFrom: '2026-01-01',
    },
  ],
  fxRates: [{ currency: 'USD', validFrom: '2026-01-01', eurPer1: 0.92 }],
};

describe('RatesConfig', () => {
  it('accepts a well-formed file', () => {
    const parsed = parseConfig(RatesConfig, validRates, 'rates.json');
    expect(parsed.unitRates[0]?.ratePerUnit).toBe(0.04);
  });

  it('rejects an unknown surface', () => {
    expect(() =>
      parseConfig(
        RatesConfig,
        { ...validRates, unitRates: [{ ...validRates.unitRates[0], surface: 'Bard' }] },
        'rates.json',
      ),
    ).toThrow(/surface/);
  });

  it('rejects a malformed date rather than silently coercing it', () => {
    expect(() =>
      parseConfig(
        RatesConfig,
        { ...validRates, unitRates: [{ ...validRates.unitRates[0], validFrom: '01/01/2026' }] },
        'rates.json',
      ),
    ).toThrow(/YYYY-MM-DD/);
  });

  // A zero FX rate would silently zero out every euro figure derived through it.
  it('rejects a non-positive FX rate', () => {
    expect(() =>
      parseConfig(
        RatesConfig,
        { ...validRates, fxRates: [{ currency: 'USD', validFrom: '2026-01-01', eurPer1: 0 }] },
        'rates.json',
      ),
    ).toThrow();
  });

  it('names the offending path in the error', () => {
    expect(() => parseConfig(RatesConfig, { unitRates: [], fxRates: [] }, 'rates.json')).toThrow(
      /unitRates/,
    );
  });
});

describe('BudgetsConfig', () => {
  it('defaults the warning threshold to 80%', () => {
    const parsed = parseConfig(
      BudgetsConfig,
      { monthly: [{ surface: 'Foundry', budgetEur: 1000 }] },
      'budgets.json',
    );
    expect(parsed.monthly[0]?.warnAtPct).toBe(80);
  });
});

describe('AlertsConfig', () => {
  it('applies defaults for an empty file', () => {
    const parsed = parseConfig(AlertsConfig, {}, 'alerts.json');
    expect(parsed.channel).toBe('teams');
    expect(parsed.rules.collectorStale).toBe(true);
  });

  // The URL is a bearer credential; the config holds the env var name, not the secret.
  it('holds an env var name rather than a webhook URL', () => {
    const parsed = parseConfig(AlertsConfig, {}, 'alerts.json');
    expect(parsed.webhookEnvVar).not.toMatch(/^https?:/);
  });
});

describe('SURFACE_KEYS', () => {
  it('matches the seeded panel.DimSurface rows', () => {
    expect(SURFACE_KEYS).toEqual({
      GitHubCopilot: 1,
      M365Copilot: 2,
      CopilotStudio: 3,
      Foundry: 4,
    });
  });
});

describe('AccountClassesConfig', () => {
  const rule = {
    matchOn: 'upn',
    pattern: 'room-%',
    class: 'room',
    reason: 'Meeting rooms; the display name carries the capacity instead.',
  };

  it('accepts a rule matching on either the UPN or the display name', () => {
    for (const matchOn of ['upn', 'displayName']) {
      expect(() =>
        parseConfig(AccountClassesConfig, { rules: [{ ...rule, matchOn }] }, 't'),
      ).not.toThrow();
    }
  });

  it('refuses a class of "person"', () => {
    // An account is a person when nothing claims otherwise. A rule asserting personhood would be
    // a claim this data cannot support, and would let one bad pattern re-admit a meeting room.
    expect(() =>
      parseConfig(AccountClassesConfig, { rules: [{ ...rule, class: 'person' }] }, 't'),
    ).toThrow();
  });

  it('refuses a rule with no reason worth reading', () => {
    // The reason is published next to the excluded account. Without it the count shrinks and
    // nobody can say why, which is the failure this classification exists to avoid.
    expect(() =>
      parseConfig(AccountClassesConfig, { rules: [{ ...rule, reason: 'room' }] }, 't'),
    ).toThrow();
  });

  it('refuses an empty rule set rather than silently classifying nobody', () => {
    expect(() => parseConfig(AccountClassesConfig, { rules: [] }, 't')).toThrow();
  });
});
