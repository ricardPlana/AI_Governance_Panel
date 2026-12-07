import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CollectorState } from '@aigov/core';
import { describe, expect, it } from 'vitest';

import type { AuditRecord } from './audit.js';
import { auditSearchBody, nextAuditWindow } from './auditCollect.js';
import {
  SESSION_LINK_LIMIT_S,
  folderEventFacts,
  keepCoworkRecord,
  parseCoworkEvents,
  parseProjectName,
  parseTaskGap,
  principalsFromCoworkEvents,
} from './coworkProjects.js';
import { COWORK_PROJECT_SEARCH, eventsInWindow } from './coworkProjectsCollect.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/m365');

/**
 * File-operation audit records made by Cowork, captured from the live tenant on 2026-12-07 by
 * `npm run capture:cowork-projects`. The people, times and operations are real (people
 * pseudonymized, session ids replaced); **every path is rebuilt from invented parts** at capture,
 * project names and task titles included, so the names below are the capture script's and say
 * nothing about anyone's work.
 */
const RECORDS = (
  JSON.parse(readFileSync(join(FIXTURES, 'cowork-folder-events.json'), 'utf8')) as {
    value: AuditRecord[];
  }
).value;
const NOW = new Date('2026-12-07T08:00:00Z');

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');
const SESSION_A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION_B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DRIVE = 'https://x-my.sharepoint.invalid/personal/p/Documents/Documents/Cowork';
const CONTAINER = 'https://x.sharepoint.invalid/contentstorage/CSP_1/Document Library/cowork';

/** One record by Cowork, for the cases the fixture does not happen to hold. */
const record = (
  id: string,
  time: string,
  path: string,
  more: Partial<AuditRecord> & { itemType?: string } = {},
): AuditRecord => ({
  id,
  createdDateTime: `2026-12-03T${time}Z`,
  userPrincipalName: 'a@example.invalid',
  operation: 'FileUploaded',
  ...more,
  auditData: {
    ApplicationDisplayName: 'Copilot Cowork',
    ItemType: more.itemType ?? 'File',
    ObjectId: path,
  },
});
const sessionWrite = (id: string, time: string, session: string, user?: string): AuditRecord =>
  record(id, time, `${CONTAINER}/sessions/${session}/workspace/_cowork_parity.json`, {
    ...(user ? { userPrincipalName: user } : {}),
  });

