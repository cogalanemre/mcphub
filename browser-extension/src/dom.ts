export const t = (key: string, substitutions?: string | string[]): string =>
  chrome.i18n.getMessage(key, substitutions) || key;

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as T;
};

export const setStatus = (message: string | null, tone: 'info' | 'error' = 'info'): void => {
  const status = byId('status');
  status.textContent = message ?? '';
  status.hidden = !message;
  status.dataset.tone = tone;
};

export const translatePage = (): void => {
  for (const element of document.querySelectorAll<HTMLElement>('[data-i18n]'))
    element.textContent = t(element.dataset.i18n ?? '');
};
