import { query } from './client.js';

export interface PrincipalInput {
  /** Identifier in this surface's own namespace — a GitHub login, an Entra object id, a systemuserid. */
  readonly principalId: string;
  /** An address issued by an identity provider. Cross-surface identity links on it. */
  readonly upn?: string | null;
  /**
   * An address the person typed themselves, such as a GitHub profile email. Stored apart from
   * `upn` because anyone can type a colleague's address; `vw_PersonIdentity` decides whether it is
   * strong enough to link on.
   */
  readonly claimedEmail?: string | null;
  readonly displayName?: string | null;
  readonly isPseudonymized?: boolean;
}

export interface AgentInput {
  readonly agentId: string;
  readonly name?: string | null;
  readonly environment?: string | null;
  readonly envClass?: string | null;
  /**
   * Omit when the source does not know owners (sessions, the PPAC export, Azure deployments): the
   * stored owner is kept. `null` means the source knows and there is none, and clears it.
   */
  readonly owner?: string | null;
  /** Power Platform environment id, for Copilot Studio agents found by environment discovery. */
  readonly environmentId?: string | null;
  /** Installed by Microsoft (Dataverse `ismanaged`) rather than built in the tenant. */
  readonly isManaged?: boolean | null;
  /**
   * Dataverse `schemaname` — how the Purview audit log names a Studio agent (migration 0019).
   * Omit when the source does not know it; the stored value is kept.
   */
  readonly schemaName?: string | null;
  /** Where the inventory came from. 'Azure' covers Foundry model deployments (migration 0003). */
  readonly source: 'A365' | 'Dataverse' | 'Azure';
}

/** SQL Server caps a statement at 2100 parameters; leave headroom. */
const MAX_PARAMS = 2000;

function chunked<T>(items: readonly T[], perChunk: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += perChunk) out.push(items.slice(i, i + perChunk));
  return out;
}

/**
 * Upsert principals and return their surrogate keys.
 *
 * Principals are keyed on `(SurfaceKey, PrincipalId)` because the surfaces do not share an
 * identity namespace: a GitHub login and an Entra object id are different key spaces, and nothing
 * in the source data bridges them. Resolving one human across surfaces is a separate problem,
 * reserved for `DimPrincipal.PersonKey`.
 *
 * `FirstSeenUtc` is preserved on update and `LastSeenUtc` advanced, so the dimension records how
 * long a person has been visible on a surface — which is what the §5.2 idle-seat measures lean on.
 */
export async function upsertPrincipals(
  surfaceKey: number,
  principals: readonly PrincipalInput[],
): Promise<Map<string, number>> {
  const unique = new Map(principals.map((p) => [p.principalId, p]));
  if (unique.size === 0) return new Map();

  const rows = [...unique.values()];
  for (const chunk of chunked(rows, Math.floor(MAX_PARAMS / 6))) {
    const values = chunk.map((_, i) => `(@id${i}, @upn${i}, @ce${i}, @dn${i}, @ps${i})`).join(', ');
    const params: Record<string, unknown> = {};
    chunk.forEach((p, i) => {
      params[`id${i}`] = p.principalId;
      params[`upn${i}`] = p.upn ?? null;
      params[`ce${i}`] = p.claimedEmail ?? null;
      params[`dn${i}`] = p.displayName ?? null;
      params[`ps${i}`] = p.isPseudonymized ?? false;
    });

    await query(
      `MERGE panel.DimPrincipal WITH (HOLDLOCK) AS t
       USING (VALUES ${values}) AS s (PrincipalId, Upn, ClaimedEmail, DisplayName, IsPseudonymized)
         ON t.SurfaceKey = @surfaceKey AND t.PrincipalId = s.PrincipalId
       WHEN MATCHED THEN UPDATE SET
         Upn = COALESCE(s.Upn, t.Upn),
         ClaimedEmail = COALESCE(s.ClaimedEmail, t.ClaimedEmail),
         DisplayName = COALESCE(s.DisplayName, t.DisplayName),
         IsPseudonymized = s.IsPseudonymized,
         LastSeenUtc = SYSUTCDATETIME()
       WHEN NOT MATCHED THEN
         INSERT (SurfaceKey, PrincipalId, Upn, ClaimedEmail, DisplayName, IsPseudonymized,
                 FirstSeenUtc, LastSeenUtc)
         VALUES (@surfaceKey, s.PrincipalId, s.Upn, s.ClaimedEmail, s.DisplayName, s.IsPseudonymized,
                 SYSUTCDATETIME(), SYSUTCDATETIME());`,
      { ...params, surfaceKey },
    );
  }

  return principalKeys(
    surfaceKey,
    rows.map((p) => p.principalId),
  );
}

/** Look up surrogate keys for principals already present in the dimension. */
export async function principalKeys(
  surfaceKey: number,
  principalIds: readonly string[],
): Promise<Map<string, number>> {
  const keys = new Map<string, number>();
  if (principalIds.length === 0) return keys;

  for (const chunk of chunked([...new Set(principalIds)], MAX_PARAMS - 1)) {
    const params: Record<string, unknown> = { surfaceKey };
    const placeholders = chunk.map((id, i) => {
      params[`p${i}`] = id;
      return `@p${i}`;
    });
    const rows = await query<{ PrincipalId: string; PrincipalKey: number }>(
      `SELECT PrincipalId, PrincipalKey FROM panel.DimPrincipal
       WHERE SurfaceKey = @surfaceKey AND PrincipalId IN (${placeholders.join(', ')})`,
      params,
    );
    for (const r of rows) keys.set(r.PrincipalId, r.PrincipalKey);
  }
  return keys;
}

