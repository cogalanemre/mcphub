import {
  capturedAccount,
  findEntry,
  linkableSources,
  newEntryInput,
  withAddedAccount,
  withUpdatedPassword,
} from './credentialPlan.js';
import { byId, t } from './dom.js';
import { clearSavePrompt, readSavePrompt } from './loginStore.js';
import { entriesForOrigin } from './originPolicy.js';
import type { Hub } from './session.js';
import type { SavePrompt, VaultAccountInput, VaultAccountLink, VaultEntry } from './types.js';
import { createVaultEntry, listVaultEntries, updateVaultEntry } from './vaultClient.js';

export interface PendingSave {
  hub: Hub;
  token: string;
  tabId: number;
  prompt: SavePrompt;
}

interface FormState {
  entries: readonly VaultEntry[];
  prompt: SavePrompt;
  links: Map<string, VaultAccountLink>;
  onLayout: () => void;
}

const NEW_ENTRY = 'new-entry';
const CAPTURED = 'captured';

let form: FormState | null = null;

const option = (value: string, label: string): HTMLOptionElement => {
  const element = document.createElement('option');
  element.value = value;
  element.textContent = label;
  return element;
};

const promptTitle = (entries: readonly VaultEntry[], prompt: SavePrompt): string => {
  if (prompt.kind === 'add') return t('savePromptAdd');
  const entry = entries.find((item) => item.id === prompt.entryId);
  const account = entry?.accounts.find((item) => item.id === prompt.accountId);
  const username = account?.username || prompt.username || t('noUsername');
  return t(prompt.kind === 'update' ? 'savePromptUpdate' : 'savePromptSeparate', [
    username,
    entry?.name ?? '',
  ]);
};

const targetEntry = ({ entries, prompt }: FormState): VaultEntry | null => {
  const id = prompt.kind === 'add' ? byId<HTMLSelectElement>('save-target').value : prompt.entryId;
  return entries.find((entry) => entry.id === id) ?? null;
};

const selectedLink = (): VaultAccountLink | null =>
  form?.links.get(byId<HTMLSelectElement>('save-account').value) ?? null;

const renderAccounts = (state: FormState): void => {
  const select = byId<HTMLSelectElement>('save-account');
  const previous = select.value;
  state.links.clear();
  const sources = linkableSources(state.entries, targetEntry(state)).flatMap(
    ({ entry, accounts }) =>
      accounts.map((account) => {
        const value = `${entry.id}/${account.id}`;
        state.links.set(value, { entryId: entry.id, accountId: account.id });
        return option(value, `${entry.name} / ${account.username || t('noUsername')}`);
      }),
  );
  select.replaceChildren(
    option(CAPTURED, t('capturedAccountOption', state.prompt.username || t('noUsername'))),
    ...sources,
  );
  select.value = state.links.has(previous) ? previous : CAPTURED;
  byId('save-account-row').hidden = sources.length === 0;
};

const updateForm = (): void => {
  const state = form;
  if (!state) return;
  const link = selectedLink();
  const target = targetEntry(state);
  byId('save-title').textContent = link
    ? t('savePromptLink', target?.name ?? new URL(state.prompt.url).host)
    : promptTitle(state.entries, state.prompt);
  byId('save-username-row').hidden = state.prompt.kind !== 'add' || link !== null;
  byId('save-confirm').textContent = t(
    link ? 'link' : state.prompt.kind === 'update' ? 'update' : 'save',
  );
  state.onLayout();
};

export const renderSaveForm = (
  entries: readonly VaultEntry[],
  prompt: SavePrompt,
  onLayout: () => void = () => undefined,
): void => {
  const state: FormState = { entries, prompt, links: new Map(), onLayout };
  form = state;
  byId('save-origin').textContent = prompt.origin;
  byId('save-target-row').hidden = prompt.kind !== 'add';
  byId<HTMLInputElement>('save-username').value = prompt.username;
  const target = byId<HTMLSelectElement>('save-target');
  target.replaceChildren(
    ...entriesForOrigin(entries, prompt.origin).map((entry) => option(entry.id, entry.name)),
    option(NEW_ENTRY, t('newEntryOption', new URL(prompt.url).host)),
  );
  target.onchange = () => {
    renderAccounts(state);
    updateForm();
  };
  byId<HTMLSelectElement>('save-account').onchange = updateForm;
  renderAccounts(state);
  updateForm();
};

const writeSave = async ({ hub, token, prompt }: PendingSave): Promise<void> => {
  const entries = await listVaultEntries(hub.baseUrl, token);
  const link = selectedLink();
  const username =
    prompt.kind === 'add' ? byId<HTMLInputElement>('save-username').value : prompt.username;
  const account: VaultAccountInput = link ? { link } : capturedAccount(username, prompt.password);
  if (prompt.kind !== 'add') {
    const entry = findEntry(entries, prompt.entryId);
    const input =
      prompt.kind === 'update' && !link
        ? withUpdatedPassword(entry, prompt.accountId, prompt.password)
        : withAddedAccount(entry, account);
    await updateVaultEntry(hub.baseUrl, token, entry.id, input);
    return;
  }
  const targetId = byId<HTMLSelectElement>('save-target').value;
  if (targetId === NEW_ENTRY) {
    await createVaultEntry(hub.baseUrl, token, newEntryInput(prompt.url, account));
    return;
  }
  const entry = findEntry(entries, targetId);
  await updateVaultEntry(hub.baseUrl, token, entry.id, withAddedAccount(entry, account));
};

export const closeSavePrompt = async (tabId: number): Promise<void> => {
  await clearSavePrompt(tabId);
  await chrome.action.setBadgeText({ tabId, text: '' });
};

export const confirmSave = async (save: PendingSave): Promise<boolean> => {
  const button = byId<HTMLButtonElement>('save-confirm');
  button.disabled = true;
  try {
    const current = await readSavePrompt(save.tabId);
    if (current?.capturedAt !== save.prompt.capturedAt) return false;
    await writeSave(save);
    await closeSavePrompt(save.tabId);
    return true;
  } finally {
    button.disabled = false;
  }
};
