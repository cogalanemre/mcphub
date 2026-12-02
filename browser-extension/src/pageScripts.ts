import type { FillResult } from './types.js';

export function readDashboardToken(): string | null {
  return localStorage.getItem('mcphub_token');
}

export function waitForPasswordField(expectedOrigin: string, timeoutMs: number): Promise<boolean> {
  const hasVisiblePasswordField = (): boolean =>
    Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]')).some(
      (input) => {
        if (input.disabled || input.readOnly) return false;
        const box = input.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.height > 0 &&
          input.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
        );
      },
    );

  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const check = (): void => {
      if (location.origin !== expectedOrigin) resolve(false);
      else if (hasVisiblePasswordField()) resolve(true);
      else if (Date.now() >= deadline) resolve(false);
      else window.setTimeout(check, 300);
    };
    check();
  });
}

export function fillCredentials(
  expectedOrigin: string,
  username: string,
  password: string,
): FillResult {
  if (location.origin !== expectedOrigin) return { status: 'origin-changed' };

  const isUsable = (input: HTMLInputElement): boolean => {
    if (input.disabled || input.readOnly) return false;
    const box = input.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      input.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    );
  };
  const looksLikeUsername = (input: HTMLInputElement): boolean =>
    /user|login|e-?mail|account|kullan/i.test(`${input.autocomplete} ${input.name} ${input.id}`);

  const inputs = Array.from(document.querySelectorAll('input')).filter(isUsable);
  const passwordInputs = inputs.filter((input) => input.type === 'password');
  const passwordField =
    passwordInputs.find((input) => input.autocomplete !== 'new-password') ?? passwordInputs[0];
  const scope = passwordField?.form
    ? inputs.filter((input) => input.form === passwordField.form)
    : inputs;
  const textInputs = scope.filter((input) => ['text', 'email', 'tel'].includes(input.type));
  const candidates = passwordField
    ? textInputs.filter(
        (input) => input.compareDocumentPosition(passwordField) & Node.DOCUMENT_POSITION_FOLLOWING,
      )
    : textInputs;
  const usernameField =
    candidates.find(looksLikeUsername) ??
    (passwordField ? candidates[candidates.length - 1] : undefined);

  const fillPassword = Boolean(passwordField && password);
  const fillUsername = Boolean(usernameField && username);
  if (!fillPassword && !fillUsername) return { status: 'no-fields' };

  let foreignAction: string | undefined;
  const actionAttribute = (passwordField ?? usernameField)?.form?.getAttribute('action');
  if (actionAttribute) {
    const action = new URL(actionAttribute, location.href);
    if (location.protocol === 'https:' && action.protocol === 'http:')
      return { status: 'insecure-action' };
    if (/^https?:$/.test(action.protocol) && action.origin !== location.origin)
      foreignAction = action.origin;
  }

  const setValue = (input: HTMLInputElement, value: string): void => {
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  if (fillUsername && usernameField) setValue(usernameField, username);
  if (fillPassword && passwordField) setValue(passwordField, password);
  return { status: 'filled', foreignAction };
}

export function showSavePrompt(expectedOrigin: string, frameUrl: string): boolean {
  if (location.origin !== expectedOrigin) return false;
  const state = globalThis as typeof globalThis & { mcphubVaultPrompt?: HTMLIFrameElement };
  if (state.mcphubVaultPrompt?.isConnected) return true;

  const frame = document.createElement('iframe');
  const style: Record<string, string> = {
    position: 'fixed',
    top: '12px',
    right: '12px',
    width: '360px',
    'max-width': 'calc(100vw - 24px)',
    height: '0',
    margin: '0',
    padding: '0',
    border: '0',
    'border-radius': '10px',
    'box-shadow': '0 8px 28px rgba(0, 0, 0, 0.28)',
    'color-scheme': 'normal',
    visibility: 'hidden',
    'z-index': '2147483647',
  };
  for (const [name, value] of Object.entries(style))
    frame.style.setProperty(name, value, 'important');
  frame.src = frameUrl;

  const frameOrigin = new URL(frameUrl).origin;
  const onMessage = (event: MessageEvent): void => {
    if (event.source !== frame.contentWindow || event.origin !== frameOrigin) return;
    const data = event.data as { action?: unknown; height?: unknown } | null;
    if (data?.action === 'close') {
      window.removeEventListener('message', onMessage);
      frame.remove();
      if (state.mcphubVaultPrompt === frame) delete state.mcphubVaultPrompt;
    } else if (data?.action === 'resize' && typeof data.height === 'number') {
      const height = Math.min(Math.max(Math.ceil(data.height), 40), 480);
      frame.style.setProperty('height', `${height}px`, 'important');
      frame.style.setProperty('visibility', 'visible', 'important');
    }
  };
  window.addEventListener('message', onMessage);
  document.documentElement.append(frame);
  state.mcphubVaultPrompt = frame;
  return true;
}
