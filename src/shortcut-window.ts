import { PAGE_FONT, PAGE_THEME } from './page-theme';
import { checkShortcut, readKeys, type KeysCheck } from './shortcut-keys';
import { shortcutLabel, type ShortcutSetting } from './shortcut-setting';

// The small window behind "Other keys…": it records the keys for quick capture. Like the other
// pages of the shell it is a data: page that runs no script; its own preload drives the controls.

export const SHORTCUT_TRY_CHANNEL = 'notesploy:shortcut-try';
export const SHORTCUT_USE_CHANNEL = 'notesploy:shortcut-use';
export const SHORTCUT_CANCEL_CHANNEL = 'notesploy:shortcut-cancel';

export const SHORTCUT_WINDOW_SIZE = { width: 460, height: 330 };

const STYLES = `
  ${PAGE_THEME}
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex;
    flex-direction: column;
    padding: 48px 28px 24px;
    background: var(--bg);
    color: var(--fg);
    font: 15px/1.5 ${PAGE_FONT};
    user-select: none;
    cursor: default;
  }
  .drag { position: fixed; inset: 0 0 auto; height: 40px; app-region: drag; }
  h1 { margin: 0 0 4px; font-size: 20px; font-weight: 600; }
  p { margin: 0; color: var(--muted); }
  #keys {
    display: grid;
    place-items: center;
    flex: 1;
    min-height: 64px;
    margin: 16px 0 10px;
    border: 1px solid var(--field-line);
    border-radius: 10px;
    background: var(--card);
    font-size: 19px;
    font-weight: 600;
  }
  #keys:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  #message { min-height: 24px; margin-bottom: 14px; }
  #message.bad { color: var(--bad); }
  .actions { display: flex; gap: 8px; }
  button {
    padding: 9px 18px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: transparent;
    color: inherit;
    font: inherit;
    font-weight: 500;
  }
  button:hover { background: var(--hover); }
  button.main { border-color: transparent; background: var(--accent); color: var(--accent-fg); }
  button.main:hover { background: var(--accent-hover); }
  button:disabled { opacity: 0.5; }
`;

export interface ShortcutPageOptions {
  /** The keys as they are now, for example 'Ctrl+Alt+Shift+N'. */
  current: string;
  dark: boolean;
}

export function renderShortcutPage(options: ShortcutPageOptions): string {
  const { current, dark } = options;
  return `<!DOCTYPE html>
<html lang="en"${dark ? ' class="dark"' : ''}>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <meta name="referrer" content="no-referrer">
  <title>Quick capture shortcut</title>
  <style>${STYLES}</style>
</head>
<body>
  <div class="drag" aria-hidden="true"></div>
  <h1>Quick capture shortcut</h1>
  <p id="hint">Press the keys you want to use. They will work in every app.</p>
  <div id="keys" tabindex="0" role="group" aria-label="Shortcut" aria-describedby="hint">${current}</div>
  <p id="message" role="status"></p>
  <div class="actions">
    <button type="button" id="use" class="main" disabled>Use these keys</button>
    <button type="button" id="cancel">Cancel</button>
  </div>
</body>
</html>`;
}

export const shortcutPageUrl = (options: ShortcutPageOptions): string =>
  `data:text/html;charset=utf-8,${encodeURIComponent(renderShortcutPage(options))}`;

export interface ShortcutFormDeps {
  platform: NodeJS.Platform;
  /** Whether another app has the keys. Nothing changes yet. */
  tryKeys(keys: string): Promise<KeysCheck>;
  /** Uses the keys from now on. The window closes when that worked. */
  useKeys(keys: string): Promise<KeysCheck>;
  cancel(): void;
}

