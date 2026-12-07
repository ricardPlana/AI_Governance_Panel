import { createHash } from 'node:crypto';

/**
 * Redaction for captured API payloads.
 *
 * Fixtures are taken from live production tenants, so redaction happens inside the same pipeline
 * that fetches — never "capture raw, then clean up", which would leave the real payload in shell
 * history, editor backups and the filesystem.
 *
 * Two properties matter:
 *
 * 1. **Stable pseudonyms.** The same input always maps to the same fake, so a `user_id` appearing
 *    in the seats payload and again in the usage report still joins in tests. Random redaction
 *    would produce fixtures that parse but cannot exercise any join.
 *
 * 2. **Recognisable fakes.** Every synthetic GUID starts `feedface-` and every synthetic address
 *    ends `@example.invalid`. That is what makes `findLeaks()` possible: after redaction, a
 *    randomly-generated fake GUID would be indistinguishable from a real one, so there would be
 *    no way to *prove* a fixture is clean. A fixed namespace turns the check into an assertion.
 */

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/**
 * A Teams or Copilot chat thread: `19:<id>@thread.v2`. Neither an address (`v2` is not a domain)
 * nor a GUID, so neither pattern above sees it, and audit records carry one per interaction.
 */
const TEAMS_THREAD = /19:([A-Za-z0-9_.=-]+)@(thread\.(?:v2|tacv2|skype)|unq\.gbl\.spaces)/g;

const FAKE_GUID_PREFIX = 'feedface';
const FAKE_EMAIL_DOMAIN = 'example.invalid';
const FAKE_THREAD_PREFIX = '19:redacted-';

/** Property names whose values are identifying regardless of their shape. */
const SENSITIVE_KEYS = new Set(
  [
    'login',
    'name',
    'displayName',
    'display_name',
    'userPrincipalName',
    'userprincipalname',
    'upn',
    'mail',
    'email',
    'owner',
    'ownerId',
    'createdBy',
    'agentName',
    'environmentName',
    'organization',
    'org',
    'tenantId',
    'subscriptionId',
    'resourceGroup',
    'assignee',
    // GitHub's billing usage names the repository an Actions or Copilot charge came from; a
    // private repository's name identifies the tenant and its work.
    'repositoryName',
    'repository_name',
    // GitHub's report NDJSON. `login` alone does not match `user_login`, and these files are one
    // row per person — the single most identifying payload in the project.
    'user_login',
    'actor_login',
    'assignee_login',
  ].map((k) => k.toLowerCase()),
);

/**
 * Property names whose values identify a person or tenant but arrive as **numbers**.
 *
 * `redactDeep` scrubs by property name and only ever handled strings, so a numeric `user_id`
 * passed through untouched — and `findLeaks` cannot catch it, because one integer looks like any
 * other. GitHub's reports key every row on a numeric `user_id`, so this is not a corner case.
 *
 * Pseudonyms stay stable and stay numeric, so fixtures still join on them and still parse as the
 * type the schema promises.
 */
const SENSITIVE_NUMERIC_KEYS = new Set(
  ['user_id', 'organization_id', 'enterprise_id', 'assignee_id', 'actor_id', 'id', 'node_id'].map(
    (k) => k.toLowerCase(),
  ),
);

/** A stable fake in a fixed high range, so a real id can never collide with a synthetic one. */
function fakeNumericId(value: string, salt: string): number {
  return 900_000_000 + (parseInt(digest(value, salt).slice(0, 8), 16) % 99_999_999);
}

/**
 * Internal: the exact original -> pseudonym mapping built by the collect pass.
 *
 * Separate from `literals` because the replacement differs by kind — a login becomes a fake name,
 * a numeric id becomes a fake number — and both must match what the field-level rules produce, or
 * the same person ends up with two different pseudonyms in one file.
 */
interface WalkOptions extends RedactOptions {
  readonly replacements?: ReadonlyMap<string, string>;
}

export interface RedactOptions {
  /**
   * Keeps pseudonyms stable across a capture session while differing between projects, so fakes
   * are not reversible by pre-computing hashes of common names.
   */
  readonly salt: string;
  /** Extra literals to scrub wherever they appear — org name, environment names, tenant id. */
  readonly literals?: readonly string[];
}

function digest(value: string, salt: string): string {
  return createHash('sha256').update(`${salt}${value}`).digest('hex');
}

