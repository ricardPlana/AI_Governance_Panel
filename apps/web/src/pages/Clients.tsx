import { useState } from 'react';
import { Link, NavLink, Route, Routes, useParams, useSearchParams } from 'react-router-dom';

import { Chart, useOption, useTokens } from '../components/Chart';
import { categoryBars } from '../components/charts';
import {
  ChartCard,
  DataTable,
  Empty,
  ErrorState,
  Loading,
  PageHead,
  StatTile,
} from '../components/ui';
import { count, dayShort, eur, monthLong, pct } from '../format';
import { useT } from '../i18n';
import { clientsT } from '../i18n/pages/clients';
import { useKpi } from '../useKpi';

/**
 * Cowork credits by client and GAP.
 *
 * A client is a Cowork project named for it, and a GAP is a conversation inside it whose title
 * names `GAP<n>`. Which conversation belongs where is decided once, in SQL
 * (db/views/087_cowork_clients.sql); every figure here is a `vw_Kpi_Cowork*` row for the chosen
 * period, laid out and never recomputed. The page picks rows and scales bars, nothing more.
 *
 * Three screens share the period in the URL (`?period=month&start=2026-11-01`), so a link from the
 * list to a client or to the quality page keeps the period the reader chose.
 */

type PeriodKind = 'month' | 'quarter' | 'year';
const KINDS: readonly PeriodKind[] = ['month', 'quarter', 'year'];

interface AttributionRow {
  PeriodKind: PeriodKind;
  PeriodStart: string;
  PeriodEnd: string;
  IsPartial: boolean;
  FoldersFrom: string | null;
  TotalCredits: number;
  NoSessionCredits: number;
  SessionCredits: number;
  BeforeFoldersCredits: number;
  NotYetReadCredits: number;
  OutsideProjectCredits: number;
  InProjectCredits: number;
  SeveralClientsCredits: number;
  ClientCredits: number;
  NoFileCredits: number;
  NoGapInTitleCredits: number;
  SeveralGapsCredits: number;
  GapCredits: number;
  UnassignedCredits: number;
  PctInSession: number | null;
  PctInProject: number | null;
  PctClient: number | null;
  PctGap: number | null;
  PeopleReadable: number;
  PeopleInProjects: number;
  PeopleOutsideProjects: number;
  PctPeopleInProjects: number | null;
  Clients: number;
  ClientGaps: number;
  TotalCostEur: number | null;
  AmountSource: 'computed' | 'unpriced';
}
interface ClientRow {
  PeriodKind: PeriodKind;
  PeriodStart: string;
  ClientKey: string;
  Client: string;
  Credits: number;
  PctOfSessionCredits: number | null;
  NoGapCredits: number;
  People: number;
  PeopleInSeveralGaps: number;
  Conversations: number;
  CreditsPerConversation: number | null;
  Gaps: number;
  TopGap: string | null;
  TopGapPct: number | null;
  CostEur: number | null;
  AmountSource: 'computed' | 'unpriced';
}
interface ClientGapRow {
  PeriodKind: PeriodKind;
  PeriodStart: string;
  ClientKey: string;
  Client: string;
  GapNumber: number | null;
  Gap: string | null;
  Credits: number;
  PctOfClient: number | null;
  People: number;
  Conversations: number;
  CreditsPerConversation: number | null;
  LastActivityUtc: string | null;
}
interface ProjectWeekRow {
  WeekStart: string;
  IsPartial: boolean;
  Conversations: number;
  ConversationsInProject: number;
  PctConversationsInProject: number | null;
  Credits: number;
  PctCreditsInProject: number | null;
}
interface GapWeekRow {
  WeekStart: string;
  ClientKey: string;
  GapNumber: number | null;
  Gap: string | null;
  Credits: number;
}
interface ClientPersonRow {
  PeriodKind: PeriodKind;
  PeriodStart: string;
  ClientKey: string;
  PrincipalId: string;
  PersonName: string;
  Gaps: string | null;
  Credits: number;
  NoGapCredits: number;
  Conversations: number;
}
interface ConversationRow {
  PeriodKind: PeriodKind;
  PeriodStart: string;
  SessionHash: string;
  PrincipalId: string;
  ClientKey: string | null;
  GapStatus: string | null;
  Gap: string | null;
  FirstActivityUtc: string | null;
  LastActivityUtc: string | null;
  Credits: number;
  CreditsAllTime: number;
}
interface AttributionPersonRow {
  PeriodKind: PeriodKind;
  PeriodStart: string;
  PrincipalId: string;
  PersonName: string;
  Credits: number;
  UnassignedCredits: number;
  NoGapCredits: number;
  ToImproveCredits: number;
  PctToImprove: number | null;
  MainReason: string | null;
}

