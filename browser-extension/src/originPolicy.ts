import type { VaultAccount, VaultEntry } from './types.js';

const IPV4_LOOPBACK = /^127(?:\.\d{1,3}){3}$/;

export const ALL_SITES = ['http://*/*', 'https://*/*'];

export const isLoopbackHost = (hostname: string): boolean =>
  hostname === 'localhost' ||
  hostname.endsWith('.localhost') ||
  hostname === '[::1]' ||
  IPV4_LOOPBACK.test(hostname);

const parseWebUrl = (value: string): URL | null => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
};

export const webOrigin = (value: string | null | undefined): string | null =>
  (value && parseWebUrl(value)?.origin) || null;

export const isSecureOrigin = (origin: string): boolean => {
  const url = parseWebUrl(origin);
  return Boolean(url && (url.protocol === 'https:' || isLoopbackHost(url.hostname)));
};

export type HubUrl =
  | { ok: true; baseUrl: string; origin: string; permission: string }
  | { ok: false; reason: 'invalid' | 'insecure' };

const isLocalHubHost = (hostname: string): boolean =>
  hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost');

export const parseHubUrl = (input: string): HubUrl => {
  const url = parseWebUrl(input.trim());
  if (!url || url.username || url.password) return { ok: false, reason: 'invalid' };
  if (url.protocol === 'http:' && !isLocalHubHost(url.hostname))
    return { ok: false, reason: 'insecure' };
  return {
    ok: true,
    baseUrl: url.origin + url.pathname.replace(/\/+$/, ''),
    origin: url.origin,
    permission: `${url.protocol}//${url.hostname}/*`,
  };
};

export const isHubTabUrl = (hub: { origin: string; baseUrl: string }, tabUrl: string): boolean => {
  const url = parseWebUrl(tabUrl);
  if (!url || url.origin !== hub.origin) return false;
  const path = hub.baseUrl.slice(hub.origin.length);
  return !path || url.pathname === path || url.pathname.startsWith(`${path}/`);
};

export const entriesForOrigin = <T extends { url: string | null }>(
  entries: readonly T[],
  origin: string,
): T[] => entries.filter((entry) => webOrigin(entry.url) === origin);

export const fillableAccounts = (
  entries: readonly VaultEntry[],
  origin: string,
): { entry: VaultEntry; account: VaultAccount }[] =>
  entriesForOrigin(entries, origin).flatMap((entry) =>
    entry.accounts
      .filter((account) => account.username || account.hasPassword)
      .map((account) => ({ entry, account })),
  );
