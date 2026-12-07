import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { findLeaksInFile } from '@aigov/core';
import { describe, expect, it } from 'vitest';

import {
  agentsFromCredits,
  creditFacts,
  fileHash,
  parseCredits,
  parseCreditsCsv,
  periodToDateKey,
} from './creditsCsv.js';
import {
  BOT_SELECT,
  agentsFromInventory,
  governanceFacts,
  parseInventory,
  type BotComponentRecord,
  type BotRecord,
} from './inventory.js';
import {
  TRANSCRIPT_SELECT,
  agentsFromSessions,
  botIdOf,
  newestCreatedOn,
  parseTranscripts,
  sessionFacts,
  timestampToDateKey,
  type TranscriptRecord,
} from './transcripts.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/studio');
const read = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');
const readJson = <T>(name: string): T => JSON.parse(read(name)) as T;

const transcripts = readJson<{ value: TranscriptRecord[] }>('transcripts.json').value;
const bots = readJson<{ value: BotRecord[] }>('bots.json').value;
const components = readJson<{ value: BotComponentRecord[] }>('botcomponents.json').value;
const creditsCsv = read('ppac-credits.csv');
const monthlyCsv = read('ppac-credits-monthly.csv');
const LOADED = new Date('2026-08-16T00:00:00.000Z');

const BOT1 = 'feedface-b0t1-4000-8000-00000000aaaa';
const BOT2 = 'feedface-b0t2-4000-8000-00000000bbbb';
const BOT3 = 'feedface-b0t3-4000-8000-00000000dddd';

const PROD = {
  environmentId: 'redacted-env-0000-4000-8000-000000000001',
  displayName: 'redacted-env-prod',
  envClass: 'production',
} as const;

describe('fixtures', () => {
  it('contain no unredacted identifiers', () => {
    for (const file of [
      'transcripts.json',
      'bots.json',
      'botcomponents.json',
      'ppac-credits.csv',
    ]) {
      expect(findLeaksInFile(read(file))).toEqual([]);
    }
  });
});

describe('transcript privacy constraint', () => {
  // This is the enforcement point for docs/privacy.md rule 1. The `content` column holds the
  // literal conversation — every prompt typed and every response given. A collector that fetched
  // it and discarded it would still have transported it through logs and HTTP traces.
  it('never requests the content column', () => {
    expect(TRANSCRIPT_SELECT).not.toContain('content');
    expect(TRANSCRIPT_SELECT.join(',')).not.toMatch(/content/i);
  });

  it('requests only metadata fields', () => {
    for (const field of TRANSCRIPT_SELECT) {
      expect(field).toMatch(
        /^(conversationtranscriptid|createdon|conversationstarttime|schematype|_bot_conversationtranscriptid_value)$/,
      );
    }
  });

  it('never requests conversational data from the bot table either', () => {
    expect(BOT_SELECT.join(',')).not.toMatch(/content|transcript|message/i);
  });
});

describe('parseTranscripts', () => {
  const sessions = parseTranscripts(transcripts);

  it('resolves the bot lookup', () => {
    expect(sessions).toHaveLength(3);
    expect(sessions[0]?.botId).toBe(BOT1);
  });

  // A transcript row is written when the conversation *ends*. Using createdon would push a
  // session that began at 23:51 into the following day.
  it('dates a session by when it started, not when the transcript was written', () => {
    const crossesMidnight = sessions.find((s) => s.transcriptId.endsWith('0003'));
    expect(crossesMidnight?.startedAt).toBe('2026-08-13T23:51:00Z');
    expect(crossesMidnight?.dateKey).toBe(20260813);
  });

  // Attributing a session to an unknown agent would put it at the wrong grain, and the §5.5
  // "credits per session" ratio would then divide real credits by an inflated count.
  it('skips records with no resolvable bot', () => {
    expect(sessions.some((s) => s.transcriptId.endsWith('0004'))).toBe(false);
  });

  it('tolerates alternate lookup spellings across Studio versions', () => {
    expect(botIdOf({ _botid_value: 'x' })).toBe('x');
    expect(botIdOf({ _parentbotid_value: 'y' })).toBe('y');
    expect(botIdOf({})).toBeNull();
  });

  it('converts timestamps to UTC date keys', () => {
    expect(timestampToDateKey('2026-08-13T23:51:00Z')).toBe(20260813);
    expect(() => timestampToDateKey('nope')).toThrow(/Unparseable/);
  });

  // Advancing to "now" would step over a row Dataverse was still writing as the query ran.
  it('reports the newest createdon actually seen, for the watermark', () => {
    expect(newestCreatedOn(transcripts)).toBe('2026-08-14T11:05:00Z');
    expect(newestCreatedOn([])).toBeNull();
  });
});

