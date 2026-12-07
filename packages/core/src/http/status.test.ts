import { describe, expect, it } from 'vitest';

import { HttpStatusError, isAccessRefused } from './status.js';

describe('isAccessRefused', () => {
  it('is true for 401 and 403', () => {
    expect(isAccessRefused(new HttpStatusError('x', 401))).toBe(true);
    expect(isAccessRefused(new HttpStatusError('x', 403))).toBe(true);
  });

  it('is false for an outage or a missing resource', () => {
    for (const status of [404, 429, 500, 503]) {
      expect(isAccessRefused(new HttpStatusError('x', status))).toBe(false);
    }
  });

  it('does not read a status out of a plain message', () => {
    expect(isAccessRefused(new Error('request failed (HTTP 403)'))).toBe(false);
    expect(isAccessRefused('403')).toBe(false);
  });
});
