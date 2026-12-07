import { existsSync } from 'node:fs';

/**
 * Secret resolution.
 *
 * One chain, three sources, in order:
 *
 *   1. `process.env`      — how a Function App receives app settings
 *   2. a local `.env`     — how a developer works, gitignored
 *   3. Azure Key Vault    — via managed identity in production, `az login` locally
 *
 * Collector code therefore looks identical in development and production, and production holds no
 * standing secret at all: the managed identity is the credential.
 */

/** Logical secret name -> environment variable. The registry is the whole surface of secrets. */
export const SECRETS = {
  githubOrg: 'AIGOV_GITHUB_ORG',
  githubApiUrl: 'AIGOV_GITHUB_API_URL',
  githubMetricsPat: 'AIGOV_GITHUB_METRICS_PAT',
  githubBillingPat: 'AIGOV_GITHUB_BILLING_PAT',
  tenantId: 'AIGOV_TENANT_ID',
  graphClientId: 'AIGOV_GRAPH_CLIENT_ID',
  graphCertPath: 'AIGOV_GRAPH_CERT_PATH',
  graphClientSecret: 'AIGOV_GRAPH_CLIENT_SECRET',
  graphFederatedIdentityClientId: 'AIGOV_GRAPH_FEDERATED_IDENTITY_CLIENT_ID',
  azureSubscriptionId: 'AIGOV_AZURE_SUBSCRIPTION_ID',
  azureClientId: 'AIGOV_AZURE_CLIENT_ID',
  azureFoundryResourceIds: 'AIGOV_AZURE_FOUNDRY_RESOURCE_IDS',
  dataverseEnvironmentUrls: 'AIGOV_DATAVERSE_ENVIRONMENT_URLS',
  copilotCostApi: 'AIGOV_COPILOT_COST_API',
  coworkProjects: 'AIGOV_COWORK_PROJECTS',
  sqlConnection: 'AIGOV_SQL_CONNECTION',
  teamsWebhook: 'AIGOV_TEAMS_WEBHOOK',
} as const;

export type SecretName = keyof typeof SECRETS;

/** `AIGOV_GITHUB_METRICS_PAT` -> `aigov-github-metrics-pat` (Key Vault forbids underscores). */
export function vaultSecretName(envVar: string): string {
  return envVar.toLowerCase().replace(/_/g, '-');
}

export type VaultFetch = (secretName: string) => Promise<string | null>;

let cache = new Map<SecretName, string>();
let envFileLoaded = false;
let envFilePath: string | null = '.env';
let vaultFetch: VaultFetch | null = null;

/**
 * Load `.env` into `process.env` once, if present.
 *
 * Uses Node's own parser rather than shell sourcing, which mangles values containing spaces — and
 * a SQL Server connection string contains several (`User Id=sa`).
 */
function loadEnvFileOnce(): void {
  if (envFileLoaded) return;
  envFileLoaded = true;
  const path = envFilePath;
  if (path === null || !existsSync(path)) return;
  try {
    process.loadEnvFile(path);
  } catch {
    /* unreadable or malformed — fall through to the remaining sources */
  }
}

/**
 * Point the `.env` loader elsewhere, or disable it with `null`.
 *
 * The unit tier disables it. Those tests assert the *resolution order* — environment, then `.env`,
 * then Key Vault — so a developer with a populated `.env` would have real credentials answer
 * lookups the test expected to fall through. That fails on a configured machine and passes in CI,
 * which is precisely backwards: the developer sees red for a correct build, and CI sees green
 * without ever exercising the path.
 *
 * The sharper reason is that it puts real secrets in reach of the test runner. An assertion that
 * fails on a resolved value prints that value, so a live token can land in terminal output, a
 * CI log, or a pasted bug report.
 */
export function setEnvFilePath(path: string | null): void {
  envFilePath = path;
  envFileLoaded = false;
}

/** Replace the Key Vault lookup, for tests or to pin a specific vault client. */
export function setVaultFetch(fn: VaultFetch | null): void {
  vaultFetch = fn;
}

/** Drop memoized values. Tests use this; production never needs it. */
export function clearSecretCache(): void {
  cache = new Map();
  envFileLoaded = false;
}

async function resolveFromVault(envVar: string): Promise<string | null> {
  if (vaultFetch) return vaultFetch(vaultSecretName(envVar));

  const vault = process.env['AIGOV_KEYVAULT_NAME'];
  if (!vault) return null;

  // Imported lazily so that pure-local runs never pay for the Azure SDK, and so a machine with no
  // Azure credentials at all can still run the full unit test suite.
  const [{ DefaultAzureCredential }, { SecretClient }] = await Promise.all([
    import('@azure/identity'),
    import('@azure/keyvault-secrets'),
  ]);
  const client = new SecretClient(`https://${vault}.vault.azure.net`, new DefaultAzureCredential());
  try {
    const secret = await client.getSecret(vaultSecretName(envVar));
    return secret.value ?? null;
  } catch (error) {
    // Optional settings (a certificate path, a client secret) are looked up here too, so "no such
    // secret" means absent, exactly like an unset variable. Anything else — no permission, no
    // network — still fails loudly.
    if (isVaultNotFound(error)) return null;
    throw error;
  }
}

/** Key Vault's answer for a secret that does not exist (404, `SecretNotFound`). */
export function isVaultNotFound(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { statusCode, code } = error as { statusCode?: unknown; code?: unknown };
  return statusCode === 404 || code === 'SecretNotFound';
}

/** Resolve a secret, or null if no source has it. */
export async function tryGetSecret(name: SecretName): Promise<string | null> {
  const cached = cache.get(name);
  if (cached !== undefined) return cached;

  const envVar = SECRETS[name];

  loadEnvFileOnce();
  // Treat blank as absent: .env.example ships every key with an empty value, so a half-filled
  // .env would otherwise mask Key Vault and fail later with a confusing 401.
  const fromEnv = process.env[envVar]?.trim();
  if (fromEnv) {
    cache.set(name, fromEnv);
    return fromEnv;
  }

  const fromVault = (await resolveFromVault(envVar))?.trim();
  if (fromVault) {
    cache.set(name, fromVault);
    return fromVault;
  }

  return null;
}

/** Resolve a secret, throwing a message that says how to fix it. */
export async function getSecret(name: SecretName): Promise<string> {
  const value = await tryGetSecret(name);
  if (value === null) {
    throw new Error(
      `Secret "${name}" not found. Set ${SECRETS[name]} in the environment or .env, ` +
        `or add "${vaultSecretName(SECRETS[name])}" to the Key Vault named by AIGOV_KEYVAULT_NAME.`,
    );
  }
  return value;
}