describe('parseProjectName', () => {
  it('keeps a project name as typed and takes it as the client', () => {
    expect(parseProjectName('Cliente1-c90397e8')).toEqual({
      project: 'Cliente1',
      client: 'Cliente1',
      clientKey: 'cliente1',
      gap: null,
    });
  });

  it('reads the client and the GAP from a project named for both', () => {
    expect(parseProjectName('Cliente1 - Gap01-c90397e8')).toEqual({
      project: 'Cliente1 - Gap01',
      client: 'Cliente1',
      clientKey: 'cliente1',
      gap: { gap: 'GAP01', gapNumber: 1 },
    });
  });

  // People will not type it the same way twice, and a folder name may not keep their spaces.
  it.each([
    'Cliente1 - GAP1-0a1b2c3d',
    'Cliente1 - gap 01-0a1b2c3d',
    'Cliente1-Gap01-0a1b2c3d',
    'Cliente1 – GAP01-0a1b2c3d',
    'Cliente1 — Gap_001-0a1b2c3d',
    'Cliente1_-_Gap01-0a1b2c3d',
    'Cliente1 Gap01-0a1b2c3d',
    'Cliente1 - Gap01',
    'Cliente1 - GAP01 - Informe de ventas-0a1b2c3d',
  ])('reads %s as the same client and GAP', (folder) => {
    expect(parseProjectName(folder)).toMatchObject({
      clientKey: 'cliente1',
      gap: { gapNumber: 1 },
    });
  });

  it('gives two spellings of a client the same key and keeps each as typed', () => {
    const a = parseProjectName('Construcciones Ibáñez-0a1b2c3d');
    const b = parseProjectName('construcciones  ibanez - gap12-0a1b2c3d');
    expect(a).toMatchObject({ project: 'Construcciones Ibáñez', client: 'Construcciones Ibáñez' });
    expect(b).toMatchObject({ client: 'construcciones ibanez', gap: { gap: 'GAP12' } });
    expect(a?.clientKey).toBe('construccionesibanez');
    expect(b?.clientKey).toBe(a?.clientKey);
  });

  it('keeps a client whose own name contains the word', () => {
    expect(parseProjectName('Gap Inc - GAP02-0a1b2c3d')).toMatchObject({
      client: 'Gap Inc',
      gap: { gapNumber: 2 },
    });
  });

  it('tells GAP1 from GAP10 from GAP100', () => {
    expect(parseProjectName('Cliente1 - GAP10-0a1b2c3d')?.gap?.gap).toBe('GAP10');
    expect(parseProjectName('Cliente1 - GAP100-0a1b2c3d')?.gap?.gap).toBe('GAP100');
    expect(parseProjectName('Cliente1 - GAP1-0a1b2c3d')?.gap?.gap).toBe('GAP01');
  });

  // A project with no GAP in its name is still a project: the whole name is the client.
  it.each([
    ['Notas sueltas-54d8af5a', 'Notas sueltas'],
    ['Gap01-0a1b2c3d', 'Gap01'],
    ['- Gap01-0a1b2c3d', '- Gap01'],
    ['Cliente1 - Gap-0a1b2c3d', 'Cliente1 - Gap'],
    ['Cliente1 - Gapless-0a1b2c3d', 'Cliente1 - Gapless'],
    ['Cliente1 - GAP12345-0a1b2c3d', 'Cliente1 - GAP12345'],
    ['Singapore trip-0a1b2c3d', 'Singapore trip'],
  ])('reads %s as a project with no GAP', (folder, name) => {
    expect(parseProjectName(folder)).toMatchObject({ project: name, client: name, gap: null });
  });

  it('gives a name with no letter or digit a key of its own', () => {
    expect(parseProjectName('¡¡!!-0a1b2c3d')).toMatchObject({ project: '¡¡!!', clientKey: '¡¡!!' });
  });

  it('has nothing to say about a folder with no name', () => {
    expect(parseProjectName('')).toBeNull();
    expect(parseProjectName('  ')).toBeNull();
  });
});

describe('parseTaskGap', () => {
  // The two titles Cowork gave the test conversations of 2026-12-03, as it writes them to disk.
  it.each([
    ['conversación-sobre-gap01-2026-12-03', 'GAP01'],
    ['gap02-discussion-in-spanish-2026-12-03', 'GAP02'],
    ['gap-3-preguntas-abiertas-2026-12-03', 'GAP03'],
    ['revisión-del-GAP_012-2026-12-03-2', 'GAP12'],
    ['cliente1-gap7', 'GAP07'],
  ])('reads %s as %s', (folder, gap) => {
    expect(parseTaskGap(folder)?.gap).toBe(gap);
  });

  it.each([
    'gap-analysis-del-proceso-2026-11-23',
    'resumen-de-la-reunión-semanal-2026-11-24',
    // The folder's own date is not a number after the word.
    'mind-the-gap-2026-12-03',
    // Nor is a year, nor a word that merely ends in it.
    'gap-2026-plan-2026-12-03',
    'singapore-12-2026-12-03',
    'stopgap3-2026-12-03',
    '',
  ])('finds no GAP in %s', (folder) => {
    expect(parseTaskGap(folder)).toBeNull();
  });
});

