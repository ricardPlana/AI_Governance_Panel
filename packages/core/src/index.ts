export { rowKey, type RowKeyPart } from './model/rowKey.js';

export {
  createLogger,
  errorMessage,
  logger,
  type LogFields,
  type LogLevel,
  type Logger,
} from './log.js';

export {
  backoffMs,
  fetchWithRetry,
  isRateLimited,
  isRetryableStatus,
  retryAfterMs,
  withRetry,
  type RetryAttempt,
  type RetryOptions,
} from './http/retry.js';
export { HttpStatusError, isAccessRefused } from './http/status.js';

export {
  cell,
  normalizeHeader,
  parseCsv,
  resolveColumns,
  splitCsvLine,
  type CsvTable,
} from './parse/csv.js';

export {
  addUtcDays,
  advanceWatermark,
  planFetch,
  shouldIngestFile,
  shouldIngestReport,
  startOfUtcDay,
  type CollectorDescriptor,
  type CollectorState,
  type DateRange,
  type FetchPlan,
  type WatermarkKind,
} from './collector/incremental.js';

export {
  RETRY_LIMIT,
  daysWithRetries,
  exhaustedGaps,
  outstandingGaps,
  recordGap,
  resolveGap,
  type CollectorGap,
} from './collector/gaps.js';

export { COLLECTORS, type CollectorName } from './collector/registry.js';

export {
  closePool,
  ensureDatabase,
  getPool,
  query,
  sql,
  tryAppLock,
  type AppLock,
} from './db/client.js';
export { migrate, migrationVersion, splitBatches, type MigrationResult } from './db/migrate.js';
export { applyViews, listKpiViews } from './db/views.js';
export {
  conflictingOrigin,
  datasetOrigins,
  purgeData,
  recordDatasetOrigin,
  type DatasetOrigin,
  type OriginRecord,
} from './db/origin.js';

export {
  KPIS,
  KPI_NAMES,
  kpisForScope,
  type KpiDefinition,
  type KpiName,
  type KpiPage,
  type KpiScope,
} from './kpi/registry.js';
export { getKpi, type KpiQuery } from './kpi/getKpi.js';
export { dateKeyToIso, loadFxRates, toEur, type FxRate, type FxTable } from './db/fx.js';
export {
  principalKeys,
  upsertAgents,
  upsertEnvironment,
  upsertPrincipals,
  type AgentInput,
  type EnvironmentAccess,
  type EnvironmentInput,
  type PrincipalInput,
} from './db/dimensions.js';
export {
  FACT_ADOPTION,
  FACT_CONSUMPTION,
  FACT_GOVERNANCE,
  FACT_USAGE_DETAIL,
  FACT_TENANT_PRODUCT,
  FACT_LICENSE,
  FACT_CREDIT_CAPACITY,
  FACT_COPILOT_INTERACTION,
  FACT_COPILOT_TOOL,
  FACT_COPILOT_CREDIT,
  FACT_COPILOT_CREDIT_BALANCE,
  FACT_COPILOT_CREDIT_DAY,
  FACT_COPILOT_CREDIT_SESSION,
  FACT_COWORK_FOLDER_EVENT,
  FACT_COPILOT_FUNDING,
  FACT_COPILOT_SPENDING_POLICY,
  FACT_GITHUB_MEMBER,
  writeFacts,
  type ColumnSpec,
  type FactTableSpec,
  type FactValue,
} from './db/writeFacts.js';
export { readCollectorState, recordFailure, recordSuccess } from './db/collectorState.js';
export {
  insertAuditQuery,
  openAuditQueries,
  updateAuditQuery,
  type AuditQueryRow,
} from './db/auditQuery.js';

export {
  SECRETS,
  clearSecretCache,
  getSecret,
  setVaultFetch,
  tryGetSecret,
  vaultSecretName,
  type SecretName,
  type VaultFetch,
} from './auth/secrets.js';
export {
  assertTokenSeparation,
  connectGitHub,
  parseScopes,
  type FetchLike,
  type GitHubContext,
} from './auth/github.js';

export {
  connectAzure,
  connectDataverse,
  connectGraph,
  connectPowerPlatform,
  graphCredentialKind,
  dataverseEnvironmentUrls,
  odataPages,
  type TokenClient,
} from './auth/entra.js';

export {
  findLeaks,
  findLeaksInFile,
  pseudonymize,
  redactDeep,
  redactString,
  type Leak,
  type RedactOptions,
} from './testing/redact.js';
export {
  captureFixture,
  captureCsvFixture,
  captureNdjsonFixture,
  type CaptureOptions,
} from './testing/saveFixture.js';

export {
  AccountClassesConfig,
  AlertsConfig,
  BudgetsConfig,
  CAPACITY_KINDS,
  GRAINS,
  RatesConfig,
  SURFACES,
  SURFACE_KEYS,
  UNITS,
  parseConfig,
  type CapacityKind,
  type Grain,
  type Surface,
  type Unit,
} from './config/schemas.js';
