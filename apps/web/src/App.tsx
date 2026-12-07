import { useQuery } from '@tanstack/react-query';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';

import { fetchCatalogue, fetchMe, type DatasetInfo } from './api';
import { ErrorState, Loading } from './components/ui';
import { LANGS, useLang, useT } from './i18n';
import { common } from './i18n/common';
import { Agents } from './pages/Agents';
import { Attention } from './pages/Attention';
import { Clients } from './pages/Clients';
import { Cost } from './pages/Cost';
import { Cowork } from './pages/Cowork';
import { Foundry } from './pages/Foundry';
import { GitHub } from './pages/GitHub';
import { Health } from './pages/Health';
import { Licenses } from './pages/Licenses';
import { M365 } from './pages/M365';
import { Summary } from './pages/Summary';
import { useAnyFetching } from './useKpi';

/**
 * Say plainly when the numbers are invented.
 *
 * The seed runs the real collectors and the real fact builders, so a seeded row is
 * indistinguishable from a collected one in the database. It must not also be indistinguishable
 * on screen — a screenshot of a rehearsal circulating as a real figure is the whole risk.
 */
function DatasetBanner({ dataset }: { dataset?: DatasetInfo }): React.ReactElement | null {
  const t = useT(common).app;
  if (!dataset || dataset.origins.length === 0) return null;
  if (!dataset.isSynthetic) return null;

  return (
    <div className="banner" role="status" data-mixed={dataset.isMixed ? 'true' : 'false'}>
      <strong>{dataset.isMixed ? t.mixed : t.synthetic}</strong>
      {dataset.isMixed ? t.mixedBody : t.syntheticBody}
    </div>
  );
}

type NavKey = keyof (typeof common.es)['nav'];

interface Entry {
  readonly path: string;
  readonly label: NavKey;
  /** KPI pages the entry draws on; shown when the caller may read any of them. */
  readonly pages: readonly string[];
  readonly adminOnly?: boolean;
  readonly group?: NavKey;
  /**
   * The product a page belongs to. Its series colour marks the entry in the menu and becomes the
   * page's accent, so a reader knows which product they are looking at before reading a word.
   */
  readonly product?: 'github' | 'm365' | 'cowork' | 'studio' | 'foundry';
  /** The page has screens of its own below its path (`/clients/quality`). */
  readonly nested?: boolean;
}

/**
 * Navigation by product, then what cuts across products.
 *
 * People look for "what is GitHub costing us" or "who uses Cowork", product first. A menu by
 * question (cost, adoption, people) scattered one product over four pages, so finding one
 * product's consumption meant knowing which tab of which page held it. Every product page now
 * answers the same questions in the same order.
 *
 * Each entry still declares the KPI pages it reads, so an entry whose measures the role cannot see
 * is never shown.
 */
const NAV: readonly Entry[] = [
  { path: '/summary', label: 'summary', pages: ['overview'] },
  { path: '/github', label: 'github', pages: ['github'], group: 'products', product: 'github' },
  { path: '/m365', label: 'm365', pages: ['m365'], group: 'products', product: 'm365' },
  { path: '/cowork', label: 'cowork', pages: ['cowork'], group: 'products', product: 'cowork' },
  {
    path: '/studio',
    label: 'studio',
    pages: ['studio', 'governance'],
    group: 'products',
    product: 'studio',
  },
  { path: '/foundry', label: 'foundry', pages: ['foundry'], group: 'products', product: 'foundry' },
  { path: '/people', label: 'people', pages: ['license'], group: 'manage' },
  { path: '/cost', label: 'cost', pages: ['overview'], group: 'manage' },
  { path: '/clients', label: 'clients', pages: ['clients'], group: 'manage', nested: true },
  { path: '/attention', label: 'attention', pages: ['overview'], adminOnly: true, group: 'manage' },
  { path: '/health', label: 'health', pages: ['ops'], group: 'system' },
];

