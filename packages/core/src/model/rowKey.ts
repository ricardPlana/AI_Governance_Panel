import { createHash } from 'node:crypto';

/**
 * A component of a fact row's natural key.
 *
 * `null` and `undefined` are both permitted and are NOT interchangeable: a fact at
 * `Grain=tenant` has `PrincipalKey = null` deliberately, and that null is part of what
 * identifies the row.
 */
export type RowKeyPart = string | number | boolean | Date | null | undefined;

/**
 * Encode one part unambiguously.
 *
 * Two properties matter here, and both are load-bearing for idempotency:
 *
 *  1. **Type tagging** — `1` and `"1"` must not collide, or a numeric quantity and a string id
 *     with the same digits would produce the same key.
 *  2. **Length prefixing** — `["ab", "c"]` and `["a", "bc"]` must not collide. A plain separator
 *     is not enough, because any separator character can legitimately appear inside an agent
 *     name or environment name. Length prefixes make concatenation injective regardless of
 *     content, so no escaping or forbidden-character rule is needed.
 */
function encodePart(part: RowKeyPart): string {
  let tag: string;
  let value: string;

  if (part === null) {
    tag = 'n';
    value = '';
  } else if (part === undefined) {
    tag = 'u';
    value = '';
  } else if (part instanceof Date) {
    tag = 'd';
    value = part.toISOString();
  } else if (typeof part === 'number') {
    tag = 'i';
    value = String(part);
  } else if (typeof part === 'boolean') {
    tag = 'b';
    value = part ? '1' : '0';
  } else {
    tag = 's';
    value = part;
  }

  return `${tag}${value.length}:${value}`;
}

/**
 * Compute the deterministic primary key for a fact row.
 *
 * Every fact table keys on `RowKey` so that re-collecting a period is an idempotent MERGE rather
 * than a duplicate insert. This is what makes GitHub's 4-day sliding window safe to re-pull every
 * night (PLAN.md §2.1: metrics lag by up to 2-3 full UTC days, so the same day is fetched several
 * times and must converge, not accumulate).
 *
 * Pass the natural key in a fixed order — order is significant.
 *
 * @example
 * rowKey('FactConsumption', 'GitHubCopilot', '2026-08-14', 'principal', principalId, 'premium_request')
 */
export function rowKey(...parts: readonly RowKeyPart[]): string {
  const canonical = parts.map(encodePart).join('');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
