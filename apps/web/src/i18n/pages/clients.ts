import type { Dict } from '../index';

/** Strings for the Clients and GAPs pages (Cowork credits by client and GAP). */
const es = {
  head: {
    title: 'Clientes y GAPs',
    body: (period: string) =>
      `Créditos de Cowork repartidos por cliente y por GAP: el cliente es el proyecto de Cowork y el GAP, cada conversación dentro de él. ${period}.`,
  },
  subnav: {
    label: 'Secciones de Clientes y GAPs',
    clients: 'Clientes',
    quality: 'Calidad de la asignación',
  },
  period: {
    kind: 'Periodo',
    kinds: { month: 'Mes', quarter: 'Trimestre', year: 'Año' } as Record<string, string>,
    which: 'Cuál',
    quarter: (q: number, year: number) => `T${q} de ${year}`,
    partial: 'en curso',
  },
  none: 'Todavía no hay créditos por conversación. Llegan con el recolector m365-copilot-sessions; los proyectos, con m365-cowork-projects.',
  unpriced: 'sin precio por crédito configurado',
  noGap: 'Sin GAP',
  tiles: {
    credits: 'Créditos de Copilot',
    creditsFoot: (eur: string) => `≈ ${eur}`,
    assigned: 'Asignado a un cliente',
    assignedFoot: (client: string, unassigned: string) =>
      `${client} créditos · ${unassigned} sin asignar`,
    clients: 'Clientes con actividad',
    clientsFoot: (gaps: string) => `${gaps} GAPs con nombre`,
    people: 'Personas que trabajan en proyectos',
    peopleValue: (a: string, b: string) => `${a} de ${b}`,
    peopleFoot: (pct: string) => `${pct} de quienes usan Cowork`,
  },
  bars: {
    title: 'Créditos por cliente y GAP',
    sub: 'Cada barra es un cliente y cada tramo un GAP, del mayor al menor; en gris rayado, lo que el cliente gastó en conversaciones sin GAP. Lo que no se puede atribuir a un cliente va aparte, nunca repartido.',
    unassigned: 'Sin asignar',
    unassignedNote:
      'Conversaciones fuera de un proyecto, enlazadas a varios clientes a la vez, sin sesión o que aún no se pueden leer.',
    aria: (client: string, parts: string) => `${client}: ${parts}`,
    part: (name: string, credits: string) => `${name} ${credits} créditos`,
    more: (n: number) => `Ver ${n} clientes más`,
    fewer: 'Ver solo los primeros',
    none: 'Ninguna conversación de este periodo está en un proyecto de cliente.',
    cols: {
      client: 'Cliente',
      credits: 'Créditos',
      share: 'De las conversaciones',
      gaps: 'GAPs',
      noGap: 'Sin GAP',
      people: 'Personas',
      conversations: 'Conversaciones',
      perConversation: 'Créditos por conversación',
    },
  },
  topGaps: {
    title: 'GAPs con más consumo',
    sub: 'Los cinco primeros del periodo.',
    none: 'Todavía ninguna conversación de este periodo nombra un GAP. Cowork titula la conversación a partir del primer mensaje: empezad con «GAP01: …».',
    cols: {
      client: 'Cliente',
      gap: 'GAP',
      credits: 'Créditos',
      people: 'Personas',
      conversations: 'Conversaciones',
    },
  },
  adoption: {
    title: 'Adopción de proyectos',
    sub: 'Parte de las conversaciones de Cowork de cada semana que trabajaron dentro de un proyecto.',
    aria: 'Porcentaje de conversaciones dentro de un proyecto por semana',
    partial: '(en curso)',
    outside: (n: number) =>
      n === 1
        ? '1 persona no ha trabajado en ningún proyecto en este periodo.'
        : `${n} personas no han trabajado en ningún proyecto en este periodo.`,
    outsideLink: 'Ver quién y por qué',
    cols: {
      week: 'Semana del',
      conversations: 'Conversaciones',
      inProject: 'En un proyecto',
      pct: '% conversaciones',
      credits: 'Créditos',
      creditsPct: '% créditos',
    },
  },
  detail: {
    body: (period: string) =>
      `Créditos de Cowork en los proyectos de este cliente, conversación a conversación. ${period}.`,
    notFound: 'Este cliente no tiene actividad en el periodo elegido.',
    tiles: {
      credits: 'Créditos',
      creditsFoot: (pct: string, eur: string | null) =>
        eur ? `${pct} de las conversaciones · ≈ ${eur}` : `${pct} de las conversaciones`,
      gaps: 'GAPs con actividad',
      gapsFoot: (gap: string, pct: string) => `${gap} concentra el ${pct}`,
      gapsNone: 'ninguna conversación nombra un GAP',
      people: 'Personas',
      peopleFoot: (n: number) =>
        n === 1 ? '1 trabaja en más de un GAP' : `${n} trabajan en más de un GAP`,
      conversations: 'Conversaciones',
      conversationsFoot: (n: string) => `${n} créditos por conversación de media`,
    },
    gaps: {
      title: (client: string) => `GAPs de ${client}`,
      sub: 'Cada GAP suma las conversaciones de este cliente cuyo título lo nombra, de todas las personas. «Sin GAP» son las que no lo nombran o no han manejado archivos.',
      cols: {
        gap: 'GAP',
        credits: 'Créditos',
        share: 'Parte del cliente',
        people: 'Personas',
        conversations: 'Conversaciones',
        perConversation: 'Créditos por conversación',
        last: 'Última actividad',
      },
    },
    weekly: {
      title: 'Evolución semanal por GAP',
      sub: 'Créditos por semana, con la misma escala en todos los gráficos.',
      aria: (gap: string) => `Créditos por semana de ${gap}`,
      none: 'Sin semanas con actividad en este periodo.',
    },
    people: {
      title: 'Personas',
      sub: 'Quién ha trabajado para este cliente. Elige una persona para ver sus conversaciones.',
      exec: 'Panel.Exec ve los totales por GAP; quién trabajó en cada uno y sus conversaciones solo los ve Panel.Admin.',
      show: (person: string) => `Ver las conversaciones de ${person}`,
      cols: {
        person: 'Persona',
        gaps: 'GAPs',
        credits: 'Créditos',
        noGap: 'Sin GAP',
        conversations: 'Conversaciones',
      },
    },
    conversations: {
      title: (person: string) => `Conversaciones de ${person}`,
      sub: 'Cada fila es una conversación de este cliente, con el coste que muestra /coste dentro de ella. El título no se guarda: solo el GAP que nombra.',
      close: 'Cerrar',
      cols: {
        conversation: 'Conversación',
        started: 'Empezó',
        last: 'Última actividad',
        credits: 'Créditos en el periodo',
        total: 'Créditos en total',
      },
    },
  },
  adminOnly: 'Solo Panel.Admin',
  gapStatus: {
    projectName: 'del nombre del proyecto',
    title: 'del título',
    severalGaps: 'Sin GAP · nombra varios',
    noGapInTitle: 'Sin GAP · el título no lo nombra',
    noFile: 'Sin GAP · no ha manejado archivos',
  } as Record<string, string>,
  quality: {
    title: 'Calidad de la asignación',
    body: (period: string) =>
      `Cuánto del consumo de Cowork llega hasta un cliente y un GAP, y en qué paso se queda el resto. ${period}.`,
    funnel: {
      title: 'Del crédito al GAP',
      sub: 'Cada paso conserva solo lo que se puede atribuir con seguridad. Lo que se cae pasa a «Sin asignar», o a «Sin GAP» dentro de su cliente, con su motivo.',
      aria: 'Créditos que llegan a cada paso de la asignación',
      steps: {
        total: 'Créditos de Copilot',
        totalNote: 'Todos los del periodo, según la API de Cost Management.',
        session: 'En una conversación',
        sessionNote: (drop: string) =>
          `Exacto: lo mismo que muestra /coste dentro de cada conversación. Se caen ${drop} que la API no asigna a ninguna.`,
        project: 'Dentro de un proyecto',
        projectNote: (outside: string, before: string | null, unread: string | null) =>
          [
            `Se caen ${outside} de conversaciones fuera de un proyecto`,
            before ? `${before} de antes de que Cowork guardara carpetas` : null,
            unread ? `${unread} que aún no se han podido leer` : null,
          ]
            .filter(Boolean)
            .join(', ') + '.',
        client: 'De un solo cliente',
        clientNote: (several: string) =>
          `Se caen ${several}: conversaciones enlazadas a varios clientes a la vez (ninguno reúne tres cuartas partes de su actividad).`,
        gap: 'Con GAP',
        gapNote: (noFile: string, noTitle: string, several: string) =>
          `Quedan en su cliente como «Sin GAP»: ${noFile} de conversaciones sin archivos, ${noTitle} cuyo título no nombra un GAP y ${several} que nombran varios.`,
      },
      foot: 'Los pasos 3 y 5 dependen de la gente: suben cuando todo el mundo trabaja dentro del proyecto del cliente y empieza cada conversación nombrando el GAP. Los pasos 2 y 4 dependen de lo que registra Microsoft.',
      since: (date: string) =>
        `Cowork empezó a guardar carpetas el ${date}: antes de esa fecha ninguna conversación se puede atribuir.`,
    },
    howto: {
      title: 'Cómo organizar el trabajo',
      sub: 'Un proyecto de Cowork por cliente y, dentro, una conversación por GAP.',
      code: ['Proyecto: Cliente1', 'Primer mensaje: GAP01: …'],
      cols: { example: 'Proyecto › conversación', reads: 'Cómo lo lee el panel' },
      rows: [
        ['Cliente1 › «GAP02: revisión de la migración»', 'Cliente1 › GAP02'],
        [
          'CLIENTE 1 › «gap 2 – revisión»',
          'Cliente1 › GAP02. No importan las mayúsculas, los espacios ni los ceros; el resto del título no se guarda.',
        ],
        ['Cliente1 › «Dudas del contrato»', 'Cliente1 › Sin GAP'],
        [
          'Cliente1 › conversación que no toca archivos',
          'Cliente1 › Sin GAP. Cowork solo deja el título cuando la conversación recibe o genera un archivo.',
        ],
        [
          'Proyecto «ClienteX - GAP01»',
          'ClienteX › GAP01, para equipos que prefieren un proyecto por GAP.',
        ],
        ['Conversación fuera de un proyecto', 'Sin asignar: fuera de un proyecto'],
      ] as readonly (readonly [string, string])[],
      privacy:
        'El panel guarda el nombre de cada proyecto y, de cada conversación, su coste, sus horas y el GAP de su título. El resto del título se descarta sin guardarse, y nunca se abre un archivo ni se lee una conversación.',
    },
    people: {
      title: 'Por mejorar, por persona',
      sub: 'A quién ayudar primero para que su trabajo cuente en un cliente y un GAP.',
      exec: 'Quién queda sin asignar, persona a persona, solo lo ve Panel.Admin.',
      none: 'Todo el trabajo de este periodo llega a un cliente y un GAP.',
      cols: {
        person: 'Persona',
        toImprove: 'Sin cliente o sin GAP',
        pct: 'De su consumo',
        unassigned: 'Sin cliente',
        noGap: 'Sin GAP',
        reason: 'Motivo principal',
      },
      reasons: {
        outsideProject: 'Fuera de un proyecto',
        severalClients: 'Varios clientes a la vez',
        noFile: 'Conversaciones sin archivos',
        noGapInTitle: 'Sin GAP en el título',
        severalGaps: 'Varios GAP a la vez',
      } as Record<string, string>,
    },
  },
};

