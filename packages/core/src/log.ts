import { redactString } from './testing/redact.js';

/**
 * Structured logging.
 *
 * ESLint forbids bare `console.log` in this codebase on privacy grounds, and this is the thing it
 * forbids it in favour of. Two properties matter.
 *
 * **It scrubs identifiers on the way out.** Logs are the most over-shared artefact a system like
 * this produces — they land in Application Insights, get pasted into tickets, and are read by
 * people who were never granted `Panel.Admin`. "Do not log UPNs" is a rule someone eventually
 * breaks while debugging at 6pm; scrubbing addresses and GUIDs in the writer means breaking it
 * has no consequence. `docs/privacy.md` rule 4 is therefore enforced, not merely stated.
 *
 * **It writes one JSON object per line.** Azure Functions forwards stdout to Application Insights,
 * which parses JSON lines into queryable fields — so `Status == "failing"` is a filter rather than
 * a substring search.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogValue = string | number | boolean | null | undefined;
export type LogFields = Readonly<Record<string, LogValue>>;

const LEVELS: Readonly<Record<LogLevel, number>> = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * A fixed salt.
 *
 * Pseudonyms in logs need to be *stable* — correlating two lines about the same user is the whole
 * point of having them — but they are never joined against stored data, so they do not need to
 * match the fixture salt. A fixed value keeps log output reproducible across restarts.
 */
const LOG_SALT = 'aigov-log';

function threshold(): number {
  const configured = (process.env['AIGOV_LOG_LEVEL'] ?? 'info').toLowerCase();
  return LEVELS[configured as LogLevel] ?? LEVELS.info;
}

/** Scrub a value if it is a string; leave counts, flags and nulls alone. */
function scrub(value: LogValue): LogValue {
  return typeof value === 'string' ? redactString(value, { salt: LOG_SALT }) : value;
}

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** A logger that stamps every line with additional context. */
  child(bound: LogFields): Logger;
}

function write(level: LogLevel, message: string, fields: LogFields): void {
  if (LEVELS[level] < threshold()) return;

  const line: Record<string, LogValue> = {
    ts: new Date().toISOString(),
    level,
    msg: redactString(message, { salt: LOG_SALT }),
  };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) line[key] = scrub(value);
  }

  const stream = level === 'error' ? process.stderr : process.stdout;
  stream.write(`${JSON.stringify(line)}\n`);
}

export function createLogger(bound: LogFields = {}): Logger {
  const at =
    (level: LogLevel) =>
    (message: string, fields: LogFields = {}): void =>
      write(level, message, { ...bound, ...fields });

  return {
    debug: at('debug'),
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
    child: (extra) => createLogger({ ...bound, ...extra }),
  };
}

export const logger: Logger = createLogger();

/**
 * Turn an unknown thrown value into a loggable message.
 *
 * Stacks are deliberately omitted: they routinely contain request URLs, and a Dataverse or Graph
 * URL carries identifiers in its query string.
 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
