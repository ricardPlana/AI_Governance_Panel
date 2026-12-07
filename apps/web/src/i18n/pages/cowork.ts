import type { Dict } from '../index';

/** Strings for the Cowork page. */
const es = {
  head: {
    title: 'Copilot Cowork',
    body: (through: string) =>
      `El agente de Microsoft 365 Copilot que ejecuta tareas. Se mide por tareas (hilos de trabajo), no por aplicaciones de Office, y por eso va aparte de M365 Copilot. Datos del registro de auditoría de Purview hasta el ${through}; nunca se guarda el texto de lo que se pide.`,
  },
  tiles: {
    people: 'Personas (30 d)',
    peopleFoot: (prev: string, seatedPct: string) =>
      `antes ${prev} · ${seatedPct} de las licencias M365 Copilot`,
    tasks: 'Tareas (30 d)',
    tasksFoot: (prev: string) => `antes ${prev} · una tarea es un hilo de trabajo`,
    prompts: 'Prompts (30 d)',
    promptsFoot: (prev: string) => `antes ${prev}`,
    perPerson: 'Tareas por persona (30 d)',
    perPersonFoot: (days: string) => `${days} días-persona de uso`,
  },
  monthly: {
    title: 'Uso por mes',
    sub: 'Tareas al mes; la tabla añade personas y prompts. El mes en curso está incompleto.',
    aria: 'Tareas de Cowork por mes',
    cols: {
      month: 'Mes',
      people: 'Personas',
      tasks: 'Tareas',
      prompts: 'Prompts',
      days: 'Días-persona',
    },
    partial: 'en curso',
  },
  tools: {
    title: 'Herramientas que usa (30 d)',
    sub: 'Llamadas de Cowork a cada herramienta: búsqueda en M365, SharePoint, Outlook, scripts… Nunca se guardan sus argumentos.',
    aria: 'Llamadas por herramienta en 30 días',
    cols: { tool: 'Herramienta', calls: 'Llamadas', people: 'Personas' },
  },
  people: {
    title: 'Quién lo usa',
    sub: 'Últimos 30 días e historial completo. Una tarea es un hilo de trabajo.',
    cols: {
      person: 'Persona',
      tasks30: 'Tareas 30 d',
      prompts30: 'Prompts 30 d',
      days30: 'Días activos 30 d',
      tasksTotal: 'Tareas en total',
      last: 'Última actividad',
      licence: 'Licencia M365 Copilot',
    },
    yes: 'Sí',
    no: 'No',
    exec: 'El detalle por persona solo lo ve el rol de administración.',
  },
  credits: {
    title: 'Control de Copilot Credits',
    sub: (asOf: string) =>
      `De la API de Cost Management de Microsoft, con días completos hasta el ${asOf}. Suma todo lo que se paga con créditos: Cowork y los demás servicios.`,
    subExport: (asOf: string) =>
      `De la exportación del centro de administración (Copilot → Cost management), datos hasta el ${asOf}.`,
    status: { ok: 'Dentro del límite', warning: 'Atención', critical: 'Riesgo de bloqueo' },
    reason: {
      limitReached: (limit: string) =>
        `Se ha alcanzado el límite mensual de ${limit} créditos: la política bloquea el consumo hasta el mes que viene.`,
      limitProjected: (date: string | null, pct: string) =>
        `Al ritmo actual se alcanzará el límite mensual ${date ? `el ${date}` : 'antes de fin de mes'} (proyección: ${pct} del límite). Al llegar, la política bloquea el consumo a quien dependa de ella.`,
      limitNear: (pct: string) => `Ya se ha consumido el ${pct} del límite mensual.`,
      limitProjectedNear: (pct: string) =>
        `La proyección a fin de mes es el ${pct} del límite mensual.`,
      prepaidLow: (date: string) =>
        `El prepago se agota hacia el ${date}; a partir de ahí se paga por uso.`,
      ok: 'Sin alertas: el consumo va por debajo del límite y el prepago alcanza.',
    },
    tiles: {
      mtd: 'Consumido este mes',
      mtdFoot: (pct: string, limit: string) => `${pct} del límite de ${limit}`,
      noLimit: 'la política no fija límite mensual',
      projected: 'Proyección a fin de mes',
      projectedFoot: (pct: string) => `${pct} del límite`,
      pace: 'Ritmo diario',
      paceFoot: 'media de los últimos 14 días',
      prepaid: 'Prepago restante',
      prepaidFoot: (purchased: string, date: string | null) =>
        `de ${purchased} comprados${date ? ` · se agota hacia el ${date}` : ''}`,
      cost: 'Coste este mes',
      costFoot: (onTop: string) => `${onTop} pagados aparte del prepago`,
      noPrice: 'Sin precio',
      noPriceFoot: 'configura el precio por crédito para verlo en euros',
    },
    burnup: {
      title: 'Consumo acumulado del mes',
      sub: 'Lo consumido, la proyección al ritmo de los últimos 14 días, el mes anterior y el límite de la política.',
      aria: 'Créditos acumulados del mes frente al límite',
      actual: 'Este mes',
      forecast: 'Proyección',
      previous: 'Mes anterior',
      budget: 'Límite',
    },
    tableMonths: {
      title: 'Por mes',
      month: 'Mes',
      credits: 'Créditos',
      people: 'Personas',
      sessions: 'Sesiones',
      perSession: 'Por sesión',
      limit: '% del límite',
      source: 'Origen',
      api: 'API',
      export: 'Exportación',
    },
    funding: {
      title: 'Cómo se pagó',
      sub: 'Prepago: créditos comprados por adelantado. Exceso y pago por uso: se facturan aparte, en la suscripción de Azure de la política.',
      cols: { month: 'Mes', fundingClass: 'Tipo', credits: 'Créditos', eur: 'Euros' },
      classes: {
        prepaid: 'Prepago',
        overage: 'Exceso',
        payAsYouGo: 'Pago por uso',
        nonBillable: 'No facturable',
      } as Record<string, string>,
      unpriced: 'sin precio',
    },
    services: {
      title: 'Por servicio',
      sub: 'Qué servicio consumió los créditos. El exceso no se asigna a ningún servicio, así que esto es el reparto, no el total.',
      cols: { month: 'Mes', service: 'Servicio', credits: 'Créditos' },
      names: {
        cowork: 'Cowork',
        copilotCode: 'Copilot (código)',
        workIQ: 'Work IQ',
        m365CopilotChatAdvancedWork: 'Copilot Chat (trabajo avanzado)',
      } as Record<string, string>,
    },
    mtd: 'mes en curso',
    people: 'Créditos por persona',
    cols: {
      person: 'Persona',
      credits: 'Último mes',
      prev: 'Mes anterior',
      last30: 'Últimos 30 días',
      sessions: 'Sesiones',
      perSession: 'Por sesión',
      limit: '% de su límite',
    },
    noPerUserLimit:
      'La política no fija un límite por persona: cualquiera puede consumir hasta agotar el límite de todos.',
    spikes: {
      title: 'Picos de consumo (últimos 7 días)',
      sub: 'Días de 2.000 créditos o más que multiplican por cinco o más la media diaria de esa persona en los 28 días anteriores.',
      cols: {
        person: 'Persona',
        date: 'Día',
        credits: 'Créditos',
        baseline: 'Media diaria previa',
        times: 'Veces la media',
      },
      firstUse: 'primer uso',
      none: 'Ningún pico en los últimos 7 días.',
    },
    exec: 'El detalle por persona solo lo ve el rol de administrador.',
    none: 'Todavía no hay datos de créditos: el colector los carga cada noche.',
  },
  limits:
    'Purview no distingue las tareas programadas de las lanzadas a mano. Ese dato solo está en el informe de Cowork del centro de administración.',
  empty:
    'Todavía no se ha recogido el registro de auditoría. La primera búsqueda en Purview tarda unas horas.',
};

