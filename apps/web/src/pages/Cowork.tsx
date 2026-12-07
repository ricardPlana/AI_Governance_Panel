import { Chart, useOption, useTokens } from '../components/Chart';
import { categoryBars, rankedBars } from '../components/charts';
import {
  ActivityBadge,
  ChartCard,
  DataTable,
  Empty,
  ErrorState,
  Loading,
  PageHead,
  StatTile,
} from '../components/ui';
import { count, dayShort, monthShort, pct } from '../format';
import { useT } from '../i18n';
import { coworkT } from '../i18n/pages/cowork';
import { useKpi } from '../useKpi';
import { CoworkCredits } from './CoworkCredits';

interface HeadlineRow {
  DataThrough: string | null;
  People30d: number;
  PrevPeople30d: number;
  Tasks30d: number;
  PrevTasks30d: number;
  Prompts30d: number;
  PrevPrompts30d: number;
  PersonDays30d: number;
  TasksPerPerson30d: number | null;
  PeopleEver: number;
  PctOfSeated30d: number | null;
}
interface MonthlyRow {
  Month: string;
  People: number;
  Tasks: number;
  Prompts: number;
  PersonDays: number;
  IsPartial: number | boolean;
}
interface ToolRow {
  Tool: string;
  Calls: number;
  People: number;
}
/**
 * A tool name as a reader would say it. MCP tools arrive as `mcp__server__Tool`; the prefix is
 * plumbing, and the double underscores read as noise in a ranking.
 */
function toolLabel(name: string): string {
  return name.replace(/^mcp__/, '').replace(/__/g, ' · ');
}

interface PersonRow {
  PrincipalId: string;
  PersonName: string;
  Tasks30d: number;
  Prompts30d: number;
  ActiveDays30d: number;
  TasksTotal: number;
  LastActivity: string | null;
  DaysSinceLast: number | null;
  ActivityBand: string;
  HasCopilotLicence: boolean;
}

/**
 * Copilot Cowork, apart from M365 Copilot.
 *
 * Cowork is an agent that carries out tasks, and its measures — tasks, prompts, tools — answer
 * different questions from Office-app reach. Every figure comes from a `vw_Kpi_Cowork*` view; this
 * page only lays them out.
 */
