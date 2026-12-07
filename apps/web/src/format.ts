/** Presentation helpers. Nothing here computes a measure — that lives in SQL. */

/**
 * Locale per interface language. Set by LangProvider before each render.
 *
 * Grouping is forced: Spanish leaves four-digit numbers ungrouped by default, and a column mixing
 * "8880" with "12.480" reads as two different formats.
 */
const LOCALE = { es: 'es-ES', en: 'en-IE' } as const;

function formatters(locale: string) {
  return {
    eur: new Intl.NumberFormat(locale, {
      useGrouping: 'always',
      style: 'currency',
      currency: 'EUR',
      maximumFractionDigits: 0,
    }),
    eurPrecise: new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'EUR',
      useGrouping: 'always',
    }),
    compact: new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }),
    plain: new Intl.NumberFormat(locale, { useGrouping: 'always' }),
    dayShort: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }),
    monthLong: new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    monthShort: new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }),
  };
}

let current = { locale: LOCALE.es as string, f: formatters(LOCALE.es) };

export function setFormatLocale(lang: keyof typeof LOCALE): void {
  if (current.locale === LOCALE[lang]) return;
  current = { locale: LOCALE[lang], f: formatters(LOCALE[lang]) };
}

export function eur(value: number | string | null | undefined, precise = false): string {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return precise ? current.f.eurPrecise.format(n) : current.f.eur.format(n);
}

export function count(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  return Number.isFinite(n) ? current.f.plain.format(n) : '—';
}

export function compact(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  return Number.isFinite(n) ? current.f.compact.format(n) : '—';
}

/**
 * A percentage, or an em dash.
 *
 * Null means "no signal" throughout this system — an acceptance rate with no suggestions, a
 * credits-per-session with no sessions. Rendering those as 0% would be a claim the data does not
 * support, so they render as absent.
 */
export function pct(value: number | string | null | undefined, digits = 1): string {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${new Intl.NumberFormat(current.locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n)}%`;
}

/** A signed change in percent, e.g. "+9,2 %" — or an em dash when there is nothing to compare. */
export function signedPct(value: number | string | null | undefined, digits = 0): string {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${n > 0 ? '+' : ''}${pct(n, digits)}`;
}

/** A day as "24 oct" / "24 Oct", for labels where the year is obvious. */
export function dayShort(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? '—' : current.f.dayShort.format(d);
}

/** A month as "octubre de 2026" / "October 2026". */
export function monthLong(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? '—' : current.f.monthLong.format(d);
}

/** A month as "oct" / "Oct". */
export function monthShort(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? '—' : current.f.monthShort.format(d);
}

export function day(value: string | null | undefined): string {
  if (!value) return '—';
  return value.slice(0, 10);
}

export function isoDaysAgo(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Surface -> its fixed categorical slot. Colour follows the entity, never its rank. */
export const SURFACE_VAR: Readonly<Record<string, string>> = {
  GitHubCopilot: '--series-github',
  M365Copilot: '--series-m365',
  CopilotStudio: '--series-studio',
  Foundry: '--series-foundry',
};

export const SURFACE_ORDER = ['GitHubCopilot', 'M365Copilot', 'CopilotStudio', 'Foundry'] as const;

export const SURFACE_LABEL: Readonly<Record<string, string>> = {
  GitHubCopilot: 'GitHub Copilot',
  M365Copilot: 'M365 Copilot',
  CopilotStudio: 'Copilot Studio',
  Foundry: 'AI Foundry',
};
