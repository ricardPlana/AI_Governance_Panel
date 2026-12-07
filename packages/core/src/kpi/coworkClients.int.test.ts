/**
 * The attribution of Cowork credits to a client and a GAP (db/views/087_cowork_clients.sql).
 *
 * Every rule the views decide is one scenario here, each a session of its own, so a change to one
 * rule fails on the session that shows it: how near an event must be, a task folder belonging to
 * the session most of its events point at, a client needing three quarters of a session's project
 * events, the GAP from a project's name before a title's, and the two states that are unknown
 * rather than "outside a project".
 *
 * Run against a scratch database (docs/operations.md, rule 7): the views must exist
 * (`npm run db:migrate`), and the tables below are emptied before and after.
 */
import { createHash } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closePool, query } from '../db/client.js';
import { upsertPrincipals } from '../db/dimensions.js';
import {
  FACT_COPILOT_CREDIT_DAY,
  FACT_COPILOT_CREDIT_SESSION,
  FACT_COWORK_FOLDER_EVENT,
  writeFacts,
} from '../db/writeFacts.js';
import { rowKey } from '../model/rowKey.js';

const M365 = 2;
const LOADED = new Date('2026-12-01T00:00:00.000Z');
const hash = (label: string): string => createHash('sha256').update(label).digest('hex');
const dateKey = (iso: string): number => Number(iso.slice(0, 10).replaceAll('-', ''));

let A = 0;
let B = 0;

interface SessionSpec {
  readonly label: string;
  readonly person: () => number;
  readonly startUtc: string;
  readonly credits: number;
}

/** Every session starts at 09:00 and runs an hour, so a folder event at 09:00:05 is 5 s away. */
const SESSIONS: readonly SessionSpec[] = [
  { label: 'before', person: () => A, startUtc: '2026-10-20T09:00:00Z', credits: 100 },
  { label: 'outside', person: () => A, startUtc: '2026-11-13T09:00:00Z', credits: 200 },
  { label: 'gap', person: () => A, startUtc: '2026-11-04T09:00:00Z', credits: 300 },
  { label: 'nofile', person: () => A, startUtc: '2026-11-05T09:00:00Z', credits: 400 },
  { label: 'majority', person: () => A, startUtc: '2026-11-06T09:00:00Z', credits: 500 },
  { label: 'several', person: () => A, startUtc: '2026-11-07T09:00:00Z', credits: 600 },
  { label: 'far', person: () => A, startUtc: '2026-11-08T09:00:00Z', credits: 700 },
  { label: 'projectgap', person: () => B, startUtc: '2026-11-10T09:00:00Z', credits: 800 },
  { label: 'gap2', person: () => A, startUtc: '2026-11-11T09:00:00Z', credits: 50 },
  { label: 'severalgaps', person: () => A, startUtc: '2026-11-12T09:00:00Z', credits: 90 },
  // Begins after the folder collector's watermark (2026-11-30T00:00Z).
  { label: 'late', person: () => A, startUtc: '2026-11-30T09:00:00Z', credits: 1000 },
];

interface EventSpec {
  readonly session: string;
  readonly kind: 'project' | 'task';
  readonly folder: string;
  /** Project rows: the name as typed, the client and its key. */
  readonly project?: readonly [string, string, string];
  readonly gap?: number;
  readonly distanceS?: number;
  readonly count?: number;
}

