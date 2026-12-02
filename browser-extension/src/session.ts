import { isHubTabUrl, parseHubUrl, type HubUrl } from './originPolicy.js';
import { readDashboardToken } from './pageScripts.js';

export type Hub = Extract<HubUrl, { ok: true }>;

interface StoredSession {
  hubUrl?: unknown;
  token?: unknown;
  disconnected?: unknown;
}

const HUB_KEY = 'hubUrl';
const SESSION_KEY = 'session';
const AUTO_OPEN_KEY = 'autoOpen';

export const readSavedHub = async (): Promise<{ saved: string; hub: HubUrl } | null> => {
  const saved = (await chrome.storage.local.get(HUB_KEY))[HUB_KEY];
  return typeof saved === 'string' ? { saved, hub: parseHubUrl(saved) } : null;
};

export const saveHub = (hub: Hub): Promise<void> =>
  chrome.storage.local.set({ [HUB_KEY]: hub.baseUrl });

export const readAutoOpen = async (): Promise<boolean> =>
  (await chrome.storage.local.get(AUTO_OPEN_KEY))[AUTO_OPEN_KEY] !== false;

export const saveAutoOpen = (enabled: boolean): Promise<void> =>
  chrome.storage.local.set({ [AUTO_OPEN_KEY]: enabled });

const readSession = async (hub: Hub): Promise<StoredSession | null> => {
  const stored = (await chrome.storage.session.get(SESSION_KEY))[SESSION_KEY] as
    | StoredSession
    | undefined;
  return stored?.hubUrl === hub.baseUrl ? stored : null;
};

const saveToken = (hub: Hub, token: string): Promise<void> =>
  chrome.storage.session.set({ [SESSION_KEY]: { hubUrl: hub.baseUrl, token } });

export const clearSession = (): Promise<void> => chrome.storage.session.remove(SESSION_KEY);

export const markDisconnected = (hub: Hub): Promise<void> =>
  chrome.storage.session.set({ [SESSION_KEY]: { hubUrl: hub.baseUrl, disconnected: true } });

export const dashboardTabs = async (hub: Hub): Promise<chrome.tabs.Tab[]> =>
  (await chrome.tabs.query({ url: hub.permission })).filter(
    (tab) => tab.id !== undefined && tab.url !== undefined && isHubTabUrl(hub, tab.url),
  );

export const captureToken = async (hub: Hub): Promise<string | null> => {
  for (const tab of await dashboardTabs(hub)) {
    if (tab.id === undefined) continue;
    try {
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [0] },
        func: readDashboardToken,
      });
      if (injection?.result) {
        await saveToken(hub, injection.result);
        return injection.result;
      }
    } catch {
      continue;
    }
  }
  return null;
};

export const resolveToken = async (hub: Hub): Promise<string | null> => {
  const session = await readSession(hub);
  if (typeof session?.token === 'string') return session.token;
  return session?.disconnected ? null : captureToken(hub);
};
