import type { CapturedLogin, SavePrompt } from './types.js';

const PENDING_TTL_MS = 2 * 60_000;
const PROMPT_TTL_MS = 10 * 60_000;

const pendingKey = (tabId: number) => `pendingLogin:${tabId}`;
const promptKey = (tabId: number) => `savePrompt:${tabId}`;

const readFresh = async <T extends { capturedAt: number }>(
  key: string,
  ttlMs: number,
): Promise<T | null> => {
  const value = (await chrome.storage.session.get(key))[key] as T | undefined;
  if (!value) return null;
  if (Date.now() - value.capturedAt <= ttlMs) return value;
  await chrome.storage.session.remove(key);
  return null;
};

export const storePendingLogin = (tabId: number, login: CapturedLogin): Promise<void> =>
  chrome.storage.session.set({ [pendingKey(tabId)]: login });

export const readPendingLogin = (tabId: number): Promise<CapturedLogin | null> =>
  readFresh<CapturedLogin>(pendingKey(tabId), PENDING_TTL_MS);

export const takePendingLogin = async (tabId: number): Promise<CapturedLogin | null> => {
  const login = await readPendingLogin(tabId);
  if (login) await chrome.storage.session.remove(pendingKey(tabId));
  return login;
};

export const storeSavePrompt = (tabId: number, prompt: SavePrompt): Promise<void> =>
  chrome.storage.session.set({ [promptKey(tabId)]: prompt });

export const readSavePrompt = (tabId: number): Promise<SavePrompt | null> =>
  readFresh<SavePrompt>(promptKey(tabId), PROMPT_TTL_MS);

export const clearSavePrompt = (tabId: number): Promise<void> =>
  chrome.storage.session.remove(promptKey(tabId));

export const onSavePromptCleared = (tabId: number, callback: () => void): void =>
  chrome.storage.session.onChanged.addListener((changes) => {
    const change = changes[promptKey(tabId)];
    if (change && change.newValue === undefined) callback();
  });

export const forgetTab = (tabId: number): Promise<void> =>
  chrome.storage.session.remove([pendingKey(tabId), promptKey(tabId)]);