/** Drives the page's controls. Runs in the window's preload. */
export function connectShortcutForm(deps: ShortcutFormDeps): void {
  const keys = document.getElementById('keys');
  const message = document.getElementById('message');
  const use = document.getElementById('use') as HTMLButtonElement | null;
  const cancel = document.getElementById('cancel');
  if (!keys || !message || !use || !cancel) return;

  // The last combination that can be used, and what the box shows when nothing is held down.
  let chosen: string | undefined;
  let shown = keys.textContent ?? '';
  // An answer for keys that were pressed before the latest ones no longer matters.
  let latest = 0;
  // Ctrl, Shift or the like is held down, and no other key has come yet.
  let unfinished = false;

  const say = (text: string, bad = false) => {
    message.textContent = text;
    message.classList.toggle('bad', bad);
  };
  const choose = (accelerator: string | undefined) => {
    chosen = accelerator;
    use.disabled = accelerator === undefined;
  };

  async function record(event: KeyboardEvent): Promise<void> {
    const read = readKeys(event, deps.platform);
    keys!.textContent = read.label;
    const { accelerator } = read;
    unfinished = accelerator === undefined && read.message === undefined;
    if (unfinished) return;
    const turn = ++latest;
    shown = read.label;
    choose(undefined);
    if (accelerator === undefined) {
      say(read.message!, true);
      return;
    }
    say('');
    const reply = await deps.tryKeys(accelerator);
    if (turn !== latest) return;
    if (reply.ok) choose(accelerator);
    say(reply.ok ? 'These keys are free.' : reply.message, !reply.ok);
  }

  async function finish(): Promise<void> {
    if (chosen === undefined) return;
    const turn = ++latest;
    const reply = await deps.useKeys(chosen);
    if (reply.ok || turn !== latest) return;
    choose(undefined);
    say(reply.message, true);
  }

  document.addEventListener('keydown', (event) => {
    if (!event.ctrlKey && !event.altKey && !event.metaKey) {
      // These go on moving through the window and pressing its buttons.
      if (event.key === 'Tab') return;
      const onButton = event.target instanceof HTMLButtonElement;
      if (onButton && (event.key === 'Enter' || event.key === ' ')) return;
      if (event.key === 'Escape') {
        deps.cancel();
        return;
      }
      if (event.key === 'Enter') {
        void finish();
        return;
      }
    }
    event.preventDefault();
    if (!event.repeat) void record(event);
  });
  document.addEventListener('keyup', (event) => {
    // On Windows, letting go of Alt would move the focus to the window's menu.
    event.preventDefault();
    if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) {
      return;
    }
    keys.textContent = shown;
    if (!unfinished) return;
    // The keys of another app never get here, so that is all there is to see of them.
    unfinished = false;
    say(
      'Hold them down and press a letter. If nothing happens, another app has these keys.',
    );
  });
  use.addEventListener('click', () => void finish());
  cancel.addEventListener('click', () => deps.cancel());
  keys.focus();
}

export interface ShortcutWindowContents {
  loadURL(url: string): Promise<void>;
  setIgnoreMenuShortcuts(ignore: boolean): void;
}

export interface ShortcutWindowLike {
  readonly webContents: ShortcutWindowContents;
  isDestroyed(): boolean;
  show(): void;
  focus(): void;
  close(): void;
  on(event: 'closed', listener: () => void): unknown;
}

interface MessageEvent {
  sender: unknown;
  senderFrame: { url: string } | null;
}

export interface ShortcutWindowDeps {
  platform: NodeJS.Platform;
  ipcMain: {
    handle(
      channel: string,
      listener: (event: MessageEvent, value: unknown) => KeysCheck,
    ): void;
    on(channel: string, listener: (event: MessageEvent) => void): unknown;
  };
  /** A hidden window with shortcut-window-preload.cjs. main.ts shows it when it is ready. */
  createWindow(): ShortcutWindowLike;
  shortcut(): ShortcutSetting | undefined;
  isDark(): boolean;
  /** The keys have changed, or whether they work has. */
  onChange(): void;
}

export function createShortcutWindow(deps: ShortcutWindowDeps) {
  const { platform } = deps;
  let open: { window: ShortcutWindowLike; url: string } | undefined;

  const isOurs = (event: MessageEvent) =>
    open !== undefined &&
    event.sender === open.window.webContents &&
    event.senderFrame?.url === open.url;

  /** Checks what the window sent and hands it on when it can be used. */
  function withKeys(
    event: MessageEvent,
    value: unknown,
    act: (shortcut: ShortcutSetting, keys: string) => boolean,
  ): KeysCheck {
    const shortcut = deps.shortcut();
    if (!isOurs(event) || !shortcut || typeof value !== 'string') {
      return { ok: false, message: 'These keys cannot be used.' };
    }
    const check = checkShortcut(value, platform);
    if (!check.ok) return check;
    return act(shortcut, value)
      ? { ok: true }
      : {
          ok: false,
          message: `Another app already uses ${shortcutLabel(value, platform)}. Try others.`,
        };
  }

  deps.ipcMain.handle(SHORTCUT_TRY_CHANNEL, (event, value) =>
    withKeys(event, value, (shortcut, keys) => shortcut.isFree(keys)),
  );
  deps.ipcMain.handle(SHORTCUT_USE_CHANNEL, (event, value) => {
    const reply = withKeys(event, value, (shortcut, keys) =>
      shortcut.choose(keys),
    );
    if (reply.ok) open?.window.close();
    return reply;
  });
  deps.ipcMain.on(SHORTCUT_CANCEL_CHANNEL, (event) => {
    if (isOurs(event)) open?.window.close();
  });

  return {
    open(): void {
      const shortcut = deps.shortcut();
      if (!shortcut) return;
      if (open && !open.window.isDestroyed()) {
        open.window.show();
        open.window.focus();
        return;
      }
      const window = deps.createWindow();
      const url = shortcutPageUrl({
        current: shortcutLabel(shortcut.choice(), platform),
        dark: deps.isDark(),
      });
      open = { window, url };
      // Otherwise pressing the current keys would open quick capture, and others a menu item.
      shortcut.pause();
      window.webContents.setIgnoreMenuShortcuts(true);
      window.on('closed', () => {
        open = undefined;
        shortcut.resume();
        deps.onChange();
      });
      window.webContents.loadURL(url).catch(() => {
        // The window was closed before the page had loaded.
      });
    },
  };
}
