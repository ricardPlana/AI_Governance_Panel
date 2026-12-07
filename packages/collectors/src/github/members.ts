import { rowKey, type FactValue, type PrincipalInput } from '@aigov/core';

import { GITHUB_SURFACE_KEY, dateKeyOf } from './seats.js';
import type { OrgMember } from './types.js';

const COLLECTOR = 'github-members';

export interface ParsedMembers {
  readonly principals: PrincipalInput[];
  readonly members: {
    principalId: string;
    org: string;
    dateKey: number;
    role: 'admin' | 'member';
  }[];
}

/**
 * Turn an organization member list into Enterprise Cloud seat holders.
 *
 * Every member of an organization in the enterprise takes a GitHub Enterprise Cloud seat, whether
 * or not they also hold Copilot. Billing only reports how many seats were paid for; this is whose
 * they are. Like the Copilot seats endpoint it is a snapshot with no time filter, so the run date
 * stamps it and history is what the panel accumulates.
 *
 * Keyed on the numeric account id, exactly as `parseSeats` keys a Copilot seat holder, so the two
 * snapshots meet on one principal — which is the whole point: an Enterprise seat with no Copilot
 * seat beside it is the case this exists to find.
 *
 * @param admins account ids from `?role=admin` — organization owners, who are worth telling apart
 *   before anyone proposes removing a seat.
 */
export function parseMembers(
  members: readonly OrgMember[],
  admins: ReadonlySet<number>,
  asOf: Date,
  org: string,
): ParsedMembers {
  const dateKey = dateKeyOf(asOf);
  const principals: PrincipalInput[] = [];
  const out: ParsedMembers['members'] = [];

  for (const member of members) {
    if (member.type !== undefined && member.type !== 'User') continue;
    const principalId = String(member.id);
    principals.push({
      principalId,
      upn: null,
      displayName: member.login,
      isPseudonymized: false,
    });
    out.push({
      principalId,
      org,
      dateKey,
      role: admins.has(member.id) ? 'admin' : 'member',
    });
  }

  return { principals, members: out };
}

/** Build `panel.FactGitHubMember` rows once principal keys are known. */
export function memberFacts(
  parsed: ParsedMembers,
  principalKeys: ReadonlyMap<string, number>,
  loadedUtc: Date,
): Record<string, FactValue>[] {
  return parsed.members.map((m) => {
    const principalKey = principalKeys.get(m.principalId);
    if (principalKey === undefined) {
      throw new Error(`No PrincipalKey for GitHub principal ${m.principalId}`);
    }
    return {
      RowKey: rowKey('FactGitHubMember', 'GitHubEnterprise', m.dateKey, m.org, m.principalId),
      DateKey: m.dateKey,
      SurfaceKey: GITHUB_SURFACE_KEY,
      PrincipalKey: principalKey,
      Grain: 'principal',
      Scope: m.org,
      OrgRole: m.role,
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    };
  });
}
