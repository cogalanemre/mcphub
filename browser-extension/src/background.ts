import { accountsForLogin, planSave } from './credentialPlan.js';
import {
  forgetTab,
  readPendingLogin,
  readSavePrompt,
  storePendingLogin,
  storeSavePrompt,
  takePendingLogin,
} from './loginStore.js';
import { ALL_SITES, fillableAccounts, isHubTabUrl, webOrigin } from './originPolicy.js';
import { showSavePrompt, waitForPasswordField } from './pageScripts.js';
import { clearSession, readAutoOpen, readSavedHub, resolveToken, type Hub } from './session.js';
import type { CaptureMessage, VaultEntry } from './types.js';
import { HubAuthError, listVaultEntries, revealVaultSecrets } from './vaultClient.js';

const ENTRY_CACHE_MS = 30_000;
const LOGIN_FORM_WAIT_MS = 5_000;
const LOGIN_FORM_RETRY_WAIT_MS = 2_000;
const MAX_FIELD_LENGTH = 1024;
const CAPTURE_SCRIPT_ID = 'login-capture';
const SAVE_BADGE = '+';

let entryCache: { key: string; fetchedAt: number; entries: VaultEntry[] } | null = null;
let inspectionSeq = 0;
const latestInspection = new Map<number, number>();
const autoOpenedUrl = new Map<number, string>();

const connectedHub = async (): Promise<{ hub: Hub; token: string } | null> => {
  if (!(await chrome.permissions.contains({ origins: ALL_SITES }))) return null;
  const saved = await readSavedHub();
  if (!saved?.hub.ok) return null;
  const token = await resolveToken(saved.hub);
  return token ? { hub: saved.hub, token } : null;
};

const withAuthReset = async <T>(fallback: T, action: () => Promise<T>): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    if (error instanceof HubAuthError) await clearSession();
    return fallback;
  }
};

const loadEntries = async (hub: Hub, token: string, fresh = false): Promise<VaultEntry[]> => {
  const key = `${hub.baseUrl}\n${token}`;
  if (!fresh && entryCache?.key === key && Date.now() - entryCache.fetchedAt < ENTRY_CACHE_MS)
    return entryCache.entries;
  const entries = await listVaultEntries(hub.baseUrl, token);
  entryCache = { key, fetchedAt: Date.now(), entries };
  return entries;
};

const hasLoginForm = async (tabId: number, origin: string, timeoutMs: number): Promise<boolean> => {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: waitForPasswordField,
    args: [origin, timeoutMs],
  });
  return injection?.result === true;
};

const setBadge = (tabId: number, text: string): Promise<void> =>
  chrome.action.setBadgeText({ tabId, text });

const showPromptFrame = async (tabId: number, origin: string): Promise<void> => {
  await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: showSavePrompt,
    args: [origin, chrome.runtime.getURL('prompt.html')],
  });
};

const promptToSave = async (tabId: number): Promise<boolean> => {
  const login = await takePendingLogin(tabId);
  const connection = login && (await connectedHub());
  if (!login || !connection || isHubTabUrl(connection.hub, login.url)) return false;
  const { hub, token } = connection;
  const plan = await withAuthReset(null, async () => {
    const entries = await loadEntries(hub, token, true);
    const entryIds = new Set(
      accountsForLogin(entries, login.origin, login.username).map(({ entry }) => entry.id),
    );
    const secrets = await Promise.all(
      [...entryIds].map((entryId) => revealVaultSecrets(hub.baseUrl, token, entryId)),
    );
    const saved = Object.fromEntries(secrets.flatMap((item) => Object.entries(item.passwords)));
    return planSave(entries, login.origin, login.username, login.password, saved);
  });
  if (!plan) return false;
  await storeSavePrompt(tabId, { ...login, ...plan });
  await setBadge(tabId, SAVE_BADGE);
  await showPromptFrame(tabId, login.origin).catch(() => undefined);
  return true;
};

const matchingAccountCount = async (origin: string): Promise<number> => {
  const connection = await connectedHub();
  if (!connection) return 0;
  return withAuthReset(
    0,
    async () =>
      fillableAccounts(await loadEntries(connection.hub, connection.token), origin).length,
  );
};

