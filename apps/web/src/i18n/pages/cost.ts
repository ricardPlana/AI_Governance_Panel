import type { Dict } from '../index';

/** Strings for the Cost & budget page. */
const es = {
  title: 'Coste y presupuesto',
  intro:
    'Gasto total en IA de las cuatro superficies y su situación frente al presupuesto. Todas las cifras están en euros; los importes facturados prevalecen sobre los calculados.',
  tiles: {
    mtd: 'Gasto en lo que va de mes',
    allSurfaces: 'Todas las superficies',
    measuredOf: (measured: number, total: number, names: string) =>
      `${measured} de ${total} superficies con precio — ${names} sin precio en €`,
    forecast: 'Previsión a fin de mes',
    forecastFoot: 'Proyección lineal a partir de los días transcurridos',
    offBudget: 'Superficies fuera de presupuesto',
    offBudgetFoot: (measured: number, unmeasured: number) =>
      `de ${measured} medidas${unmeasured > 0 ? ` · ${unmeasured} sin precio en €` : ''}`,
  },
  costChart: {
    title: 'Coste por superficie',
    subtitle:
      'Últimos 90 días, apilado. El gasto en licencias se reparte entre los días de su mes.',
    aria: 'Coste diario de IA apilado por superficie',
  },
  budgetChart: {
    title: 'Consumo de presupuesto',
    subtitle: 'En lo que va de mes frente al presupuesto mensual configurado.',
    aria: 'Consumo de presupuesto por superficie',
    noBudgets: 'No hay presupuestos configurados. Consulta config/budgets.json.',
    noData:
      'Todavía no se han recogido datos de coste de ninguna superficie con presupuesto. Un presupuesto sin datos no es lo mismo que un presupuesto con margen.',
    notShown: 'Sin mostrar — no se han recogido datos:',
  },
  ratio: {
    title: 'Ratio de actividad IA (28 días)',
    subtitle:
      'Identidades activas sobre identidades con asiento, por superficie. Nunca se combinan: las superficies no comparten espacio de identidades.',
    empty: 'Ninguna superficie tiene todavía una instantánea de licencias.',
  },
  col: {
    date: 'Fecha',
    surface: 'Superficie',
    cost: 'Coste',
    mtd: 'Mes en curso',
    budget: 'Presupuesto',
    status: 'Estado',
    seated: 'Con asiento',
    active: 'Activas',
    activePct: '% activas',
  },
};

const en: typeof es = {
  title: 'Cost & budget',
  intro:
    'Total AI spend across the four surfaces, and how it stands against budget. All figures are euros; billed amounts take precedence over computed ones.',
  tiles: {
    mtd: 'Spend month to date',
    allSurfaces: 'All surfaces',
    measuredOf: (measured: number, total: number, names: string) =>
      `${measured} of ${total} surfaces priced — ${names} not priced in €`,
    forecast: 'Month-end forecast',
    forecastFoot: 'Linear projection from elapsed days',
    offBudget: 'Surfaces off budget',
    offBudgetFoot: (measured: number, unmeasured: number) =>
      `of ${measured} measured${unmeasured > 0 ? ` · ${unmeasured} not priced in €` : ''}`,
  },
  costChart: {
    title: 'Cost by surface',
    subtitle: 'Last 90 days, stacked. Licence spend is spread across the days of its month.',
    aria: 'Daily AI cost stacked by surface',
  },
  budgetChart: {
    title: 'Budget consumption',
    subtitle: 'Month to date against the configured monthly budget.',
    aria: 'Budget consumption by surface',
    noBudgets: 'No budgets configured. See config/budgets.json.',
    noData:
      'No cost data collected yet for any budgeted surface. A budget with no data is not the same as a budget with room left.',
    notShown: 'Not shown — no data collected:',
  },
  ratio: {
    title: 'AI-active ratio (28 days)',
    subtitle:
      'Active principals over seated principals, per surface. Never blended — the surfaces do not share an identity namespace.',
    empty: 'No surface has a licence snapshot yet.',
  },
  col: {
    date: 'Date',
    surface: 'Surface',
    cost: 'Cost',
    mtd: 'MTD',
    budget: 'Budget',
    status: 'Status',
    seated: 'Seated',
    active: 'Active',
    activePct: 'Active %',
  },
};

export const costT: Dict<typeof es> = { es, en };
