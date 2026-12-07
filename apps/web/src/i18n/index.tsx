import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { setFormatLocale } from '../format';

/**
 * Two languages, Spanish first.
 *
 * Dictionaries are plain typed objects rather than a library: every page owns one `{ es, en }`
 * pair, and `en` is declared as `typeof es`, so a key missing from either language fails the
 * typecheck instead of rendering as a raw key. Strings that take values are functions, which keeps
 * plurals and word order in the hands of each language.
 */

export type Lang = 'es' | 'en';

export const LANGS: readonly Lang[] = ['es', 'en'];

/** A dictionary in both languages, with English bound to the Spanish shape. */
export interface Dict<T> {
  readonly es: T;
  readonly en: T;
}

const STORAGE_KEY = 'aigov.lang';

function initialLang(): Lang {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === 'es' || stored === 'en') return stored;
  } catch {
    // Storage can be blocked; the default stands.
  }
  return 'es';
}

const LangContext = createContext<{ lang: Lang; setLang: (lang: Lang) => void }>({
  lang: 'es',
  setLang: () => undefined,
});

export function LangProvider({ children }: { children: ReactNode }): ReactNode {
  const [lang, setLangState] = useState<Lang>(initialLang);

  // Formatters are set before children render, so the first paint already uses the right locale.
  setFormatLocale(lang);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const value = useMemo(
    () => ({
      lang,
      setLang: (next: Lang) => {
        setLangState(next);
        try {
          window.localStorage.setItem(STORAGE_KEY, next);
        } catch {
          // Not remembered this time; still switched.
        }
      },
    }),
    [lang],
  );

  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useLang(): { lang: Lang; setLang: (lang: Lang) => void } {
  return useContext(LangContext);
}

/** The current language's half of a dictionary. */
export function useT<T>(dict: Dict<T>): T {
  return dict[useLang().lang];
}
