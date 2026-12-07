/** Typed access to the panel API. */

export interface KpiSummary {
  name: string;
  page: string;
  scope: 'aggregate' | 'personal';
  description: string;
  dateRange: boolean;
}

export interface DatasetInfo {
  origins: string[];
  isSynthetic: boolean;
  isMixed: boolean;
}

export interface KpiCatalogue {
  access: 'aggregate' | 'full';
  count: number;
  dataset?: DatasetInfo;
  kpis: KpiSummary[];
}

export interface KpiResult<T> {
  kpi: string;
  page: string;
  scope: 'aggregate' | 'personal';
  description: string;
  columns: string[];
  rowCount: number;
  rows: T[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { accept: 'application/json' } });

  if (!response.ok) {
    let code = 'http_error';
    let message = `Request failed (HTTP ${response.status}).`;
    try {
      const body = (await response.json()) as { error?: { code?: string; message?: string } };
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(response.status, code, message);
  }

  return (await response.json()) as T;
}

export function fetchCatalogue(): Promise<KpiCatalogue> {
  return request<KpiCatalogue>('/api/kpi');
}

export interface KpiParams {
  from?: string;
  to?: string;
  limit?: number;
}

export function fetchKpi<T>(name: string, params: KpiParams = {}): Promise<KpiResult<T>> {
  const query = new URLSearchParams();
  if (params.from) query.set('from', params.from);
  if (params.to) query.set('to', params.to);
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  const suffix = query.toString();
  return request<KpiResult<T>>(`/api/kpi/${name}${suffix ? `?${suffix}` : ''}`);
}

/** The Static Web Apps identity endpoint. Absent when running bare `vite dev`. */
export interface ClientPrincipal {
  userId: string;
  userDetails: string;
  userRoles: string[];
}

export async function fetchMe(): Promise<ClientPrincipal | null> {
  try {
    const response = await fetch('/.auth/me');
    if (!response.ok) return null;
    const body = (await response.json()) as { clientPrincipal?: ClientPrincipal | null };
    return body.clientPrincipal ?? null;
  } catch {
    return null;
  }
}
