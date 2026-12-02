import type { VaultEntry, VaultEntryInput, VaultSecrets } from './types.js';

export class HubAuthError extends Error {}

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  message?: string;
}

const request = async <T>(
  baseUrl: string,
  token: string,
  path: string,
  init: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown } = {},
): Promise<T> => {
  const response = await fetch(`${baseUrl}/api${path}`, {
    method: init.method ?? 'GET',
    headers: {
      'x-auth-token': token,
      Accept: 'application/json',
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: 'omit',
    cache: 'no-store',
  });
  if (response.status === 401) throw new HubAuthError('Unauthorized');
  const body = (await response.json().catch(() => ({}))) as Partial<ApiResponse<T>>;
  if (!response.ok || !body.success || body.data === undefined)
    throw new Error(body.message || `HTTP ${response.status}`);
  return body.data;
};

export const listVaultEntries = (baseUrl: string, token: string): Promise<VaultEntry[]> =>
  request<VaultEntry[]>(baseUrl, token, '/vault');

export const revealVaultSecrets = (
  baseUrl: string,
  token: string,
  entryId: string,
): Promise<VaultSecrets> =>
  request<VaultSecrets>(baseUrl, token, `/vault/${encodeURIComponent(entryId)}/secrets`);

export const createVaultEntry = (
  baseUrl: string,
  token: string,
  input: VaultEntryInput,
): Promise<VaultEntry> =>
  request<VaultEntry>(baseUrl, token, '/vault', { method: 'POST', body: input });

export const updateVaultEntry = (
  baseUrl: string,
  token: string,
  entryId: string,
  input: VaultEntryInput,
): Promise<VaultEntry> =>
  request<VaultEntry>(baseUrl, token, `/vault/${encodeURIComponent(entryId)}`, {
    method: 'PUT',
    body: input,
  });
