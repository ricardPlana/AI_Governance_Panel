import type { Dict } from '../index';

/** Strings for the Azure AI Foundry page. */
const es = {
  head: {
    title: 'Azure AI Foundry',
    body: 'Volumen de tokens y coste facturado por despliegue. Esta superficie mide despliegues, no personas: la credencial que llama a uno suele ser una aplicación, así que nada de esto se atribuye a un individuo.',
  },
  tiles: {
    cost: 'Coste facturado (30 d)',
    costFoot: 'De Cost Management, no del precio de lista',
    tokens: 'Tokens (30 d)',
    tokensFoot: 'Prompt y generados, combinados',
    anomalies: 'Días anómalos',
    anomaliesFoot: 'Más de 3σ por encima de la media de 28 días',
  },
  deployment: 'Despliegue',
  volume: {
    title: (deployment: string) => `Volumen de tokens — ${deployment}`,
    none: 'sin despliegue',
    subtitle:
      'Los días anómalos se marcan como una serie propia, así que la alerta es una forma y una entrada de la leyenda, no un color.',
    aria: (deployment: string) => `Volumen diario de tokens de ${deployment}`,
    series: { tokens: 'Tokens', anomaly: 'Anomalía (>3σ)' },
  },
  efficiency: {
    title: 'Coste por millón de tokens',
    subtitle: 'Últimos 30 días. Euros facturados sobre volumen de tokens, por despliegue.',
    aria: 'Euros por millón de tokens por despliegue',
  },
  cols: {
    date: 'Fecha',
    tokensIn: 'Tokens de entrada',
    tokensOut: 'Tokens de salida',
    cost: 'Coste',
    deployment: 'Despliegue',
    tokens: 'Tokens',
    perMillion: '€ / M tokens',
  },
};

const en: typeof es = {
  head: {
    title: 'Azure AI Foundry',
    body: 'Token volume and billed cost per deployment. This surface meters deployments rather than people — the credential calling one is normally an application, so nothing here attributes to an individual.',
  },
  tiles: {
    cost: 'Billed cost (30d)',
    costFoot: 'From Cost Management, not list price',
    tokens: 'Tokens (30d)',
    tokensFoot: 'Prompt and generated combined',
    anomalies: 'Anomalous days',
    anomaliesFoot: 'More than 3σ above the 28-day mean',
  },
  deployment: 'Deployment',
  volume: {
    title: (deployment: string) => `Token volume — ${deployment}`,
    none: 'no deployment',
    subtitle:
      'Anomalous days are marked as their own series, so the flag is a shape and a legend entry rather than a colour.',
    aria: (deployment: string) => `Daily token volume for ${deployment}`,
    series: { tokens: 'Tokens', anomaly: 'Anomaly (>3σ)' },
  },
  efficiency: {
    title: 'Cost per million tokens',
    subtitle: 'Last 30 days. Billed euros over token volume, per deployment.',
    aria: 'Euros per million tokens by deployment',
  },
  cols: {
    date: 'Date',
    tokensIn: 'Tokens in',
    tokensOut: 'Tokens out',
    cost: 'Cost',
    deployment: 'Deployment',
    tokens: 'Tokens',
    perMillion: '€ / M tokens',
  },
};

export const foundryT: Dict<typeof es> = { es, en };
