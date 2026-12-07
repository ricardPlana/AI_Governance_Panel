import { useState } from 'react';

import { Chart, useOption, useTokens } from '../components/Chart';
import { rankedBars } from '../components/charts';
import {
  ChartCard,
  DataTable,
  Empty,
  ErrorState,
  Loading,
  PageHead,
  RagBadge,
  StatTile,
} from '../components/ui';
import { compact, count, dayShort, eur, pct } from '../format';
import { useT } from '../i18n';
import { agentsT } from '../i18n/pages/agents';
import { useKpi } from '../useKpi';

type Access = 'readable' | 'forbidden' | 'no_dataverse' | 'failed' | 'skipped';
type Stage = 'active' | 'zombie' | 'idle' | 'unknown';

interface CapacityRow {
  ConsumedAsOf: string | null;
  Entitled: number | null;
  ConsumedMtd: number | null;
  PctUsed: number | null;
  ProjectedMonthEnd: number | null;
  ProjectedPctUsed: number | null;
  Rag: string;
}
interface EnvironmentRow {
  EnvironmentId: string;
  DisplayName: string | null;
  EnvironmentType: string | null;
  AccessStatus: Access;
  CustomAgents: number | null;
  MicrosoftAgents: number | null;
  CustomSessions30d: number | null;
  Credits30d: number | null;
}
interface GovernanceRow {
  CustomAgents: number;
  ActiveAgents: number;
  IdleAgents: number;
  ZombieAgents: number;
  UnknownAgents: number;
  MicrosoftAgents: number;
}
interface LifecycleRow {
  AgentId: string;
  AgentName: string | null;
  Environment: string | null;
  EnvironmentAccess: Access | null;
  Owner: string | null;
  HasOwner: boolean | null;
  Stage: Stage;
  Credits30d: number;
  Sessions30d: number | null;
  AuditInteractions30d: number;
  CreditCostEur30d: number;
}
interface EnvActivityRow {
  AgentKind: 'environment' | 'declarative';
  EnvironmentId: string | null;
  EnvironmentName: string | null;
  EnvironmentAccess: Access | 'none' | 'unknown';
  AgentsUsed30d: number;
  Interactions30d: number;
  People30d: number;
  Conversations30d: number;
  InteractionsTotal: number;
  LastActivity: string | null;
  EstimatedCreditsMtd: number | null;
}
interface AgentActivityRow {
  AppIdentity: string;
  AgentKind: 'environment' | 'declarative';
  EnvironmentId: string | null;
  EnvironmentName: string | null;
  AgentName: string;
  InInventory: boolean;
  Interactions30d: number;
  People30d: number;
  Conversations30d: number;
  InteractionsTotal: number;
  LastActivity: string | null;
  EstimatedCreditsMtd: number | null;
}

/** One key per environment row, with declarative agents as a row of their own. */
const envKey = (r: { AgentKind: string; EnvironmentId: string | null }): string =>
  r.AgentKind === 'declarative' ? 'declarative' : (r.EnvironmentId ?? '');
interface UsageRow {
  AgentId: string;
  AgentName: string | null;
  IsMicrosoftAgent: boolean;
  Credits30d: number;
}

const STAGES: readonly Stage[] = ['zombie', 'active', 'idle', 'unknown'];

/**
 * Copilot Studio agents and their governance, on one page.
 *
 * Replaces the separate Studio and Governance pages, which showed the same agents cut two ways.
 * The per-agent table names owners, so it is requested only for the administrator role; the
 * executive role sees the aggregate lifecycle and the top burners instead.
 */
