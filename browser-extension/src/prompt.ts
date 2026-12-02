import { StaleVaultEntryError } from './credentialPlan.js';
import { byId, setStatus, t, translatePage } from './dom.js';
import { onSavePromptCleared, readSavePrompt } from './loginStore.js';
import { webOrigin } from './originPolicy.js';
import { closeSavePrompt, confirmSave, renderSaveForm, type PendingSave } from './saveForm.js';
import { clearSession, readSavedHub, resolveToken } from './session.js';
import { HubAuthError, listVaultEntries } from './vaultClient.js';

const SAVED_CLOSE_MS = 1_500;

let pending: PendingSave | null = null;
let finishing = false;
let parentOrigin = '*';

const post = (message: { action: 'close' } | { action: 'resize'; height: number }): void =>
  window.parent.postMessage(message, parentOrigin);

const close = (): void => post({ action: 'close' });

const fitFrame = (): void =>
  post({ action: 'resize', height: document.body.getBoundingClientRect().height });

const showStatus = (message: string | null, tone: 'info' | 'error' = 'info'): void => {
  setStatus(message, tone);
  fitFrame();
};

const start = async (): Promise<void> => {
  const tab = await chrome.tabs.getCurrent();
  const tabId = tab?.id;
  const prompt = tabId === undefined ? null : await readSavePrompt(tabId);
  const saved = await readSavedHub();
  if (tabId === undefined || !prompt || !saved?.hub.ok || webOrigin(tab?.url) !== prompt.origin) {
    close();
    return;
  }
  parentOrigin = prompt.origin;
  const token = await resolveToken(saved.hub);
  if (!token) {
    close();
    return;
  }
  onSavePromptCleared(tabId, () => {
    if (!finishing) close();
  });
  const entries = await listVaultEntries(saved.hub.baseUrl, token);
  byId('save-view').hidden = false;
  renderSaveForm(entries, prompt, fitFrame);
  pending = { hub: saved.hub, token, tabId, prompt };
};

const saveLogin = async (): Promise<void> => {
  const save = pending;
  if (!save) return;
  showStatus(t('loading'));
  finishing = true;
  const saved = await confirmSave(save).catch((error: unknown) => {
    finishing = false;
    throw error;
  });
  if (!saved) {
    close();
    return;
  }
  pending = null;
  byId('save-view').hidden = true;
  showStatus(t('statusSaved'));
  window.setTimeout(close, SAVED_CLOSE_MS);
};

const dismiss = async (): Promise<void> => {
  const save = pending;
  pending = null;
  if (save) await closeSavePrompt(save.tabId);
  close();
};

const run = async (action: () => Promise<void>): Promise<void> => {
  try {
    await action();
  } catch (error) {
    if (error instanceof HubAuthError) {
      await clearSession();
      showStatus(t('errorSessionExpired'), 'error');
      return;
    }
    if (error instanceof StaleVaultEntryError) {
      showStatus(t('errorSaveStale'), 'error');
      return;
    }
    showStatus(t('errorRequest', error instanceof Error ? error.message : String(error)), 'error');
  }
};

translatePage();
byId('save-confirm').addEventListener('click', () => void run(saveLogin));
byId('save-dismiss').addEventListener('click', () => void run(dismiss));
void start().catch(async (error: unknown) => {
  if (error instanceof HubAuthError) await clearSession();
  close();
});
