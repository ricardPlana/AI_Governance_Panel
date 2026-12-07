/**
 * Table ordering.
 *
 * The bug these pin: a column whose cell rendered the freshest activity in a group while its sort
 * key returned the stalest. Clicking the header reordered the table correctly by a number that was
 * never on screen, so the control read as broken.
 */
import { describe, expect, it } from 'vitest';

import { compareSortValues, freshestOf } from './sorting';

const sort = <T>(rows: readonly T[], key: (r: T) => number | string | null, desc: boolean): T[] =>
  [...rows].sort((a, b) => compareSortValues(key(a), key(b), desc));

describe('compareSortValues', () => {
  it('orders numbers numerically, not as text', () => {
    const rows = [{ n: 9 }, { n: 77 }, { n: 100 }];
    expect(sort(rows, (r) => r.n, false).map((r) => r.n)).toEqual([9, 77, 100]);
    expect(sort(rows, (r) => r.n, true).map((r) => r.n)).toEqual([100, 77, 9]);
  });

  it('orders text case- and accent-insensitively', () => {
    const rows = [{ s: 'Ángel' }, { s: 'abel' }, { s: 'Zoe' }];
    expect(sort(rows, (r) => r.s, false).map((r) => r.s)).toEqual(['abel', 'Ángel', 'Zoe']);
  });

  it('puts absent values last ascending', () => {
    const rows = [{ n: 3 }, { n: null }, { n: 1 }];
    expect(sort(rows, (r) => r.n, false).map((r) => r.n)).toEqual([1, 3, null]);
  });

  it('puts absent values last descending too, rather than flipping them to the top', () => {
    // The whole point. A null is off the scale, not at an end of it: people nobody measured
    // must not lead a list headed "opens the fewest applications".
    const rows = [{ n: 3 }, { n: null }, { n: 1 }];
    expect(sort(rows, (r) => r.n, true).map((r) => r.n)).toEqual([3, 1, null]);
  });

  it('treats an all-absent column as already ordered', () => {
    const rows = [{ n: null }, { n: null }];
    expect(sort(rows, (r) => r.n, true).map((r) => r.n)).toEqual([null, null]);
  });
});

describe('freshestOf', () => {
  const row = (DaysSinceActivity: number | null, id = '') => ({ DaysSinceActivity, id });

  it('picks the most recent activity in the group', () => {
    // Not the stalest. This is the reduction the badge renders, and the sort key must match it or
    // the column orders by something invisible.
    expect(freshestOf([row(22), row(4), row(11)])?.DaysSinceActivity).toBe(4);
  });

  it('ignores rows with no recorded activity when others have some', () => {
    expect(freshestOf([row(null), row(9), row(null)])?.DaysSinceActivity).toBe(9);
  });

  it('returns null when nothing in the group has been used', () => {
    expect(freshestOf([row(null), row(null)])).toBeNull();
  });

  it('returns null for an empty group rather than throwing', () => {
    // Math.max() of nothing is -Infinity, which would sort a group of nobody as the freshest
    // possible. The previous implementation did exactly that.
    expect(freshestOf([])).toBeNull();
  });

  it('orders a table the same way the badge reads', () => {
    const people = [
      { name: 'stale', licences: [row(22), row(30)] },
      { name: 'fresh', licences: [row(4), row(60)] },
      { name: 'never', licences: [row(null)] },
    ];
    const key = (p: (typeof people)[number]): number =>
      freshestOf(p.licences)?.DaysSinceActivity ?? Number.MAX_SAFE_INTEGER;

    expect(sort(people, key, false).map((p) => p.name)).toEqual(['fresh', 'stale', 'never']);
    // Descending puts never-used first: a seat with no recorded activity is the one worth looking
    // at. Note 'fresh' holds a 60-day licence and still sorts as fresh, because the badge says 4d.
    expect(sort(people, key, true).map((p) => p.name)).toEqual(['never', 'stale', 'fresh']);
  });
});
