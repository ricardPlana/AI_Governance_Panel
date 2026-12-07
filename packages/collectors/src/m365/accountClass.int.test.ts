/**
 * Classifying the coverage list, proven against a real SQL Server.
 *
 * `vw_Kpi_CopilotCoverage` reports every account active in Microsoft 365 with no Copilot licence.
 * Among them sit meeting rooms, printers, scanners, shared mailboxes and external guests. Presented as "people who need a licence" that number is wrong in the
 * expensive direction.
 *
 * What is pinned here is not only that they are classified, but that they are **not dropped**: the
 * two counts must differ by exactly the accounts that carry a class, so the difference can always
 * be accounted for. A test asserting only `LicenceCandidate` would pass just as happily against a
 * view that deleted the rows.
 */
import { closePool, query, writeFacts, FACT_TENANT_PRODUCT, rowKey } from '@aigov/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const DAY = 20260816;
const LOADED = new Date('2026-08-20T00:00:00.000Z');

/** Recent enough to be "active" in the view's 28-day window whenever this runs. */
const ACTIVE_DATE = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);

interface Account {
  readonly upn: string;
  readonly displayName: string;
  readonly product: string;
}

const ACCOUNTS: readonly Account[] = [
  {
    upn: 'a.person@test.local',
    displayName: 'A Person',
    product: 'MICROSOFT 365 E3 EEA (NO TEAMS)',
  },
  { upn: 'holder@test.local', displayName: 'Licence Holder', product: 'MICROSOFT 365 COPILOT' },
  // One of each non-person class, matched by the rules in config/account-classes.json.
  {
    upn: 'room-small@test.local',
    displayName: 'Delta (8)',
    product: 'MICROSOFT TEAMS ROOMS PRO',
  },
  {
    upn: 'printer-floor2@test.local',
    displayName: 'Printer Floor 2',
    product: 'MICROSOFT 365 E3 EEA (NO TEAMS)',
  },
  {
    upn: 'no-reply@test.local',
    displayName: 'No Reply',
    product: 'MICROSOFT 365 E3 EEA (NO TEAMS)',
  },
  // UPN indistinguishable from a person's; only the display name gives it away.
  {
    upn: 'jsmith@test.local',
    displayName: 'Department Administration',
    product: 'MICROSOFT 365 E3 EEA (NO TEAMS)',
  },
  {
    upn: 'guest_partner.com#EXT#@test.local',
    displayName: 'Guest Person',
    product: 'MICROSOFT 365 E3 EEA (NO TEAMS)',
  },
];

async function reset(): Promise<void> {
  await query(`DELETE FROM panel.FactTenantProduct`);
}

beforeAll(async () => {
  await reset();
  await writeFacts(
    FACT_TENANT_PRODUCT,
    ACCOUNTS.map((a) => ({
      RowKey: rowKey('FactTenantProduct', DAY, a.upn, a.product),
      DateKey: DAY,
      Upn: a.upn,
      DisplayName: a.displayName,
      Product: a.product,
      IsDeleted: false,
      LastActivityDate: ACTIVE_DATE,
      Kind: 'entitlement',
      Quantity: null,
      Collector: 'm365-tenant-products',
      LoadedUtc: LOADED,
    })),
  );
}, 120_000);

afterAll(async () => {
  await reset();
  await closePool();
});

interface CoverageRow {
  readonly Upn: string;
  readonly AccountClass: string;
  readonly ClassReason: string | null;
  readonly ActiveWithoutCopilot: number;
  readonly LicenceCandidate: number;
}

const coverage = (): Promise<CoverageRow[]> =>
  query<CoverageRow>(
    `SELECT Upn, AccountClass, ClassReason, ActiveWithoutCopilot, LicenceCandidate
     FROM panel.vw_Kpi_CopilotCoverage ORDER BY Upn`,
  );

describe('account classification', () => {
  it('classifies rooms, devices, service and shared accounts, and guests', async () => {
    const rows = await coverage();
    const classOf = (upn: string): string | undefined =>
      rows.find((r) => r.Upn === upn)?.AccountClass;

    expect(classOf('a.person@test.local')).toBe('person');
    expect(classOf('holder@test.local')).toBe('person');
    expect(classOf('room-small@test.local')).toBe('room');
    expect(classOf('printer-floor2@test.local')).toBe('device');
    expect(classOf('no-reply@test.local')).toBe('service');
    expect(classOf('guest_partner.com#EXT#@test.local')).toBe('external_guest');
  });

  it('classifies a shared mailbox whose UPN looks like a person', async () => {
    // 'jsmith' would pass any UPN heuristic. Matching the display name is what catches it, which
    // is why both signals exist rather than whichever one was easier.
    const rows = await coverage();
    expect(rows.find((r) => r.Upn === 'jsmith@test.local')?.AccountClass).toBe('shared');
  });

  it('publishes a reason for every account it excludes', async () => {
    const rows = await coverage();
    for (const row of rows.filter((r) => r.AccountClass !== 'person')) {
      expect(row.ClassReason, `no reason given for ${row.Upn}`).toBeTruthy();
    }
  });

  it('leaves people unexplained, because personhood is the default and not a claim', async () => {
    const rows = await coverage();
    for (const row of rows.filter((r) => r.AccountClass === 'person')) {
      expect(row.ClassReason).toBeNull();
    }
  });
});

describe('the two counts', () => {
  it('excludes non-people from LicenceCandidate', async () => {
    const rows = await coverage();
    const candidates = rows.filter((r) => r.LicenceCandidate === 1).map((r) => r.Upn);
    expect(candidates).toEqual(['a.person@test.local']);
  });

  it('keeps every excluded account in the result, rather than filtering it away', async () => {
    // The defect this guards against is a list that quietly shrinks. Every account still has a
    // row; only its LicenceCandidate flag differs.
    const rows = await coverage();
    expect(rows).toHaveLength(ACCOUNTS.length);
  });

  it('accounts for the whole difference between the two counts', async () => {
    const rows = await coverage();
    const active = rows.filter((r) => r.ActiveWithoutCopilot === 1);
    const candidates = active.filter((r) => r.LicenceCandidate === 1);
    const classified = active.filter((r) => r.AccountClass !== 'person');

    // Every account between the two counts carries a class. No unexplained shrinkage.
    expect(active.length - candidates.length).toBe(classified.length);
  });

  it('never marks a Copilot holder as a licence candidate', async () => {
    const rows = await coverage();
    expect(rows.find((r) => r.Upn === 'holder@test.local')?.LicenceCandidate).toBe(0);
  });
});