describe('sessionFacts', () => {
  const sessions = parseTranscripts(transcripts);
  const keys = new Map([
    [BOT1, 31],
    [BOT2, 32],
  ]);

  // The panel never asks "which session" — a row per session would grow the fact table by three
  // orders of magnitude for a number that is always aggregated before display.
  it('aggregates to one row per agent per day', () => {
    const facts = sessionFacts(sessions, keys, LOADED);
    expect(facts).toHaveLength(2);
    const bot1 = facts.find((f) => f['AgentKey'] === 31);
    expect(bot1?.['Quantity']).toBe(2);
    expect(bot1?.['DateKey']).toBe(20260813);
  });

  it('emits agent-grain rows with no principal', () => {
    const facts = sessionFacts(sessions, keys, LOADED);
    expect(facts.every((f) => f['Grain'] === 'agent' && f['PrincipalKey'] === null)).toBe(true);
    expect(facts.every((f) => f['Unit'] === 'session')).toBe(true);
  });

  it('is idempotent regardless of run time', () => {
    const a = sessionFacts(sessions, keys, LOADED).map((f) => f['RowKey']);
    const b = sessionFacts(sessions, keys, new Date('2027-01-01T00:00:00Z')).map(
      (f) => f['RowKey'],
    );
    expect(a).toEqual(b);
  });

  it('registers agents seen in sessions', () => {
    const agents = agentsFromSessions(sessions, PROD);
    expect(agents.map((a) => a.agentId).sort()).toEqual([BOT1, BOT2].sort());
    expect(agents.every((a) => a.source === 'Dataverse')).toBe(true);
    expect(agents.every((a) => a.environmentId === PROD.environmentId)).toBe(true);
  });

  // Sessions say nothing about ownership. Passing an owner would clear the one the inventory
  // recorded every time sessions were collected.
  it('does not claim to know the owner', () => {
    expect(agentsFromSessions(sessions, PROD).every((a) => !('owner' in a))).toBe(true);
  });
});

describe('parseInventory', () => {
  const entries = parseInventory(bots, components);

  it('returns one entry per bot with its component count', () => {
    expect(entries).toHaveLength(3);
    expect(entries.find((e) => e.agentId === BOT1)?.componentCount).toBe(2);
    expect(entries.find((e) => e.agentId === BOT3)?.componentCount).toBe(0);
  });

  it('detects a missing owner', () => {
    expect(entries.find((e) => e.agentId === BOT1)?.ownerId).not.toBeNull();
    expect(entries.find((e) => e.agentId === BOT2)?.ownerId).toBeNull();
  });

  it('carries the owner display name when Dataverse formats it', () => {
    expect(entries.find((e) => e.agentId === BOT1)?.ownerName).toBe('redacted-owner-one');
    expect(entries.find((e) => e.agentId === BOT2)?.ownerName).toBeNull();
  });

  // An unowned disabled agent is exactly what a governance review wants to see. Dropping it here
  // would make it invisible rather than resolved.
  it('keeps inactive agents in the inventory', () => {
    const retired = entries.find((e) => e.agentId === BOT3);
    expect(retired).toBeDefined();
    expect(retired?.isActive).toBe(false);
  });

  it('reads ismanaged, treating an absent flag as built in the tenant', () => {
    const [first, ...rest] = bots;
    const flagged = parseInventory([{ ...first, ismanaged: true }, ...rest], components);
    expect(flagged.find((e) => e.agentId === BOT1)?.isManaged).toBe(true);
    expect(flagged.find((e) => e.agentId === BOT2)?.isManaged).toBe(false);
  });
});

