import type { Dict } from '../index';

/** The attention queue: shared by the summary row and the full page. */
const es = {
  title: 'Requiere atención',
  intro:
    'Lo que hay que hacer, contado y con su coste. Un contador gris significa que la comprobación no se pudo hacer — no que no haya nada.',
  open: 'Ver',
  clear: 'Revisado · nada pendiente',
  unknown: 'Sin comprobar',
  items: {
    idle_seats: {
      label: 'Licencias sin uso en 28 días',
      impact: (eur: string) => `${eur}/año`,
      action: 'Ver candidatos',
    },
    zombie_agents: {
      label: 'Agentes zombi: gastan créditos sin sesiones',
      impact: (eur: string) => `${eur} en 30 días`,
      action: 'Revisar',
    },
    unowned_agents: {
      label: 'Agentes sin propietario',
      impact: () => '',
      action: 'Asignar',
    },
    cost_anomalies: {
      label: 'Anomalías de gasto en 7 días',
      impact: () => '',
      action: 'Ver',
    },
    unreadable_environments: {
      label: 'Entornos sin acceso: dato desconocido',
      impact: () => '',
      action: 'Ver entornos',
    },
    unhealthy_collectors: {
      label: 'Colectores con problemas',
      impact: () => '',
      action: 'Ver salud',
    },
    unpriced_consumption: {
      label: 'Consumo sin precio',
      impact: () => '',
      action: 'Ver detalle',
    },
  },
  anomalyScope: 'Solo se detectan en Azure AI Foundry, que aún no se recoge.',
  sections: {
    reclaim: 'Candidatos a recuperar',
    reclaimSub: 'Licencias asignadas sin actividad en 28 días.',
    zombies: 'Agentes zombi',
    zombiesSub:
      'Créditos consumidos en 30 días sin ninguna sesión, en entornos que sí se pueden leer.',
    unowned: 'Agentes sin propietario',
    unownedSub: 'Desde cuándo nadie es responsable de ellos.',
    environments: 'Entornos sin acceso',
    environmentsSub:
      'El colector no puede leer su Dataverse: sus agentes y sesiones son desconocidos, no cero.',
  },
  col: {
    person: 'Persona',
    licence: 'Licencia',
    lastActivity: 'Última actividad',
    daysIdle: 'Días sin uso',
    agent: 'Agente',
    environment: 'Entorno',
    owner: 'Propietario',
    credits: 'Créditos 30 d',
    wasted: 'Gasto 30 d',
    unownedSince: 'Sin propietario desde',
    days: 'Días',
    type: 'Tipo',
    access: 'Acceso',
  },
  none: '— ninguno —',
  never: 'nunca',
  concealed: 'Este tenant oculta los datos de usuario',
};

const en: typeof es = {
  title: 'Needs attention',
  intro:
    'What needs doing, counted and costed. A grey count means the check could not run — not that nothing is there.',
  open: 'Open',
  clear: 'Checked · nothing pending',
  unknown: 'Not checked',
  items: {
    idle_seats: {
      label: 'Licences unused for 28 days',
      impact: (eur: string) => `${eur}/year`,
      action: 'See candidates',
    },
    zombie_agents: {
      label: 'Zombie agents: credits with no sessions',
      impact: (eur: string) => `${eur} in 30 days`,
      action: 'Review',
    },
    unowned_agents: {
      label: 'Agents without an owner',
      impact: () => '',
      action: 'Assign',
    },
    cost_anomalies: {
      label: 'Cost anomalies in 7 days',
      impact: () => '',
      action: 'Open',
    },
    unreadable_environments: {
      label: 'Unreadable environments: unknown data',
      impact: () => '',
      action: 'See environments',
    },
    unhealthy_collectors: {
      label: 'Collectors with problems',
      impact: () => '',
      action: 'See health',
    },
    unpriced_consumption: {
      label: 'Unpriced consumption',
      impact: () => '',
      action: 'See detail',
    },
  },
  anomalyScope: 'Detected for Azure AI Foundry only, which is not collected yet.',
  sections: {
    reclaim: 'Reclaim candidates',
    reclaimSub: 'Assigned licences with no activity in 28 days.',
    zombies: 'Zombie agents',
    zombiesSub: 'Credits consumed in 30 days with no sessions, in environments that can be read.',
    unowned: 'Agents without an owner',
    unownedSub: 'How long nobody has been accountable for them.',
    environments: 'Unreadable environments',
    environmentsSub:
      'The collector cannot read their Dataverse: their agents and sessions are unknown, not zero.',
  },
  col: {
    person: 'Person',
    licence: 'Licence',
    lastActivity: 'Last activity',
    daysIdle: 'Days idle',
    agent: 'Agent',
    environment: 'Environment',
    owner: 'Owner',
    credits: 'Credits 30d',
    wasted: 'Spend 30d',
    unownedSince: 'Unowned since',
    days: 'Days',
    type: 'Type',
    access: 'Access',
  },
  none: '— none —',
  never: 'never',
  concealed: 'This tenant conceals user details',
};

export const attentionT: Dict<typeof es> = { es, en };

export type AttentionItem = keyof typeof es.items;
