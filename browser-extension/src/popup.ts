import { StaleVaultEntryError } from './credentialPlan.js';
import { byId, setStatus, t, translatePage } from './dom.js';
import { readSavePrompt } from './loginStore.js';
import {
  ALL_SITES,
  fillableAccounts,
  isSecureOrigin,
  parseHubUrl,
  webOrigin,
} from './originPolicy.js';
import { fillCredentials } from './pageScripts.js';
import { closeSavePrompt, confirmSave, renderSaveForm, type PendingSave } from './saveForm.js';
import {
  captureToken,
  clearSession,
  dashboardTabs,
  markDisconnected,
  readAutoOpen,
  readSavedHub,
  resolveToken,
  saveAutoOpen,
  saveHub as storeHub,
  type Hub,
} from './session.js';
import type { FillResult, VaultAccount, VaultEntry } from './types.js';
import { HubAuthError, listVaultEntries, revealVaultSecrets } from './vaultClient.js';

interface PageContext {
  hub: Hub;
  token: string;
  tabId: number;
  origin: string;
}

const VIEWS = ['setup-view', 'connect-view', 'main-view', 'save-view'] as const;

const FAILURE_MESSAGES: Record<Exclude<FillResult['status'], 'filled'>, string> = {
  'no-fields': 'statusNoFields',
  'origin-changed': 'statusOriginChanged',
  'insecure-action': 'statusInsecureAction',
};

let currentHub: Hub | null = null;
let activeSave: PendingSave | null = null;

const show = (view: (typeof VIEWS)[number], hub: Hub | null): void => {
  for (const id of VIEWS) byId(id).hidden = id !== view;
  byId('hub-host').textContent = hub ? new URL(hub.baseUrl).host : '';
};

const showSetup = (value: string, message?: string): void => {
  show('setup-view', null);
  byId<HTMLInputElement>('hub-url').value = value;
  setStatus(message ?? null, 'error');
};

const showConnect = (hub: Hub, message?: string): void => {
  show('connect-view', hub);
  setStatus(message ?? null, message ? 'error' : 'info');
};

const fill = async (page: PageContext, entry: VaultEntry, account: VaultAccount): Promise<void> => {
  setStatus(t('loading'));
  const password = account.hasPassword
    ? ((await revealVaultSecrets(page.hub.baseUrl, page.token, entry.id)).passwords[account.id] ??
      '')
    : '';
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: page.tabId, frameIds: [0] },
    func: fillCredentials,
    args: [page.origin, account.username, password],
  });
  const result = injection?.result;
  if (!result) {
    setStatus(t('errorFill'), 'error');
    return;
  }
  if (result.status !== 'filled') {
    setStatus(t(FAILURE_MESSAGES[result.status]), 'error');
    return;
  }
  if (result.foreignAction) {
    setStatus(t('statusForeignAction', result.foreignAction));
    return;
  }
  window.close();
};

const matchRow = (page: PageContext, entry: VaultEntry, account: VaultAccount): HTMLLIElement => {
  const item = document.createElement('li');
  const label = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = entry.name;
  const username = document.createElement('span');
  username.className = 'muted';
  username.textContent = account.username || t('noUsername');
  label.append(name, username);
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = t('fill');
  button.addEventListener('click', () => void run(() => fill(page, entry, account)));
  item.append(label, button);
  return item;
};

const renderSiteAccess = async (): Promise<void> => {
  const granted = await chrome.permissions.contains({ origins: ALL_SITES });
  byId('site-access').hidden = granted;
  byId('auto-open-row').hidden = !granted;
  byId<HTMLInputElement>('auto-open').checked = await readAutoOpen();
};

const grantSiteAccess = async (): Promise<void> => {
  await chrome.permissions.request({ origins: ALL_SITES });
  await renderSiteAccess();
};

const renderMatches = async (hub: Hub, token: string): Promise<void> => {
  show('main-view', hub);
  await renderSiteAccess();
  const list = byId<HTMLUListElement>('matches');
  const empty = byId('empty');
  list.replaceChildren();
  empty.hidden = true;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const origin = webOrigin(tab?.url);
  byId('page-origin').textContent = origin ?? '';
  byId('insecure-warning').hidden = !origin || isSecureOrigin(origin);
  if (tab?.id === undefined || !origin) {
    empty.textContent = t('pageUnsupported');
    empty.hidden = false;
    return;
  }
  setStatus(t('loading'));
  const matches = fillableAccounts(await listVaultEntries(hub.baseUrl, token), origin);
  setStatus(null);
  const page: PageContext = { hub, token, tabId: tab.id, origin };
  const rows = matches.map(({ entry, account }) => matchRow(page, entry, account));
  list.append(...rows);
  empty.textContent = t('noMatches');
  empty.hidden = rows.length > 0;
};

