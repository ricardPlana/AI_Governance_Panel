import { createElement, Fragment } from 'react';
import { describe, expect, it } from 'vitest';

import { cellMatches, nodeText, normalize, parseNumber, parseNumericFilter } from './tableFilter';

describe('normalize', () => {
  it('ignores case and accents', () => {
    expect(normalize('  Gestión ')).toBe('gestion');
    expect(normalize('JOSÉ')).toBe('jose');
  });
});

describe('parseNumber', () => {
  it('reads the panel’s Spanish thousands separator', () => {
    expect(parseNumber('1.234')).toBe(1234);
    expect(parseNumber('180.000')).toBe(180000);
    expect(parseNumber('1.234.567')).toBe(1234567);
  });

  it('reads a decimal written either way', () => {
    expect(parseNumber('1,5')).toBe(1.5);
    expect(parseNumber('1.5')).toBe(1.5);
    expect(parseNumber('1.234,5')).toBe(1234.5);
    expect(parseNumber('1,234.5')).toBe(1234.5);
    expect(parseNumber('1,234,567')).toBe(1234567);
  });

  it('drops currency and percent signs', () => {
    expect(parseNumber('46 €')).toBe(46);
    expect(parseNumber('12%')).toBe(12);
  });

  it('refuses text', () => {
    expect(parseNumber('n/a')).toBeNull();
    expect(parseNumber('')).toBeNull();
  });
});

describe('parseNumericFilter', () => {
  it('understands comparisons', () => {
    expect(parseNumericFilter('>100')!(101)).toBe(true);
    expect(parseNumericFilter('>100')!(100)).toBe(false);
    expect(parseNumericFilter('>= 100')!(100)).toBe(true);
    expect(parseNumericFilter('<0,5')!(0.4)).toBe(true);
    expect(parseNumericFilter('<=5')!(6)).toBe(false);
    expect(parseNumericFilter('=12')!(12)).toBe(true);
  });

  it('understands an inclusive range, in either order', () => {
    const test = parseNumericFilter('20-10')!;
    expect([9, 10, 15, 20, 21].map(test)).toEqual([false, true, true, true, false]);
    expect(parseNumericFilter('1.000..2.000')!(1500)).toBe(true);
  });

  it('keeps a leading minus a negative number, not a range', () => {
    expect(parseNumericFilter('-5')!(-5)).toBe(true);
    expect(parseNumericFilter('-10--5')!(-7)).toBe(true);
  });

  it('treats a bare number as equality', () => {
    expect(parseNumericFilter('7')!(7)).toBe(true);
    expect(parseNumericFilter('7')!(70)).toBe(false);
  });

  it('returns null for anything that is not a comparison', () => {
    expect(parseNumericFilter('abc')).toBeNull();
    expect(parseNumericFilter('>abc')).toBeNull();
  });
});

describe('cellMatches', () => {
  it('passes everything with an empty filter', () => {
    expect(cellMatches({ text: '', number: null }, '  ', true)).toBe(true);
  });

  it('compares numbers on a numeric column', () => {
    expect(cellMatches({ text: '1.234', number: 1234 }, '>1000', true)).toBe(true);
    expect(cellMatches({ text: '999', number: 999 }, '>1000', true)).toBe(false);
  });

  it('never lets an unmeasured cell pass a comparison', () => {
    expect(cellMatches({ text: '—', number: null }, '<5', true)).toBe(false);
  });

  it('falls back to text when the filter is not a comparison', () => {
    expect(cellMatches({ text: 'hace 3 d', number: 3 }, 'hace', true)).toBe(true);
  });

  it('matches text without accents or case on a text column', () => {
    expect(cellMatches({ text: 'Gestión de costes', number: null }, 'GESTION', false)).toBe(true);
    expect(cellMatches({ text: 'Cowork', number: null }, 'studio', false)).toBe(false);
  });

  it('does not compare on a text column', () => {
    expect(cellMatches({ text: 'Equipo 12', number: null }, '>10', false)).toBe(false);
  });
});

describe('nodeText', () => {
  it('reads strings, numbers, arrays and nested HTML elements', () => {
    const node = createElement(
      'span',
      null,
      'Cowork ',
      createElement('strong', null, 42),
      createElement(Fragment, null, [' tareas']),
    );
    expect(nodeText(node).replace(/\s+/g, ' ')).toBe('Cowork 42 tareas');
  });

  it('does not run components', () => {
    const Badge = (): null => null;
    expect(nodeText(createElement(Badge))).toBe('');
  });

  it('ignores booleans and null', () => {
    expect(nodeText([null, false, 'x'])).toBe('x');
  });
});