/** The period the reader is looking at, as the URL carries it. */
interface Period {
  readonly kind: PeriodKind;
  readonly start: string;
  readonly row: AttributionRow;
  readonly label: string;
  /** `?period=…&start=…`, for links that keep it. */
  readonly search: string;
}

const iso = (v: string | null | undefined): string => (v ? v.slice(0, 10) : '');
const num = (v: number | string | null | undefined): number => (v == null ? 0 : Number(v));
const inPeriod = (row: { PeriodKind: string; PeriodStart: string }, p: Period): boolean =>
  row.PeriodKind === p.kind && iso(row.PeriodStart) === p.start;
const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const addDays = (isoDate: string, days: number): string =>
  new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** "3 nov, 09:12" in UTC, the zone the sessions are reported in. */
const dayTime = (v: string | null | undefined): string =>
  v ? `${dayShort(v)}, ${v.slice(11, 16)}` : '—';

function usePeriodLabel(): (row: AttributionRow) => string {
  const t = useT(clientsT).period;
  return (row) => {
    const start = iso(row.PeriodStart);
    const year = Number(start.slice(0, 4));
    const label =
      row.PeriodKind === 'month'
        ? capitalise(monthLong(start))
        : row.PeriodKind === 'quarter'
          ? t.quarter(Math.floor((Number(start.slice(5, 7)) - 1) / 3) + 1, year)
          : String(year);
    return row.IsPartial ? `${label} (${t.partial})` : label;
  };
}

export function Clients({ isAdmin }: { isAdmin: boolean }): React.ReactElement {
  const t = useT(clientsT);
  const label = usePeriodLabel();
  const [params, setParams] = useSearchParams();
  const attribution = useKpi<AttributionRow>('coworkAttribution', { limit: 500 });

  if (attribution.isLoading) return <Loading />;
  if (attribution.isError) return <ErrorState error={attribution.error} />;

  const rows = attribution.data?.rows ?? [];
  if (rows.length === 0) {
    return (
      <>
        <PageHead title={t.head.title} />
        <Empty>{t.none}</Empty>
      </>
    );
  }

  const asked = params.get('period');
  const kind: PeriodKind = KINDS.includes(asked as PeriodKind) ? (asked as PeriodKind) : 'month';
  // Newest first. The view orders oldest first; the reader starts from now.
  const options = rows.filter((r) => r.PeriodKind === kind).reverse();
  const row = options.find((r) => iso(r.PeriodStart) === params.get('start')) ?? options[0];
  if (!row) return <Empty>{t.none}</Empty>;

  const period: Period = {
    kind,
    start: iso(row.PeriodStart),
    row,
    label: label(row),
    search: `?${new URLSearchParams({ period: kind, start: iso(row.PeriodStart) }).toString()}`,
  };

  const choose = (nextKind: PeriodKind, start?: string): void => {
    const next = new URLSearchParams(params);
    next.set('period', nextKind);
    if (start) next.set('start', start);
    else next.delete('start');
    setParams(next, { replace: true });
  };

  const controls = (
    <div className="toolbar clients-period">
      <div className="segmented" role="group" aria-label={t.period.kind}>
        {KINDS.map((k) => (
          <button key={k} type="button" aria-pressed={k === kind} onClick={() => choose(k)}>
            {t.period.kinds[k]}
          </button>
        ))}
      </div>
      <span className="control">
        <label htmlFor="clients-period">{t.period.which}</label>
        <select
          id="clients-period"
          value={period.start}
          onChange={(e) => choose(kind, e.target.value)}
        >
          {options.map((o) => (
            <option key={iso(o.PeriodStart)} value={iso(o.PeriodStart)}>
              {label(o)}
            </option>
          ))}
        </select>
      </span>
    </div>
  );

  const subnav = (
    <nav className="subnav" aria-label={t.subnav.label}>
      <NavLink end to={{ pathname: '/clients', search: period.search }}>
        {t.subnav.clients}
      </NavLink>
      <NavLink to={{ pathname: '/clients/quality', search: period.search }}>
        {t.subnav.quality}
      </NavLink>
    </nav>
  );

  return (
    <Routes>
      <Route
        index
        element={
          <>
            <PageHead title={t.head.title}>{t.head.body(period.label)}</PageHead>
            {controls}
            {subnav}
            <ClientList period={period} />
          </>
        }
      />
      <Route
        path="quality"
        element={
          <>
            <PageHead title={t.quality.title}>{t.quality.body(period.label)}</PageHead>
            {controls}
            {subnav}
            <Quality period={period} isAdmin={isAdmin} />
          </>
        }
      />
      <Route
        path="c/:clientKey"
        element={<ClientDetail period={period} isAdmin={isAdmin} controls={controls} />}
      />
    </Routes>
  );
}

