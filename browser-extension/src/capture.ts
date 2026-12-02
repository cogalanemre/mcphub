import type { CaptureMessage } from './types.js';

const SUCCESS_POLL_MS = 500;
const SUCCESS_WAIT_MS = 10_000;
const MAX_FIELD_LENGTH = 1024;

const isVisible = (input: HTMLInputElement): boolean => {
  if (input.disabled) return false;
  const box = input.getBoundingClientRect();
  return (
    box.width > 0 &&
    box.height > 0 &&
    input.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  );
};

const looksLikeUsername = (input: HTMLInputElement): boolean =>
  /user|login|e-?mail|account|kullan/i.test(`${input.autocomplete} ${input.name} ${input.id}`);

const visiblePasswordFields = (): HTMLInputElement[] =>
  Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]')).filter(
    isVisible,
  );

interface Login {
  username: string;
  password: string;
  passwordField: HTMLInputElement;
}

const readLogin = (scope: ParentNode): Login | null => {
  const inputs = Array.from(scope.querySelectorAll('input')).filter(isVisible);
  const passwordField = inputs.find((input) => input.type === 'password' && input.value);
  if (!passwordField) return null;
  const candidates = inputs.filter(
    (input) =>
      ['text', 'email', 'tel'].includes(input.type) &&
      input.value.trim() &&
      input.compareDocumentPosition(passwordField) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  const hiddenUsername = scope.querySelector<HTMLInputElement>('input[autocomplete~="username"]');
  const username =
    candidates.find(looksLikeUsername)?.value ??
    candidates[candidates.length - 1]?.value ??
    hiddenUsername?.value ??
    '';
  return {
    username: username.trim().slice(0, MAX_FIELD_LENGTH),
    password: passwordField.value.slice(0, MAX_FIELD_LENGTH),
    passwordField,
  };
};

const send = (message: CaptureMessage): void => {
  try {
    chrome.runtime.sendMessage(message).catch(() => undefined);
  } catch {
    return;
  }
};

let successTimer: number | undefined;

const watchForSuccess = (passwordField: HTMLInputElement): void => {
  window.clearTimeout(successTimer);
  const deadline = Date.now() + SUCCESS_WAIT_MS;
  const check = (): void => {
    const fieldGone = !passwordField.isConnected || !isVisible(passwordField);
    if (fieldGone && visiblePasswordFields().length === 0) send({ type: 'login-completed' });
    else if (Date.now() < deadline) successTimer = window.setTimeout(check, SUCCESS_POLL_MS);
  };
  successTimer = window.setTimeout(check, SUCCESS_POLL_MS);
};

const report = (scope: ParentNode): void => {
  const login = readLogin(scope);
  if (!login) return;
  send({ type: 'login-submitted', username: login.username, password: login.password });
  watchForSuccess(login.passwordField);
};

const scopeOf = (element: Element): ParentNode => element.closest('form') ?? document;

document.addEventListener(
  'submit',
  (event) => {
    if (event.isTrusted && event.target instanceof HTMLFormElement) report(event.target);
  },
  true,
);

document.addEventListener(
  'click',
  (event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const button = event.target.closest(
      'button, input[type="submit"], input[type="button"], [role="button"]',
    );
    if (button) report(scopeOf(button));
  },
  true,
);

document.addEventListener(
  'keydown',
  (event) => {
    if (event.isTrusted && event.key === 'Enter' && event.target instanceof HTMLInputElement)
      report(scopeOf(event.target));
  },
  true,
);