function fakeGuid(value: string, salt: string): string {
  const h = digest(value, salt);
  return `${FAKE_GUID_PREFIX}-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}-${h.slice(12, 24)}`;
}

function fakeEmail(value: string, salt: string): string {
  return `user-${digest(value, salt).slice(0, 8)}@${FAKE_EMAIL_DOMAIN}`;
}

function fakeName(value: string, salt: string): string {
  return `redacted-${digest(value, salt).slice(0, 8)}`;
}

function fakeThread(id: string, suffix: string, salt: string): string {
  return `${FAKE_THREAD_PREFIX}${digest(id, salt).slice(0, 16)}@${suffix}`;
}

/** Scrub identifiers out of a single string, leaving surrounding text intact. */
/**
 * Pseudonymize a value that is identifying because of *where* it appeared, not what it looks like.
 *
 * `redactString` only rewrites what a pattern can find — email addresses and GUIDs. A person's
 * name matches neither, so a column the caller has explicitly declared sensitive must come through
 * here instead. Routing display names through `redactString` left fifty-one real ones in a
 * captured fixture; the tenant happened to be concealing user details at the time, so the bug sat
 * masked until concealment was switched off and the names arrived in the clear.
 *
 * Mirrors what `redactDeep` does for `SENSITIVE_KEYS`, so the same input yields the same fake in
 * both paths and fixtures still join across formats.
 */
export function pseudonymize(value: string, opts: RedactOptions): string {
  return value.includes('@')
    ? fakeEmail(value.toLowerCase(), opts.salt)
    : fakeName(value, opts.salt);
}

export function redactString(input: string, opts: RedactOptions): string {
  let out = input;

  const replacements = (opts as WalkOptions).replacements;
  if (replacements) {
    for (const [from, to] of replacements) out = out.split(from).join(to);
  } else {
    for (const literal of opts.literals ?? []) {
      if (literal.length > 0) out = out.split(literal).join(fakeName(literal, opts.salt));
    }
  }

  // Threads first: `@unq.gbl.spaces` would otherwise be taken for an address.
  out = out.replace(TEAMS_THREAD, (m, id: string, suffix: string) =>
    m.startsWith(FAKE_THREAD_PREFIX) ? m : fakeThread(id, suffix, opts.salt),
  );
  out = out.replace(EMAIL, (m) => fakeEmail(m.toLowerCase(), opts.salt));
  out = out.replace(GUID, (m) => fakeGuid(m.toLowerCase(), opts.salt));
  return out;
}

/**
 * Walk a payload, redacting sensitive values.
 *
 * Numbers are left alone: usage counts, token totals and costs are the entire point of the
 * fixture, and none of them identify a person on their own.
 */
/**
 * Gather every string we have already judged identifying, so it can be scrubbed everywhere else.
 *
 * A name does not stay in the field it was declared in. GitHub embeds the login in eight URL
 * paths per user (`.../users/octodev/followers`), so redacting `login` alone left the identifier
 * eleven times over in a fixture that passed every check — `findLeaks` scans for GUIDs and email
 * addresses, and a login in a URL path is neither.
 */
function collectSensitiveStrings(value: unknown, into: Map<string, string>, salt: string): void {
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectSensitiveStrings(item, into, salt);
    return;
  }
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const k = key.toLowerCase();
    if (SENSITIVE_KEYS.has(k) && typeof raw === 'string' && raw.length > 2) {
      into.set(raw, fakeName(raw, salt));
    } else if (
      SENSITIVE_NUMERIC_KEYS.has(k) &&
      (typeof raw === 'number' || typeof raw === 'string')
    ) {
      // Numeric ids appear inside URLs too — `/avatars/u/5551234` — and no pattern check can tell
      // one integer from another, so the only way to catch them is to know the value.
      const original = String(raw);
      if (original.length > 3) into.set(original, String(fakeNumericId(original, salt)));
    }
    collectSensitiveStrings(raw, into, salt);
  }
}

/**
 * Redact a payload.
 *
 * Two passes, and the order is the point: collect the identifying values first, then scrub the
 * whole document with them treated as literals. One pass can only clean the field it is looking
 * at, which leaves every copy of that value elsewhere in the payload untouched.
 *
 * Because both passes map through `fakeName`, a login and the URLs containing it collapse to the
 * same pseudonym, so joins across fixtures still work.
 */
