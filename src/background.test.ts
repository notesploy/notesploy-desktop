import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  createBackgroundLifecycle,
  showWindow,
  type LifecycleWindow,
} from './background';

function fakeWindow(overrides: Partial<LifecycleWindow> = {}) {
  const listeners = new Map<
    string,
    Array<(event: { preventDefault(): void }) => void>
  >();
  const win = {
    on: vi.fn(
      (
        event: 'close' | 'session-end',
        listener: (event: { preventDefault(): void }) => void,
      ) => {
        listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      },
    ),
    hide: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    isDestroyed: vi.fn(() => false),
    ...overrides,
  };
  const fire = (event: 'close' | 'session-end') => {
    const closeEvent = { preventDefault: vi.fn() };
    for (const listener of listeners.get(event) ?? []) listener(closeEvent);
    return closeEvent;
  };
  const close = () => fire('close');
  const sessionEnd = () => fire('session-end');
  return { win, close, sessionEnd };
}

function fakeApp() {
  let activate: (() => void) | undefined;
  const quit = vi.fn();
  return {
    app: {
      on: vi.fn((_event: 'activate', listener: () => void) => {
        activate = listener;
      }),
      quit,
    },
    quit,
    activate: () => activate?.(),
  };
}

// Stands in for electron's autoUpdater: an emitter that the updater fires before closing windows.
function fakeUpdater() {
  return new EventEmitter();
}

