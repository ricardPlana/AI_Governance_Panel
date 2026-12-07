import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLogger, errorMessage } from './log.js';

function capture(fn: () => void): string[] {
  const lines: string[] = [];
  const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  try {
    fn();
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
  return lines;
}

afterEach(() => {
  delete process.env['AIGOV_LOG_LEVEL'];
});

describe('structured output', () => {
  it('writes one JSON object per line', () => {
    const lines = capture(() => createLogger().info('collector finished', { rows: 42 }));
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed['level']).toBe('info');
    expect(parsed['msg']).toBe('collector finished');
    expect(parsed['rows']).toBe(42);
    expect(parsed['ts']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('binds context through child loggers', () => {
    const lines = capture(() =>
      createLogger({ run: 'abc' }).child({ collector: 'github-seats' }).info('start'),
    );
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed['run']).toBe('abc');
    expect(parsed['collector']).toBe('github-seats');
  });

  it('sends errors to stderr', () => {
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    createLogger().error('boom');
    expect(stderr).toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
    stdout.mockRestore();
    stderr.mockRestore();
  });

  it('honours AIGOV_LOG_LEVEL', () => {
    process.env['AIGOV_LOG_LEVEL'] = 'warn';
    expect(capture(() => createLogger().info('quiet'))).toHaveLength(0);
    expect(capture(() => createLogger().warn('loud'))).toHaveLength(1);
  });

  it('omits undefined fields rather than writing null', () => {
    const lines = capture(() => createLogger().info('x', { maybe: undefined, sure: 1 }));
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect('maybe' in parsed).toBe(false);
    expect(parsed['sure']).toBe(1);
  });
});

describe('identifier scrubbing', () => {
  // docs/privacy.md rule 4, enforced in the writer. "Do not log UPNs" is a rule someone breaks
  // while debugging at 6pm; scrubbing here means breaking it has no consequence.
  it('scrubs an address out of the message', () => {
    const lines = capture(() => createLogger().info('failed for jdoe@fabrikam.com'));
    expect(lines[0]).not.toContain('fabrikam.com');
    expect(lines[0]).toContain('example.invalid');
  });

  it('scrubs a GUID out of a field value', () => {
    const lines = capture(() =>
      createLogger().info('tenant', { tenantId: '1b2e3c4d-5f60-4a7b-8c9d-0e1f2a3b4c5d' }),
    );
    expect(lines[0]).not.toContain('1b2e3c4d');
    expect(lines[0]).toContain('feedface');
  });

  it('leaves counts and flags untouched — they are the point of the log line', () => {
    const lines = capture(() =>
      createLogger().info('done', { rows: 1234, skipped: false, collector: 'github-seats' }),
    );
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed['rows']).toBe(1234);
    expect(parsed['skipped']).toBe(false);
    expect(parsed['collector']).toBe('github-seats');
  });

  it('is stable, so two lines about the same user still correlate', () => {
    const a = capture(() => createLogger().info('u', { who: 'jdoe@fabrikam.com' }));
    const b = capture(() => createLogger().info('u', { who: 'jdoe@fabrikam.com' }));
    const first = JSON.parse(a[0]!) as Record<string, string>;
    const second = JSON.parse(b[0]!) as Record<string, string>;
    expect(first['who']).toBe(second['who']);
  });
});

describe('errorMessage', () => {
  it('takes the message from an Error', () => {
    expect(errorMessage(new Error('nope'))).toBe('nope');
  });

  it('stringifies anything else', () => {
    expect(errorMessage('plain')).toBe('plain');
    expect(errorMessage(404)).toBe('404');
  });
});
