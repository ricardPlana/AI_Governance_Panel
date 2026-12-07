/**
 * Ordering helpers for sortable tables.
 *
 * Pure, and deliberately not inside `components/ui.tsx`: the defect these exist to prevent is a
 * column that orders by a different quantity from the one it renders, and that is far easier to
 * pin with a test than to spot in a table of fifty rows.
 */

/** What a column may order by. `null` means "no value here", never zero. */
export type SortKey = number | string | null;

/**
 * Order two sort keys, with absence always last.
 *
 * Nulls sort to the bottom in *both* directions rather than flipping with everything else. They are
 * not an extreme of the scale, they are off it: "not measured" is not the smallest number of apps
 * opened, and "never active" is not the most recent activity. Sorting them as either end puts rows
 * nobody has measured at the top of a list the reader is about to act on.
 */
export function compareSortValues(a: SortKey, b: SortKey, desc: boolean): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const order =
    typeof a === 'number' && typeof b === 'number'
      ? a - b
      : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  return desc ? -order : order;
}

/**
 * The row in a group whose activity is the most recent — the one an `ActivityBadge` over that
 * group displays.
 *
 * Exists so a column's sort key can be built from the same reduction its cell renders. They
 * diverged once: the cell showed the freshest activity in the group while the sort key returned
 * `Math.max(...)`, the *stalest*. Sorting then worked perfectly and ordered the table by a number
 * that appeared nowhere on screen, which is indistinguishable from a broken button.
 *
 * Returns null when no row in the group has any recorded activity. Callers ordering by this should
 * map that to `Number.MAX_SAFE_INTEGER`, not 0 — never-used is the most stale thing there is, and
 * treating it as zero days buries the row that most deserves attention at the fresh end.
 */
export function freshestOf<T extends { DaysSinceActivity: number | null }>(
  group: readonly T[],
): T | null {
  return group.reduce<T | null>((acc, r) => {
    if (r.DaysSinceActivity == null) return acc;
    return acc == null || (acc.DaysSinceActivity ?? Infinity) > r.DaysSinceActivity ? r : acc;
  }, null);
}