export function redactDeep(value: unknown, opts: RedactOptions): unknown {
  const replacements = new Map<string, string>();
  for (const literal of opts.literals ?? []) {
    if (literal.length > 0) replacements.set(literal, fakeName(literal, opts.salt));
  }
  collectSensitiveStrings(value, replacements, opts.salt);

  // Longest first: scrubbing "octodev" before "octodevelop" would leave a mangled tail behind.
  const ordered = new Map([...replacements].sort((a, b) => b[0].length - a[0].length));
  return redactNode(value, { ...opts, replacements: ordered });
}

function redactNode(value: unknown, opts: WalkOptions): unknown {
  if (typeof value === 'string') return redactString(value, opts);
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactNode(v, opts));

  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_NUMERIC_KEYS.has(key.toLowerCase()) && typeof raw !== 'object') {
      // Numeric ids arrive as numbers in the reports and as strings elsewhere in the same payload
      // family; both are pseudonymized to the same value so cross-fixture joins survive.
      out[key] =
        typeof raw === 'number'
          ? fakeNumericId(String(raw), opts.salt)
          : String(fakeNumericId(String(raw), opts.salt));
    } else if (SENSITIVE_KEYS.has(key.toLowerCase()) && typeof raw === 'string') {
      out[key] = raw.includes('@')
        ? fakeEmail(raw.toLowerCase(), opts.salt)
        : fakeName(raw, opts.salt);
    } else if (/^(url|uri|.*_url|.*Url)$/i.test(key) && typeof raw === 'string') {
      // Report download URLs are pre-signed: the query string is a live credential.
      out[key] = redactString(raw.split('?')[0] ?? raw, opts) + '?<redacted-signature>';
    } else {
      out[key] = redactNode(raw, opts);
    }
  }
  return out;
}

export interface Leak {
  readonly kind: 'guid' | 'email' | 'thread';
  readonly value: string;
}

/** Scan one string for identifiers outside the synthetic namespaces. */
function scanString(text: string, leaks: Leak[]): void {
  for (const m of text.matchAll(TEAMS_THREAD)) {
    if (!m[0].startsWith(FAKE_THREAD_PREFIX)) leaks.push({ kind: 'thread', value: m[0] });
  }
  for (const m of text.matchAll(GUID)) {
    if (!m[0].toLowerCase().startsWith(`${FAKE_GUID_PREFIX}-`)) {
      leaks.push({ kind: 'guid', value: m[0] });
    }
  }
  for (const m of text.matchAll(EMAIL)) {
    // A thread on `unq.gbl.spaces` is reported above, not twice.
    if (m[0].toLowerCase().endsWith('@unq.gbl.spaces')) continue;
    if (!m[0].toLowerCase().endsWith(`@${FAKE_EMAIL_DOMAIN}`)) {
      leaks.push({ kind: 'email', value: m[0] });
    }
  }
}

/**
 * Find anything in a redacted payload that is not a known-synthetic identifier.
 *
 * Given a **string** (a CSV or NDJSON fixture) the whole text is scanned. Given a **structure**,
 * only values are scanned — property names are schema, not data, and scanning them produces false
 * positives on payloads that are perfectly clean. Dataverse is the concrete case: its OData
 * annotations are named things like
 * `_ownerid_value@OData.Community.Display.V1.FormattedValue`, which is structurally
 * indistinguishable from an email address.
 *
 * Used as an assertion over committed fixtures. It cannot detect a leaked *name* — a name is not
 * pattern-distinguishable from any other string — which is why `SENSITIVE_KEYS` scrubs by property
 * name as well, and why captured fixtures are still reviewed before being committed.
 */
export function findLeaks(payload: unknown): Leak[] {
  const leaks: Leak[] = [];

  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      scanString(value, leaks);
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item);
    } else if (value !== null && typeof value === 'object') {
      for (const item of Object.values(value as Record<string, unknown>)) walk(item);
    }
  };

  walk(payload);
  return leaks;
}

/**
 * Convenience for fixture assertions: parse JSON text before scanning, so OData annotation keys
 * do not register as leaks, and fall back to a raw text scan for CSV and NDJSON.
 */
export function findLeaksInFile(text: string): Leak[] {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return findLeaks(JSON.parse(text));
    } catch {
      /* NDJSON and malformed JSON fall through to a raw scan */
    }
  }
  return findLeaks(text);
}