// ---------------------------------------------------------------------------------------------
// The list: every client of the period, its GAPs, and what stayed unassigned.
// ---------------------------------------------------------------------------------------------

const TOP_CLIENTS = 10;

function ClientList({ period }: { period: Period }): React.ReactElement {
  const t = useT(clientsT);
  const tokens = useTokens();
  const [showAll, setShowAll] = useState(false);
  const clients = useKpi<ClientRow>('coworkClients', { limit: 20_000 });
  const gaps = useKpi<ClientGapRow>('coworkClientGaps', { limit: 20_000 });
  const weekly = useKpi<ProjectWeekRow>('coworkProjectWeekly', { limit: 1000 });

  const a = period.row;
  const clientRows = (clients.data?.rows ?? []).filter((r) => inPeriod(r, period));
  const gapRows = (gaps.data?.rows ?? []).filter((r) => inPeriod(r, period));
  // A week belongs to the period when any of its days does.
  const firstWeek = addDays(period.start, -6);
  const weekRows = (weekly.data?.rows ?? []).filter(
    (w) => iso(w.WeekStart) >= firstWeek && iso(w.WeekStart) <= iso(a.PeriodEnd),
  );

  const weekOption = useOption(
    () =>
      categoryBars(
        tokens,
        weekRows.map((w) => `${dayShort(w.WeekStart)}${w.IsPartial ? '*' : ''}`),
        weekRows.map((w) => num(w.PctConversationsInProject)),
        tokens.series['Cowork'] ?? tokens.categorical[4] ?? '',
        (n) => pct(n, 0),
      ),
    [tokens, JSON.stringify(weekRows)],
  );

  const named = gapRows
    .filter((g) => g.GapNumber != null)
    .sort((x, y) => num(y.Credits) - num(x.Credits));
  const shown = showAll ? clientRows : clientRows.slice(0, TOP_CLIENTS);
  // One scale for every bar, unassigned included, so lengths compare across rows.
  const scale = Math.max(num(a.UnassignedCredits), ...clientRows.map((c) => num(c.Credits)), 1);

  return (
    <>
      <div className="tiles">
        <StatTile
          label={t.tiles.credits}
          value={count(a.TotalCredits)}
          foot={
            a.AmountSource === 'unpriced' ? t.unpriced : t.tiles.creditsFoot(eur(a.TotalCostEur))
          }
        />
        <StatTile
          label={t.tiles.assigned}
          value={pct(a.PctClient, 0)}
          foot={t.tiles.assignedFoot(count(a.ClientCredits), count(a.UnassignedCredits))}
        />
        <StatTile
          label={t.tiles.clients}
          value={count(a.Clients)}
          foot={t.tiles.clientsFoot(count(a.ClientGaps))}
        />
        <StatTile
          label={t.tiles.people}
          value={t.tiles.peopleValue(count(a.PeopleInProjects), count(a.PeopleReadable))}
          foot={t.tiles.peopleFoot(pct(a.PctPeopleInProjects, 0))}
        />
      </div>

      <ChartCard
        wide
        title={t.bars.title}
        subtitle={t.bars.sub}
        chart={
          clients.isLoading || gaps.isLoading ? (
            <Loading />
          ) : (
            <div className="client-bars">
              {clientRows.length === 0 ? <p className="note">{t.bars.none}</p> : null}
              {shown.map((c) => (
                <ClientBar
                  key={c.ClientKey}
                  client={c}
                  gaps={gapRows.filter((g) => g.ClientKey === c.ClientKey)}
                  widthPct={(num(c.Credits) / scale) * 100}
                  href={{
                    pathname: `/clients/c/${encodeURIComponent(c.ClientKey)}`,
                    search: period.search,
                  }}
                />
              ))}
              {clientRows.length > TOP_CLIENTS ? (
                <button
                  type="button"
                  className="link-button"
                  aria-expanded={showAll}
                  onClick={() => setShowAll((v) => !v)}
                >
                  {showAll ? t.bars.fewer : t.bars.more(clientRows.length - TOP_CLIENTS)}
                </button>
              ) : null}
              <div className="client-bar unassigned">
                <Link
                  className="client-name"
                  to={{ pathname: '/clients/quality', search: period.search }}
                >
                  {t.bars.unassigned}
                </Link>
                <div className="client-track">
                  <div
                    className="client-stack"
                    style={{ width: `${(num(a.UnassignedCredits) / scale) * 100}%` }}
                    role="img"
                    aria-label={t.bars.aria(
                      t.bars.unassigned,
                      t.bars.part('', count(a.UnassignedCredits)),
                    )}
                  >
                    <span className="seg" data-kind="unassigned" style={{ flexGrow: 1 }} />
                  </div>
                  <p className="client-legend">{t.bars.unassignedNote}</p>
                </div>
                <div className="client-total">{count(a.UnassignedCredits)}</div>
              </div>
            </div>
          )
        }
        table={
          <DataTable
            rows={clientRows}
            columns={[
              {
                key: 'Client',
                label: t.bars.cols.client,
                render: (r) => (
                  <Link
                    to={{
                      pathname: `/clients/c/${encodeURIComponent(r.ClientKey)}`,
                      search: period.search,
                    }}
                  >
                    {r.Client}
                  </Link>
                ),
                sortValue: (r) => r.Client,
              },
              {
                key: 'Credits',
                label: t.bars.cols.credits,
                numeric: true,
                render: (r) => count(r.Credits),
              },
              {
                key: 'PctOfSessionCredits',
                label: t.bars.cols.share,
                numeric: true,
                render: (r) => pct(r.PctOfSessionCredits),
              },
              { key: 'Gaps', label: t.bars.cols.gaps, numeric: true },
              {
                key: 'NoGapCredits',
                label: t.bars.cols.noGap,
                numeric: true,
                render: (r) => count(r.NoGapCredits),
              },
              { key: 'People', label: t.bars.cols.people, numeric: true },
              { key: 'Conversations', label: t.bars.cols.conversations, numeric: true },
              {
                key: 'CreditsPerConversation',
                label: t.bars.cols.perConversation,
                numeric: true,
                render: (r) => count(r.CreditsPerConversation),
              },
            ]}
          />
        }
      />

      <div className="grid">
        <section className="card">
          <h3>{t.topGaps.title}</h3>
          <p className="sub">{t.topGaps.sub}</p>
          {gaps.isLoading ? (
            <Loading />
          ) : named.length === 0 ? (
            <p className="note">{t.topGaps.none}</p>
          ) : (
            <DataTable
              rows={named}
              limit={5}
              columns={[
                { key: 'Client', label: t.topGaps.cols.client },
                { key: 'Gap', label: t.topGaps.cols.gap },
                {
                  key: 'Credits',
                  label: t.topGaps.cols.credits,
                  numeric: true,
                  render: (r) => count(r.Credits),
                },
                { key: 'People', label: t.topGaps.cols.people, numeric: true },
                { key: 'Conversations', label: t.topGaps.cols.conversations, numeric: true },
              ]}
            />
          )}
        </section>

        <ChartCard
          title={t.adoption.title}
          subtitle={t.adoption.sub}
          chart={
            <>
              {weekly.isLoading ? (
                <Loading />
              ) : weekRows.length === 0 ? (
                <Empty />
              ) : (
                <Chart option={weekOption} height={200} ariaLabel={t.adoption.aria} />
              )}
              {weekRows.some((w) => w.IsPartial) ? (
                <p className="sub">* {t.adoption.partial}</p>
              ) : null}
              {num(a.PeopleOutsideProjects) > 0 ? (
                <p className="note">
                  {t.adoption.outside(num(a.PeopleOutsideProjects))}{' '}
                  <Link to={{ pathname: '/clients/quality', search: period.search }}>
                    {t.adoption.outsideLink}
                  </Link>
                </p>
              ) : null}
            </>
          }
          table={
            <DataTable
              rows={weekRows}
              columns={[
                {
                  key: 'WeekStart',
                  label: t.adoption.cols.week,
                  render: (r) =>
                    `${dayShort(r.WeekStart)}${r.IsPartial ? ` ${t.adoption.partial}` : ''}`,
                },
                { key: 'Conversations', label: t.adoption.cols.conversations, numeric: true },
                {
                  key: 'ConversationsInProject',
                  label: t.adoption.cols.inProject,
                  numeric: true,
                },
                {
                  key: 'PctConversationsInProject',
                  label: t.adoption.cols.pct,
                  numeric: true,
                  render: (r) => pct(r.PctConversationsInProject),
                },
                {
                  key: 'Credits',
                  label: t.adoption.cols.credits,
                  numeric: true,
                  render: (r) => count(r.Credits),
                },
                {
                  key: 'PctCreditsInProject',
                  label: t.adoption.cols.creditsPct,
                  numeric: true,
                  render: (r) => pct(r.PctCreditsInProject),
                },
              ]}
            />
          }
        />
      </div>
    </>
  );
}

