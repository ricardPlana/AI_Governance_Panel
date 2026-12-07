import { Chart, useOption, useTokens } from '../components/Chart';
import { rankedBars } from '../components/charts';
import { useState } from 'react';

import {
  ActivityBadge,
  ChartCard,
  DataTable,
  PivotGrid,
  Tabs,
  Empty,
  ErrorState,
  Loading,
  PageHead,
  StatTile,
  freshestOf,
} from '../components/ui';
import { SURFACE_LABEL, count, day, eur, pct } from '../format';
import { useT } from '../i18n';
import { licensesT } from '../i18n/pages/licenses';
import { useKpi } from '../useKpi';

interface IdleCostRow {
  SurfaceName: string;
  AssignedSeats: number;
  IdleSeats: number;
  IdlePct: number;
  IdleCostEurPerMonth: number;
}
interface CoverageRow {
  Upn: string;
  DisplayName: string | null;
  LastActivityDate: string | null;
  DaysSinceActivity: number | null;
  ActivityBand: string;
  ProductsHeld: number;
  HoldsAnyCopilot: number;
  HoldsM365Copilot: number;
  HoldsStudio: number;
  HoldsDynamics: number;
  ActiveWithoutCopilot: number;
  AccountClass: string;
  ClassReason: string | null;
  LicenceCandidate: number;
}
interface AppFootprintRow {
  Upn: string;
  DisplayName: string | null;
  HoldsAnyCopilot: number;
  HoldsM365Copilot: number;
  LastActivityDate: string | null;
  AppsMeasured: number | null;
  AppsOpened: number | null;
  OpensWord: number | null;
  OpensExcel: number | null;
  OpensPowerPoint: number | null;
  OpensOutlook: number | null;
  OpensOneNote: number | null;
  OpensTeams: number | null;
  Footprint: string;
}
interface ProductRow {
  Product: string;
  Holders: number;
  IsCopilot: number;
  IsTrial: number;
}
interface PersonLicenceRow {
  PersonId: string;
  PersonLabel: string;
  SurfaceName: string;
  PrincipalId: string;
  DisplayName: string | null;
  Upn: string | null;
  /** Self-asserted (a GitHub profile email); shown, but only linked on when it checks out. */
  ClaimedEmail: string | null;
  LinkStatus: 'directory' | 'claimed' | 'conflict' | 'unmatched' | 'none';
  IsPseudonymized: boolean;
  LastActivityDate: string | null;
  DaysSinceActivity: number | null;
  ActivityBand: string;
  MonthlyEur: number | null;
  LicencesHeld: number;
  PersonMonthlyEur: number | null;
  HoldsMultiple: number;
}
interface ReclaimRow {
  SurfaceName: string;
  PrincipalId: string;
  DisplayName: string | null;
  Upn: string | null;
  ClaimedEmail: string | null;
  IsPseudonymized: boolean;
  LastActivityDate: string | null;
  DaysSinceActivity: number | null;
}