describe('governanceFacts', () => {
  const entries = parseInventory(bots, components);
  const keys = new Map([
    [BOT1, 31],
    [BOT2, 32],
    [BOT3, 33],
  ]);

  it('flags owner presence per agent', () => {
    const facts = governanceFacts(entries, keys, LOADED, LOADED);
    expect(facts).toHaveLength(3);
    expect(facts.find((f) => f['AgentKey'] === 31)?.['OwnerPresent']).toBe(true);
    expect(facts.find((f) => f['AgentKey'] === 32)?.['OwnerPresent']).toBe(false);
  });

  // Dataverse always fills `ownerid`; an agent nobody claimed falls to the built-in SYSTEM user.
  // Counting that as owned is how "100% owned" appeared on a tenant where nobody answers for 13
  // agents.
  it('does not count the Dataverse SYSTEM user as an owner', () => {
    const system = entries.map((e) => (e.agentId === BOT1 ? { ...e, ownerName: 'SYSTEM' } : e));
    const facts = governanceFacts(system, keys, LOADED, LOADED);
    expect(facts.find((f) => f['AgentKey'] === 31)?.['OwnerPresent']).toBe(false);
  });

  it('stamps the snapshot with the run date', () => {
    const facts = governanceFacts(entries, keys, LOADED, LOADED);
    expect(facts.every((f) => f['DateKey'] === 20260816)).toBe(true);
  });

  // Guessing an environment class from a name would put a governance judgement in the hands of a
  // naming convention; a placeholder risk score would be read as a measurement.
  it('leaves EnvClass and RiskScore null rather than guessing', () => {
    const facts = governanceFacts(entries, keys, LOADED, LOADED);
    expect(facts.every((f) => f['EnvClass'] === null && f['RiskScore'] === null)).toBe(true);
  });

  it('takes EnvClass from the platform environment type when known', () => {
    const facts = governanceFacts(entries, keys, LOADED, LOADED, 'production');
    expect(facts.every((f) => f['EnvClass'] === 'production')).toBe(true);
  });

  // Nobody in the tenant can give a Microsoft-installed agent an owner, so it must not appear
  // as an unowned agent to chase.
  it('leaves Microsoft-installed agents out of the snapshot', () => {
    const managed = entries.map((e) => (e.agentId === BOT2 ? { ...e, isManaged: true } : e));
    const facts = governanceFacts(managed, keys, LOADED, LOADED);
    expect(facts.map((f) => f['AgentKey']).sort()).toEqual([31, 33]);
  });

  // The audit log names a Studio agent by environment and schema name, never by bot id; without
  // the schema name its activity could not be matched to the agent.
  it('carries the schema name the audit log identifies agents by', () => {
    const agents = agentsFromInventory(entries, PROD);
    const withSchema = bots.filter((b) => b.schemaname);
    expect(withSchema.length).toBeGreaterThan(0);
    for (const bot of withSchema) {
      expect(agents.find((a) => a.agentId === bot.botid)?.schemaName).toBe(bot.schemaname);
    }
  });

  it('registers inventory agents with their owner and environment', () => {
    const agents = agentsFromInventory(entries, PROD);
    expect(agents.find((a) => a.agentId === BOT1)?.owner).toBe('redacted-owner-one');
    // Known to have no owner is not the same as not knowing: null clears, absence keeps.
    expect(agents.find((a) => a.agentId === BOT2)?.owner).toBeNull();
    expect(agents.every((a) => a.source === 'Dataverse')).toBe(true);
    expect(agents.every((a) => a.environmentId === PROD.environmentId)).toBe(true);
    expect(agents.every((a) => a.envClass === 'production')).toBe(true);
    expect(agents.every((a) => a.isManaged === false)).toBe(true);
  });
});

