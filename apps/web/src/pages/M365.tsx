import { useState } from 'react';

import { Chart, useOption, useTokens } from '../components/Chart';
import { categoryBars, trendLines } from '../components/charts';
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
import { compact, count, day, pct } from '../format';
import { useT } from '../i18n';
import { m365T } from '../i18n/pages/m365';
import { useKpi } from '../useKpi';

interface AppRow {
  App: string;
  ActiveUsers: number;
}
interface VolumeRow {
  ReportDate: string;
  LicensedUsers: number;
  ActiveUsers: number;
  TotalPrompts: number;
  PromptsPerActiveUser: number | null;
  PseudonymizedUsers: number;
}
interface CohortRow {
  WeeksActive: number;
  Users: number;
}

interface AppAdoptionRow {
  App: string;
  EnabledUsers: number;
  UsersInWindow: number;
  NeverUsedInWindow: number;
  WindowAdoptionPct: number | null;
  PeakDailyActive: number;
  LatestDayActive: number;
  ReportDate: string;
}
interface AdoptionDailyRow {
  Date: string;
  App: string;
  EnabledUsers: number;
  ActiveUsers: number;
  ActivePct: number | null;
}
interface UserAppRow {
  PrincipalId: string;
  DisplayName: string | null;
  Upn: string | null;
  IsPseudonymized: boolean;
  App: string;
  LastActivityDate: string | null;
  DaysSinceActivity: number | null;
  ActivityBand: string;
  AppsUsed: number;
}

// Product names, the same in every language; "any application" is translated by the page.
const APP_LABEL: Record<string, string> = {
  copilotChat: 'Copilot Chat',
  teams: 'Teams',
  word: 'Word',
  excel: 'Excel',
  powerPoint: 'PowerPoint',
  outlook: 'Outlook',
  oneNote: 'OneNote',
  loop: 'Loop',
};

