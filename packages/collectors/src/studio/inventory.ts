import { rowKey, type AgentInput, type FactValue } from '@aigov/core';

const COLLECTOR = 'studio-inventory';

/**
 * Copilot Studio agent inventory, from the Dataverse `bot` and `botcomponent` tables.
 *
 * This is the fallback inventory path that works without Agent 365 (PLAN.md §2.3), and it is what
 * makes §5.7's governance page possible: agents without an owner, and zombie agents burning
 * credits with no sessions.
 *
 * The tables carry *current state* with no history — an agent deleted yesterday simply stops
 * appearing. So every run reads the full inventory and writes a dated governance snapshot, which
 * is the only way "how long has this agent been unowned?" becomes answerable.
 */

export interface BotRecord {
  readonly botid?: string;
  readonly name?: string | null;
  readonly schemaname?: string | null;
  readonly statecode?: number | null;
  readonly createdon?: string | null;
  readonly modifiedon?: string | null;
  readonly ismanaged?: boolean | null;
  readonly _ownerid_value?: string | null;
  readonly ['_ownerid_value@OData.Community.Display.V1.FormattedValue']?: string | null;
  readonly [key: string]: unknown;
}

export interface BotComponentRecord {
  readonly botcomponentid?: string;
  readonly name?: string | null;
  readonly componenttype?: number | null;
  readonly _parentbotid_value?: string | null;
  readonly [key: string]: unknown;
}

export interface AgentInventoryEntry {
  readonly agentId: string;
  readonly name: string | null;
  /** How the Purview audit log names the agent, alongside its environment id. */
  readonly schemaName: string | null;
  readonly ownerId: string | null;
  readonly ownerName: string | null;
  readonly isActive: boolean;
  /** Installed by Microsoft as part of a managed solution, not built in the tenant. */
  readonly isManaged: boolean;
  readonly componentCount: number;
}

/** The environment an inventory was read from, as discovered from the Power Platform API. */
export interface InventoryEnvironment {
  readonly environmentId: string;
  readonly displayName: string | null;
  readonly envClass: string | null;
}

/** Fields requested from `bots`. No conversational data lives in this table. */
export const BOT_SELECT = [
  'botid',
  'name',
  'schemaname',
  'statecode',
  'createdon',
  'modifiedon',
  'ismanaged',
  '_ownerid_value',
] as const;

/**
 * `Prefer` value that makes Dataverse return `_ownerid_value`'s display name alongside the id.
 * Annotations are opt-in per request; the formatted value is the only source of the name.
 */
export const BOT_OWNER_ANNOTATION =
  'odata.include-annotations="OData.Community.Display.V1.FormattedValue"';

export const BOT_COMPONENT_SELECT = [
  'botcomponentid',
  'name',
  'componenttype',
  '_parentbotid_value',
] as const;

/**
 * Merge bots with their component counts.
 *
 * `statecode` 0 is active and 1 is inactive in Dataverse. An inactive agent still counts as
 * inventory — an unowned disabled agent is exactly the kind of thing a governance review wants to
 * see, and dropping it here would make it invisible rather than resolved.
 */
export function parseInventory(
  bots: readonly BotRecord[],
  components: readonly BotComponentRecord[],
): AgentInventoryEntry[] {
  const componentCounts = new Map<string, number>();
  for (const component of components) {
    const parent = component._parentbotid_value;
    if (typeof parent !== 'string' || parent.length === 0) continue;
    componentCounts.set(parent, (componentCounts.get(parent) ?? 0) + 1);
  }

  const entries: AgentInventoryEntry[] = [];

  for (const bot of bots) {
    const agentId = bot.botid;
    if (!agentId) continue;

    const ownerId = typeof bot._ownerid_value === 'string' ? bot._ownerid_value : null;
    const formatted = bot['_ownerid_value@OData.Community.Display.V1.FormattedValue'];

    entries.push({
      agentId,
      name: bot.name ?? bot.schemaname ?? null,
      schemaName: bot.schemaname ?? null,
      ownerId: ownerId && ownerId.length > 0 ? ownerId : null,
      ownerName: typeof formatted === 'string' && formatted.length > 0 ? formatted : null,
      isActive: bot.statecode === 0 || bot.statecode === null || bot.statecode === undefined,
      isManaged: bot.ismanaged === true,
      componentCount: componentCounts.get(agentId) ?? 0,
    });
  }

  return entries;
}

export function agentsFromInventory(
  entries: readonly AgentInventoryEntry[],
  environment: InventoryEnvironment,
): AgentInput[] {
  return entries.map((entry) => ({
    agentId: entry.agentId,
    name: entry.name,
    environment: environment.displayName,
    environmentId: environment.environmentId,
    envClass: environment.envClass,
    owner: entry.ownerName,
    isManaged: entry.isManaged,
    schemaName: entry.schemaName,
    source: 'Dataverse' as const,
  }));
}

/**
 * Build a dated `panel.FactGovernance` snapshot.
 *
 * **Microsoft-installed agents are left out.** Dynamics 365 and similar solutions install hundreds
 * of agents into tenant environments — the large majority of bot rows on a real tenant. They are
 * Microsoft's to maintain and nobody in the organization can give them an owner, so a snapshot of
 * them would bury every actionable "unowned agent" under ones no one can act on. They remain in
 * `DimAgent`, flagged `IsManaged`, and their sessions are still counted.
 *
 * `EnvClass` comes from the Power Platform environment type, which the platform sets — not from a
 * naming convention. Null when the type is unknown.
 *
 * `RiskScore` is null — it is reserved for the Blast Radius Analyzer integration (PLAN.md §4) and
 * a placeholder number would be read as a measurement.
 */
/**
 * Whether someone answers for the agent.
 *
 * Dataverse fills `ownerid` on every row, so its presence proves nothing: an agent nobody claimed
 * is owned by the built-in `SYSTEM` user, which is a platform account and not a person.
 */
function hasAccountableOwner(entry: AgentInventoryEntry): boolean {
  return entry.ownerId !== null && entry.ownerName?.trim().toUpperCase() !== 'SYSTEM';
}

export function governanceFacts(
  entries: readonly AgentInventoryEntry[],
  agentKeys: ReadonlyMap<string, number>,
  asOf: Date,
  loadedUtc: Date,
  envClass: string | null = null,
): Record<string, FactValue>[] {
  const dateKey =
    asOf.getUTCFullYear() * 10_000 + (asOf.getUTCMonth() + 1) * 100 + asOf.getUTCDate();

  const facts: Record<string, FactValue>[] = [];

  for (const entry of entries) {
    if (entry.isManaged) continue;
    const agentKey = agentKeys.get(entry.agentId);
    if (agentKey === undefined) continue;

    facts.push({
      RowKey: rowKey('FactGovernance', 'CopilotStudio', dateKey, entry.agentId),
      DateKey: dateKey,
      AgentKey: agentKey,
      OwnerPresent: hasAccountableOwner(entry),
      EnvClass: envClass,
      RiskScore: null,
      Collector: COLLECTOR,
      LoadedUtc: loadedUtc,
    });
  }

  return facts;
}
