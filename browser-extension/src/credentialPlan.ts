import { fillableAccounts } from './originPolicy.js';
import type {
  SavePlan,
  VaultAccount,
  VaultAccountInput,
  VaultEntry,
  VaultEntryInput,
} from './types.js';

export class StaleVaultEntryError extends Error {}

const sameUsername = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

export const accountsForLogin = (
  entries: readonly VaultEntry[],
  origin: string,
  username: string,
): { entry: VaultEntry; account: VaultAccount }[] =>
  fillableAccounts(entries, origin).filter(({ account }) =>
    sameUsername(account.username, username),
  );

export const planSave = (
  entries: readonly VaultEntry[],
  origin: string,
  username: string,
  password: string,
  savedPasswords: Readonly<Record<string, string>>,
): SavePlan | null => {
  const matches = accountsForLogin(entries, origin, username);
  if (matches.some(({ account }) => savedPasswords[account.id] === password)) return null;
  const own = matches.find(({ account }) => !account.link);
  if (own) return { kind: 'update', entryId: own.entry.id, accountId: own.account.id };
  const [linked] = matches;
  return linked
    ? { kind: 'separate', entryId: linked.entry.id, accountId: linked.account.id }
    : { kind: 'add' };
};

export const findEntry = (entries: readonly VaultEntry[], entryId: string): VaultEntry => {
  const entry = entries.find((item) => item.id === entryId);
  if (!entry) throw new StaleVaultEntryError('Vault entry changed');
  return entry;
};

const keepAccount = (account: VaultAccount): VaultAccountInput =>
  account.link
    ? { id: account.id, link: { entryId: account.link.entryId, accountId: account.link.accountId } }
    : { id: account.id, username: account.username };

const toInput = (entry: VaultEntry, accounts: VaultAccountInput[]): VaultEntryInput => ({
  name: entry.name,
  description: entry.description,
  tags: entry.tags,
  url: entry.url,
  host: entry.host,
  port: entry.port,
  accounts,
});

export const withUpdatedPassword = (
  entry: VaultEntry,
  accountId: string,
  password: string,
): VaultEntryInput => {
  const account = entry.accounts.find((item) => item.id === accountId);
  if (!account || account.link) throw new StaleVaultEntryError('Vault entry changed');
  return toInput(
    entry,
    entry.accounts.map((item) =>
      item.id === accountId
        ? { id: item.id, username: item.username, password }
        : keepAccount(item),
    ),
  );
};

export const capturedAccount = (username: string, password: string): VaultAccountInput => ({
  username: username.trim(),
  password,
});

export const linkableSources = (
  entries: readonly VaultEntry[],
  target: VaultEntry | null,
): { entry: VaultEntry; accounts: VaultAccount[] }[] => {
  const linked = new Set(
    (target?.accounts ?? []).flatMap(({ link }) =>
      link ? [`${link.entryId}/${link.accountId}`] : [],
    ),
  );
  return entries
    .filter((entry) => entry.id !== target?.id)
    .map((entry) => ({
      entry,
      accounts: entry.accounts.filter(
        (account) => !account.link && !linked.has(`${entry.id}/${account.id}`),
      ),
    }))
    .filter(({ accounts }) => accounts.length > 0);
};

export const withAddedAccount = (entry: VaultEntry, account: VaultAccountInput): VaultEntryInput =>
  toInput(entry, [...entry.accounts.map(keepAccount), account]);

export const newEntryInput = (pageUrl: string, account: VaultAccountInput): VaultEntryInput => {
  const url = new URL(pageUrl);
  return {
    name: url.host,
    description: null,
    tags: [],
    url: `${url.origin}${url.pathname}`,
    host: null,
    port: null,
    accounts: [account],
  };
};
