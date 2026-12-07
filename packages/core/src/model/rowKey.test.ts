import { describe, expect, it } from 'vitest';

import { rowKey } from './rowKey.js';

describe('rowKey', () => {
  it('is deterministic across calls', () => {
    const a = rowKey('FactConsumption', 'GitHubCopilot', '2026-08-14', 'tenant');
    const b = rowKey('FactConsumption', 'GitHubCopilot', '2026-08-14', 'tenant');
    expect(a).toBe(b);
  });

  it('returns a 64-character lowercase hex digest', () => {
    expect(rowKey('x')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is order-sensitive', () => {
    expect(rowKey('a', 'b')).not.toBe(rowKey('b', 'a'));
  });

  it('distinguishes types that stringify identically', () => {
    expect(rowKey(1)).not.toBe(rowKey('1'));
    expect(rowKey(true)).not.toBe(rowKey('1'));
  });

  // A tenant-grain row carries PrincipalKey = null by design (amendment A1). That null has to
  // participate in the key, otherwise it would collide with a row that simply omitted the field.
  it('distinguishes null, undefined and the empty string', () => {
    const keys = new Set([rowKey(null), rowKey(undefined), rowKey('')]);
    expect(keys.size).toBe(3);
  });

  // Agent and environment names are free text and can contain any separator character we might
  // have picked, so the encoding must not depend on one.
  it('resists separator injection between parts', () => {
    expect(rowKey('ab', 'c')).not.toBe(rowKey('a', 'bc'));
    expect(rowKey('a:b')).not.toBe(rowKey('a', 'b'));
    expect(rowKey('s1:a')).not.toBe(rowKey('a'));
  });

  it('distinguishes different arities', () => {
    expect(rowKey('a')).not.toBe(rowKey('a', null));
  });

  it('encodes dates by instant, not by object identity', () => {
    const iso = '2026-08-14T00:00:00.000Z';
    expect(rowKey(new Date(iso))).toBe(rowKey(new Date(iso)));
    expect(rowKey(new Date(iso))).not.toBe(rowKey(iso));
  });

  // The realistic shape: the same GitHub day re-collected on the sliding window must converge.
  it('produces one key for a fact row re-collected on the sliding window', () => {
    const natural = ['FactConsumption', 'GitHubCopilot', '2026-08-14', 'principal', 'u-123'];
    expect(rowKey(...natural)).toBe(rowKey(...natural));
  });
});