const inspectTab = async (tabId: number, url: string): Promise<void> => {
  const inspection = ++inspectionSeq;
  latestInspection.set(tabId, inspection);
  const isCurrent = () => latestInspection.get(tabId) === inspection;
  const origin = webOrigin(url);

  const savePrompt = await readSavePrompt(tabId);
  if (savePrompt) {
    await setBadge(tabId, SAVE_BADGE);
    if (savePrompt.origin === origin) await showPromptFrame(tabId, origin);
    return;
  }
  if (await readPendingLogin(tabId)) {
    const stillOnLoginPage =
      origin !== null && (await hasLoginForm(tabId, origin, LOGIN_FORM_RETRY_WAIT_MS));
    if (!isCurrent()) return;
    if (!stillOnLoginPage && (await promptToSave(tabId))) return;
  }

  const count = origin ? await matchingAccountCount(origin) : 0;
  const found =
    origin !== null && count > 0 && (await hasLoginForm(tabId, origin, LOGIN_FORM_WAIT_MS));
  if (!isCurrent()) return;
  await setBadge(tabId, found ? String(count) : '');
  if (!found || autoOpenedUrl.get(tabId) === url) return;

  const tab = await chrome.tabs.get(tabId);
  if (!isCurrent() || !tab.active || tab.url !== url || !(await readAutoOpen())) return;
  autoOpenedUrl.set(tabId, url);
  await chrome.action.openPopup({ windowId: tab.windowId });
};

const isCaptureMessage = (message: unknown): message is CaptureMessage => {
  const value = message as Partial<Record<string, unknown>> | null;
  if (value?.type === 'login-completed') return true;
  return (
    value?.type === 'login-submitted' &&
    typeof value.username === 'string' &&
    typeof value.password === 'string' &&
    value.username.length <= MAX_FIELD_LENGTH &&
    value.password.length > 0 &&
    value.password.length <= MAX_FIELD_LENGTH
  );
};

const handleCapture = async (
  message: CaptureMessage,
  tabId: number,
  url: string,
): Promise<void> => {
  const origin = webOrigin(url);
  if (!origin) return;
  if (message.type === 'login-submitted') {
    await storePendingLogin(tabId, {
      origin,
      url,
      username: message.username,
      password: message.password,
      capturedAt: Date.now(),
    });
    return;
  }
  const pending = await readPendingLogin(tabId);
  if (pending?.origin === origin) await promptToSave(tabId);
};

const syncCaptureScript = async (): Promise<void> => {
  const granted = await chrome.permissions.contains({ origins: ALL_SITES });
  const registered =
    (await chrome.scripting.getRegisteredContentScripts({ ids: [CAPTURE_SCRIPT_ID] })).length > 0;
  if (granted && !registered)
    await chrome.scripting.registerContentScripts([
      {
        id: CAPTURE_SCRIPT_ID,
        matches: ALL_SITES,
        js: ['capture.js'],
        runAt: 'document_idle',
        allFrames: false,
        persistAcrossSessions: true,
      },
    ]);
  if (!granted && registered)
    await chrome.scripting.unregisterContentScripts({ ids: [CAPTURE_SCRIPT_ID] });
};

void chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
void syncCaptureScript().catch(() => undefined);
chrome.permissions.onAdded.addListener(() => void syncCaptureScript().catch(() => undefined));
chrome.permissions.onRemoved.addListener(() => void syncCaptureScript().catch(() => undefined));

chrome.runtime.onMessage.addListener((message, sender) => {
  const tabId = sender.tab?.id;
  if (sender.id !== chrome.runtime.id || tabId === undefined || sender.frameId !== 0) return;
  if (!sender.url || !isCaptureMessage(message)) return;
  void handleCapture(message, tabId, sender.url).catch(() => undefined);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading') {
    latestInspection.delete(tabId);
    void setBadge(tabId, '').catch(() => undefined);
    return;
  }
  if (changeInfo.status !== 'complete' || !tab.url) return;
  void inspectTab(tabId, tab.url).catch(() => undefined);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  latestInspection.delete(tabId);
  autoOpenedUrl.delete(tabId);
  void forgetTab(tabId).catch(() => undefined);
});