/** Paths from before each reorganisation, so bookmarks keep working. */
const LEGACY: Readonly<Record<string, string>> = {
  '/overview': '/summary',
  '/licenses': '/people',
  '/adoption': '/github',
  '/adoption/github': '/github',
  '/adoption/m365': '/m365',
  '/adoption/foundry': '/foundry',
  '/agents': '/studio',
  '/governance': '/studio',
  '/ops': '/health',
};

function LangSwitch(): React.ReactElement {
  const { lang, setLang } = useLang();
  const t = useT(common).app;
  return (
    <div className="lang" role="group" aria-label={t.language}>
      {LANGS.map((l) => (
        <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

export function App(): React.ReactElement {
  const t = useT(common);
  const catalogue = useQuery({ queryKey: ['catalogue'], queryFn: fetchCatalogue });
  const me = useQuery({ queryKey: ['me'], queryFn: fetchMe });
  const location = useLocation();

  if (catalogue.isLoading) return <Loading />;
  if (catalogue.isError) return <ErrorState error={catalogue.error} />;

  // Nav is built from what the API says this caller may read, so an Exec is never shown a page
  // that would 403. This is a courtesy, not the control — the API refuses regardless.
  const visiblePages = new Set(catalogue.data?.kpis.map((k) => k.page) ?? []);
  const isAdmin = catalogue.data?.access === 'full';
  const nav = NAV.filter(
    (e) => (!e.adminOnly || isAdmin) && e.pages.some((p) => visiblePages.has(p)),
  );
  const home = nav[0]?.path ?? '/summary';

  const element = (path: string): React.ReactElement => {
    switch (path) {
      case '/summary':
        return <Summary isAdmin={isAdmin} />;
      case '/github':
        return <GitHub isAdmin={isAdmin} />;
      case '/m365':
        return <M365 />;
      case '/cowork':
        return <Cowork isAdmin={isAdmin} />;
      case '/studio':
        return <Agents isAdmin={isAdmin} />;
      case '/foundry':
        return <Foundry />;
      case '/attention':
        return <Attention />;
      case '/cost':
        return <Cost />;
      case '/clients':
        return <Clients isAdmin={isAdmin} />;
      case '/people':
        return <Licenses />;
      case '/health':
        return <Health />;
      default:
        return <Navigate to={home} replace />;
    }
  };

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        {t.skip}
      </a>
      <TopProgress />
      <nav className="nav" aria-label={t.app.title}>
        <h1>{t.app.title}</h1>
        <p className="who">
          {isAdmin ? t.app.admin : t.app.exec}
          {me.data?.userDetails ? ` · ${me.data.userDetails}` : ''}
        </p>
        {nav.map((e, i) => (
          <div key={e.path}>
            {e.group && e.group !== nav[i - 1]?.group ? (
              <div className="nav-group">{t.nav[e.group]}</div>
            ) : null}
            <NavLink to={e.path}>
              {e.product ? (
                <span className="nav-dot" data-product={e.product} aria-hidden="true" />
              ) : null}
              {t.nav[e.label]}
            </NavLink>
          </div>
        ))}
        <LangSwitch />
      </nav>

      <main
        id="main"
        tabIndex={-1}
        className="main"
        data-product={NAV.find((e) => location.pathname.startsWith(e.path))?.product}
      >
        <DatasetBanner dataset={catalogue.data?.dataset} />
        <Routes>
          <Route path="/" element={<Navigate to={home} replace />} />
          {nav.map((e) => (
            <Route
              key={e.path}
              path={e.nested ? `${e.path}/*` : e.path}
              element={element(e.path)}
            />
          ))}
          {Object.entries(LEGACY).map(([from, to]) => (
            <Route key={from} path={from} element={<Navigate to={to} replace />} />
          ))}
          <Route path="*" element={<Navigate to={home} replace />} />
        </Routes>
      </main>
    </div>
  );
}

/**
 * A thin bar across the top while any request is in flight. Sections each show their own spinner;
 * this says "still working" for the whole page at once, including a refresh of data already shown.
 */
function TopProgress(): React.ReactElement | null {
  const busy = useAnyFetching();
  const label = useT(common).state.loading;
  return busy ? <div className="top-progress" role="progressbar" aria-label={label} /> : null;
}
