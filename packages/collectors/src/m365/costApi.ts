import type { TokenClient } from '@aigov/core';

import { parseDirectoryUsers, type DirectoryUser } from './credits.js';

/**
 * The Copilot Cost Management Graph API (beta): the requests the credit and session collectors
 * share. Not part of the package's public surface.
 */

export const COST_API_BASE = 'https://graph.microsoft.com/beta/copilot/costManagement';
const BASE = COST_API_BASE;
const USERS = 'https://graph.microsoft.com/v1.0/users';

/** Graph caps an `id in (...)` filter at 15 values. */
const DIRECTORY_CHUNK = 15;
const MAX_ATTEMPTS = 4;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * What of a request URL may appear in an error, and so in a log: the path only, with any object
 * id masked. Query strings carry dates; session requests carry a user's id in the path.
 */
export function safePath(url: string): string {
  return (url.split('?')[0] ?? url)
    .replace(BASE, '')
    .replace(USERS, '/users')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '{id}');
}

/**
 * GET a JSON body, retrying the two answers that mean "later": 429 (throttled, with Retry-After)
 * and 503 `sourceUnavailable`. Anything else that is not a 200 fails the collector — a 503 in
 * particular must never be read as a day with no credits.
 */
export async function getJson(graph: TokenClient, url: string): Promise<unknown>;
export async function getJson(
  graph: TokenClient,
  url: string,
  options: { notFoundIsEmpty: true },
): Promise<unknown | null>;
export async function getJson(
  graph: TokenClient,
  url: string,
  options: { notFoundIsEmpty?: boolean } = {},
): Promise<unknown | null> {
  for (let attempt = 1; ; attempt++) {
    const response = await graph.request(url);
    if (response.ok) return response.json();
    if (response.status === 404 && options.notFoundIsEmpty) return null;
    if ((response.status === 429 || response.status === 503) && attempt < MAX_ATTEMPTS) {
      const retryAfter = Number(response.headers.get('retry-after'));
      await sleep(
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : attempt * 2000,
      );
      continue;
    }
    throw new Error(
      `Copilot Cost Management request failed (HTTP ${response.status}) for ${safePath(url)}`,
    );
  }
}

/** Every page of a collection. */
export async function getAll(graph: TokenClient, url: string): Promise<{ value: unknown[] }> {
  const value: unknown[] = [];
  let next: string | null = url;
  while (next) {
    const body = (await getJson(graph, next)) as { value?: unknown[]; '@odata.nextLink'?: string };
    value.push(...(body.value ?? []));
    next = body['@odata.nextLink'] ?? null;
  }
  return { value };
}

/** The directory entries for a set of Entra object ids. An id the directory no longer has is absent. */
export async function lookUpUsers(
  graph: TokenClient,
  ids: readonly string[],
): Promise<DirectoryUser[]> {
  const found: DirectoryUser[] = [];
  for (let i = 0; i < ids.length; i += DIRECTORY_CHUNK) {
    const chunk = ids.slice(i, i + DIRECTORY_CHUNK);
    // Object ids are GUIDs; anything else cannot be in the directory and would break the filter.
    const guids = chunk.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    if (guids.length === 0) continue;
    const filter = `id in (${guids.map((id) => `'${id}'`).join(',')})`;
    const body = await getAll(
      graph,
      `${USERS}?$filter=${encodeURIComponent(filter)}&$select=id,userPrincipalName,displayName`,
    );
    found.push(...parseDirectoryUsers(body));
  }
  return found;
}