describe('createBackgroundLifecycle', () => {
  it('hides the window instead of closing it on close', () => {
    const { app } = fakeApp();
    const lifecycle = createBackgroundLifecycle({ platform: 'darwin', app });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    const event = close();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(win.hide).toHaveBeenCalledTimes(1);
  });

  it('lets the window close once quitting has started', () => {
    const { app } = fakeApp();
    const lifecycle = createBackgroundLifecycle({ platform: 'win32', app });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    lifecycle.markQuitting();
    expect(lifecycle.isQuitting()).toBe(true);
    const event = close();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(win.hide).not.toHaveBeenCalled();
  });

  it('hides the window again after a quit is cancelled', () => {
    const { app } = fakeApp();
    const lifecycle = createBackgroundLifecycle({ platform: 'win32', app });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    lifecycle.markQuitting();
    lifecycle.cancelQuit();
    expect(lifecycle.isQuitting()).toBe(false);
    const event = close();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(win.hide).toHaveBeenCalledTimes(1);
  });

  it('lets a second quit through after the first was cancelled', () => {
    const { app } = fakeApp();
    const lifecycle = createBackgroundLifecycle({ platform: 'win32', app });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    lifecycle.markQuitting();
    lifecycle.cancelQuit();
    lifecycle.markQuitting();
    expect(close().preventDefault).not.toHaveBeenCalled();
    expect(win.hide).not.toHaveBeenCalled();
  });

  it('hides a close that arrives before the updater signals quit', () => {
    const { app } = fakeApp();
    const lifecycle = createBackgroundLifecycle({ platform: 'win32', app });
    const updater = fakeUpdater();
    lifecycle.attachUpdater(updater);
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    const event = close();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(lifecycle.isQuitting()).toBe(false);
  });

  it('lets the close through when before-quit-for-update comes first, as quitAndInstall does', () => {
    // Order from quitAndInstall(): before-quit-for-update fires, then the windows close.
    const { app, quit } = fakeApp();
    const lifecycle = createBackgroundLifecycle({ platform: 'win32', app });
    const updater = fakeUpdater();
    lifecycle.attachUpdater(updater);
    const { win, close } = fakeWindow();
    lifecycle.attach(win);

    updater.emit('before-quit-for-update');
    const event = close();

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(win.hide).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
    expect(lifecycle.isQuitting()).toBe(true);
  });

  it('lets the window close on Windows session-end (shutdown, restart or log-off)', () => {
    const { app } = fakeApp();
    const lifecycle = createBackgroundLifecycle({ platform: 'win32', app });
    const { win, close, sessionEnd } = fakeWindow();
    lifecycle.attach(win);
    sessionEnd();
    expect(lifecycle.isQuitting()).toBe(true);
    const event = close();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(win.hide).not.toHaveBeenCalled();
  });

  it('quits instead of hiding on Linux when there is no tray', () => {
    const { app, quit } = fakeApp();
    const lifecycle = createBackgroundLifecycle({
      platform: 'linux',
      app,
      hasTray: () => false,
    });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    const event = close();
    // The window goes with the app, once every page may go. Until then it stays.
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(win.hide).not.toHaveBeenCalled();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(lifecycle.isQuitting()).toBe(false);
    lifecycle.markQuitting();
    expect(close().preventDefault).not.toHaveBeenCalled();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('quits instead of hiding on Windows when the tray could not be created', () => {
    const { app, quit } = fakeApp();
    const lifecycle = createBackgroundLifecycle({
      platform: 'win32',
      app,
      hasTray: () => false,
    });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    close();
    expect(win.hide).not.toHaveBeenCalled();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('waits for the last window when there is no tray and others are open', () => {
    const { app, quit } = fakeApp();
    let others = 2;
    let isVisible = true;
    const lifecycle = createBackgroundLifecycle({
      platform: 'linux',
      app,
      hasTray: () => false,
      hasOtherWindows: () => others > 0,
    });
    const { win, close } = fakeWindow({ isVisible: () => isVisible });
    lifecycle.attach(win);

    others = 1;
    lifecycle.otherWindowClosed();
    others = 0;
    lifecycle.otherWindowClosed();
    expect(quit).not.toHaveBeenCalled();

    others = 1;
    expect(close().preventDefault).toHaveBeenCalledTimes(1);
    expect(win.hide).toHaveBeenCalledTimes(1);
    isVisible = false;
    expect(quit).not.toHaveBeenCalled();
    others = 0;
    lifecycle.otherWindowClosed();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('waits for the last window when closing quits and others are open', () => {
    const { app, quit } = fakeApp();
    let others = 1;
    const lifecycle = createBackgroundLifecycle({
      platform: 'win32',
      app,
      keepRunning: () => false,
      hasOtherWindows: () => others > 0,
    });
    const { win, close } = fakeWindow({ isVisible: () => false });
    lifecycle.attach(win);
    expect(close().preventDefault).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();
    others = 0;
    lifecycle.otherWindowClosed();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('goes on in the tray when the last other window closes', () => {
    const { app, quit } = fakeApp();
    const lifecycle = createBackgroundLifecycle({ platform: 'win32', app });
    lifecycle.attach(fakeWindow({ isVisible: () => false }).win);
    lifecycle.otherWindowClosed();
    expect(quit).not.toHaveBeenCalled();
  });

  it('keeps hiding on macOS without a tray, because the dock brings the window back', () => {
    const { app, quit } = fakeApp();
    const lifecycle = createBackgroundLifecycle({
      platform: 'darwin',
      app,
      hasTray: () => false,
    });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    const event = close();
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();
  });

  it('quits on close when the user has chosen that', () => {
    const { app, quit } = fakeApp();
    let keep = true;
    const lifecycle = createBackgroundLifecycle({
      platform: 'win32',
      app,
      keepRunning: () => keep,
    });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    close();
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();
    keep = false;
    expect(close().preventDefault).toHaveBeenCalledTimes(1);
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('asks again on the next close when the user stayed the first time', () => {
    const { app, quit } = fakeApp();
    const lifecycle = createBackgroundLifecycle({
      platform: 'win32',
      app,
      keepRunning: () => false,
    });
    const { win, close } = fakeWindow({ isVisible: () => true });
    lifecycle.attach(win);
    close();
    // Quick capture was closed meanwhile. The main window is still there.
    lifecycle.otherWindowClosed();
    expect(quit).toHaveBeenCalledTimes(1);
    close();
    expect(quit).toHaveBeenCalledTimes(2);
  });

  it('does not end an app that was started without its window', () => {
    const { app, quit } = fakeApp();
    const lifecycle = createBackgroundLifecycle({
      platform: 'win32',
      app,
      keepRunning: () => false,
    });
    lifecycle.attach(fakeWindow({ isVisible: () => false }).win);
    // Nobody has closed the main window. Only quick capture was used.
    lifecycle.otherWindowClosed();
    expect(quit).not.toHaveBeenCalled();
  });

  it('always keeps running on macOS', () => {
    const { app, quit } = fakeApp();
    const lifecycle = createBackgroundLifecycle({
      platform: 'darwin',
      app,
      keepRunning: () => false,
    });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    close();
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();
  });

  it('shows the tray hint until it was really shown, and then no more', () => {
    const { app } = fakeApp();
    let shown = false;
    // Notifications are switched off the first time.
    const onFirstHide = vi
      .fn((seen: () => void) => seen())
      .mockImplementationOnce(() => {});
    const lifecycle = createBackgroundLifecycle({
      platform: 'linux',
      app,
      onFirstHide,
      hasShownHint: () => shown,
      setShownHint: () => {
        shown = true;
      },
    });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    close();
    close();
    close();
    expect(win.hide).toHaveBeenCalledTimes(3);
    expect(onFirstHide).toHaveBeenCalledTimes(2);
    expect(shown).toBe(true);
  });

  it('does not call onFirstHide when a previous run already showed the hint', () => {
    const { app } = fakeApp();
    const onFirstHide = vi.fn();
    const lifecycle = createBackgroundLifecycle({
      platform: 'win32',
      app,
      onFirstHide,
      hasShownHint: () => true,
      setShownHint: vi.fn(),
    });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    close();
    expect(onFirstHide).not.toHaveBeenCalled();
  });

  it('does not show the tray hint on macOS', () => {
    const { app } = fakeApp();
    const onFirstHide = vi.fn();
    const setShownHint = vi.fn();
    const lifecycle = createBackgroundLifecycle({
      platform: 'darwin',
      app,
      onFirstHide,
      hasShownHint: () => false,
      setShownHint,
    });
    const { win, close } = fakeWindow();
    lifecycle.attach(win);
    close();
    expect(win.hide).toHaveBeenCalledTimes(1);
    expect(onFirstHide).not.toHaveBeenCalled();
    expect(setShownHint).not.toHaveBeenCalled();
  });

  it('shows the hidden window again on app activate', () => {
    const { app, activate } = fakeApp();
    const lifecycle = createBackgroundLifecycle({ platform: 'darwin', app });
    const { win } = fakeWindow();
    lifecycle.attach(win);
    activate();
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it('does nothing on activate when no window is attached', () => {
    const { app, activate } = fakeApp();
    createBackgroundLifecycle({ platform: 'darwin', app });
    // A window that exists but was never attached must not be shown.
    const { win } = fakeWindow();
    activate();
    expect(win.show).not.toHaveBeenCalled();
    expect(win.focus).not.toHaveBeenCalled();
  });

  it('does nothing on activate when the attached window is destroyed', () => {
    const { app, activate } = fakeApp();
    const lifecycle = createBackgroundLifecycle({ platform: 'darwin', app });
    const { win } = fakeWindow({ isDestroyed: vi.fn(() => true) });
    lifecycle.attach(win);
    activate();
    expect(win.show).not.toHaveBeenCalled();
    expect(win.focus).not.toHaveBeenCalled();
  });
});

describe('showWindow', () => {
  it('restores a minimized window before showing and focusing it', () => {
    const { win } = fakeWindow({ isMinimized: vi.fn(() => true) });
    showWindow(win);
    expect(win.restore).toHaveBeenCalledTimes(1);
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it('does not restore a window that is not minimized', () => {
    const { win } = fakeWindow();
    showWindow(win);
    expect(win.restore).not.toHaveBeenCalled();
    expect(win.show).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a destroyed window', () => {
    const { win } = fakeWindow({ isDestroyed: vi.fn(() => true) });
    showWindow(win);
    expect(win.show).not.toHaveBeenCalled();
    expect(win.focus).not.toHaveBeenCalled();
  });
});