const EVENTS: readonly EventSpec[] = [
  // The first folder event of the tenant: everything before it is `beforeFolders`.
  {
    session: 'gap',
    kind: 'project',
    folder: 'p-cliente1',
    project: ['Cliente1', 'Cliente1', 'cliente1'],
    count: 3,
  },
  { session: 'gap', kind: 'task', folder: 't1', gap: 1, count: 2 },
  {
    session: 'nofile',
    kind: 'project',
    folder: 'p-cliente1',
    project: ['Cliente1', 'Cliente1', 'cliente1'],
    count: 2,
  },
  // Four of five project events point at Cliente2: 80 % is enough.
  {
    session: 'majority',
    kind: 'project',
    folder: 'p-cliente2',
    project: ['Cliente 2', 'Cliente 2', 'cliente2'],
    count: 4,
  },
  {
    session: 'majority',
    kind: 'project',
    folder: 'p-cliente1',
    project: ['Cliente1', 'Cliente1', 'cliente1'],
  },
  { session: 'majority', kind: 'task', folder: 't2' },
  // Two and two: not something to guess at.
  {
    session: 'several',
    kind: 'project',
    folder: 'p-cliente1',
    project: ['Cliente1', 'Cliente1', 'cliente1'],
    count: 2,
  },
  {
    session: 'several',
    kind: 'project',
    folder: 'p-cliente2',
    project: ['Cliente 2', 'Cliente 2', 'cliente2'],
    count: 2,
  },
  // Further than two minutes from its session: not evidence.
  {
    session: 'far',
    kind: 'project',
    folder: 'p-cliente1',
    project: ['Cliente1', 'Cliente1', 'cliente1'],
    distanceS: 200,
  },
  {
    session: 'projectgap',
    kind: 'project',
    folder: 'p-clientex-gap02',
    project: ['ClienteX - GAP02', 'ClienteX', 'clientex'],
    gap: 2,
    count: 2,
  },
  // A task folder named GAP03 the `nofile` session also touched once: it belongs to `gap2`, where
  // three of its four events point.
  {
    session: 'gap2',
    kind: 'project',
    folder: 'p-cliente1',
    project: ['Cliente1', 'Cliente1', 'cliente1'],
  },
  { session: 'gap2', kind: 'task', folder: 't3', gap: 3, count: 3 },
  { session: 'nofile', kind: 'task', folder: 't3', gap: 3 },
  {
    session: 'severalgaps',
    kind: 'project',
    folder: 'p-cliente1',
    project: ['Cliente1', 'Cliente1', 'cliente1'],
  },
  { session: 'severalgaps', kind: 'task', folder: 't4', gap: 4 },
  { session: 'severalgaps', kind: 'task', folder: 't5', gap: 5 },
];

const sessionOf = (label: string): SessionSpec => {
  const s = SESSIONS.find((x) => x.label === label);
  if (!s) throw new Error(`no session ${label}`);
  return s;
};

async function reset(): Promise<void> {
  await query(`DELETE FROM panel.FactCoworkFolderEvent`);
  await query(`DELETE FROM panel.FactCopilotCreditSession`);
  await query(`DELETE FROM panel.FactCopilotCreditDay`);
  await query(
    `DELETE FROM panel.CollectorState
     WHERE Collector IN ('m365-cowork-projects', 'm365-copilot-sessions')`,
  );
}