export function Licenses(): React.ReactElement {
  const t = useT(licensesT);
  const tokens = useTokens();
  const cost = useKpi<IdleCostRow>('idleSeatCost');
  // Personal — an Executive gets a 403 here, which renders as the error state rather than as an
  // empty table. Being told no is the honest outcome; an empty list would read as "nobody idle".
  const reclaim = useKpi<ReclaimRow>('reclaimCandidates', { limit: 500 });
  const people = useKpi<PersonLicenceRow>('personLicences', { limit: 5000 });
  const coverage = useKpi<CoverageRow>('copilotCoverage', { limit: 5000 });
  const products = useKpi<ProductRow>('tenantProducts', { limit: 500 });
  const footprint = useKpi<AppFootprintRow>('m365AppFootprint', { limit: 5000 });

  const coverageRows = coverage.data?.rows ?? [];
  const activeWithout = coverageRows.filter((r) => r.ActiveWithoutCopilot === 1);
  // The two counts the page must show together. Publishing only the second would be a number that
  // shrank by a third or more with nothing on screen to say where the difference went.
  const candidates = coverageRows.filter((r) => r.LicenceCandidate === 1);
  const notPeople = activeWithout.filter((r) => r.AccountClass !== 'person');
  const productRows = products.data?.rows ?? [];
  const trials = productRows.filter((r) => r.IsTrial === 1);
  const [coverageTab, setCoverageTab] = useState('candidates');

  const visibleCoverage =
    coverageTab === 'candidates'
      ? candidates
      : coverageTab === 'notPeople'
        ? notPeople
        : coverageTab === 'active'
          ? activeWithout
          : coverageTab === 'holders'
            ? coverageRows.filter((r) => r.HoldsAnyCopilot === 1)
            : coverageTab === 'studio'
              ? coverageRows.filter((r) => r.HoldsStudio === 1)
              : coverageRows;

  const [reclaimTab, setReclaimTab] = useState('all');
  const [peopleTab, setPeopleTab] = useState('all');
  const [search, setSearch] = useState('');

  const reclaimRows = reclaim.data?.rows ?? [];
  const reclaimSurfaces = [...new Set(reclaimRows.map((r) => r.SurfaceName))].sort();
  const visibleReclaim =
    reclaimTab === 'all' ? reclaimRows : reclaimRows.filter((r) => r.SurfaceName === reclaimTab);

  const peopleRows = people.data?.rows ?? [];
  const peopleFiltered = peopleRows.filter((r) => {
    if (peopleTab === 'multiple' && r.HoldsMultiple !== 1) return false;
    if (peopleTab === 'idle' && r.ActivityBand !== 'red' && r.ActivityBand !== 'unknown') {
      return false;
    }
    if (peopleTab !== 'all' && peopleTab !== 'multiple' && peopleTab !== 'idle') {
      if (r.SurfaceName !== peopleTab) return false;
    }
    if (!search) return true;
    const needle = search.toLowerCase();
    return (
      r.PersonLabel.toLowerCase().includes(needle) ||
      (r.Upn ?? '').toLowerCase().includes(needle) ||
      (r.ClaimedEmail ?? '').toLowerCase().includes(needle) ||
      r.PrincipalId.toLowerCase().includes(needle)
    );
  });
  const peopleSurfaces = [...new Set(peopleRows.map((r) => r.SurfaceName))].sort();
  const distinctPeople = new Set(peopleRows.map((r) => r.PersonId)).size;
  const holdingTwo = new Set(peopleRows.filter((r) => r.HoldsMultiple === 1).map((r) => r.PersonId))
    .size;

  const footprintRows = footprint.data?.rows ?? [];
  const copilotHolders = footprintRows.filter((r) => r.HoldsM365Copilot === 1);
  // Word specifically, because it is the application an M365 Copilot licence is most often sold
  // on. Restricted to people the report actually measured: a holder absent from it has not been
  // shown to skip Word, only to be unmeasured.
  const holdersSkippingWord = copilotHolders.filter(
    (r) => r.AppsMeasured != null && r.OpensWord === 0,
  );
  const unmeasured = footprintRows.filter((r) => r.Footprint === 'unmeasured');
  const idleHolders = copilotHolders.filter(
    (r) => r.Footprint === 'opens_nothing' || r.Footprint === 'no_authoring_apps',
  );
  const [footprintTab, setFootprintTab] = useState('holders');
  const visibleFootprint =
    footprintTab === 'holders'
      ? copilotHolders
      : footprintTab === 'idleHolders'
        ? idleHolders
        : footprintTab === 'unmeasured'
          ? unmeasured
          : footprintRows;

  const footprintCounts = ['active', 'no_authoring_apps', 'opens_nothing', 'unmeasured'].map(
    (key) => ({ key, n: copilotHolders.filter((r) => r.Footprint === key).length }),
  );

  const costRows = cost.data?.rows ?? [];
  const totalIdle = costRows.reduce((s, r) => s + Number(r.IdleSeats), 0);
  const totalWaste = costRows.reduce((s, r) => s + Number(r.IdleCostEurPerMonth), 0);

  const footprintOption = useOption(
    () =>
      rankedBars(
        tokens,
        footprintCounts.map((f) => t.footprint.kinds[f.key]?.label ?? f.key),
        footprintCounts.map((f) => f.n),
        tokens.status.warning,
        (n) => count(n),
      ),
    [tokens, t, JSON.stringify(footprintCounts)],
  );

  const idleOption = useOption(
    () =>
      rankedBars(
        tokens,
        costRows.map((r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName),
        costRows.map((r) => Number(r.IdleCostEurPerMonth)),
        tokens.status.warning,
        (n) => eur(n),
      ),
    [tokens, JSON.stringify(costRows)],
  );

  return (
    <>
      <PageHead title={t.title}>{t.intro}</PageHead>

      <div className="tiles">
        <StatTile label={t.tiles.idleSeats} value={count(totalIdle)} foot={t.tiles.idleSeatsFoot} />
        <StatTile label={t.tiles.idleCost} value={eur(totalWaste)} foot={t.tiles.idleCostFoot} />
      </div>

      <div className="grid">
        <ChartCard
          title={t.idleChart.title}
          subtitle={t.idleChart.subtitle}
          chart={
            cost.isLoading ? (
              <Loading />
            ) : cost.isError ? (
              <ErrorState error={cost.error} />
            ) : costRows.length === 0 ? (
              <Empty />
            ) : (
              <Chart option={idleOption} height={180} ariaLabel={t.idleChart.aria} />
            )
          }
          table={
            <DataTable
              rows={costRows}
              columns={[
                {
                  key: 'SurfaceName',
                  label: t.col.surface,
                  render: (r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName,
                },
                {
                  key: 'AssignedSeats',
                  label: t.col.assigned,
                  numeric: true,
                  render: (r) => count(r.AssignedSeats),
                },
                {
                  key: 'IdleSeats',
                  label: t.col.idle,
                  numeric: true,
                  render: (r) => count(r.IdleSeats),
                },
                {
                  key: 'IdlePct',
                  label: t.col.idlePct,
                  numeric: true,
                  render: (r) => pct(r.IdlePct),
                },
                {
                  key: 'IdleCostEurPerMonth',
                  label: t.col.perMonth,
                  numeric: true,
                  render: (r) => eur(r.IdleCostEurPerMonth),
                },
              ]}
            />
          }
        />

        <section className="card wide">
          <h3>{t.reclaim.title}</h3>
          <p className="sub">{t.reclaim.subtitle}</p>
          <Tabs
            label={t.reclaim.tabsLabel}
            active={reclaimTab}
            onChange={setReclaimTab}
            tabs={[
              { id: 'all', label: t.reclaim.allLicences, count: reclaimRows.length },
              ...reclaimSurfaces.map((sn) => ({
                id: sn,
                label: SURFACE_LABEL[sn] ?? sn,
                count: reclaimRows.filter((r) => r.SurfaceName === sn).length,
              })),
            ]}
          />

          {reclaim.isLoading ? (
            <Loading />
          ) : reclaim.isError ? (
            <ErrorState error={reclaim.error} />
          ) : (
            <DataTable
              rows={visibleReclaim}
              columns={[
                {
                  key: 'SurfaceName',
                  label: t.col.surface,
                  render: (r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName,
                },
                {
                  key: 'DisplayName',
                  label: t.col.person,
                  // A pseudonymized tenant yields a stable hash rather than a name. Saying so is
                  // better than rendering an opaque string as though it were an identity.
                  render: (r) =>
                    r.IsPseudonymized ? (
                      <span title={t.reclaim.pseudonymizedTitle}>
                        {r.PrincipalId.slice(0, 12)}… <em>{t.reclaim.pseudonymous}</em>
                      </span>
                    ) : (
                      (r.DisplayName ?? r.Upn ?? r.ClaimedEmail ?? r.PrincipalId)
                    ),
                },
                {
                  key: 'LastActivityDate',
                  label: t.col.lastActive,
                  render: (r) => day(r.LastActivityDate) ?? t.reclaim.never,
                },
                {
                  key: 'DaysSinceActivity',
                  label: t.col.lastActive,
                  render: (r) => (
                    <ActivityBadge
                      band={
                        r.DaysSinceActivity == null
                          ? 'unknown'
                          : r.DaysSinceActivity <= 7
                            ? 'green'
                            : r.DaysSinceActivity <= 28
                              ? 'amber'
                              : 'red'
                      }
                      days={r.DaysSinceActivity}
                    />
                  ),
                },
              ]}
              empty={t.reclaim.empty}
            />
          )}
        </section>
      </div>

      <section className="card wide">
        <div className="card-head">
          <div>
            <h3>{t.people.title}</h3>
            <p className="sub">{t.people.subtitle}</p>
          </div>
        </div>

        <div className="toolbar">
          <Tabs
            label={t.people.tabsLabel}
            active={peopleTab}
            onChange={setPeopleTab}
            tabs={[
              { id: 'all', label: t.people.all, count: distinctPeople },
              { id: 'multiple', label: t.people.multiple, count: holdingTwo },
              {
                id: 'idle',
                label: t.people.idle,
                count: new Set(
                  peopleRows
                    .filter((r) => r.ActivityBand === 'red' || r.ActivityBand === 'unknown')
                    .map((r) => r.PersonId),
                ).size,
              },
              ...peopleSurfaces.map((sn) => ({
                id: sn,
                label: SURFACE_LABEL[sn] ?? sn,
                count: peopleRows.filter((r) => r.SurfaceName === sn).length,
              })),
            ]}
          />
          <span className="control search">
            <label htmlFor="people-search">{t.people.search}</label>
            <input
              id="people-search"
              type="search"
              value={search}
              placeholder={t.people.searchPlaceholder}
              onChange={(e) => setSearch(e.target.value)}
            />
          </span>
        </div>

        {people.isLoading ? (
          <Loading />
        ) : people.isError ? (
          <ErrorState error={people.error} />
        ) : (
          <PivotGrid
            rows={peopleFiltered}
            primaryLabel={t.people.person}
            searchable={false}
            primary={(r) => r.PersonLabel}
            secondary={(r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName}
            label={(key, group) => (
              <>
                {key}
                {group[0]?.HoldsMultiple === 1 && (
                  <span className="tab-count">{t.people.licences(group.length)}</span>
                )}
                {/* Another account claims the same address, so neither is linked to a person. */}
                {group.some((r) => r.LinkStatus === 'conflict') && (
                  <span className="tab-count" title={t.people.conflictTitle}>
                    {t.people.conflict}
                  </span>
                )}
              </>
            )}
            measures={[
              {
                key: 'licences',
                label: t.people.licencesCol,
                derive: (g) => count(g.length),
                sortValue: (g) => g.length,
              },
              {
                key: 'lastActive',
                label: t.col.lastActive,
                derive: (g) => {
                  // The most recent activity across whatever is shown. Reclaiming is a per-licence
                  // decision, but "has this person used anything at all" is the first question.
                  const best = freshestOf(g);
                  return (
                    <ActivityBadge
                      band={best?.ActivityBand ?? 'unknown'}
                      days={best?.DaysSinceActivity ?? null}
                    />
                  );
                },
                // The same reduction the badge renders — this was Math.max, the person's stalest
                // licence, so the column ordered by a figure that was never displayed. Never-used
                // still sorts as the most stale: a seat with no recorded activity is the one worth
                // looking at, and a null treated as zero days would bury it at the fresh end.
                sortValue: (g) => freshestOf(g)?.DaysSinceActivity ?? Number.MAX_SAFE_INTEGER,
              },
              {
                key: 'monthly',
                label: t.people.monthly,
                derive: (g) => eur(g.reduce((t, r) => t + (Number(r.MonthlyEur) || 0), 0)),
                sortValue: (g) => g.reduce((t, r) => t + (Number(r.MonthlyEur) || 0), 0),
              },
            ]}
            empty={t.people.empty}
          />
        )}
      </section>

      <section className="card wide">
        <div className="card-head">
          <div>
            <h3>{t.footprint.title}</h3>
            <p className="sub">{t.footprint.sub}</p>
          </div>
        </div>

        <div className="tiles">
          <StatTile
            label={t.footprint.skippingWord}
            value={count(holdersSkippingWord.length)}
            foot={t.footprint.skippingWordFoot(count(copilotHolders.length))}
          />
          {/* The count this page exists to keep honest. Folding it into "opens nothing" would
              treat "nobody looked" as "nothing there", and inflate that list several times over
              with people who have simply never been measured. */}
          <StatTile
            label={t.footprint.unmeasured}
            value={count(unmeasured.length)}
            foot={t.footprint.unmeasuredFoot(count(footprintRows.length))}
          />
        </div>

        <div className="grid">
          <ChartCard
            title={t.footprint.chartTitle}
            subtitle={t.footprint.chartSub}
            chart={
              footprint.isLoading ? (
                <Loading />
              ) : footprint.isError ? (
                <ErrorState error={footprint.error} />
              ) : copilotHolders.length === 0 ? (
                <Empty />
              ) : (
                <Chart option={footprintOption} height={180} ariaLabel={t.footprint.chartAria} />
              )
            }
          />
        </div>

        <Tabs
          label={t.footprint.tabsLabel}
          active={footprintTab}
          onChange={setFootprintTab}
          tabs={[
            { id: 'holders', label: t.footprint.tabHolders, count: copilotHolders.length },
            { id: 'idleHolders', label: t.footprint.tabIdleHolders, count: idleHolders.length },
            { id: 'unmeasured', label: t.footprint.tabUnmeasured, count: unmeasured.length },
            { id: 'all', label: t.footprint.tabAll, count: footprintRows.length },
          ]}
        />

        {footprint.isLoading ? (
          <Loading />
        ) : footprint.isError ? (
          <ErrorState error={footprint.error} />
        ) : (
          <DataTable
            // Sorted here only as the default ordering; DataTable truncates after any interactive
            // sort, so clicking a header reorders all of visibleFootprint rather than these 200.
            rows={[...visibleFootprint].sort((a, b) => (a.AppsOpened ?? -1) - (b.AppsOpened ?? -1))}
            limit={200}
            columns={[
              {
                key: 'DisplayName',
                label: t.col.person,
                render: (r) => r.DisplayName ?? r.Upn,
                sortValue: (r) => r.DisplayName ?? r.Upn,
              },
              {
                key: 'Footprint',
                label: t.footprint.colFootprint,
                render: (r) => (
                  <span title={t.footprint.kinds[r.Footprint]?.note}>
                    {t.footprint.kinds[r.Footprint]?.label ?? r.Footprint}
                  </span>
                ),
                // Ordered by how much attention the footprint deserves, not alphabetically:
                // "opens nothing" is the finding, "not measured" is the absence of one.
                sortValue: (r) =>
                  ({ opens_nothing: 0, no_authoring_apps: 1, active: 2 })[r.Footprint] ?? null,
              },
              {
                key: 'apps',
                label: t.footprint.colOpens,
                // The application count, so ordering this column matches what the reader is
                // comparing. Sorting the rendered "Word, Excel, Teams" would order by first letter.
                sortValue: (r) => (r.AppsMeasured == null ? null : Number(r.AppsOpened)),
                // An em dash rather than a list of absences when nobody measured this person.
                // Rendering six "no"s would state six findings the report never made.
                render: (r) =>
                  r.AppsMeasured == null
                    ? '—'
                    : [
                        ['Word', r.OpensWord],
                        ['Excel', r.OpensExcel],
                        ['PowerPoint', r.OpensPowerPoint],
                        ['Outlook', r.OpensOutlook],
                        ['OneNote', r.OpensOneNote],
                        ['Teams', r.OpensTeams],
                      ]
                        .filter(([, opened]) => opened === 1)
                        .map(([app]) => app)
                        .join(', ') || t.footprint.nothing,
              },
              {
                key: 'AppsOpened',
                label: t.footprint.colAppsOpened,
                numeric: true,
                render: (r) => (r.AppsMeasured == null ? '—' : count(r.AppsOpened)),
                // Null, not zero. An unmeasured person has not opened nothing, and sorting them as
                // zero would put people nobody has looked at at the top of the reclaim end.
                sortValue: (r) => (r.AppsMeasured == null ? null : Number(r.AppsOpened)),
              },
              {
                key: 'HoldsM365Copilot',
                label: 'Copilot',
                render: (r) =>
                  r.HoldsM365Copilot === 1
                    ? 'M365 Copilot'
                    : r.HoldsAnyCopilot === 1
                      ? t.footprint.other
                      : '—',
              },
              {
                key: 'LastActivityDate',
                label: t.footprint.colLastOffice,
                render: (r) => day(r.LastActivityDate) ?? '—',
                sortValue: (r) => r.LastActivityDate,
              },
            ]}
            empty={t.footprint.empty}
          />
        )}
      </section>

      <section className="card wide">
        <div className="card-head">
          <div>
            <h3>{t.coverage.title}</h3>
            <p className="sub">
              {t.coverage.subtitleA}
              <strong>{t.coverage.subtitleAccounts}</strong>
              {t.coverage.subtitleB}
            </p>
          </div>
        </div>

        <div className="tiles">
          {/* Accounts, not people. The report returns every licensed account, which on this
              tenant includes meeting rooms, departmental mailboxes and service accounts. Calling
              them users would overstate the population and, worse, put a meeting room on a list of
              candidates for a licence. */}
          <StatTile
            label={t.coverage.accounts}
            value={count(coverageRows.length)}
            foot={t.coverage.accountsFoot}
          />
          <StatTile
            label={t.coverage.holdCopilot}
            value={count(coverageRows.filter((r) => r.HoldsAnyCopilot === 1).length)}
            foot={t.coverage.holdCopilotFoot(
              count(coverageRows.filter((r) => r.HoldsM365Copilot === 1).length),
            )}
          />
          <StatTile
            label={t.coverage.activeNoCopilot}
            value={count(activeWithout.length)}
            foot={t.coverage.activeNoCopilotFoot(count(notPeople.length))}
          />
          {/* Both counts, deliberately. The second is the one worth acting on; the first is what
              it came from, and showing it alone was how ten meeting rooms ended up on a list of
              people who apparently needed a licence. */}
          <StatTile
            label={t.coverage.candidates}
            value={count(candidates.length)}
            foot={t.coverage.candidatesFoot}
          />
          {/* Assignments, not people: summing holders across SKUs counts anyone holding two
              trials twice, and this view has no per-person grain to deduplicate on. Saying
              "assignments" is the honest label for what the number is. */}
          <StatTile
            label={t.coverage.trials}
            value={count(trials.reduce((t, r) => t + Number(r.Holders), 0))}
            foot={t.coverage.trialsFoot(count(trials.length))}
          />
        </div>

        <Tabs
          label={t.coverage.tabsLabel}
          active={coverageTab}
          onChange={setCoverageTab}
          tabs={[
            { id: 'candidates', label: t.coverage.tabCandidates, count: candidates.length },
            { id: 'active', label: t.coverage.tabActive, count: activeWithout.length },
            { id: 'notPeople', label: t.coverage.tabNotPeople, count: notPeople.length },
            {
              id: 'holders',
              label: t.coverage.tabHolders,
              count: coverageRows.filter((r) => r.HoldsAnyCopilot === 1).length,
            },
            {
              id: 'studio',
              label: t.coverage.tabStudio,
              count: coverageRows.filter((r) => r.HoldsStudio === 1).length,
            },
            { id: 'all', label: t.coverage.tabAll, count: coverageRows.length },
          ]}
        />

        {coverage.isLoading ? (
          <Loading />
        ) : coverage.isError ? (
          <ErrorState error={coverage.error} />
        ) : (
          <DataTable
            // Default ordering only. DataTable truncates after any interactive sort, so a header
            // click reorders every row in visibleCoverage rather than the first two hundred.
            rows={[...visibleCoverage].sort(
              (a, b) => (a.DaysSinceActivity ?? 9999) - (b.DaysSinceActivity ?? 9999),
            )}
            limit={200}
            columns={[
              {
                key: 'DisplayName',
                label: t.col.person,
                render: (r) => r.DisplayName ?? r.Upn,
                sortValue: (r) => r.DisplayName ?? r.Upn,
              },
              {
                key: 'ActivityBand',
                label: t.coverage.lastActiveM365,
                render: (r) => <ActivityBadge band={r.ActivityBand} days={r.DaysSinceActivity} />,
                // Days since activity, so the order matches the badge the reader is comparing —
                // sorting the band name would give amber, green, red, which means nothing. Null is
                // "never used", which is off the scale rather than at either end of it.
                sortValue: (r) => r.DaysSinceActivity,
              },
              {
                key: 'HoldsAnyCopilot',
                label: 'Copilot',
                render: (r) =>
                  r.HoldsM365Copilot === 1
                    ? 'M365 Copilot'
                    : r.HoldsStudio === 1
                      ? t.coverage.studioOnly
                      : r.HoldsAnyCopilot === 1
                        ? t.coverage.otherCopilot
                        : '—',
                sortValue: (r) =>
                  r.HoldsM365Copilot === 1
                    ? 3
                    : r.HoldsStudio === 1
                      ? 2
                      : r.HoldsAnyCopilot === 1
                        ? 1
                        : 0,
              },
              {
                key: 'HoldsDynamics',
                label: 'Dynamics 365',
                render: (r) => (r.HoldsDynamics === 1 ? t.coverage.yes : '—'),
              },
              {
                key: 'AccountClass',
                label: t.coverage.account,
                sortValue: (r) => t.coverage.accountClass[r.AccountClass] ?? r.AccountClass,
                // The reason travels with the classification. An account excluded from a count
                // without a stated reason is indistinguishable from one quietly dropped.
                render: (r) =>
                  r.AccountClass === 'person' ? (
                    t.coverage.accountClass['person']
                  ) : (
                    <span title={r.ClassReason ?? undefined}>
                      {t.coverage.accountClass[r.AccountClass] ?? r.AccountClass}
                    </span>
                  ),
              },
              {
                key: 'ProductsHeld',
                label: t.coverage.productsHeld,
                numeric: true,
                render: (r) => count(r.ProductsHeld),
                sortValue: (r) => Number(r.ProductsHeld),
              },
            ]}
            empty={t.coverage.empty}
          />
        )}

        <h4 className="sub-head">{t.coverage.productsHead}</h4>
        <DataTable
          rows={[...productRows].sort((a, b) => Number(b.Holders) - Number(a.Holders))}
          limit={25}
          columns={[
            {
              key: 'Product',
              label: t.coverage.product,
              sortValue: (r) => r.Product,
              render: (r) => (
                <>
                  {r.Product}
                  {r.IsCopilot === 1 && <span className="tab-count">Copilot</span>}
                  {r.IsTrial === 1 && <span className="tab-count">{t.coverage.trial}</span>}
                </>
              ),
            },
            {
              key: 'Holders',
              label: t.coverage.holders,
              numeric: true,
              render: (r) => count(r.Holders),
              sortValue: (r) => Number(r.Holders),
            },
          ]}
          empty={t.coverage.productsEmpty}
        />
      </section>
    </>
  );
}
