import type { ReactNode } from 'react';

import { DataTable, ErrorState, Loading, PageHead } from '../components/ui';
import { SURFACE_LABEL, count, day, dayShort, eur } from '../format';
import { useT } from '../i18n';
import { agentsT } from '../i18n/pages/agents';
import { attentionT } from '../i18n/pages/attention';
import { useKpi } from '../useKpi';
import { AttentionCard, type AttentionRow } from './Summary';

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
interface ZombieRow {
  AgentId: string;
  AgentName: string | null;
  Environment: string | null;
  Owner: string | null;
  Credits30d: number;
  WastedEur30d: number;
}
interface UnownedRow {
  AgentId: string;
  AgentName: string | null;
  Environment: string | null;
  UnownedSince: string | null;
  DaysUnowned: number | null;
}
interface EnvironmentRow {
  EnvironmentId: string;
  DisplayName: string | null;
  EnvironmentType: string | null;
  AccessStatus: 'readable' | 'forbidden' | 'no_dataverse' | 'failed' | 'skipped';
  Credits30d: number | null;
}

/** Each list a queue item opens, anchored so a card on the summary lands on its section. */
function Section({
  id,
  title,
  sub,
  children,
}: {
  id: string;
  title: string;
  sub: string;
  children: ReactNode;
}): React.ReactElement {
  return (
    <section className="card wide" id={id}>
      <h3>{title}</h3>
      <p className="sub">{sub}</p>
      {children}
    </section>
  );
}

/**
 * The attention queue, in full.
 *
 * Administrator only: the lists name people and agent owners. The nav hides it from the executive
 * role as a courtesy; the API's personal-scope check is what actually refuses them.
 */
export function Attention(): React.ReactElement {
  const t = useT(attentionT);
  const ta = useT(agentsT);

  const queue = useKpi<AttentionRow>('attentionQueue');
  const reclaim = useKpi<ReclaimRow>('reclaimCandidates', { limit: 500 });
  const zombies = useKpi<ZombieRow>('zombieAgents', { limit: 200 });
  const unowned = useKpi<UnownedRow>('agentsWithoutOwner', { limit: 500 });
  const environments = useKpi<EnvironmentRow>('studioEnvironments', { limit: 500 });

  const unreadable = (environments.data?.rows ?? []).filter(
    (e) => e.AccessStatus === 'forbidden' || e.AccessStatus === 'failed',
  );

  const person = (r: ReclaimRow): ReactNode =>
    r.IsPseudonymized ? (
      <span title={t.concealed}>{r.DisplayName ?? r.PrincipalId.slice(0, 12)}</span>
    ) : (
      (r.DisplayName ?? r.Upn ?? r.ClaimedEmail ?? r.PrincipalId)
    );

  return (
    <>
      <PageHead title={t.title}>{t.intro}</PageHead>

      <div className="actions">
        {queue.isLoading ? (
          <Loading />
        ) : queue.isError ? (
          <ErrorState error={queue.error} />
        ) : (
          (queue.data?.rows ?? []).map((r) => <AttentionCard key={r.Item} row={r} />)
        )}
      </div>

      <div className="grid">
        <Section id="reclaim" title={t.sections.reclaim} sub={t.sections.reclaimSub}>
          {reclaim.isLoading ? (
            <Loading />
          ) : reclaim.isError ? (
            <ErrorState error={reclaim.error} />
          ) : (
            <DataTable
              rows={reclaim.data?.rows ?? []}
              empty={t.none}
              columns={[
                {
                  key: 'person',
                  label: t.col.person,
                  render: person,
                  sortValue: (r) => r.DisplayName ?? r.Upn ?? r.ClaimedEmail ?? r.PrincipalId,
                },
                {
                  key: 'SurfaceName',
                  label: t.col.licence,
                  render: (r) => SURFACE_LABEL[r.SurfaceName] ?? r.SurfaceName,
                },
                {
                  key: 'LastActivityDate',
                  label: t.col.lastActivity,
                  render: (r) => (r.LastActivityDate ? day(r.LastActivityDate) : t.never),
                },
                {
                  key: 'DaysSinceActivity',
                  label: t.col.daysIdle,
                  numeric: true,
                  render: (r) => count(r.DaysSinceActivity),
                },
              ]}
            />
          )}
        </Section>

        <Section id="zombies" title={t.sections.zombies} sub={t.sections.zombiesSub}>
          {zombies.isLoading ? (
            <Loading />
          ) : (
            <DataTable
              rows={zombies.data?.rows ?? []}
              empty={t.none}
              columns={[
                { key: 'AgentName', label: t.col.agent, render: (r) => r.AgentName ?? r.AgentId },
                {
                  key: 'Environment',
                  label: t.col.environment,
                  render: (r) => r.Environment ?? '—',
                },
                { key: 'Owner', label: t.col.owner, render: (r) => r.Owner ?? '—' },
                {
                  key: 'Credits30d',
                  label: t.col.credits,
                  numeric: true,
                  render: (r) => count(r.Credits30d),
                },
                {
                  key: 'WastedEur30d',
                  label: t.col.wasted,
                  numeric: true,
                  render: (r) => eur(r.WastedEur30d, true),
                },
              ]}
            />
          )}
        </Section>

        <Section id="unowned" title={t.sections.unowned} sub={t.sections.unownedSub}>
          {unowned.isLoading ? (
            <Loading />
          ) : (
            <DataTable
              rows={unowned.data?.rows ?? []}
              empty={t.none}
              columns={[
                { key: 'AgentName', label: t.col.agent, render: (r) => r.AgentName ?? r.AgentId },
                {
                  key: 'Environment',
                  label: t.col.environment,
                  render: (r) => r.Environment ?? '—',
                },
                {
                  key: 'UnownedSince',
                  label: t.col.unownedSince,
                  render: (r) => dayShort(r.UnownedSince),
                },
                {
                  key: 'DaysUnowned',
                  label: t.col.days,
                  numeric: true,
                  render: (r) => count(r.DaysUnowned),
                },
              ]}
            />
          )}
        </Section>

        <Section id="environments" title={t.sections.environments} sub={t.sections.environmentsSub}>
          {environments.isLoading ? (
            <Loading />
          ) : (
            <DataTable
              rows={unreadable}
              empty={t.none}
              columns={[
                {
                  key: 'DisplayName',
                  label: t.col.environment,
                  render: (e) => e.DisplayName ?? e.EnvironmentId,
                },
                {
                  key: 'EnvironmentType',
                  label: t.col.type,
                  render: (e) => e.EnvironmentType ?? '—',
                },
                {
                  key: 'AccessStatus',
                  label: t.col.access,
                  render: (e) => ta.access[e.AccessStatus] ?? e.AccessStatus,
                },
                {
                  key: 'Credits30d',
                  label: t.col.credits,
                  numeric: true,
                  render: (e) => count(e.Credits30d),
                },
              ]}
            />
          )}
        </Section>
      </div>
    </>
  );
}
