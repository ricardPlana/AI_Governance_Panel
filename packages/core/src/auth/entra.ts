import type { TokenCredential } from '@azure/identity';

import { withRetry } from '../http/retry.js';
import { HttpStatusError } from '../http/status.js';
import { logger } from '../log.js';
import { getSecret, tryGetSecret } from './secrets.js';
import type { FetchLike } from './github.js';

/**
 * Entra-authenticated clients for Graph, Azure Resource Manager and Dataverse.
 *
 * All three differ only in the scope they request, so they share one credential story:
 *
 *  - **Graph** uses app-only auth with a **certificate**, not a client secret. A secret is a
 *    bearer string that leaks through logs, screenshots and clipboards; a certificate's private
 *    key can live in Key Vault and never be transported.
 *  - **Azure ARM**, **Dataverse** and the **Power Platform API** use `DefaultAzureCredential`, which resolves to `az login`
 *    locally and the Function App's managed identity in production — so production holds no
 *    standing credential for either.
 */

export interface TokenClient {
  /** Authenticated request against this resource. `path` may be absolute or resource-relative. */
  readonly request: (path: string, init?: RequestInit) => Promise<Response>;
  readonly baseUrl: string;
}

/**
 * A token per request, reused until shortly before it expires.
 *
 * `AzureCliCredential` — what `DefaultAzureCredential` resolves to on a laptop — starts an `az`
 * process for every `getToken` and caches nothing. Studio discovery makes hundreds of Dataverse
 * requests across dozens of environments, which without this is hundreds of process launches.
 */
function bearer(credential: TokenCredential, scope: string): () => Promise<string> {
  let cached: { token: string; refreshAt: number } | null = null;
  return async () => {
    if (cached && Date.now() < cached.refreshAt) return cached.token;
    const token = await credential.getToken(scope);
    if (!token) throw new Error(`Could not acquire a token for ${scope}.`);
    cached = { token: token.token, refreshAt: token.expiresOnTimestamp - 5 * 60_000 };
    return token.token;
  };
}

function client(
  credential: TokenCredential,
  scope: string,
  baseUrl: string,
  fetchImpl: FetchLike,
): TokenClient {
  // Graph, Dataverse and ARM all throttle with 429 + Retry-After. The token is re-acquired on each
  // attempt rather than captured once, because a long backoff can outlive its lifetime.
  const retrying = withRetry(fetchImpl, {
    onRetry: ({ attempt, delayMs, reason, status }) =>
      logger.warn('retrying Entra-authenticated request', { attempt, delayMs, reason, status }),
  });

  const token = bearer(credential, scope);
  return {
    baseUrl,
    request: async (path, init = {}) => {
      const accessToken = await token();
      return retrying(path.startsWith('http') ? path : `${baseUrl}${path}`, {
        ...init,
        headers: { ...init.headers, authorization: `Bearer ${accessToken}` },
      });
    },
  };
}

/**
 * Microsoft Graph, app-only.
 *
 * Four credential types are supported and the first one configured wins, because the right answer
 * differs between a laptop and a Function App:
 *
 *   1. **Managed identity** — nothing configured beyond the tenant. The best production answer:
 *      the Function App's identity is granted `Reports.Read.All` directly, so there is no
 *      credential to rotate, leak or expire. Prefer this in Azure.
 *   2. **Certificate** — `AIGOV_GRAPH_CERT_PATH`. Only the public half is uploaded to Entra, so
 *      the private key never has to be transported. Also the option that survives a tenant with
 *      an app-management policy banning client secrets.
 *   3. **Client secret** — `AIGOV_GRAPH_CLIENT_SECRET`. Simplest to set up, and honest about what
 *      it is: a bearer string that grants access to anyone who reads it — a log line, a
 *      screenshot, a pasted `.env`. Microsoft also caps it at 24 months. Fine for local work,
 *      where the alternative is a private key sitting in the same directory anyway.
 *
 *   4. **App registration through a managed identity** — `AIGOV_GRAPH_CLIENT_ID` is an app
 *      registration and `AIGOV_GRAPH_FEDERATED_IDENTITY_CLIENT_ID` the managed identity it trusts
 *      through a federated credential. The identity's token stands in for a secret, so nothing is
 *      stored; the Graph permissions are the app's. For when they are already consented on an app
 *      and nobody able to grant them to the identity itself is at hand.
 *
 * Switching between them changes no collector code; only which variables are set.
 */
export type GraphCredentialKind =
  'certificate' | 'secret' | 'federated' | 'managed-identity' | 'default';

export interface GraphCredentialSettings {
  readonly clientId?: string | null;
  readonly certPath?: string | null;
  readonly clientSecret?: string | null;
  readonly federatedIdentityClientId?: string | null;
}

/** Which credential a configuration selects. Pure, so the precedence is tested without a tenant. */
export function selectGraphCredential(settings: GraphCredentialSettings): GraphCredentialKind {
  const { clientId, certPath, clientSecret, federatedIdentityClientId } = settings;
  if (clientId && certPath) return 'certificate';
  if (clientId && clientSecret) return 'secret';
  if (clientId && federatedIdentityClientId) return 'federated';
  if (clientId) return 'managed-identity';
  return 'default';
}

async function graphSettings(): Promise<GraphCredentialSettings> {
  const [clientId, certPath, clientSecret, federatedIdentityClientId] = await Promise.all([
    tryGetSecret('graphClientId'),
    tryGetSecret('graphCertPath'),
    tryGetSecret('graphClientSecret'),
    tryGetSecret('graphFederatedIdentityClientId'),
  ]);
  return { clientId, certPath, clientSecret, federatedIdentityClientId };
}

