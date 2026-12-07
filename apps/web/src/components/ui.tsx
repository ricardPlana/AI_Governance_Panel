import {
  Fragment,
  useId,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';

import { common } from '../i18n/common';
import { useT } from '../i18n';
import { compareSortValues, freshestOf, type SortKey } from '../sorting';
import { cellMatches, nodeText, normalize, type CellProbe } from '../tableFilter';
import { useFirstLoadPending } from '../useKpi';

export { freshestOf };

/** Shared presentation pieces. None of them compute a measure — that lives in SQL. */

export function StatTile({
  label,
  value,
  foot,
}: {
  label: string;
  value: ReactNode;
  foot?: ReactNode;
}): ReactElement {
  // "—" means "no signal" once the data is in; before that it only means "not yet", which a
  // placeholder says without inviting anyone to read a missing number.
  const pending = useFirstLoadPending();
  const blank = value === null || value === undefined || value === '' || value === '—';
  return (
    <div className="tile">
      <div className="label">{label}</div>
      <div className="value">
        {pending && blank ? <span className="skeleton" aria-hidden="true" /> : value}
      </div>
      {foot ? <div className="foot">{foot}</div> : null}
    </div>
  );
}

/**
 * Red/amber/green, never as colour alone.
 *
 * Status red and green measure ΔE 4.1 apart under deuteranopia — effectively identical to roughly
 * one man in twelve. The glyph and the word carry the meaning; the colour only reinforces it.
 */
export function RagBadge({ rag }: { rag: string | null | undefined }): ReactElement {
  const t = useT(common).rag;
  const key = (rag ?? '').toLowerCase();
  const spec: Record<string, { glyph: string; label: string }> = {
    green: { glyph: '●', label: t.green },
    amber: { glyph: '▲', label: t.amber },
    red: { glyph: '■', label: t.red },
    // Not a degraded green: nobody collected the data, so no budget judgement exists to make.
    unknown: { glyph: '○', label: t.unknown },
  };
  const chosen = spec[key] ?? { glyph: '○', label: t.fallback };

  return (
    <span className="rag" data-rag={key}>
      <span className="glyph" aria-hidden="true">
        {chosen.glyph}
      </span>
      {chosen.label}
    </span>
  );
}

/**
 * How recently someone used a licence, as a traffic light.
 *
 * Green within 7 days, amber within 28, red beyond. `unknown` is its own state rather than the
 * worst one: a seat the surface has never reported activity for may have been assigned yesterday,
 * and calling that "inactive for 28 days" would put a new joiner on a reclaim list.
 *
 * Colour never carries it alone — the day count is the label, so the band only reinforces
 * something already written. Under deuteranopia the red and green steps measure dE 4.1, which is
 * effectively identical.
 */
export function ActivityBadge({
  band,
  days,
}: {
  band: string | null | undefined;
  days: number | null | undefined;
}): ReactElement {
  const t = useT(common).activity;
  const key = (band ?? 'unknown').toLowerCase();
  const spec: Record<string, { glyph: string; label: string }> = {
    green: { glyph: '●', label: days == null ? t.active : t.daysAgo(days) },
    amber: { glyph: '▲', label: days == null ? t.slowing : t.daysAgo(days) },
    red: { glyph: '■', label: days == null ? t.idle : t.daysAgo(days) },
  };
  const chosen = spec[key] ?? { glyph: '○', label: t.never };

  return (
    <span className="rag" data-rag={key === 'unknown' ? 'unknown' : key}>
      <span className="glyph" aria-hidden="true">
        {chosen.glyph}
      </span>
      {chosen.label}
    </span>
  );
}

/** RAG for runway, where the words differ but the never-colour-alone rule does not. */
export function RunwayBadge({ rag }: { rag: string | null | undefined }): ReactElement {
  const t = useT(common).runway;
  const key = (rag ?? '').toLowerCase();
  const spec: Record<string, { glyph: string; label: string }> = {
    green: { glyph: '●', label: t.green },
    amber: { glyph: '▲', label: t.amber },
    red: { glyph: '■', label: t.red },
  };
  const chosen = spec[key] ?? { glyph: '○', label: t.unknown };
  return (
    <span className="rag" data-rag={key}>
      <span className="glyph" aria-hidden="true">
        {chosen.glyph}
      </span>
      {chosen.label}
    </span>
  );
}

export interface Column<T> {
  readonly key: string;
  readonly label: string;
  readonly numeric?: boolean;
  readonly render?: (row: T) => ReactNode;
  /**
   * Sort key for this column. A column without one stays unsortable rather than sorting wrongly.
   *
   * Separate from `render` for the same reason as in `PivotGrid`: what is rendered is not what
   * should be ordered. "22d ago" is a badge, "Word, Excel, Teams" is a joined list, and sorting
   * either as a string puts 9 after 77.
   *
   * Return `null` for "no value here", which is not the same as zero and must not sort as one. A
   * person absent from a report has not scored nothing; nobody measured them.
   */
  readonly sortValue?: (row: T) => number | string | null;
}

/** Below this many rows a table is read at a glance, and a search box would be clutter. */
export const FILTER_MIN_ROWS = 6;

type SortState = { key: string; desc: boolean } | null;

/** A row's own value for a column, when it has a plain one. */
function rawValue<T>(row: T, key: string, numeric: boolean | undefined): SortKey {
  const v = (row as Record<string, unknown>)[key];
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  // A yes/no column orders as 0/1: no before yes.
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && v !== '') {
    // BIGINT arrives as a string; on a numeric column it must still order as a number.
    if (numeric && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
    return v;
  }
  return null;
}

/**
 * How a column orders: its own `sortValue`, or else the row's value under the column's key.
 *
 * The fallback is what makes every column sortable without each page wiring it. A cell rendered
 * from `row[key]` is ordered by `row[key]`, which keeps the rule in `docs/operations.md`: the sort key
 * is the value the cell shows. A column whose key names no field on the rows, because its cell is
 * built from others, stays unsortable rather than sorting by something unseen.
 */
function sortKeyFor<T>(c: Column<T>, rows: readonly T[]): ((row: T) => SortKey) | undefined {
  if (c.sortValue) return c.sortValue;
  if (!rows.some((r) => rawValue(r, c.key, c.numeric) !== null)) return undefined;
  return (row) => rawValue(row, c.key, c.numeric);
}

/**
 * The next sort state for a header click. Three states: first direction, the other, off.
 *
 * Numbers start high to low, because on a cost or an idle-days column the interesting end is the
 * top. Text starts A to Z, which is where anyone looking for a name expects to begin.
 */
function nextSort(prev: SortState, key: string, numeric: boolean | undefined): SortState {
  const first = Boolean(numeric);
  if (prev?.key !== key) return { key, desc: first };
  return prev.desc === first ? { key, desc: !first } : null;
}

function ariaSort(sort: SortState, key: string): 'ascending' | 'descending' | 'none' {
  return sort?.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none';
}

/** The header button. `aria-sort` goes on the `<th>`, where assistive technology looks for it. */
function SortButton({
  label,
  state,
  onClick,
}: {
  label: ReactNode;
  state: 'ascending' | 'descending' | 'none';
  onClick: () => void;
}): ReactElement {
  return (
    <button type="button" className="sort" data-sorted={state !== 'none'} onClick={onClick}>
      {label}
      <span className="sort-mark" aria-hidden="true">
        {state === 'descending' ? '▾' : state === 'ascending' ? '▴' : '⇅'}
      </span>
    </button>
  );
}

/**
 * Search, column filters and the count of what they leave, above a table.
 *
 * The count is a live region, so a screen reader hears "12 of 40 rows" as the filter narrows the
 * table rather than having to go and look.
 */
function GridTools({
  query,
  onQuery,
  filterRowId,
  showFilters,
  onToggleFilters,
  activeFilters,
  filtering,
  onClear,
  shown,
  total,
}: {
  query: string;
  onQuery: (q: string) => void;
  filterRowId?: string;
  showFilters?: boolean;
  onToggleFilters?: () => void;
  activeFilters?: number;
  filtering: boolean;
  onClear: () => void;
  shown: number;
  total: number;
}): ReactElement {
  const g = useT(common).grid;
  return (
    <div className="grid-tools">
      <input
        type="search"
        className="grid-search"
        aria-label={g.search}
        placeholder={g.searchPlaceholder}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
      />
      {onToggleFilters ? (
        <button
          type="button"
          className="grid-button"
          aria-expanded={showFilters}
          aria-controls={filterRowId}
          onClick={onToggleFilters}
        >
          {g.columnFilters}
          {activeFilters ? <span className="tab-count">{activeFilters}</span> : null}
        </button>
      ) : null}
      {filtering ? (
        <button type="button" className="grid-button" onClick={onClear}>
          {g.clear}
        </button>
      ) : null}
      <span className="grid-count" role="status" aria-live="polite">
        {filtering ? g.matches(shown, total) : ''}
      </span>
    </div>
  );
}

/**
 * The generic is unconstrained on purpose. Requiring `Record<string, unknown>` would force every
 * row type to be declared as an index-signature type rather than an interface, which is a worse
 * trade than one cast in the default cell renderer.
 *
 * Every column with a value behind it sorts (see `sortKeyFor`). A table of `FILTER_MIN_ROWS` rows
 * or more also gets a search box and, on demand, a filter per column in a second header row:
 * text columns match what they contain, number columns also take `>100`, `<=5` or `10-20`.
 *
 * `limit` truncates, and the truncation happens **after** filtering and sorting rather than
 * before. A caller that sliced first and let this sort the remainder would render the top of the
 * wrong population — a list that looks ordered, is ordered, and is drawn from the wrong rows.
 */
export function DataTable<T>({
  rows,
  columns,
  limit,
  empty,
}: {
  rows: readonly T[];
  columns: readonly Column<T>[];
  limit?: number;
  empty?: string;
}): ReactElement {
  const t = useT(common).state;
  const g = useT(common).grid;
  const pending = useFirstLoadPending();
  const filterRowId = useId();
  const [sort, setSort] = useState<SortState>(null);
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Readonly<Record<string, string>>>({});
  const [showFilters, setShowFilters] = useState(false);

  if (rows.length === 0) {
    return pending ? <Loading /> : <div className="state">{empty ?? t.noRows}</div>;
  }

  const sortKeys = new Map(columns.map((c) => [c.key, sortKeyFor(c, rows)]));

  /** What a cell offers to a filter: the text it shows plus its raw value, and its number. */
  const probe = (c: Column<T>, row: T): CellProbe => {
    const raw = rawValue(row, c.key, c.numeric);
    const shown = c.render ? nodeText(c.render(row)) : '';
    const key = sortKeys.get(c.key)?.(row) ?? raw;
    return {
      text: `${shown} ${raw ?? ''}`,
      number: typeof key === 'number' ? key : typeof raw === 'number' ? raw : null,
    };
  };

  const activeFilters = Object.values(filters).filter((v) => v.trim() !== '').length;
  const filtering = query.trim() !== '' || activeFilters > 0;
  const filtered = !filtering
    ? rows
    : rows.filter((row) => {
        for (const c of columns) {
          const f = filters[c.key];
          if (f && !cellMatches(probe(c, row), f, Boolean(c.numeric))) return false;
        }
        return query.trim() === '' || columns.some((c) => cellMatches(probe(c, row), query, false));
      });

  // Unsorted keeps the caller's own ordering, which is a considered default rather than an accident.
  const activeKey = sort ? sortKeys.get(sort.key) : undefined;
  const ordered =
    activeKey === undefined
      ? filtered
      : [...filtered].sort((a, b) => compareSortValues(activeKey(a), activeKey(b), sort!.desc));
  const visible = limit === undefined ? ordered : ordered.slice(0, limit);
  const withTools = rows.length >= FILTER_MIN_ROWS;

  return (
    <div className="datagrid">
      {withTools ? (
        <GridTools
          query={query}
          onQuery={setQuery}
          filterRowId={filterRowId}
          showFilters={showFilters}
          onToggleFilters={() => setShowFilters((v) => !v)}
          activeFilters={activeFilters}
          filtering={filtering}
          onClear={() => {
            setQuery('');
            setFilters({});
          }}
          shown={filtered.length}
          total={rows.length}
        />
      ) : null}
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {columns.map((c) => {
                const sortable = sortKeys.get(c.key) !== undefined;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    className={c.numeric ? 'num' : undefined}
                    aria-sort={sortable ? ariaSort(sort, c.key) : undefined}
                  >
                    {sortable ? (
                      <SortButton
                        label={c.label}
                        state={ariaSort(sort, c.key)}
                        onClick={() => setSort((prev) => nextSort(prev, c.key, c.numeric))}
                      />
                    ) : (
                      c.label
                    )}
                  </th>
                );
              })}
            </tr>
            {withTools && showFilters ? (
              <tr id={filterRowId} className="filter-row">
                {columns.map((c) => (
                  <th key={c.key} className={c.numeric ? 'num' : undefined}>
                    <input
                      type="text"
                      aria-label={g.filterColumn(c.label)}
                      placeholder={c.numeric ? g.numericHint : g.textHint}
                      title={g.filterHelp}
                      value={filters[c.key] ?? ''}
                      onChange={(e) => {
                        const value = e.target.value;
                        setFilters((prev) => ({ ...prev, [c.key]: value }));
                      }}
                    />
                  </th>
                ))}
              </tr>
            ) : null}
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="state">
                  {g.noMatches}
                </td>
              </tr>
            ) : (
              visible.map((row, i) => (
                <tr key={i}>
                  {columns.map((c) => (
                    <td key={c.key} className={c.numeric ? 'num' : undefined}>
                      {c.render
                        ? c.render(row)
                        : String((row as Record<string, unknown>)[c.key] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
        {/* Say so when rows are hidden. A truncated table that looks complete is how "nobody else
            qualifies" gets read off a list that simply stopped at two hundred. */}
        {visible.length < ordered.length && (
          <p className="sub">{t.showing(visible.length, ordered.length)}</p>
        )}
      </div>
    </div>
  );
}

/**
 * A chart card with a table view behind a toggle.
 *
 * The table is not a nicety. Two light-mode series colours sit below 3:1 against the surface, and
 * the palette validator's relief rule requires either visible direct labels or a table view for
 * those. It is also the answer for screen readers, for printing, and for anyone who wants the
 * number rather than the shape.
 */
export function ChartCard({
  title,
  subtitle,
  wide,
  chart,
  table,
}: {
  title: string;
  subtitle?: string;
  wide?: boolean;
  chart: ReactNode;
  table?: ReactNode;
}): ReactElement {
  const [showTable, setShowTable] = useState(false);
  const t = useT(common).state;

  return (
    <section className={wide ? 'card wide' : 'card'}>
      <div className="card-head">
        <div>
          <h3>{title}</h3>
          {subtitle ? <p className="sub">{subtitle}</p> : null}
        </div>
        {table ? (
          <button
            type="button"
            className="table-toggle"
            aria-pressed={showTable}
            onClick={() => setShowTable((v) => !v)}
          >
            {showTable ? t.chart : t.table}
          </button>
        ) : null}
      </div>
      {showTable && table ? table : chart}
    </section>
  );
}

export function Loading(): ReactElement {
  const label = useT(common).state.loading;
  return (
    <div className="state loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      {label}
    </div>
  );
}

export function ErrorState({ error }: { error: unknown }): ReactElement {
  const fallback = useT(common).state.error;
  const message = error instanceof Error ? error.message : fallback;
  return (
    <div className="state error" role="alert">
      {message}
    </div>
  );
}

export function Empty({ children }: { children?: ReactNode }): ReactElement {
  const t = useT(common).state;
  // "No data yet" is a claim about the data, so it waits until the data has answered.
  if (useFirstLoadPending()) return <Loading />;
  return <div className="state">{children ?? t.empty}</div>;
}

export function PageHead({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}): ReactElement {
  return (
    <header className="page-head">
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
    </header>
  );
}

/**
 * A two-level grid that pivots between two dimensions of the same dataset.
 *
 * The rows are whichever dimension is selected; expanding one shows the other beneath it. Both
 * directions read from a single KPI, because the underlying view is a single grain and every
 * measure on it is additive — so a rollup is a presentation of a defined measure rather than a
 * new one invented in the browser.
 *
 * Ratios are the exception and are never averaged across rows. `derive` receives the summed
 * components for a group and computes the ratio once, which is the only correct way: averaging
 * per-row acceptance rates weights a developer who wrote three lines the same as one who wrote
 * three thousand.
 */
export function PivotGrid<T>({
  rows,
  primary,
  secondary,
  measures,
  label,
  primaryLabel,
  searchable = true,
  empty,
}: {
  rows: readonly T[];
  primary: (row: T) => string;
  secondary: (row: T) => string;
  measures: readonly {
    key: string;
    label: string;
    /** Summed over the group. Ratios must be derived from these, not summed themselves. */
    derive: (group: readonly T[]) => ReactNode;
    /**
     * Sort key for this column, as a number.
     *
     * Separate from `derive` because what is rendered is not what should be ordered: "22d ago" is
     * a badge, "EUR 46" is formatted text, and sorting either as a string puts 9 after 77. A
     * column without this stays unsortable rather than sorting wrongly.
     */
    sortValue?: (group: readonly T[]) => number;
  }[];
  label?: (key: string, group: readonly T[]) => ReactNode;
  /** Heading for the first column, the rows' dimension. A blank header leaves it unnamed. */
  primaryLabel?: string;
  /** False where the page already has its own search over the same rows. */
  searchable?: boolean;
  empty?: string;
}): ReactElement {
  const pending = useFirstLoadPending();
  const noRows = useT(common).state.noRows;
  const g = useT(common).grid;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [sort, setSort] = useState<SortState>(null);
  const [query, setQuery] = useState('');

  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = primary(row);
    const bucket = groups.get(key);
    if (bucket) bucket.push(row);
    else groups.set(key, [row]);
  }
  if (groups.size === 0)
    return pending ? <Loading /> : <div className="state">{empty ?? noRows}</div>;

  /** The name a group shows, which is what a reader searches for and sorts by. */
  const nameOf = (key: string, group: readonly T[]): string =>
    (label ? nodeText(label(key, group)) : '') || key;

  // A group stays when its own name matches, with all its children. When only some children
  // match, it stays with just those, opened, so the match is on screen rather than folded away.
  const wanted = normalize(query);
  const matchedChildren = new Map<string, ReadonlySet<string>>();
  const kept = [...groups].filter(([key, group]) => {
    if (wanted === '') return true;
    if (normalize(`${nameOf(key, group)} ${key}`).includes(wanted)) return true;
    const hits = new Set(group.map(secondary).filter((k) => normalize(k).includes(wanted)));
    if (hits.size === 0) return false;
    matchedChildren.set(key, hits);
    return true;
  });

  // Unsorted keeps the view's own ORDER BY, which is a considered default rather than an accident.
  const NAME = '\u0000name';
  const active = sort ? measures.find((m) => m.key === sort.key) : undefined;
  const ordered =
    sort?.key === NAME
      ? [...kept].sort((a, b) =>
          compareSortValues(nameOf(a[0], a[1]), nameOf(b[0], b[1]), sort.desc),
        )
      : active?.sortValue === undefined
        ? kept
        : [...kept].sort((a, b) =>
            compareSortValues(active.sortValue!(a[1]), active.sortValue!(b[1]), sort!.desc),
          );

  const toggle = (key: string): void =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="datagrid">
      {searchable && groups.size >= FILTER_MIN_ROWS ? (
        <GridTools
          query={query}
          onQuery={setQuery}
          filtering={wanted !== ''}
          onClear={() => setQuery('')}
          shown={kept.length}
          total={groups.size}
        />
      ) : null}
      <div className="scroll">
        <table className="pivot">
          <thead>
            <tr>
              <th scope="col" aria-sort={ariaSort(sort, NAME)}>
                <SortButton
                  label={primaryLabel ?? g.name}
                  state={ariaSort(sort, NAME)}
                  onClick={() => setSort((prev) => nextSort(prev, NAME, false))}
                />
              </th>
              {measures.map((m) =>
                m.sortValue ? (
                  <th key={m.key} scope="col" className="num" aria-sort={ariaSort(sort, m.key)}>
                    <SortButton
                      label={m.label}
                      state={ariaSort(sort, m.key)}
                      // Descending first, then ascending, then off: on a cost or an idle-days
                      // column the interesting end is the top one.
                      onClick={() => setSort((prev) => nextSort(prev, m.key, true))}
                    />
                  </th>
                ) : (
                  <th key={m.key} scope="col" className="num">
                    {m.label}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {ordered.length === 0 ? (
              <tr>
                <td colSpan={measures.length + 1} className="state">
                  {g.noMatches}
                </td>
              </tr>
            ) : null}
            {ordered.map(([key, group]) => {
              const only = matchedChildren.get(key);
              const isOpen = open.has(key) || only !== undefined;
              const children = new Map<string, T[]>();
              for (const row of group) {
                const k = secondary(row);
                if (only && !only.has(k)) continue;
                const bucket = children.get(k);
                if (bucket) bucket.push(row);
                else children.set(k, [row]);
              }

              return (
                <Fragment key={key}>
                  <tr>
                    <td>
                      <button
                        type="button"
                        className="pivot-toggle"
                        onClick={() => toggle(key)}
                        aria-expanded={isOpen}
                      >
                        <span aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                        {label ? label(key, group) : key}
                      </button>
                    </td>
                    {measures.map((m) => (
                      <td key={m.key} className="num">
                        {m.derive(group)}
                      </td>
                    ))}
                  </tr>
                  {isOpen &&
                    [...children].map(([childKey, childGroup]) => (
                      <tr key={`${key}/${childKey}`} className="pivot-child">
                        <td>{childKey}</td>
                        {measures.map((m) => (
                          <td key={m.key} className="num">
                            {m.derive(childGroup)}
                          </td>
                        ))}
                      </tr>
                    ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export interface DateRange {
  readonly from: string;
  readonly to: string;
}

/**
 * Named windows, in the order people reach for them.
 *
 * Computed as functions rather than day-counts because "this month" and "last month" are calendar
 * boundaries, not offsets — and a CFO asking for last month means the month, not the last 30 days.
 * All arithmetic is UTC, matching the report dates, so the answer does not change with the
 * viewer's timezone.
 */
const iso = (d: Date): string => d.toISOString().slice(0, 10);
const shiftDays = (days: number): Date => new Date(Date.now() - days * 86_400_000);

type PresetId = 'today' | 'yesterday' | '7d' | '28d' | 'thisMonth' | 'lastMonth' | '90d' | '12m';

const RANGE_PRESETS: readonly { id: PresetId; range: () => DateRange }[] = [
  {
    id: 'today',
    range: () => ({ from: iso(shiftDays(0)), to: iso(shiftDays(0)) }),
  },
  {
    id: 'yesterday',
    range: () => ({ from: iso(shiftDays(1)), to: iso(shiftDays(1)) }),
  },
  {
    id: '7d',
    range: () => ({ from: iso(shiftDays(7)), to: iso(shiftDays(0)) }),
  },
  {
    id: '28d',
    range: () => ({ from: iso(shiftDays(28)), to: iso(shiftDays(0)) }),
  },
  {
    id: 'thisMonth',
    range: () => {
      const now = new Date();
      return {
        from: iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))),
        to: iso(shiftDays(0)),
      };
    },
  },
  {
    id: 'lastMonth',
    range: () => {
      const now = new Date();
      return {
        from: iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))),
        // Day zero of this month is the last day of the previous one, which avoids having to know
        // month lengths or leap years.
        to: iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0))),
      };
    },
  },
  {
    id: '90d',
    range: () => ({ from: iso(shiftDays(90)), to: iso(shiftDays(0)) }),
  },
  {
    id: '12m',
    range: () => ({ from: iso(shiftDays(365)), to: iso(shiftDays(0)) }),
  },
];

/**
 * The range a named preset resolves to.
 *
 * Exported so a caller's initial state can be the preset itself rather than a re-derivation of
 * it. Two copies of "first of this month" would drift, and the visible symptom is subtle: the
 * picker would open showing "Custom" for a window that is exactly a preset.
 */
export function rangePreset(id: string): DateRange {
  const preset = RANGE_PRESETS.find((p) => p.id === id);
  if (!preset) throw new Error(`Unknown range preset: ${id}`);
  return preset.range();
}

/**
 * A date-range control scoped to whatever it sits inside.
 *
 * Placed within the card it filters rather than at the top of the page, and deliberately so: the
 * page also carries fixed-window measures whose windows are part of the SQL definition, and a
 * page-level control would silently claim to change them.
 *
 * `from` may not exceed `to`. Rather than rejecting the input, the control carries the other end
 * with it, which is what someone dragging a window backwards means.
 */
export function RangePicker({
  value,
  onChange,
  id = 'range',
}: {
  value: DateRange;
  onChange: (next: DateRange) => void;
  id?: string;
}): ReactElement {
  const t = useT(common).range;
  const today = iso(shiftDays(0));
  // Both ends must match: a preset that only checked the start would light up "Last month" for a
  // window that begins there and runs to today, which is a different question.
  const matched = RANGE_PRESETS.find((p) => {
    const r = p.range();
    return r.from === value.from && r.to === value.to;
  });

  return (
    <>
      <span className="control">
        <label htmlFor={`${id}-preset`}>{t.label}</label>
        <select
          id={`${id}-preset`}
          value={matched?.id ?? 'custom'}
          onChange={(e) => {
            const preset = RANGE_PRESETS.find((p) => p.id === e.target.value);
            if (preset) onChange(preset.range());
          }}
        >
          {RANGE_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {t[p.id]}
            </option>
          ))}
          {/* Present so a hand-edited window has something truthful to display, and inert on
            selection — there is no custom range to apply until the dates themselves change. */}
          <option value="custom">{t.custom}</option>
        </select>
      </span>

      <span className="control">
        <label htmlFor={`${id}-from`}>{t.from}</label>
        <input
          id={`${id}-from`}
          type="date"
          value={value.from}
          max={today}
          onChange={(e) => {
            const from = e.target.value;
            if (from) onChange({ from, to: from > value.to ? from : value.to });
          }}
        />
      </span>

      <span className="control">
        <label htmlFor={`${id}-to`}>{t.to}</label>
        <input
          id={`${id}-to`}
          type="date"
          value={value.to}
          max={today}
          onChange={(e) => {
            const to = e.target.value;
            if (to) onChange({ from: to < value.from ? to : value.from, to });
          }}
        />
      </span>
    </>
  );
}

/**
 * Tabs that filter a list in place.
 *
 * Each carries its own count, because the useful question on arriving is usually "how many" and a
 * tab that turns out to be empty after clicking wastes the click. A zero count is shown rather
 * than hidden — "no idle M365 seats" is a result, and removing the tab would make it look like
 * M365 was never examined.
 *
 * Keyboard as a tab list is expected to work: Tab reaches the selected tab only, the arrow keys,
 * Home and End move between tabs and select as they go.
 */
export function Tabs({
  tabs,
  active,
  onChange,
  label,
}: {
  tabs: readonly { id: string; label: string; count?: number }[];
  active: string;
  onChange: (id: string) => void;
  label: string;
}): ReactElement {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const i = tabs.findIndex((t) => t.id === active);
    const last = tabs.length - 1;
    const next =
      e.key === 'ArrowRight'
        ? i >= last
          ? 0
          : i + 1
        : e.key === 'ArrowLeft'
          ? i <= 0
            ? last
            : i - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : null;
    if (next === null || !tabs[next]) return;
    e.preventDefault();
    onChange(tabs[next].id);
    const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons[next]?.focus();
  };

  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === active}
          tabIndex={t.id === active ? 0 : -1}
          className="tab"
          onClick={() => onChange(t.id)}
        >
          {t.label}
          {t.count !== undefined && <span className="tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