const renderSavePrompt = async (save: PendingSave): Promise<void> => {
  show('save-view', save.hub);
  setStatus(t('loading'));
  const entries = await listVaultEntries(save.hub.baseUrl, save.token);
  setStatus(null);
  renderSaveForm(entries, save.prompt);
  activeSave = save;
};

const renderForActiveTab = async (hub: Hub, token: string): Promise<void> => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const prompt = tab?.id === undefined ? null : await readSavePrompt(tab.id);
  if (tab?.id !== undefined && prompt) {
    await renderSavePrompt({ hub, token, tabId: tab.id, prompt });
    return;
  }
  await renderMatches(hub, token);
};

const saveLogin = async (): Promise<void> => {
  const save = activeSave;
  if (!save) return;
  setStatus(t('loading'));
  const saved = await confirmSave(save);
  activeSave = null;
  await renderMatches(save.hub, save.token);
  if (saved) setStatus(t('statusSaved'));
};

const dismissSave = async (): Promise<void> => {
  const save = activeSave;
  if (!save) return;
  activeSave = null;
  await closeSavePrompt(save.tabId);
  await renderMatches(save.hub, save.token);
};

const start = async (): Promise<void> => {
  setStatus(null);
  const saved = await readSavedHub();
  const hub = saved?.hub;
  if (!hub?.ok) {
    showSetup(saved?.saved ?? '');
    return;
  }
  currentHub = hub;
  if (!(await chrome.permissions.contains({ origins: [hub.permission] }))) {
    showSetup(hub.baseUrl, t('errorPermission'));
    return;
  }
  const token = await resolveToken(hub);
  if (!token) {
    showConnect(hub);
    return;
  }
  await renderForActiveTab(hub, token);
};

const run = async (action: () => Promise<void>): Promise<void> => {
  try {
    await action();
  } catch (error) {
    if (error instanceof HubAuthError && currentHub) {
      await clearSession();
      showConnect(currentHub, t('errorSessionExpired'));
      return;
    }
    if (error instanceof StaleVaultEntryError) {
      setStatus(t('errorSaveStale'), 'error');
      return;
    }
    setStatus(t('errorRequest', error instanceof Error ? error.message : String(error)), 'error');
  }
};

const connect = async (): Promise<void> => {
  const hub = currentHub;
  if (!hub) return;
  const token = await captureToken(hub);
  if (token) {
    await renderForActiveTab(hub, token);
    return;
  }
  await clearSession();
  const loginUrl = `${hub.baseUrl}/login?passkey=1`;
  const [tab] = await dashboardTabs(hub);
  if (tab?.id !== undefined) {
    await chrome.tabs.update(tab.id, { active: true, url: loginUrl });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: loginUrl });
  }
  window.close();
};

const disconnect = async (): Promise<void> => {
  const hub = currentHub;
  if (!hub) return;
  await markDisconnected(hub);
  showConnect(hub);
};

const saveHub = (event: SubmitEvent): void => {
  event.preventDefault();
  const hub = parseHubUrl(byId<HTMLInputElement>('hub-url').value);
  if (!hub.ok) {
    setStatus(t(hub.reason === 'insecure' ? 'errorHubInsecure' : 'errorHubInvalid'), 'error');
    return;
  }
  void run(async () => {
    const [granted] = await Promise.all([
      chrome.permissions.request({ origins: ALL_SITES }),
      storeHub(hub),
      clearSession(),
    ]);
    if (!granted) {
      showSetup(hub.baseUrl, t('errorPermission'));
      return;
    }
    await start();
  });
};

translatePage();
byId<HTMLFormElement>('setup-form').addEventListener('submit', saveHub);
byId('connect').addEventListener('click', () => void run(connect));
byId('disconnect').addEventListener('click', () => void run(disconnect));
byId('grant-site-access').addEventListener('click', () => void run(grantSiteAccess));
byId('save-confirm').addEventListener('click', () => void run(saveLogin));
byId('save-dismiss').addEventListener('click', () => void run(dismissSave));
const autoOpen = byId<HTMLInputElement>('auto-open');
autoOpen.addEventListener('change', () => void run(() => saveAutoOpen(autoOpen.checked)));
for (const id of ['change-hub', 'main-change-hub'])
  byId(id).addEventListener('click', () => showSetup(currentHub?.baseUrl ?? ''));
void run(start);
