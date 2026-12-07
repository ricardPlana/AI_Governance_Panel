import type { Dict } from '../index';

/** Strings for the Microsoft 365 Copilot page. Application names are product names and stay. */
const es = {
  anyApp: 'Cualquier aplicación',
  head: {
    title: 'Microsoft 365 Copilot',
    body: 'Adopción en las aplicaciones de Office. El origen es un agregado móvil de 28 días que se republica a diario, así que las cifras describen el periodo que termina en la fecha del informe; no son un solo día.',
  },
  tiles: {
    licensed: 'Usuarios con licencia',
    reportOf: (date: string) => `Informe del ${date}`,
    active: 'Usuarios activos',
    activeFoot: 'Cualquier superficie de Copilot en el periodo',
    peak: 'Pico de usuarios diarios',
    peakFoot: 'Día de más actividad en el periodo de la tendencia',
    appsInUse: 'Aplicaciones en uso real',
    appsOf: (n: string) => `de ${n} que cubre la licencia`,
    prompts: 'Prompts por usuario activo',
    notMeasured: 'Sin medir',
    promptsNone: 'Graph no publica volumen por usuario para M365',
    promptsTotal: (n: string) => `${n} prompts en total`,
    pseudonymous: 'Usuarios seudonimizados',
    pseudonymousFoot: 'Este tenant oculta los datos de usuario; el uso no se ve afectado',
  },
  reach: {
    title: 'Alcance por aplicación',
    subtitle:
      'Usuarios que usaron cada aplicación al menos una vez en el periodo del informe. Las instantáneas se solapan, así que no deben sumarse.',
    aria: 'Usuarios activos de Copilot por aplicación de Office',
  },
  cohort: {
    title: 'Cohorte de hábito',
    subtitle:
      'En cuántas de las últimas cuatro instantáneas semanales estuvo activo cada usuario con licencia.',
    aria: 'Usuarios por número de semanas activas de las últimas cuatro',
    weeksOf4: (n: number) => `${n} de 4`,
    weeksActive: 'Semanas activas',
  },
  trend: {
    title: 'Adopción a lo largo del tiempo',
    subtitle:
      'Usuarios activos diarios por aplicación, según el informe de tendencia. Se corta donde un día no se publicó: son datos ausentes, no un cero.',
    empty: 'Todavía no se ha publicado ninguna tendencia.',
    aria: 'Usuarios activos diarios de Microsoft 365 Copilot por aplicación',
  },
  unused: {
    title: 'Con licencia pero sin uso, por aplicación',
    used: 'Usado al menos una vez',
    bodyA: ' cuenta a cualquiera que usara la aplicación en el periodo del informe; ',
    peak: 'pico en un día',
    bodyB:
      ' es el día de más actividad. Difieren mucho y ambos son reales —Copilot en Word llegó a 34 personas en el periodo y a una el último día—, así que ninguno se llama simplemente «activo». Microsoft no publica volumen para esta superficie, solo si alguien usó una aplicación en un día, así que todo esto es amplitud, no profundidad.',
    empty: 'Todavía no se ha publicado el desglose por aplicación.',
  },
  perUser: {
    title: 'Aplicaciones que usa cada persona',
    body: 'Despliega una persona para ver qué aplicaciones de Copilot ha usado y cuándo. La recencia es la única medida por usuario que Graph publica para Microsoft 365: no hay cifra de prompts, tokens ni créditos detrás.',
    filter: 'Filtrar por aplicación',
    all: 'Todas las aplicaciones',
    pseudonymous: (id: string) => `${id}… (seudonimizado)`,
    person: 'Persona',
    appsUsed: 'Aplicaciones usadas',
    lastActive: 'Última actividad',
    empty: 'No hay actividad de aplicaciones registrada.',
  },
  cols: {
    app: 'Aplicación',
    activeUsers: 'Usuarios activos',
    users: 'Usuarios',
    licensed: 'Con licencia',
    usedOnce: 'Usado al menos una vez',
    reach: 'Alcance',
    neverUsed: 'Nunca usado',
    peak: 'Pico en un día',
  },
};

const en: typeof es = {
  anyApp: 'Any application',
  head: {
    title: 'Microsoft 365 Copilot',
    body: 'Adoption across the Office applications. The source is a rolling 28-day aggregate republished daily, so figures describe the window ending on the report date — they are not a single day.',
  },
  tiles: {
    licensed: 'Licensed users',
    reportOf: (date: string) => `Report of ${date}`,
    active: 'Active users',
    activeFoot: 'Any Copilot surface in the window',
    peak: 'Peak daily users',
    peakFoot: 'Busiest single day in the trend window',
    appsInUse: 'Applications in real use',
    appsOf: (n: string) => `of ${n} the licence covers`,
    prompts: 'Prompts per active user',
    notMeasured: 'Not measured',
    promptsNone: 'Graph publishes no per-user volume for M365',
    promptsTotal: (n: string) => `${n} prompts total`,
    pseudonymous: 'Pseudonymous users',
    pseudonymousFoot: 'This tenant conceals user details; usage is unaffected',
  },
  reach: {
    title: 'Reach by application',
    subtitle:
      'Users who touched each application at least once in the report window. Snapshots overlap, so they must not be summed.',
    aria: 'Active Copilot users by Office application',
  },
  cohort: {
    title: 'Habit cohort',
    subtitle: 'How many of the last four weekly snapshots each licensed user was active in.',
    aria: 'Users by number of weeks active out of the last four',
    weeksOf4: (n: number) => `${n} of 4`,
    weeksActive: 'Weeks active',
  },
  trend: {
    title: 'Adoption over time',
    subtitle:
      'Daily active users per application, from the trend report. Breaks where a day was not published — that is absent data, not a zero.',
    empty: 'No trend published yet.',
    aria: 'Daily active Microsoft 365 Copilot users per application',
  },
  unused: {
    title: 'Licensed but unused, per application',
    used: 'Used at least once',
    bodyA: ' counts anyone who touched the application in the report window; ',
    peak: 'peak in a day',
    bodyB:
      ' is the busiest single day. They differ by a lot and both are real — Word Copilot reached 34 people over the window and one on the latest day — so neither is called simply “active”. Microsoft publishes no volume for this surface, only whether someone used an application on a day, so all of this is breadth rather than depth.',
    empty: 'No application breakdown published yet.',
  },
  perUser: {
    title: 'Applications each person uses',
    body: 'Expand a person to see which Copilot applications they have touched and how recently. Recency is the only per-user measure Graph publishes for Microsoft 365 — there is no prompt, token or credit figure behind it.',
    filter: 'Filter by application',
    all: 'All applications',
    pseudonymous: (id: string) => `${id}… (pseudonymous)`,
    person: 'Person',
    appsUsed: 'Applications used',
    lastActive: 'Last active',
    empty: 'No application activity recorded.',
  },
  cols: {
    app: 'Application',
    activeUsers: 'Active users',
    users: 'Users',
    licensed: 'Licensed',
    usedOnce: 'Used at least once',
    reach: 'Reach',
    neverUsed: 'Never used it',
    peak: 'Peak in a day',
  },
};

export const m365T: Dict<typeof es> = { es, en };
