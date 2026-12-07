import { describe, expect, it } from 'vitest';

import type { CollectorState } from '@aigov/core';

import {
  AUDIT_QUERY_TIMEOUT_HOURS,
  AUDIT_RETENTION_DAYS,
  COPILOT_AUDIT_SEARCH,
  auditQueryAction,
  auditSearchBody,
  earliestAuditDay,
  nextAuditWindow,
} from './auditCollect.js';

const NOW = new Date('2026-11-29T15:30:00Z');

function state(watermark: string | null): CollectorState {
  return {
    collector: 'm365-copilot-audit',
    watermarkValue: watermark,
    lastRunUtc: null,
    lastSuccessUtc: null,
    lastRowsWritten: 0,
    lastError: null,
    consecutiveFailures: 0,
  };
}

describe('nextAuditWindow', () => {
  // Audit (Standard) keeps 180 days; the first run takes all of it but the two edge days, whose
  // midnight start would fall outside the retention and make Purview fail the whole search.
  it('reaches back to the retention on a first run, in whole UTC days', () => {
    const window = nextAuditWindow(null, NOW);
    expect(window?.from.toISOString()).toBe('2026-06-04T00:00:00.000Z');
    expect(window?.to.toISOString()).toBe('2026-11-29T00:00:00.000Z');
  });

  // The failed search in Azure: run at 17:40, it asked from 2026-06-03 00:00, 17 hours past the
  // retention line; the night run repeated it from 06-04 00:00, 3½ hours past.
  it('starts at least a full day inside the retention, at any hour', () => {
    for (const at of ['2026-11-30T17:40:00Z', '2026-12-01T03:30:00Z', '2026-12-01T23:59:59Z']) {
      const now = new Date(at);
      const from = nextAuditWindow(null, now)!.from;
      const retentionLine = now.getTime() - AUDIT_RETENTION_DAYS * 86_400_000;
      expect(from.getTime() - retentionLine).toBeGreaterThanOrEqual(86_400_000);
      expect(from.getUTCHours()).toBe(0);
    }
  });

  it('holds a long-stale watermark inside the retention too', () => {
    const window = nextAuditWindow(state('2026-01-01T00:00:00.000Z'), NOW);
    expect(window?.from).toEqual(earliestAuditDay(NOW));
  });

  // Records can take up to a day to become searchable, so the last loaded day is asked for again.
  it('restarts one day before the watermark', () => {
    const window = nextAuditWindow(state('2026-11-27T00:00:00.000Z'), NOW);
    expect(window?.from.toISOString()).toBe('2026-11-26T00:00:00.000Z');
    expect(window?.to.toISOString()).toBe('2026-11-29T00:00:00.000Z');
  });

  // One search covers the whole span: its cost is the wait, not the size, so splitting it would
  // only multiply the hours.
  it('asks for the whole span in one search', () => {
    const window = nextAuditWindow(state('2026-11-01T00:00:00.000Z'), NOW);
    expect(window?.from.toISOString()).toBe('2026-10-31T00:00:00.000Z');
  });

  it('has nothing to ask for when today is the only day left', () => {
    expect(nextAuditWindow(state('2026-11-30T00:00:00.000Z'), NOW)).toBeNull();
  });
});

describe('auditQueryAction', () => {
  const created = new Date('2026-11-29T12:00:00Z');

  it('harvests a finished search', () => {
    expect(auditQueryAction('succeeded', created, NOW)).toBe('harvest');
  });

  it('waits on a search that is still running', () => {
    expect(auditQueryAction('running', created, NOW)).toBe('wait');
    expect(auditQueryAction('notStarted', created, NOW)).toBe('wait');
  });

  // A stuck search must not hold the collector forever: abandoning it lets the next run search
  // the same days again, because the watermark never moved.
  it('abandons a search that has run past the timeout', () => {
    const late = new Date(created.getTime() + (AUDIT_QUERY_TIMEOUT_HOURS + 1) * 3_600_000);
    expect(auditQueryAction('running', created, late)).toBe('abandon');
  });

  it('drops a failed or cancelled search', () => {
    expect(auditQueryAction('failed', created, NOW)).toBe('drop');
    expect(auditQueryAction('cancelled', created, NOW)).toBe('drop');
  });
});

describe('the Copilot interactions search', () => {
  // The request the collector has always sent, now built from a spec: it must not have changed.
  it('asks for every Copilot interaction in the window and nothing else', () => {
    expect(
      auditSearchBody(COPILOT_AUDIT_SEARCH, {
        from: new Date('2026-11-26T00:00:00Z'),
        to: new Date('2026-11-29T00:00:00Z'),
      }),
    ).toEqual({
      '@odata.type': '#microsoft.graph.security.auditLogQuery',
      displayName: 'aigov copilot audit 2026-11-26',
      filterStartDateTime: '2026-11-26T00:00:00.000Z',
      filterEndDateTime: '2026-11-29T00:00:00.000Z',
      recordTypeFilters: ['copilotInteraction'],
    });
  });
});