describe('PPAC credits CSV', () => {
  it('parses the daily export', () => {
    const rows = parseCreditsCsv(creditsCsv);
    expect(rows).toHaveLength(4);
    expect(rows[0]?.credits).toBe(1240);
    expect(rows[0]?.harness).toBe('Copilot Chat');
  });

  it('strips thousands separators from localised numbers', () => {
    expect(parseCredits('1,240')).toBe(1240);
    expect(parseCredits('32 415')).toBe(32415);
    expect(parseCredits('88')).toBe(88);
    expect(parseCredits('not a number')).toBeNull();
  });

  // PPAC has shipped both daily and monthly exports. A month collapses to its first day so it
  // lands on a real DimDate row and never masquerades as a daily figure in a 90-day trend.
  it('handles a monthly export with different column names', () => {
    const rows = parseCreditsCsv(monthlyCsv);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.dateKey).toBe(20260801);
    expect(rows[0]?.credits).toBe(32415);
  });

  it('normalises period spellings', () => {
    expect(periodToDateKey('2026-08-13')).toBe(20260813);
    expect(periodToDateKey('2026-08')).toBe(20260801);
    expect(periodToDateKey('gibberish')).toBeNull();
  });

  // Importing zeroes would render as a collapse in agent activity — the plausible wrong number a
  // governance tool must not produce.
  it('fails loudly when a required column disappears', () => {
    expect(() => parseCreditsCsv('Foo,Bar\n1,2\n')).toThrow(/missing required column/);
  });

  it('falls back to the agent name when the export carries no id', () => {
    const rows = parseCreditsCsv(monthlyCsv);
    expect(rows[0]?.agentId).toBe('redacted-hr-assist');
  });

  it('hashes content for the ingestion watermark', () => {
    expect(fileHash(creditsCsv)).toBe(fileHash(creditsCsv));
    expect(fileHash(creditsCsv)).not.toBe(fileHash(monthlyCsv));
  });
});

describe('creditFacts', () => {
  const rows = parseCreditsCsv(creditsCsv);
  const keys = new Map([
    [BOT1, 31],
    [BOT2, 32],
  ]);

  it('emits agent-grain credit rows', () => {
    const facts = creditFacts(rows, keys, LOADED);
    expect(facts).toHaveLength(4);
    expect(facts.every((f) => f['Unit'] === 'copilot_credit' && f['Grain'] === 'agent')).toBe(true);
  });

  // The same agent on the same day legitimately consumes credits through more than one harness.
  // Collapsing them would silently keep only the last one parsed.
  it('keeps the same agent-day distinct per harness', () => {
    const facts = creditFacts(rows, keys, LOADED);
    const sameDay = facts.filter((f) => f['DateKey'] === 20260813 && f['AgentKey'] === 31);
    expect(sameDay).toHaveLength(2);
    expect(new Set(sameDay.map((f) => f['RowKey'])).size).toBe(2);
  });

  // Credits are prepaid capacity; Microsoft publishes no per-credit rate that survives an
  // enterprise agreement, so euros come from the tenant's own DimUnitRate.
  it('leaves cost null', () => {
    const facts = creditFacts(rows, keys, LOADED);
    expect(facts.every((f) => f['Cost'] === null && f['CostEur'] === null)).toBe(true);
  });

  it('deduplicates agents for the dimension upsert', () => {
    expect(agentsFromCredits(rows)).toHaveLength(2);
  });
});
