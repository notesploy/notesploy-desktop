import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KeysCheck } from './shortcut-keys';
import { createShortcutSetting } from './shortcut-setting';
import {
  connectShortcutForm,
  createShortcutWindow,
  renderShortcutPage,
  SHORTCUT_CANCEL_CHANNEL,
  SHORTCUT_TRY_CHANNEL,
  SHORTCUT_USE_CHANNEL,
  shortcutPageUrl,
} from './shortcut-window';

const DEFAULT_KEYS = 'CommandOrControl+Alt+Shift+N';
const OWN = 'CommandOrControl+Shift+K';

describe('renderShortcutPage', () => {
  it('runs no script and shows the keys as they are', () => {
    const page = renderShortcutPage({
      current: 'Ctrl+Alt+Shift+N',
      dark: true,
    });
    expect(page).toContain('<html lang="en" class="dark">');
    expect(page).toContain("default-src 'none'; style-src 'unsafe-inline'");
    expect(page).not.toContain('<script');
    expect(page).toContain('>Ctrl+Alt+Shift+N</div>');
  });
});

function setUp({ taken = [] as string[] } = {}) {
  const held = new Set<string>();
  const shortcut = createShortcutSetting({
    globalShortcut: {
      register: (keys) => {
        if (taken.includes(keys) || held.has(keys)) return false;
        held.add(keys);
        return true;
      },
      unregister: (keys) => void held.delete(keys),
    },
    onTrigger: vi.fn(),
    read: () => undefined,
    write: vi.fn(),
    platform: 'win32',
  });
  type Listener = (event: never, value: unknown) => unknown;
  const channels = new Map<string, Listener>();
  const listen = (channel: string, listener: Listener) =>
    void channels.set(channel, listener);
  const windows: ReturnType<typeof fakeWindow>[] = [];
  function fakeWindow() {
    let onClosed = () => {};
    let isOpen = true;
    return {
      webContents: {
        loadURL: vi.fn(async (_url: string) => {}),
        setIgnoreMenuShortcuts: vi.fn(),
      },
      isDestroyed: () => !isOpen,
      show: vi.fn(),
      focus: vi.fn(),
      close: vi.fn(() => {
        isOpen = false;
        onClosed();
      }),
      on: (_event: 'closed', listener: () => void) => {
        onClosed = listener;
      },
    };
  }
  const onChange = vi.fn();
  const recorder = createShortcutWindow({
    platform: 'win32',
    ipcMain: { handle: listen, on: listen },
    createWindow: () => {
      const window = fakeWindow();
      windows.push(window);
      return window;
    },
    shortcut: () => shortcut,
    isDark: () => false,
    onChange,
  });
  const send = (channel: string, value?: unknown, from: object = {}) => {
    const contents = windows.at(-1)?.webContents;
    const event = {
      sender: contents,
      senderFrame: { url: contents?.loadURL.mock.calls[0][0] },
      ...from,
    };
    return channels.get(channel)?.(event as never, value);
  };
  return { recorder, shortcut, held, windows, onChange, send };
}