export function Cowork({ isAdmin }: { isAdmin: boolean }): React.ReactElement {
  const tokens = useTokens();
  const t = useT(coworkT);

  const headline = useKpi<HeadlineRow>('coworkHeadline');
  const monthly = useKpi<MonthlyRow>('coworkMonthly');
  const tools = useKpi<ToolRow>('coworkTools30d', { limit: 15 });
  const people = useKpi<PersonRow>('coworkPeople', { limit: 500 }, { enabled: isAdmin });

  const h = headline.data?.rows[0];
  const months = monthly.data?.rows ?? [];
  const toolRows = tools.data?.rows ?? [];
  const color = tokens.series['Cowork'] ?? tokens.seriesOther;

  const monthOption = useOption(
    () =>
      categoryBars(
        tokens,
        months.map((m) => monthShort(m.Month)),
        months.map((m) => Number(m.Tasks)),
        color,
        (n) => count(n),
      ),
    [tokens, JSON.stringify(months)],
  );

  const toolOption = useOption(
    () =>
      rankedBars(
        tokens,
        toolRows.map((r) => toolLabel(r.Tool)),
        toolRows.map((r) => Number(r.Calls)),
        color,
        (n) => count(n),
      ),
    [tokens, JSON.stringify(toolRows)],
  );

  if (headline.isLoading) return <Loading />;
  if (headline.isError) return <ErrorState error={headline.error} />;
  if (!h?.DataThrough) {
    // Credits come from Cost Management, not the audit log, so they do not wait for Purview.
    return (
      <>
        <PageHead title={t.head.title} />
        <Empty>{t.empty}</Empty>
        <CoworkCredits isAdmin={isAdmin} />
      </>
    );
  }

  return (
    <>
      <PageHead title={t.head.title}>{t.head.body(dayShort(h.DataThrough))}</PageHead>

      <div className="tiles">
        <StatTile
          label={t.tiles.people}
          value={count(h.People30d)}
          foot={t.tiles.peopleFoot(count(h.PrevPeople30d), pct(h.PctOfSeated30d, 0))}
        />
        <StatTile
          label={t.tiles.tasks}
          value={count(h.Tasks30d)}
          foot={t.tiles.tasksFoot(count(h.PrevTasks30d))}
        />
        <StatTile
          label={t.tiles.prompts}
          value={count(h.Prompts30d)}
          foot={t.tiles.promptsFoot(count(h.PrevPrompts30d))}
        />
        <StatTile
          label={t.tiles.perPerson}
          value={count(h.TasksPerPerson30d)}
          foot={t.tiles.perPersonFoot(count(h.PersonDays30d))}
        />
      </div>

      <CoworkCredits isAdmin={isAdmin} />

      <div className="grid">
        <ChartCard
          wide
          title={t.monthly.title}
          subtitle={t.monthly.sub}
          chart={
            monthly.isLoading ? (
              <Loading />
            ) : (
              <Chart option={monthOption} height={240} ariaLabel={t.monthly.aria} />
            )
          }
          table={
            <DataTable
              rows={months}
              columns={[
                {
                  key: 'Month',
                  label: t.monthly.cols.month,
                  render: (m) =>
                    `${monthShort(m.Month)}${m.IsPartial ? ` (${t.monthly.partial})` : ''}`,
                },
                { key: 'People', label: t.monthly.cols.people, numeric: true },
                { key: 'Tasks', label: t.monthly.cols.tasks, numeric: true },
                { key: 'Prompts', label: t.monthly.cols.prompts, numeric: true },
                { key: 'PersonDays', label: t.monthly.cols.days, numeric: true },
              ]}
            />
          }
        />

        <ChartCard
          wide
          title={t.tools.title}
          subtitle={t.tools.sub}
          chart={
            tools.isLoading ? (
              <Loading />
            ) : toolRows.length === 0 ? (
              <Empty />
            ) : (
              <Chart
                option={toolOption}
                height={Math.max(160, toolRows.length * 24)}
                ariaLabel={t.tools.aria}
              />
            )
          }
          table={
            <DataTable
              rows={toolRows}
              columns={[
                { key: 'Tool', label: t.tools.cols.tool, render: (r) => toolLabel(r.Tool) },
                { key: 'Calls', label: t.tools.cols.calls, numeric: true },
                { key: 'People', label: t.tools.cols.people, numeric: true },
              ]}
            />
          }
        />

        <section className="card wide">
          <h3>{t.people.title}</h3>
          <p className="sub">{t.people.sub}</p>
          {!isAdmin ? (
            <p className="note">{t.people.exec}</p>
          ) : people.isLoading ? (
            <Loading />
          ) : people.isError ? (
            <ErrorState error={people.error} />
          ) : (
            <DataTable
              rows={people.data?.rows ?? []}
              columns={[
                { key: 'PersonName', label: t.people.cols.person },
                {
                  key: 'Tasks30d',
                  label: t.people.cols.tasks30,
                  numeric: true,
                  sortValue: (r) => Number(r.Tasks30d),
                },
                {
                  key: 'Prompts30d',
                  label: t.people.cols.prompts30,
                  numeric: true,
                  sortValue: (r) => Number(r.Prompts30d),
                },
                {
                  key: 'ActiveDays30d',
                  label: t.people.cols.days30,
                  numeric: true,
                  sortValue: (r) => Number(r.ActiveDays30d),
                },
                {
                  key: 'TasksTotal',
                  label: t.people.cols.tasksTotal,
                  numeric: true,
                  sortValue: (r) => Number(r.TasksTotal),
                },
                {
                  key: 'LastActivity',
                  label: t.people.cols.last,
                  render: (r) => <ActivityBadge band={r.ActivityBand} days={r.DaysSinceLast} />,
                  sortValue: (r) => (r.DaysSinceLast == null ? null : -Number(r.DaysSinceLast)),
                },
                {
                  key: 'HasCopilotLicence',
                  label: t.people.cols.licence,
                  render: (r) =>
                    r.HasCopilotLicence ? (
                      t.people.yes
                    ) : (
                      <span className="stage-badge" data-stage="zombie">
                        {t.people.no}
                      </span>
                    ),
                },
              ]}
            />
          )}
          <p className="note">{t.limits}</p>
        </section>
      </div>
    </>
  );
}
