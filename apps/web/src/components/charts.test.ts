import { describe, expect, it } from 'vitest';

import { markIsolated } from './charts';

const marked = (v: number) => ({ value: v, symbol: 'circle', symbolSize: 8 });

describe('markIsolated', () => {
  it('marks a lone point, which a line without symbols would not draw at all', () => {
    expect(markIsolated([5])).toEqual([marked(5)]);
    expect(markIsolated([null, 5, null])).toEqual([null, marked(5), null]);
  });

  it('leaves points that have a neighbour to the line', () => {
    expect(markIsolated([1, 2, null, 4])).toEqual([1, 2, null, marked(4)]);
  });

  it('keeps nulls as gaps', () => {
    expect(markIsolated([null, null])).toEqual([null, null]);
  });
});