describe('createShortcutWindow', () => {
  it('lets go of the shortcut while it is open and takes it back after', () => {
    const { recorder, held, windows, onChange } = setUp();
    recorder.open();
    expect(held.size).toBe(0);
    const [window] = windows;
    expect(window.webContents.setIgnoreMenuShortcuts).toHaveBeenCalledWith(
      true,
    );
    expect(window.webContents.loadURL).toHaveBeenCalledWith(
      shortcutPageUrl({ current: 'Ctrl+Alt+Shift+N', dark: false }),
    );
    window.close();
    expect([...held]).toEqual([DEFAULT_KEYS]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('comes to the front instead of opening twice', () => {
    const { recorder, windows } = setUp();
    recorder.open();
    recorder.open();
    expect(windows).toHaveLength(1);
    expect(windows[0].focus).toHaveBeenCalledTimes(1);
  });

  it('tries keys without using them, then uses them and closes', () => {
    const { recorder, shortcut, held, windows, send } = setUp();
    recorder.open();
    expect(send(SHORTCUT_TRY_CHANNEL, OWN)).toEqual({ ok: true });
    expect(shortcut.choice()).toBe(DEFAULT_KEYS);
    expect(held.size).toBe(0);
    expect(send(SHORTCUT_USE_CHANNEL, OWN)).toEqual({ ok: true });
    expect(windows[0].close).toHaveBeenCalledTimes(1);
    expect(shortcut.choice()).toBe(OWN);
    expect([...held]).toEqual([OWN]);
  });

  it('stays open when another app has the keys', () => {
    const { recorder, shortcut, windows, send } = setUp({ taken: [OWN] });
    recorder.open();
    const taken = {
      ok: false,
      message: 'Another app already uses Ctrl+Shift+K. Try others.',
    };
    expect(send(SHORTCUT_TRY_CHANNEL, OWN)).toEqual(taken);
    expect(send(SHORTCUT_USE_CHANNEL, OWN)).toEqual(taken);
    expect(windows[0].close).not.toHaveBeenCalled();
    expect(shortcut.choice()).toBe(DEFAULT_KEYS);
  });

  it('checks the keys again and listens only to its own page', () => {
    const { recorder, shortcut, windows, send } = setUp();
    recorder.open();
    expect(send(SHORTCUT_USE_CHANNEL, 'CommandOrControl+C')).toEqual({
      ok: false,
      message: 'Many apps use these keys themselves. Add Shift.',
    });
    for (const value of ['off', 7, undefined, { keys: OWN }]) {
      expect(send(SHORTCUT_USE_CHANNEL, value)).toMatchObject({ ok: false });
    }
    for (const from of [
      { sender: {} },
      { senderFrame: null },
      { senderFrame: { url: 'https://app.notesploy.com/settings' } },
    ]) {
      expect(send(SHORTCUT_USE_CHANNEL, OWN, from)).toMatchObject({
        ok: false,
      });
      send(SHORTCUT_CANCEL_CHANNEL, undefined, from);
    }
    expect(shortcut.choice()).toBe(DEFAULT_KEYS);
    expect(windows[0].close).not.toHaveBeenCalled();
    send(SHORTCUT_CANCEL_CHANNEL);
    expect(windows[0].close).toHaveBeenCalledTimes(1);
  });
});

class FakeElement {
  textContent = '';
  disabled = false;
  readonly classes = new Set<string>();
  readonly classList = {
    toggle: (name: string, on: boolean) =>
      void (on ? this.classes.add(name) : this.classes.delete(name)),
  };
  readonly listeners = new Map<string, (event: unknown) => void>();
  focus = vi.fn();
  addEventListener(name: string, listener: (event: unknown) => void) {
    this.listeners.set(name, listener);
  }
}

describe('connectShortcutForm', () => {
  afterEach(() => vi.unstubAllGlobals());

  function form(reply: KeysCheck = { ok: true }) {
    const elements = {
      keys: new FakeElement(),
      message: new FakeElement(),
      use: new FakeElement(),
      cancel: new FakeElement(),
    };
    elements.keys.textContent = 'Ctrl+Alt+Shift+N';
    elements.use.disabled = true;
    const page = new FakeElement();
    vi.stubGlobal('HTMLButtonElement', class extends FakeElement {});
    vi.stubGlobal(
      'document',
      Object.assign(page, {
        getElementById: (id: keyof typeof elements) => elements[id],
      }),
    );
    const deps = {
      platform: 'win32' as const,
      tryKeys: vi.fn(async () => reply),
      useKeys: vi.fn(async () => reply),
      cancel: vi.fn(),
    };
    connectShortcutForm(deps);
    const send = async (type: string, event: object) => {
      const preventDefault = vi.fn();
      page.listeners.get(type)?.({
        key: '',
        keyCode: 0,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
        ...event,
        preventDefault,
      });
      await Promise.resolve();
      return preventDefault;
    };
    return { ...elements, deps, send };
  }
  const CTRL_SHIFT = { ctrlKey: true, shiftKey: true };

  it('offers free keys and uses them on Enter', async () => {
    const { keys, message, use, deps, send } = form();
    await send('keydown', { ...CTRL_SHIFT, keyCode: 16 });
    expect(keys.textContent).toBe('Ctrl+Shift+…');
    expect(deps.tryKeys).not.toHaveBeenCalled();
    const stopped = await send('keydown', { ...CTRL_SHIFT, keyCode: 75 });
    expect(stopped).toHaveBeenCalled();
    expect(deps.tryKeys).toHaveBeenCalledExactlyOnceWith(OWN);
    expect(message.textContent).toBe('These keys are free.');
    expect(use.disabled).toBe(false);
    await send('keyup', { keyCode: 17 });
    expect(keys.textContent).toBe('Ctrl+Shift+K');
    await send('keydown', { key: 'Enter', keyCode: 13 });
    expect(deps.useKeys).toHaveBeenCalledExactlyOnceWith(OWN);
  });

  it('says why keys cannot be used', async () => {
    const { message, use, deps, send } = form({
      ok: false,
      message: 'Another app already uses Ctrl+Shift+K. Try others.',
    });
    await send('keydown', { ctrlKey: true, keyCode: 75 });
    expect(message.textContent).toBe(
      'Many apps use these keys themselves. Add Shift.',
    );
    expect(message.classes.has('bad')).toBe(true);
    expect(deps.tryKeys).not.toHaveBeenCalled();
    await send('keydown', { ...CTRL_SHIFT, keyCode: 75 });
    expect(message.textContent).toContain('Another app already uses');
    expect(use.disabled).toBe(true);
    await send('keydown', { key: 'Enter', keyCode: 13 });
    expect(deps.useKeys).not.toHaveBeenCalled();
  });

  it('explains keys that another app takes before they get here', async () => {
    const { keys, message, send } = form();
    await send('keydown', { ...CTRL_SHIFT, keyCode: 17 });
    await send('keyup', { ctrlKey: true, keyCode: 16 });
    expect(message.textContent).toBe('');
    await send('keyup', { keyCode: 17 });
    expect(keys.textContent).toBe('Ctrl+Alt+Shift+N');
    expect(message.textContent).toContain('another app has these keys');
  });

  it('leaves Tab alone and closes on Escape', async () => {
    const { deps, send } = form();
    const stopped = await send('keydown', { key: 'Tab', keyCode: 9 });
    expect(stopped).not.toHaveBeenCalled();
    await send('keydown', { key: 'Escape', keyCode: 27 });
    expect(deps.cancel).toHaveBeenCalledTimes(1);
  });
});
