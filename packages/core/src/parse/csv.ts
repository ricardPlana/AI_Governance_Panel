/**
 * CSV parsing shared by the collectors that ingest exports rather than call an API — GitHub's
 * premium-request export and the Graph v1.0 usage reports, which return CSV rather than JSON.
 *
 * Deliberately small: no streaming, no type inference, no dialect detection. These files are tens
 * of thousands of rows at most, and every value is handed to a parser that knows what it expects.
 */

/** Split one line, honouring double-quoted fields containing commas and escaped quotes. */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(field);
      field = '';
    } else {
      field += ch;
    }
  }
  out.push(field);
  return out.map((f) => f.trim());
}

/** Lower-case and strip everything that is not alphanumeric, so header spellings can be matched. */
export function normalizeHeader(header: string): string {
  return (
    header
      .toLowerCase()
      // Excel and several Microsoft exports write a UTF-8 BOM, which would otherwise make the first
      // header unmatchable — and only the first, which is a memorable afternoon to debug.
      .replace(/^\uFEFF/, '')
      .replace(/[^a-z0-9]/g, '')
  );
}

export interface CsvTable {
  readonly headers: readonly string[];
  /** Header index by normalized name. */
  readonly index: ReadonlyMap<string, number>;
  readonly rows: readonly (readonly string[])[];
}

export function parseCsv(text: string): CsvTable {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const headerLine = lines[0];
  if (!headerLine) throw new Error('CSV is empty.');

  const headers = splitCsvLine(headerLine);
  const index = new Map<string, number>();
  headers.forEach((h, i) => {
    const key = normalizeHeader(h);
    // First spelling wins, so a duplicated column cannot silently shadow the one already mapped.
    if (!index.has(key)) index.set(key, i);
  });

  return { headers, index, rows: lines.slice(1).map(splitCsvLine) };
}

/**
 * Resolve logical column names against a table, accepting several spellings each.
 *
 * Microsoft and GitHub both rename export columns without notice, so matching is tolerant — but a
 * required column that cannot be found throws, naming what was missing and what was seen. Silently
 * returning zeroes would look like a genuine drop in usage.
 */
export function resolveColumns(
  table: CsvTable,
  aliases: Readonly<Record<string, readonly string[]>>,
  required: readonly string[] = [],
): Record<string, number> {
  const mapped: Record<string, number> = {};

  for (const [logical, spellings] of Object.entries(aliases)) {
    for (const spelling of spellings) {
      const at = table.index.get(normalizeHeader(spelling));
      if (at !== undefined) {
        mapped[logical] = at;
        break;
      }
    }
  }

  const missing = required.filter((r) => mapped[r] === undefined);
  if (missing.length > 0) {
    throw new Error(
      `CSV is missing required column(s): ${missing.join(', ')}. ` +
        `Saw headers: ${table.headers.join(', ')}. The export format has probably changed — ` +
        `add the new spelling to the alias table.`,
    );
  }
  return mapped;
}

/** Read a cell by logical column name, or null when absent or blank. */
export function cell(
  row: readonly string[],
  columns: Readonly<Record<string, number>>,
  logical: string,
): string | null {
  const at = columns[logical];
  if (at === undefined) return null;
  const value = row[at]?.trim();
  return value ? value : null;
}