export function Agents({ isAdmin }: { isAdmin: boolean }): React.ReactElement {
  const tokens = useTokens();
  const t = useT(agentsT);
  // Null until the reader picks a stage: then the table opens on active agents, not on the
  // long tail of idle ones that buried them.
  const [picked, setPicked] = useState<Stage | 'all' | null>(null);

  const capacity = useKpi<CapacityRow>('studioCreditCapacity');
  const environments = useKpi<EnvironmentRow>('studioEnvironments', { limit: 500 });
  const governance = useKpi<GovernanceRow>('governanceIndex');
  const lifecycle = useKpi<LifecycleRow>('agentLifecycle', { limit: 5000 }, { enabled: isAdmin });
  const usage = useKpi<UsageRow>('studioAgentUsage30d', { limit: 100 }, { enabled: !isAdmin });
  const envActivity = useKpi<EnvActivityRow>('studioEnvironmentActivity', { limit: 500 });
  const agentActivity = useKpi<AgentActivityRow>('studioAgentActivity', { limit: 1000 });
  const [pickedEnv, setPickedEnv] = useState<string | null>(null);

  const cap = capacity.data?.rows[0];
  const envRows = environments.data?.rows ?? [];
  const g = governance.data?.rows[0];
  const stage: Stage | 'all' = picked ?? (Number(g?.ActiveAgents ?? 0) > 0 ? 'active' : 'all');
  const setStage = setPicked;

  const byAccess = (a: Access): number => envRows.filter((e) => e.AccessStatus === a).length;
  // Shade by rank among readable environments rather than by a fixed threshold, so the map stays
  // legible whether the busiest environment burns a hundred credits or a hundred thousand.
  const maxCredits = Math.max(1, ...envRows.map((e) => Number(e.Credits30d ?? 0)));
  const shade = (e: EnvironmentRow): number => {
    const c = Number(e.Credits30d ?? 0);
    if (c <= 0) return 0;
    return c >= maxCredits * 0.5 ? 3 : c >= maxCredits * 0.1 ? 2 : 1;
  };

  const lifecycleRows = (lifecycle.data?.rows ?? []).filter(
    (r) => stage === 'all' || r.Stage === stage,
  );
  // Per-agent credits only exist once a PPAC export is loaded. Until then every row would read
  // "0 credits · 0 €", which says "free" where the truth is "not known".
  const anyCredits = (lifecycle.data?.rows ?? []).some((r) => Number(r.Credits30d) > 0);
  const anyEnvCredits = envRows.some((e) => e.Credits30d != null);

  const envActivityRows = envActivity.data?.rows ?? [];
  const envLabel = (r: { AgentKind: string; EnvironmentName: string | null }): string =>
    r.AgentKind === 'declarative' ? t.usage.declarative : (r.EnvironmentName ?? t.usage.unknownEnv);
  const pickedRow = envActivityRows.find((r) => envKey(r) === pickedEnv);
  const agentActivityRows = (agentActivity.data?.rows ?? []).filter(
    (r) => pickedEnv === null || envKey(r) === pickedEnv,
  );

  const burners = (usage.data?.rows ?? []).filter((r) => !r.IsMicrosoftAgent).slice(0, 10);
  const burnOption = useOption(
    () =>
      rankedBars(
        tokens,
        burners.map((r) => r.AgentName ?? r.AgentId.slice(0, 12)),
        burners.map((r) => Number(r.Credits30d)),
        tokens.series['CopilotStudio'] ?? '',
        (n) => compact(n),
      ),
    [tokens, JSON.stringify(burners)],
  );

  const stageCount: Record<Stage, number | undefined> = {
    active: g?.ActiveAgents,
    zombie: g?.ZombieAgents,
    idle: g?.IdleAgents,
    unknown: g?.UnknownAgents,
  };

  return (
    <>
      <PageHead title={t.title}>
        {g ? t.intro(count(g.CustomAgents), count(g.MicrosoftAgents)) : null}
      </PageHead>

      <div className="tiles">
        <StatTile
          label={t.capacity.used}
          value={cap ? t.capacity.credits(compact(cap.ConsumedMtd)) : '—'}
          foot={
            cap
              ? `${pct(cap.PctUsed)} · ${t.capacity.asOf(dayShort(cap.ConsumedAsOf))}`
              : t.capacity.none
          }
        />
        <StatTile
          label={t.capacity.projected}
          value={cap ? t.capacity.credits(compact(cap.ProjectedMonthEnd)) : '—'}
          foot={cap ? pct(cap.ProjectedPctUsed) : undefined}
        />
        <StatTile
          label={t.capacity.entitled}
          value={cap ? t.capacity.credits(compact(cap.Entitled)) : '—'}
        />
        <div className="tile">
          <div className="label">{t.capacity.status}</div>
          <div style={{ marginTop: 8 }}>
            {capacity.isLoading ? <Loading /> : <RagBadge rag={cap?.Rag ?? 'unknown'} />}
          </div>
        </div>
      </div>

      <div className="grid">
        <section className="card wide">
          <h3>{t.map.title}</h3>
          <p className="sub">{t.map.sub}</p>
          {environments.isLoading ? (
            <Loading />
          ) : environments.isError ? (
            <ErrorState error={environments.error} />
          ) : envRows.length === 0 ? (
            <Empty>{t.environments.empty}</Empty>
          ) : (
            <>
              <div className="envgrid">
                {envRows.map((e) => (
                  <span
                    key={e.EnvironmentId}
                    className="env"
                    data-access={e.AccessStatus}
                    data-shade={e.AccessStatus === 'readable' ? shade(e) : undefined}
                    title={t.map.tooltip(
                      e.DisplayName ?? e.EnvironmentId,
                      t.access[e.AccessStatus],
                      count(e.Credits30d ?? 0),
                    )}
                  >
                    {e.AccessStatus === 'forbidden' || e.AccessStatus === 'failed' ? '?' : ''}
                  </span>
                ))}
              </div>
              <div className="legend">
                <span>
                  <i className="env" data-access="readable" data-shade="3" />
                  {t.map.readable}
                </span>
                <span>
                  <i className="env" data-access="forbidden" />
                  {t.map.unreadable(byAccess('forbidden') + byAccess('failed'))}
                </span>
                <span>
                  <i className="env" data-access="no_dataverse" />
                  {t.map.noDataverse(byAccess('no_dataverse'))}
                </span>
                {byAccess('skipped') > 0 ? (
                  <span>
                    <i className="env" data-access="skipped" />
                    {t.map.skipped(byAccess('skipped'))}
                  </span>
                ) : null}
              </div>
            </>
          )}
        </section>

        <section className="card wide">
          <h3>{t.lifecycle.title}</h3>
          <p className="sub">{t.lifecycle.sub}</p>
          <div className="lifecycle" role="group" aria-label={t.lifecycle.title}>
            {STAGES.map((s) => (
              <button
                key={s}
                type="button"
                className="stage"
                data-stage={s}
                aria-pressed={stage === s}
                disabled={!isAdmin}
                onClick={() => setStage(stage === s ? 'all' : s)}
              >
                <b>{stageCount[s] == null ? '—' : count(stageCount[s])}</b>
                <span>{t.lifecycle[s]}</span>
                <small>{t.lifecycle[`${s}Hint`]}</small>
              </button>
            ))}
          </div>
        </section>

        {isAdmin ? (
          <section className="card wide">
            <div className="card-head">
              <div>
                <h3>{t.table.title}</h3>
                <p className="sub">
                  {t.table.sub}{' '}
                  {stage === 'all'
                    ? null
                    : t.table.filtered(t.lifecycle[stage], count(lifecycleRows.length))}
                </p>
              </div>
              {stage === 'all' ? null : (
                <button type="button" className="table-toggle" onClick={() => setStage('all')}>
                  {t.table.showAll}
                </button>
              )}
            </div>
            {!anyCredits && !lifecycle.isLoading ? (
              <p className="note">{t.table.noCredits}</p>
            ) : null}
            {lifecycle.isLoading ? (
              <Loading />
            ) : lifecycle.isError ? (
              <ErrorState error={lifecycle.error} />
            ) : (
              <DataTable
                rows={lifecycleRows}
                empty={t.table.empty}
                columns={[
                  {
                    key: 'AgentName',
                    label: t.table.agent,
                    render: (r) => r.AgentName ?? r.AgentId,
                  },
                  {
                    key: 'Environment',
                    label: t.table.environment,
                    render: (r) => r.Environment ?? '—',
                  },
                  {
                    key: 'Stage',
                    label: t.table.stage,
                    render: (r) => (
                      <span className="stage-badge" data-stage={r.Stage}>
                        {t.lifecycle[r.Stage]}
                      </span>
                    ),
                  },
                  {
                    key: 'Owner',
                    label: t.table.owner,
                    render: (r) =>
                      r.HasOwner === false ? (
                        <span className="stage-badge" data-stage="zombie">
                          {t.table.noOwner}
                        </span>
                      ) : r.HasOwner == null ? (
                        <span className="muted">{t.table.ownerUnknown}</span>
                      ) : (
                        (r.Owner ?? '—')
                      ),
                  },
                  {
                    key: 'Sessions30d',
                    label: t.table.sessions,
                    numeric: true,
                    render: (r) => count(r.Sessions30d),
                  },
                  {
                    key: 'AuditInteractions30d',
                    label: t.table.interactions,
                    numeric: true,
                    render: (r) => count(r.AuditInteractions30d),
                    sortValue: (r) => Number(r.AuditInteractions30d),
                  },
                  ...(anyCredits
                    ? [
                        {
                          key: 'Credits30d' as const,
                          label: t.table.credits,
                          numeric: true,
                          render: (r: LifecycleRow) => compact(r.Credits30d),
                        },
                        {
                          key: 'CreditCostEur30d' as const,
                          label: t.table.cost,
                          numeric: true,
                          render: (r: LifecycleRow) => eur(r.CreditCostEur30d),
                        },
                      ]
                    : []),
                ]}
              />
            )}
          </section>
        ) : (
          <ChartCard
            wide
            title={t.burners.title}
            subtitle={t.burners.sub}
            chart={
              usage.isLoading ? (
                <Loading />
              ) : burners.length === 0 ? (
                <Empty />
              ) : (
                <Chart
                  option={burnOption}
                  height={Math.max(180, burners.length * 28)}
                  ariaLabel={t.burners.aria}
                />
              )
            }
          />
        )}

        <section className="card wide">
          <h3>{t.usage.envTitle}</h3>
          <p className="sub">{t.usage.envSub}</p>
          {envActivity.isLoading ? (
            <Loading />
          ) : envActivity.isError ? (
            <ErrorState error={envActivity.error} />
          ) : (
            <DataTable
              rows={envActivityRows}
              empty={t.usage.empty}
              columns={[
                {
                  key: 'EnvironmentName',
                  label: t.usage.cols.environment,
                  render: (r) => (
                    <button
                      type="button"
                      className="link-button"
                      aria-pressed={pickedEnv === envKey(r)}
                      onClick={() => setPickedEnv(pickedEnv === envKey(r) ? null : envKey(r))}
                    >
                      {envLabel(r)}
                    </button>
                  ),
                },
                {
                  key: 'EnvironmentAccess',
                  label: t.usage.cols.access,
                  render: (r) =>
                    r.EnvironmentAccess === 'none'
                      ? '—'
                      : r.EnvironmentAccess === 'unknown'
                        ? t.usage.notListed
                        : (t.access[r.EnvironmentAccess] ?? r.EnvironmentAccess),
                },
                {
                  key: 'AgentsUsed30d',
                  label: t.usage.cols.agents,
                  numeric: true,
                  sortValue: (r) => Number(r.AgentsUsed30d),
                },
                {
                  key: 'Interactions30d',
                  label: t.usage.cols.interactions,
                  numeric: true,
                  render: (r) => count(r.Interactions30d),
                  sortValue: (r) => Number(r.Interactions30d),
                },
                {
                  key: 'People30d',
                  label: t.usage.cols.people,
                  numeric: true,
                  sortValue: (r) => Number(r.People30d),
                },
                {
                  key: 'Conversations30d',
                  label: t.usage.cols.conversations,
                  numeric: true,
                  sortValue: (r) => Number(r.Conversations30d),
                },
                {
                  key: 'InteractionsTotal',
                  label: t.usage.cols.total,
                  numeric: true,
                  render: (r) => count(r.InteractionsTotal),
                  sortValue: (r) => Number(r.InteractionsTotal),
                },
                {
                  key: 'LastActivity',
                  label: t.usage.cols.last,
                  render: (r) => dayShort(r.LastActivity),
                },
                {
                  key: 'EstimatedCreditsMtd',
                  label: t.usage.cols.estimate,
                  numeric: true,
                  render: (r) =>
                    r.EstimatedCreditsMtd == null ? '—' : `≈ ${count(r.EstimatedCreditsMtd)}`,
                  sortValue: (r) =>
                    r.EstimatedCreditsMtd == null ? null : Number(r.EstimatedCreditsMtd),
                },
              ]}
            />
          )}
          <p className="note">{t.usage.estimateNote}</p>
        </section>

        <section className="card wide">
          <div className="card-head">
            <div>
              <h3>{t.usage.agentTitle}</h3>
              <p className="sub">{t.usage.agentSub(pickedRow ? envLabel(pickedRow) : '')}</p>
            </div>
            {pickedEnv === null ? null : (
              <button type="button" className="table-toggle" onClick={() => setPickedEnv(null)}>
                {t.usage.showAll}
              </button>
            )}
          </div>
          {agentActivity.isLoading ? (
            <Loading />
          ) : (
            <DataTable
              rows={agentActivityRows}
              empty={t.usage.empty}
              columns={[
                {
                  key: 'AgentName',
                  label: t.usage.cols.agent,
                  render: (r) => (
                    <>
                      {r.AgentName}
                      {r.InInventory || r.AgentKind === 'declarative' ? null : (
                        <span className="muted"> · {t.usage.notInInventory}</span>
                      )}
                    </>
                  ),
                },
                {
                  key: 'EnvironmentName',
                  label: t.usage.cols.environment,
                  render: (r) => envLabel(r),
                },
                {
                  key: 'Interactions30d',
                  label: t.usage.cols.interactions,
                  numeric: true,
                  render: (r) => count(r.Interactions30d),
                  sortValue: (r) => Number(r.Interactions30d),
                },
                {
                  key: 'People30d',
                  label: t.usage.cols.people,
                  numeric: true,
                  sortValue: (r) => Number(r.People30d),
                },
                {
                  key: 'Conversations30d',
                  label: t.usage.cols.conversations,
                  numeric: true,
                  sortValue: (r) => Number(r.Conversations30d),
                },
                {
                  key: 'InteractionsTotal',
                  label: t.usage.cols.total,
                  numeric: true,
                  render: (r) => count(r.InteractionsTotal),
                  sortValue: (r) => Number(r.InteractionsTotal),
                },
                {
                  key: 'LastActivity',
                  label: t.usage.cols.last,
                  render: (r) => dayShort(r.LastActivity),
                },
                {
                  key: 'EstimatedCreditsMtd',
                  label: t.usage.cols.estimate,
                  numeric: true,
                  render: (r) =>
                    r.EstimatedCreditsMtd == null ? '—' : `≈ ${count(r.EstimatedCreditsMtd)}`,
                  sortValue: (r) =>
                    r.EstimatedCreditsMtd == null ? null : Number(r.EstimatedCreditsMtd),
                },
              ]}
            />
          )}
        </section>

        <section className="card wide">
          <h3>{t.environments.title}</h3>
          <p className="sub">{t.environments.sub}</p>
          {environments.isLoading ? (
            <Loading />
          ) : (
            <DataTable
              rows={envRows}
              empty={t.environments.empty}
              columns={[
                {
                  key: 'DisplayName',
                  label: t.environments.name,
                  render: (e) => e.DisplayName ?? e.EnvironmentId,
                },
                { key: 'EnvironmentType', label: t.environments.type },
                {
                  key: 'AccessStatus',
                  label: t.environments.access,
                  render: (e) => t.access[e.AccessStatus] ?? e.AccessStatus,
                },
                {
                  key: 'CustomAgents',
                  label: t.environments.custom,
                  numeric: true,
                  render: (e) => count(e.CustomAgents),
                },
                {
                  key: 'MicrosoftAgents',
                  label: t.environments.microsoft,
                  numeric: true,
                  render: (e) => count(e.MicrosoftAgents),
                },
                {
                  key: 'CustomSessions30d',
                  label: t.environments.sessions,
                  numeric: true,
                  render: (e) => count(e.CustomSessions30d),
                },
                // Per-environment credits exist only once a PPAC export is loaded; until then the
                // column would read 0 for every environment, which says "free", not "unknown".
                ...(anyEnvCredits
                  ? [
                      {
                        key: 'Credits30d' as const,
                        label: t.environments.credits,
                        numeric: true,
                        render: (e: EnvironmentRow) => compact(e.Credits30d),
                      },
                    ]
                  : []),
              ]}
            />
          )}
        </section>
      </div>
    </>
  );
}