/** Upsert agents and return their surrogate keys, keyed on `(SurfaceKey, AgentId)`. */
export async function upsertAgents(
  surfaceKey: number,
  agents: readonly AgentInput[],
): Promise<Map<string, number>> {
  const unique = new Map(agents.map((a) => [a.agentId, a]));
  if (unique.size === 0) return new Map();

  for (const chunk of chunked([...unique.values()], Math.floor(MAX_PARAMS / 10))) {
    const values = chunk
      .map(
        (_, i) =>
          `(@id${i}, @nm${i}, @env${i}, @ec${i}, @ow${i}, @ok${i}, @src${i}, @eid${i}, @mg${i}, @sn${i})`,
      )
      .join(', ');
    const params: Record<string, unknown> = { surfaceKey };
    chunk.forEach((a, i) => {
      params[`id${i}`] = a.agentId;
      params[`nm${i}`] = a.name ?? null;
      params[`env${i}`] = a.environment ?? null;
      params[`ec${i}`] = a.envClass ?? null;
      params[`ow${i}`] = a.owner ?? null;
      params[`ok${i}`] = a.owner !== undefined;
      params[`src${i}`] = a.source;
      params[`eid${i}`] = a.environmentId ?? null;
      params[`mg${i}`] = a.isManaged ?? null;
      params[`sn${i}`] = a.schemaName ?? null;
    });

    await query(
      `MERGE panel.DimAgent WITH (HOLDLOCK) AS t
       USING (VALUES ${values})
         AS s (AgentId, Name, Environment, EnvClass, Owner, OwnerKnown, Source, EnvironmentId,
               IsManaged, SchemaName)
         ON t.SurfaceKey = @surfaceKey AND t.AgentId = s.AgentId
       WHEN MATCHED THEN UPDATE SET
         Name = COALESCE(s.Name, t.Name),
         Environment = COALESCE(s.Environment, t.Environment),
         EnvClass = COALESCE(s.EnvClass, t.EnvClass),
         Owner = CASE WHEN s.OwnerKnown = 1 THEN s.Owner ELSE t.Owner END,
         EnvironmentId = COALESCE(s.EnvironmentId, t.EnvironmentId),
         IsManaged = COALESCE(s.IsManaged, t.IsManaged),
         SchemaName = COALESCE(s.SchemaName, t.SchemaName),
         LastSeenUtc = SYSUTCDATETIME()
       WHEN NOT MATCHED THEN
         INSERT (SurfaceKey, AgentId, Name, Environment, EnvClass, Owner, Source, EnvironmentId,
                 IsManaged, SchemaName, FirstSeenUtc, LastSeenUtc)
         VALUES (@surfaceKey, s.AgentId, s.Name, s.Environment, s.EnvClass, s.Owner, s.Source,
                 s.EnvironmentId, s.IsManaged, s.SchemaName, SYSUTCDATETIME(), SYSUTCDATETIME());`,
      params,
    );
  }

  const keys = new Map<string, number>();
  for (const chunk of chunked([...unique.keys()], MAX_PARAMS - 1)) {
    const params: Record<string, unknown> = { surfaceKey };
    const placeholders = chunk.map((id, i) => {
      params[`a${i}`] = id;
      return `@a${i}`;
    });
    const rows = await query<{ AgentId: string; AgentKey: number }>(
      `SELECT AgentId, AgentKey FROM panel.DimAgent
       WHERE SurfaceKey = @surfaceKey AND AgentId IN (${placeholders.join(', ')})`,
      params,
    );
    for (const r of rows) keys.set(r.AgentId, r.AgentKey);
  }
  return keys;
}

export type EnvironmentAccess = 'readable' | 'forbidden' | 'no_dataverse' | 'failed' | 'skipped';

export interface EnvironmentInput {
  readonly environmentId: string;
  readonly displayName: string | null;
  readonly type: string | null;
  readonly state: string | null;
  readonly region: string | null;
  readonly dataverseUrl: string | null;
  readonly access: EnvironmentAccess;
}

/**
 * Record a discovered Power Platform environment and whether the collector could read it.
 *
 * Written once per environment per run, after its access is known. `forbidden` is what keeps an
 * environment the collector cannot see from reading as one with no agents in it.
 */
export async function upsertEnvironment(environment: EnvironmentInput): Promise<void> {
  await query(
    `MERGE panel.DimEnvironment WITH (HOLDLOCK) AS t
     USING (SELECT @id AS EnvironmentId) AS s ON t.EnvironmentId = s.EnvironmentId
     WHEN MATCHED THEN UPDATE SET
       DisplayName = @name, EnvironmentType = @type, State = @state, Region = @region,
       DataverseUrl = @url, AccessStatus = @access, AccessCheckedUtc = SYSUTCDATETIME(),
       LastSeenUtc = SYSUTCDATETIME()
     WHEN NOT MATCHED THEN
       INSERT (EnvironmentId, DisplayName, EnvironmentType, State, Region, DataverseUrl,
               AccessStatus, AccessCheckedUtc, FirstSeenUtc, LastSeenUtc)
       VALUES (@id, @name, @type, @state, @region, @url, @access, SYSUTCDATETIME(),
               SYSUTCDATETIME(), SYSUTCDATETIME());`,
    {
      id: environment.environmentId,
      name: environment.displayName,
      type: environment.type,
      state: environment.state,
      region: environment.region,
      url: environment.dataverseUrl,
      access: environment.access,
    },
  );
}