describe('parseCoworkEvents', () => {
  const parsed = parseCoworkEvents(RECORDS);

  it('keeps project and task events, reads session writes and leaves the rest', () => {
    expect(RECORDS).toHaveLength(102);
    expect(parsed.sessionWrites).toBe(41);
    // Two are Cowork in a folder that is none of the three.
    expect(parsed.ignored).toBe(2);
    expect(parsed.skipped).toBe(0);
    expect(parsed.events).toHaveLength(59);
    expect(parsed.events.filter((e) => e.kind === 'project')).toHaveLength(9);
    expect(parsed.events.filter((e) => e.kind === 'task')).toHaveLength(50);
  });

  it('reads the person, the moment, the operation and what was touched', () => {
    const upload = parsed.events.find((e) => e.kind === 'project' && e.target === 'memory')!;
    expect(upload).toMatchObject({
      day: '2026-12-03',
      operation: 'FileUploaded',
      isPseudonymized: false,
      name: { project: 'Cliente1 - Gap01', client: 'Cliente1', clientKey: 'cliente1' },
      gap: { gap: 'GAP01', gapNumber: 1 },
    });
    expect(upload.eventUtc.toISOString().slice(0, 16)).toBe('2026-12-03T15:56');
    expect(upload.principalId).toMatch(/@example\.invalid$/);
  });

  it('tells the folder, the memory file and any other file apart', () => {
    const count = (kind: string, target: string): number =>
      parsed.events.filter((e) => e.kind === kind && e.target === target).length;
    expect(count('project', 'folder')).toBe(3);
    expect(count('project', 'memory')).toBe(2);
    expect(count('project', 'file')).toBe(4);
    expect(count('task', 'folder')).toBe(39);
    expect(count('task', 'file')).toBe(11);
    expect(count('task', 'memory')).toBe(0);
  });

  it('names every project and reads the GAP of those that carry one', () => {
    const projects = new Map(
      parsed.events.filter((e) => e.kind === 'project').map((e) => [e.folderHash, e]),
    );
    expect(
      [...projects.values()].map((e) => `${e.name?.project}|${e.gap?.gap ?? '-'}`).sort(),
    ).toEqual(['Cliente1 - Gap01|GAP01', 'Cliente1|-', 'Cliente2|-']);
  });

  it('reads a GAP from a task title and nothing else from it', () => {
    const tasks = parsed.events.filter((e) => e.kind === 'task');
    const gaps = (gap: string | undefined): number =>
      tasks.filter((e) => e.gap?.gap === gap).length;
    expect(gaps('GAP01')).toBe(12);
    expect(gaps('GAP02')).toBe(6);
    expect(gaps(undefined)).toBe(32);
    expect(tasks.every((e) => e.name === null)).toBe(true);
  });

  // The privacy line: a title is a summary of what the person asked, and a file name is a file name.
  it('keeps no task title and no file name at all', () => {
    const serialized = JSON.stringify(parsed.events);
    expect(serialized).not.toMatch(/conversaci|discussion|reuni|informe|analysis|migraci/i);
    expect(serialized).not.toMatch(/archivo\d|carpeta\d|memory\.md|\.json|sharepoint|personal\//i);
    // Nor the session's id itself: only its hash, as the credit sessions have it.
    expect(serialized).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  it('ties each event to the session written nearest to it', () => {
    const tied = parsed.events.filter((e) => e.sessionHash !== null);
    expect(tied).toHaveLength(58);
    for (const e of tied) {
      expect(e.sessionHash).toMatch(/^[0-9a-f]{64}$/);
      expect(e.sessionDistanceS).toBeGreaterThanOrEqual(0);
      expect(e.sessionDistanceS).toBeLessThanOrEqual(SESSION_LINK_LIMIT_S);
    }
    // Most of them within seconds: that closeness is the whole case for the link.
    expect(tied.filter((e) => (e.sessionDistanceS as number) <= 10)).toHaveLength(32);
    expect(new Set(tied.map((e) => e.sessionHash)).size).toBe(13);
  });

  it('ties an event with no session write near it to nothing', () => {
    const loose = parsed.events.filter((e) => e.sessionHash === null);
    expect(loose).toHaveLength(1);
    expect(loose[0]).toMatchObject({ kind: 'project', operation: 'FolderCreated' });
    expect(loose[0]?.sessionDistanceS).toBeNull();
  });

  it('hashes a session as the credit sessions hash the id the cost API reports', () => {
    const { events } = parseCoworkEvents([
      sessionWrite('w1', '10:00:00', SESSION_A.toUpperCase()),
      record('p1', '10:00:05', `${DRIVE}/Projects/Cliente1-0a1b2c3d/memory.md`),
    ]);
    expect(events[0]).toMatchObject({ sessionHash: sha256(SESSION_A), sessionDistanceS: 5 });
  });

  it('picks the nearer of two sessions, before or after, and the earlier on a tie', () => {
    const tie = (time: string): string | null =>
      parseCoworkEvents([
        sessionWrite('w1', '10:00:00', SESSION_A),
        sessionWrite('w2', '10:01:00', SESSION_B),
        record('t1', time, `${DRIVE}/Tasks/gap01-2026-12-03/output/a.docx`),
      ]).events[0]!.sessionHash;
    expect(tie('10:00:20')).toBe(sha256(SESSION_A));
    expect(tie('10:00:40')).toBe(sha256(SESSION_B));
    expect(tie('10:00:30')).toBe(sha256(SESSION_A));
    expect(tie('09:59:00')).toBe(sha256(SESSION_A));
    expect(tie('10:02:00')).toBe(sha256(SESSION_B));
  });

  it('never ties an event to another person’s session', () => {
    const { events } = parseCoworkEvents([
      sessionWrite('w1', '10:00:00', SESSION_A, 'b@example.invalid'),
      record('p1', '10:00:01', `${DRIVE}/Projects/Cliente1-0a1b2c3d/memory.md`),
    ]);
    expect(events[0]).toMatchObject({ sessionHash: null, sessionDistanceS: null });
  });

  it('stops tying at five minutes', () => {
    const at = (time: string): number | null =>
      parseCoworkEvents([
        sessionWrite('w1', '10:00:00', SESSION_A),
        record('p1', time, `${DRIVE}/Projects/Cliente1-0a1b2c3d/memory.md`),
      ]).events[0]!.sessionDistanceS;
    expect(at('10:05:00')).toBe(300);
    expect(at('10:05:01')).toBeNull();
  });

  it('gives the same folder the same hash, and two people their own', () => {
    const one = (owner: string, folder: string): string =>
      parseCoworkEvents([
        record(`${owner}-${folder}`, '10:00:00', `${DRIVE}/Projects/${folder}/memory.md`, {
          userPrincipalName: owner,
        }),
      ]).events[0]!.folderHash;
    expect(one('a@example.invalid', 'Cliente1-0a1b2c3d')).toBe(
      one('A@example.invalid', 'cliente1-0A1B2C3D'),
    );
    expect(one('a@example.invalid', 'Cliente1-0a1b2c3d')).not.toBe(
      one('b@example.invalid', 'Cliente1-0a1b2c3d'),
    );
  });

  it('does not confuse a project and a task that share a name', () => {
    const { events } = parseCoworkEvents([
      record('p1', '10:00:00', `${DRIVE}/Projects/gap01-2026-12-03`, { itemType: 'Folder' }),
      record('t1', '10:00:00', `${DRIVE}/Tasks/gap01-2026-12-03`, { itemType: 'Folder' }),
    ]);
    expect(events.map((e) => e.kind)).toEqual(['project', 'task']);
    expect(events[0]?.folderHash).not.toBe(events[1]?.folderHash);
  });

  it('reads a percent-encoded path and a localized library folder', () => {
    const { events } = parseCoworkEvents([
      record(
        'r1',
        '10:00:00',
        'https://x/personal/p/Documents/Documentos/Cowork/Projects/Cliente1%20-%20Gap07-0a1b2c3d/memory.md',
      ),
    ]);
    expect(events[0]).toMatchObject({
      target: 'memory',
      name: { project: 'Cliente1 - Gap07', clientKey: 'cliente1' },
      gap: { gap: 'GAP07' },
    });
  });

  // A person in their own project folder, or OneDrive's sync client fetching what Cowork wrote.
  it('ignores what was not done by Cowork', () => {
    const mine = record('r1', '10:00:00', `${DRIVE}/Projects/Cliente1-0a1b2c3d/memory.md`);
    const result = parseCoworkEvents([
      { ...mine, auditData: { ...mine.auditData, ApplicationDisplayName: 'OneDrive SyncEngine' } },
      {
        ...mine,
        id: 'r2',
        auditData: {
          ...mine.auditData,
          ApplicationDisplayName: null,
          UserAgent: 'NONISV|Microsoft|CopilotCowork/1.0',
        },
      },
    ]);
    expect(result).toMatchObject({ ignored: 1, skipped: 0 });
    expect(result.events.map((e) => e.recordId)).toEqual(['r2']);
  });

  it('does not take a folder under sessions for a session unless an id names it', () => {
    const result = parseCoworkEvents([
      record('r1', '10:00:00', `${DRIVE}/sessions/notas/archivo.docx`),
    ]);
    expect(result).toMatchObject({ events: [], sessionWrites: 0, ignored: 1 });
  });

  it('counts a record without a user or a date instead of guessing', () => {
    const base = record('a', '10:00:00', `${DRIVE}/Projects/Cliente1-0a1b2c3d/memory.md`);
    const result = parseCoworkEvents([
      { ...base, userPrincipalName: ' ' },
      { ...base, id: 'b', createdDateTime: 'not a date' },
    ]);
    expect(result).toMatchObject({ events: [], skipped: 2, ignored: 0 });
  });

  // The tenant may conceal user details; the panel has to work on the hashed identity.
  it('keeps a concealed user as a pseudonymous principal', () => {
    const { events } = parseCoworkEvents([
      record('r1', '10:00:00', `${DRIVE}/Projects/Cliente1-0a1b2c3d/memory.md`, {
        userPrincipalName: '9F86D081884C7D659A2FEAA0C55AD015',
      }),
    ]);
    expect(events[0]).toMatchObject({ upn: null, isPseudonymized: true });
    expect(principalsFromCoworkEvents(events)).toEqual([
      { principalId: '9f86d081884c7d659a2feaa0c55ad015', upn: null, isPseudonymized: true },
    ]);
  });
});

describe('keepCoworkRecord', () => {
  it('drops what the parser would ignore and nothing it would read', () => {
    const kept = RECORDS.map(keepCoworkRecord).filter((r): r is AuditRecord => r !== null);
    expect(kept).toHaveLength(100);
    expect(parseCoworkEvents(kept)).toEqual({ ...parseCoworkEvents(RECORDS), ignored: 0 });
  });

  // What is held while a search is read is what the parser reads, and no more.
  it('holds on to five things and lets the rest go', () => {
    const full = {
      ...record('r1', '10:00:00', `${DRIVE}/Projects/Cliente1-0a1b2c3d/memory.md`),
      clientIp: '203.0.113.7',
      organizationId: 'org',
      auditData: {
        ApplicationDisplayName: 'Copilot Cowork',
        ItemType: 'File',
        ObjectId: `${DRIVE}/Projects/Cliente1-0a1b2c3d/memory.md`,
        ClientIP: '203.0.113.7',
        UserKey: 'key',
        EventSignature: 'token',
        SiteUrl: 'https://x-my.sharepoint.invalid/personal/p',
      },
    };
    const kept = keepCoworkRecord(full)!;
    expect(Object.keys(kept).sort()).toEqual([
      'auditData',
      'createdDateTime',
      'id',
      'operation',
      'userPrincipalName',
    ]);
    expect(Object.keys(kept.auditData ?? {}).sort()).toEqual([
      'ApplicationDisplayName',
      'ItemType',
      'ObjectId',
    ]);
  });
});

describe('folderEventFacts', () => {
  const parsed = parseCoworkEvents(RECORDS);
  const keys = new Map(
    principalsFromCoworkEvents(parsed.events).map((p, i) => [p.principalId, i + 1]),
  );
  const facts = folderEventFacts(parsed.events, keys, NOW);

  it('writes one principal-grain row per event', () => {
    expect(facts).toHaveLength(59);
    expect(new Set(facts.map((f) => f['RowKey'])).size).toBe(59);
    const memory = facts.find((f) => f['Target'] === 'memory')!;
    expect(memory).toMatchObject({
      DateKey: 20261203,
      Grain: 'principal',
      Kind: 'project',
      Project: 'Cliente1 - Gap01',
      Client: 'Cliente1',
      ClientKey: 'cliente1',
      Gap: 'GAP01',
      GapNumber: 1,
      Operation: 'FileUploaded',
      SessionDistanceS: 21,
      Collector: 'm365-cowork-projects',
      LoadedUtc: NOW,
    });
    expect(memory['SessionHash']).toMatch(/^[0-9a-f]{64}$/);
  });

  // The table's CHECK constraints say the same.
  it('names every project row and no task row', () => {
    for (const f of facts) {
      const named = [f['Project'], f['Client'], f['ClientKey']].map((v) => v !== null);
      expect(named).toEqual(f['Kind'] === 'project' ? [true, true, true] : [false, false, false]);
      expect(f['Gap'] === null).toBe(f['GapNumber'] === null);
      expect(f['SessionHash'] === null).toBe(f['SessionDistanceS'] === null);
      expect(f['FolderHash']).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('is the same row when the same record is harvested twice', () => {
    const again = folderEventFacts(parseCoworkEvents(RECORDS).events, keys, NOW);
    expect(again).toEqual(facts);
  });

  it('drops an event whose person has no key rather than orphaning it', () => {
    expect(folderEventFacts(parsed.events, new Map(), NOW)).toEqual([]);
  });
});

describe('the Cowork search', () => {
  const window = { from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-03T00:00:00Z') };

  // Without the keyword this is every file operation in the tenant.
  it('asks only for file operations that name the Cowork app, from a little before its window', () => {
    expect(auditSearchBody(COWORK_PROJECT_SEARCH, window)).toMatchObject({
      displayName: 'aigov cowork projects 2026-12-01',
      filterStartDateTime: '2026-11-30T23:50:00.000Z',
      filterEndDateTime: '2026-12-03T00:00:00.000Z',
      recordTypeFilters: ['sharePointFileOperation'],
      keywordFilter: 'CopilotCowork',
    });
  });

  // The lead-in is read against, not stored: the search before this one stored it, and better.
  it('stores the events of its window and not those of the lead-in', () => {
    const { events } = parseCoworkEvents([
      { ...sessionWrite('w1', '00:00:00', SESSION_A), createdDateTime: '2026-11-30T23:58:00Z' },
      {
        ...record('p0', '00:00:00', `${DRIVE}/Projects/Cliente1-0a1b2c3d/memory.md`),
        createdDateTime: '2026-11-30T23:57:00Z',
      },
      {
        ...record('p1', '00:00:00', `${DRIVE}/Projects/Cliente1-0a1b2c3d/memory.md`),
        createdDateTime: '2026-12-01T00:00:30Z',
      },
    ]);
    const kept = eventsInWindow(events, window);
    expect(kept.map((e) => e.recordId)).toEqual(['p1']);
    // And the first event of the window has the session written just before the window began.
    expect(kept[0]).toMatchObject({ sessionHash: sha256(SESSION_A), sessionDistanceS: 150 });
  });

  it('covers a month at most, and the runs that follow take the rest', () => {
    const now = new Date('2026-12-07T03:00:00Z');
    const first = nextAuditWindow(
      null,
      now,
      COWORK_PROJECT_SEARCH.descriptor,
      COWORK_PROJECT_SEARCH.maxSearchDays,
    )!;
    expect((first.to.getTime() - first.from.getTime()) / 86_400_000).toBe(30);
    const whole = nextAuditWindow(null, now, COWORK_PROJECT_SEARCH.descriptor)!;
    expect(first.from).toEqual(whole.from);
    expect(first.to < whole.to).toBe(true);
  });

  it('asks for less than a month once it has caught up', () => {
    const state: CollectorState = {
      collector: 'm365-cowork-projects',
      watermarkValue: '2026-12-06T00:00:00.000Z',
      lastRunUtc: null,
      lastSuccessUtc: null,
      lastRowsWritten: 0,
      lastError: null,
      consecutiveFailures: 0,
    };
    const window = nextAuditWindow(
      state,
      new Date('2026-12-07T03:00:00Z'),
      COWORK_PROJECT_SEARCH.descriptor,
      COWORK_PROJECT_SEARCH.maxSearchDays,
    );
    expect(window).toEqual({
      from: new Date('2026-12-05T00:00:00.000Z'),
      to: new Date('2026-12-07T00:00:00.000Z'),
    });
  });
});