/** How many GAP segments get their own shade; the rest share the last. */
const SHADES = 4;

/**
 * One client as a stacked bar: its named GAPs largest first, then what it spent with no GAP.
 *
 * Plain markup rather than a chart: every segment is named with its value in the legend under
 * it, so the colour only groups what the words already say, and the whole bar reads as one
 * sentence to a screen reader.
 */
function ClientBar({
  client,
  gaps,
  widthPct,
  href,
}: {
  client: ClientRow;
  gaps: readonly ClientGapRow[];
  widthPct: number;
  href: { pathname: string; search: string };
}): React.ReactElement {
  const t = useT(clientsT);
  const ordered = [
    ...gaps.filter((g) => g.GapNumber != null).sort((x, y) => num(y.Credits) - num(x.Credits)),
    ...gaps.filter((g) => g.GapNumber == null),
  ];
  const name = (g: ClientGapRow): string => g.Gap ?? t.noGap;
  const shade = (g: ClientGapRow, i: number): string =>
    g.GapNumber == null ? 'none' : String(Math.min(i, SHADES - 1));

  return (
    <div className="client-bar">
      <Link className="client-name" to={href}>
        {client.Client}
      </Link>
      <div className="client-track">
        <div
          className="client-stack"
          style={{ width: `${widthPct}%` }}
          role="img"
          aria-label={t.bars.aria(
            client.Client,
            ordered.map((g) => t.bars.part(name(g), count(g.Credits))).join(', '),
          )}
        >
          {ordered.map((g, i) => (
            <span
              key={g.GapNumber ?? 'none'}
              className="seg"
              data-shade={shade(g, i)}
              style={{ flexGrow: Math.max(num(g.Credits), 1) }}
            />
          ))}
        </div>
        <div className="client-legend" aria-hidden="true">
          {ordered.map((g, i) => (
            <span key={g.GapNumber ?? 'none'}>
              <span className="swatch seg" data-shade={shade(g, i)} />
              {name(g)} · {count(g.Credits)}
            </span>
          ))}
        </div>
      </div>
      <div className="client-total">{count(client.Credits)}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// One client: its GAPs, their weeks, and — for Panel.Admin — who worked on it.
// ---------------------------------------------------------------------------------------------

/** Small multiples past this many GAPs stop being comparable at a glance. */
const MAX_GAP_CHARTS = 6;

function ClientDetail({
  period,
  isAdmin,
  controls,
}: {
  period: Period;
  isAdmin: boolean;
  controls: React.ReactNode;
}): React.ReactElement {
  const t = useT(clientsT);
  const key = useParams()['clientKey'] ?? '';
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);

  const clients = useKpi<ClientRow>('coworkClients', { limit: 20_000 });
  const gaps = useKpi<ClientGapRow>('coworkClientGaps', { limit: 20_000 });
  const weekly = useKpi<GapWeekRow>('coworkClientGapWeekly', { limit: 20_000 });
  const people = useKpi<ClientPersonRow>(
    'coworkClientPeople',
    { limit: 20_000 },
    { enabled: isAdmin },
  );
  const conversations = useKpi<ConversationRow>(
    'coworkConversations',
    { limit: 50_000 },
    { enabled: isAdmin && person !== null },
  );

  const client = (clients.data?.rows ?? []).find((r) => inPeriod(r, period) && r.ClientKey === key);
  const gapRows = (gaps.data?.rows ?? []).filter((r) => inPeriod(r, period) && r.ClientKey === key);
  const back = (
    <p className="crumb">
      <Link to={{ pathname: '/clients', search: period.search }}>{t.head.title}</Link> ›{' '}
      {client?.Client ?? key}
    </p>
  );

  if (clients.isLoading) return <Loading />;
  if (clients.isError) return <ErrorState error={clients.error} />;
  if (!client) {
    return (
      <>
        {back}
        <PageHead title={key} />
        {controls}
        <p className="note">{t.detail.notFound}</p>
      </>
    );
  }

  const firstWeek = addDays(period.start, -6);
  const weekRows = (weekly.data?.rows ?? []).filter(
    (w) =>
      w.ClientKey === key &&
      iso(w.WeekStart) >= firstWeek &&
      iso(w.WeekStart) <= iso(period.row.PeriodEnd),
  );
  const weeks = [...new Set(weekRows.map((w) => iso(w.WeekStart)))].sort();
  const charted = gapRows.slice(0, MAX_GAP_CHARTS);
  const series = charted.map((g) => ({
    name: g.Gap ?? t.noGap,
    values: weeks.map((wk) =>
      num(
        weekRows.find((w) => iso(w.WeekStart) === wk && w.GapNumber === g.GapNumber)?.Credits ?? 0,
      ),
    ),
  }));
  const yMax = Math.max(1, ...series.flatMap((s) => s.values));

  const personRows = (people.data?.rows ?? []).filter(
    (r) => inPeriod(r, period) && r.ClientKey === key,
  );
  const conversationRows = person
    ? (conversations.data?.rows ?? []).filter(
        (r) => inPeriod(r, period) && r.ClientKey === key && r.PrincipalId === person.id,
      )
    : [];

  return (
    <>
      {back}
      <PageHead title={client.Client}>{t.detail.body(period.label)}</PageHead>
      {controls}

      <div className="tiles">
        <StatTile
          label={t.detail.tiles.credits}
          value={count(client.Credits)}
          foot={t.detail.tiles.creditsFoot(
            pct(client.PctOfSessionCredits, 0),
            client.AmountSource === 'unpriced' ? null : eur(client.CostEur),
          )}
        />
        <StatTile
          label={t.detail.tiles.gaps}
          value={count(client.Gaps)}
          foot={
            client.TopGap
              ? t.detail.tiles.gapsFoot(client.TopGap, pct(client.TopGapPct, 0))
              : t.detail.tiles.gapsNone
          }
        />
        <StatTile
          label={t.detail.tiles.people}
          value={count(client.People)}
          foot={t.detail.tiles.peopleFoot(num(client.PeopleInSeveralGaps))}
        />
        <StatTile
          label={t.detail.tiles.conversations}
          value={count(client.Conversations)}
          foot={t.detail.tiles.conversationsFoot(count(client.CreditsPerConversation))}
        />
      </div>

      <section className="card wide">
        <h3>{t.detail.gaps.title(client.Client)}</h3>
        <p className="sub">{t.detail.gaps.sub}</p>
        <DataTable
          rows={gapRows}
          columns={[
            {
              key: 'Gap',
              label: t.detail.gaps.cols.gap,
              render: (r) => (r.Gap ? <strong>{r.Gap}</strong> : t.noGap),
              sortValue: (r) => r.GapNumber,
            },
            {
              key: 'Credits',
              label: t.detail.gaps.cols.credits,
              numeric: true,
              render: (r) => count(r.Credits),
            },
            {
              key: 'PctOfClient',
              label: t.detail.gaps.cols.share,
              numeric: true,
              render: (r) => (
                <span className="share">
                  <span className="meter" aria-hidden="true">
                    <span style={{ width: `${num(r.PctOfClient)}%` }} />
                  </span>
                  {pct(r.PctOfClient, 0)}
                </span>
              ),
              sortValue: (r) => (r.PctOfClient == null ? null : Number(r.PctOfClient)),
            },
            { key: 'People', label: t.detail.gaps.cols.people, numeric: true },
            { key: 'Conversations', label: t.detail.gaps.cols.conversations, numeric: true },
            {
              key: 'CreditsPerConversation',
              label: t.detail.gaps.cols.perConversation,
              numeric: true,
              render: (r) => count(r.CreditsPerConversation),
            },
            {
              key: 'LastActivityUtc',
              label: t.detail.gaps.cols.last,
              numeric: true,
              render: (r) => dayShort(r.LastActivityUtc),
            },
          ]}
        />
      </section>

      <section className="card wide">
        <h3>{t.detail.weekly.title}</h3>
        <p className="sub">{t.detail.weekly.sub}</p>
        {weekly.isLoading ? (
          <Loading />
        ) : weeks.length === 0 ? (
          <p className="note">{t.detail.weekly.none}</p>
        ) : (
          <div className="multiples">
            {series.map((s) => (
              <GapWeeks key={s.name} name={s.name} weeks={weeks} values={s.values} yMax={yMax} />
            ))}
          </div>
        )}
      </section>

      <section className="card wide">
        <div className="card-head">
          <h3>{t.detail.people.title}</h3>
          <span className="pill">{t.adminOnly}</span>
        </div>
        {!isAdmin ? (
          <p className="note">{t.detail.people.exec}</p>
        ) : people.isLoading ? (
          <Loading />
        ) : people.isError ? (
          <ErrorState error={people.error} />
        ) : (
          <>
            <p className="sub">{t.detail.people.sub}</p>
            <DataTable
              rows={personRows}
              columns={[
                {
                  key: 'PersonName',
                  label: t.detail.people.cols.person,
                  render: (r) => (
                    <button
                      type="button"
                      className="link-button"
                      aria-pressed={person?.id === r.PrincipalId}
                      aria-label={t.detail.people.show(r.PersonName)}
                      onClick={() => setPerson({ id: r.PrincipalId, name: r.PersonName })}
                    >
                      {r.PersonName}
                    </button>
                  ),
                  sortValue: (r) => r.PersonName,
                },
                {
                  key: 'Gaps',
                  label: t.detail.people.cols.gaps,
                  render: (r) => r.Gaps ?? t.noGap,
                },
                {
                  key: 'Credits',
                  label: t.detail.people.cols.credits,
                  numeric: true,
                  render: (r) => count(r.Credits),
                },
                {
                  key: 'NoGapCredits',
                  label: t.detail.people.cols.noGap,
                  numeric: true,
                  render: (r) => count(r.NoGapCredits),
                },
                {
                  key: 'Conversations',
                  label: t.detail.people.cols.conversations,
                  numeric: true,
                },
              ]}
            />
          </>
        )}
      </section>

      {isAdmin && person ? (
        <section className="card wide">
          <div className="card-head">
            <h3>{t.detail.conversations.title(person.name)}</h3>
            <button type="button" className="table-toggle" onClick={() => setPerson(null)}>
              {t.detail.conversations.close}
            </button>
          </div>
          <p className="sub">{t.detail.conversations.sub}</p>
          {conversations.isLoading ? (
            <Loading />
          ) : conversations.isError ? (
            <ErrorState error={conversations.error} />
          ) : (
            <DataTable
              rows={conversationRows}
              columns={[
                {
                  key: 'Gap',
                  label: t.detail.conversations.cols.conversation,
                  render: (r) =>
                    r.Gap ? (
                      <>
                        <strong>{r.Gap}</strong>{' '}
                        <span className="muted">({t.gapStatus[r.GapStatus ?? ''] ?? ''})</span>
                      </>
                    ) : (
                      <span className="muted">{t.gapStatus[r.GapStatus ?? ''] ?? t.noGap}</span>
                    ),
                },
                {
                  key: 'FirstActivityUtc',
                  label: t.detail.conversations.cols.started,
                  render: (r) => dayTime(r.FirstActivityUtc),
                },
                {
                  key: 'LastActivityUtc',
                  label: t.detail.conversations.cols.last,
                  render: (r) => dayTime(r.LastActivityUtc),
                },
                {
                  key: 'Credits',
                  label: t.detail.conversations.cols.credits,
                  numeric: true,
                  render: (r) => count(r.Credits),
                },
                {
                  key: 'CreditsAllTime',
                  label: t.detail.conversations.cols.total,
                  numeric: true,
                  render: (r) => count(r.CreditsAllTime),
                },
              ]}
            />
          )}
        </section>
      ) : null}
    </>
  );
}

function GapWeeks({
  name,
  weeks,
  values,
  yMax,
}: {
  name: string;
  weeks: readonly string[];
  values: readonly number[];
  yMax: number;
}): React.ReactElement {
  const t = useT(clientsT);
  const tokens = useTokens();
  const built = useOption(() => {
    const o = categoryBars(
      tokens,
      weeks.map((w) => dayShort(w)),
      values,
      tokens.series['Cowork'] ?? tokens.categorical[4] ?? '',
      (n) => count(n),
    ) as Record<string, unknown>;
    // The same scale in every small multiple, or a quiet GAP's bars look as tall as a busy one's.
    return { ...o, yAxis: { ...(o['yAxis'] as object), max: yMax } };
  }, [tokens, name, JSON.stringify(weeks), JSON.stringify(values), yMax]);

  return (
    <div>
      <div className="multiple-head">
        <strong>{name}</strong>
        <span className="muted">{count(values.reduce((s, v) => s + v, 0))}</span>
      </div>
      <Chart option={built} height={170} ariaLabel={t.detail.weekly.aria(name)} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Attribution quality: where the credits that reach no client and GAP stop, and who to help.
// ---------------------------------------------------------------------------------------------

function Quality({ period, isAdmin }: { period: Period; isAdmin: boolean }): React.ReactElement {
  const t = useT(clientsT).quality;
  const tc = useT(clientsT);
  const people = useKpi<AttributionPersonRow>(
    'coworkAttributionPeople',
    { limit: 20_000 },
    { enabled: isAdmin },
  );
  const a = period.row;
  const maybe = (v: number): string | null => (num(v) > 0 ? count(v) : null);

  const steps = [
    {
      n: 1,
      label: t.funnel.steps.total,
      value: a.TotalCredits,
      pct: 100,
      note: t.funnel.steps.totalNote,
    },
    {
      n: 2,
      label: t.funnel.steps.session,
      value: a.SessionCredits,
      pct: a.PctInSession,
      note: t.funnel.steps.sessionNote(count(a.NoSessionCredits)),
    },
    {
      n: 3,
      label: t.funnel.steps.project,
      value: a.InProjectCredits,
      pct: a.PctInProject,
      note: t.funnel.steps.projectNote(
        count(a.OutsideProjectCredits),
        maybe(a.BeforeFoldersCredits),
        maybe(a.NotYetReadCredits),
      ),
    },
    {
      n: 4,
      label: t.funnel.steps.client,
      value: a.ClientCredits,
      pct: a.PctClient,
      note: t.funnel.steps.clientNote(count(a.SeveralClientsCredits)),
    },
    {
      n: 5,
      label: t.funnel.steps.gap,
      value: a.GapCredits,
      pct: a.PctGap,
      note: t.funnel.steps.gapNote(
        count(a.NoFileCredits),
        count(a.NoGapInTitleCredits),
        count(a.SeveralGapsCredits),
      ),
    },
  ];
  const personRows = (people.data?.rows ?? []).filter(
    (r) => inPeriod(r, period) && num(r.ToImproveCredits) > 0,
  );

  return (
    <>
      <section className="card wide">
        <h3>{t.funnel.title}</h3>
        <p className="sub">{t.funnel.sub}</p>
        <ol className="attr-steps" aria-label={t.funnel.aria}>
          {steps.map((s) => (
            <li key={s.n} className="attr-step">
              <div>
                <div className="attr-label">
                  {s.n} · {s.label}
                </div>
                <div className="attr-note">{s.note}</div>
              </div>
              <div className="attr-track" aria-hidden="true">
                <span style={{ width: `${Math.min(100, num(s.pct))}%` }} />
              </div>
              <div className="attr-value">
                <strong>{count(s.value)}</strong> <span className="muted">· {pct(s.pct, 0)}</span>
              </div>
            </li>
          ))}
        </ol>
        <p className="note">{t.funnel.foot}</p>
        {a.FoldersFrom ? <p className="sub">{t.funnel.since(dayShort(a.FoldersFrom))}</p> : null}
      </section>

      <div className="grid">
        <section className="card">
          <h3>{t.howto.title}</h3>
          <p className="sub">{t.howto.sub}</p>
          <pre className="howto-code">{t.howto.code.join('\n')}</pre>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">{t.howto.cols.example}</th>
                  <th scope="col">{t.howto.cols.reads}</th>
                </tr>
              </thead>
              <tbody>
                {t.howto.rows.map(([example, reads]) => (
                  <tr key={example}>
                    <td>
                      <code>{example}</code>
                    </td>
                    <td>{reads}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="sub">{t.howto.privacy}</p>
        </section>

        <section className="card">
          <div className="card-head">
            <h3>{t.people.title}</h3>
            <span className="pill">{tc.adminOnly}</span>
          </div>
          {!isAdmin ? (
            <p className="note">{t.people.exec}</p>
          ) : people.isLoading ? (
            <Loading />
          ) : people.isError ? (
            <ErrorState error={people.error} />
          ) : personRows.length === 0 ? (
            <p className="note">{t.people.none}</p>
          ) : (
            <>
              <p className="sub">{t.people.sub}</p>
              <DataTable
                rows={personRows}
                columns={[
                  { key: 'PersonName', label: t.people.cols.person },
                  {
                    key: 'ToImproveCredits',
                    label: t.people.cols.toImprove,
                    numeric: true,
                    render: (r) => count(r.ToImproveCredits),
                  },
                  {
                    key: 'PctToImprove',
                    label: t.people.cols.pct,
                    numeric: true,
                    render: (r) => pct(r.PctToImprove, 0),
                  },
                  {
                    key: 'UnassignedCredits',
                    label: t.people.cols.unassigned,
                    numeric: true,
                    render: (r) => count(r.UnassignedCredits),
                  },
                  {
                    key: 'NoGapCredits',
                    label: t.people.cols.noGap,
                    numeric: true,
                    render: (r) => count(r.NoGapCredits),
                  },
                  {
                    key: 'MainReason',
                    label: t.people.cols.reason,
                    render: (r) =>
                      r.MainReason ? (t.people.reasons[r.MainReason] ?? r.MainReason) : '—',
                  },
                ]}
              />
            </>
          )}
        </section>
      </div>
    </>
  );
}