beforeAll(async () => {
  await reset();

  const keys = await upsertPrincipals(M365, [
    { principalId: 'cowork-client-test-a', displayName: 'Persona A' },
    { principalId: 'cowork-client-test-b', displayName: 'Persona B' },
  ]);
  A = keys.get('cowork-client-test-a') ?? 0;
  B = keys.get('cowork-client-test-b') ?? 0;

  await writeFacts(
    FACT_COPILOT_CREDIT_SESSION,
    SESSIONS.map((s) => {
      const start = new Date(s.startUtc);
      return {
        RowKey: rowKey('FactCopilotCreditSession', dateKey(s.startUtc), s.label),
        DateKey: dateKey(s.startUtc),
        SurfaceKey: M365,
        PrincipalKey: s.person(),
        Grain: 'principal',
        SessionHash: hash(s.label),
        Credits: s.credits,
        FirstActivityUtc: start,
        LastActivityUtc: new Date(start.getTime() + 3_600_000),
        Collector: 'm365-copilot-sessions',
        LoadedUtc: LOADED,
      };
    }),
  );

  // Two days of the per-day totals: one with 50 credits no session holds, one whose sessions
  // exceed it (the day collector restating late), which must not count as negative.
  await writeFacts(FACT_COPILOT_CREDIT_DAY, [
    {
      RowKey: rowKey('FactCopilotCreditDay', 20261113, 'a'),
      DateKey: 20261113,
      SurfaceKey: M365,
      PrincipalKey: A,
      Grain: 'principal',
      Service: 'all',
      Credits: 250,
      Sessions: 1,
      Collector: 'm365-copilot-credits',
      LoadedUtc: LOADED,
    },
    {
      RowKey: rowKey('FactCopilotCreditDay', 20261104, 'a'),
      DateKey: 20261104,
      SurfaceKey: M365,
      PrincipalKey: A,
      Grain: 'principal',
      Service: 'all',
      Credits: 100,
      Sessions: 1,
      Collector: 'm365-copilot-credits',
      LoadedUtc: LOADED,
    },
  ]);

  const rows = EVENTS.flatMap((e, i) => {
    const s = sessionOf(e.session);
    return Array.from({ length: e.count ?? 1 }, (_, n) => {
      const at = new Date(new Date(s.startUtc).getTime() + (i * 10 + n) * 1000);
      return {
        RowKey: rowKey('FactCoworkFolderEvent', e.session, e.folder, i, n),
        DateKey: dateKey(s.startUtc),
        SurfaceKey: M365,
        PrincipalKey: s.person(),
        Grain: 'principal',
        EventUtc: at,
        Kind: e.kind,
        FolderHash: hash(e.folder),
        Project: e.project?.[0] ?? null,
        Client: e.project?.[1] ?? null,
        ClientKey: e.project?.[2] ?? null,
        Gap: e.gap === undefined ? null : `GAP${String(e.gap).padStart(2, '0')}`,
        GapNumber: e.gap ?? null,
        Operation: 'FileModified',
        Target: 'file',
        SessionHash: hash(e.session),
        SessionDistanceS: e.distanceS ?? 5,
        Collector: 'm365-cowork-projects',
        LoadedUtc: LOADED,
      };
    });
  });
  await writeFacts(FACT_COWORK_FOLDER_EVENT, rows);

  await query(
    `INSERT INTO panel.CollectorState (Collector, WatermarkKind, WatermarkValue)
     VALUES ('m365-cowork-projects', 'timestamp', '2026-11-30T00:00:00.000Z')`,
  );
}, 120_000);

afterAll(async () => {
  await reset();
  await closePool();
});

interface Attribution {
  SessionHash: string;
  Attribution: string;
  ClientKey: string | null;
  Client: string | null;
  GapStatus: string | null;
  Gap: string | null;
}

async function attribution(): Promise<Map<string, Attribution>> {
  const rows = await query<Attribution>(
    `SELECT SessionHash, Attribution, ClientKey, Client, GapStatus, Gap
     FROM panel.vw_CoworkSessionAttribution`,
  );
  const byLabel = new Map<string, Attribution>();
  for (const s of SESSIONS) {
    const row = rows.find((r) => r.SessionHash === hash(s.label));
    if (row) byLabel.set(s.label, row);
  }
  return byLabel;
}

describe('vw_CoworkSessionAttribution', () => {
  it('gives every session one answer', async () => {
    const a = await attribution();
    const got = Object.fromEntries(
      [...a].map(([label, r]) => [label, [r.Attribution, r.ClientKey, r.GapStatus, r.Gap]]),
    );
    expect(got).toEqual({
      before: ['beforeFolders', null, null, null],
      outside: ['outsideProject', null, null, null],
      gap: ['client', 'cliente1', 'title', 'GAP01'],
      // Touched GAP03's folder once, but the folder is gap2's.
      nofile: ['client', 'cliente1', 'noFile', null],
      majority: ['client', 'cliente2', 'noGapInTitle', null],
      several: ['severalClients', null, null, null],
      far: ['outsideProject', null, null, null],
      projectgap: ['client', 'clientex', 'projectName', 'GAP02'],
      gap2: ['client', 'cliente1', 'title', 'GAP03'],
      severalgaps: ['client', 'cliente1', 'severalGaps', null],
      late: ['notYetRead', null, null, null],
    });
  });

  it('names a client as typed, without its GAP', async () => {
    const a = await attribution();
    expect(a.get('majority')?.Client).toBe('Cliente 2');
    expect(a.get('projectgap')?.Client).toBe('ClienteX');
  });
});