const en: typeof es = {
  head: {
    title: 'Clients and GAPs',
    body: (period: string) =>
      `Cowork credits by client and by GAP: the client is the Cowork project and the GAP, each conversation inside it. ${period}.`,
  },
  subnav: {
    label: 'Clients and GAPs sections',
    clients: 'Clients',
    quality: 'Attribution quality',
  },
  period: {
    kind: 'Period',
    kinds: { month: 'Month', quarter: 'Quarter', year: 'Year' },
    which: 'Which',
    quarter: (q: number, year: number) => `Q${q} ${year}`,
    partial: 'in progress',
  },
  none: 'No credits per conversation yet. They arrive with the m365-copilot-sessions collector; projects with m365-cowork-projects.',
  unpriced: 'no price per credit configured',
  noGap: 'No GAP',
  tiles: {
    credits: 'Copilot Credits',
    creditsFoot: (eur: string) => `≈ ${eur}`,
    assigned: 'Assigned to a client',
    assignedFoot: (client: string, unassigned: string) =>
      `${client} credits · ${unassigned} unassigned`,
    clients: 'Clients with activity',
    clientsFoot: (gaps: string) => `${gaps} named GAPs`,
    people: 'People working in projects',
    peopleValue: (a: string, b: string) => `${a} of ${b}`,
    peopleFoot: (pct: string) => `${pct} of those using Cowork`,
  },
  bars: {
    title: 'Credits by client and GAP',
    sub: 'Each bar is a client and each segment a GAP, largest first; hatched grey is what the client spent in conversations with no GAP. What cannot be attributed to a client is shown apart, never spread across them.',
    unassigned: 'Unassigned',
    unassignedNote:
      'Conversations outside any project, tied to several clients at once, with no session, or not readable yet.',
    aria: (client: string, parts: string) => `${client}: ${parts}`,
    part: (name: string, credits: string) => `${name} ${credits} credits`,
    more: (n: number) => `Show ${n} more clients`,
    fewer: 'Show the top ones only',
    none: 'No conversation in this period is in a client project.',
    cols: {
      client: 'Client',
      credits: 'Credits',
      share: 'Of conversations',
      gaps: 'GAPs',
      noGap: 'No GAP',
      people: 'People',
      conversations: 'Conversations',
      perConversation: 'Credits per conversation',
    },
  },
  topGaps: {
    title: 'GAPs using the most',
    sub: 'The top five of the period.',
    none: 'No conversation in this period names a GAP yet. Cowork titles a conversation from its first message: start with "GAP01: …".',
    cols: {
      client: 'Client',
      gap: 'GAP',
      credits: 'Credits',
      people: 'People',
      conversations: 'Conversations',
    },
  },
  adoption: {
    title: 'Project adoption',
    sub: "Share of each week's Cowork conversations that worked inside a project.",
    aria: 'Share of conversations inside a project per week',
    partial: '(in progress)',
    outside: (n: number) =>
      n === 1
        ? '1 person has not worked in any project this period.'
        : `${n} people have not worked in any project this period.`,
    outsideLink: 'See who and why',
    cols: {
      week: 'Week of',
      conversations: 'Conversations',
      inProject: 'In a project',
      pct: '% conversations',
      credits: 'Credits',
      creditsPct: '% credits',
    },
  },
  detail: {
    body: (period: string) =>
      `Cowork credits in this client's projects, conversation by conversation. ${period}.`,
    notFound: 'This client has no activity in the chosen period.',
    tiles: {
      credits: 'Credits',
      creditsFoot: (pct: string, eur: string | null) =>
        eur ? `${pct} of conversations · ≈ ${eur}` : `${pct} of conversations`,
      gaps: 'GAPs with activity',
      gapsFoot: (gap: string, pct: string) => `${gap} holds ${pct}`,
      gapsNone: 'no conversation names a GAP',
      people: 'People',
      peopleFoot: (n: number) =>
        n === 1 ? '1 works in more than one GAP' : `${n} work in more than one GAP`,
      conversations: 'Conversations',
      conversationsFoot: (n: string) => `${n} credits per conversation on average`,
    },
    gaps: {
      title: (client: string) => `${client}'s GAPs`,
      sub: 'Each GAP adds up this client\'s conversations whose title names it, from everyone. "No GAP" are those that do not name one or never handled a file.',
      cols: {
        gap: 'GAP',
        credits: 'Credits',
        share: 'Share of client',
        people: 'People',
        conversations: 'Conversations',
        perConversation: 'Credits per conversation',
        last: 'Last activity',
      },
    },
    weekly: {
      title: 'Weekly trend by GAP',
      sub: 'Credits per week, on the same scale in every chart.',
      aria: (gap: string) => `Credits per week for ${gap}`,
      none: 'No weeks with activity in this period.',
    },
    people: {
      title: 'People',
      sub: 'Who has worked for this client. Pick a person to see their conversations.',
      exec: 'Panel.Exec sees the totals per GAP; who worked on each, and their conversations, only Panel.Admin sees.',
      show: (person: string) => `Show ${person}'s conversations`,
      cols: {
        person: 'Person',
        gaps: 'GAPs',
        credits: 'Credits',
        noGap: 'No GAP',
        conversations: 'Conversations',
      },
    },
    conversations: {
      title: (person: string) => `${person}'s conversations`,
      sub: "Each row is one of this client's conversations, with the cost /cost shows inside it. The title is not stored: only the GAP it names.",
      close: 'Close',
      cols: {
        conversation: 'Conversation',
        started: 'Started',
        last: 'Last activity',
        credits: 'Credits in the period',
        total: 'Credits in total',
      },
    },
  },
  adminOnly: 'Panel.Admin only',
  gapStatus: {
    projectName: "from the project's name",
    title: 'from the title',
    severalGaps: 'No GAP · names several',
    noGapInTitle: 'No GAP · the title names none',
    noFile: 'No GAP · never handled a file',
  },
  quality: {
    title: 'Attribution quality',
    body: (period: string) =>
      `How much of Cowork's consumption reaches a client and a GAP, and at which step the rest stops. ${period}.`,
    funnel: {
      title: 'From credit to GAP',
      sub: 'Each step keeps only what can be attributed with confidence. What falls out goes to "Unassigned", or to "No GAP" within its client, with its reason.',
      aria: 'Credits reaching each step of the attribution',
      steps: {
        total: 'Copilot Credits',
        totalNote: 'All of the period, from the Cost Management API.',
        session: 'In a conversation',
        sessionNote: (drop: string) =>
          `Exact: the same figure /cost shows inside each conversation. ${drop} fall out that the API ties to no conversation.`,
        project: 'Inside a project',
        projectNote: (outside: string, before: string | null, unread: string | null) =>
          [
            `${outside} fall out in conversations outside any project`,
            before ? `${before} from before Cowork kept folders` : null,
            unread ? `${unread} not readable yet` : null,
          ]
            .filter(Boolean)
            .join(', ') + '.',
        client: 'Of a single client',
        clientNote: (several: string) =>
          `${several} fall out: conversations tied to several clients at once (none holds three quarters of their activity).`,
        gap: 'With a GAP',
        gapNote: (noFile: string, noTitle: string, several: string) =>
          `They stay in their client as "No GAP": ${noFile} in conversations with no file, ${noTitle} whose title names no GAP, and ${several} naming several.`,
      },
      foot: "Steps 3 and 5 depend on people: they rise when everyone works inside the client's project and starts each conversation by naming the GAP. Steps 2 and 4 depend on what Microsoft records.",
      since: (date: string) =>
        `Cowork began keeping folders on ${date}: no conversation before then can be attributed.`,
    },
    howto: {
      title: 'How to organise the work',
      sub: 'One Cowork project per client and, inside it, one conversation per GAP.',
      code: ['Project: Client1', 'First message: GAP01: …'],
      cols: { example: 'Project › conversation', reads: 'How the panel reads it' },
      rows: [
        ['Client1 › "GAP02: migration review"', 'Client1 › GAP02'],
        [
          'CLIENT 1 › "gap 2 – review"',
          'Client1 › GAP02. Capitals, spaces and leading zeros do not matter; the rest of the title is not stored.',
        ],
        ['Client1 › "Contract questions"', 'Client1 › No GAP'],
        [
          'Client1 › a conversation that touches no file',
          'Client1 › No GAP. Cowork only leaves the title when the conversation takes or produces a file.',
        ],
        [
          'Project "ClientX - GAP01"',
          'ClientX › GAP01, for teams that prefer one project per GAP.',
        ],
        ['A conversation outside any project', 'Unassigned: outside any project'],
      ],
      privacy:
        "The panel keeps each project's name and, of each conversation, its cost, its times and the GAP in its title. The rest of the title is discarded without being stored, and no file is ever opened nor any conversation read.",
    },
    people: {
      title: 'To improve, by person',
      sub: 'Who to help first so their work counts towards a client and a GAP.',
      exec: 'Who is left unassigned, person by person, only Panel.Admin sees.',
      none: "All of this period's work reaches a client and a GAP.",
      cols: {
        person: 'Person',
        toImprove: 'No client or no GAP',
        pct: 'Of their consumption',
        unassigned: 'No client',
        noGap: 'No GAP',
        reason: 'Main reason',
      },
      reasons: {
        outsideProject: 'Outside any project',
        severalClients: 'Several clients at once',
        noFile: 'Conversations with no file',
        noGapInTitle: 'No GAP in the title',
        severalGaps: 'Several GAPs at once',
      },
    },
  },
};

export const clientsT: Dict<typeof es> = { es, en };
