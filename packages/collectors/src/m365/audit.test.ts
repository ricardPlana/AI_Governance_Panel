import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  auditToolFacts,
  auditThreadFacts,
  parseAuditRecords,
  principalsFromAudit,
  type AuditRecord,
} from './audit.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/m365');

/**
 * Captured from a finished Purview `copilotInteraction` search with `npm run capture:audit`, then
 * redacted in the same step. Five Cowork records (four with tools, one without), two Copilot Chat,
 * one Word drafting agent and one Copilot Studio agent.
 */
const RECORDS = (
  JSON.parse(readFileSync(join(FIXTURES, 'copilot-audit-records.json'), 'utf8')) as {
    value: AuditRecord[];
  }
).value;
const NOW = new Date('2026-11-29T00:00:00Z');

const parsed = parseAuditRecords(RECORDS);

describe('parseAuditRecords', () => {
  it('reads every record into a thread-day', () => {
    expect(parsed.threads.reduce((n, t) => n + t.interactions, 0)).toBe(RECORDS.length);
  });

  it('dates each row by the UTC day of the interaction', () => {
    const cowork = parsed.threads.filter((t) => t.appHost === 'cowork');
    expect(cowork.map((t) => t.day).sort()).toEqual([
      '2026-06-23',
      '2026-10-15',
      '2026-11-10',
      '2026-11-24',
      '2026-11-24',
    ]);
  });

  // A prompt is a message the person sent; the rest are Copilot's replies. Counting all messages
  // would roughly triple "prompts".
  it('counts only the messages marked as prompts', () => {
    const total = parsed.threads.reduce((n, t) => n + t.prompts, 0);
    const expected = RECORDS.flatMap((r) => r.auditData?.CopilotEventData?.Messages ?? []).filter(
      (m) => m.isPrompt === true,
    ).length;
    expect(total).toBe(expected);
    expect(total).toBeGreaterThan(0);
  });

  it('keys the person on the lower-cased UPN, as the M365 reports do', () => {
    expect(parsed.threads.every((t) => t.principalId === t.principalId.toLowerCase())).toBe(true);
    expect(principalsFromAudit(parsed.threads).every((p) => p.isPseudonymized === false)).toBe(
      true,
    );
  });

  // A concealed tenant hands over a hash instead of an address. The panel must work in that mode.
  it('tolerates a pseudonymized user', () => {
    const [first] = RECORDS;
    const concealed = parseAuditRecords([{ ...first, userPrincipalName: 'A1B2C3D4E5F6' }]);
    const [principal] = principalsFromAudit(concealed.threads);
    expect(principal?.isPseudonymized).toBe(true);
    expect(principal?.upn).toBeNull();
  });

  it('merges records of one thread on one day into a single row', () => {
    const [first] = RECORDS;
    const twice = parseAuditRecords([first!, { ...first!, id: 'another-record' }]);
    expect(twice.threads).toHaveLength(1);
    expect(twice.threads[0]?.interactions).toBe(2);
  });

  it('splits a thread that spans two days into two rows', () => {
    const [first] = RECORDS;
    const nextDay = { ...first!, createdDateTime: '2026-11-25T08:00:00Z' };
    const split = parseAuditRecords([first!, nextDay]);
    expect(split.threads.map((t) => t.day).sort()).toEqual(['2026-11-24', '2026-11-25']);
    expect(new Set(split.threads.map((t) => t.threadHash)).size).toBe(1);
  });

  // The thread id ties a conversation together; the panel needs it to count tasks, not to read
  // one. Stored hashed, it still groups rows and cannot be looked up in Teams or Purview.
  it('stores the thread id only as a hash', () => {
    const raw = new Set(RECORDS.map((r) => r.auditData?.CopilotEventData?.ThreadId));
    for (const t of parsed.threads) {
      expect(t.threadHash).toMatch(/^[0-9a-f]{64}$/);
      expect(raw.has(t.threadHash)).toBe(false);
    }
  });

  // Notebook identities embed a base64 SharePoint path; stored as is, a file location would sit
  // in a dimension that is meant to name apps.
  it('collapses notebook identities that embed a document path', () => {
    const [first] = RECORDS;
    const notebook = parseAuditRecords([
      {
        ...first!,
        auditData: { ...first!.auditData, AppIdentity: 'Notebook_T0RTUHxuMm5iZC5zaGFyZXBvaW50' },
      },
    ]);
    expect(notebook.threads[0]?.appIdentity).toBe('Notebook');
  });

  it('records the licence type where Copilot reports it', () => {
    const office = parsed.threads.filter((t) => t.appHost === 'Office');
    expect(office.map((t) => t.licenseType).sort()).toEqual(['Premium', 'Starter']);
  });

  it('skips a record with no user or no date rather than inventing one', () => {
    const [first] = RECORDS;
    const broken = parseAuditRecords([
      { ...first!, userPrincipalName: undefined },
      { ...first!, createdDateTime: undefined },
    ]);
    expect(broken.threads).toHaveLength(0);
    expect(broken.skipped).toBe(2);
  });
});

describe('Cowork tools', () => {
  it('counts tool calls for Cowork only', () => {
    const coworkCalls = RECORDS.filter((r) => r.auditData?.CopilotEventData?.AppHost === 'cowork')
      .flatMap((r) => r.auditData?.CopilotEventData?.AISystemPlugin ?? [])
      .filter((p) => p.Name).length;
    expect(parsed.tools.reduce((n, t) => n + t.calls, 0)).toBe(coworkCalls);
    expect(parsed.tools.every((t) => t.appHost === 'cowork')).toBe(true);
  });
});

describe('privacy', () => {
  // Purview attaches the files and sites Copilot touched. The panel answers "how much", never
  // "what about": none of it may reach a fact row.
  it('keeps no accessed resource, message id or address in any fact', () => {
    const keys = new Map(principalsFromAudit(parsed.threads).map((p, i) => [p.principalId, i + 1]));
    const facts = [
      ...auditThreadFacts(parsed.threads, keys, NOW),
      ...auditToolFacts(parsed.tools, keys, NOW),
    ];
    const text = JSON.stringify(facts);
    for (const record of RECORDS) {
      const ev = record.auditData?.CopilotEventData;
      for (const m of ev?.Messages ?? []) expect(text).not.toContain(String(m.Id));
      if (ev?.ThreadId) expect(text).not.toContain(ev.ThreadId);
      if (record.userPrincipalName) expect(text).not.toContain(record.userPrincipalName);
    }
    expect(text).not.toMatch(/SiteUrl|AccessedResources|ClientIP/i);
  });
});

describe('facts', () => {
  const keys = new Map(principalsFromAudit(parsed.threads).map((p, i) => [p.principalId, i + 1]));

  it('writes principal-grain rows on the M365 surface', () => {
    const facts = auditThreadFacts(parsed.threads, keys, NOW);
    expect(facts.every((f) => f['Grain'] === 'principal' && f['SurfaceKey'] === 2)).toBe(true);
  });

  // Re-reading the same window must converge, not duplicate.
  it('gives the same row key to the same thread-day on a re-read', () => {
    const again = auditThreadFacts(parseAuditRecords(RECORDS).threads, keys, NOW);
    expect(again.map((f) => f['RowKey'])).toEqual(
      auditThreadFacts(parsed.threads, keys, NOW).map((f) => f['RowKey']),
    );
    expect(new Set(again.map((f) => f['RowKey'])).size).toBe(again.length);
  });

  it('drops rows whose person has no key rather than writing an orphan', () => {
    expect(auditThreadFacts(parsed.threads, new Map(), NOW)).toEqual([]);
  });
});
