import sql from 'mssql';

let pool: sql.ConnectionPool | null = null;

/**
 * `Authentication=` values `mssql` maps to a real Entra mode. Anything else — including the
 * plausible-looking `Active Directory Default` and `Active Directory Managed Identity` used by
 * other drivers — is silently treated as SQL authentication, which then fails with a confusing
 * login error, or succeeds as the wrong identity if a password is also present.
 */
const SUPPORTED_AUTHENTICATION = [
  'active directory integrated',
  'active directory password',
  'ntlm',
];

/**
 * Refuse an `Authentication=` value `mssql` would silently ignore.
 *
 * Exported for tests; `connectionString()` applies it to every connection.
 */
export function assertSupportedAuthentication(cs: string): void {
  const value = /(?:^|;)\s*Authentication\s*=\s*([^;]*)/i.exec(cs)?.[1]?.trim();
  if (value === undefined || value === '') return;
  if (SUPPORTED_AUTHENTICATION.includes(value.toLowerCase())) return;
  throw new Error(
    `AIGOV_SQL_CONNECTION has Authentication=${value}, which the mssql driver does not recognise ` +
      'and would replace with SQL authentication. For a managed identity or an `az login` ' +
      'session, use Authentication=Active Directory Integrated.',
  );
}

/**
 * How long one statement may run when the connection string does not say.
 *
 * The driver's own default is 15 seconds. A Basic (5 DTU) database exceeds that on the
 * collectors' larger MERGEs, such as a first audit load of tens of thousands of interactions, and the whole
 * collector then fails over a statement that would have finished. Two minutes leaves room for that
 * and still stops a statement that is genuinely stuck.
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

/**
 * Add `Request Timeout=` to a connection string that has none. An explicit value is kept, so a
 * deployment can still set its own. Exported for tests.
 */
export function withDefaultRequestTimeout(cs: string): string {
  if (/(?:^|;)\s*Request\s*Timeout\s*=/i.test(cs)) return cs;
  return `${cs.replace(/;\s*$/, '')};Request Timeout=${DEFAULT_REQUEST_TIMEOUT_MS}`;
}

/**
 * Connection string source.
 *
 * Locally this is a plain connection string against the Docker container. The collector in Azure
 * uses its managed identity, which `mssql` spells `Authentication=Active Directory Integrated`
 * (it resolves to `DefaultAzureCredential`) — so the same code path serves both and there is no
 * standing secret to leak. The API is the exception: as SWA managed functions it has no identity
 * and signs in as the read-only `aigov_api` SQL user (infra/README.md).
 */
function connectionString(): string {
  const cs = process.env['AIGOV_SQL_CONNECTION'];
  if (!cs) {
    throw new Error(
      'AIGOV_SQL_CONNECTION is not set. Copy .env.example to .env, or run `npm run db:up` first.',
    );
  }
  assertSupportedAuthentication(cs);
  return withDefaultRequestTimeout(cs);
}

/**
 * Create the target database if it does not exist yet, by connecting to `master` first.
 *
 * Local development only. On Azure SQL the database is created by the Bicep under `infra/` — this
 * codebase never provisions cloud resources.
 */
export async function ensureDatabase(): Promise<string> {
  const cs = connectionString();
  const name = /(?:^|;)\s*(?:Database|Initial Catalog)\s*=\s*([^;]+)/i.exec(cs)?.[1]?.trim();
  if (!name || name.toLowerCase() === 'master') return name ?? 'master';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Refusing to create a database with an unsafe name: ${name}`);
  }

  // Azure SQL databases belong to infra/main.bicep, which sets their size and price. A CREATE
  // DATABASE here would make one at the server's default tier — a billable surprise — so against
  // Azure this only names the target and leaves creation to the template.
  if (/\.database\.(windows\.net|azure\.com)\b/i.test(cs)) return name;

  const masterCs = cs.replace(/((?:^|;)\s*(?:Database|Initial Catalog)\s*=\s*)[^;]+/i, '$1master');
  const masterPool = await new sql.ConnectionPool(masterCs).connect();
  try {
    // sys.databases rather than DB_ID(): on Azure SQL, DB_ID() in master does not see user
    // databases, which made this try to create one that already existed.
    await masterPool
      .request()
      .batch(
        `IF NOT EXISTS (SELECT 1 FROM sys.databases WHERE name = N'${name}') CREATE DATABASE [${name}];`,
      );
  } finally {
    await masterPool.close();
  }
  return name;
}

export async function getPool(): Promise<sql.ConnectionPool> {
  if (pool?.connected) return pool;
  pool = await new sql.ConnectionPool(connectionString()).connect();
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.close();
    pool = null;
  }
}

/** A database-wide lock held by this process until `release()`. */
export interface AppLock {
  release(): Promise<void>;
}

/**
 * Take an exclusive application lock without waiting. Returns null when someone else holds it.
 *
 * The lock is a `sp_getapplock` owned by a transaction, on a connection of its own that stays open
 * while the lock is held. Owning it by transaction rather than by session pins the connection: a
 * pooled connection left idle gets closed by the pool, and a session lock would go with it.
 *
 * If the process dies instead of releasing (a host recycled mid-run), the connection drops. SQL
 * Server then rolls the transaction back and the lock frees itself, so there is no lease to expire
 * and nothing to clean up by hand. The transaction takes no other lock and writes nothing, so
 * keeping it open costs nothing.
 */
export async function tryAppLock(resource: string): Promise<AppLock | null> {
  const lockPool = await new sql.ConnectionPool(connectionString()).connect();
  const transaction = new sql.Transaction(lockPool);
  try {
    await transaction.begin();
    const result = await new sql.Request(transaction)
      .input('resource', sql.NVarChar(255), resource)
      .query<{ granted: number }>(
        `DECLARE @r int;
         EXEC @r = sp_getapplock @Resource = @resource, @LockMode = 'Exclusive',
                                 @LockOwner = 'Transaction', @LockTimeout = 0;
         SELECT @r AS granted;`,
      );
    // 0 = granted, 1 = granted after waiting; a negative result means refused.
    if ((result.recordset[0]?.granted ?? -1) >= 0) {
      return {
        release: async () => {
          try {
            await transaction.rollback();
          } finally {
            await lockPool.close();
          }
        },
      };
    }
    await transaction.rollback();
    await lockPool.close();
    return null;
  } catch (error) {
    await lockPool.close();
    throw error;
  }
}

/** Run a parameterized query. Never interpolate values into SQL — pass them here. */
export async function query<T>(
  text: string,
  params: Readonly<Record<string, unknown>> = {},
): Promise<T[]> {
  const request = (await getPool()).request();
  for (const [name, value] of Object.entries(params)) {
    request.input(name, value ?? null);
  }
  const result = await request.query<T>(text);
  return result.recordset ?? [];
}

export { sql };