const en: typeof es = {
  head: {
    title: 'Copilot Cowork',
    body: (through: string) =>
      `The Microsoft 365 Copilot agent that carries out tasks. It is measured by tasks (work threads), not by Office app, so it sits apart from M365 Copilot. From the Purview audit log through ${through}; what people ask is never stored.`,
  },
  tiles: {
    people: 'People (30d)',
    peopleFoot: (prev: string, seatedPct: string) =>
      `before ${prev} · ${seatedPct} of M365 Copilot seats`,
    tasks: 'Tasks (30d)',
    tasksFoot: (prev: string) => `before ${prev} · a task is one work thread`,
    prompts: 'Prompts (30d)',
    promptsFoot: (prev: string) => `before ${prev}`,
    perPerson: 'Tasks per person (30d)',
    perPersonFoot: (days: string) => `${days} person-days of use`,
  },
  monthly: {
    title: 'Use by month',
    sub: 'Tasks per month; the table adds people and prompts. The current month is incomplete.',
    aria: 'Cowork tasks per month',
    cols: {
      month: 'Month',
      people: 'People',
      tasks: 'Tasks',
      prompts: 'Prompts',
      days: 'Person-days',
    },
    partial: 'in progress',
  },
  tools: {
    title: 'Tools it uses (30d)',
    sub: "Cowork's calls to each tool: M365 search, SharePoint, Outlook, scripts… Their arguments are never stored.",
    aria: 'Calls per tool in 30 days',
    cols: { tool: 'Tool', calls: 'Calls', people: 'People' },
  },
  people: {
    title: 'Who uses it',
    sub: 'Last 30 days and the full history. A task is one work thread.',
    cols: {
      person: 'Person',
      tasks30: 'Tasks 30d',
      prompts30: 'Prompts 30d',
      days30: 'Active days 30d',
      tasksTotal: 'Tasks in total',
      last: 'Last activity',
      licence: 'M365 Copilot licence',
    },
    yes: 'Yes',
    no: 'No',
    exec: 'Per-person detail is visible to the administrator role only.',
  },
  credits: {
    title: 'Copilot Credits control',
    sub: (asOf: string) =>
      `From Microsoft's Cost Management API, complete days through ${asOf}. Sums everything paid in credits: Cowork and the other services.`,
    subExport: (asOf: string) =>
      `From the admin center export (Copilot → Cost management), data through ${asOf}.`,
    status: { ok: 'Within the limit', warning: 'Attention', critical: 'Risk of blocking' },
    reason: {
      limitReached: (limit: string) =>
        `The monthly limit of ${limit} credits has been reached: the policy blocks consumption until next month.`,
      limitProjected: (date: string | null, pct: string) =>
        `At the current pace the monthly limit will be reached ${date ? `on ${date}` : 'before month end'} (projection: ${pct} of the limit). Once it is, the policy blocks consumption for everyone it covers.`,
      limitNear: (pct: string) => `${pct} of the monthly limit is already used.`,
      limitProjectedNear: (pct: string) =>
        `The month-end projection is ${pct} of the monthly limit.`,
      prepaidLow: (date: string) =>
        `Prepaid credit runs out around ${date}; after that, usage is billed as it goes.`,
      ok: 'No alerts: consumption is below the limit and prepaid credit covers it.',
    },
    tiles: {
      mtd: 'Used this month',
      mtdFoot: (pct: string, limit: string) => `${pct} of the ${limit} limit`,
      noLimit: 'the policy sets no monthly limit',
      projected: 'Month-end projection',
      projectedFoot: (pct: string) => `${pct} of the limit`,
      pace: 'Daily pace',
      paceFoot: 'average of the last 14 days',
      prepaid: 'Prepaid left',
      prepaidFoot: (purchased: string, date: string | null) =>
        `of ${purchased} purchased${date ? ` · runs out around ${date}` : ''}`,
      cost: 'Cost this month',
      costFoot: (onTop: string) => `${onTop} billed on top of prepaid`,
      noPrice: 'No price',
      noPriceFoot: 'configure the price per credit to see euros',
    },
    burnup: {
      title: 'Cumulative use this month',
      sub: 'Used so far, the projection at the last 14 days’ pace, last month, and the policy limit.',
      aria: 'Cumulative credits this month against the limit',
      actual: 'This month',
      forecast: 'Projection',
      previous: 'Last month',
      budget: 'Limit',
    },
    tableMonths: {
      title: 'By month',
      month: 'Month',
      credits: 'Credits',
      people: 'People',
      sessions: 'Sessions',
      perSession: 'Per session',
      limit: '% of limit',
      source: 'Source',
      api: 'API',
      export: 'Export',
    },
    funding: {
      title: 'How it was paid',
      sub: 'Prepaid: credits bought up front. Overage and pay-as-you-go: billed on top, in the policy’s Azure subscription.',
      cols: { month: 'Month', fundingClass: 'Type', credits: 'Credits', eur: 'Euros' },
      classes: {
        prepaid: 'Prepaid',
        overage: 'Overage',
        payAsYouGo: 'Pay-as-you-go',
        nonBillable: 'Non-billable',
      } as Record<string, string>,
      unpriced: 'unpriced',
    },
    services: {
      title: 'By service',
      sub: 'Which service consumed the credits. Overage is not attributed to a service, so this is the mix, not the total.',
      cols: { month: 'Month', service: 'Service', credits: 'Credits' },
      names: {
        cowork: 'Cowork',
        copilotCode: 'Copilot (code)',
        workIQ: 'Work IQ',
        m365CopilotChatAdvancedWork: 'Copilot Chat (advanced work)',
      } as Record<string, string>,
    },
    mtd: 'month to date',
    people: 'Credits per person',
    cols: {
      person: 'Person',
      credits: 'Latest month',
      prev: 'Month before',
      last30: 'Last 30 days',
      sessions: 'Sessions',
      perSession: 'Per session',
      limit: '% of their limit',
    },
    noPerUserLimit:
      'The policy sets no per-person limit: anyone can consume until everyone’s limit is used up.',
    spikes: {
      title: 'Spending spikes (last 7 days)',
      sub: 'Days of 2,000 credits or more at five times or more that person’s average day over the previous 28.',
      cols: {
        person: 'Person',
        date: 'Day',
        credits: 'Credits',
        baseline: 'Previous daily average',
        times: 'Times the average',
      },
      firstUse: 'first use',
      none: 'No spikes in the last 7 days.',
    },
    exec: 'Per-person detail is visible to the administrator role only.',
    none: 'No credit data yet: the collector loads it every night.',
  },
  limits:
    'Purview does not tell scheduled tasks from ones started by hand. Only the Cowork report in the admin center has that.',
  empty: 'The audit log has not been collected yet. The first Purview search takes a few hours.',
};

export const coworkT: Dict<typeof es> = { es, en };
