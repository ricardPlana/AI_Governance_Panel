import { Children, Fragment, isValidElement, type ReactNode } from 'react';

/**
 * Filtering helpers for tables.
 *
 * Pure and outside `components/ui.tsx` for the same reason as `sorting.ts`: the failures worth
 * guarding against (a filter that drops rows with no value, "1.234" read as one point two, a
 * badge that cannot be searched for) are much easier to pin with a test than to spot on screen.
 */

/** Lower-case, without accents, so "gestion" finds "Gestión" and "JOSE" finds "José". */
export function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/**
 * The readable text inside a rendered cell.
 *
 * Walks strings, numbers, arrays, fragments and plain HTML elements. It does not run components:
 * a `<RagBadge>` holds its words in its own render rather than in its props, so callers fall back
 * to the row's raw value for those.
 */
export function nodeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).filter(Boolean).join(' ');
  if (isValidElement(node)) {
    if (typeof node.type === 'string' || node.type === Fragment) {
      const children = (node.props as { children?: ReactNode }).children;
      return Children.toArray(children).map(nodeText).filter(Boolean).join(' ');
    }
  }
  return '';
}

/**
 * A number typed by a person, in either locale.
 *
 * "1.234" is one thousand two hundred and thirty-four in Spanish and the panel shows numbers that
 * way, so a dot followed by exactly three digits is a thousands separator. "1,5" and "1.5" are
 * both one and a half. With both marks present, the last one is the decimal.
 */
export function parseNumber(input: string): number | null {
  // \s covers the non-breaking space Intl puts between a number and "€".
  let s = input.replace(/[\s€$%]/g, '');
  if (s === '' || !/^[-+]?[\d.,]+$/.test(s)) return null;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? '.' : ',';
    const thousands = decimal === '.' ? ',' : '.';
    s = s.split(thousands).join('').replace(decimal, '.');
  } else if (lastComma >= 0) {
    // Two or more commas can only be thousands ("1,234,567"); a single one is a decimal ("1,5").
    s = /^[-+]?\d{1,3}(,\d{3}){2,}$/.test(s) ? s.split(',').join('') : s.replace(',', '.');
  } else if (lastDot >= 0 && /^[-+]?\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.split('.').join('');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export type NumericTest = (value: number) => boolean;

/**
 * A comparison typed into a numeric column's filter: `>100`, `>=5`, `<0,5`, `=12`, `10-20` (both
 * ends included) or a bare number (equal). Returns null for anything else, and the caller then
 * matches the text instead, so typing "n/a" or a name never silently filters everything out.
 */
export function parseNumericFilter(input: string): NumericTest | null {
  const s = input.trim();
  const cmp = /^(>=|<=|>|<|=)\s*(.+)$/.exec(s);
  if (cmp) {
    const n = parseNumber(cmp[2]!);
    if (n === null) return null;
    switch (cmp[1]) {
      case '>':
        return (v) => v > n;
      case '>=':
        return (v) => v >= n;
      case '<':
        return (v) => v < n;
      case '<=':
        return (v) => v <= n;
      default:
        return (v) => v === n;
    }
  }
  // A range needs digits either side of the dash, so a leading minus stays a negative number.
  const range = /^(-?[\d.,\s]+?)\s*(?:-|–|\.\.)\s*(-?[\d.,\s]+)$/.exec(s);
  if (range) {
    const a = parseNumber(range[1]!);
    const b = parseNumber(range[2]!);
    if (a !== null && b !== null) {
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      return (v) => v >= lo && v <= hi;
    }
  }
  const n = parseNumber(s);
  return n === null ? null : (v) => v === n;
}

/** What one cell offers to a filter: its readable text, and its number where it has one. */
export interface CellProbe {
  readonly text: string;
  readonly number: number | null;
}

/**
 * Whether a cell passes one column's filter.
 *
 * On a numeric column a comparison tests the number. A cell with no number fails a comparison:
 * "more than 100" is not true of "not measured". Anything that is not a comparison matches the
 * text, as on any other column.
 */
export function cellMatches(cell: CellProbe, filter: string, numeric: boolean): boolean {
  const wanted = normalize(filter);
  if (wanted === '') return true;
  if (numeric) {
    const test = parseNumericFilter(filter);
    if (test) return cell.number !== null && test(cell.number);
  }
  return normalize(cell.text).includes(wanted);
}