describe('vw_Kpi_CoworkAttribution', () => {
  it('accounts for every credit of the month, step by step', async () => {
    const rows = await query<Record<string, number>>(
      `SELECT TotalCredits, NoSessionCredits, SessionCredits, BeforeFoldersCredits,
              NotYetReadCredits, OutsideProjectCredits, SeveralClientsCredits, InProjectCredits,
              ClientCredits, GapCredits, NoFileCredits, NoGapInTitleCredits, SeveralGapsCredits,
              UnassignedCredits, Clients, ClientGaps, Conversations, ConversationsInProject,
              PeopleReadable, PeopleInProjects
       FROM panel.vw_Kpi_CoworkAttribution
       WHERE PeriodKind = 'month' AND PeriodStart = '2026-11-01'`,
    );
    expect(rows).toHaveLength(1);
    const r = Object.fromEntries(Object.entries(rows[0] ?? {}).map(([k, v]) => [k, Number(v)]));
    expect(r).toEqual({
      // 4,640 in sessions, plus the 50 the day of 13 November holds beyond its session.
      TotalCredits: 4690,
      NoSessionCredits: 50,
      SessionCredits: 4640,
      BeforeFoldersCredits: 0,
      NotYetReadCredits: 1000,
      OutsideProjectCredits: 900,
      SeveralClientsCredits: 600,
      InProjectCredits: 2740,
      ClientCredits: 2140,
      GapCredits: 1150,
      NoFileCredits: 400,
      NoGapInTitleCredits: 500,
      SeveralGapsCredits: 90,
      UnassignedCredits: 2550,
      Clients: 3,
      ClientGaps: 3,
      Conversations: 10,
      ConversationsInProject: 7,
      PeopleReadable: 2,
      PeopleInProjects: 2,
    });
  });

  it('keeps a session that ended before Cowork kept folders out of "outside a project"', async () => {
    const rows = await query<{ BeforeFoldersCredits: number; OutsideProjectCredits: number }>(
      `SELECT BeforeFoldersCredits, OutsideProjectCredits FROM panel.vw_Kpi_CoworkAttribution
       WHERE PeriodKind = 'month' AND PeriodStart = '2026-10-01'`,
    );
    expect(Number(rows[0]?.BeforeFoldersCredits)).toBe(100);
    expect(Number(rows[0]?.OutsideProjectCredits)).toBe(0);
  });

  it('counts a quarter once, not as the sum of its months', async () => {
    const rows = await query<{ PeopleReadable: number; Conversations: number }>(
      `SELECT PeopleReadable, Conversations FROM panel.vw_Kpi_CoworkAttribution
       WHERE PeriodKind = 'quarter' AND PeriodStart = '2026-10-01'`,
    );
    expect(rows[0]).toEqual({ PeopleReadable: 2, Conversations: 11 });
  });
});

describe('vw_Kpi_CoworkClients and vw_Kpi_CoworkClientGaps', () => {
  it('totals each client, its GAPs and the part without one', async () => {
    const clients = await query<{ ClientKey: string; Credits: number; NoGapCredits: number }>(
      `SELECT ClientKey, Credits, NoGapCredits FROM panel.vw_Kpi_CoworkClients
       WHERE PeriodKind = 'month' AND PeriodStart = '2026-11-01' ORDER BY ClientKey`,
    );
    expect(clients.map((c) => [c.ClientKey, Number(c.Credits), Number(c.NoGapCredits)])).toEqual([
      ['cliente1', 840, 490],
      ['cliente2', 500, 500],
      ['clientex', 800, 0],
    ]);

    const gaps = await query<{ ClientKey: string; Gap: string | null; Credits: number }>(
      `SELECT ClientKey, Gap, Credits FROM panel.vw_Kpi_CoworkClientGaps
       WHERE PeriodKind = 'month' AND PeriodStart = '2026-11-01' AND ClientKey = 'cliente1'
       ORDER BY GapNumber`,
    );
    expect(gaps.map((g) => [g.Gap, Number(g.Credits)])).toEqual([
      [null, 490],
      ['GAP01', 300],
      ['GAP03', 50],
    ]);
  });
});
