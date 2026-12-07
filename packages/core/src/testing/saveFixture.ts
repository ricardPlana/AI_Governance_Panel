import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { findLeaks, pseudonymize, redactDeep, type RedactOptions } from './redact.js';

export interface CaptureOptions extends RedactOptions {
  /** Root of the fixtures tree. Defaults to `tests/fixtures`. */
  readonly fixturesDir?: string;
}

/**
 * Fetch a live payload and persist it, redacted, in one step.
 *
 * The redaction happens between the response and the disk write, so the raw payload never exists
 * as a file. This is deliberate and is the reason capture is a helper rather than a documented
 * two-step procedure: a procedure would eventually be performed in the wrong order.
 *
 * Refuses to write if anything survives that is not a known-synthetic identifier, so a gap in the
 * redaction rules fails loudly at capture time rather than being discovered in a public repo.
 */
export async function captureFixture<T>(
  surface: string,
  name: string,
  fetchLive: () => Promise<T>,
  opts: CaptureOptions,
): Promise<unknown> {
  const raw = await fetchLive();
  const redacted = redactDeep(raw, opts);

  const leaks = findLeaks(redacted);
  if (leaks.length > 0) {
    const sample = leaks
      .slice(0, 5)
      .map((l) => `${l.kind}: ${l.value}`)
      .join(', ');
    throw new Error(
      `Refusing to write fixture ${surface}/${name}: ${leaks.length} unredacted identifier(s) ` +
        `survived redaction (${sample}). Add a rule to redact.ts before retrying.`,
    );
  }

  const path = join(opts.fixturesDir ?? 'tests/fixtures', surface, `${name}.json`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(redacted, null, 2)}\n`, 'utf8');
  return redacted;
}

/**
 * Capture an NDJSON payload — GitHub's report downloads — under the same guarantee.
 *
 * Kept separate from `captureFixture` rather than folded in behind a format flag, because the two
 * differ in more than serialization: NDJSON is redacted row by row, and a partially-redactable
 * file must not be written at all. The leak scan runs over the assembled text, so a rule that
 * misses one row still fails the whole capture.
 */
export async function captureNdjsonFixture(
  surface: string,
  name: string,
  fetchLive: () => Promise<string>,
  opts: CaptureOptions,
): Promise<unknown[]> {
  const raw = await fetchLive();
  const rows = raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => redactDeep(JSON.parse(line), opts));

  const text = rows.map((row) => JSON.stringify(row)).join('\n');
  const leaks = findLeaks(rows);
  if (leaks.length > 0) {
    const sample = leaks
      .slice(0, 5)
      .map((l) => `${l.kind}: ${l.value}`)
      .join(', ');
    throw new Error(
      `Refusing to write fixture ${surface}/${name}: ${leaks.length} unredacted identifier(s) ` +
        `survived redaction (${sample}). Add a rule to redact.ts before retrying.`,
    );
  }

  const path = join(opts.fixturesDir ?? 'tests/fixtures', surface, `${name}.ndjson`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${text}\n`, 'utf8');
  return rows;
}

/**
 * Capture a CSV payload, redacting named columns.
 *
 * CSV has no property names to key on, so `redactDeep`'s rules cannot reach it — and the columns
 * that matter here are exactly the ones no pattern can find. An email address is detectable; a
 * display name is just a string. The caller therefore names the sensitive columns, and a header
 * that does not contain them is an error rather than a no-op, because the likeliest reason for a
 * missing column is that the report changed shape and the redaction is now pointing at nothing.
 */
export async function captureCsvFixture(
  surface: string,
  name: string,
  fetchLive: () => Promise<string>,
  sensitiveColumns: readonly string[],
  opts: CaptureOptions,
): Promise<string> {
  const raw = (await fetchLive()).replace(/^\ufeff/, '');
  const lines = raw.split('\n').filter((line) => line.trim().length > 0);
  const header = (lines[0] ?? '').split(',').map((h) => h.trim());

  const indexes = sensitiveColumns.map((column) => {
    const at = header.findIndex((h) => h.toLowerCase() === column.toLowerCase());
    if (at === -1) {
      throw new Error(
        `Refusing to write fixture ${surface}/${name}: column "${column}" is not in the header, ` +
          `so redaction would silently skip it. Header: ${header.join(', ')}`,
      );
    }
    return at;
  });

  const out = [lines[0]];
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    for (const at of indexes) {
      const value = (cells[at] ?? '').trim();
      // pseudonymize, not redactString: these columns were named precisely because no pattern
      // can recognise their contents, and redactString only rewrites what a pattern finds.
      if (value.length > 0) cells[at] = pseudonymize(value, opts);
    }
    out.push(cells.join(','));
  }

  const text = out.join('\n');
  const leaks = findLeaks(text);
  if (leaks.length > 0) {
    throw new Error(
      `Refusing to write fixture ${surface}/${name}: ${leaks.length} unredacted identifier(s) ` +
        `survived redaction. Add a rule to redact.ts before retrying.`,
    );
  }

  const path = join(opts.fixturesDir ?? 'tests/fixtures', surface, `${name}.csv`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${text}\n`, 'utf8');
  return text;
}
