/**
 * The tenant's own names, for the capture scripts to scrub wherever they appear.
 *
 * Field-level redaction finds people; it cannot know that a word is the organisation's name, its
 * tenant domain prefix or its GitHub enterprise slug. Those come from configuration rather than
 * from the scripts themselves, so no script carries a real tenant's names:
 *
 *   * `AIGOV_GITHUB_ORG` — every org listed;
 *   * the enterprise slug in `AIGOV_GITHUB_API_URL` (`https://api.<slug>.ghe.com`);
 *   * `AIGOV_REDACT_LITERALS` — anything else, comma-separated: the tenant's domain prefix, a
 *     short name that turns up in paths.
 *
 * Each is scrubbed as written, in lower case and capitalised. A capture with nothing to scrub
 * refuses to run: an empty list is how a tenant's name reaches a committed fixture.
 */
export function fixtureLiterals(): string[] {
  const configured = [
    ...(process.env['AIGOV_GITHUB_ORG'] ?? '').split(','),
    enterpriseSlugFromEnv() ?? '',
    ...(process.env['AIGOV_REDACT_LITERALS'] ?? '').split(','),
  ]
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (configured.length === 0) {
    throw new Error(
      'Nothing to scrub: set AIGOV_REDACT_LITERALS (and AIGOV_GITHUB_ORG) in .env before capturing a fixture.',
    );
  }

  const variants = new Set<string>();
  for (const s of configured) {
    variants.add(s);
    variants.add(s.toLowerCase());
    variants.add(s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
  }
  // Longest first, so a name is never scrubbed before a longer one that contains it.
  return [...variants].sort((a, b) => b.length - a.length);
}

/** `https://api.<slug>.ghe.com` -> `<slug>`; null for github.com or when unset. */
export function enterpriseSlugFromEnv(): string | null {
  const url = (process.env['AIGOV_GITHUB_API_URL'] ?? '').trim().replace(/\/+$/, '');
  return /^https:\/\/api\.([^.]+)\.ghe\.com$/.exec(url)?.[1] ?? null;
}