export async function connectGraph(fetchImpl: FetchLike = fetch): Promise<TokenClient> {
  const tenantId = await getSecret('tenantId');
  const settings = await graphSettings();
  const { clientId, certPath, clientSecret, federatedIdentityClientId } = settings;

  const identity = await import('@azure/identity');
  let credential: TokenCredential;

  if (clientId && certPath) {
    credential = new identity.ClientCertificateCredential(tenantId, clientId, certPath);
  } else if (clientId && clientSecret) {
    credential = new identity.ClientSecretCredential(tenantId, clientId, clientSecret);
  } else if (clientId && federatedIdentityClientId) {
    // The managed identity proves itself with a token for the token-exchange audience; Entra
    // accepts it in place of the app's secret because of the federated credential on the app.
    const managedIdentity = new identity.ManagedIdentityCredential({
      clientId: federatedIdentityClientId,
    });
    credential = new identity.ClientAssertionCredential(tenantId, clientId, async () => {
      const assertion = await managedIdentity.getToken('api://AzureADTokenExchange/.default');
      if (!assertion) throw new Error('The managed identity returned no federation token.');
      return assertion.token;
    });
  } else if (clientId) {
    // A user-assigned managed identity. `DefaultAzureCredential` also covers a system-assigned one
    // when no client id is given at all.
    credential = new identity.ManagedIdentityCredential({ clientId });
  } else {
    credential = new identity.DefaultAzureCredential();
  }

  return client(
    credential,
    'https://graph.microsoft.com/.default',
    'https://graph.microsoft.com/v1.0',
    fetchImpl,
  );
}

/** Which Graph credential the current configuration selects. For `collect --check` output. */
export async function graphCredentialKind(): Promise<GraphCredentialKind> {
  return selectGraphCredential(await graphSettings());
}

/** Azure Resource Manager — Azure Monitor metrics and Cost Management. */
export async function connectAzure(fetchImpl: FetchLike = fetch): Promise<TokenClient> {
  const { DefaultAzureCredential } = await import('@azure/identity');
  return client(
    new DefaultAzureCredential(),
    'https://management.azure.com/.default',
    'https://management.azure.com',
    fetchImpl,
  );
}

let studioCredential: Promise<TokenCredential> | null = null;

/**
 * One credential for the Power Platform API and every Dataverse environment.
 *
 * `DefaultAzureCredential` resolves to the Function App's managed identity in Azure, to a service
 * principal when `AZURE_CLIENT_ID` with a secret or certificate is set, and to `az login` on a
 * laptop. Pinned to `AIGOV_TENANT_ID` when it is set, so a laptop signed in to several tenants
 * cannot discover the wrong one's environments.
 */
async function powerPlatformCredential(): Promise<TokenCredential> {
  studioCredential ??= (async () => {
    const { DefaultAzureCredential } = await import('@azure/identity');
    const tenantId = await tryGetSecret('tenantId');
    return new DefaultAzureCredential(tenantId ? { tenantId } : {});
  })();
  return studioCredential;
}

/**
 * Dataverse Web API for one environment.
 *
 * Each environment is a separate Dataverse instance with its own hostname, and the collector's
 * identity needs read access in each one — an application user with a read-only security role.
 * Without it the environment answers 401/403, which the Studio collector records as `forbidden`.
 */
export async function connectDataverse(
  environmentUrl: string,
  fetchImpl: FetchLike = fetch,
): Promise<TokenClient> {
  const base = environmentUrl.replace(/\/+$/, '');
  return client(
    await powerPlatformCredential(),
    `${base}/.default`,
    `${base}/api/data/v9.2`,
    fetchImpl,
  );
}

/**
 * The Power Platform API (`api.powerplatform.com`) — environment discovery and the tenant's
 * Copilot Credit capacity. Reads only.
 *
 * Answers to a Power Platform administrator: delegated locally, or an application registered as
 * a Power Platform management app (`pac admin application register`).
 */
export async function connectPowerPlatform(fetchImpl: FetchLike = fetch): Promise<TokenClient> {
  return client(
    await powerPlatformCredential(),
    'https://api.powerplatform.com/.default',
    'https://api.powerplatform.com',
    fetchImpl,
  );
}

/**
 * Optional: limit Studio collection to these Dataverse URLs. Unset means every environment the
 * Power Platform API reports — the normal case. Returns null when unset.
 */
export async function dataverseEnvironmentUrls(): Promise<string[] | null> {
  const raw = await tryGetSecret('dataverseEnvironmentUrls');
  if (raw === null) return null;
  const urls = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return urls.length === 0 ? null : urls;
}

/**
 * Walk an OData collection, following `@odata.nextLink`.
 *
 * Graph's Copilot usage report and Dataverse's transcript table both paginate this way, and both
 * return page sizes small enough that forgetting to follow the link silently truncates the data
 * rather than failing — which is exactly the kind of bug that surfaces as an unexplained dip in a
 * chart months later.
 *
 * `init` goes with **every** page request, not just the first: Dataverse reads `Prefer` per
 * request, so annotations asked for once would vanish from page two onwards.
 */
export async function* odataPages<T>(
  api: TokenClient,
  firstPath: string,
  init?: RequestInit,
): AsyncGenerator<T[], void, undefined> {
  let next: string | null = firstPath;

  while (next) {
    const response: Response = await api.request(next, init);
    if (!response.ok) {
      throw new HttpStatusError(
        `OData request failed (HTTP ${response.status}) for ${next}`,
        response.status,
      );
    }
    const body = (await response.json()) as { value?: T[]; '@odata.nextLink'?: string };
    yield body.value ?? [];
    next = body['@odata.nextLink'] ?? null;
  }
}
