import { describe, expect, it } from 'vitest';

import { migrationVersion, splitBatches } from './migrate.js';

describe('splitBatches', () => {
  it('splits on a bare GO line', () => {
    expect(splitBatches('SELECT 1\nGO\nSELECT 2')).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('is case-insensitive and tolerates surrounding whitespace', () => {
    expect(splitBatches('SELECT 1\n  go  \nSELECT 2')).toHaveLength(2);
  });

  // "GO" appears inside identifiers and string literals; only a line that is *only* GO separates
  // batches, or `CREATE TABLE Cargo (...)` would be torn in half.
  it('ignores GO embedded in a statement', () => {
    expect(splitBatches("SELECT 'GO' AS x, Cargo FROM t")).toHaveLength(1);
  });

  it('drops empty batches from trailing separators', () => {
    expect(splitBatches('SELECT 1\nGO\n\nGO\n')).toEqual(['SELECT 1']);
  });
});

describe('migrationVersion', () => {
  it('reads the leading number', () => {
    expect(migrationVersion('0001_initial.sql')).toBe(1);
    expect(migrationVersion('/abs/path/0012_add_views.sql')).toBe(12);
  });

  it('refuses an unnumbered file rather than guessing an order', () => {
    expect(() => migrationVersion('initial.sql')).toThrow(/must start with a number/);
  });
});
