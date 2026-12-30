// Electron-free core of "closing the window keeps Notesploy running". main.ts wires it to the
// real app, autoUpdater and BrowserWindow; the window and app are passed in so the behaviour
// unit-tests.

export interface CloseEventLike {
  preventDefault(): void;
}

export interface LifecycleWindow {
  on(
    event: 'close' | 'session-end',
    listener: (event: CloseEventLike) => void,
  ): unknown;
  hide(): void;
  show(): void;
  focus(): void;
  isMinimized(): boolean;
  restore(): void;
  isDestroyed?(): boolean;
  isVisible?(): boolean;
}

export interface LifecycleApp {
  on(event: 'activate', listener: () => void): unknown;
  quit(): void;
}

// The updater emits this just before it closes windows for quitAndInstall(); app 'before-quit'
// is not emitted on that path (see electron.d.ts, AutoUpdater).
export interface LifecycleUpdater {
  on(event: 'before-quit-for-update', listener: () => void): unknown;
}

export interface BackgroundLifecycleOptions {
  platform: string;
  app: LifecycleApp;
  // Whether a tray icon exists to bring the window back. Read when a close happens, because the
  // tray is created after the first window. Defaults to true.
  hasTray?: () => boolean;
  // Whether other windows are open, which the user may still be reading in.
  hasOtherWindows?: () => boolean;
  // Whether the user wants the app to go on without its window (Windows and Linux). Defaults to true.
  keepRunning?: () => boolean;
  // Called when a window is hidden to the tray on Windows or Linux, until the user has seen why.
  // `shown` says that they have: a hint that never appeared does not count.
  onFirstHide?: (shown: () => void) => void;
  // The caller persists the "hint already shown" flag.
  hasShownHint?: () => boolean;
  setShownHint?: () => void;
}

// Windows and Linux have no dock or menu bar, so the tray is the only way back; the hint explains that.
const TRAY_HINT_PLATFORMS = new Set(['win32', 'linux']);

export function showWindow(window: LifecycleWindow): void {
  if (window.isDestroyed?.()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

export function createBackgroundLifecycle(options: BackgroundLifecycleOptions) {
  let quitting = false;
  let current: LifecycleWindow | undefined;
  // The user has closed the main window, and it is only hidden because another one was open.
  let endsWithOthers = false;
  const hasTray = options.hasTray ?? (() => true);
  const keepRunning = options.keepRunning ?? (() => true);
  // Whether the app goes on when no window of it can be seen.
  const staysInBackground = () =>
    options.platform === 'darwin' || (hasTray() && keepRunning());

  // Called when the app really quits: app 'before-quit' (macOS, Windows and Linux menu Quit),
  // the updater's 'before-quit-for-update', or a Windows shutdown, restart or log-off.
  function markQuitting(): void {
    quitting = true;
  }

  // Called when a started quit does not go through: the user chose to stay, or the page refused
  // to unload. The app keeps running, so the next close hides the window again.
  function cancelQuit(): void {
    quitting = false;
  }

  // Closing the window hides it instead, unless the app is really quitting.
  function attach(window: LifecycleWindow): void {
    current = window;
    // Windows only: the OS is ending the session. Electron does not emit before-quit for it, so
    // the window's own session-end marks the app as quitting and the close is allowed through.
    window.on('session-end', () => markQuitting());
    window.on('close', (event) => {
      if (quitting) return;
      // Without a tray there is no way back to a hidden window on Windows or Linux, so quit. The
      // user can also ask for it. macOS keeps the window hidden: the dock icon brings it back.
      event.preventDefault();
      if (!staysInBackground()) {
        if (options.hasOtherWindows?.()) {
          // The last of them ends the app (otherWindowClosed).
          endsWithOthers = true;
          window.hide();
          return;
        }
        // The window stays until every page may go (safe-quit.ts). If the user decides to keep
        // writing somewhere, the app must not go on without it.
        options.app.quit();
        return;
      }
      window.hide();
      if (
        hasTray() &&
        TRAY_HINT_PLATFORMS.has(options.platform) &&
        !options.hasShownHint?.()
      ) {
        options.onFirstHide?.(() => options.setShownHint?.());
      }
    });
  }

  // Called when one of the other windows has closed, quick capture as well. The main window may have
  // been closed before it, and then this was the last one.
  function otherWindowClosed(): void {
    if (quitting || !endsWithOthers || staysInBackground()) return;
    const isShown = !current?.isDestroyed?.() && current?.isVisible?.();
    if (options.hasOtherWindows?.() || isShown) return;
    options.app.quit();
  }

  // The updater closes windows itself after this event, so it must mark the quit first.
  function attachUpdater(updater: LifecycleUpdater): void {
    updater.on('before-quit-for-update', () => markQuitting());
  }

  // macOS re-opens the hidden window from the dock; the main.ts 'activate' handler only creates one when none exists.
  options.app.on('activate', () => {
    if (current && !current.isDestroyed?.()) showWindow(current);
  });

  return {
    markQuitting,
    cancelQuit,
    attach,
    otherWindowClosed,
    attachUpdater,
    show: showWindow,
    isQuitting: () => quitting,
  };
}
