import { offlinePageUrl } from './offline-page';

// Electron's WebContents, reduced to the events and methods used here. Tests pass a fake.
export interface RecoverableWebContents {
  on(
    event: 'did-fail-load',
    listener: (
      event: unknown,
      errorCode: number,
      errorDescription: string,
      validatedURL: string,
      isMainFrame: boolean,
    ) => void,
  ): unknown;
  on(event: 'did-finish-load', listener: () => void): unknown;
  on(
    event: 'render-process-gone',
    listener: (event: unknown, details: { reason: string }) => void,
  ): unknown;
  on(event: 'unresponsive', listener: () => void): unknown;
  on(event: 'responsive', listener: () => void): unknown;
  loadURL(url: string): Promise<void> | void;
}

export interface LoadRecoveryOptions {
  appUrl: string;
  // Where the offline page's Try again and timed retry go. Defaults to appUrl. The caller passes
  // a pending deep link's target here, so a retry lands on the link rather than the home page.
  retryUrl?(): string;
  isDark(): boolean;
  showWindow(): void;
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
}

export interface LoadRecovery {
  // Loads a URL in the window and arms the stall timer for app-origin pages. Main must load
  // through this so the timer covers every navigation it starts.
  load(url: string): void;
  isUnresponsive(): boolean;
  hasShownOfflinePage(): boolean;
}

// Electron reports ERR_ABORTED (-3) when a navigation is replaced by another one. Not an outage.
export const ERR_ABORTED = -3;
// Long enough for a slow connection to finish a real page before the offline page takes over.
export const FIRST_LOAD_TIMEOUT_MS = 30_000;
export const MAX_RENDERER_RELOADS = 3;
export const RENDERER_RELOAD_WINDOW_MS = 60_000;

// Allows at most `limit` takes in any rolling `windowMs`.
export function createReloadBudget(limit: number, windowMs: number) {
  const taken: number[] = [];
  return {
    tryTake(at: number): boolean {
      while (taken.length > 0 && at - taken[0] >= windowMs) {
        taken.shift();
      }
      if (taken.length >= limit) return false;
      taken.push(at);
      return true;
    },
  };
}

export function attachLoadRecovery(
  webContents: RecoverableWebContents,
  options: LoadRecoveryOptions,
): LoadRecovery {
  const { appUrl, isDark, showWindow, now, setTimeout: schedule } = options;
  const retryUrl = options.retryUrl ?? (() => appUrl);
  const appOrigin = new URL(appUrl).origin;
  const reloads = createReloadBudget(
    MAX_RENDERER_RELOADS,
    RENDERER_RELOAD_WINDOW_MS,
  );
  // Each navigation started from main gets a serial number. A stall timer only acts if it is
  // still the latest navigation and that navigation has not settled.
  let navigation = 0;
  let settled = true;
  let offlineShown = false;
  let offlineViews = 0;
  let unresponsive = false;

  function load(url: string) {
    const serial = ++navigation;
    settled = false;
    if (new URL(url).origin === appOrigin) {
      schedule(() => {
        // A later navigation replaced this one, or the page finished: leave the page alone.
        if (serial !== navigation || settled) return;
        showOfflinePage();
      }, FIRST_LOAD_TIMEOUT_MS);
    }
    startLoad(url);
  }

  // loadURL rejects for aborted or replaced loads; those are not errors worth surfacing.
  function startLoad(url: string) {
    void Promise.resolve(webContents.loadURL(url)).catch((error: Error) => {
      console.error('Could not load Notesploy:', error.message);
    });
  }

  function showOfflinePage() {
    offlineShown = true;
    // Each view gets a longer automatic retry delay (see offline-page.ts).
    const url = offlinePageUrl({
      appUrl: retryUrl(),
      dark: isDark(),
      attempt: offlineViews++,
    });
    showWindow();
    load(url);
  }

  webContents.on('did-finish-load', () => {
    settled = true;
  });

  webContents.on(
    'did-fail-load',
    (_event, errorCode, _errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === ERR_ABORTED) return;
      settled = true;
      // The offline page itself failed to load. Show it rather than looping.
      if (validatedURL.startsWith('data:')) {
        showWindow();
        return;
      }
      showOfflinePage();
    },
  );

  webContents.on('render-process-gone', () => {
    if (reloads.tryTake(now())) {
      load(appUrl);
      return;
    }
    showOfflinePage();
  });

  // Tracked only. No dialog is shown; the page usually recovers on its own.
  webContents.on('unresponsive', () => {
    unresponsive = true;
  });
  webContents.on('responsive', () => {
    unresponsive = false;
  });

  return {
    load,
    isUnresponsive: () => unresponsive,
    hasShownOfflinePage: () => offlineShown,
  };
}