export function M365(): React.ReactElement {
  const t = useT(m365T);
  const appLabel = (app: string): string => (app === 'anyApp' ? t.anyApp : (APP_LABEL[app] ?? app));
  const tokens = useTokens();
  const apps = useKpi<AppRow>('m365ActiveByApp');
  const adoption = useKpi<AppAdoptionRow>('m365AppAdoption');
  const daily = useKpi<AdoptionDailyRow>('m365AdoptionDaily', { limit: 5000 });
  const userApps = useKpi<UserAppRow>('m365UserApps', { limit: 5000 });

  const [appTab, setAppTab] = useState('all');

  const dailyPeakForApp = (app: string): number =>
    (daily.data?.rows ?? [])
      .filter((r) => r.App === app)
      .reduce((max, r) => Math.max(max, Number(r.ActiveUsers)), 0);

  const adoptionRows = adoption.data?.rows ?? [];
  // Peak daily reach across all applications, read from the trend rather than from the snapshot:
  // "how many people used Copilot on its busiest day" is a different question from "how many
  // touched it at least once", and the tiles now say which each one is.
  const peakAnyDay = dailyPeakForApp('anyApp');

  // The trend, one line per application. "Any application" is the headline and the per-app lines
  // decompose it, so it is drawn in ink rather than competing for a colour slot. It used to take
  // the status green, which is reserved for state and sat ΔE 10 from Studio's green on the third
  // app: two lines nobody could tell apart. Three apps get the line slots; the table has the rest.
  const dailyRows = daily.data?.rows ?? [];
  const dates = [...new Set(dailyRows.map((r) => day(r.Date)))].sort();
  const trendApps = [...new Set(dailyRows.map((r) => r.App))]
    .filter((a) => a !== 'anyApp')
    .sort(
      (a, b) =>
        dailyRows.filter((r) => r.App === b).reduce((t, r) => t + Number(r.ActiveUsers), 0) -
        dailyRows.filter((r) => r.App === a).reduce((t, r) => t + Number(r.ActiveUsers), 0),
    );

  const adoptionTrendOption = useOption(
    () =>
      trendLines(
        tokens,
        dates,
        [
          {
            name: t.anyApp,
            color: tokens.textPrimary,
            values: dates.map((d) => {
              const row = dailyRows.find((r) => day(r.Date) === d && r.App === 'anyApp');
              return row ? Number(row.ActiveUsers) : null;
            }),
          },
          ...trendApps.slice(0, tokens.lines.length).map((app, i) => ({
            name: appLabel(app),
            color: tokens.lines[i] ?? tokens.seriesOther,
            values: dates.map((d) => {
              const row = dailyRows.find((r) => day(r.Date) === d && r.App === app);
              return row ? Number(row.ActiveUsers) : null;
            }),
          })),
        ],
        (n) => count(n),
      ),
    [tokens, t, dates.join(), JSON.stringify(dailyRows)],
  );

  const userAppRows = userApps.data?.rows ?? [];
  const visibleUserApps =
    appTab === 'all' ? userAppRows : userAppRows.filter((r) => r.App === appTab);
  const userAppTabs = [...new Set(userAppRows.map((r) => r.App))].sort();
  const volume = useKpi<VolumeRow>('m365PromptVolume');
  const cohort = useKpi<CohortRow>('m365HabitCohort');

  const appRows = apps.data?.rows ?? [];
  const appOption = useOption(
    () =>
      categoryBars(
        tokens,
        appRows.map((r) => appLabel(r.App)),
        appRows.map((r) => Number(r.ActiveUsers)),
        tokens.series['M365Copilot'] ?? '',
        (n) => count(n),
      ),
    [tokens, t, JSON.stringify(appRows)],
  );

  const cohortRows = [...(cohort.data?.rows ?? [])].sort((a, b) => a.WeeksActive - b.WeeksActive);
  const cohortOption = useOption(
    () =>
      categoryBars(
        tokens,
        cohortRows.map((r) => t.cohort.weeksOf4(r.WeeksActive)),
        cohortRows.map((r) => Number(r.Users)),
        tokens.series['M365Copilot'] ?? '',
        (n) => count(n),
      ),
    [tokens, t, JSON.stringify(cohortRows)],
  );

  const latest = volume.data?.rows[0];

  return (
    <>
      <PageHead title={t.head.title}>{t.head.body}</PageHead>

      <div className="tiles">
        <StatTile
          label={t.tiles.licensed}
          value={count(latest?.LicensedUsers)}
          foot={latest ? t.tiles.reportOf(day(latest.ReportDate)) : undefined}
        />
        <StatTile
          label={t.tiles.active}
          value={count(latest?.ActiveUsers)}
          foot={t.tiles.activeFoot}
        />
        <StatTile label={t.tiles.peak} value={count(peakAnyDay)} foot={t.tiles.peakFoot} />
        <StatTile
          label={t.tiles.appsInUse}
          value={count(adoptionRows.filter((r) => Number(r.UsersInWindow) > 0).length)}
          foot={t.tiles.appsOf(count(adoptionRows.length))}
        />
        {/* Prompts are not published for this tenant — the v2 report has no prompt-count columns
            at all — so the tile says unmeasured rather than showing a zero that would read as
            "nobody prompts". */}
        <StatTile
          label={t.tiles.prompts}
          value={
            latest?.PromptsPerActiveUser == null
              ? t.tiles.notMeasured
              : Number(latest.PromptsPerActiveUser).toFixed(1)
          }
          foot={
            latest?.PromptsPerActiveUser == null
              ? t.tiles.promptsNone
              : t.tiles.promptsTotal(compact(latest.TotalPrompts))
          }
        />
        {Number(latest?.PseudonymizedUsers ?? 0) > 0 ? (
          <StatTile
            label={t.tiles.pseudonymous}
            value={count(latest?.PseudonymizedUsers)}
            foot={t.tiles.pseudonymousFoot}
          />
        ) : null}
      </div>

      <div className="grid">
        <ChartCard
          title={t.reach.title}
          subtitle={t.reach.subtitle}
          chart={
            apps.isLoading ? (
              <Loading />
            ) : apps.isError ? (
              <ErrorState error={apps.error} />
            ) : appRows.length === 0 ? (
              <Empty />
            ) : (
              <Chart option={appOption} height={240} ariaLabel={t.reach.aria} />
            )
          }
          table={
            <DataTable
              rows={appRows}
              columns={[
                { key: 'App', label: t.cols.app, render: (r) => appLabel(r.App) },
                {
                  key: 'ActiveUsers',
                  label: t.cols.activeUsers,
                  numeric: true,
                  render: (r) => count(r.ActiveUsers),
                },
              ]}
            />
          }
        />

        <ChartCard
          title={t.cohort.title}
          subtitle={t.cohort.subtitle}
          chart={
            cohort.isLoading ? (
              <Loading />
            ) : cohortRows.length === 0 ? (
              <Empty />
            ) : (
              <Chart option={cohortOption} height={240} ariaLabel={t.cohort.aria} />
            )
          }
          table={
            <DataTable
              rows={cohortRows}
              columns={[
                {
                  key: 'WeeksActive',
                  label: t.cohort.weeksActive,
                  render: (r) => t.cohort.weeksOf4(r.WeeksActive),
                },
                { key: 'Users', label: t.cols.users, numeric: true, render: (r) => count(r.Users) },
              ]}
            />
          }
        />
      </div>

      <div className="grid">
        <ChartCard
          wide
          title={t.trend.title}
          subtitle={t.trend.subtitle}
          chart={
            daily.isLoading ? (
              <Loading />
            ) : daily.isError ? (
              <ErrorState error={daily.error} />
            ) : dates.length === 0 ? (
              <Empty>{t.trend.empty}</Empty>
            ) : (
              <Chart option={adoptionTrendOption} height={300} ariaLabel={t.trend.aria} />
            )
          }
          table={
            <DataTable
              rows={adoptionRows}
              columns={[
                { key: 'App', label: t.cols.app, render: (r) => appLabel(r.App) },
                {
                  key: 'EnabledUsers',
                  label: t.cols.licensed,
                  numeric: true,
                  render: (r) => count(r.EnabledUsers),
                },
                {
                  key: 'UsersInWindow',
                  label: t.cols.usedOnce,
                  numeric: true,
                  render: (r) => count(r.UsersInWindow),
                },
                {
                  key: 'WindowAdoptionPct',
                  label: t.cols.reach,
                  numeric: true,
                  render: (r) =>
                    r.WindowAdoptionPct == null ? '—' : pct(Number(r.WindowAdoptionPct)),
                },
              ]}
            />
          }
        />

        <section className="card wide">
          <div className="card-head">
            <div>
              <h3>{t.unused.title}</h3>
              <p className="sub">
                <strong>{t.unused.used}</strong>
                {t.unused.bodyA}
                <strong>{t.unused.peak}</strong>
                {t.unused.bodyB}
              </p>
            </div>
          </div>
          <DataTable
            rows={[...adoptionRows].sort(
              (a, b) => Number(b.NeverUsedInWindow) - Number(a.NeverUsedInWindow),
            )}
            columns={[
              { key: 'App', label: t.cols.app, render: (r) => appLabel(r.App) },
              {
                key: 'NeverUsedInWindow',
                label: t.cols.neverUsed,
                numeric: true,
                render: (r) => count(r.NeverUsedInWindow),
              },
              {
                key: 'UsersInWindow',
                label: t.cols.usedOnce,
                numeric: true,
                render: (r) => count(r.UsersInWindow),
              },
              {
                key: 'WindowAdoptionPct',
                label: t.cols.reach,
                numeric: true,
                render: (r) =>
                  r.WindowAdoptionPct == null ? '—' : pct(Number(r.WindowAdoptionPct)),
              },
              {
                key: 'PeakDailyActive',
                label: t.cols.peak,
                numeric: true,
                render: (r) => count(r.PeakDailyActive),
              },
            ]}
            empty={t.unused.empty}
          />
        </section>

        <section className="card wide">
          <div className="card-head">
            <div>
              <h3>{t.perUser.title}</h3>
              <p className="sub">{t.perUser.body}</p>
            </div>
          </div>

          <Tabs
            label={t.perUser.filter}
            active={appTab}
            onChange={setAppTab}
            tabs={[
              { id: 'all', label: t.perUser.all, count: userAppRows.length },
              ...userAppTabs.map((a) => ({
                id: a,
                label: appLabel(a),
                count: userAppRows.filter((r) => r.App === a).length,
              })),
            ]}
          />

          {userApps.isLoading ? (
            <Loading />
          ) : userApps.isError ? (
            <ErrorState error={userApps.error} />
          ) : (
            <PivotGrid
              rows={visibleUserApps}
              primaryLabel={t.perUser.person}
              primary={(r) =>
                r.IsPseudonymized
                  ? t.perUser.pseudonymous(r.PrincipalId.slice(0, 12))
                  : (r.DisplayName ?? r.Upn ?? r.PrincipalId)
              }
              secondary={(r) => appLabel(r.App)}
              measures={[
                {
                  key: 'apps',
                  label: t.perUser.appsUsed,
                  derive: (g) => count(g.length),
                  sortValue: (g) => g.length,
                },
                {
                  key: 'lastActive',
                  label: t.perUser.lastActive,
                  derive: (g) => {
                    const best = freshestOf(g);
                    return (
                      <ActivityBadge
                        band={best?.ActivityBand ?? 'unknown'}
                        days={best?.DaysSinceActivity ?? null}
                      />
                    );
                  },
                  // The same reduction the badge above renders. This used to be Math.max — the
                  // person's *stalest* app — so the column ordered by a number that was never on
                  // screen and the control read as broken. Never-used sorts as most stale.
                  sortValue: (g) => freshestOf(g)?.DaysSinceActivity ?? Number.MAX_SAFE_INTEGER,
                },
              ]}
              empty={t.perUser.empty}
            />
          )}
        </section>
      </div>
    </>
  );
}
